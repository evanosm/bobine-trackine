//! Pyramide d'images et suivi de points Lucas-Kanade pyramidal (méthode de Bouguet) : chaque
//! point est cherché d'abord sur l'image la plus réduite (grands mouvements), puis affiné
//! niveau par niveau jusqu'à la pleine résolution (précision au centième de pixel).

use crate::image::{GrayFrame, Plane, Point};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

/// Un niveau de la pyramide : l'image et ses gradients.
#[derive(Clone, Debug)]
pub(crate) struct Level {
    pub image: Plane,
    pub gx: Plane,
    pub gy: Plane,
}

/// Pyramide d'une image : le niveau 0 est la pleine résolution, chaque niveau suivant est
/// deux fois plus petit. Se construit une fois par image et sert à tous ses points.
#[derive(Clone, Debug)]
pub struct Pyramid {
    pub(crate) levels: Vec<Level>,
}

impl Pyramid {
    /// `levels` = nombre de niveaux voulus (au moins 1) ; on s'arrête avant une image de moins
    /// de 16 pixels de côté.
    pub fn new(frame: &GrayFrame, levels: usize) -> Self {
        let mut planes = vec![Plane::from_frame(frame)];
        while planes.len() < levels.max(1) {
            // `last()` existe toujours : `planes` commence avec un élément.
            let Some(last) = planes.last() else { break };
            if last.width < 32 || last.height < 32 {
                break;
            }
            let half = last.half();
            planes.push(half);
        }
        let levels = planes
            .into_iter()
            .map(|image| {
                let (gx, gy) = image.gradients();
                Level { image, gx, gy }
            })
            .collect();
        Self { levels }
    }

    pub fn level_count(&self) -> usize {
        self.levels.len()
    }

    pub fn width(&self) -> usize {
        self.levels[0].image.width
    }

    pub fn height(&self) -> usize {
        self.levels[0].image.height
    }

    pub(crate) fn base(&self) -> &Level {
        &self.levels[0]
    }
}

/// Réglages du suivi de points.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LkParams {
    /// Demi-côté de la fenêtre comparée (7 = fenêtre de 15×15 pixels).
    pub window_radius: usize,
    /// Niveaux de pyramide utilisés (le mouvement maximal suivi vaut environ
    /// `window_radius × 2^(levels − 1)` pixels).
    pub levels: usize,
    pub max_iterations: usize,
    /// Arrêt quand une itération déplace le point de moins de ce nombre de pixels.
    pub epsilon: f64,
    /// Plus petite valeur propre moyenne de la matrice de structure (intensités entre 0 et 1)
    /// sous laquelle la fenêtre est jugée trop unie pour être suivie.
    pub min_eigen: f64,
}

impl Default for LkParams {
    fn default() -> Self {
        Self {
            window_radius: 7,
            levels: 4,
            max_iterations: 30,
            epsilon: 0.003,
            min_eigen: 1e-5,
        }
    }
}

/// Ce qu'est devenu un point.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PointStatus {
    Tracked,
    /// Fenêtre trop unie : la position n'est pas mesurable.
    LowTexture,
    /// Le point (ou sa fenêtre) sort de l'image.
    OutOfBounds,
    /// Le calcul ne converge pas (mouvement trop grand ou image trop différente).
    Diverged,
}

/// Résultat pour un point.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct PointTrack {
    pub position: Point,
    pub status: PointStatus,
    /// Écart moyen d'intensité entre les deux fenêtres, en niveaux de gris (0 à 255).
    pub error: f64,
}

/// Suit `points` de l'image `prev` vers l'image `next`. `guesses` (même longueur, facultatif)
/// donne une position de départ dans `next` (prédiction) ; sinon on part de la même position.
pub fn track_points(
    prev: &Pyramid,
    next: &Pyramid,
    points: &[Point],
    guesses: Option<&[Point]>,
    params: &LkParams,
) -> Vec<PointTrack> {
    // Chaque point est indépendant des autres : rayon les répartit sur les cœurs, et `collect`
    // rend les résultats dans l'ordre des points (même sortie qu'une boucle simple).
    points
        .par_iter()
        .with_min_len(8)
        .enumerate()
        .map(|(i, &p)| {
            let guess = guesses.and_then(|g| g.get(i).copied()).unwrap_or(p);
            track_one(prev, next, p, guess, params)
        })
        .collect()
}

fn track_one(
    prev: &Pyramid,
    next: &Pyramid,
    p: Point,
    guess: Point,
    params: &LkParams,
) -> PointTrack {
    let r = params.window_radius as f64;
    let base = prev.base();
    if !base.image.contains(p.x, p.y, r) {
        return PointTrack {
            position: guess,
            status: PointStatus::OutOfBounds,
            error: f64::INFINITY,
        };
    }
    let top = params
        .levels
        .max(1)
        .min(prev.level_count())
        .min(next.level_count())
        - 1;
    let top_scale = (1u32 << top) as f64;
    // Déplacement déjà estimé, exprimé au niveau courant.
    let mut g = guess.minus(p).scale(1.0 / top_scale);
    let mut low_texture = false;
    for level in (0..=top).rev() {
        let scale = (1u32 << level) as f64;
        let pl = p.scale(1.0 / scale);
        let a = &prev.levels[level];
        let b = &next.levels[level];
        match refine_at_level(a, b, pl, g, params) {
            Some((v, weak)) => {
                g = g.plus(v);
                if level == 0 {
                    low_texture = weak;
                }
            }
            None => {
                return PointTrack {
                    position: guess,
                    status: PointStatus::Diverged,
                    error: f64::INFINITY,
                };
            }
        }
        if level > 0 {
            g = g.scale(2.0);
        }
    }
    let position = p.plus(g);
    let base_next = next.base();
    if !base_next.image.contains(position.x, position.y, r) {
        return PointTrack {
            position,
            status: PointStatus::OutOfBounds,
            error: f64::INFINITY,
        };
    }
    let error = window_error(
        &base.image,
        &base_next.image,
        p,
        position,
        params.window_radius,
    );
    let status = if low_texture {
        PointStatus::LowTexture
    } else {
        PointStatus::Tracked
    };
    PointTrack {
        position,
        status,
        error,
    }
}

/// Itérations de Gauss-Newton à un niveau. Renvoie le déplacement ajouté et « fenêtre unie ».
fn refine_at_level(
    a: &Level,
    b: &Level,
    p: Point,
    g: Point,
    params: &LkParams,
) -> Option<(Point, bool)> {
    let r = params.window_radius as isize;
    let side = (2 * r + 1) as usize;
    let n = side * side;
    let mut template = Vec::with_capacity(n);
    let mut grad = Vec::with_capacity(n);
    let (mut gxx, mut gxy, mut gyy) = (0.0f64, 0.0f64, 0.0f64);
    for dy in -r..=r {
        for dx in -r..=r {
            let x = p.x + dx as f64;
            let y = p.y + dy as f64;
            let ix = f64::from(a.gx.sample(x, y));
            let iy = f64::from(a.gy.sample(x, y));
            template.push(f64::from(a.image.sample(x, y)));
            grad.push((ix, iy));
            gxx += ix * ix;
            gxy += ix * iy;
            gyy += iy * iy;
        }
    }
    let det = gxx * gyy - gxy * gxy;
    // Plus petite valeur propre de [[gxx, gxy], [gxy, gyy]], ramenée à un pixel.
    let half_trace = (gxx + gyy) / 2.0;
    let min_eig = half_trace - (half_trace * half_trace - det).max(0.0).sqrt();
    let weak = min_eig / (n as f64) < params.min_eigen;
    if det.abs() < 1e-12 {
        // Fenêtre parfaitement unie : rien à mesurer à ce niveau, on garde l'estimation.
        return Some((Point::default(), true));
    }
    let mut v = Point::default();
    for _ in 0..params.max_iterations {
        let (mut bx, mut by) = (0.0, 0.0);
        // Même somme qu'avant : `a + b + c + d` s'évalue de gauche à droite, donc la partie
        // commune `(p + g) + v` se calcule une fois sans changer un seul arrondi.
        let (origin_x, origin_y) = (p.x + g.x + v.x, p.y + g.y + v.y);
        let mut samples = template.iter().zip(&grad);
        for dy in -r..=r {
            let y = origin_y + dy as f64;
            for dx in -r..=r {
                let x = origin_x + dx as f64;
                let Some((&t, &(gx, gy))) = samples.next() else {
                    break;
                };
                let diff = t - f64::from(b.image.sample(x, y));
                bx += diff * gx;
                by += diff * gy;
            }
        }
        let step = Point::new((gyy * bx - gxy * by) / det, (gxx * by - gxy * bx) / det);
        if !step.x.is_finite() || !step.y.is_finite() {
            return None;
        }
        v = v.plus(step);
        let limit = (b.image.width + b.image.height) as f64;
        if v.x.abs() > limit || v.y.abs() > limit {
            return None;
        }
        if step.x.hypot(step.y) < params.epsilon {
            break;
        }
    }
    Some((v, weak))
}

/// Affinage Lucas-Kanade d'un motif rectangulaire (translation seule, méthode « inverse
/// compositionnelle » : gradients du motif calculés une fois). `template` est centré sur
/// `((largeur − 1) / 2, (hauteur − 1) / 2)` ; `start` = position de ce centre dans `image`. Gain
/// et décalage de luminosité sont compensés à chaque itération (comme la corrélation normalisée).
/// Rend la position affinée, ou `None` si le calcul ne converge pas (motif uni, divergence).
pub(crate) fn refine_translation(
    template: &Plane,
    image: &Plane,
    start: Point,
    iterations: usize,
) -> Option<Point> {
    let (tw, th) = (template.width, template.height);
    let (cx, cy) = ((tw as f64 - 1.0) / 2.0, (th as f64 - 1.0) / 2.0);
    let (gx, gy) = template.gradients();
    let n = (tw * th) as f64;
    let mean_t = template.data.iter().map(|&v| f64::from(v)).sum::<f64>() / n;
    let spread_t = (template
        .data
        .iter()
        .map(|&v| (f64::from(v) - mean_t).powi(2))
        .sum::<f64>()
        / n)
        .sqrt();
    // Matrice de structure du motif (constante : c'est l'intérêt de la méthode inverse). Le bord
    // du motif est sauté : ses gradients y sont faussés par le bord répété.
    let inner = |i: usize, j: usize| i > 0 && j > 0 && i + 1 < tw && j + 1 < th;
    let (mut gxx, mut gxy, mut gyy) = (0.0f64, 0.0f64, 0.0f64);
    for j in 0..th {
        for i in 0..tw {
            if !inner(i, j) {
                continue;
            }
            let k = j * tw + i;
            let (ix, iy) = (f64::from(gx.data[k]), f64::from(gy.data[k]));
            gxx += ix * ix;
            gxy += ix * iy;
            gyy += iy * iy;
        }
    }
    let det = gxx * gyy - gxy * gxy;
    if det.abs() < 1e-12 || spread_t < 1e-6 {
        return None;
    }
    let mut c = start;
    let mut window = vec![0.0f64; tw * th];
    for _ in 0..iterations {
        // Fenêtre de l'image sous le motif, puis sa moyenne et son écart type.
        for j in 0..th {
            for i in 0..tw {
                let x = c.x + i as f64 - cx;
                let y = c.y + j as f64 - cy;
                window[j * tw + i] = f64::from(image.sample(x, y));
            }
        }
        let mean_i = window.iter().sum::<f64>() / n;
        let spread_i = (window.iter().map(|v| (v - mean_i).powi(2)).sum::<f64>() / n).sqrt();
        if spread_i < 1e-6 {
            return None;
        }
        let gain = spread_t / spread_i;
        let (mut bx, mut by) = (0.0, 0.0);
        for j in 0..th {
            for i in 0..tw {
                if !inner(i, j) {
                    continue;
                }
                let k = j * tw + i;
                let error = (window[k] - mean_i) * gain - (f64::from(template.data[k]) - mean_t);
                bx += f64::from(gx.data[k]) * error;
                by += f64::from(gy.data[k]) * error;
            }
        }
        let step = Point::new((gyy * bx - gxy * by) / det, (gxx * by - gxy * bx) / det);
        if !step.x.is_finite() || !step.y.is_finite() {
            return None;
        }
        // Méthode inverse : le pas calculé sur le motif se retranche de la position.
        c = c.minus(step);
        if step.x.hypot(step.y) < 0.001 {
            break;
        }
    }
    Some(c)
}

/// Écart absolu moyen (en niveaux de gris) entre la fenêtre autour de `p` dans `a` et celle
/// autour de `q` dans `b`.
pub(crate) fn window_error(a: &Plane, b: &Plane, p: Point, q: Point, radius: usize) -> f64 {
    let r = radius as isize;
    let mut sum = 0.0;
    let mut n = 0.0;
    for dy in -r..=r {
        for dx in -r..=r {
            let va = a.sample(p.x + dx as f64, p.y + dy as f64);
            let vb = b.sample(q.x + dx as f64, q.y + dy as f64);
            sum += f64::from((va - vb).abs());
            n += 1.0;
        }
    }
    sum / n * 255.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synthetic::{Texture, render_translated};

    fn grid_points(cx: f64, cy: f64, step: f64, count: usize) -> Vec<Point> {
        let mut out = Vec::new();
        let half = (count as f64 - 1.0) / 2.0;
        for j in 0..count {
            for i in 0..count {
                out.push(Point::new(
                    cx + (i as f64 - half) * step,
                    cy + (j as f64 - half) * step,
                ));
            }
        }
        out
    }

    #[test]
    fn pyramid_halves_each_level() {
        let tex = Texture::new(3);
        let frame = render_translated(&tex, 160, 120, 0.0, 0.0);
        let pyr = Pyramid::new(&frame, 4);
        assert_eq!(pyr.level_count(), 3);
        assert_eq!(pyr.levels[1].image.width, 80);
        assert_eq!(pyr.levels[2].image.height, 30);
    }

    #[test]
    fn subpixel_translation_is_recovered_within_a_tenth_of_a_pixel() {
        let tex = Texture::new(7);
        let a = render_translated(&tex, 200, 160, 0.0, 0.0);
        let b = render_translated(&tex, 200, 160, 3.37, -1.81);
        let pa = Pyramid::new(&a, 4);
        let pb = Pyramid::new(&b, 4);
        let points = grid_points(100.0, 80.0, 18.0, 5);
        let tracks = track_points(&pa, &pb, &points, None, &LkParams::default());
        let mut worst: f64 = 0.0;
        for (p, t) in points.iter().zip(&tracks) {
            assert_eq!(t.status, PointStatus::Tracked);
            let expected = Point::new(p.x + 3.37, p.y - 1.81);
            worst = worst.max(t.position.distance(expected));
            assert!(t.error < 3.0, "erreur résiduelle {}", t.error);
        }
        eprintln!("mesure : pire écart {worst:.4} px");
        assert!(worst < 0.1, "pire écart {worst} px");
    }

    #[test]
    fn large_motion_is_recovered_by_the_pyramid() {
        let tex = Texture::new(11);
        let a = render_translated(&tex, 240, 180, 0.0, 0.0);
        let b = render_translated(&tex, 240, 180, 22.4, 15.1);
        let pa = Pyramid::new(&a, 4);
        let pb = Pyramid::new(&b, 4);
        let points = grid_points(110.0, 85.0, 20.0, 3);
        let tracks = track_points(&pa, &pb, &points, None, &LkParams::default());
        for (p, t) in points.iter().zip(&tracks) {
            let expected = Point::new(p.x + 22.4, p.y + 15.1);
            assert!(t.position.distance(expected) < 0.2, "{:?}", t);
        }
    }

    #[test]
    fn flat_area_is_reported_as_low_texture() {
        let flat = GrayFrame::from_fn(64, 64, |_, _| 0.5);
        let pyr = Pyramid::new(&flat, 3);
        let tracks = track_points(
            &pyr,
            &pyr,
            &[Point::new(32.0, 32.0)],
            None,
            &LkParams::default(),
        );
        assert_ne!(tracks[0].status, PointStatus::Tracked);
    }

    #[test]
    fn point_near_the_border_is_out_of_bounds() {
        let tex = Texture::new(1);
        let a = render_translated(&tex, 64, 64, 0.0, 0.0);
        let pyr = Pyramid::new(&a, 2);
        let tracks = track_points(
            &pyr,
            &pyr,
            &[Point::new(2.0, 30.0)],
            None,
            &LkParams::default(),
        );
        assert_eq!(tracks[0].status, PointStatus::OutOfBounds);
    }
}
