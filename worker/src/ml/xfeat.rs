//! XFeat (verlab, Apache-2.0) : points caractéristiques et descripteurs appris, sur l'image en
//! GRIS (comme le moteur classique), et correspondances par plus proches voisins mutuels.
//!
//! Sert à RETROUVER : une surface après une occultation ou un grand mouvement, une première
//! estimation de la caméra. Les points sont au pixel près ; l'affinage sous-pixel reste au
//! Lucas-Kanade du moteur classique (`lk.rs`).
//!
//! Refait `XFeat.detectAndCompute` et `XFeat.match` à l'identique (`scripts/models/xfeat/export.py`
//! écrit la référence) : image ramenée à des côtés multiples de 32 (bilinéaire), carte des points
//! (softmax des 65 canaux, 64 premiers remis en pavés 8 × 8), maxima locaux 5 × 5 au-dessus de
//! 0,05, score = carte × fiabilité, `top_k` meilleurs, descripteurs bicubiques normés. Les
//! positions passent par la même normalisation que `InterpolateSparse2d` (division par `W − 1`
//! avec `align_corners=False`) : le dernier pixel de chaque ligne y tombe hors de l'image et perd
//! son score, comme dans l'original.

use super::resample::{Plane, bilinear};
use super::runtime::{Input, Runtime, run, take};
use crate::frames::Failure;
use crate::image::Point;
use ort::session::Session;
use rayon::prelude::*;
use std::path::Path;

pub const FILES: [&str; 2] = ["xfeat/xfeat.onnx", "xfeat/xfeat_sample.onnx"];
const DIM: usize = 64;
const DETECTION_THRESHOLD: f32 = 0.05;

pub fn available(resources: &Path) -> bool {
    FILES.iter().all(|f| resources.join(f).is_file())
}

/// Points d'une image : positions (pixels de l'image donnée, origine au coin du pixel 0 comme dans
/// XFeat), scores, descripteurs normés (`DIM` par point).
#[derive(Clone, Debug, Default)]
pub struct Features {
    pub points: Vec<Point>,
    pub scores: Vec<f32>,
    pub descriptors: Vec<f32>,
}

pub struct XFeat {
    dense: Session,
    sample: Session,
}

/// Arrondi au pair le plus proche (`nearbyint` de l'échantillonnage « nearest » de PyTorch).
fn round_half_even(x: f32) -> f32 {
    let r = x.round();
    if (x - x.trunc()).abs() == 0.5 && r % 2.0 != 0.0 {
        r - x.signum()
    } else {
        r
    }
}

impl XFeat {
    pub fn load(runtime: &Runtime, resources: &Path) -> Result<XFeat, Failure> {
        if !available(resources) {
            return Err(super::runtime::missing("xfeat"));
        }
        Ok(XFeat {
            dense: runtime.session(&resources.join(FILES[0]))?,
            sample: runtime.session(&resources.join(FILES[1]))?,
        })
    }

    /// Points et descripteurs d'une image grise `width × height` (au moins 32 × 32).
    pub fn detect(
        &mut self,
        gray: &[u8],
        width: usize,
        height: usize,
        top_k: usize,
    ) -> Result<Features, Failure> {
        let (w, h) = ((width / 32) * 32, (height / 32) * 32);
        if w == 0 || h == 0 {
            return Err(Failure::new("bad_header", "frames must be 32 px or more"));
        }
        let plane = Plane::new(
            width,
            height,
            gray.iter().map(|v| f32::from(*v) / 255.0).collect(),
        );
        let image = bilinear(&plane, w, h);
        let mut out = run(
            &mut self.dense,
            vec![(
                "gray",
                Input::F32(vec![1, 1, h as i64, w as i64], image.data),
            )],
        )?;
        let heat = take(&mut out, "heat")?.data;
        let local_max = take(&mut out, "local_max")?.data;
        let rel = take(&mut out, "rel")?;
        let feats = take(&mut out, "feats")?;

        // Maxima locaux, dans l'ordre de `nonzero` (ligne par ligne).
        let mut candidates = Vec::new();
        for i in 0..w * h {
            if heat[i] == local_max[i] && heat[i] > DETECTION_THRESHOLD {
                let (x, y) = (i % w, i / w);
                // Le remplissage de XFeat met à −1 le score d'un point en (0, 0).
                if x != 0 || y != 0 {
                    candidates.push((x as f32, y as f32));
                }
            }
        }
        if candidates.is_empty() {
            return Ok(Features::default());
        }
        let (wm1, hm1) = ((w - 1) as f32, (h - 1) as f32);
        let grid: Vec<f32> = candidates
            .iter()
            .flat_map(|(x, y)| [2.0 * x / wm1 - 1.0, 2.0 * y / hm1 - 1.0])
            .collect();
        let n = candidates.len() as i64;
        let mut sampled = run(
            &mut self.sample,
            vec![
                ("feats", Input::F32(feats.shape.clone(), feats.data)),
                ("rel", Input::F32(rel.shape.clone(), rel.data)),
                ("grid", Input::F32(vec![1, n, 1, 2], grid)),
            ],
        )?;
        let desc = take(&mut sampled, "desc")?.data;
        let rel_at = take(&mut sampled, "rel_at")?.data;

        // Score = carte des points lue au plus proche (même normalisation) × fiabilité.
        let mut scored: Vec<(usize, f32)> = candidates
            .iter()
            .enumerate()
            .map(|(k, (x, y))| {
                let sx = round_half_even(x * w as f32 / wm1 - 0.5);
                let sy = round_half_even(y * h as f32 / hm1 - 0.5);
                let inside = sx >= 0.0 && sy >= 0.0 && (sx as usize) < w && (sy as usize) < h;
                let at = if inside {
                    heat[sy as usize * w + sx as usize]
                } else {
                    0.0
                };
                (k, at * rel_at[k])
            })
            .collect();
        // Tri stable par score décroissant (égalités : ordre de détection).
        scored.sort_by(|a, b| b.1.total_cmp(&a.1));
        let (rw, rh) = (width as f64 / w as f64, height as f64 / h as f64);
        let mut f = Features::default();
        for (k, score) in scored.into_iter().take(top_k) {
            if score <= 0.0 {
                break;
            }
            let (x, y) = candidates[k];
            f.points
                .push(Point::new(f64::from(x) * rw, f64::from(y) * rh));
            f.scores.push(score);
            f.descriptors
                .extend_from_slice(&desc[k * DIM..(k + 1) * DIM]);
        }
        Ok(f)
    }
}

/// Correspondances par plus proches voisins mutuels (similarité cosinus > `min_cossim`) :
/// `(indice dans a, indice dans b, similarité)`.
pub fn match_mutual(a: &Features, b: &Features, min_cossim: f32) -> Vec<(usize, usize, f32)> {
    let (na, nb) = (a.points.len(), b.points.len());
    if na == 0 || nb == 0 {
        return Vec::new();
    }
    let dot = |i: usize, j: usize| -> f32 {
        let (u, v) = (
            &a.descriptors[i * DIM..(i + 1) * DIM],
            &b.descriptors[j * DIM..(j + 1) * DIM],
        );
        u.iter().zip(v).map(|(p, q)| p * q).sum()
    };
    // Similarités ligne par ligne, une ligne par cœur (rayon) ; l'ordre des résultats est gardé.
    let rows: Vec<Vec<f32>> = (0..na)
        .into_par_iter()
        .map(|i| (0..nb).map(|j| dot(i, j)).collect())
        .collect();
    let mut best_ab = vec![(0usize, f32::NEG_INFINITY); na];
    let mut best_ba = vec![(0usize, f32::NEG_INFINITY); nb];
    for (i, row) in rows.iter().enumerate() {
        for (j, &s) in row.iter().enumerate() {
            // `>` strict : à égalité, le premier indice gagne (comme `max` de PyTorch).
            if s > best_ab[i].1 {
                best_ab[i] = (j, s);
            }
            if s > best_ba[j].1 {
                best_ba[j] = (i, s);
            }
        }
    }
    (0..na)
        .filter_map(|i| {
            let (j, s) = best_ab[i];
            (best_ba[j].0 == i && s > min_cossim).then_some((i, j, s))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn features(desc: &[[f32; 2]]) -> Features {
        let mut f = Features::default();
        for d in desc {
            f.points.push(Point::default());
            f.scores.push(1.0);
            let mut v = vec![0.0; DIM];
            v[0] = d[0];
            v[1] = d[1];
            f.descriptors.extend(v);
        }
        f
    }

    #[test]
    fn only_mutual_nearest_neighbours_above_the_threshold_match() {
        let a = features(&[[1.0, 0.0], [0.0, 1.0], [0.8, 0.6]]);
        let b = features(&[[0.0, 1.0], [1.0, 0.0]]);
        let m = match_mutual(&a, &b, 0.82);
        // a0 ↔ b1, a1 ↔ b0 ; a2 préfère b1, qui lui préfère a0.
        assert_eq!(
            m.iter().map(|(i, j, _)| (*i, *j)).collect::<Vec<_>>(),
            vec![(0, 1), (1, 0)]
        );
        assert!(match_mutual(&a, &b, 1.0).is_empty());
    }

    #[test]
    fn ties_at_one_half_round_to_even() {
        assert_eq!(round_half_even(639.5), 640.0);
        assert_eq!(round_half_even(638.5), 638.0);
        assert_eq!(round_half_even(2.4), 2.0);
    }
}
