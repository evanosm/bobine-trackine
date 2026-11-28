//! Caméra en rotation seule (sur pied, panoramique) : sans déplacement, la profondeur des points
//! est inconnaissable, donc on ne triangule rien. Chaque image reçoit une rotation (et la focale,
//! estimée si besoin : un panoramique la révèle), les points sont des DIRECTIONS posées à une
//! distance 1 de la caméra. Les objets « posés » sur ces points restent collés au décor lointain.

use super::math::{Lens, nearest_rotation};
use super::tracks::ClipTracks;
use crate::image::Point;
use nalgebra::{Matrix3, Vector3};

/// Rotation `R` qui envoie au mieux les directions `a` sur les directions `b` (`b ≈ R·a`),
/// problème de Wahba résolu par décomposition en valeurs singulières.
pub fn fit_rotation(a: &[Vector3<f64>], b: &[Vector3<f64>]) -> Matrix3<f64> {
    let mut m = Matrix3::zeros();
    for (x, y) in a.iter().zip(b) {
        m += y.normalize() * x.normalize().transpose();
    }
    nearest_rotation(&m)
}

/// Rotation robuste entre deux images (pixels de `from` → pixels de `to`) : trois passes qui
/// écartent les mesures à plus de 2 pixels. Renvoie la rotation et l'erreur quadratique tronquée.
pub fn rotation_between(lens: &Lens, from: &[Point], to: &[Point]) -> (Matrix3<f64>, f64) {
    let a: Vec<Vector3<f64>> = from.iter().map(|&p| lens.ray(p)).collect();
    let b: Vec<Vector3<f64>> = to.iter().map(|&p| lens.ray(p)).collect();
    let mut keep = vec![true; a.len()];
    let mut r = Matrix3::identity();
    for _ in 0..3 {
        let sa: Vec<Vector3<f64>> = (0..a.len()).filter(|&i| keep[i]).map(|i| a[i]).collect();
        let sb: Vec<Vector3<f64>> = (0..a.len()).filter(|&i| keep[i]).map(|i| b[i]).collect();
        if sa.len() < 3 {
            break;
        }
        r = fit_rotation(&sa, &sb);
        for i in 0..a.len() {
            keep[i] = residual(lens, &r, &a[i], to[i]) < 2.0;
        }
    }
    let cost = (0..a.len())
        .map(|i| residual(lens, &r, &a[i], to[i]).min(3.0).powi(2))
        .sum();
    (r, cost)
}

fn residual(lens: &Lens, r: &Matrix3<f64>, ray: &Vector3<f64>, at: Point) -> f64 {
    lens.pixel(&(r * ray))
        .map_or(f64::INFINITY, |q| q.distance(at))
}

/// Correspondances entre deux images : positions des pistes vues dans les deux.
pub fn matches(
    clip: &ClipTracks,
    by_frame: &[Vec<(usize, Point)>],
    a: usize,
    b: usize,
) -> (Vec<Point>, Vec<Point>) {
    let mut from = Vec::new();
    let mut to = Vec::new();
    for &(t, p) in &by_frame[a] {
        if let Some(q) = clip.tracks[t].at(b) {
            from.push(p);
            to.push(q);
        }
    }
    (from, to)
}

/// Focale qui explique le mieux les rotations entre images clés (recherche par section dorée
/// sur le logarithme de la focale, de 0,3 à 5 fois le grand côté).
pub fn estimate_focal(
    clip: &ClipTracks,
    by_frame: &[Vec<(usize, Point)>],
    keyframes: &[usize],
    lens: &Lens,
) -> f64 {
    let pairs: Vec<(Vec<Point>, Vec<Point>)> = keyframes
        .windows(2)
        .map(|w| matches(clip, by_frame, w[0], w[1]))
        .filter(|(a, _)| a.len() >= 8)
        .collect();
    best_focal(&pairs, lens, clip.width.max(clip.height) as f64)
}

/// Focale qui explique le mieux ces paires d'images par des rotations pures.
pub fn best_focal(pairs: &[(Vec<Point>, Vec<Point>)], lens: &Lens, side: f64) -> f64 {
    let cost = |log_f: f64| -> f64 {
        let l = Lens {
            f: log_f.exp(),
            ..*lens
        };
        pairs
            .iter()
            .map(|(a, b)| rotation_between(&l, a, b).1)
            .sum()
    };
    let (mut lo, mut hi) = ((0.3 * side).ln(), (5.0 * side).ln());
    let golden = 0.618_033_988_749_895;
    let mut x1 = hi - golden * (hi - lo);
    let mut x2 = lo + golden * (hi - lo);
    let (mut c1, mut c2) = (cost(x1), cost(x2));
    for _ in 0..40 {
        if c1 < c2 {
            hi = x2;
            x2 = x1;
            c2 = c1;
            x1 = hi - golden * (hi - lo);
            c1 = cost(x1);
        } else {
            lo = x1;
            x1 = x2;
            c1 = c2;
            x2 = lo + golden * (hi - lo);
            c2 = cost(x2);
        }
    }
    (0.5 * (lo + hi)).exp()
}

/// Rotation (monde → caméra) de chaque image, la première image clé servant de repère :
/// les images clés s'enchaînent, chaque autre image est rattachée à l'image clé qui la précède.
/// `None` pour une image sans assez de points communs.
pub fn rotations(
    clip: &ClipTracks,
    by_frame: &[Vec<(usize, Point)>],
    keyframes: &[usize],
    lens: &Lens,
) -> Vec<Option<Matrix3<f64>>> {
    let mut out: Vec<Option<Matrix3<f64>>> = vec![None; clip.frame_count];
    let Some(&first) = keyframes.first() else {
        return out;
    };
    out[first] = Some(Matrix3::identity());
    let mut last_key = first;
    for &key in keyframes.iter().skip(1) {
        let (a, b) = matches(clip, by_frame, last_key, key);
        if let (Some(base), true) = (out[last_key], a.len() >= 8) {
            out[key] = Some(rotation_between(lens, &a, &b).0 * base);
            last_key = key;
        }
    }
    let mut key = first;
    for frame in 0..clip.frame_count {
        if keyframes.contains(&frame) {
            if out[frame].is_some() {
                key = frame;
            }
            continue;
        }
        if !clip.analyzed[frame] || frame < first {
            continue;
        }
        let (a, b) = matches(clip, by_frame, key, frame);
        if let (Some(base), true) = (out[key], a.len() >= 8) {
            out[frame] = Some(rotation_between(lens, &a, &b).0 * base);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::math::rotation;

    #[test]
    fn wahba_recovers_an_exact_rotation() {
        let r = rotation(&Vector3::new(0.1, -0.3, 0.05));
        let a: Vec<Vector3<f64>> = (0..10)
            .map(|k| Vector3::new(k as f64 * 0.1 - 0.5, (k % 3) as f64 * 0.2, 1.0))
            .collect();
        let b: Vec<Vector3<f64>> = a.iter().map(|x| r * x).collect();
        assert!((fit_rotation(&a, &b) - r).norm() < 1e-9);
    }
}
