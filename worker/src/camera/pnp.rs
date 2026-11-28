//! Pose d'une image à partir de points 3D déjà connus (PnP) : RANSAC à graine fixe dont chaque
//! tirage de 4 points part de la pose d'une image voisine (dans une vidéo, la caméra bouge peu
//! d'une image à l'autre), puis moindres carrés de Gauss-Newton sur tous les points gardés.
//! Marche aussi quand tous les points sont sur un même plan (le sol), contrairement au DLT.

use super::math::{Lens, Pose, project_with_derivatives};
use crate::geometry::{RansacParams, ransac};
use crate::image::Point;
use nalgebra::{SMatrix, SVector, Vector3};

type M7 = SMatrix<f64, 7, 7>;
type V7 = SVector<f64, 7>;

/// Ce que l'on sait de la focale pendant le calcul d'une pose.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum FocalPrior {
    /// Focale connue : seule la pose bouge.
    Fixed,
    /// Focale libre (zoom), rappelée vers sa valeur de départ avec ce poids (pixels de résidu
    /// par 1 % d'écart).
    Free { weight: f64 },
}

/// Pose (et focale) qui minimise l'erreur de reprojection des `points` vus en `pixels`.
/// Les résidus au-delà de `huber` pixels comptent moins (perte de Huber).
pub fn refine_pose(
    start: &Pose,
    lens: &Lens,
    focal: FocalPrior,
    points: &[Vector3<f64>],
    pixels: &[Point],
    iterations: usize,
    huber: f64,
) -> (Pose, Lens) {
    let mut pose = *start;
    let mut lens = *lens;
    let f0 = lens.f;
    let mut lambda = 1e-4;
    let cost = |pose: &Pose, lens: &Lens| -> f64 {
        let mut c = 0.0;
        for (x, p) in points.iter().zip(pixels) {
            c += match lens.project(pose, x) {
                Some(q) => huber_cost(q.distance(*p), huber),
                None => huber_cost(1e3, huber),
            };
        }
        if let FocalPrior::Free { weight } = focal {
            let r = weight * 100.0 * (lens.f - f0) / f0;
            c += 0.5 * r * r;
        }
        c
    };
    let mut current = cost(&pose, &lens);
    for _ in 0..iterations {
        let mut h = M7::zeros();
        let mut g = V7::zeros();
        for (x, p) in points.iter().zip(pixels) {
            let Some(proj) = project_with_derivatives(&pose, &lens, x) else {
                continue;
            };
            let r = proj.uv - nalgebra::Vector2::new(p.x, p.y);
            let w = huber_weight(r.norm(), huber);
            let mut j = SMatrix::<f64, 2, 7>::zeros();
            j.fixed_view_mut::<2, 6>(0, 0).copy_from(&proj.d_pose);
            if matches!(focal, FocalPrior::Free { .. }) {
                j.set_column(6, &proj.d_focal);
            }
            h += j.transpose() * j * w;
            g += j.transpose() * r * w;
        }
        if let FocalPrior::Free { weight } = focal {
            let k = weight * 100.0 / f0;
            h[(6, 6)] += k * k;
            g[6] += k * k * (lens.f - f0);
        } else {
            h[(6, 6)] = 1.0;
            g[6] = 0.0;
        }
        // Levenberg-Marquardt : on amortit jusqu'à trouver un pas qui baisse le coût.
        let mut improved = false;
        for _ in 0..6 {
            let mut damped = h;
            for k in 0..7 {
                damped[(k, k)] += lambda * (h[(k, k)] + 1e-9);
            }
            let Some(chol) = damped.cholesky() else {
                lambda *= 10.0;
                continue;
            };
            let step = -chol.solve(&g);
            let next_pose = pose.nudged(
                &Vector3::new(step[0], step[1], step[2]),
                &Vector3::new(step[3], step[4], step[5]),
            );
            let mut next_lens = lens;
            next_lens.f = (lens.f + step[6]).max(1.0);
            let next = cost(&next_pose, &next_lens);
            if next < current {
                pose = next_pose;
                lens = next_lens;
                let gain = current - next;
                current = next;
                lambda = (lambda / 4.0).max(1e-9);
                improved = gain > 1e-10 * current.max(1e-12);
                break;
            }
            lambda *= 8.0;
        }
        if !improved {
            break;
        }
    }
    (pose, lens)
}

/// Coût de Huber d'un résidu de norme `r`.
pub(crate) fn huber_cost(r: f64, delta: f64) -> f64 {
    if r <= delta {
        0.5 * r * r
    } else {
        delta * (r - 0.5 * delta)
    }
}

/// Poids des moindres carrés repondérés qui donne la perte de Huber.
pub(crate) fn huber_weight(r: f64, delta: f64) -> f64 {
    if r <= delta { 1.0 } else { delta / r }
}

/// Pose robuste d'une image : `prior` = pose d'une image voisine déjà résolue.
/// Renvoie la pose, l'optique et les points gardés (erreur sous `threshold` pixels).
pub fn ransac_pose(
    prior: &Pose,
    lens: &Lens,
    focal: FocalPrior,
    points: &[Vector3<f64>],
    pixels: &[Point],
    threshold: f64,
    seed: u64,
) -> Option<(Pose, Lens, Vec<bool>)> {
    if points.len() < 6 {
        return None;
    }
    let params = RansacParams {
        threshold,
        max_iterations: 200,
        seed,
    };
    // Chaque tirage : 4 points, quelques pas de Gauss-Newton depuis la pose voisine.
    let robust = ransac(
        points.len(),
        4,
        &params,
        true,
        |idx| {
            let xs: Vec<Vector3<f64>> = idx.iter().map(|&i| points[i]).collect();
            let ps: Vec<Point> = idx.iter().map(|&i| pixels[i]).collect();
            Some(refine_pose(prior, lens, focal, &xs, &ps, 8, 1e9))
        },
        |(pose, lens), i| {
            lens.project(pose, &points[i])
                .map_or(f64::INFINITY, |q| q.distance(pixels[i]))
        },
    )?;
    let (robust_pose, robust_lens) = robust.model;
    // Pose finale sur tous les points gardés (focale libre si demandée).
    let xs: Vec<Vector3<f64>> = (0..points.len())
        .filter(|&i| robust.inliers[i])
        .map(|i| points[i])
        .collect();
    let ps: Vec<Point> = (0..points.len())
        .filter(|&i| robust.inliers[i])
        .map(|i| pixels[i])
        .collect();
    let (pose, lens) = refine_pose(
        &robust_pose,
        &robust_lens,
        focal,
        &xs,
        &ps,
        30,
        threshold * 0.5,
    );
    let inliers: Vec<bool> = (0..points.len())
        .map(|i| {
            lens.project(&pose, &points[i])
                .is_some_and(|q| q.distance(pixels[i]) < threshold)
        })
        .collect();
    Some((pose, lens, inliers))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::math::rotation;
    use crate::rng::Rng;

    fn setup(truth: &Pose, lens: &Lens, outliers: usize) -> (Vec<Vector3<f64>>, Vec<Point>) {
        let mut rng = Rng::new(9);
        let mut xs = Vec::new();
        let mut ps = Vec::new();
        for k in 0..80 {
            // Sol plat (y = 1,5) : un cas où le DLT échoue.
            let x = Vector3::new(rng.unit() * 6.0 - 3.0, 1.5, rng.unit() * 8.0 + 3.0);
            let Some(mut p) = lens.project(truth, &x) else {
                continue;
            };
            if k < outliers {
                p = Point::new(p.x + 40.0, p.y - 25.0);
            }
            xs.push(x);
            ps.push(Point::new(
                p.x + 0.2 * rng.gaussian(),
                p.y + 0.2 * rng.gaussian(),
            ));
        }
        (xs, ps)
    }

    #[test]
    fn pose_is_found_from_a_nearby_guess_even_with_outliers() {
        let lens = Lens {
            f: 450.0,
            cx: 240.0,
            cy: 135.0,
        };
        let truth = Pose::from_center(
            rotation(&Vector3::new(0.03, 0.12, -0.02)),
            Vector3::new(0.4, -0.1, 0.3),
        );
        let (xs, ps) = setup(&truth, &lens, 15);
        let guess = Pose::from_center(
            rotation(&Vector3::new(0.0, 0.08, 0.0)),
            Vector3::new(0.3, 0.0, 0.2),
        );
        let (pose, _, inliers) =
            ransac_pose(&guess, &lens, FocalPrior::Fixed, &xs, &ps, 2.0, 3).expect("pose");
        assert!((pose.center() - truth.center()).norm() < 0.02);
        assert!(inliers.iter().take(15).all(|&i| !i));
    }

    #[test]
    fn a_free_focal_follows_a_zoom() {
        let lens = Lens {
            f: 450.0,
            cx: 240.0,
            cy: 135.0,
        };
        let zoomed = Lens { f: 520.0, ..lens };
        let truth = Pose::from_center(
            rotation(&Vector3::new(0.1, 0.05, 0.0)),
            Vector3::new(0.2, -0.4, 0.0),
        );
        let (mut xs, mut ps) = setup(&truth, &zoomed, 0);
        // Des points hors du sol, à d'autres profondeurs : focale et distance se distinguent.
        for k in 0..30 {
            let x = Vector3::new(-2.0 + 0.13 * k as f64, -1.0 + 0.05 * k as f64, 12.0);
            if let Some(p) = zoomed.project(&truth, &x) {
                xs.push(x);
                ps.push(p);
            }
        }
        let (_, found, _) = ransac_pose(
            &truth,
            &lens,
            FocalPrior::Free { weight: 0.01 },
            &xs,
            &ps,
            2.0,
            3,
        )
        .expect("pose");
        assert!((found.f - 520.0).abs() < 5.0, "{}", found.f);
    }
}
