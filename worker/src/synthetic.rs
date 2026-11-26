//! Images de synthèse pour les tests : une texture continue (bruit de valeurs lissé), lue à
//! des positions exactes après un mouvement connu. La vérité terrain est donc connue au
//! millième de pixel près.

use crate::image::{GrayFrame, Point};
use nalgebra::{Matrix3, Vector3};

/// Texture définie partout dans le plan (pas de bord), déterministe pour une graine donnée.
pub(crate) struct Texture {
    seed: u64,
}

impl Texture {
    pub fn new(seed: u64) -> Self {
        Self { seed }
    }

    fn lattice(&self, i: i64, j: i64, octave: u64) -> f64 {
        // Hachage entier des coordonnées : une valeur pseudo-aléatoire stable par nœud.
        let mut h = (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ (j as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F)
            ^ self.seed.wrapping_mul(0x1656_67B1_9E37_79F9)
            ^ octave.wrapping_mul(0x27D4_EB2F_1656_67C5);
        h ^= h >> 33;
        h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
        h ^= h >> 33;
        (h >> 11) as f64 / (1u64 << 53) as f64
    }

    fn noise(&self, x: f64, y: f64, octave: u64) -> f64 {
        let x0 = x.floor();
        let y0 = y.floor();
        let fade = |t: f64| t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
        let (u, v) = (fade(x - x0), fade(y - y0));
        let (i, j) = (x0 as i64, y0 as i64);
        let a = self.lattice(i, j, octave);
        let b = self.lattice(i + 1, j, octave);
        let c = self.lattice(i, j + 1, octave);
        let d = self.lattice(i + 1, j + 1, octave);
        let top = a + (b - a) * u;
        let bottom = c + (d - c) * u;
        top + (bottom - top) * v
    }

    /// Intensité entre 0 et 1 au point (x, y).
    pub fn value(&self, x: f64, y: f64) -> f64 {
        let v = 0.6 * self.noise(x / 9.0, y / 9.0, 0) + 0.4 * self.noise(x / 4.0, y / 4.0, 1);
        0.1 + 0.8 * v
    }
}

/// Image où chaque pixel lit la texture au point `source(pixel)`.
pub(crate) fn render(
    tex: &Texture,
    width: usize,
    height: usize,
    source: impl Fn(Point) -> Point,
) -> GrayFrame {
    GrayFrame::from_fn(width, height, |x, y| {
        let s = source(Point::new(x, y));
        tex.value(s.x, s.y)
    })
}

/// La texture décalée de (dx, dy) : un point de la texture en `p` se retrouve en `p + d`.
pub(crate) fn render_translated(tex: &Texture, w: usize, h: usize, dx: f64, dy: f64) -> GrayFrame {
    render(tex, w, h, |p| Point::new(p.x - dx, p.y - dy))
}

/// La texture transformée par l'homographie `h` (point de texture → point de l'image).
pub(crate) fn render_homography(
    tex: &Texture,
    w: usize,
    h: usize,
    hom: &Matrix3<f64>,
) -> GrayFrame {
    let inv = hom.try_inverse().unwrap_or_else(Matrix3::identity);
    render(tex, w, h, |p| apply_h(&inv, p))
}

pub(crate) fn apply_h(h: &Matrix3<f64>, p: Point) -> Point {
    let v = h * Vector3::new(p.x, p.y, 1.0);
    Point::new(v.x / v.z, v.y / v.z)
}

/// Similitude autour de `center` : échelle, angle (radians), puis translation.
pub(crate) fn similarity_h(
    center: Point,
    scale: f64,
    angle: f64,
    tx: f64,
    ty: f64,
) -> Matrix3<f64> {
    let (s, c) = angle.sin_cos();
    let a = scale * c;
    let b = scale * s;
    let to_origin = Matrix3::new(1.0, 0.0, -center.x, 0.0, 1.0, -center.y, 0.0, 0.0, 1.0);
    let rot = Matrix3::new(a, -b, 0.0, b, a, 0.0, 0.0, 0.0, 1.0);
    let back = Matrix3::new(
        1.0,
        0.0,
        center.x + tx,
        0.0,
        1.0,
        center.y + ty,
        0.0,
        0.0,
        1.0,
    );
    back * rot * to_origin
}
