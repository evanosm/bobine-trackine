//! Suivi d'une surface plane (lot T4, « Suivre une surface ») : quatre coins posés sur une image
//! (un écran, une affiche, un panneau), suivis image par image en homographie, en avant ou en
//! arrière.
//!
//! Deux étages :
//! 1. le suivi de zone en mode `Planar` (`region.rs` : points Lucas-Kanade dans la surface,
//!    homographie par RANSAC) donne le mouvement d'une image à la suivante. Ses points sont pris
//!    à `INSET` pixels des bords : la fenêtre d'un point posé sur le bord verrait aussi le décor
//!    derrière la surface, qui bouge autrement (parallaxe) ;
//! 2. un **recalage direct** de toute la surface contre l'image de départ (`Template::align`,
//!    Gauss-Newton sur les 8 paramètres de l'homographie, plus un gain et un décalage de
//!    luminosité) corrige la dérive qui s'accumule d'image en image, même quand la surface a
//!    beaucoup grandi ou tourné. S'il échoue (surface cachée, trop floue), le premier étage reste.
//!
//! Méthode du protocole `track_surface` `{frames, direction, steps?, corners}` : `corners` = les
//! quatre coins à la première image analysée (la dernière du lot en arrière), haut gauche, haut
//! droite, bas droite, bas gauche, en pixels des images du lot. Réponse : `start` (instant de
//! l'image de départ), `frames` (par image suivie : `t`, `corners`, `confidence` de 0 à 1 et
//! `state` : `reliable` ou `doubtful`), `lost` (vrai si le suivi s'est arrêté avant la fin).

use crate::frames::{Failure, FrameSet};
use crate::geometry::Homography;
use crate::image::{GrayFrame, Plane, Point};
use crate::lk::Pyramid;
use crate::protocol::region_params;
use crate::region::{Confidence, RegionError, RegionTracker, TrackMode};
use nalgebra::{SMatrix, SVector};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SurfaceRequest {
    frames: String,
    /// `forward` : de la première image du lot à la dernière ; `backward` : l'inverse.
    direction: String,
    /// Images analysées au plus après celle de départ (toutes par défaut).
    steps: Option<usize>,
    /// Haut gauche, haut droite, bas droite, bas gauche (pixels du lot).
    corners: [[f64; 2]; 4],
}

fn bad_params(error: serde_json::Error) -> Failure {
    Failure::new("bad_params", error.to_string())
}

/// Arrondi au millième : la précision du suivi, sans alourdir la réponse.
fn r3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn corners_json(corners: &[Point; 4]) -> Value {
    json!(corners.map(|c| [r3(c.x), r3(c.y)]))
}

/// Marge (pixels du lot) entre les bords de la surface et les points suivis : un peu plus que le
/// rayon de la fenêtre de Lucas-Kanade (7 px).
const INSET: f64 = 9.0;

/// Homographie du carré unité vers le quadrilatère `q` (haut gauche, haut droite, bas droite, bas
/// gauche) : `(0, 0)` → haut gauche, `(1, 1)` → bas droite.
fn from_unit_square(q: &[Point; 4]) -> Option<Homography> {
    let unit = [
        Point::new(0.0, 0.0),
        Point::new(1.0, 0.0),
        Point::new(1.0, 1.0),
        Point::new(0.0, 1.0),
    ];
    Homography::fit(&unit, q)
}

/// Le quadrilatère rentré de `INSET` pixels de chaque bord (au plus d'un cinquième de chaque côté
/// pour une petite surface), en suivant sa perspective.
fn inset(q: &[Point; 4]) -> [Point; 4] {
    let Some(h) = from_unit_square(q) else {
        return *q;
    };
    let width = q[0].distance(q[1]).min(q[3].distance(q[2]));
    let height = q[0].distance(q[3]).min(q[1].distance(q[2]));
    let sx = (INSET / width.max(1.0)).min(0.2);
    let sy = (INSET / height.max(1.0)).min(0.2);
    [
        h.apply(Point::new(sx, sy)),
        h.apply(Point::new(1.0 - sx, sy)),
        h.apply(Point::new(1.0 - sx, 1.0 - sy)),
        h.apply(Point::new(sx, 1.0 - sy)),
    ]
}

/// Échantillons de l'image de départ pris dans la surface : la référence du recalage direct.
struct Template {
    /// Points échantillonnés, en coordonnées normalisées (centre de la surface en 0, demi-taille
    /// 1) : les 8 paramètres restent du même ordre de grandeur, le système reste bien posé.
    points: Vec<Point>,
    values: Vec<f64>,
    /// Pixels de l'image de départ → coordonnées normalisées.
    normalize: Homography,
}

/// Échantillons visés dans la surface : assez pour la précision, peu pour la vitesse.
const TEMPLATE_SAMPLES: f64 = 12_000.0;
/// Itérations de Gauss-Newton au plus par image.
const ALIGN_ITERATIONS: usize = 12;
/// Seuil de Huber sur l'écart de luminosité (0 à 1) : un reflet ou un objet devant compte moins.
const HUBER: f64 = 0.04;

impl Template {
    /// Échantillons de `image` dans le quadrilatère `q` (déjà rentré des bords), sur une grille.
    fn new(image: &Plane, q: &[Point; 4]) -> Option<Template> {
        let x0 = q.iter().map(|p| p.x).fold(f64::INFINITY, f64::min).floor();
        let x1 = q
            .iter()
            .map(|p| p.x)
            .fold(f64::NEG_INFINITY, f64::max)
            .ceil();
        let y0 = q.iter().map(|p| p.y).fold(f64::INFINITY, f64::min).floor();
        let y1 = q
            .iter()
            .map(|p| p.y)
            .fold(f64::NEG_INFINITY, f64::max)
            .ceil();
        let step = (((x1 - x0) * (y1 - y0)) / TEMPLATE_SAMPLES).sqrt().max(1.0);
        let center = Point::new((x0 + x1) / 2.0, (y0 + y1) / 2.0);
        let half = ((x1 - x0).max(y1 - y0) / 2.0).max(1.0);
        let normalize = Homography {
            m: [
                1.0 / half,
                0.0,
                -center.x / half,
                0.0,
                1.0 / half,
                -center.y / half,
                0.0,
                0.0,
                1.0,
            ],
        };
        let mut points = Vec::new();
        let mut values = Vec::new();
        let mut y = y0;
        while y <= y1 {
            let mut x = x0;
            while x <= x1 {
                let p = Point::new(x, y);
                if inside_quad(p, q) && image.contains(x, y, 1.0) {
                    points.push(normalize.apply(p));
                    values.push(f64::from(image.sample(x, y)));
                }
                x += step;
            }
            y += step;
        }
        (points.len() >= 200).then_some(Template {
            points,
            values,
            normalize,
        })
    }

    /// Recale la surface dans `next` (image et gradients) en partant de `guess` (image de départ
    /// → `next`). Rend la nouvelle homographie et la ressemblance (corrélation normalisée), ou
    /// `None` si le recalage ne converge pas ou voit trop peu de la surface.
    fn align(
        &self,
        next: (&Plane, &Plane, &Plane),
        guess: &Homography,
    ) -> Option<(Homography, f64)> {
        let (image, gx, gy) = next;
        let back = self.normalize.inverse()?;
        // `h` va des coordonnées normalisées à `next` ; ses 8 premiers coefficients sont les
        // inconnues (le 9e reste à 1).
        let mut h = back.then(guess)?;
        let (mut gain, mut offset) = (1.0, 0.0);
        let unit = [
            Point::new(-1.0, -1.0),
            Point::new(1.0, -1.0),
            Point::new(1.0, 1.0),
            Point::new(-1.0, 1.0),
        ];
        let mut converged = false;
        for _ in 0..ALIGN_ITERATIONS {
            let mut jtj = SMatrix::<f64, 10, 10>::zeros();
            let mut jtr = SVector::<f64, 10>::zeros();
            let mut used = 0usize;
            let m = h.m;
            for (p, t) in self.points.iter().zip(&self.values) {
                let w = m[6] * p.x + m[7] * p.y + 1.0;
                if w.abs() < 1e-9 {
                    continue;
                }
                let u = (m[0] * p.x + m[1] * p.y + m[2]) / w;
                let v = (m[3] * p.x + m[4] * p.y + m[5]) / w;
                if !image.contains(u, v, 1.0) {
                    continue;
                }
                let i = f64::from(image.sample(u, v));
                let (dx, dy) = (
                    gain * f64::from(gx.sample(u, v)),
                    gain * f64::from(gy.sample(u, v)),
                );
                let r = gain * i + offset - t;
                // Dérivées de (u, v) par rapport aux 8 coefficients, multipliées par le gradient.
                let j = SVector::<f64, 10>::from_column_slice(&[
                    dx * p.x / w,
                    dx * p.y / w,
                    dx / w,
                    dy * p.x / w,
                    dy * p.y / w,
                    dy / w,
                    -(dx * u + dy * v) * p.x / w,
                    -(dx * u + dy * v) * p.y / w,
                    i,
                    1.0,
                ]);
                let weight = if r.abs() <= HUBER {
                    1.0
                } else {
                    HUBER / r.abs()
                };
                jtj += j * j.transpose() * weight;
                jtr += j * (r * weight);
                used += 1;
            }
            if used * 2 < self.points.len() {
                return None;
            }
            let delta = jtj.cholesky()?.solve(&(-jtr));
            let before = unit.map(|c| h.apply(c));
            let mut next_m = h.m;
            for (k, value) in next_m.iter_mut().take(8).enumerate() {
                *value += delta[k];
            }
            h = Homography { m: next_m };
            gain += delta[8];
            offset += delta[9];
            let moved = unit
                .iter()
                .zip(before)
                .map(|(c, b)| h.apply(*c).distance(b))
                .fold(0.0, f64::max);
            if !moved.is_finite() {
                return None;
            }
            if moved < 0.005 {
                converged = true;
                break;
            }
        }
        // Pas convergé : un dernier pas encore grand dit que le recalage ne tient pas.
        if !converged {
            return None;
        }
        let model = self.normalize.then(&h)?;
        Some((model, self.correlation(image, &h)))
    }

    /// Corrélation normalisée entre la référence et `image` lue à travers `h` (normalisé → image).
    fn correlation(&self, image: &Plane, h: &Homography) -> f64 {
        let mut pairs = Vec::with_capacity(self.points.len());
        for (p, t) in self.points.iter().zip(&self.values) {
            let q = h.apply(*p);
            if image.contains(q.x, q.y, 1.0) {
                pairs.push((*t, f64::from(image.sample(q.x, q.y))));
            }
        }
        let n = pairs.len() as f64;
        if n < 2.0 {
            return 0.0;
        }
        let (ma, mb) = pairs
            .iter()
            .fold((0.0, 0.0), |(a, b), (x, y)| (a + x / n, b + y / n));
        let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
        for (x, y) in &pairs {
            ab += (x - ma) * (y - mb);
            aa += (x - ma) * (x - ma);
            bb += (y - mb) * (y - mb);
        }
        if aa <= 1e-12 || bb <= 1e-12 {
            return 0.0;
        }
        ab / (aa * bb).sqrt()
    }
}

fn cross(o: Point, a: Point, b: Point) -> f64 {
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

fn inside_quad(p: Point, q: &[Point; 4]) -> bool {
    let signs: Vec<f64> = (0..4).map(|i| cross(q[i], q[(i + 1) % 4], p)).collect();
    signs.iter().all(|&s| s >= 0.0) || signs.iter().all(|&s| s <= 0.0)
}

/// `track_surface` : voir l'en-tête du module.
pub fn track_surface(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: SurfaceRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    let backward = match p.direction.as_str() {
        "forward" => false,
        "backward" => true,
        _ => return Err(Failure::new("bad_params", "direction: forward or backward")),
    };
    if p.corners.iter().flatten().any(|v| !v.is_finite()) {
        return Err(Failure::new("bad_params", "corners must be finite numbers"));
    }
    let corners = p.corners.map(|[x, y]| Point::new(x, y));
    let mut set = FrameSet::open(work_dir, &p.frames)?;
    let total = set.count;
    // Ordre des images analysées : la première est celle où la surface est posée.
    let order: Vec<usize> = if backward {
        (0..total).rev().collect()
    } else {
        (0..total).collect()
    };
    let wanted = p.steps.map_or(total, |s| (s + 1).min(total));
    let first = set
        .frame_at(order[0])?
        .ok_or_else(|| Failure::new("bad_header", "no frames"))?;
    let inner = inset(&corners);
    let params = region_params(set.width, set.height);
    let mut tracker = RegionTracker::with_origin(&first, inner, inner, TrackMode::Planar, params)
        .map_err(|e| match e {
        RegionError::InvalidFrame => Failure::new(
            "bad_region",
            "the surface is outside the image or too small",
        ),
        RegionError::TooUniform => {
            Failure::new("too_uniform", "the surface is too uniform to be tracked")
        }
    })?;
    let template = Template::new(&Plane::from_frame(&first), &inner);
    // Mouvement du premier étage à l'image précédente, et la surface retenue à cette image (les
    // deux : image de départ → image), pour prédire la suivante sans reprendre sa dérive.
    let mut previous_track = Homography::IDENTITY;
    let mut previous = Homography::IDENTITY;
    progress(1.0 / wanted as f64);
    let mut frames = Vec::new();
    let mut lost = false;
    for (n, &index) in order.iter().enumerate().take(wanted).skip(1) {
        // En arrière, chaque image se lit à sa place ; en avant, à la suite.
        let frame: Option<GrayFrame> = if backward {
            set.frame_at(index)?
        } else {
            set.next_frame()?
        };
        let Some(frame) = frame else { break };
        let step = tracker.step(&frame);
        if step.confidence == Confidence::Lost {
            lost = true;
            break;
        }
        let Some(track) = Homography::fit(&inner, &step.pose.corners) else {
            lost = true;
            break;
        };
        // Prédiction : la surface retenue, puis le mouvement mesuré depuis l'image précédente.
        let guess = previous_track
            .inverse()
            .and_then(|back| previous.then(&back))
            .and_then(|h| h.then(&track))
            .unwrap_or(track);
        let level = Pyramid::new(&frame, 1);
        let base = level.base();
        let aligned = template
            .as_ref()
            .and_then(|t| t.align((&base.image, &base.gx, &base.gy), &guess));
        let (model, confidence) = match aligned {
            // Recalage proche de la prédiction (moins de 3 px aux coins) : sinon il a décroché.
            Some((h, c)) if corners_gap(&h, &guess, &corners) < 3.0 => (h, c),
            _ => (track, step.correlation),
        };
        previous_track = track;
        previous = model;
        let found = corners.map(|c| model.apply(c));
        let state = if step.confidence == Confidence::Reliable {
            "reliable"
        } else {
            "doubtful"
        };
        frames.push(json!({
            "t": set.timestamps[index],
            "corners": corners_json(&found),
            "confidence": r3(confidence.clamp(0.0, 1.0)),
            "state": state,
        }));
        progress((n + 1) as f64 / wanted as f64);
    }
    progress(1.0);
    Ok(json!({
        "width": set.width,
        "height": set.height,
        "start": set.timestamps[order[0]],
        "frames": frames,
        "lost": lost,
    }))
}

/// Plus grand écart (pixels) entre les coins `corners` vus par deux homographies.
fn corners_gap(a: &Homography, b: &Homography, corners: &[Point; 4]) -> f64 {
    corners
        .iter()
        .map(|c| a.apply(*c).distance(b.apply(*c)))
        .fold(0.0, f64::max)
}

#[cfg(test)]
mod tests {
    use crate::image::{GrayFrame, Point};
    use crate::protocol::handle_line;
    use crate::synthetic::{Texture, apply_h, render_homography};
    use nalgebra::Matrix3;
    use serde_json::{Value, json};
    use std::path::{Path, PathBuf};

    const W: usize = 240;
    const H: usize = 160;

    fn work_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("trackine-surface-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dossier de test");
        dir
    }

    fn write_set(dir: &Path, frames: &[GrayFrame]) {
        let mut raw = Vec::new();
        for f in frames {
            raw.extend_from_slice(&f.data);
        }
        std::fs::write(dir.join("frames-1.raw"), raw).expect("raw");
        let header = json!({
            "raw": "frames-1.raw",
            "count": frames.len(),
            "width": frames[0].width,
            "height": frames[0].height,
            "format": "gray",
            "timestamps": (0..frames.len()).map(|i| i as f64 / 10.0).collect::<Vec<_>>(),
        });
        std::fs::write(dir.join("frames-1.json"), header.to_string()).expect("json");
    }

    fn send(dir: &Path, params: Value) -> Value {
        let line = json!({ "id": 1, "method": "track_surface", "params": params }).to_string();
        let mut last = Value::Null;
        handle_line(dir, &line, &mut |v| last = v);
        last
    }

    /// Une surface qui glisse, tourne un peu et bascule en perspective.
    fn truth(k: usize) -> Matrix3<f64> {
        let t = k as f64;
        Matrix3::new(
            1.0 + 0.008 * t,
            0.008 * t,
            1.5 * t,
            -0.004 * t,
            1.0 - 0.004 * t,
            0.8 * t,
            0.0001 * t,
            -0.00006 * t,
            1.0,
        )
    }

    const SURFACE: [Point; 4] = [
        Point { x: 70.0, y: 45.0 },
        Point { x: 160.0, y: 45.0 },
        Point { x: 160.0, y: 115.0 },
        Point { x: 70.0, y: 115.0 },
    ];

    fn corners_of(frame: &Value) -> Vec<Point> {
        frame["corners"]
            .as_array()
            .expect("coins")
            .iter()
            .map(|c| Point::new(c[0].as_f64().unwrap_or(0.0), c[1].as_f64().unwrap_or(0.0)))
            .collect()
    }

    fn worst(found: &[Point], k: usize) -> f64 {
        found
            .iter()
            .zip(SURFACE)
            .map(|(f, s)| f.distance(apply_h(&truth(k), s)))
            .fold(0.0, f64::max)
    }

    fn surface_json(k: usize) -> Value {
        json!(SURFACE.map(|s| {
            let p = apply_h(&truth(k), s);
            [p.x, p.y]
        }))
    }

    #[test]
    fn a_surface_is_followed_forward_with_its_four_corners() {
        let dir = work_dir("forward");
        let tex = Texture::new(31);
        let frames: Vec<GrayFrame> = (0..10)
            .map(|k| render_homography(&tex, W, H, &truth(k)))
            .collect();
        write_set(&dir, &frames);
        let reply = send(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward", "corners": surface_json(0) }),
        );
        let result = &reply["result"];
        assert_eq!(result["start"], 0.0);
        assert_eq!(result["lost"], false);
        let found = result["frames"].as_array().expect("images");
        assert_eq!(found.len(), 9);
        for (i, f) in found.iter().enumerate() {
            let e = worst(&corners_of(f), i + 1);
            assert!(e < 0.5, "image {} : pire coin {e} px", i + 1);
            assert!(f["confidence"].as_f64().unwrap_or(0.0) > 0.75);
        }
    }

    #[test]
    fn a_surface_that_grows_by_half_keeps_its_corners_without_drift() {
        // Agrandie de 50 % en 40 images, autour du centre de la surface : au-delà de 10 %, le
        // premier étage ne se compare plus à l'image de départ ; le recalage direct, si.
        let grow = |k: usize| {
            let s = 1.0 + 0.0125 * k as f64;
            let (cx, cy) = (115.0, 80.0);
            Matrix3::new(
                s,
                0.0,
                cx * (1.0 - s),
                0.0,
                s,
                cy * (1.0 - s),
                0.0,
                0.0,
                1.0,
            )
        };
        let small = [
            Point::new(85.0, 60.0),
            Point::new(145.0, 60.0),
            Point::new(145.0, 100.0),
            Point::new(85.0, 100.0),
        ];
        let dir = work_dir("grow");
        let tex = Texture::new(34);
        let frames: Vec<GrayFrame> = (0..=40)
            .map(|k| render_homography(&tex, W, H, &grow(k)))
            .collect();
        write_set(&dir, &frames);
        let reply = send(
            &dir,
            json!({
                "frames": "frames-1.json",
                "direction": "forward",
                "corners": small.map(|p| [p.x, p.y]),
            }),
        );
        let found = reply["result"]["frames"].as_array().expect("images");
        assert_eq!(found.len(), 40);
        let last = corners_of(&found[39]);
        let worst = last
            .iter()
            .zip(small)
            .map(|(f, s)| f.distance(apply_h(&grow(40), s)))
            .fold(0.0, f64::max);
        assert!(worst < 0.1, "pire coin {worst} px");
    }

    #[test]
    fn a_surface_is_followed_backward_one_step_at_a_time() {
        let dir = work_dir("backward");
        let tex = Texture::new(32);
        let frames: Vec<GrayFrame> = (0..6)
            .map(|k| render_homography(&tex, W, H, &truth(k)))
            .collect();
        write_set(&dir, &frames);
        let reply = send(
            &dir,
            json!({
                "frames": "frames-1.json",
                "direction": "backward",
                "steps": 1,
                "corners": surface_json(5),
            }),
        );
        let result = &reply["result"];
        assert_eq!(result["start"], 0.5);
        let found = result["frames"].as_array().expect("images");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0]["t"], 0.4);
        assert!(worst(&corners_of(&found[0]), 4) < 0.5);
    }

    #[test]
    fn a_surface_that_disappears_stops_the_tracking() {
        let dir = work_dir("lost");
        let tex = Texture::new(33);
        let other = Texture::new(99);
        let mut frames: Vec<GrayFrame> = (0..4)
            .map(|k| render_homography(&tex, W, H, &truth(k)))
            .collect();
        // Plan suivant : une autre image, la surface n'y est plus.
        frames.push(render_homography(&other, W, H, &truth(4)));
        write_set(&dir, &frames);
        let reply = send(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward", "corners": surface_json(0) }),
        );
        let result = &reply["result"];
        assert_eq!(result["lost"], true);
        assert_eq!(result["frames"].as_array().map(Vec::len), Some(3));
    }

    #[test]
    fn bad_surfaces_are_refused_with_clear_codes() {
        let dir = work_dir("bad");
        let flat = GrayFrame::from_fn(W, H, |_, _| 0.5);
        write_set(&dir, &[flat.clone(), flat]);
        let uniform = send(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward", "corners": surface_json(0) }),
        );
        assert_eq!(uniform["error"]["code"], "too_uniform");
        let outside = send(
            &dir,
            json!({
                "frames": "frames-1.json",
                "direction": "forward",
                "corners": [[-50, -50], [10, -50], [10, 10], [-50, 10]],
            }),
        );
        assert_eq!(outside["error"]["code"], "bad_region");
        let sideways = send(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "up", "corners": surface_json(0) }),
        );
        assert_eq!(sideways["error"]["code"], "bad_params");
    }
}
