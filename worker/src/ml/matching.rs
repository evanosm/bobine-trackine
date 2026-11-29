//! Méthode `ml_match` : correspondances XFeat entre des paires d'images d'un lot GRIS (le même
//! lot que le moteur classique), pour retrouver une surface ou amorcer la caméra.
//!
//! ```text
//! { frames, pairs: [[a, b], …], top_k?: 2048, min_cossim?: 0.82, within?: [{x, y}, …] }
//! → { pairs: [{ a, b, ta, tb, matches: [[xa, ya, xb, yb, similarité], …],
//!               homography?: [9 nombres, a → b, par lignes], inliers?: n }] }
//! ```
//!
//! Positions au pixel près, repère du moteur classique (centre du pixel 0 en 0). `within` : tracé
//! (repère de l'image `a`) dont on garde seulement les points ; avec lui, une homographie a → b
//! par RANSAC (`geometry::ransac_homography`, graine fixe) : la surface retrouvée dans `b`.

use super::runtime::{Runtime, resources_dir};
use super::xfeat::{Features, XFeat, match_mutual};
use crate::frames::{Failure, FrameSet};
use crate::geometry::{RansacParams, ransac_homography};
use crate::image::Point;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

static XFEAT: Mutex<Option<XFeat>> = Mutex::new(None);

const MAX_PAIRS: usize = 64;
const MAX_TOP_K: usize = 8192;

#[derive(Deserialize)]
struct XY {
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
struct MatchParams {
    frames: String,
    pairs: Vec<[usize; 2]>,
    #[serde(default)]
    top_k: Option<usize>,
    #[serde(default)]
    min_cossim: Option<f32>,
    #[serde(default)]
    within: Option<Vec<XY>>,
}

pub fn ml_match(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: MatchParams = serde_json::from_value(params.clone())
        .map_err(|e| Failure::new("bad_params", e.to_string()))?;
    if p.pairs.is_empty() || p.pairs.len() > MAX_PAIRS {
        return Err(Failure::new("bad_params", "pairs: 1 to 64 pairs"));
    }
    let top_k = p.top_k.unwrap_or(2048).clamp(16, MAX_TOP_K);
    let min_cossim = p.min_cossim.unwrap_or(0.82).clamp(-1.0, 1.0);
    let within: Option<Vec<Point>> = p
        .within
        .as_ref()
        .map(|o| o.iter().map(|q| Point::new(q.x, q.y)).collect());
    if within.as_ref().is_some_and(|w| w.len() < 3) {
        return Err(Failure::new("bad_params", "within needs 3 points or more"));
    }
    let mut set = FrameSet::open(work_dir, &p.frames)?;
    if p.pairs.iter().flatten().any(|i| *i >= set.count) {
        return Err(Failure::new("bad_params", "pair index out of the frames"));
    }

    let resources = resources_dir(work_dir);
    let mut guard = XFEAT.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Some(XFeat::load(Runtime::shared(&resources)?, &resources)?);
    }
    let model = guard
        .as_mut()
        .ok_or_else(|| Failure::new("ml_model", "not loaded"))?;

    // Une image vue dans plusieurs paires n'est analysée qu'une fois.
    let mut cache: HashMap<usize, Features> = HashMap::new();
    let mut out = Vec::with_capacity(p.pairs.len());
    for (k, [a, b]) in p.pairs.iter().copied().enumerate() {
        for index in [a, b] {
            // `entry` : une place vide de la table, remplie une seule fois.
            if let std::collections::hash_map::Entry::Vacant(slot) = cache.entry(index) {
                let frame = set
                    .frame_at(index)?
                    .ok_or_else(|| Failure::new("bad_header", "missing frame"))?;
                slot.insert(model.detect(&frame.data, frame.width, frame.height, top_k)?);
            }
        }
        let (fa, fb) = (&cache[&a], &cache[&b]);
        let matches: Vec<(Point, Point, f32)> = match_mutual(fa, fb, min_cossim)
            .into_iter()
            .map(|(i, j, s)| (fa.points[i], fb.points[j], s))
            .filter(|(pa, _, _)| {
                within
                    .as_ref()
                    .is_none_or(|w| crate::mask::contains(w, *pa))
            })
            .collect();
        let mut entry = json!({
            "a": a, "b": b, "ta": set.timestamps[a], "tb": set.timestamps[b],
            "matches": matches.iter().map(|(pa, pb, s)| json!([pa.x, pa.y, pb.x, pb.y, s])).collect::<Vec<_>>(),
        });
        if within.is_some() && matches.len() >= 4 {
            let src: Vec<Point> = matches.iter().map(|m| m.0).collect();
            let dst: Vec<Point> = matches.iter().map(|m| m.1).collect();
            let params = RansacParams {
                threshold: 3.0,
                ..RansacParams::default()
            };
            if let Some(found) = ransac_homography(&src, &dst, &params) {
                entry["homography"] = json!(found.model.m);
                entry["inliers"] = json!(found.inlier_count());
            }
        }
        out.push(entry);
        progress((k + 1) as f64 / p.pairs.len() as f64);
    }
    Ok(json!({ "pairs": out }))
}
