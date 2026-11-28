//! Stabilisation : mouvement global de chaque image
//! (similitude robuste sur des points suivis), trajectoire cumulée, lissage, correction par
//! image et zoom de recadrage minimal qui cache les bords.
//!
//! Conventions : une similitude « image k−1 → image k » envoie un point du décor vu dans
//! l'image k−1 sur sa position dans l'image k. La correction de l'image k envoie un pixel de
//! l'image k sur sa place dans l'image stabilisée (zoom compris), en pixels.

use crate::features::good_features;
use crate::geometry::{RansacParams, Similarity, ransac_similarity};
use crate::image::{GrayFrame, Point, Rect};
use crate::lk::{LkParams, PointStatus, Pyramid, track_points};
use serde::{Deserialize, Serialize};

/// Réglages de l'estimation du mouvement global.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MotionParams {
    pub max_points: usize,
    /// Espacement minimal des points (pixels) : répartis sur toute l'image.
    pub min_distance: f64,
    pub lk: LkParams,
    pub ransac: RansacParams,
    /// Écart aller-retour maximal (pixels) d'un point gardé.
    pub forward_backward: f64,
}

impl Default for MotionParams {
    fn default() -> Self {
        Self {
            max_points: 200,
            min_distance: 10.0,
            lk: LkParams::default(),
            ransac: RansacParams {
                threshold: 1.0,
                ..RansacParams::default()
            },
            forward_backward: 0.5,
        }
    }
}

/// Mouvement global entre deux images consécutives.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameMotion {
    /// Image précédente → cette image (identité si l'estimation a échoué).
    pub transform: Similarity,
    pub inliers: usize,
    /// Faux si trop peu de points cohérents (image floue, unie, coupe) : le mouvement vaut alors
    /// l'identité.
    pub reliable: bool,
}

/// Points cohérents minimaux pour croire un mouvement global.
const MIN_MOTION_INLIERS: usize = 12;

/// Estimation du mouvement global, appelée image par image (tâche de fond).
pub struct MotionEstimator {
    params: MotionParams,
    prev: Option<Pyramid>,
}

impl MotionEstimator {
    pub fn new(params: MotionParams) -> Self {
        Self { params, prev: None }
    }

    /// Ajoute l'image suivante. Renvoie `None` pour la toute première image.
    pub fn push(&mut self, frame: &GrayFrame) -> Option<FrameMotion> {
        let next = Pyramid::new(frame, self.params.lk.levels);
        let motion = self
            .prev
            .as_ref()
            .map(|prev| estimate_motion(prev, &next, &self.params));
        self.prev = Some(next);
        motion
    }
}

fn estimate_motion(prev: &Pyramid, next: &Pyramid, params: &MotionParams) -> FrameMotion {
    let failed = FrameMotion {
        transform: Similarity::IDENTITY,
        inliers: 0,
        reliable: false,
    };
    let whole = Rect::new(0.0, 0.0, prev.width() as f64, prev.height() as f64);
    let border = params.lk.window_radius + 2;
    let points = good_features(
        prev.base(),
        &whole,
        params.max_points,
        params.min_distance,
        2,
        border,
    );
    let forward = track_points(prev, next, &points, None, &params.lk);
    let found: Vec<Point> = forward.iter().map(|t| t.position).collect();
    let backward = track_points(next, prev, &found, Some(&points), &params.lk);
    let mut src = Vec::new();
    let mut dst = Vec::new();
    for i in 0..points.len() {
        if forward[i].status == PointStatus::Tracked
            && backward[i].status != PointStatus::OutOfBounds
            && backward[i].position.distance(points[i]) < params.forward_backward
        {
            src.push(points[i]);
            dst.push(found[i]);
        }
    }
    match ransac_similarity(&src, &dst, &params.ransac) {
        Some(r) if r.inlier_count() >= MIN_MOTION_INLIERS => FrameMotion {
            transform: r.model,
            inliers: r.inlier_count(),
            reliable: true,
        },
        _ => failed,
    }
}

/// Mode de lissage.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum Smoothing {
    /// « Fluide » : garde le mouvement voulu, enlève les tremblements. `strength` = écart type
    /// du lissage gaussien, en images (l'UI place « Léger » vers 5 et « Fort » vers 40 à 30 im./s).
    Smooth { strength: f64 },
    /// « Fixe » : comme sur un trépied, la caméra ne bouge plus (position moyenne du plan).
    Locked,
}

/// Réglages de la stabilisation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StabilizeParams {
    pub smoothing: Smoothing,
    /// Zoom maximal appliqué (au-delà, des bords restent visibles).
    pub max_zoom: f64,
    /// Zoom au-delà duquel l'UI avertit et propose un lissage plus léger (120 %).
    pub warn_zoom: f64,
}

impl Default for StabilizeParams {
    fn default() -> Self {
        Self {
            smoothing: Smoothing::Smooth { strength: 15.0 },
            max_zoom: 1.5,
            warn_zoom: 1.2,
        }
    }
}

/// Résultat de la stabilisation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Stabilization {
    /// Une correction par image : pixel de l'image k → pixel de l'image stabilisée (zoom compris).
    pub corrections: Vec<Similarity>,
    /// Zoom appliqué (1 = aucun ; « zoom 108 % » = 1,08).
    pub zoom: f64,
    /// Zoom qu'il faudrait pour cacher tous les bords.
    pub needed_zoom: f64,
    /// Vrai si `needed_zoom` dépasse `max_zoom` : des bords restent visibles.
    pub zoom_capped: bool,
    /// Vrai si `needed_zoom` dépasse `warn_zoom` (120 %) : proposer un lissage plus léger.
    pub zoom_warning: bool,
}

/// Paramètres d'une similitude centrée : translation, angle, logarithme de l'échelle.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct PathPoint {
    tx: f64,
    ty: f64,
    angle: f64,
    log_scale: f64,
}

impl PathPoint {
    fn of(s: &Similarity) -> Self {
        Self {
            tx: s.tx,
            ty: s.ty,
            angle: s.angle(),
            log_scale: s.scale().ln(),
        }
    }

    fn similarity(&self) -> Similarity {
        Similarity::from_parts(self.log_scale.exp(), self.angle, self.tx, self.ty)
    }
}

/// Stabilise un plan d'après les mouvements entre images consécutives (`motions.len()` =
/// nombre d'images − 1), pour des images de `width` × `height` pixels.
pub fn stabilize(
    motions: &[Similarity],
    width: usize,
    height: usize,
    params: &StabilizeParams,
) -> Stabilization {
    let c = Point::new(width as f64 / 2.0, height as f64 / 2.0);
    let to_centered = Similarity::translation(-c.x, -c.y);
    let to_pixels = Similarity::translation(c.x, c.y);
    // Trajectoire cumulée en coordonnées centrées : image 0 → image k.
    let mut path = vec![Similarity::IDENTITY];
    for m in motions {
        let centered = to_pixels.then(m).then(&to_centered);
        let last = path[path.len() - 1];
        path.push(last.then(&centered));
    }
    let mut params_path: Vec<PathPoint> = path.iter().map(PathPoint::of).collect();
    unwrap_angles(&mut params_path);
    let smoothed = smooth_path(&params_path, params.smoothing);
    // Correction : image k → décor (inverse du cumul) → position lissée.
    let centered: Vec<Similarity> = path
        .iter()
        .zip(&smoothed)
        .map(|(cum, target)| cum.inverse().then(&target.similarity()))
        .collect();
    let needed = centered
        .iter()
        .map(|r| needed_zoom(r, width as f64, height as f64))
        .fold(1.0, f64::max);
    let zoom = needed.min(params.max_zoom).max(1.0);
    let zoom_t = Similarity::from_parts(zoom, 0.0, 0.0, 0.0);
    let corrections = centered
        .iter()
        .map(|r| to_centered.then(r).then(&zoom_t).then(&to_pixels))
        .collect();
    Stabilization {
        corrections,
        zoom,
        needed_zoom: needed,
        zoom_capped: needed > params.max_zoom,
        zoom_warning: needed > params.warn_zoom,
    }
}

/// Évite les sauts de 2π entre deux angles consécutifs.
fn unwrap_angles(path: &mut [PathPoint]) {
    use std::f64::consts::{PI, TAU};
    for i in 1..path.len() {
        let mut d = path[i].angle - path[i - 1].angle;
        while d > PI {
            d -= TAU;
        }
        while d < -PI {
            d += TAU;
        }
        path[i].angle = path[i - 1].angle + d;
    }
}

fn smooth_path(path: &[PathPoint], smoothing: Smoothing) -> Vec<PathPoint> {
    match smoothing {
        Smoothing::Locked => {
            let n = path.len().max(1) as f64;
            let mean = path.iter().fold(PathPoint::default(), |a, p| PathPoint {
                tx: a.tx + p.tx / n,
                ty: a.ty + p.ty / n,
                angle: a.angle + p.angle / n,
                log_scale: a.log_scale + p.log_scale / n,
            });
            vec![mean; path.len()]
        }
        Smoothing::Smooth { strength } => {
            let tx = gaussian_smooth(&path.iter().map(|p| p.tx).collect::<Vec<_>>(), strength);
            let ty = gaussian_smooth(&path.iter().map(|p| p.ty).collect::<Vec<_>>(), strength);
            let angle =
                gaussian_smooth(&path.iter().map(|p| p.angle).collect::<Vec<_>>(), strength);
            let scale = gaussian_smooth(
                &path.iter().map(|p| p.log_scale).collect::<Vec<_>>(),
                strength,
            );
            (0..path.len())
                .map(|i| PathPoint {
                    tx: tx[i],
                    ty: ty[i],
                    angle: angle[i],
                    log_scale: scale[i],
                })
                .collect()
        }
    }
}

/// Lissage gaussien d'écart type `sigma` (images). Aux extrémités, la courbe est prolongée par
/// symétrie centrale (`x[−i] = 2·x[0] − x[i]`) : un panoramique régulier reste intact.
pub(crate) fn gaussian_smooth(values: &[f64], sigma: f64) -> Vec<f64> {
    let n = values.len() as isize;
    if n < 2 || sigma <= 0.0 {
        return values.to_vec();
    }
    let radius = (3.0 * sigma).ceil() as isize;
    let weights: Vec<f64> = (-radius..=radius)
        .map(|k| (-(k * k) as f64 / (2.0 * sigma * sigma)).exp())
        .collect();
    let at = |i: isize| extended(values, i);
    (0..n)
        .map(|i| {
            let mut sum = 0.0;
            let mut total = 0.0;
            for (j, w) in weights.iter().enumerate() {
                sum += w * at(i + j as isize - radius);
                total += w;
            }
            sum / total
        })
        .collect()
}

/// Valeur d'indice `i` quelconque, prolongée par symétries centrales successives autour des
/// extrémités (une suite linéaire reste linéaire, même quand le noyau est plus long qu'elle).
/// Demande au moins deux valeurs.
fn extended(values: &[f64], i: isize) -> f64 {
    let last = values.len() as isize - 1;
    if i < 0 {
        2.0 * values[0] - extended(values, -i)
    } else if i > last {
        2.0 * values[last as usize] - extended(values, 2 * last - i)
    } else {
        values[i as usize]
    }
}

/// Plus petit zoom (autour du centre) tel que l'image stabilisée ne montre aucun bord : les
/// coins du cadre de sortie, ramenés dans l'image source, doivent y rester.
fn needed_zoom(correction: &Similarity, width: f64, height: f64) -> f64 {
    let inverse = correction.inverse();
    let (hw, hh) = (width / 2.0, height / 2.0);
    let covered = |z: f64| {
        [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
            .iter()
            .all(|&(x, y)| {
                let p = inverse.apply(Point::new(x / z, y / z));
                p.x.abs() <= hw + 1e-6 && p.y.abs() <= hh + 1e-6
            })
    };
    if covered(1.0) {
        return 1.0;
    }
    let (mut lo, mut hi) = (1.0, 2.0);
    while !covered(hi) {
        hi *= 2.0;
        if hi > 1e3 {
            return hi;
        }
    }
    // Dichotomie jusqu'au dix-millième.
    while hi - lo > 1e-4 {
        let mid = (lo + hi) / 2.0;
        if covered(mid) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    hi
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;
    use crate::synthetic::{Texture, render};

    const W: usize = 320;
    const H: usize = 240;

    /// Trajectoire de caméra connue (centrée) : panoramique lent + tremblement.
    fn shaky_path(n: usize, seed: u64) -> Vec<Similarity> {
        let mut rng = Rng::new(seed);
        (0..n)
            .map(|k| {
                let t = k as f64;
                Similarity::from_parts(
                    1.0 + 0.002 * rng.gaussian(),
                    0.01 * rng.gaussian(),
                    1.5 * t + 3.0 * rng.gaussian(),
                    0.3 * t + 2.0 * rng.gaussian(),
                )
            })
            .collect()
    }

    /// Mouvements entre images (en pixels) d'une trajectoire centrée.
    fn motions_of(path: &[Similarity]) -> Vec<Similarity> {
        let c = Point::new(W as f64 / 2.0, H as f64 / 2.0);
        let to_c = Similarity::translation(-c.x, -c.y);
        let to_p = Similarity::translation(c.x, c.y);
        path.windows(2)
            .map(|w| to_c.then(&w[0].inverse()).then(&w[1]).then(&to_p))
            .collect()
    }

    /// Énergie haute fréquence : somme des carrés des différences secondes de la translation.
    fn jitter_energy(path: &[Similarity]) -> f64 {
        path.windows(3)
            .map(|w| {
                let ddx = w[2].tx - 2.0 * w[1].tx + w[0].tx;
                let ddy = w[2].ty - 2.0 * w[1].ty + w[0].ty;
                ddx * ddx + ddy * ddy
            })
            .sum()
    }

    /// Trajectoire vue après correction : le décor (image 0 centrée) → image stabilisée.
    fn stabilized_path(path: &[Similarity], s: &Stabilization) -> Vec<Similarity> {
        let c = Point::new(W as f64 / 2.0, H as f64 / 2.0);
        let to_c = Similarity::translation(-c.x, -c.y);
        let to_p = Similarity::translation(c.x, c.y);
        path.iter()
            .zip(&s.corrections)
            .map(|(cum, corr)| cum.then(&to_p).then(corr).then(&to_c))
            .collect()
    }

    #[test]
    fn smooth_mode_removes_most_of_the_jitter() {
        let path = shaky_path(90, 3);
        let params = StabilizeParams::default();
        let s = stabilize(&motions_of(&path), W, H, &params);
        let before = jitter_energy(&path);
        let after = jitter_energy(&stabilized_path(&path, &s));
        eprintln!(
            "mesure : énergie haute fréquence {before:.1} → {after:.3}, zoom {:.3}",
            s.zoom
        );
        assert!(after < before * 0.02, "{before} → {after}");
        assert!(s.zoom > 1.0 && s.zoom < 1.2);
        assert!(!s.zoom_warning);
    }

    #[test]
    fn smooth_mode_keeps_a_steady_pan() {
        let path: Vec<Similarity> = (0..40)
            .map(|k| Similarity::translation(2.0 * k as f64, 0.0))
            .collect();
        let s = stabilize(&motions_of(&path), W, H, &StabilizeParams::default());
        assert!((s.zoom - 1.0).abs() < 1e-6, "zoom {}", s.zoom);
        for c in &s.corrections {
            assert!(c.tx.abs() < 1e-6 && c.ty.abs() < 1e-6);
        }
    }

    #[test]
    fn locked_mode_freezes_the_camera() {
        // Tremblement sans panoramique (le panoramique est ramené à un dixième).
        let path: Vec<Similarity> = shaky_path(30, 4)
            .iter()
            .map(|s| Similarity {
                tx: s.tx * 0.1,
                ..*s
            })
            .collect();
        let params = StabilizeParams {
            smoothing: Smoothing::Locked,
            ..StabilizeParams::default()
        };
        let s = stabilize(&motions_of(&path), W, H, &params);
        let out = stabilized_path(&path, &s);
        for o in &out[1..] {
            let p = Point::new(10.0, 20.0);
            assert!(o.apply(p).distance(out[0].apply(p)) < 1e-6);
        }
    }

    #[test]
    fn crop_zoom_hides_every_border() {
        let path = shaky_path(40, 5);
        let s = stabilize(&motions_of(&path), W, H, &StabilizeParams::default());
        for corr in &s.corrections {
            let inv = corr.inverse();
            for p in Rect::new(0.0, 0.0, W as f64, H as f64).corners() {
                let q = inv.apply(p);
                assert!(
                    q.x >= -1e-3
                        && q.y >= -1e-3
                        && q.x <= W as f64 + 1e-3
                        && q.y <= H as f64 + 1e-3
                );
            }
        }
    }

    #[test]
    fn excessive_zoom_is_capped_and_signalled() {
        // Un plan qui panoramique beaucoup, stabilisé en « Fixe » : impossible sans bords.
        let path: Vec<Similarity> = (0..30)
            .map(|k| Similarity::translation(4.0 * k as f64, 0.0))
            .collect();
        let params = StabilizeParams {
            smoothing: Smoothing::Locked,
            ..StabilizeParams::default()
        };
        let s = stabilize(&motions_of(&path), W, H, &params);
        assert!(s.needed_zoom > 1.5);
        assert!(s.zoom_capped && s.zoom_warning);
        assert!((s.zoom - 1.5).abs() < 1e-9);
    }

    #[test]
    fn motion_is_estimated_from_images() {
        let tex = Texture::new(31);
        let (w, h) = (192, 144);
        let c = Point::new(w as f64 / 2.0, h as f64 / 2.0);
        let truth = [
            Similarity::IDENTITY,
            Similarity::about(c, 1.01, 0.02, 3.4, -2.2),
            Similarity::about(c, 0.99, -0.01, -1.3, 4.1),
        ];
        let mut estimator = MotionEstimator::new(MotionParams::default());
        let mut cumulative = Similarity::IDENTITY;
        let mut worst: f64 = 0.0;
        for (k, m) in truth.iter().enumerate() {
            cumulative = cumulative.then(m);
            let inverse = cumulative.inverse();
            let frame = render(&tex, w, h, |p| inverse.apply(p));
            let motion = estimator.push(&frame);
            if k == 0 {
                assert!(motion.is_none());
                continue;
            }
            let motion = motion.expect("mouvement");
            assert!(motion.reliable);
            for p in Rect::new(0.0, 0.0, w as f64, h as f64).corners() {
                worst = worst.max(motion.transform.apply(p).distance(m.apply(p)));
            }
        }
        eprintln!("mesure : mouvement global, pire coin {worst:.4} px");
        assert!(worst < 0.1, "{worst}");
    }

    #[test]
    fn uniform_images_give_an_unreliable_identity_motion() {
        let flat = GrayFrame::from_fn(96, 96, |_, _| 0.3);
        let mut estimator = MotionEstimator::new(MotionParams::default());
        estimator.push(&flat);
        let m = estimator.push(&flat).expect("mouvement");
        assert!(!m.reliable);
        assert_eq!(m.transform, Similarity::IDENTITY);
    }
}
