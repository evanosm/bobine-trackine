//! Petits outils de géométrie 3D de la résolution de caméra : pose, projection et ses dérivées.
//!
//! Repère d'une caméra : x vers la droite, y vers le BAS, z vers l'avant (comme les pixels).
//! Un point du monde `X` est vu en `x_c = R·X + t`, puis en pixels `u = f·x/z + cx`, `v = f·y/z + cy`.

use crate::image::Point;
use nalgebra::{Matrix3, Rotation3, SMatrix, UnitQuaternion, Vector2, Vector3};

/// Matrice 2 × 6 (dérivées d'une projection par rapport à une pose).
pub(crate) type M26 = SMatrix<f64, 2, 6>;
/// Matrice 2 × 3 (dérivées d'une projection par rapport à un point).
pub(crate) type M23 = SMatrix<f64, 2, 3>;

/// Pose d'une caméra : monde → caméra.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub r: Matrix3<f64>,
    pub t: Vector3<f64>,
}

impl Pose {
    pub fn identity() -> Pose {
        Pose {
            r: Matrix3::identity(),
            t: Vector3::zeros(),
        }
    }

    /// Pose d'une caméra placée en `center`, tournée de `r` (monde → caméra).
    pub fn from_center(r: Matrix3<f64>, center: Vector3<f64>) -> Pose {
        Pose {
            r,
            t: -(r * center),
        }
    }

    /// Position de la caméra dans le monde.
    pub fn center(&self) -> Vector3<f64> {
        -(self.r.transpose() * self.t)
    }

    /// Point du monde dans le repère de la caméra.
    pub fn to_camera(&self, x: &Vector3<f64>) -> Vector3<f64> {
        self.r * x + self.t
    }

    /// Petit pas de l'optimisation : rotation `exp(ω)` appliquée à gauche, translation ajoutée.
    pub fn nudged(&self, omega: &Vector3<f64>, dt: &Vector3<f64>) -> Pose {
        Pose {
            r: rotation(omega) * self.r,
            t: self.t + dt,
        }
    }

    /// Mélange de deux poses (`k` de 0 à 1) : rotations par interpolation sphérique, centres en ligne droite.
    pub fn blend(&self, other: &Pose, k: f64) -> Pose {
        let qa = quaternion(&self.r);
        let qb = quaternion(&other.r);
        let r = qa.slerp(&qb, k).to_rotation_matrix().into_inner();
        let c = self.center() * (1.0 - k) + other.center() * k;
        Pose::from_center(r, c)
    }
}

/// Rotation d'axe `omega / |omega|` et d'angle `|omega|` (radians).
pub fn rotation(omega: &Vector3<f64>) -> Matrix3<f64> {
    Rotation3::new(*omega).into_inner()
}

/// Quaternion unitaire d'une matrice de rotation (ramenée d'abord à la rotation la plus proche).
pub fn quaternion(r: &Matrix3<f64>) -> UnitQuaternion<f64> {
    UnitQuaternion::from_matrix(r)
}

/// Rotation la plus proche d'une matrice 3 × 3 quelconque (au sens de Frobenius).
pub fn nearest_rotation(m: &Matrix3<f64>) -> Matrix3<f64> {
    let svd = m.svd(true, true);
    // `svd(true, true)` calcule U et V : ils sont donc présents.
    let (Some(u), Some(v_t)) = (svd.u, svd.v_t) else {
        return Matrix3::identity();
    };
    let mut d = Matrix3::identity();
    if (u * v_t).determinant() < 0.0 {
        d[(2, 2)] = -1.0;
    }
    u * d * v_t
}

/// Matrice du produit vectoriel : `skew(a) · b = a × b`.
pub fn skew(a: &Vector3<f64>) -> Matrix3<f64> {
    Matrix3::new(0.0, -a.z, a.y, a.z, 0.0, -a.x, -a.y, a.x, 0.0)
}

/// Optique d'une image : focale et centre optique (pixels de l'image d'analyse).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Lens {
    pub f: f64,
    pub cx: f64,
    pub cy: f64,
}

impl Lens {
    /// Rayon (coordonnées normalisées, z = 1) d'un pixel.
    pub fn ray(&self, p: Point) -> Vector3<f64> {
        Vector3::new((p.x - self.cx) / self.f, (p.y - self.cy) / self.f, 1.0)
    }

    /// Pixel d'un point du repère caméra (`None` derrière la caméra ou trop près).
    pub fn pixel(&self, xc: &Vector3<f64>) -> Option<Point> {
        if xc.z <= 1e-9 {
            return None;
        }
        Some(Point::new(
            self.f * xc.x / xc.z + self.cx,
            self.f * xc.y / xc.z + self.cy,
        ))
    }

    /// Pixel d'un point du monde vu par la caméra `pose`.
    pub fn project(&self, pose: &Pose, x: &Vector3<f64>) -> Option<Point> {
        self.pixel(&pose.to_camera(x))
    }
}

/// Projection et ses dérivées, pour les moindres carrés.
pub(crate) struct Projection {
    /// Pixel prédit.
    pub uv: Vector2<f64>,
    /// Dérivées par rapport à la pose (ω puis t, voir `Pose::nudged`).
    pub d_pose: M26,
    /// Dérivées par rapport au point du monde.
    pub d_point: M23,
    /// Dérivées par rapport à la focale.
    pub d_focal: Vector2<f64>,
}

/// Projette `x` par `pose` et `lens`, avec les dérivées. `None` si le point est derrière la caméra.
pub(crate) fn project_with_derivatives(
    pose: &Pose,
    lens: &Lens,
    x: &Vector3<f64>,
) -> Option<Projection> {
    let rx = pose.r * x;
    let xc = rx + pose.t;
    if xc.z <= 1e-6 {
        return None;
    }
    let iz = 1.0 / xc.z;
    let (a, b) = (xc.x * iz, xc.y * iz);
    let f = lens.f;
    // Dérivée du pixel par rapport au point en repère caméra.
    let d_cam = M23::new(f * iz, 0.0, -f * a * iz, 0.0, f * iz, -f * b * iz);
    // x_c = exp(ω)·R·X + t : d x_c / d ω = −[R·X]×, d x_c / d t = I.
    let d_omega = d_cam * (-skew(&rx));
    let mut d_pose = M26::zeros();
    d_pose.fixed_view_mut::<2, 3>(0, 0).copy_from(&d_omega);
    d_pose.fixed_view_mut::<2, 3>(0, 3).copy_from(&d_cam);
    Some(Projection {
        uv: Vector2::new(f * a + lens.cx, f * b + lens.cy),
        d_pose,
        d_point: d_cam * pose.r,
        d_focal: Vector2::new(a, b),
    })
}

/// Médiane d'une liste (vide → 0). La liste est triée sur place.
pub fn median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(f64::total_cmp);
    values[values.len() / 2]
}

/// Angle (radians) entre deux directions.
pub fn angle_between(a: &Vector3<f64>, b: &Vector3<f64>) -> f64 {
    let c = a.normalize().dot(&b.normalize()).clamp(-1.0, 1.0);
    c.acos()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn center_and_from_center_agree() {
        let r = rotation(&Vector3::new(0.1, -0.2, 0.3));
        let c = Vector3::new(1.0, 2.0, -3.0);
        let pose = Pose::from_center(r, c);
        assert!((pose.center() - c).norm() < 1e-12);
        assert!(pose.to_camera(&c).norm() < 1e-12);
    }

    #[test]
    fn projection_derivatives_match_finite_differences() {
        let pose = Pose::from_center(
            rotation(&Vector3::new(0.05, 0.1, -0.02)),
            Vector3::new(0.3, -0.1, -2.0),
        );
        let lens = Lens {
            f: 500.0,
            cx: 240.0,
            cy: 135.0,
        };
        let x = Vector3::new(0.4, 0.2, 3.0);
        let p = project_with_derivatives(&pose, &lens, &x).expect("devant la caméra");
        let h = 1e-6;
        for k in 0..6 {
            let mut d = [0.0; 6];
            d[k] = h;
            let moved = pose.nudged(
                &Vector3::new(d[0], d[1], d[2]),
                &Vector3::new(d[3], d[4], d[5]),
            );
            let q = lens.project(&moved, &x).expect("devant");
            let num = Vector2::new((q.x - p.uv.x) / h, (q.y - p.uv.y) / h);
            assert!((num - p.d_pose.column(k)).norm() < 1e-3, "pose {k}");
        }
        for k in 0..3 {
            let mut x2 = x;
            x2[k] += h;
            let q = lens.project(&pose, &x2).expect("devant");
            let num = Vector2::new((q.x - p.uv.x) / h, (q.y - p.uv.y) / h);
            assert!((num - p.d_point.column(k)).norm() < 1e-3, "point {k}");
        }
    }

    #[test]
    fn blending_halfway_puts_the_camera_in_the_middle() {
        let a = Pose::from_center(Matrix3::identity(), Vector3::new(0.0, 0.0, 0.0));
        let b = Pose::from_center(
            rotation(&Vector3::new(0.0, 0.4, 0.0)),
            Vector3::new(2.0, 0.0, 0.0),
        );
        let m = a.blend(&b, 0.5);
        assert!((m.center() - Vector3::new(1.0, 0.0, 0.0)).norm() < 1e-9);
        let angle = Rotation3::from_matrix(&m.r).angle();
        assert!((angle - 0.2).abs() < 1e-9);
    }
}
