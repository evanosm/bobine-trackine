//! Ajustement de faisceaux : caméras (pose, focale si inconnue) et points 3D bougent ensemble pour
//! minimiser l'erreur de reprojection (pixels), par Levenberg-Marquardt avec perte de Huber.
//!
//! Structure creuse exploitée par le complément de Schur : chaque point ne touche que ses propres
//! 3 inconnues (bloc 3 × 3 inversé à part), on élimine donc les points et on ne résout qu'un
//! système dense de la taille des CAMÉRAS (6 par caméra, plus les focales), puis on en déduit
//! le pas de chaque point. Les images clés seules passent par ici (quelques dizaines).

use super::math::{Lens, Pose, project_with_derivatives};
use super::pnp::{huber_cost, huber_weight};
use crate::image::Point;
use nalgebra::{DMatrix, DVector, Matrix3, Vector2, Vector3};

/// Une mesure : le point `point` vu par la caméra `camera` au pixel `at`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Observation {
    pub camera: usize,
    pub point: usize,
    pub at: Point,
}

/// Ce que l'ajustement peut changer à la focale.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocalMode {
    /// Focale connue : elle ne bouge pas.
    Fixed,
    /// Une seule focale inconnue pour tout le clip.
    Shared,
    /// Une focale par caméra (zoom), rappelée vers celle de la caméra voisine.
    PerCamera,
}

#[derive(Clone, Copy, Debug)]
pub struct BundleSettings {
    pub iterations: usize,
    /// Seuil de la perte de Huber (pixels).
    pub huber: f64,
    /// Caméra tenue fixe (elle fixe le repère).
    pub fixed_camera: usize,
    pub focal: FocalMode,
    /// `PerCamera` : résidu (pixels) d'un écart de 1 % entre les focales de deux caméras voisines.
    pub focal_smoothness: f64,
}

impl Default for BundleSettings {
    fn default() -> Self {
        Self {
            iterations: 20,
            huber: 1.0,
            fixed_camera: 0,
            focal: FocalMode::Fixed,
            focal_smoothness: 0.2,
        }
    }
}

/// Erreur de reprojection avant et après (moyenne quadratique, pixels).
#[derive(Clone, Copy, Debug)]
pub struct BundleReport {
    pub rms_before: f64,
    pub rms_after: f64,
}

/// Une dérivée par rapport à une inconnue côté caméras : colonne du système et sa valeur (2 lignes).
type Entry = (usize, Vector2<f64>);

/// Un point linéarisé : son bloc 3 × 3, son second membre, et ses liens avec les caméras.
struct PointBlock {
    point: usize,
    v: Matrix3<f64>,
    b: Vector3<f64>,
    /// Bloc W (caméras × point), une ligne de 3 par inconnue de caméra touchée.
    links: Vec<(usize, Vector3<f64>)>,
}

/// Où se trouvent les inconnues de chaque caméra dans le système réduit.
struct Layout {
    pose_col: Vec<Option<usize>>,
    focal_col: Vec<Option<usize>>,
    size: usize,
}

fn layout(cameras: usize, settings: &BundleSettings) -> Layout {
    let mut size = 0;
    let mut pose_col = Vec::with_capacity(cameras);
    let mut focal_col = Vec::with_capacity(cameras);
    for i in 0..cameras {
        if i == settings.fixed_camera {
            pose_col.push(None);
        } else {
            pose_col.push(Some(size));
            size += 6;
        }
        if settings.focal == FocalMode::PerCamera {
            focal_col.push(Some(size));
            size += 1;
        } else {
            focal_col.push(None);
        }
    }
    if settings.focal == FocalMode::Shared {
        focal_col = vec![Some(size); cameras];
        size += 1;
    }
    Layout {
        pose_col,
        focal_col,
        size,
    }
}

/// Erreurs de reprojection (pixels) de chaque mesure ; infinie derrière la caméra.
pub fn reprojection_errors(
    poses: &[Pose],
    lenses: &[Lens],
    points: &[Vector3<f64>],
    observations: &[Observation],
) -> Vec<f64> {
    observations
        .iter()
        .map(|o| {
            lenses[o.camera]
                .project(&poses[o.camera], &points[o.point])
                .map_or(f64::INFINITY, |q| q.distance(o.at))
        })
        .collect()
}

fn rms(errors: &[f64]) -> f64 {
    let finite: Vec<f64> = errors.iter().copied().filter(|e| e.is_finite()).collect();
    if finite.is_empty() {
        return 0.0;
    }
    (finite.iter().map(|e| e * e).sum::<f64>() / finite.len() as f64).sqrt()
}

/// Ajuste caméras, focales et points sur place. Seuls les points vus au moins deux fois bougent.
pub fn bundle_adjust(
    poses: &mut [Pose],
    lenses: &mut [Lens],
    points: &mut [Vector3<f64>],
    observations: &[Observation],
    settings: &BundleSettings,
) -> BundleReport {
    let rms_before = rms(&reprojection_errors(poses, lenses, points, observations));
    let lay = layout(poses.len(), settings);
    // Mesures regroupées par point ; un point vu une seule fois n'est pas déterminé : écarté.
    let mut by_point: Vec<Vec<usize>> = vec![Vec::new(); points.len()];
    for (k, o) in observations.iter().enumerate() {
        by_point[o.point].push(k);
    }
    by_point.iter_mut().for_each(|list| {
        if list.len() < 2 {
            list.clear();
        }
    });
    let used: Vec<usize> = (0..observations.len())
        .filter(|&k| !by_point[observations[k].point].is_empty())
        .collect();

    let cost = |poses: &[Pose], lenses: &[Lens], points: &[Vector3<f64>]| -> f64 {
        let mut c = 0.0;
        for &k in &used {
            let o = &observations[k];
            c += match lenses[o.camera].project(&poses[o.camera], &points[o.point]) {
                Some(q) => huber_cost(q.distance(o.at), settings.huber),
                None => huber_cost(1e3, settings.huber),
            };
        }
        c + smoothness_cost(lenses, settings)
    };

    let mut current = cost(poses, lenses, points);
    let mut lambda = 1e-3;
    for _ in 0..settings.iterations {
        let (h, g, blocks) = linearize(
            poses,
            lenses,
            points,
            observations,
            &by_point,
            &lay,
            settings,
        );
        let mut accepted = false;
        for _ in 0..8 {
            let Some((dc, dp)) = solve_step(&h, &g, &blocks, lambda, lay.size) else {
                lambda *= 10.0;
                continue;
            };
            let (np, nl, nx) = apply_step(poses, lenses, points, &lay, &dc, &blocks, &dp);
            let next = cost(&np, &nl, &nx);
            if next < current {
                let gain = (current - next) / current.max(1e-12);
                poses.copy_from_slice(&np);
                lenses.copy_from_slice(&nl);
                points.copy_from_slice(&nx);
                current = next;
                lambda = (lambda / 3.0).max(1e-9);
                accepted = gain > 1e-7;
                break;
            }
            lambda *= 6.0;
        }
        if !accepted {
            break;
        }
    }
    let rms_after = rms(&reprojection_errors(poses, lenses, points, observations));
    BundleReport {
        rms_before,
        rms_after,
    }
}

/// `PerCamera` : coût du rappel entre focales de caméras voisines.
fn smoothness_cost(lenses: &[Lens], settings: &BundleSettings) -> f64 {
    if settings.focal != FocalMode::PerCamera {
        return 0.0;
    }
    lenses
        .windows(2)
        .map(|pair| {
            let mean = 0.5 * (pair[0].f + pair[1].f);
            let r = settings.focal_smoothness * 100.0 * (pair[0].f - pair[1].f) / mean;
            0.5 * r * r
        })
        .sum()
}

/// Système normal linéarisé : partie caméras (`h`, second membre `g`) et un bloc par point.
fn linearize(
    poses: &[Pose],
    lenses: &[Lens],
    points: &[Vector3<f64>],
    observations: &[Observation],
    by_point: &[Vec<usize>],
    lay: &Layout,
    settings: &BundleSettings,
) -> (DMatrix<f64>, DVector<f64>, Vec<PointBlock>) {
    let mut h = DMatrix::<f64>::zeros(lay.size, lay.size);
    let mut g = DVector::<f64>::zeros(lay.size);
    let mut blocks = Vec::new();
    for (point, list) in by_point.iter().enumerate() {
        if list.is_empty() {
            continue;
        }
        let x = points[point];
        let mut block = PointBlock {
            point,
            v: Matrix3::zeros(),
            b: Vector3::zeros(),
            links: Vec::new(),
        };
        for &k in list {
            let o = &observations[k];
            let Some(p) = project_with_derivatives(&poses[o.camera], &lenses[o.camera], &x) else {
                continue;
            };
            let r = p.uv - Vector2::new(o.at.x, o.at.y);
            let w = huber_weight(r.norm(), settings.huber);
            let mut entries: Vec<Entry> = Vec::with_capacity(7);
            if let Some(c) = lay.pose_col[o.camera] {
                for j in 0..6 {
                    entries.push((c + j, p.d_pose.column(j).into()));
                }
            }
            if let Some(c) = lay.focal_col[o.camera] {
                entries.push((c, p.d_focal));
            }
            block.v += p.d_point.transpose() * p.d_point * w;
            block.b -= p.d_point.transpose() * r * w;
            for (a, ja) in &entries {
                g[*a] -= w * ja.dot(&r);
                // Ligne de W : dérivée caméra × dérivée point.
                block.links.push((*a, (p.d_point.transpose() * ja) * w));
                for (b, jb) in &entries {
                    h[(*a, *b)] += w * ja.dot(jb);
                }
            }
        }
        blocks.push(block);
    }
    if settings.focal == FocalMode::PerCamera {
        for i in 0..lenses.len().saturating_sub(1) {
            let (Some(a), Some(b)) = (lay.focal_col[i], lay.focal_col[i + 1]) else {
                continue;
            };
            let mean = 0.5 * (lenses[i].f + lenses[i + 1].f);
            let k = settings.focal_smoothness * 100.0 / mean;
            let r = k * (lenses[i].f - lenses[i + 1].f);
            h[(a, a)] += k * k;
            h[(b, b)] += k * k;
            h[(a, b)] -= k * k;
            h[(b, a)] -= k * k;
            g[a] -= k * r;
            g[b] += k * r;
        }
    }
    (h, g, blocks)
}

/// Pas de Levenberg-Marquardt amorti de `lambda` : caméras par le complément de Schur, puis points.
fn solve_step(
    h: &DMatrix<f64>,
    g: &DVector<f64>,
    blocks: &[PointBlock],
    lambda: f64,
    size: usize,
) -> Option<(DVector<f64>, Vec<Vector3<f64>>)> {
    let mut s = h.clone();
    for i in 0..size {
        s[(i, i)] += lambda * h[(i, i)] + 1e-9;
    }
    let mut rhs = g.clone();
    let mut inverses = Vec::with_capacity(blocks.len());
    for block in blocks {
        let mut v = block.v;
        for i in 0..3 {
            v[(i, i)] += lambda * block.v[(i, i)] + 1e-12;
        }
        let inv = v.try_inverse()?;
        // S −= W · V⁻¹ · Wᵀ et second membre −= W · V⁻¹ · b (V⁻¹ est symétrique).
        let ys: Vec<Vector3<f64>> = block.links.iter().map(|(_, w)| inv * w).collect();
        for ((a, _), ya) in block.links.iter().zip(&ys) {
            rhs[*a] -= ya.dot(&block.b);
            for (b, wb) in &block.links {
                s[(*a, *b)] -= ya.dot(wb);
            }
        }
        inverses.push(inv);
    }
    let dc = if size > 0 {
        s.cholesky()?.solve(&rhs)
    } else {
        DVector::zeros(0)
    };
    let dp = blocks
        .iter()
        .zip(&inverses)
        .map(|(block, inv)| {
            let mut b = block.b;
            for (a, w) in &block.links {
                b -= w * dc[*a];
            }
            inv * b
        })
        .collect();
    Some((dc, dp))
}

/// Caméras, optiques et points après un pas (copies : le pas peut être refusé).
fn apply_step(
    poses: &[Pose],
    lenses: &[Lens],
    points: &[Vector3<f64>],
    lay: &Layout,
    dc: &DVector<f64>,
    blocks: &[PointBlock],
    dp: &[Vector3<f64>],
) -> (Vec<Pose>, Vec<Lens>, Vec<Vector3<f64>>) {
    let mut np = poses.to_vec();
    let mut nl = lenses.to_vec();
    let mut nx = points.to_vec();
    for i in 0..poses.len() {
        if let Some(c) = lay.pose_col[i] {
            np[i] = poses[i].nudged(
                &Vector3::new(dc[c], dc[c + 1], dc[c + 2]),
                &Vector3::new(dc[c + 3], dc[c + 4], dc[c + 5]),
            );
        }
        if let Some(c) = lay.focal_col[i] {
            nl[i].f = (lenses[i].f + dc[c]).max(1.0);
        }
    }
    for (block, d) in blocks.iter().zip(dp) {
        nx[block.point] += d;
    }
    (np, nl, nx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::math::rotation;
    use crate::rng::Rng;

    struct Synthetic {
        poses: Vec<Pose>,
        lens: Lens,
        points: Vec<Vector3<f64>>,
        observations: Vec<Observation>,
    }

    fn synthetic(cameras: usize) -> Synthetic {
        let mut rng = Rng::new(11);
        let lens = Lens {
            f: 430.0,
            cx: 240.0,
            cy: 135.0,
        };
        let poses: Vec<Pose> = (0..cameras)
            .map(|i| {
                let k = i as f64;
                Pose::from_center(
                    rotation(&Vector3::new(0.01 * k, -0.04 * k, 0.0)),
                    Vector3::new(0.25 * k, 0.02 * k, 0.05 * k),
                )
            })
            .collect();
        let points: Vec<Vector3<f64>> = (0..150)
            .map(|_| {
                Vector3::new(
                    rng.unit() * 6.0 - 2.0,
                    rng.unit() * 3.0 - 1.5,
                    rng.unit() * 8.0 + 4.0,
                )
            })
            .collect();
        let mut observations = Vec::new();
        for (c, pose) in poses.iter().enumerate() {
            for (p, x) in points.iter().enumerate() {
                if let Some(q) = lens.project(pose, x) {
                    observations.push(Observation {
                        camera: c,
                        point: p,
                        at: Point::new(q.x + 0.3 * rng.gaussian(), q.y + 0.3 * rng.gaussian()),
                    });
                }
            }
        }
        Synthetic {
            poses,
            lens,
            points,
            observations,
        }
    }

    #[test]
    fn perturbed_cameras_and_points_go_back_to_the_noise_level() {
        let s = synthetic(6);
        let mut rng = Rng::new(2);
        let mut poses = s.poses.clone();
        for p in poses.iter_mut().skip(1) {
            *p = p.nudged(
                &Vector3::new(
                    0.01 * rng.gaussian(),
                    0.01 * rng.gaussian(),
                    0.01 * rng.gaussian(),
                ),
                &Vector3::new(
                    0.05 * rng.gaussian(),
                    0.05 * rng.gaussian(),
                    0.05 * rng.gaussian(),
                ),
            );
        }
        let mut points: Vec<Vector3<f64>> = s
            .points
            .iter()
            .map(|x| {
                x + Vector3::new(
                    0.1 * rng.gaussian(),
                    0.1 * rng.gaussian(),
                    0.1 * rng.gaussian(),
                )
            })
            .collect();
        let mut lenses = vec![s.lens; poses.len()];
        let report = bundle_adjust(
            &mut poses,
            &mut lenses,
            &mut points,
            &s.observations,
            &BundleSettings::default(),
        );
        assert!(report.rms_before > 5.0, "{}", report.rms_before);
        assert!(report.rms_after < 0.45, "{}", report.rms_after);
    }

    #[test]
    fn an_unknown_shared_focal_is_recovered() {
        let s = synthetic(8);
        let mut poses = s.poses.clone();
        let mut points = s.points.clone();
        let mut lenses = vec![Lens { f: 380.0, ..s.lens }; poses.len()];
        let settings = BundleSettings {
            iterations: 50,
            focal: FocalMode::Shared,
            ..BundleSettings::default()
        };
        let report = bundle_adjust(
            &mut poses,
            &mut lenses,
            &mut points,
            &s.observations,
            &settings,
        );
        assert!(report.rms_after < 0.45, "{}", report.rms_after);
        assert!((lenses[0].f - 430.0).abs() < 4.0, "{}", lenses[0].f);
        assert!(lenses.iter().all(|l| l.f == lenses[0].f));
    }
}
