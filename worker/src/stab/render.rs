//! Rendu d'un plan stabilisé, en couleur : images RGBA de Bobine (`media.frames`, format `rgba`)
//! → images RGBA corrigées, écrites dans le dossier de travail pour `media.encode.append`.
//!
//! Chaque pixel de sortie lit la source à la place donnée par le plan (`Plan::source_of`), en
//! bilinéaire. Bords synthétisés : là où l'image manque, les images voisines du lot (les plus
//! proches d'abord) sont recalées sur la même sortie et mélangées, avec un raccord adouci.

use super::plan::{Framing, Plan};
use crate::frames::{Failure, work_file};
use rayon::prelude::*;
use serde::Deserialize;
use std::io::{Read, Write};
use std::path::Path;

/// Plus grand côté accepté (Bobine n'écrit jamais plus de 1920 px).
const MAX_SIDE: usize = 4096;
/// Plus grand lot accepté (Bobine en écrit 512 Mo au plus).
const MAX_BYTES: u64 = 600 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct Header {
    raw: String,
    count: usize,
    width: usize,
    height: usize,
    format: String,
    #[serde(default)]
    timestamps: Vec<f64>,
}

/// Un lot d'images en couleur, tout entier en mémoire (les voisines servent aux bords).
pub struct ColorLot {
    pub width: usize,
    pub height: usize,
    /// Instant de chaque image (secondes, temps du média).
    pub timestamps: Vec<f64>,
    pub frames: Vec<Vec<u8>>,
}

impl ColorLot {
    /// Ouvre le lot dont `header` est l'en-tête (chemin relatif au dossier de travail).
    pub fn open(work_dir: &Path, header: &str) -> Result<ColorLot, Failure> {
        let io = |e: std::io::Error| Failure::new("io", e.to_string());
        let path = work_file(work_dir, header)?;
        if std::fs::metadata(&path).map_err(io)?.len() > 4 * 1024 * 1024 {
            return Err(Failure::new("bad_header", "header file is too big"));
        }
        let text = std::fs::read_to_string(&path).map_err(io)?;
        let h: Header =
            serde_json::from_str(&text).map_err(|e| Failure::new("bad_header", e.to_string()))?;
        if h.format != "rgba" {
            return Err(Failure::new(
                "bad_format",
                "frames must be in the rgba format",
            ));
        }
        if h.width < 16 || h.height < 16 || h.width > MAX_SIDE || h.height > MAX_SIDE {
            return Err(Failure::new("bad_header", "frame size out of range"));
        }
        let per_frame = h.width * h.height * 4;
        if h.count == 0 || (per_frame * h.count) as u64 > MAX_BYTES {
            return Err(Failure::new("bad_header", "no frames, or too many"));
        }
        let raw_path = work_file(work_dir, &h.raw)?;
        let mut file = std::fs::File::open(raw_path).map_err(io)?;
        let mut frames = Vec::with_capacity(h.count);
        for _ in 0..h.count {
            let mut data = vec![0u8; per_frame];
            file.read_exact(&mut data)
                .map_err(|_| Failure::new("bad_header", "raw file is shorter than announced"))?;
            frames.push(data);
        }
        let mut timestamps = h.timestamps;
        if timestamps.len() != h.count || timestamps.iter().any(|t| !t.is_finite()) {
            timestamps = (0..h.count).map(|i| i as f64 / 30.0).collect();
        }
        Ok(ColorLot {
            width: h.width,
            height: h.height,
            timestamps,
            frames,
        })
    }
}

/// Lecture bilinéaire RGBA (bord répété).
#[inline]
fn sample(data: &[u8], w: usize, h: usize, x: f64, y: f64) -> [f32; 4] {
    let x = x.clamp(0.0, (w - 1) as f64);
    let y = y.clamp(0.0, (h - 1) as f64);
    let (x0, y0) = (x.floor() as usize, y.floor() as usize);
    let (x1, y1) = ((x0 + 1).min(w - 1), (y0 + 1).min(h - 1));
    let (fx, fy) = ((x - x0 as f64) as f32, (y - y0 as f64) as f32);
    let px = |xx: usize, yy: usize, c: usize| f32::from(data[(yy * w + xx) * 4 + c]);
    std::array::from_fn(|c| {
        let top = px(x0, y0, c) * (1.0 - fx) + px(x1, y0, c) * fx;
        let bottom = px(x0, y1, c) * (1.0 - fx) + px(x1, y1, c) * fx;
        top * (1.0 - fy) + bottom * fy
    })
}

/// Poids d'un point lu en `(x, y)` (pixels) : 0 hors de l'image, 1 à `feather` pixels du bord
/// ou plus, entre les deux une rampe (raccord adouci). `feather` = 0 : bord net.
#[inline]
fn edge_weight(x: f64, y: f64, w: usize, h: usize, feather: f64) -> f32 {
    let d = (x + 0.5)
        .min(y + 0.5)
        .min(w as f64 - 0.5 - x)
        .min(h as f64 - 0.5 - y);
    if d < 0.0 {
        0.0
    } else if feather <= 0.0 {
        1.0
    } else {
        (d / feather).min(1.0) as f32
    }
}

/// Rend l'image `index` du lot. `times[i]` = instant (secondes du clip) de l'image `i` du lot.
/// Renvoie `out_w × out_h` pixels RGBA (le coin haut gauche du cadre).
pub fn render_frame(
    plan: &Plan,
    lot: &ColorLot,
    times: &[f64],
    index: usize,
    out_w: usize,
    out_h: usize,
) -> Vec<u8> {
    let (w, h) = (lot.width, lot.height);
    let norm = super::motion::Norm::new(w, h);
    let warp = plan.at(times[index]);
    let synth = plan.settings.framing == Framing::Synthesize;
    let feather = if synth { plan.settings.feather } else { 0.0 };
    // Voisines, les plus proches d'abord : (image du lot, sa déformation).
    let neighbours: Vec<(usize, super::plan::FrameWarp)> = if synth {
        (1..=plan.settings.synth_range)
            .flat_map(|d| [index.checked_sub(d), Some(index + d)])
            .flatten()
            .filter(|&j| j < lot.frames.len())
            .map(|j| (j, plan.at(times[j])))
            .collect()
    } else {
        Vec::new()
    };
    let main = &lot.frames[index];
    let mut out = vec![0u8; out_w * out_h * 4];
    // Une ligne de sortie par tâche (`par_chunks_mut` découpe le tampon en lignes disjointes).
    out.par_chunks_mut(out_w * 4)
        .enumerate()
        .for_each(|(py, row)| {
            for px in 0..out_w {
                let o = norm.to_norm(crate::image::Point::new(px as f64, py as f64));
                let mut color = [0f32; 4];
                let mut left = 1.0f32;
                if let Some(s) = plan.source_of(&warp, o) {
                    let p = norm.to_pixels(s);
                    let wt = edge_weight(p.x, p.y, w, h, feather);
                    if wt > 0.0 {
                        let c = sample(main, w, h, p.x, p.y);
                        for i in 0..4 {
                            color[i] += wt * c[i];
                        }
                        left -= wt;
                    }
                    for (j, other) in &neighbours {
                        if left < 0.004 {
                            break;
                        }
                        let q = norm.to_pixels(plan.neighbour_source(&warp, other, o));
                        let wt = edge_weight(q.x, q.y, w, h, feather);
                        if wt <= 0.0 {
                            continue;
                        }
                        let c = sample(&lot.frames[*j], w, h, q.x, q.y);
                        for i in 0..4 {
                            color[i] += left * wt * c[i];
                        }
                        left *= 1.0 - wt;
                    }
                }
                let covered = 1.0 - left;
                let px4 = &mut row[px * 4..px * 4 + 4];
                if covered > 0.004 {
                    // Couleur ramenée au poids total : un bord à moitié couvert garde sa luminosité.
                    for i in 0..3 {
                        px4[i] = (color[i] / covered).round().clamp(0.0, 255.0) as u8;
                    }
                }
                px4[3] = 255;
            }
        });
    out
}

/// Taille de sortie : celle du lot, côtés ramenés au nombre pair inférieur (exigé par l'encodeur).
pub fn output_size(width: usize, height: usize) -> (usize, usize) {
    (width & !1, height & !1)
}

/// Rend les images `first .. first + count` du lot et les écrit bout à bout dans `name`
/// (dossier de travail). `to_clip` : instant du média → instant du clip.
pub fn render_lot(
    plan: &Plan,
    lot: &ColorLot,
    first: usize,
    count: usize,
    to_clip: &dyn Fn(f64) -> f64,
    path: &Path,
    progress: &mut dyn FnMut(f64),
) -> Result<(usize, usize, usize), Failure> {
    let io = |e: std::io::Error| Failure::new("write_failed", e.to_string());
    let (out_w, out_h) = output_size(lot.width, lot.height);
    let times: Vec<f64> = lot.timestamps.iter().map(|t| to_clip(*t)).collect();
    let last = (first + count).min(lot.frames.len());
    let mut file = std::io::BufWriter::new(std::fs::File::create(path).map_err(io)?);
    for index in first..last {
        let frame = render_frame(plan, lot, &times, index, out_w, out_h);
        file.write_all(&frame).map_err(io)?;
        progress((index + 1 - first) as f64 / (last - first).max(1) as f64);
    }
    file.flush().map_err(io)?;
    Ok((last.saturating_sub(first), out_w, out_h))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stab::analysis::{Analysis, Track};
    use crate::stab::plan::{Method, Settings, build};

    /// Analyse d'un plan immobile (aucune correction) de 4 images.
    fn still_plan(framing: Framing) -> Plan {
        let tracks = (0..60)
            .map(|i| {
                let (x, y) = ((i % 10) as f32 * 9.0 + 4.0, (i / 10) as f32 * 8.0 + 4.0);
                Track {
                    start: 0,
                    xy: [x, y].repeat(4),
                }
            })
            .collect();
        let a = Analysis {
            version: 1,
            width: 96,
            height: 54,
            timestamps: vec![0.0, 0.1, 0.2, 0.3],
            detailed: false,
            tracks,
        };
        let s = Settings {
            method: Method::Similarity,
            smoothing: 0.5,
            locked: false,
            keep_scale: false,
            framing,
            max_zoom: 1.5,
            extra_zoom: 0.0,
            rolling_shutter: false,
            synth_range: 2,
            feather: 0.0,
            removed: Vec::new(),
        };
        build(&a, &s, &mut |_| ())
    }

    fn lot(w: usize, h: usize, n: usize) -> ColorLot {
        let frames = (0..n)
            .map(|k| {
                (0..w * h)
                    .flat_map(|i| [(i % w) as u8, (i / w) as u8, (k * 40) as u8, 255])
                    .collect()
            })
            .collect();
        ColorLot {
            width: w,
            height: h,
            timestamps: (0..n).map(|k| k as f64 * 0.1).collect(),
            frames,
        }
    }

    #[test]
    fn a_still_shot_comes_out_unchanged_and_in_colour() {
        let plan = still_plan(Framing::None);
        let l = lot(192, 108, 4);
        let out = render_frame(&plan, &l, &l.timestamps, 1, 192, 108);
        // Le rendu se fait à n'importe quelle taille : coordonnées normalisées.
        for (a, b) in out.chunks(4).zip(l.frames[1].chunks(4)) {
            for c in 0..4 {
                assert!(
                    (i32::from(a[c]) - i32::from(b[c])).abs() <= 1,
                    "{a:?} {b:?}"
                );
            }
        }
    }

    #[test]
    fn odd_sizes_are_cut_to_even_for_the_encoder() {
        assert_eq!(output_size(1919, 1081), (1918, 1080));
        assert_eq!(output_size(1920, 1080), (1920, 1080));
    }

    #[test]
    fn the_edge_weight_ramps_over_the_seam() {
        assert_eq!(edge_weight(-1.0, 10.0, 100, 100, 10.0), 0.0);
        assert_eq!(edge_weight(50.0, 50.0, 100, 100, 10.0), 1.0);
        let mid = edge_weight(4.5, 50.0, 100, 100, 10.0);
        assert!((mid - 0.5).abs() < 1e-6);
        assert_eq!(edge_weight(0.0, 50.0, 100, 100, 0.0), 1.0);
    }
}
