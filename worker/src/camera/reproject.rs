//! Sorties 2D d'une caméra résolue (fonctions pures, appelées par le plugin via le protocole) :
//! - un point 3D projeté à chaque image : position, échelle (∝ focale / profondeur, 1 à l'image de
//!   référence) et rotation apparente (roulis) → un objet nul de Bobine ;
//! - un plan ajusté sur des points choisis (moindres carrés, RANSAC au-delà de 3 points) et un
//!   rectangle posé dessus, dont les 4 coins sont projetés à chaque image → l'effet `corner_pin`.
//!
//! Les caméras sont celles que rend `camera_solve` : rotation caméra → monde en quaternion
//! `[w, x, y, z]`, position dans le monde, focale en pixels des images d'analyse.

use super::math::{Lens, Pose, median};
use crate::image::Point;
use crate::rng::Rng;
use nalgebra::{Matrix3, Quaternion, SymmetricEigen, UnitQuaternion, Vector3};
use serde::{Deserialize, Serialize};

/// Caméra d'une image, telle que la rend `camera_solve`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameCamera {
    /// Rotation caméra → monde, quaternion `[w, x, y, z]`.
    pub rotation: [f64; 4],
    /// Position de la caméra dans le monde.
    pub position: [f64; 3],
    /// Focale (pixels des images d'analyse).
    pub focal: f64,
    /// Faux si l'image n'a pas été résolue (ignorée ou perdue) : caméra interpolée entre ses voisines.
    #[serde(default = "yes")]
    pub solved: bool,
}

fn yes() -> bool {
    true
}

impl FrameCamera {
    pub fn from_pose(pose: &Pose, focal: f64, solved: bool) -> FrameCamera {
        // `pose.r` va du monde à la caméra : sa transposée va de la caméra au monde.
        let q = UnitQuaternion::from_matrix(&pose.r.transpose());
        let c = pose.center();
        FrameCamera {
            rotation: [q.w, q.i, q.j, q.k],
            position: [c.x, c.y, c.z],
            focal,
            solved,
        }
    }

    /// Pose monde → caméra.
    pub fn pose(&self) -> Pose {
        let [w, x, y, z] = self.rotation;
        let q = UnitQuaternion::from_quaternion(Quaternion::new(w, x, y, z));
        let to_world: Matrix3<f64> = q.to_rotation_matrix().into_inner();
        Pose::from_center(to_world.transpose(), Vector3::from(self.position))
    }

    fn lens(&self, width: usize, height: usize) -> Lens {
        Lens {
            f: self.focal,
            cx: (width as f64 - 1.0) / 2.0,
            cy: (height as f64 - 1.0) / 2.0,
        }
    }
}

/// Un point projeté à une image : position (pixels), profondeur, échelle et rotation apparentes.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct NullPose {
    pub x: f64,
    pub y: f64,
    /// Taille apparente rapportée à l'image de référence (focale / profondeur).
    pub scale: f64,
    /// Rotation apparente (radians, sens des aiguilles d'une montre à l'écran) depuis l'image de référence.
    pub rotation: f64,
}

/// Le point `x` vu à chaque image (`None` s'il est derrière la caméra, ou si l'image de
/// référence ne le voit pas). `reference` : image où l'échelle vaut 1 et la rotation 0.
pub fn project_point(
    cameras: &[FrameCamera],
    width: usize,
    height: usize,
    x: &Vector3<f64>,
    reference: usize,
) -> Vec<Option<NullPose>> {
    let Some(ref_cam) = cameras.get(reference) else {
        return vec![None; cameras.len()];
    };
    let ref_pose = ref_cam.pose();
    let depth_ref = ref_pose.to_camera(x).z;
    if depth_ref <= 1e-9 {
        return vec![None; cameras.len()];
    }
    // Petit pas le long de l'axe x de la caméra de référence : son image donne la rotation apparente.
    let side = ref_pose.r.transpose() * Vector3::x() * (0.01 * depth_ref);
    let angle_of = |cam: &FrameCamera| -> Option<(Point, f64, f64)> {
        let pose = cam.pose();
        let lens = cam.lens(width, height);
        let depth = pose.to_camera(x).z;
        let p = lens.project(&pose, x)?;
        let q = lens.project(&pose, &(x + side))?;
        Some((p, (q.y - p.y).atan2(q.x - p.x), cam.focal / depth))
    };
    let Some((_, angle_ref, size_ref)) = angle_of(ref_cam) else {
        return vec![None; cameras.len()];
    };
    cameras
        .iter()
        .map(|cam| {
            let (p, angle, size) = angle_of(cam)?;
            Some(NullPose {
                x: p.x,
                y: p.y,
                scale: size / size_ref,
                rotation: wrap(angle - angle_ref),
            })
        })
        .collect()
}

/// Angle ramené dans ]−π, π].
fn wrap(a: f64) -> f64 {
    let tau = std::f64::consts::TAU;
    let mut a = a % tau;
    if a > std::f64::consts::PI {
        a -= tau;
    } else if a <= -std::f64::consts::PI {
        a += tau;
    }
    a
}

/// Plan ajusté : un point du plan et sa normale (unitaire), plus les points qui l'ont fait.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PlaneFit {
    pub origin: [f64; 3],
    pub normal: [f64; 3],
    /// Pour chaque point donné : vrai s'il est sur le plan (à `threshold` près).
    pub inliers: Vec<bool>,
}

/// Plan des moindres carrés : centre des points, normale = direction de plus petite dispersion.
fn least_squares_plane(points: &[Vector3<f64>]) -> Option<(Vector3<f64>, Vector3<f64>)> {
    if points.len() < 3 {
        return None;
    }
    let center = points.iter().sum::<Vector3<f64>>() / points.len() as f64;
    let mut cov = Matrix3::zeros();
    for p in points {
        let d = p - center;
        cov += d * d.transpose();
    }
    let eig = SymmetricEigen::new(cov);
    let order = {
        let mut idx = [0usize, 1, 2];
        idx.sort_by(|&a, &b| eig.eigenvalues[a].total_cmp(&eig.eigenvalues[b]));
        idx
    };
    // Trois points alignés (deux plus petites dispersions nulles) : pas de plan.
    if eig.eigenvalues[order[1]] <= 1e-12 * eig.eigenvalues[order[2]].max(1e-30) {
        return None;
    }
    let normal: Vector3<f64> = eig.eigenvectors.column(order[0]).into();
    Some((center, normal.normalize()))
}

/// Plan passant au mieux par `points` (3 au moins). Au-delà de 3, RANSAC à graine fixe écarte
/// les points à plus de `threshold` (unités de la scène ; la distance médiane des points vaut 1).
pub fn fit_plane(points: &[Vector3<f64>], threshold: f64) -> Option<PlaneFit> {
    let n = points.len();
    let distance = |c: &Vector3<f64>, nrm: &Vector3<f64>, p: &Vector3<f64>| (p - c).dot(nrm).abs();
    let mut inliers = vec![true; n];
    if n > 3 {
        let mut rng = Rng::new(0x91A7E);
        let mut best = 0usize;
        for _ in 0..200 {
            let idx = rng.distinct(n, 3);
            let sample: Vec<Vector3<f64>> = idx.iter().map(|&i| points[i]).collect();
            let Some((c, nrm)) = least_squares_plane(&sample) else {
                continue;
            };
            let flags: Vec<bool> = points
                .iter()
                .map(|p| distance(&c, &nrm, p) < threshold)
                .collect();
            let count = flags.iter().filter(|&&f| f).count();
            if count > best {
                best = count;
                inliers = flags;
            }
        }
        if best < 3 {
            inliers = vec![true; n];
        }
    }
    let kept: Vec<Vector3<f64>> = (0..n).filter(|&i| inliers[i]).map(|i| points[i]).collect();
    let (c, nrm) = least_squares_plane(&kept)?;
    if n > 3 {
        inliers = points
            .iter()
            .map(|p| distance(&c, &nrm, p) < threshold)
            .collect();
    }
    Some(PlaneFit {
        origin: [c.x, c.y, c.z],
        normal: [nrm.x, nrm.y, nrm.z],
        inliers,
    })
}

/// Rectangle posé sur un plan : centre (dans le monde, ramené sur le plan), largeur et hauteur
/// (unités de la scène), rotation dans le plan (radians).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlaneRect {
    pub center: Vector3<f64>,
    pub width: f64,
    pub height: f64,
    pub angle: f64,
}

/// Les 4 coins du rectangle dans le monde : haut-gauche, haut-droite, bas-droite, bas-gauche,
/// tels que la caméra de référence les voit (« haut » = vers le haut de son image).
pub fn rect_corners(
    plane: &PlaneFit,
    rect: &PlaneRect,
    reference: &FrameCamera,
) -> Option<[Vector3<f64>; 4]> {
    let n = Vector3::from(plane.normal).normalize();
    let origin = Vector3::from(plane.origin);
    let center = rect.center - n * (rect.center - origin).dot(&n);
    let to_world = reference.pose().r.transpose();
    let cam_x = to_world * Vector3::x();
    let cam_y = to_world * Vector3::y();
    // Axe « droite » du plan : l'axe x de la caméra ramené dans le plan (ou son axe y s'il lui est
    // perpendiculaire, plan vu par la tranche).
    let mut u = cam_x - n * cam_x.dot(&n);
    if u.norm() < 1e-6 {
        u = cam_y - n * cam_y.dot(&n);
    }
    if u.norm() < 1e-9 {
        return None;
    }
    let u = u.normalize();
    let mut v = n.cross(&u);
    // « Bas » du plan dans le sens du bas de l'image (y vers le bas).
    if v.dot(&cam_y) < 0.0 {
        v = -v;
    }
    let (s, c) = rect.angle.sin_cos();
    let a = u * c + v * s;
    let b = v * c - u * s;
    let (hw, hh) = (rect.width / 2.0, rect.height / 2.0);
    Some([
        center - a * hw - b * hh,
        center + a * hw - b * hh,
        center + a * hw + b * hh,
        center - a * hw + b * hh,
    ])
}

/// Les 4 coins du rectangle projetés à chaque image (`None` si l'un d'eux est derrière la caméra).
pub fn project_rect(
    cameras: &[FrameCamera],
    width: usize,
    height: usize,
    corners: &[Vector3<f64>; 4],
) -> Vec<Option<[Point; 4]>> {
    cameras
        .iter()
        .map(|cam| {
            let pose = cam.pose();
            let lens = cam.lens(width, height);
            let p0 = lens.project(&pose, &corners[0])?;
            let p1 = lens.project(&pose, &corners[1])?;
            let p2 = lens.project(&pose, &corners[2])?;
            let p3 = lens.project(&pose, &corners[3])?;
            Some([p0, p1, p2, p3])
        })
        .collect()
}

/// Rectangle par défaut sur des points choisis : centré sur eux, carré de côté deux fois leur
/// écart quadratique moyen au centre.
pub fn default_rect(points: &[Vector3<f64>]) -> PlaneRect {
    let center = points.iter().sum::<Vector3<f64>>() / points.len().max(1) as f64;
    let mut d: Vec<f64> = points.iter().map(|p| (p - center).norm()).collect();
    let side = (2.0 * median(&mut d)).max(1e-3);
    PlaneRect {
        center,
        width: side,
        height: side,
        angle: 0.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::math::rotation;

    fn cameras() -> Vec<FrameCamera> {
        (0..5)
            .map(|k| {
                let pose = Pose::from_center(
                    rotation(&Vector3::new(0.0, 0.05 * k as f64, 0.02 * k as f64)),
                    Vector3::new(0.2 * k as f64, 0.0, 0.3 * k as f64),
                );
                FrameCamera::from_pose(&pose, 400.0, true)
            })
            .collect()
    }

    #[test]
    fn frame_camera_keeps_the_pose_it_was_made_from() {
        let pose = Pose::from_center(
            rotation(&Vector3::new(0.3, -0.2, 0.1)),
            Vector3::new(1.0, 2.0, 3.0),
        );
        let back = FrameCamera::from_pose(&pose, 500.0, true).pose();
        assert!((back.r - pose.r).norm() < 1e-9 && (back.t - pose.t).norm() < 1e-9);
    }

    #[test]
    fn a_point_projects_where_the_camera_sees_it() {
        let cams = cameras();
        let x = Vector3::new(0.5, -0.2, 5.0);
        let track = project_point(&cams, 480, 270, &x, 0);
        let first = track[0].expect("vu");
        assert!((first.x - (239.5 + 400.0 * 0.1)).abs() < 1e-9);
        assert!((first.y - (134.5 - 400.0 * 0.04)).abs() < 1e-9);
        assert!((first.scale - 1.0).abs() < 1e-12 && first.rotation.abs() < 1e-12);
        // La caméra avance : le point grossit ; elle tourne autour de son axe : le point tourne.
        let last = track[4].expect("vu");
        assert!(last.scale > 1.1, "{}", last.scale);
        assert!(last.rotation.abs() > 0.05, "{}", last.rotation);
    }

    #[test]
    fn a_point_behind_the_camera_has_no_projection() {
        let cams = cameras();
        let track = project_point(&cams, 480, 270, &Vector3::new(0.0, 0.0, 0.5), 0);
        assert!(track[0].is_some());
        assert!(track[4].is_none());
    }

    #[test]
    fn a_plane_through_three_points_contains_them() {
        let pts = [
            Vector3::new(0.0, 1.0, 2.0),
            Vector3::new(1.0, 1.0, 3.0),
            Vector3::new(-1.0, 1.0, 4.0),
        ];
        let plane = fit_plane(&pts, 0.01).expect("plan");
        assert!((plane.normal[1].abs() - 1.0).abs() < 1e-9);
        assert!((plane.origin[1] - 1.0).abs() < 1e-9);
    }

    #[test]
    fn ransac_ignores_a_point_off_the_plane() {
        let mut pts: Vec<Vector3<f64>> = (0..8)
            .map(|k| {
                Vector3::new(
                    k as f64 * 0.3,
                    1.0 + 0.001 * (k % 2) as f64,
                    2.0 + (k % 3) as f64,
                )
            })
            .collect();
        pts.push(Vector3::new(0.5, 0.2, 3.0));
        let plane = fit_plane(&pts, 0.02).expect("plan");
        assert_eq!(plane.inliers.iter().filter(|&&i| i).count(), 8);
        assert!(!plane.inliers[8]);
        assert!((plane.normal[1].abs() - 1.0).abs() < 1e-3);
    }

    #[test]
    fn three_aligned_points_make_no_plane() {
        let pts = [
            Vector3::new(0.0, 0.0, 1.0),
            Vector3::new(1.0, 0.0, 1.0),
            Vector3::new(2.0, 0.0, 1.0),
        ];
        assert!(fit_plane(&pts, 0.01).is_none());
    }

    #[test]
    fn a_rectangle_on_a_wall_faces_the_camera_upright() {
        let cams = cameras();
        let plane = PlaneFit {
            origin: [0.0, 0.0, 6.0],
            normal: [0.0, 0.0, -1.0],
            inliers: vec![],
        };
        let rect = PlaneRect {
            center: Vector3::new(0.0, 0.0, 6.0),
            width: 2.0,
            height: 1.0,
            angle: 0.0,
        };
        let corners = rect_corners(&plane, &rect, &cams[0]).expect("coins");
        let seen = project_rect(&cams[..1], 480, 270, &corners)[0].expect("vu");
        // Haut-gauche, haut-droite, bas-droite, bas-gauche, à l'endroit dans l'image.
        assert!(seen[0].x < seen[1].x && seen[0].y < seen[3].y);
        assert!((seen[1].x - seen[0].x - 400.0 * 2.0 / 6.0).abs() < 1e-9);
        assert!((seen[3].y - seen[0].y - 400.0 / 6.0).abs() < 1e-9);
    }
}
