//! Géométrie à deux vues : matrice essentielle (8 points normalisés + RANSAC à graine fixe),
//! pose relative qui en découle, et triangulation linéaire d'un point vu par plusieurs caméras.
//!
//! Les rayons sont en coordonnées normalisées (`Lens::ray` : z = 1). La matrice essentielle `E`
//! relie deux vues : `x_b^T · E · x_a = 0`, avec `E = [t]× · R` (pose de b par rapport à a).

use super::math::{Pose, angle_between, median};
use crate::geometry::{RansacParams, ransac};
use nalgebra::{DMatrix, Matrix3, Matrix4, SymmetricEigen, Vector3, Vector4};

/// Matrice essentielle à partir d'au moins 8 correspondances (`idx` dans `a` et `b`).
fn eight_point(a: &[Vector3<f64>], b: &[Vector3<f64>], idx: &[usize]) -> Option<Matrix3<f64>> {
    if idx.len() < 8 {
        return None;
    }
    // Normalisation de Hartley : centrer et ramener la distance moyenne à √2 (bien conditionné).
    let ta = normalizer(idx.iter().map(|&i| a[i]));
    let tb = normalizer(idx.iter().map(|&i| b[i]));
    let mut ata = DMatrix::<f64>::zeros(9, 9);
    for &i in idx {
        let p = ta * a[i];
        let q = tb * b[i];
        let row = [
            q.x * p.x,
            q.x * p.y,
            q.x,
            q.y * p.x,
            q.y * p.y,
            q.y,
            p.x,
            p.y,
            1.0,
        ];
        for r in 0..9 {
            for c in 0..9 {
                ata[(r, c)] += row[r] * row[c];
            }
        }
    }
    // Vecteur propre de la plus petite valeur propre de AᵀA = solution aux moindres carrés.
    let eig = SymmetricEigen::new(ata);
    let k = eig.eigenvalues.imin();
    let v = eig.eigenvectors.column(k);
    let f = Matrix3::new(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8]);
    let e = tb.transpose() * f * ta;
    Some(project_to_essential(&e))
}

/// Transformation qui centre des points et ramène leur distance moyenne au centre à √2.
fn normalizer(points: impl Iterator<Item = Vector3<f64>>) -> Matrix3<f64> {
    let list: Vec<Vector3<f64>> = points.collect();
    let n = list.len().max(1) as f64;
    let (mx, my) = (
        list.iter().map(|p| p.x).sum::<f64>() / n,
        list.iter().map(|p| p.y).sum::<f64>() / n,
    );
    let spread = list
        .iter()
        .map(|p| ((p.x - mx).powi(2) + (p.y - my).powi(2)).sqrt())
        .sum::<f64>()
        / n;
    let s = if spread > 1e-12 {
        std::f64::consts::SQRT_2 / spread
    } else {
        1.0
    };
    Matrix3::new(s, 0.0, -s * mx, 0.0, s, -s * my, 0.0, 0.0, 1.0)
}

/// Matrice essentielle la plus proche : valeurs singulières (1, 1, 0).
fn project_to_essential(e: &Matrix3<f64>) -> Matrix3<f64> {
    let svd = e.svd(true, true);
    let (Some(u), Some(v_t)) = (svd.u, svd.v_t) else {
        return *e;
    };
    u * Matrix3::from_diagonal(&Vector3::new(1.0, 1.0, 0.0)) * v_t
}

/// Erreur de Sampson (pixels, au carré près ramenée en pixels) d'une correspondance pour `e`.
pub(crate) fn sampson_pixels(
    e: &Matrix3<f64>,
    a: &Vector3<f64>,
    b: &Vector3<f64>,
    focal: f64,
) -> f64 {
    let ea = e * a;
    let etb = e.transpose() * b;
    let num = b.dot(&ea);
    let den = ea.x * ea.x + ea.y * ea.y + etb.x * etb.x + etb.y * etb.y;
    if den <= 1e-30 {
        return f64::INFINITY;
    }
    (num * num / den).sqrt() * focal
}

/// Matrice essentielle robuste. `focal` ramène l'erreur en pixels pour le seuil.
pub fn essential_ransac(
    a: &[Vector3<f64>],
    b: &[Vector3<f64>],
    focal: f64,
    threshold_px: f64,
    seed: u64,
) -> Option<(Matrix3<f64>, Vec<bool>)> {
    let params = RansacParams {
        threshold: threshold_px,
        max_iterations: 400,
        seed,
    };
    let robust = ransac(
        a.len().min(b.len()),
        8,
        &params,
        true,
        |idx| eight_point(a, b, idx),
        |e, i| sampson_pixels(e, &a[i], &b[i], focal),
    )?;
    Some((robust.model, robust.inliers))
}

/// Les quatre poses possibles d'une matrice essentielle.
fn candidate_poses(e: &Matrix3<f64>) -> Vec<Pose> {
    let svd = e.svd(true, true);
    let (Some(mut u), Some(mut v_t)) = (svd.u, svd.v_t) else {
        return Vec::new();
    };
    if u.determinant() < 0.0 {
        u = -u;
    }
    if v_t.determinant() < 0.0 {
        v_t = -v_t;
    }
    let w = Matrix3::new(0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0);
    let r1 = u * w * v_t;
    let r2 = u * w.transpose() * v_t;
    let t: Vector3<f64> = u.column(2).into();
    vec![
        Pose { r: r1, t },
        Pose { r: r1, t: -t },
        Pose { r: r2, t },
        Pose { r: r2, t: -t },
    ]
}

/// Point vu par plusieurs caméras : triangulation linéaire (DLT) sur les rayons normalisés.
pub fn triangulate(poses: &[Pose], rays: &[Vector3<f64>]) -> Option<Vector3<f64>> {
    if poses.len() < 2 || poses.len() != rays.len() {
        return None;
    }
    let mut ata = Matrix4::<f64>::zeros();
    for (pose, ray) in poses.iter().zip(rays) {
        // Lignes de la caméra P = [R | t] : x·P3 − P1 et y·P3 − P2.
        let p = |row: usize| {
            Vector4::new(
                pose.r[(row, 0)],
                pose.r[(row, 1)],
                pose.r[(row, 2)],
                pose.t[row],
            )
        };
        let l1 = p(2) * ray.x - p(0);
        let l2 = p(2) * ray.y - p(1);
        ata += l1 * l1.transpose() + l2 * l2.transpose();
    }
    let eig = SymmetricEigen::new(ata);
    let k = eig.eigenvalues.imin();
    let h = eig.eigenvectors.column(k);
    if h[3].abs() < 1e-12 {
        return None;
    }
    let x = Vector3::new(h[0] / h[3], h[1] / h[3], h[2] / h[3]);
    x.iter().all(|v| v.is_finite()).then_some(x)
}

/// Plus grand angle (radians) entre les rayons d'un point vus de chaque caméra.
pub fn parallax(poses: &[Pose], x: &Vector3<f64>) -> f64 {
    let dirs: Vec<Vector3<f64>> = poses.iter().map(|p| x - p.center()).collect();
    let mut best = 0.0f64;
    for i in 0..dirs.len() {
        for j in i + 1..dirs.len() {
            best = best.max(angle_between(&dirs[i], &dirs[j]));
        }
    }
    best
}

/// Point triangulé de chaque correspondance (`None` : écartée).
type Triangulated = Vec<Option<Vector3<f64>>>;

/// Pose relative de deux vues et points triangulés.
#[derive(Clone, Debug)]
pub struct Relative {
    /// Pose de la vue b, la vue a étant à l'origine (`Pose::identity`), translation de norme 1.
    pub pose: Pose,
    pub inliers: Vec<bool>,
    /// Points triangulés (devant les deux caméras) : `None` pour les autres.
    pub points: Vec<Option<Vector3<f64>>>,
    /// Angle médian de triangulation des points gardés (degrés).
    pub median_angle: f64,
}

impl Relative {
    pub fn triangulated(&self) -> usize {
        self.points.iter().filter(|p| p.is_some()).count()
    }
}

/// Pose relative de deux vues : matrice essentielle robuste, puis celle des quatre poses qui met
/// le plus de points devant les deux caméras.
pub fn relative_pose(
    a: &[Vector3<f64>],
    b: &[Vector3<f64>],
    focal: f64,
    threshold_px: f64,
    seed: u64,
) -> Option<Relative> {
    let (e, inliers) = essential_ransac(a, b, focal, threshold_px, seed)?;
    let origin = Pose::identity();
    let mut best: Option<(usize, Pose, Triangulated)> = None;
    for pose in candidate_poses(&e) {
        let points: Triangulated = (0..a.len())
            .map(|i| {
                if !inliers[i] {
                    return None;
                }
                let x = triangulate(&[origin, pose], &[a[i], b[i]])?;
                let in_front = x.z > 0.0 && pose.to_camera(&x).z > 0.0;
                in_front.then_some(x)
            })
            .collect();
        let count = points.iter().filter(|p| p.is_some()).count();
        if best.as_ref().is_none_or(|(c, _, _)| count > *c) {
            best = Some((count, pose, points));
        }
    }
    let (_, pose, points) = best?;
    let mut angles: Vec<f64> = points
        .iter()
        .flatten()
        .map(|x| parallax(&[origin, pose], x).to_degrees())
        .collect();
    Some(Relative {
        pose,
        inliers,
        points,
        median_angle: median(&mut angles),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::math::rotation;
    use crate::rng::Rng;

    /// Points devant deux caméras et leurs rayons, avec un bruit de `noise_px` pixels (f = 500).
    type Rays = Vec<Vector3<f64>>;

    fn scene(noise_px: f64, b: &Pose) -> (Rays, Rays, Rays) {
        let mut rng = Rng::new(5);
        let mut xs = Vec::new();
        let mut ra = Vec::new();
        let mut rb = Vec::new();
        for _ in 0..120 {
            let x = Vector3::new(
                rng.unit() * 4.0 - 2.0,
                rng.unit() * 3.0 - 1.5,
                rng.unit() * 6.0 + 3.0,
            );
            let xb = b.to_camera(&x);
            let n = noise_px / 500.0;
            ra.push(Vector3::new(
                x.x / x.z + n * rng.gaussian(),
                x.y / x.z + n * rng.gaussian(),
                1.0,
            ));
            rb.push(Vector3::new(
                xb.x / xb.z + n * rng.gaussian(),
                xb.y / xb.z + n * rng.gaussian(),
                1.0,
            ));
            xs.push(x);
        }
        (xs, ra, rb)
    }

    #[test]
    fn relative_pose_recovers_the_motion_direction_and_rotation() {
        let truth = Pose::from_center(
            rotation(&Vector3::new(0.02, -0.15, 0.01)),
            Vector3::new(1.0, 0.1, 0.2),
        );
        let (_, a, b) = scene(0.3, &truth);
        let rel = relative_pose(&a, &b, 500.0, 1.0, 1).expect("pose relative");
        let rot_err = angle_between(&(rel.pose.r * Vector3::z()), &(truth.r * Vector3::z()));
        assert!(rot_err.to_degrees() < 0.3, "{}", rot_err.to_degrees());
        let dir_err = angle_between(&rel.pose.center(), &truth.center());
        assert!(dir_err.to_degrees() < 3.0, "{}", dir_err.to_degrees());
        assert!(rel.triangulated() > 100);
        assert!(rel.median_angle > 3.0);
    }

    #[test]
    fn a_pure_rotation_gives_almost_no_triangulation_angle() {
        let truth = Pose::from_center(rotation(&Vector3::new(0.0, 0.2, 0.0)), Vector3::zeros());
        let (_, a, b) = scene(0.3, &truth);
        let angle = relative_pose(&a, &b, 500.0, 1.0, 1).map_or(0.0, |r| r.median_angle);
        assert!(angle < 0.5, "{angle}");
    }

    #[test]
    fn triangulation_of_exact_rays_finds_the_point() {
        let x = Vector3::new(0.5, -0.3, 4.0);
        let poses = [
            Pose::identity(),
            Pose::from_center(
                rotation(&Vector3::new(0.0, 0.1, 0.0)),
                Vector3::new(1.0, 0.0, 0.0),
            ),
            Pose::from_center(Matrix3::identity(), Vector3::new(0.0, 0.5, 0.5)),
        ];
        let rays: Vec<Vector3<f64>> = poses
            .iter()
            .map(|p| {
                let c = p.to_camera(&x);
                c / c.z
            })
            .collect();
        let found = triangulate(&poses, &rays).expect("point");
        assert!((found - x).norm() < 1e-9);
    }
}
