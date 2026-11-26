//! Images en niveaux de gris : l'entrée du crate (`GrayFrame`, octets) et la forme de calcul
//! (`Plane`, flottants entre 0 et 1, lecture bilinéaire, gradients, réduction de moitié).

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fmt;

/// Une image en niveaux de gris, une ligne après l'autre (`data[y * width + x]`).
/// L'app la fabrique depuis le proxy décodé (plan Y d'une image NV12, par exemple).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GrayFrame {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

/// Image refusée : taille nulle ou nombre d'octets qui ne correspond pas à la taille.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FrameSizeError {
    pub width: usize,
    pub height: usize,
    pub len: usize,
}

impl fmt::Display for FrameSizeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "image {}x{} incohérente avec {} octets",
            self.width, self.height, self.len
        )
    }
}

impl std::error::Error for FrameSizeError {}

impl GrayFrame {
    /// Vérifie que `data` a exactement `width * height` octets (et au moins 8×8 pixels).
    pub fn new(width: usize, height: usize, data: Vec<u8>) -> Result<Self, FrameSizeError> {
        if width < 8 || height < 8 || data.len() != width * height {
            return Err(FrameSizeError {
                width,
                height,
                len: data.len(),
            });
        }
        Ok(Self {
            width,
            height,
            data,
        })
    }

    /// Construit une image en évaluant `f(x, y)` (valeur entre 0 et 1) au centre de chaque pixel.
    /// Sert aux images de synthèse des tests et des bancs de mesure.
    pub fn from_fn(width: usize, height: usize, f: impl Fn(f64, f64) -> f64) -> Self {
        let mut data = Vec::with_capacity(width * height);
        for y in 0..height {
            for x in 0..width {
                let v = f(x as f64, y as f64).clamp(0.0, 1.0);
                data.push((v * 255.0).round() as u8);
            }
        }
        Self {
            width,
            height,
            data,
        }
    }
}

/// Un point de l'image, en pixels (origine au centre du pixel en haut à gauche).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    pub fn distance(self, other: Point) -> f64 {
        (self.x - other.x).hypot(self.y - other.y)
    }

    pub fn plus(self, other: Point) -> Point {
        Point::new(self.x + other.x, self.y + other.y)
    }

    pub fn minus(self, other: Point) -> Point {
        Point::new(self.x - other.x, self.y - other.y)
    }

    pub fn scale(self, k: f64) -> Point {
        Point::new(self.x * k, self.y * k)
    }
}

/// Rectangle aligné sur les axes, en pixels (coin haut gauche, taille).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub fn centered(center: Point, width: f64, height: f64) -> Self {
        Self::new(
            center.x - width / 2.0,
            center.y - height / 2.0,
            width,
            height,
        )
    }

    pub fn center(&self) -> Point {
        Point::new(self.x + self.width / 2.0, self.y + self.height / 2.0)
    }

    /// Coins dans l'ordre haut gauche, haut droit, bas droit, bas gauche.
    pub fn corners(&self) -> [Point; 4] {
        let (x0, y0) = (self.x, self.y);
        let (x1, y1) = (self.x + self.width, self.y + self.height);
        [
            Point::new(x0, y0),
            Point::new(x1, y0),
            Point::new(x1, y1),
            Point::new(x0, y1),
        ]
    }

    /// Le même rectangle agrandi de `margin` pixels de chaque côté.
    pub fn grown(&self, margin: f64) -> Rect {
        Rect::new(
            self.x - margin,
            self.y - margin,
            self.width + 2.0 * margin,
            self.height + 2.0 * margin,
        )
    }

    pub fn contains(&self, p: Point) -> bool {
        p.x >= self.x && p.y >= self.y && p.x <= self.x + self.width && p.y <= self.y + self.height
    }
}

/// Lignes minimales par tâche rayon : une petite image (niveaux hauts de la pyramide) reste sur un
/// seul fil au lieu de payer plus de synchronisation que de calcul.
const MIN_ROWS_PER_TASK: usize = 32;

/// Image de calcul : flottants entre 0 et 1.
#[derive(Clone, Debug)]
pub(crate) struct Plane {
    pub width: usize,
    pub height: usize,
    pub data: Vec<f32>,
}

impl Plane {
    pub fn from_frame(frame: &GrayFrame) -> Self {
        let data = frame.data.iter().map(|&v| f32::from(v) / 255.0).collect();
        Self {
            width: frame.width,
            height: frame.height,
            data,
        }
    }

    fn zeros(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            data: vec![0.0; width * height],
        }
    }

    /// Pixel entier, coordonnées ramenées dans l'image (bord répété).
    #[inline]
    pub fn at(&self, x: isize, y: isize) -> f32 {
        let x = x.clamp(0, self.width as isize - 1) as usize;
        let y = y.clamp(0, self.height as isize - 1) as usize;
        self.data[y * self.width + x]
    }

    /// Lecture bilinéaire à une position fractionnaire (bord répété).
    #[inline]
    pub fn sample(&self, x: f64, y: f64) -> f32 {
        let x0 = x.floor();
        let y0 = y.floor();
        let fx = (x - x0) as f32;
        let fy = (y - y0) as f32;
        let (xi, yi) = (x0 as isize, y0 as isize);
        if xi >= 0 && yi >= 0 && (xi as usize) + 1 < self.width && (yi as usize) + 1 < self.height {
            // Intérieur (cas courant) : quatre voisins lus sans ramener les coordonnées.
            let i = yi as usize * self.width + xi as usize;
            // Deux tranches de deux pixels : une vérification de bornes chacune, pas quatre.
            let top_pair = &self.data[i..i + 2];
            let bottom_pair = &self.data[i + self.width..i + self.width + 2];
            let (a, b, c, d) = (top_pair[0], top_pair[1], bottom_pair[0], bottom_pair[1]);
            let top = a * (1.0 - fx) + b * fx;
            let bottom = c * (1.0 - fx) + d * fx;
            return top * (1.0 - fy) + bottom * fy;
        }
        let top = self.at(xi, yi) * (1.0 - fx) + self.at(xi + 1, yi) * fx;
        let bottom = self.at(xi, yi + 1) * (1.0 - fx) + self.at(xi + 1, yi + 1) * fx;
        top * (1.0 - fy) + bottom * fy
    }

    /// Vrai si le point (et une marge autour) est dans l'image.
    pub fn contains(&self, x: f64, y: f64, margin: f64) -> bool {
        x >= margin
            && y >= margin
            && x <= self.width as f64 - 1.0 - margin
            && y <= self.height as f64 - 1.0 - margin
    }

    /// Ligne `y` de l'image, `y` ramené dans l'image (bord répété, comme `at`).
    fn row_clamped(&self, y: isize) -> &[f32] {
        let y = y.clamp(0, self.height as isize - 1) as usize;
        &self.data[y * self.width..(y + 1) * self.width]
    }

    /// Flou binomial 5×5 (1 4 6 4 1) puis une ligne et une colonne sur deux.
    /// Les lignes sont indépendantes : rayon les répartit, le résultat ne dépend pas du nombre
    /// de threads (chaque pixel garde le même ordre de calcul).
    pub fn half(&self) -> Plane {
        const K: [f32; 5] = [1.0 / 16.0, 4.0 / 16.0, 6.0 / 16.0, 4.0 / 16.0, 1.0 / 16.0];
        let w2 = self.width.div_ceil(2);
        let h2 = self.height.div_ceil(2);
        // Flou horizontal sur les colonnes paires seulement, puis vertical sur les lignes paires.
        let mut horizontal = Plane::zeros(w2, self.height);
        horizontal
            .data
            .par_chunks_mut(w2)
            .zip(self.data.par_chunks(self.width))
            .with_min_len(MIN_ROWS_PER_TASK)
            .for_each(|(out, row)| {
                for (x2, slot) in out.iter_mut().enumerate() {
                    let x = (x2 * 2) as isize;
                    let mut acc = 0.0;
                    if x >= 2 && x + 2 < row.len() as isize {
                        // Intérieur : cinq voisins d'un bloc, sans bornes à ramener.
                        let window = &row[x as usize - 2..x as usize + 3];
                        for (weight, v) in K.iter().zip(window) {
                            acc += weight * v;
                        }
                    } else {
                        for (k, weight) in K.iter().enumerate() {
                            let i = (x + k as isize - 2).clamp(0, row.len() as isize - 1);
                            acc += weight * row[i as usize];
                        }
                    }
                    *slot = acc;
                }
            });
        let mut out = Plane::zeros(w2, h2);
        out.data
            .par_chunks_mut(w2)
            .with_min_len(MIN_ROWS_PER_TASK)
            .enumerate()
            .for_each(|(y2, out_row)| {
                let y = (y2 * 2) as isize;
                let rows: [&[f32]; 5] =
                    std::array::from_fn(|k| horizontal.row_clamped(y + k as isize - 2));
                // Cinq lignes de même longueur que la sortie : pas de bornes à vérifier, la boucle
                // se vectorise (NEON) sans changer l'ordre d'addition de chaque pixel.
                let n = out_row.len();
                let [r0, r1, r2, r3, r4] = rows.map(|row| &row[..n]);
                for x2 in 0..n {
                    let mut acc = 0.0;
                    acc += K[0] * r0[x2];
                    acc += K[1] * r1[x2];
                    acc += K[2] * r2[x2];
                    acc += K[3] * r3[x2];
                    acc += K[4] * r4[x2];
                    out_row[x2] = acc;
                }
            });
        out
    }

    /// Gradients de Scharr (dérivée par pixel), horizontal puis vertical.
    pub fn gradients(&self) -> (Plane, Plane) {
        let w = self.width;
        let mut gx = Plane::zeros(w, self.height);
        let mut gy = Plane::zeros(w, self.height);
        gx.data
            .par_chunks_mut(w)
            .zip(gy.data.par_chunks_mut(w))
            .with_min_len(MIN_ROWS_PER_TASK)
            .enumerate()
            .for_each(|(y, (gx_row, gy_row))| {
                let up = self.row_clamped(y as isize - 1);
                let mid = self.row_clamped(y as isize);
                let down = self.row_clamped(y as isize + 1);
                // Un pixel : colonnes gauche / centre / droite déjà ramenées dans l'image.
                let pixel = |l: usize, c: usize, r: usize| -> (f32, f32) {
                    let dx = 3.0 * (up[r] - up[l])
                        + 10.0 * (mid[r] - mid[l])
                        + 3.0 * (down[r] - down[l]);
                    let dy = 3.0 * (down[l] - up[l])
                        + 10.0 * (down[c] - up[c])
                        + 3.0 * (down[r] - up[r]);
                    (dx / 32.0, dy / 32.0)
                };
                let edge = |x: usize, gx_row: &mut [f32], gy_row: &mut [f32]| {
                    let (dx, dy) = pixel(x.saturating_sub(1), x, (x + 1).min(w - 1));
                    gx_row[x] = dx;
                    gy_row[x] = dy;
                };
                edge(0, gx_row, gy_row);
                if w > 1 {
                    edge(w - 1, gx_row, gy_row);
                }
                // Intérieur : mêmes formules sur des tranches décalées de même longueur (gauche,
                // centre, droite) : pas de bornes à vérifier, la boucle se vectorise.
                if w >= 3 {
                    let n = w - 2;
                    let (u_l, u_c, u_r) = (&up[..n], &up[1..=n], &up[2..=n + 1]);
                    let (m_l, m_r) = (&mid[..n], &mid[2..=n + 1]);
                    let (d_l, d_c, d_r) = (&down[..n], &down[1..=n], &down[2..=n + 1]);
                    let (gx_out, gy_out) = (&mut gx_row[1..=n], &mut gy_row[1..=n]);
                    for i in 0..n {
                        gx_out[i] = (3.0 * (u_r[i] - u_l[i])
                            + 10.0 * (m_r[i] - m_l[i])
                            + 3.0 * (d_r[i] - d_l[i]))
                            / 32.0;
                        gy_out[i] = (3.0 * (d_l[i] - u_l[i])
                            + 10.0 * (d_c[i] - u_c[i])
                            + 3.0 * (d_r[i] - u_r[i]))
                            / 32.0;
                    }
                }
            });
        (gx, gy)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_with_wrong_byte_count_is_refused() {
        assert!(GrayFrame::new(16, 16, vec![0; 10]).is_err());
        assert!(GrayFrame::new(16, 16, vec![0; 256]).is_ok());
    }

    #[test]
    fn bilinear_sample_interpolates_between_pixels() {
        let frame = GrayFrame::from_fn(8, 8, |x, _| x / 7.0);
        let plane = Plane::from_frame(&frame);
        let v = plane.sample(2.5, 3.0);
        let expected = (plane.at(2, 3) + plane.at(3, 3)) / 2.0;
        assert!((v - expected).abs() < 1e-6);
    }

    #[test]
    fn gradient_of_a_ramp_is_its_slope() {
        let frame = GrayFrame::from_fn(16, 16, |x, _| x * 10.0 / 255.0);
        let (gx, gy) = Plane::from_frame(&frame).gradients();
        assert!((gx.at(8, 8) - 10.0 / 255.0).abs() < 1e-4);
        assert!(gy.at(8, 8).abs() < 1e-6);
    }

    #[test]
    fn half_size_rounds_up() {
        let frame = GrayFrame::from_fn(17, 9, |_, _| 0.5);
        let half = Plane::from_frame(&frame).half();
        assert_eq!((half.width, half.height), (9, 5));
        assert!((half.at(4, 2) - 0.5).abs() < 0.01);
    }
}
