//! Scène 3D de synthèse pour les tests et le banc de qualité : une pièce (sol, plafond, murs et un
//! bloc au milieu) couverte d'une texture de bruit, rendue en niveaux de gris par une caméra
//! connue (lancer de rayons, 2 × 2 échantillons par pixel). La vérité terrain (caméra, focale,
//! géométrie) est donc exacte, sans FFmpeg.

use super::math::{Lens, Pose, rotation};
use crate::image::GrayFrame;
use nalgebra::{Matrix3, Vector3};
use rayon::prelude::*;

/// Un rectangle texturé : `origin + a·u + b·v`, `a` et `b` dans leurs bornes.
#[derive(Clone, Debug)]
struct Panel {
    origin: Vector3<f64>,
    u: Vector3<f64>,
    v: Vector3<f64>,
    normal: Vector3<f64>,
    size_u: f64,
    size_v: f64,
    seed: u64,
    /// Unités de texture par unité de scène (25 pour la pièce : un grain de quelques pixels à 6 unités).
    detail: f64,
}

impl Panel {
    fn new(
        origin: Vector3<f64>,
        u: Vector3<f64>,
        v: Vector3<f64>,
        size_u: f64,
        size_v: f64,
        seed: u64,
    ) -> Panel {
        Panel {
            origin,
            u,
            v,
            normal: u.cross(&v).normalize(),
            size_u,
            size_v,
            seed,
            detail: 25.0,
        }
    }

    /// Distance le long du rayon et coordonnées sur le panneau, s'il est touché.
    fn hit(&self, from: &Vector3<f64>, dir: &Vector3<f64>) -> Option<(f64, f64, f64)> {
        let den = self.normal.dot(dir);
        if den.abs() < 1e-12 {
            return None;
        }
        let t = self.normal.dot(&(self.origin - from)) / den;
        if t <= 1e-6 {
            return None;
        }
        let p = from + dir * t - self.origin;
        let (a, b) = (p.dot(&self.u), p.dot(&self.v));
        (a >= 0.0 && a <= self.size_u && b >= 0.0 && b <= self.size_v).then_some((t, a, b))
    }
}

/// Une scène : des panneaux texturés (ou unis).
#[derive(Clone, Debug)]
pub struct Scene {
    panels: Vec<Panel>,
    textured: bool,
}

impl Scene {
    /// Une pièce de 12 × 16 × 5,6 unités, caméra au départ à l'origine, regard vers +z.
    pub fn room() -> Scene {
        let (x, y, z) = (Vector3::x(), Vector3::y(), Vector3::z());
        let panels = vec![
            // Sol (y = 1,6) et plafond (y = −4).
            Panel::new(Vector3::new(-6.0, 1.6, -2.0), x, z, 12.0, 16.0, 1),
            Panel::new(Vector3::new(-6.0, -4.0, -2.0), x, z, 12.0, 16.0, 2),
            // Fond (z = 14), murs gauche et droit.
            Panel::new(Vector3::new(-6.0, -4.0, 14.0), x, y, 12.0, 5.6, 3),
            Panel::new(Vector3::new(-6.0, -4.0, -2.0), z, y, 16.0, 5.6, 4),
            Panel::new(Vector3::new(6.0, -4.0, -2.0), z, y, 16.0, 5.6, 5),
            // Un bloc posé au sol : face avant et face gauche, pour du relief au premier plan.
            Panel::new(Vector3::new(-1.8, 0.2, 6.0), x, y, 1.6, 1.4, 6),
            Panel::new(Vector3::new(-1.8, 0.2, 6.0), z, y, 1.2, 1.4, 7),
            // Un pilier à droite.
            Panel::new(Vector3::new(2.0, -4.0, 9.0), x, y, 0.8, 5.6, 8),
        ];
        Scene {
            panels,
            textured: true,
        }
    }

    /// Ajoute un panneau plat devant le décor (une affiche, un écran) : coin haut gauche
    /// `origin`, axes unitaires `u` (vers sa droite) et `v` (vers son bas), largeur et hauteur,
    /// graine et finesse de sa texture (unités de texture par unité de scène, 25 pour la pièce). Rend
    /// ses quatre coins (haut gauche, haut droite, bas droite, bas gauche) : la vérité terrain du suivi de surface.
    pub fn add_panel(
        &mut self,
        origin: Vector3<f64>,
        u: Vector3<f64>,
        v: Vector3<f64>,
        size: (f64, f64),
        texture: (u64, f64),
    ) -> [Vector3<f64>; 4] {
        let mut panel = Panel::new(origin, u, v, size.0, size.1, texture.0);
        panel.detail = texture.1;
        self.panels.push(panel);
        [
            origin,
            origin + u * size.0,
            origin + u * size.0 + v * size.1,
            origin + v * size.1,
        ]
    }

    /// La même pièce, toute grise : rien à suivre.
    pub fn bare_room() -> Scene {
        Scene {
            textured: false,
            ..Scene::room()
        }
    }

    /// Intensité (0 à 1) vue le long d'un rayon.
    fn shade(&self, from: &Vector3<f64>, dir: &Vector3<f64>) -> f64 {
        let mut best: Option<(f64, f64, f64, &Panel)> = None;
        for panel in &self.panels {
            if let Some((t, a, b)) = panel.hit(from, dir)
                && best.is_none_or(|(bt, _, _, _)| t < bt)
            {
                best = Some((t, a, b, panel));
            }
        }
        match best {
            None => 0.5,
            Some(_) if !self.textured => 0.5,
            Some((_, a, b, p)) => texture(a * p.detail, b * p.detail, p.seed),
        }
    }

    /// Image vue par la caméra `pose` (monde → caméra) et l'optique `lens`.
    pub fn render(&self, pose: &Pose, lens: &Lens, width: usize, height: usize) -> GrayFrame {
        let to_world: Matrix3<f64> = pose.r.transpose();
        let center = pose.center();
        let rows: Vec<Vec<u8>> = (0..height)
            .into_par_iter()
            .map(|y| {
                (0..width)
                    .map(|x| {
                        let mut sum = 0.0;
                        for (sx, sy) in [(-0.25, -0.25), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25)]
                        {
                            let ray = Vector3::new(
                                (x as f64 + sx - lens.cx) / lens.f,
                                (y as f64 + sy - lens.cy) / lens.f,
                                1.0,
                            );
                            sum += self.shade(&center, &(to_world * ray));
                        }
                        ((sum / 4.0).clamp(0.0, 1.0) * 255.0).round() as u8
                    })
                    .collect()
            })
            .collect();
        GrayFrame {
            width,
            height,
            data: rows.concat(),
        }
    }
}

fn lattice(i: i64, j: i64, seed: u64) -> f64 {
    // Hachage entier des coordonnées : une valeur pseudo-aléatoire stable par nœud.
    let mut h = (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
        ^ (j as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F)
        ^ seed.wrapping_mul(0x1656_67B1_9E37_79F9);
    h ^= h >> 33;
    h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
    h ^= h >> 33;
    (h >> 11) as f64 / (1u64 << 53) as f64
}

fn noise(x: f64, y: f64, seed: u64) -> f64 {
    let (x0, y0) = (x.floor(), y.floor());
    let fade = |t: f64| t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
    let (u, v) = (fade(x - x0), fade(y - y0));
    let (i, j) = (x0 as i64, y0 as i64);
    let a = lattice(i, j, seed);
    let b = lattice(i + 1, j, seed);
    let c = lattice(i, j + 1, seed);
    let d = lattice(i + 1, j + 1, seed);
    let top = a + (b - a) * u;
    let bottom = c + (d - c) * u;
    top + (bottom - top) * v
}

/// Texture de bruit à trois échelles, entre 0,1 et 0,9.
fn texture(x: f64, y: f64, seed: u64) -> f64 {
    let v = 0.5 * noise(x / 9.0, y / 9.0, seed)
        + 0.3 * noise(x / 4.0, y / 4.0, seed ^ 0xA5)
        + 0.2 * noise(x / 2.0, y / 2.0, seed ^ 0x5A);
    0.1 + 0.8 * v
}

/// Mouvements de caméra du banc.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Move {
    /// Travelling latéral avec une légère avancée, regard presque fixe.
    Travelling,
    /// Panoramique de 40° avec un déplacement latéral.
    PanTranslate,
    /// Marche en avant, caméra à la main (balancement et tremblement).
    Handheld,
    /// Rotation seule (pied) : panoramique et légère bascule.
    RotationOnly,
    /// Travelling avant avec un zoom (focale de 1 à 1,4 fois).
    DollyZoom,
    /// Panoramique avec déplacement latéral et zoom (focale de 1 à 1,4 fois).
    PanZoom,
}

/// Pose (monde → caméra) et facteur de focale de chacune des `frames` images.
pub fn trajectory(kind: Move, frames: usize) -> Vec<(Pose, f64)> {
    (0..frames)
        .map(|i| {
            let k = i as f64 / (frames.max(2) - 1) as f64;
            let tau = std::f64::consts::TAU;
            // Rotation caméra → monde par angles : lacet (y), tangage (x), roulis (z).
            let turn = |yaw: f64, pitch: f64, roll: f64| -> Matrix3<f64> {
                rotation(&Vector3::new(0.0, yaw, 0.0))
                    * rotation(&Vector3::new(pitch, 0.0, 0.0))
                    * rotation(&Vector3::new(0.0, 0.0, roll))
            };
            let (to_world, center, zoom) = match kind {
                Move::Travelling => (
                    turn(0.12 * (k - 0.5), 0.02, 0.0),
                    Vector3::new(-1.5 + 3.0 * k, 0.0, 0.6 * k),
                    1.0,
                ),
                Move::PanTranslate => (
                    turn(-0.35 + 0.7 * k, 0.05 * (tau * k).sin(), 0.0),
                    Vector3::new(1.0 * (k - 0.5), -0.1 * k, 0.4 * k),
                    1.0,
                ),
                Move::Handheld => {
                    let shake = |f: f64, p: f64| (tau * f * k * 10.0 + p).sin();
                    (
                        turn(
                            0.025 * shake(0.31, 0.0) + 0.01 * shake(1.7, 1.0),
                            0.02 * shake(0.53, 2.0) + 0.008 * shake(2.3, 0.5),
                            0.012 * shake(0.41, 1.3),
                        ),
                        Vector3::new(
                            0.12 * (tau * 1.5 * k).sin(),
                            0.04 * (tau * 3.0 * k).sin().abs(),
                            2.5 * k,
                        ),
                        1.0,
                    )
                }
                Move::RotationOnly => (
                    turn(-0.4 + 0.8 * k, 0.06 * (tau * k).sin(), 0.01),
                    Vector3::zeros(),
                    1.0,
                ),
                Move::DollyZoom => (
                    turn(0.08 * (k - 0.5), 0.0, 0.0),
                    Vector3::new(0.5 * k, 0.0, 2.0 * k),
                    1.0 + 0.4 * k,
                ),
                Move::PanZoom => (
                    turn(
                        -0.25 + 0.5 * k,
                        0.03 * (std::f64::consts::TAU * k).sin(),
                        0.0,
                    ),
                    Vector3::new(1.0 * (k - 0.5), 0.0, 0.3 * k),
                    1.0 + 0.4 * k,
                ),
            };
            (Pose::from_center(to_world.transpose(), center), zoom)
        })
        .collect()
}

/// Les images d'un plan : `frames` images de `width` × `height`, focale de base `focal`.
pub fn render_clip(
    scene: &Scene,
    kind: Move,
    frames: usize,
    width: usize,
    height: usize,
    focal: f64,
) -> Vec<GrayFrame> {
    trajectory(kind, frames)
        .iter()
        .map(|(pose, zoom)| {
            let lens = Lens {
                f: focal * zoom,
                cx: (width as f64 - 1.0) / 2.0,
                cy: (height as f64 - 1.0) / 2.0,
            };
            scene.render(pose, &lens, width, height)
        })
        .collect()
}

/// Écart de chaque position estimée à la vraie, après le meilleur alignement de similitude
/// (méthode d'Umeyama : rotation, translation, échelle), en unités de la vraie trajectoire.
pub fn aligned_errors(estimated: &[Vector3<f64>], truth: &[Vector3<f64>]) -> Vec<f64> {
    let n = estimated.len().min(truth.len());
    if n < 2 {
        return vec![0.0; n];
    }
    let mean_e = estimated[..n].iter().sum::<Vector3<f64>>() / n as f64;
    let mean_t = truth[..n].iter().sum::<Vector3<f64>>() / n as f64;
    let mut cov = Matrix3::zeros();
    let mut var_e = 0.0;
    for i in 0..n {
        let (e, t) = (estimated[i] - mean_e, truth[i] - mean_t);
        cov += t * e.transpose();
        var_e += e.norm_squared();
    }
    let svd = cov.svd(true, true);
    let (Some(u), Some(v_t)) = (svd.u, svd.v_t) else {
        return vec![f64::INFINITY; n];
    };
    let mut s = Matrix3::identity();
    if (u * v_t).determinant() < 0.0 {
        s[(2, 2)] = -1.0;
    }
    let r = u * s * v_t;
    let scale = (Matrix3::from_diagonal(&svd.singular_values) * s).trace() / var_e.max(1e-30);
    let t = mean_t - r * mean_e * scale;
    (0..n)
        .map(|i| (r * estimated[i] * scale + t - truth[i]).norm())
        .collect()
}

/// Écart de trajectoire après alignement (`aligned_errors`) : (quadratique moyen, maximal).
pub fn trajectory_error(estimated: &[Vector3<f64>], truth: &[Vector3<f64>]) -> (f64, f64) {
    let errors = aligned_errors(estimated, truth);
    if errors.is_empty() {
        return (0.0, 0.0);
    }
    let rms = (errors.iter().map(|e| e * e).sum::<f64>() / errors.len() as f64).sqrt();
    (rms, errors.iter().copied().fold(0.0, f64::max))
}

/// Longueur du chemin parcouru par une suite de positions.
pub fn path_length(positions: &[Vector3<f64>]) -> f64 {
    positions.windows(2).map(|w| (w[1] - w[0]).norm()).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_scaled_rotated_copy_of_a_path_aligns_exactly() {
        let truth: Vec<Vector3<f64>> = (0..10)
            .map(|k| Vector3::new(k as f64, (k as f64 * 0.7).sin(), 0.1 * (k * k) as f64))
            .collect();
        let r = rotation(&Vector3::new(0.3, -0.2, 0.9));
        let copy: Vec<Vector3<f64>> = truth
            .iter()
            .map(|x| r * x * 0.37 + Vector3::new(1.0, 2.0, 3.0))
            .collect();
        let (rms, max) = trajectory_error(&copy, &truth);
        assert!(rms < 1e-9 && max < 1e-9, "{rms} {max}");
    }

    #[test]
    fn the_room_is_textured_and_the_bare_room_is_flat() {
        let lens = Lens {
            f: 100.0,
            cx: 39.5,
            cy: 29.5,
        };
        let img = Scene::room().render(&Pose::identity(), &lens, 80, 60);
        let min = img.data.iter().min().copied().unwrap_or(0);
        let max = img.data.iter().max().copied().unwrap_or(0);
        assert!(max - min > 60, "{min}..{max}");
        let bare = Scene::bare_room().render(&Pose::identity(), &lens, 80, 60);
        assert!(bare.data.iter().all(|&v| v == bare.data[0]));
    }
}
