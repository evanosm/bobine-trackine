//! Alignement direct robuste d'une zone (moteur « à la Mocha ») : TOUS les pixels d'une zone de
//! l'image de référence sont comparés à l'image courante à travers un modèle de mouvement, et le
//! modèle est ajusté pour que les intensités coïncident.
//!
//! Méthode publiée (état de l'art ouvert, voir `docs/rea-mocha-ae.md`) :
//! - Lucas-Kanade « additif direct » sur les paramètres du modèle (Baker et Matthews, « Lucas-Kanade
//!   20 years on », 2004), résolu par Gauss-Newton amorti (Levenberg-Marquardt) ;
//! - pyramide de la plus petite image à la pleine résolution (grands mouvements) ;
//! - modèle d'illumination gain et décalage (Silveira et Malis) ;
//! - moindres carrés repondérés (IRLS) : poids de Huber pour démarrer puis biweight de Tukey,
//!   échelle robuste par la médiane des écarts absolus. Un objet devant la zone, un reflet, un
//!   écran qui change d'image : leurs pixels s'écartent du modèle et ne pèsent plus rien ;
//! - modèles de Mocha : translation, similitude (échelle et rotation), affine (avec cisaillement)
//!   et perspective (homographie).
//!
//! Le modèle va des coordonnées NORMALISÉES de la zone (centre en 0, demi-taille 1, mêmes à tous
//! les étages) vers les pixels de l'image courante à pleine résolution.

use crate::geometry::{Affine, Homography, Similarity};
use crate::image::Point;
use crate::lk::{Level, Pyramid};
use nalgebra::{DMatrix, DVector};

/// Mouvement autorisé à la zone (les modèles de Mocha).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    /// Position seule : la forme garde l'échelle et l'orientation de la référence.
    Translation,
    /// Position, échelle et rotation.
    Similarity,
    /// Position, échelle, rotation et cisaillement.
    Affine,
    /// Plan vu en perspective (homographie).
    Perspective,
}

impl Motion {
    pub fn from_name(name: &str) -> Option<Motion> {
        match name {
            "translation" | "position" => Some(Motion::Translation),
            "similarity" => Some(Motion::Similarity),
            "affine" => Some(Motion::Affine),
            "perspective" => Some(Motion::Perspective),
            _ => None,
        }
    }

    /// Paramètres géométriques du modèle.
    fn count(self) -> usize {
        match self {
            Motion::Translation => 2,
            Motion::Similarity => 4,
            Motion::Affine => 6,
            Motion::Perspective => 8,
        }
    }
}

/// Échantillons visés par étage : assez pour la précision, peu pour la vitesse.
const SAMPLES_PER_LEVEL: f64 = 7_000.0;
/// Plus petit côté de la zone à l'étage le plus réduit (en dessous, elle ne ressemble à rien).
const MIN_TOP_SIDE: f64 = 24.0;
/// Itérations au plus par étage.
const ITERATIONS: usize = 30;
/// Arrêt quand un pas déplace les coins de la zone de moins de ce nombre de pixels de l'étage.
const STEP_DONE: f64 = 0.005;
/// Constante du biweight de Tukey (en écarts types robustes) : 95 % d'efficacité sur un bruit
/// gaussien.
const TUKEY: f64 = 4.685;
/// Constante de Huber (en écarts types robustes).
const HUBER: f64 = 1.345;
/// Écart type robuste minimal (intensités de 0 à 1) : un bruit plus faible n'existe pas en 8 bits
/// compressés, et un σ nul rejetterait tout.
const MIN_SIGMA: f64 = 0.004;

/// Échantillons d'un étage : position normalisée et valeur de référence.
struct Samples {
    points: Vec<Point>,
    values: Vec<f32>,
}

/// La zone de référence : ses échantillons à chaque étage de la pyramide.
pub struct Reference {
    motion: Motion,
    /// Pixels de l'image de référence → coordonnées normalisées.
    normalize: Homography,
    /// Étage 0 en premier.
    levels: Vec<Samples>,
    /// Demi-taille de la zone en pixels (sert à juger un pas en pixels).
    half: f64,
}

/// Résultat d'un alignement.
#[derive(Clone, Copy, Debug)]
pub struct Aligned {
    /// Pixels de l'image de référence → pixels de l'image courante.
    pub model: Homography,
    pub gain: f64,
    pub offset: f64,
    /// Part des échantillons visibles qui suivent le modèle (poids de Tukey > 0), de 0 à 1.
    pub inliers: f64,
    /// Part des échantillons dans l'image courante, de 0 à 1.
    pub visible: f64,
    /// Corrélation normalisée sur les échantillons qui suivent le modèle (−1 à 1).
    pub correlation: f64,
    /// Écart type robuste final des intensités (0 à 1).
    pub sigma: f64,
}

/// Vrai si `p` est dans le polygone convexe ou non `poly` (règle du nombre de croisements).
pub fn inside_polygon(p: Point, poly: &[Point]) -> bool {
    let mut inside = false;
    let n = poly.len();
    for i in 0..n {
        let (a, b) = (poly[i], poly[(i + 1) % n]);
        if (a.y > p.y) != (b.y > p.y) {
            let x = a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x);
            if p.x < x {
                inside = !inside;
            }
        }
    }
    inside
}

/// Distance de `p` au bord du polygone (pixels).
fn edge_distance(p: Point, poly: &[Point]) -> f64 {
    let n = poly.len();
    (0..n)
        .map(|i| {
            let (a, b) = (poly[i], poly[(i + 1) % n]);
            let ab = b.minus(a);
            let len2 = ab.x * ab.x + ab.y * ab.y;
            let t = if len2 > 0.0 {
                (((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / len2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            p.distance(a.plus(ab.scale(t)))
        })
        .fold(f64::INFINITY, f64::min)
}

impl Reference {
    /// Zone `shape` (polygone en pixels de l'image de référence) moins les zones `exclude`
    /// (polygones, mêmes pixels), échantillonnée dans `pyramid`. `None` si la zone est trop
    /// petite, hors de l'image ou unie.
    pub fn new(
        pyramid: &Pyramid,
        shape: &[Point],
        exclude: &[Vec<Point>],
        motion: Motion,
    ) -> Option<Reference> {
        if shape.len() < 3 {
            return None;
        }
        let x0 = shape.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
        let x1 = shape.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
        let y0 = shape.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        let y1 = shape.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
        let side = (x1 - x0).min(y1 - y0);
        if side.is_nan() || side < 8.0 {
            return None;
        }
        let center = Point::new((x0 + x1) / 2.0, (y0 + y1) / 2.0);
        let half = ((x1 - x0).max(y1 - y0) / 2.0).max(1.0);
        let normalize = Homography {
            m: [
                1.0 / half,
                0.0,
                -center.x / half,
                0.0,
                1.0 / half,
                -center.y / half,
                0.0,
                0.0,
                1.0,
            ],
        };
        let mut levels = Vec::new();
        for (l, level) in pyramid.levels.iter().enumerate() {
            let k = (1u32 << l) as f64;
            if l > 0 && side / k < MIN_TOP_SIDE {
                break;
            }
            let image = &level.image;
            let step = (((x1 - x0) * (y1 - y0)) / (k * k) / SAMPLES_PER_LEVEL)
                .sqrt()
                .max(1.0);
            // Les pixels à moins d'un pixel de l'étage du bord voient aussi ce qui est autour.
            let margin = 1.0 * k;
            let mut samples = Samples {
                points: Vec::new(),
                values: Vec::new(),
            };
            let mut y = y0 / k;
            while y <= y1 / k {
                let mut x = x0 / k;
                while x <= x1 / k {
                    let p = Point::new(x * k, y * k);
                    let kept = inside_polygon(p, shape)
                        && edge_distance(p, shape) >= margin
                        && !exclude.iter().any(|e| inside_polygon(p, e))
                        && image.contains(x, y, 1.0);
                    if kept {
                        samples.points.push(normalize.apply(p));
                        samples.values.push(image.sample(x, y));
                    }
                    x += step;
                }
                y += step;
            }
            if samples.points.len() < 40 {
                break;
            }
            levels.push(samples);
        }
        let base = levels.first()?;
        if spread(&base.values) < 0.01 {
            return None;
        }
        Some(Reference {
            motion,
            normalize,
            levels,
            half,
        })
    }

    pub fn motion(&self) -> Motion {
        self.motion
    }

    /// Étages utilisables (le premier = pleine résolution).
    pub fn level_count(&self) -> usize {
        self.levels.len()
    }

    /// Aligne la zone dans `image` en partant de `guess` (référence → image courante), de
    /// l'étage `from_level` (au plus le plus réduit) jusqu'à la pleine résolution. `None` si
    /// l'alignement diverge ou voit trop peu de la zone.
    pub fn align(
        &self,
        image: &Pyramid,
        guess: &Homography,
        from_level: usize,
        search: f64,
    ) -> Option<Aligned> {
        let back = self.normalize.inverse()?;
        let start = back.then(guess)?;
        let mut params = Params::of(self.motion, &start, self.half);
        let (mut gain, mut offset) = (1.0, 0.0);
        let top = from_level
            .min(self.levels.len() - 1)
            .min(image.levels.len() - 1);
        if search > 0.0 {
            self.search_translation(
                &self.levels[top],
                &image.levels[top],
                top,
                &mut params,
                search,
            );
        }
        let mut last = None;
        for l in (0..=top).rev() {
            let solved = self.align_level(
                &self.levels[l],
                &image.levels[l],
                l,
                l == top,
                &mut params,
                &mut gain,
                &mut offset,
            )?;
            last = Some(solved);
        }
        let (inliers, visible, correlation, sigma) = last?;
        Some(Aligned {
            model: self.normalize.then(&params.homography())?,
            gain,
            offset,
            inliers,
            visible,
            correlation,
            sigma,
        })
    }

    /// Recherche exhaustive de la translation à l'étage `l` (« grand mouvement » de Mocha) :
    /// chaque décalage entier de l'étage dans un rayon de `search` pixels (pleine résolution)
    /// autour du départ, jugé par l'écart absolu TRONQUÉ (un objet devant la zone coûte au plus
    /// la troncature, il ne tire pas la zone vers lui). Le meilleur décalage déplace `params`.
    fn search_translation(
        &self,
        samples: &Samples,
        level: &Level,
        l: usize,
        params: &mut Params,
        search: f64,
    ) {
        const TRUNCATE: f64 = 0.08;
        let k = (1u32 << l) as f64;
        let reach = (search / k).ceil().clamp(1.0, 24.0) as i64;
        // Échantillons sous-pris pour la recherche : 1 500 suffisent à classer les décalages.
        let stride = (samples.points.len() / 1500).max(1);
        let m = params.m;
        let placed: Vec<(f64, f64, f32)> = samples
            .points
            .iter()
            .zip(&samples.values)
            .step_by(stride)
            .filter_map(|(p, &t)| project(&m, *p).map(|(u, v, _)| (u / k, v / k, t)))
            .collect();
        let score = |dx: f64, dy: f64| -> f64 {
            let (mut sum, mut seen) = (0.0, 0usize);
            for &(u, v, t) in &placed {
                if level.image.contains(u + dx, v + dy, 1.0) {
                    let r = f64::from(level.image.sample(u + dx, v + dy)) - f64::from(t);
                    sum += r.abs().min(TRUNCATE);
                    seen += 1;
                }
            }
            // Peu d'échantillons visibles : décalage écarté.
            if seen * 2 < placed.len() {
                f64::INFINITY
            } else {
                sum / seen as f64
            }
        };
        let mut best = (score(0.0, 0.0), 0.0, 0.0);
        for dy in -reach..=reach {
            for dx in -reach..=reach {
                let s = score(dx as f64, dy as f64);
                if s < best.0 {
                    best = (s, dx as f64, dy as f64);
                }
            }
        }
        params.shift(best.1 * k, best.2 * k);
    }

    /// Gauss-Newton repondéré à un étage (Levenberg-Marquardt : un pas qui augmente le coût est
    /// annulé et l'amortissement grandit). Rend (part suivie, part visible, corrélation, σ).
    #[allow(clippy::too_many_arguments)]
    fn align_level(
        &self,
        samples: &Samples,
        level: &Level,
        l: usize,
        coarsest: bool,
        params: &mut Params,
        gain: &mut f64,
        offset: &mut f64,
    ) -> Option<(f64, f64, f64, f64)> {
        let k = (1u32 << l) as f64;
        let n = params.motion.count() + 2;
        let unit = [
            Point::new(-1.0, -1.0),
            Point::new(1.0, -1.0),
            Point::new(1.0, 1.0),
            Point::new(-1.0, 1.0),
        ];
        let mut lambda: f64 = 1e-4;
        let mut sigma = self.sigma_at(samples, level, k, params, *gain, *offset)?;
        // État accepté : paramètres et équations normales qui y ont été calculées.
        let mut accepted: Option<(Params, f64, f64, Normal)> = None;
        let mut since_sigma = 0usize;
        for iteration in 0..ITERATIONS {
            // Sur l'étage le plus réduit : d'abord la position seule (le bassin de convergence
            // d'un modèle à 8 paramètres est étroit), et le gain figé (loin du bon alignement,
            // baisser le gain réduit aussi les écarts : il s'effondrerait).
            let translation_only = coarsest && iteration < 6;
            let photometric = !(coarsest && iteration < 8);
            let tukey = !coarsest || iteration >= 3;
            let normal = self.normal(
                samples,
                level,
                k,
                params,
                (*gain, *offset),
                sigma,
                tukey,
                (translation_only, photometric),
            )?;
            if normal.visible < 0.15 {
                return None;
            }
            if coarsest && iteration == 3 {
                // Passage de Huber à Tukey : les coûts ne se comparent plus.
                accepted = None;
            }
            match &accepted {
                Some((p, g, o, before)) if normal.cost > before.cost * 1.000_001 => {
                    // Le pas a empiré : retour à l'état accepté, pas plus prudent.
                    *params = p.clone();
                    *gain = *g;
                    *offset = *o;
                    lambda *= 10.0;
                    if lambda > 1e6 {
                        break;
                    }
                }
                _ => {
                    lambda = (lambda / 3.0).max(1e-7);
                    accepted = Some((params.clone(), *gain, *offset, normal));
                }
            }
            let Some((_, _, _, base)) = &accepted else {
                return None;
            };
            let mut damped = base.jtj.clone();
            for a in 0..n {
                damped[(a, a)] += lambda * base.jtj[(a, a)] + 1e-12;
            }
            let delta = damped.cholesky()?.solve(&(-&base.jtr));
            let before = unit.map(|c| params.homography().apply(c));
            params.add(&delta);
            *gain += delta[n - 2];
            *offset += delta[n - 1];
            let moved = unit
                .iter()
                .zip(before)
                .map(|(c, b)| params.homography().apply(*c).distance(b))
                .fold(0.0, f64::max);
            if !moved.is_finite() || !(*gain > 0.2 && *gain < 5.0) {
                return None;
            }
            // L'échelle robuste suit l'alignement : recalculée tous les quatre pas acceptés.
            since_sigma += 1;
            if since_sigma >= 4 {
                since_sigma = 0;
                sigma = self.sigma_at(samples, level, k, params, *gain, *offset)?;
                accepted = None;
            }
            if moved / k < STEP_DONE && !translation_only && photometric {
                break;
            }
        }
        // Bilan à cet étage : part suivie et corrélation sur ce qui suit le modèle.
        let m = params.homography().m;
        let (mut seen, mut kept) = (0usize, 0usize);
        let mut pairs = Vec::with_capacity(samples.points.len());
        for (p, &t) in samples.points.iter().zip(&samples.values) {
            let w = m[6] * p.x + m[7] * p.y + 1.0;
            let u = (m[0] * p.x + m[1] * p.y + m[2]) / w / k;
            let v = (m[3] * p.x + m[4] * p.y + m[5]) / w / k;
            if !level.image.contains(u, v, 1.0) {
                continue;
            }
            seen += 1;
            let i = f64::from(level.image.sample(u, v));
            if robust_weight((*gain * i + *offset - f64::from(t)) / sigma, true) > 0.0 {
                kept += 1;
                pairs.push((f64::from(t), i));
            }
        }
        let inliers = kept as f64 / seen.max(1) as f64;
        let visible = seen as f64 / samples.points.len() as f64;
        Some((inliers, visible, correlation(&pairs), sigma))
    }

    /// Écart type robuste des intensités à travers `params` (médiane des écarts absolus).
    fn sigma_at(
        &self,
        samples: &Samples,
        level: &Level,
        k: f64,
        params: &Params,
        gain: f64,
        offset: f64,
    ) -> Option<f64> {
        let m = params.m;
        let mut residuals = Vec::with_capacity(samples.points.len());
        for (p, &t) in samples.points.iter().zip(&samples.values) {
            let Some((u, v, _)) = project(&m, *p) else {
                continue;
            };
            if level.image.contains(u / k, v / k, 1.0) {
                let i = f64::from(level.image.sample(u / k, v / k));
                residuals.push(gain * i + offset - f64::from(t));
            }
        }
        if residuals.len() * 100 < samples.points.len() * 15 {
            return None;
        }
        Some((1.4826 * median_abs(&residuals)).max(MIN_SIGMA))
    }

    /// Coût robuste et équations normales repondérées à travers `params`.
    /// `frozen` : (position seule, gain et décalage libres).
    #[allow(clippy::too_many_arguments)]
    fn normal(
        &self,
        samples: &Samples,
        level: &Level,
        k: f64,
        params: &Params,
        (gain, offset): (f64, f64),
        sigma: f64,
        tukey: bool,
        (translation_only, photometric): (bool, bool),
    ) -> Option<Normal> {
        let n = params.motion.count() + 2;
        let m = params.m;
        let translation = params.translation_columns();
        let mut jtj = DMatrix::<f64>::zeros(n, n);
        let mut jtr = DVector::<f64>::zeros(n);
        let mut cost = 0.0;
        let mut seen = 0usize;
        let mut row = vec![0.0; n];
        for (p, &t) in samples.points.iter().zip(&samples.values) {
            let Some((u0, v0, w)) = project(&m, *p) else {
                continue;
            };
            let (u, v) = (u0 / k, v0 / k);
            if !level.image.contains(u, v, 1.0) {
                continue;
            }
            seen += 1;
            let i = f64::from(level.image.sample(u, v));
            let r = gain * i + offset - f64::from(t);
            cost += robust_cost(r / sigma, tukey);
            let wr = robust_weight(r / sigma, tukey);
            if wr <= 0.0 {
                continue;
            }
            // Gradient de l'étage, ramené aux pixels de pleine résolution.
            let gx = gain * f64::from(level.gx.sample(u, v)) / k;
            let gy = gain * f64::from(level.gy.sample(u, v)) / k;
            params.jacobian(*p, (u0, v0, w), gx, gy, &mut row);
            if translation_only {
                for (c, value) in row.iter_mut().enumerate().take(n - 2) {
                    if !translation.contains(&c) {
                        *value = 0.0;
                    }
                }
            }
            row[n - 2] = if photometric { i } else { 0.0 };
            row[n - 1] = if photometric { 1.0 } else { 0.0 };
            // jtj += wr · row · rowᵀ (triangle bas seulement, recopié après).
            for a in 0..n {
                let ra = row[a] * wr;
                jtr[a] += ra * r;
                for b in 0..=a {
                    jtj[(a, b)] += ra * row[b];
                }
            }
        }
        for a in 0..n {
            for b in 0..a {
                jtj[(b, a)] = jtj[(a, b)];
            }
        }
        Some(Normal {
            jtj,
            jtr,
            cost,
            visible: seen as f64 / samples.points.len().max(1) as f64,
        })
    }
}

/// Équations normales d'un pas.
struct Normal {
    jtj: DMatrix<f64>,
    jtr: DVector<f64>,
    cost: f64,
    visible: f64,
}

/// Position (pleine résolution) d'un point normalisé et dénominateur ; `None` à l'infini.
fn project(m: &[f64; 9], p: Point) -> Option<(f64, f64, f64)> {
    let w = m[6] * p.x + m[7] * p.y + 1.0;
    if w.abs() < 1e-9 {
        return None;
    }
    Some((
        (m[0] * p.x + m[1] * p.y + m[2]) / w,
        (m[3] * p.x + m[4] * p.y + m[5]) / w,
        w,
    ))
}
/// Paramètres du modèle, en coordonnées normalisées.
#[derive(Clone)]
struct Params {
    motion: Motion,
    /// Homographie normalisé → image (m[8] = 1) ; les paramètres du modèle en sont tirés.
    m: [f64; 9],
}

impl Params {
    /// Projette `h` (normalisé → image) sur le modèle : moindres carrés sur les coins et le
    /// centre de la zone normalisée. `half` : demi-taille de la zone dans la référence, l'échelle
    /// du modèle « translation ».
    fn of(motion: Motion, h: &Homography, half: f64) -> Params {
        let src = [
            Point::new(-1.0, -1.0),
            Point::new(1.0, -1.0),
            Point::new(1.0, 1.0),
            Point::new(-1.0, 1.0),
            Point::new(0.0, 0.0),
        ];
        let dst = src.map(|p| h.apply(p));
        let m = match motion {
            Motion::Perspective => h.m,
            Motion::Affine => Affine::fit(&src, &dst).map_or(h.m, |a| a.to_homography().m),
            Motion::Similarity => {
                Similarity::fit(&src, &dst).map_or(h.m, |s| Homography::from_similarity(&s).m)
            }
            Motion::Translation => {
                let c = dst[4];
                [half, 0.0, c.x, 0.0, half, c.y, 0.0, 0.0, 1.0]
            }
        };
        Params { motion, m }
    }

    fn homography(&self) -> Homography {
        Homography { m: self.m }
    }

    /// Déplace la zone de (dx, dy) pixels de pleine résolution.
    fn shift(&mut self, dx: f64, dy: f64) {
        // Translation après le modèle : la ligne du bas (perspective) entre dans les deux.
        for c in 0..3 {
            self.m[c] += dx * self.m[6 + c];
            self.m[3 + c] += dy * self.m[6 + c];
        }
    }

    /// Colonnes de la translation dans les paramètres du modèle.
    fn translation_columns(&self) -> [usize; 2] {
        match self.motion {
            Motion::Perspective | Motion::Affine => [2, 5],
            Motion::Similarity => [2, 3],
            Motion::Translation => [0, 1],
        }
    }

    /// Dérivées de l'intensité par rapport aux paramètres géométriques, dans `row[..count]`.
    /// `(u, v, w)` : position (pleine résolution) avant division et dénominateur.
    fn jacobian(&self, p: Point, (u, v, w): (f64, f64, f64), gx: f64, gy: f64, row: &mut [f64]) {
        match self.motion {
            Motion::Perspective => {
                row[0] = gx * p.x / w;
                row[1] = gx * p.y / w;
                row[2] = gx / w;
                row[3] = gy * p.x / w;
                row[4] = gy * p.y / w;
                row[5] = gy / w;
                row[6] = -(gx * u + gy * v) * p.x / w;
                row[7] = -(gx * u + gy * v) * p.y / w;
            }
            Motion::Affine => {
                row[0] = gx * p.x;
                row[1] = gx * p.y;
                row[2] = gx;
                row[3] = gy * p.x;
                row[4] = gy * p.y;
                row[5] = gy;
            }
            // m = [a, −b, tx, b, a, ty] : u = a·x − b·y + tx, v = b·x + a·y + ty.
            Motion::Similarity => {
                row[0] = gx * p.x + gy * p.y;
                row[1] = -gx * p.y + gy * p.x;
                row[2] = gx;
                row[3] = gy;
            }
            Motion::Translation => {
                row[0] = gx;
                row[1] = gy;
            }
        }
    }

    fn add(&mut self, d: &DVector<f64>) {
        match self.motion {
            Motion::Perspective => {
                for k in 0..8 {
                    self.m[k] += d[k];
                }
            }
            Motion::Affine => {
                for k in 0..6 {
                    self.m[k] += d[k];
                }
            }
            Motion::Similarity => {
                self.m[0] += d[0];
                self.m[4] += d[0];
                self.m[3] += d[1];
                self.m[1] -= d[1];
                self.m[2] += d[2];
                self.m[5] += d[3];
            }
            Motion::Translation => {
                self.m[2] += d[0];
                self.m[5] += d[1];
            }
        }
    }
}

/// Poids IRLS d'un écart réduit `z` (écart / σ).
fn robust_weight(z: f64, tukey: bool) -> f64 {
    let a = z.abs();
    if tukey {
        if a >= TUKEY {
            0.0
        } else {
            let q = 1.0 - (a / TUKEY).powi(2);
            q * q
        }
    } else if a <= HUBER {
        1.0
    } else {
        HUBER / a
    }
}

/// Coût robuste d'un écart réduit (sert à juger si un pas améliore).
fn robust_cost(z: f64, tukey: bool) -> f64 {
    let a = z.abs();
    if tukey {
        let c2 = TUKEY * TUKEY / 6.0;
        if a >= TUKEY {
            c2
        } else {
            c2 * (1.0 - (1.0 - (a / TUKEY).powi(2)).powi(3))
        }
    } else if a <= HUBER {
        a * a / 2.0
    } else {
        HUBER * (a - HUBER / 2.0)
    }
}

fn median_abs(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut v: Vec<f64> = values.iter().map(|x| x.abs()).collect();
    let mid = v.len() / 2;
    // `select_nth_unstable_by` : place la médiane sans trier tout le tableau.
    v.select_nth_unstable_by(mid, f64::total_cmp);
    v[mid]
}

fn correlation(pairs: &[(f64, f64)]) -> f64 {
    let n = pairs.len() as f64;
    if n < 2.0 {
        return 0.0;
    }
    let (ma, mb) = pairs
        .iter()
        .fold((0.0, 0.0), |(a, b), (x, y)| (a + x / n, b + y / n));
    let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
    for (x, y) in pairs {
        ab += (x - ma) * (y - mb);
        aa += (x - ma) * (x - ma);
        bb += (y - mb) * (y - mb);
    }
    if aa <= 1e-12 || bb <= 1e-12 {
        return 0.0;
    }
    ab / (aa * bb).sqrt()
}

/// Écart type des valeurs (0 à 1).
fn spread(values: &[f32]) -> f64 {
    let n = values.len() as f64;
    if n < 2.0 {
        return 0.0;
    }
    let mean = values.iter().map(|&v| f64::from(v)).sum::<f64>() / n;
    let var = values
        .iter()
        .map(|&v| (f64::from(v) - mean).powi(2))
        .sum::<f64>()
        / n;
    var.sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image::GrayFrame;
    use crate::synthetic::{Texture, apply_h};
    use nalgebra::Matrix3;

    const W: usize = 320;
    const H: usize = 240;

    fn quad() -> Vec<Point> {
        vec![
            Point::new(100.0, 70.0),
            Point::new(220.0, 70.0),
            Point::new(220.0, 170.0),
            Point::new(100.0, 170.0),
        ]
    }

    fn worst(model: &Homography, truth: &Matrix3<f64>) -> f64 {
        quad()
            .iter()
            .map(|&c| model.apply(c).distance(apply_h(truth, c)))
            .fold(0.0, f64::max)
    }

    /// Texture à deux échelles (détails de 4 à 27 px, comme une image réelle réduite) : la
    /// référence, puis la même vue à travers `truth`.
    fn frames(truth: &Matrix3<f64>) -> (GrayFrame, GrayFrame) {
        let fine = Texture::new(7);
        let coarse = Texture::new(8);
        let look = |s: Point| 0.5 * fine.value(s.x, s.y) + 0.5 * coarse.value(s.x / 3.0, s.y / 3.0);
        let view = |h: &Matrix3<f64>| {
            let inv = h.try_inverse().unwrap_or_else(Matrix3::identity);
            GrayFrame::from_fn(W, H, |x, y| look(apply_h(&inv, Point::new(x, y))))
        };
        (view(&Matrix3::identity()), view(truth))
    }

    #[test]
    fn a_perspective_motion_is_found_within_five_hundredths_of_a_pixel() {
        let truth = Matrix3::new(1.05, 0.04, 6.3, -0.03, 0.98, -4.1, 0.0002, -0.0001, 1.0);
        let (a, b) = frames(&truth);
        let reference =
            Reference::new(&Pyramid::new(&a, 4), &quad(), &[], Motion::Perspective).expect("zone");
        let found = reference
            .align(&Pyramid::new(&b, 4), &Homography::IDENTITY, 3, 30.0)
            .expect("alignement");
        assert!(worst(&found.model, &truth) < 0.05, "{found:?}");
        assert!(
            found.inliers > 0.95 && found.correlation > 0.99,
            "{found:?}"
        );
    }

    #[test]
    fn the_pyramid_catches_a_twenty_pixel_jump_from_a_wrong_start() {
        let truth = Matrix3::new(1.0, 0.0, 18.0, 0.0, 1.0, -14.0, 0.0, 0.0, 1.0);
        let (a, b) = frames(&truth);
        let reference =
            Reference::new(&Pyramid::new(&a, 5), &quad(), &[], Motion::Similarity).expect("zone");
        let found = reference
            .align(&Pyramid::new(&b, 5), &Homography::IDENTITY, 4, 30.0)
            .expect("alignement");
        assert!(worst(&found.model, &truth) < 0.05, "{found:?}");
    }

    #[test]
    fn a_change_of_light_is_absorbed_by_gain_and_offset() {
        let truth = Matrix3::new(1.0, 0.0, 3.4, 0.0, 1.0, 2.2, 0.0, 0.0, 1.0);
        let (a, mut b) = frames(&truth);
        for v in &mut b.data {
            *v = (f64::from(*v) * 0.7 + 30.0).round() as u8;
        }
        let reference =
            Reference::new(&Pyramid::new(&a, 4), &quad(), &[], Motion::Affine).expect("zone");
        let found = reference
            .align(&Pyramid::new(&b, 4), &Homography::IDENTITY, 3, 30.0)
            .expect("alignement");
        assert!(worst(&found.model, &truth) < 0.05, "{found:?}");
        assert!((found.gain - 1.0 / 0.7).abs() < 0.03, "{found:?}");
    }

    #[test]
    fn an_object_over_a_third_of_the_zone_is_ignored_by_the_robust_weights() {
        let truth = Matrix3::new(1.02, 0.01, 4.0, -0.01, 1.02, 3.0, 0.0, 0.0, 1.0);
        let (a, mut b) = frames(&truth);
        // Une main : un rectangle uni sur le tiers gauche de la zone dans l'image courante.
        for y in 60..190 {
            for x in 90..150 {
                b.data[y * W + x] = 20;
            }
        }
        let reference =
            Reference::new(&Pyramid::new(&a, 4), &quad(), &[], Motion::Perspective).expect("zone");
        let found = reference
            .align(&Pyramid::new(&b, 4), &Homography::IDENTITY, 3, 30.0)
            .expect("alignement");
        assert!(
            worst(&found.model, &truth) < 0.25,
            "{} {found:?}",
            worst(&found.model, &truth)
        );
        assert!(found.inliers < 0.8, "{found:?}");
    }

    #[test]
    fn excluded_areas_are_not_compared() {
        let truth = Matrix3::new(1.0, 0.0, 2.5, 0.0, 1.0, -1.5, 0.0, 0.0, 1.0);
        let (a, mut b) = frames(&truth);
        // L'écran change d'image : tout l'intérieur, exclu, est remplacé par du bruit.
        for y in 90..150 {
            for x in 120..200 {
                b.data[y * W + x] = ((x * 37 + y * 91) % 251) as u8;
            }
        }
        let screen = vec![
            Point::new(115.0, 85.0),
            Point::new(205.0, 85.0),
            Point::new(205.0, 155.0),
            Point::new(115.0, 155.0),
        ];
        let reference = Reference::new(
            &Pyramid::new(&a, 4),
            &quad(),
            &[screen],
            Motion::Perspective,
        )
        .expect("zone");
        let found = reference
            .align(&Pyramid::new(&b, 4), &Homography::IDENTITY, 3, 30.0)
            .expect("alignement");
        assert!(worst(&found.model, &truth) < 0.05, "{found:?}");
        assert!(found.inliers > 0.95, "{found:?}");
    }

    #[test]
    fn the_translation_model_keeps_the_reference_shape() {
        let truth = Matrix3::new(1.0, 0.0, 7.25, 0.0, 1.0, -3.5, 0.0, 0.0, 1.0);
        let (a, b) = frames(&truth);
        let reference =
            Reference::new(&Pyramid::new(&a, 4), &quad(), &[], Motion::Translation).expect("zone");
        let found = reference
            .align(&Pyramid::new(&b, 4), &Homography::IDENTITY, 3, 30.0)
            .expect("alignement");
        assert!(worst(&found.model, &truth) < 0.05, "{found:?}");
        let m = found.model.m;
        assert!((m[0] - 1.0).abs() < 1e-9 && m[1].abs() < 1e-9, "{m:?}");
    }
}
