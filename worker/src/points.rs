//! Suivi de points (lot T1) : un motif rectangulaire posé sur une image est cherché dans une zone
//! de recherche de l'image suivante, comme le suiveur de points des logiciels de compositing.
//!
//! Pour chaque image :
//! 1. la zone de recherche est centrée sur la position prédite (dernière position + dernier
//!    mouvement) ;
//! 2. la corrélation normalisée (NCC) du motif est calculée en tout point de la zone sur l'étage
//!    le plus réduit d'une pyramide (motif et zone réduits de moitié à chaque étage), puis les
//!    trois meilleurs pics sont affinés étage par étage jusqu'à la pleine résolution ;
//! 3. affinage sous-pixel : parabole sur le pic, puis quelques itérations Lucas-Kanade
//!    (`lk::refine_translation`) ;
//! 4. recalage direct du motif DE DÉPART (`align.rs`, similitude : position, échelle et rotation, gain et décalage, poids de
//!    Tukey) à partir de cette place et de la forme de l'image précédente : le motif suit sa
//!    rotation et son échelle sans dériver (l'affine, essayée, suit moins bien la rue du banc réel), et un reflet ou un bout d'objet qui
//!    passe ne pèse plus rien. Le motif cherché à l'étape 2 est redessiné à cette forme ;
//! 5. confiance = ressemblance du motif recalé (corrélation sur les pixels qui suivent le
//!    modèle, réduite quand moins des trois quarts le suivent : une main qui cache la moitié du
//!    motif fait tomber la confiance) ; sans recalage, corrélation au point trouvé ; netteté =
//!    écart au second pic.
//!
//! Sous le seuil de confiance, la politique choisie s'applique : continuer, s'arrêter,
//! extrapoler le mouvement ou adapter le motif. Les images sont en niveaux de gris (luminance) :
//! c'est ce que Bobine donne aux plugins.

use crate::align::{Aligned, Motion, Reference};
use crate::geometry::Homography;
use crate::image::{GrayFrame, Plane, Point};
use crate::lk::{Pyramid, refine_translation};

/// Traitement de l'image avant comparaison.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Prefilter {
    None,
    /// Flou gaussien de ce rayon en pixels (écart type = rayon / 2) : grain, bruit.
    Blur(f64),
    /// Accentuation (masque flou) : motif peu contrasté.
    Sharpen,
}

/// Ce qu'on fait d'une image dont la confiance tombe sous le seuil.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BelowPolicy {
    /// La position trouvée est gardée telle quelle.
    Continue,
    /// Le point s'arrête à l'image précédente.
    Stop,
    /// La position suit le dernier mouvement mesuré (le motif est cherché autour ensuite).
    Extrapolate,
    /// La position trouvée est gardée et le motif devient ce qu'on vient de trouver.
    Adapt,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PointOptions {
    pub prefilter: Prefilter,
    /// Position au centième de pixel (sinon au pixel près).
    pub subpixel: bool,
    /// Adapter le motif à chaque image fiable : mélange du motif de départ et du dernier trouvé.
    pub adapt: bool,
    /// Seuil de confiance, 0 à 1.
    pub threshold: f64,
    pub below: BelowPolicy,
}

impl Default for PointOptions {
    fn default() -> Self {
        Self {
            prefilter: Prefilter::None,
            subpixel: true,
            adapt: false,
            threshold: 0.8,
            below: BelowPolicy::Stop,
        }
    }
}

/// Un point posé : centre du motif, demi-côtés du motif et de la zone de recherche (pixels).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PointSetup {
    pub center: Point,
    pub feature: (f64, f64),
    pub search: (f64, f64),
}

/// Ce qu'est devenu le point à une image.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PointState {
    /// Trouvé, confiance au-dessus du seuil.
    Tracked,
    /// Trouvé sous le seuil, gardé (politique « continuer »).
    Low,
    /// Sous le seuil : position déduite du mouvement précédent.
    Extrapolated,
    /// Sous le seuil : position trouvée, motif remplacé.
    Adapted,
    /// Arrêté (sous le seuil avec « s'arrêter », ou sorti de l'image) : rien à cette image.
    Stopped,
}

impl PointState {
    pub fn name(self) -> &'static str {
        match self {
            PointState::Tracked => "tracked",
            PointState::Low => "low",
            PointState::Extrapolated => "extrapolated",
            PointState::Adapted => "adapted",
            PointState::Stopped => "stopped",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PointStep {
    pub center: Point,
    /// Corrélation normalisée au point trouvé, ramenée entre 0 et 1.
    pub confidence: f64,
    /// Écart entre le meilleur pic et le second (0 = ambigu, motif répété).
    pub sharpness: f64,
    pub state: PointState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PointError {
    /// Le motif sort de l'image.
    Outside,
    /// Le motif est trop uni pour être suivi.
    TooUniform,
}

/// Confiance au-dessus de laquelle un motif adapté se mélange au dernier trouvé.
const ADAPT_CONFIDENCE: f64 = 0.9;
/// Part du motif de départ dans un motif adapté (le reste : le dernier trouvé).
const ADAPT_ORIGINAL_SHARE: f32 = 0.5;
/// Itérations Lucas-Kanade de l'affinage sous-pixel.
const LK_ITERATIONS: usize = 12;
/// Rayon de recherche visé à l'étage le plus réduit de la pyramide (pixels de cet étage).
const COARSE_REACH: f64 = 6.0;
/// Plus petit côté d'un motif réduit (en dessous, il ne ressemble plus à rien).
const MIN_COARSE_SIDE: usize = 7;

pub struct PointTracker {
    setup: PointSetup,
    options: PointOptions,
    /// Motif posé au départ (traité) et motif courant (adapté ou non), centrés sur leur milieu.
    original: Plane,
    template: Plane,
    center: Point,
    /// Dernier mouvement mesuré (pixels par image), pour prédire et extrapoler.
    velocity: Point,
    stopped: bool,
    /// Recalage direct du motif de départ ; `None` si le motif est trop petit pour lui.
    reference: Option<Reference>,
    /// Motif de départ → image courante (similitude).
    shape: Homography,
    /// Centre du motif dans l'image de départ (ou de la dernière adaptation).
    anchor: Point,
    /// Découpe de l'image de départ autour du motif : sert à redessiner le motif déformé.
    origin: Crop,
}

/// Image partagée par tous les points d'une image : le plan de calcul et sa pyramide (calculés
/// une fois, pas une fois par point).
pub struct SharedFrame {
    plane: Plane,
    pyramid: Pyramid,
}

impl SharedFrame {
    pub fn new(frame: &GrayFrame) -> SharedFrame {
        SharedFrame {
            plane: Plane::from_frame(frame),
            pyramid: Pyramid::new(frame, PYRAMID_LEVELS),
        }
    }
}

/// Étages de la pyramide du recalage direct (motif de 12 à 400 px).
const PYRAMID_LEVELS: usize = 3;
/// Part des pixels du motif qui suivent le modèle sous laquelle la confiance baisse.
const FULL_INLIERS: f64 = 0.75;

/// Confiance d'un recalage : ressemblance des pixels qui suivent le modèle, réduite quand ils
/// sont trop peu nombreux.
fn aligned_confidence(a: &Aligned) -> f64 {
    (a.correlation * (a.inliers / FULL_INLIERS).min(1.0)).clamp(0.0, 1.0)
}

/// Rectangle du motif autour de `c`.
fn feature_rect(c: Point, (fw, fh): (f64, f64)) -> [Point; 4] {
    [
        Point::new(c.x - fw, c.y - fh),
        Point::new(c.x + fw, c.y - fh),
        Point::new(c.x + fw, c.y + fh),
        Point::new(c.x - fw, c.y + fh),
    ]
}

/// Homographie de translation.
fn translation(d: Point) -> Homography {
    Homography {
        m: [1.0, 0.0, d.x, 0.0, 1.0, d.y, 0.0, 0.0, 1.0],
    }
}

impl PointTracker {
    /// Pose le point sur `frame` (son motif est pris là).
    pub fn new(
        frame: &GrayFrame,
        setup: PointSetup,
        options: PointOptions,
    ) -> Result<Self, PointError> {
        Self::on_frame(&SharedFrame::new(frame), setup, options)
    }

    /// Pose le point sur une image déjà préparée.
    pub fn on_frame(
        frame: &SharedFrame,
        setup: PointSetup,
        options: PointOptions,
    ) -> Result<Self, PointError> {
        let plane = &frame.plane;
        let (fw, fh) = setup.feature;
        let c = setup.center;
        if !(fw >= 2.0 && fh >= 2.0)
            || c.x - fw < 0.0
            || c.y - fh < 0.0
            || c.x + fw > plane.width as f64 - 1.0
            || c.y + fh > plane.height as f64 - 1.0
        {
            return Err(PointError::Outside);
        }
        let template = sample_patch(plane, c, template_size(setup.feature), options.prefilter);
        if spread(&template.data) < 0.01 {
            return Err(PointError::TooUniform);
        }
        Ok(Self {
            setup,
            options,
            original: template.clone(),
            template,
            center: c,
            velocity: Point::default(),
            stopped: false,
            reference: Reference::new(
                &frame.pyramid,
                &feature_rect(c, setup.feature),
                &[],
                Motion::Similarity,
            ),
            shape: Homography::IDENTITY,
            anchor: c,
            origin: Crop::around(plane, c, (2.0 * fw + 8.0, 2.0 * fh + 8.0), Prefilter::None),
        })
    }

    /// Recommence le motif à `center` dans `frame` (politique « adapter »).
    fn adapt_at(&mut self, frame: &SharedFrame, center: Point) {
        let (fw, fh) = self.setup.feature;
        self.reference = Reference::new(
            &frame.pyramid,
            &feature_rect(center, self.setup.feature),
            &[],
            Motion::Similarity,
        );
        self.shape = Homography::IDENTITY;
        self.anchor = center;
        self.origin = Crop::around(
            &frame.plane,
            center,
            (2.0 * fw + 8.0, 2.0 * fh + 8.0),
            Prefilter::None,
        );
    }

    /// Le motif cherché par corrélation, redessiné à la forme courante (rotation, échelle) :
    /// sans lui, un motif qui a tourné de 20° ne ressemble plus à son départ.
    fn redraw_template(&mut self) {
        let m = self.shape.m;
        let still = (m[0] - 1.0).abs() < 0.01
            && m[1].abs() < 0.01
            && m[3].abs() < 0.01
            && (m[4] - 1.0).abs() < 0.01;
        if still || self.options.adapt {
            if !self.options.adapt {
                self.template = self.original.clone();
            }
            return;
        }
        let Some(back) = self.shape.inverse() else {
            return;
        };
        let size = template_size(self.setup.feature);
        let pad = filter_pad(self.options.prefilter) + 1.0;
        let (w, h) = (size.0 + 2 * pad as usize, size.1 + 2 * pad as usize);
        let (cx, cy) = ((w as f64 - 1.0) / 2.0, (h as f64 - 1.0) / 2.0);
        // Centre du motif dans l'image courante, à la forme courante.
        let here = self.shape.apply(self.anchor);
        let mut data = Vec::with_capacity(w * h);
        for j in 0..h {
            for i in 0..w {
                let p = Point::new(here.x + i as f64 - cx, here.y + j as f64 - cy);
                let s = self.origin.to_local(back.apply(p));
                data.push(self.origin.plane.sample(s.x, s.y));
            }
        }
        let wide = apply_filter(
            &Plane {
                width: w,
                height: h,
                data,
            },
            self.options.prefilter,
        );
        let p = pad as usize;
        let mut cut = Vec::with_capacity(size.0 * size.1);
        for j in 0..size.1 {
            let row = (j + p) * w + p;
            cut.extend_from_slice(&wide.data[row..row + size.0]);
        }
        self.template = Plane {
            width: size.0,
            height: size.1,
            data: cut,
        };
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped
    }

    /// Cherche le point dans l'image suivante (dans l'ordre de l'analyse, avant ou arrière).
    pub fn step(&mut self, frame: &GrayFrame) -> PointStep {
        self.step_on(&SharedFrame::new(frame))
    }

    /// Comme `step`, sur une image déjà préparée (partagée par tous les points).
    pub fn step_on(&mut self, frame: &SharedFrame) -> PointStep {
        let plane = &frame.plane;
        let stopped = |center| PointStep {
            center,
            confidence: 0.0,
            sharpness: 0.0,
            state: PointState::Stopped,
        };
        if self.stopped {
            return stopped(self.center);
        }
        let predicted = self.center.plus(self.velocity);
        self.redraw_template();
        let Some(mut found) = self.search(plane, predicted) else {
            self.stopped = true;
            return stopped(self.center);
        };
        // Recalage direct du motif de départ, à partir de la place trouvée et de la forme de
        // l'image précédente. Gardé s'il reste près de la place trouvée (sinon la corrélation
        // avait raison et le recalage a glissé ailleurs).
        let mut aligned_shape = None;
        if self.options.subpixel
            && let Some(reference) = &self.reference
        {
            let moved = found.center.minus(self.shape.apply(self.anchor));
            let reach = self.setup.feature.0.max(self.setup.feature.1) / 2.0;
            let aligned = self
                .shape
                .then(&translation(moved))
                .and_then(|guess| reference.align(&frame.pyramid, &guess, 1, 0.0))
                .filter(|a| {
                    // D'une image à la suivante, la forme change peu (8 % au plus par coefficient) :
                    // un recalage qui tord le motif s'est ajusté sur autre chose.
                    let (m, s) = (a.model.m, self.shape.m);
                    let steady = [0, 1, 3, 4].iter().all(|&i| (m[i] - s[i]).abs() < 0.08);
                    steady && a.model.apply(self.anchor).distance(found.center) < reach
                });
            if let Some(a) = aligned {
                found.center = a.model.apply(self.anchor);
                found.confidence = aligned_confidence(&a);
                aligned_shape = Some(a.model);
            }
        }
        let high = found.confidence >= self.options.threshold;
        let state = if high {
            PointState::Tracked
        } else {
            match self.options.below {
                BelowPolicy::Continue => PointState::Low,
                BelowPolicy::Stop => {
                    self.stopped = true;
                    return stopped(self.center);
                }
                BelowPolicy::Extrapolate => PointState::Extrapolated,
                BelowPolicy::Adapt => PointState::Adapted,
            }
        };
        let center = if state == PointState::Extrapolated {
            predicted
        } else {
            found.center
        };
        // Sorti de l'image : le point s'arrête là.
        let (fw, fh) = self.setup.feature;
        if center.x - fw < 0.0
            || center.y - fh < 0.0
            || center.x + fw > plane.width as f64 - 1.0
            || center.y + fh > plane.height as f64 - 1.0
        {
            self.stopped = true;
            return stopped(self.center);
        }
        if state != PointState::Extrapolated {
            self.velocity = center.minus(self.center);
        }
        self.center = center;
        if state != PointState::Extrapolated
            && let Some(shape) = aligned_shape
        {
            self.shape = shape;
        } else {
            // Sans recalage : la forme garde sa déformation et suit la position.
            let moved = center.minus(self.shape.apply(self.anchor));
            self.shape = self.shape.then(&translation(moved)).unwrap_or(self.shape);
        }
        let size = template_size(self.setup.feature);
        if state == PointState::Adapted {
            self.template = sample_patch(plane, center, size, self.options.prefilter);
            self.original = self.template.clone();
            self.adapt_at(frame, center);
        } else if self.options.adapt && high && found.confidence >= ADAPT_CONFIDENCE {
            let last = sample_patch(plane, center, size, self.options.prefilter);
            self.template = blend(&self.original, &last, ADAPT_ORIGINAL_SHARE);
        }
        PointStep {
            center,
            confidence: found.confidence,
            sharpness: found.sharpness,
            state,
        }
    }

    /// Meilleure place du motif dans la zone de recherche autour de `predicted`.
    fn search(&self, plane: &Plane, predicted: Point) -> Option<Found> {
        let (fw, fh) = self.setup.feature;
        let (sw, sh) = self.setup.search;
        // Écart maximal du centre du motif à la prédiction (le motif reste dans la zone).
        let reach = ((sw - fw).max(2.0), (sh - fh).max(2.0));
        let pad = filter_pad(self.options.prefilter) + 2.0;
        let crop = Crop::around(
            plane,
            predicted,
            (sw + pad, sh + pad),
            self.options.prefilter,
        );
        // Étages : jusqu'à ce que la zone ne fasse plus que quelques pixels de rayon, sans que
        // le motif réduit devienne trop petit.
        let mut levels = 1usize;
        loop {
            let k = 1usize << levels;
            let reach_level = reach.0.max(reach.1) / k as f64;
            let side = self.template.width.min(self.template.height) / k;
            if reach_level < COARSE_REACH || side < MIN_COARSE_SIDE || levels >= 5 {
                break;
            }
            levels += 1;
        }
        let images = pyramid(&crop.plane, levels);
        let templates = pyramid(&self.template, levels);
        let top = levels - 1;
        let k = (1usize << top) as f64;
        // Centre prédit dans le repère de l'étage le plus réduit.
        let local = crop.to_local(predicted);
        let start = local.scale(1.0 / k);
        let (rx, ry) = (
            (reach.0 / k).ceil() as i64 + 1,
            (reach.1 / k).ceil() as i64 + 1,
        );
        let (cols, rows) = ((2 * rx + 1) as usize, (2 * ry + 1) as usize);
        let mut map = vec![f64::NEG_INFINITY; cols * rows];
        for j in -ry..=ry {
            for i in -rx..=rx {
                let p = Point::new(start.x + i as f64, start.y + j as f64);
                map[(j + ry) as usize * cols + (i + rx) as usize] =
                    ncc_at(&images[top], &templates[top], p);
            }
        }
        // Pics locaux de la carte, du meilleur au moins bon.
        let mut peaks: Vec<(f64, usize, usize)> = Vec::new();
        for y in 0..rows {
            for x in 0..cols {
                let v = map[y * cols + x];
                if !v.is_finite() {
                    continue;
                }
                let mut is_peak = true;
                for (dx, dy) in NEIGHBOURS {
                    let (nx, ny) = (x as i64 + dx, y as i64 + dy);
                    if nx < 0 || ny < 0 || nx >= cols as i64 || ny >= rows as i64 {
                        continue;
                    }
                    if map[ny as usize * cols + nx as usize] > v {
                        is_peak = false;
                        break;
                    }
                }
                if is_peak {
                    peaks.push((v, x, y));
                }
            }
        }
        // `total_cmp` : tri complet des flottants (aucun NaN ici, mais le compilateur l'exige).
        peaks.sort_by(|a, b| b.0.total_cmp(&a.0));
        let at = |&(_, x, y): &(f64, usize, usize)| {
            Point::new(
                start.x + x as f64 - rx as f64,
                start.y + y as f64 - ry as f64,
            )
        };
        let first = peaks.first()?;
        // Second pic : le meilleur à plus d'un demi-motif du premier.
        let exclusion = (self.template.width.min(self.template.height) as f64 / 2.0 / k).max(2.0);
        let second = peaks.iter().find(|p| at(p).distance(at(first)) > exclusion);
        // Les trois meilleurs pics, et le second pic s'il n'en est pas, descendent la pyramide ;
        // le meilleur à la fin l'emporte. Les scores comparés sont tous ceux de l'étage 0.
        let mut candidates: Vec<Point> = peaks.iter().take(3).map(at).collect();
        if let Some(p) = second {
            candidates.push(at(p));
        }
        let mut refined: Vec<(f64, Point)> = candidates
            .into_iter()
            .map(|p| descend(&images, &templates, p, top))
            .collect();
        refined.sort_by(|a, b| b.0.total_cmp(&a.0));
        let (best_score, best) = *refined.first()?;
        let other = refined
            .iter()
            .skip(1)
            .find(|r| r.1.distance(best) > exclusion * k)
            .map(|r| r.0);
        let sharpness = other.map_or(1.0, |o| (best_score - o).clamp(0.0, 1.0));
        let mut position = best;
        let mut score = best_score;
        if self.options.subpixel {
            let parabola = parabola_peak(&images[0], &templates[0], best);
            let refinedlk = refine_translation(&templates[0], &images[0], parabola, LK_ITERATIONS)
                .filter(|p| p.distance(parabola) < 1.0);
            let candidate = refinedlk.unwrap_or(parabola);
            let s = ncc_at(&images[0], &templates[0], candidate);
            // Un affinage qui fait baisser la ressemblance est jeté.
            if s >= best_score - 0.02 {
                position = candidate;
                score = s;
            }
        }
        Some(Found {
            center: crop.to_frame(position),
            confidence: score.clamp(0.0, 1.0),
            sharpness,
        })
    }
}

struct Found {
    center: Point,
    confidence: f64,
    sharpness: f64,
}

const NEIGHBOURS: [(i64, i64); 8] = [
    (-1, -1),
    (0, -1),
    (1, -1),
    (-1, 0),
    (1, 0),
    (-1, 1),
    (0, 1),
    (1, 1),
];

/// Côtés du motif (impairs) pour ces demi-côtés.
fn template_size(feature: (f64, f64)) -> (usize, usize) {
    (
        2 * feature.0.round().max(1.0) as usize + 1,
        2 * feature.1.round().max(1.0) as usize + 1,
    )
}

/// Pixels à ajouter autour d'une découpe pour que le filtre ne voie pas le bord.
fn filter_pad(filter: Prefilter) -> f64 {
    match filter {
        Prefilter::None => 0.0,
        Prefilter::Blur(radius) => (1.5 * radius).ceil() + 1.0,
        Prefilter::Sharpen => 4.0,
    }
}

/// Une découpe de l'image (traitée), et son origine dans l'image.
struct Crop {
    plane: Plane,
    x0: f64,
    y0: f64,
}

impl Crop {
    /// Découpe de demi-côtés `half` autour de `center`, ramenée dans l'image, puis traitée.
    fn around(plane: &Plane, center: Point, half: (f64, f64), filter: Prefilter) -> Crop {
        // Au plus à l'avant-dernier pixel : la découpe garde au moins deux pixels de côté, même
        // pour un centre prédit hors de l'image (sinon `clamp` paniquait, min > max).
        let x0 = (center.x - half.0)
            .floor()
            .clamp(0.0, plane.width as f64 - 2.0);
        let y0 = (center.y - half.1)
            .floor()
            .clamp(0.0, plane.height as f64 - 2.0);
        let x1 = (center.x + half.0)
            .ceil()
            .clamp(x0 + 1.0, plane.width as f64 - 1.0);
        let y1 = (center.y + half.1)
            .ceil()
            .clamp(y0 + 1.0, plane.height as f64 - 1.0);
        let (w, h) = ((x1 - x0) as usize + 1, (y1 - y0) as usize + 1);
        let mut data = Vec::with_capacity(w * h);
        for y in 0..h {
            let start = (y0 as usize + y) * plane.width + x0 as usize;
            data.extend_from_slice(&plane.data[start..start + w]);
        }
        let raw = Plane {
            width: w,
            height: h,
            data,
        };
        Crop {
            plane: apply_filter(&raw, filter),
            x0,
            y0,
        }
    }

    fn to_local(&self, p: Point) -> Point {
        Point::new(p.x - self.x0, p.y - self.y0)
    }

    fn to_frame(&self, p: Point) -> Point {
        Point::new(p.x + self.x0, p.y + self.y0)
    }
}

/// Motif de côtés `size` centré sur `center` (lecture bilinéaire), traité par `filter`.
fn sample_patch(plane: &Plane, center: Point, size: (usize, usize), filter: Prefilter) -> Plane {
    let pad = filter_pad(filter);
    let half = (
        (size.0 as f64 - 1.0) / 2.0 + pad + 2.0,
        (size.1 as f64 - 1.0) / 2.0 + pad + 2.0,
    );
    let crop = Crop::around(plane, center, half, filter);
    let local = crop.to_local(center);
    let (cx, cy) = ((size.0 as f64 - 1.0) / 2.0, (size.1 as f64 - 1.0) / 2.0);
    let mut data = Vec::with_capacity(size.0 * size.1);
    for j in 0..size.1 {
        for i in 0..size.0 {
            data.push(
                crop.plane
                    .sample(local.x + i as f64 - cx, local.y + j as f64 - cy),
            );
        }
    }
    Plane {
        width: size.0,
        height: size.1,
        data,
    }
}

fn apply_filter(plane: &Plane, filter: Prefilter) -> Plane {
    match filter {
        Prefilter::None => plane.clone(),
        Prefilter::Blur(radius) => gaussian(plane, (radius / 2.0).max(0.3)),
        Prefilter::Sharpen => {
            // Masque flou : image + (image − image floue).
            let soft = gaussian(plane, 1.5);
            let data = plane
                .data
                .iter()
                .zip(&soft.data)
                .map(|(v, s)| v + (v - s))
                .collect();
            Plane {
                width: plane.width,
                height: plane.height,
                data,
            }
        }
    }
}

/// Flou gaussien séparable d'écart type `sigma` (bord répété).
fn gaussian(plane: &Plane, sigma: f64) -> Plane {
    let radius = (3.0 * sigma).ceil() as isize;
    let weights: Vec<f32> = (-radius..=radius)
        .map(|i| (-(i * i) as f64 / (2.0 * sigma * sigma)).exp() as f32)
        .collect();
    let total: f32 = weights.iter().sum();
    let weights: Vec<f32> = weights.iter().map(|w| w / total).collect();
    let (w, h) = (plane.width, plane.height);
    let pass = |src: &Plane, horizontal: bool| {
        let mut data = vec![0.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let mut acc = 0.0;
                for (k, weight) in weights.iter().enumerate() {
                    let d = k as isize - radius;
                    let v = if horizontal {
                        src.at(x as isize + d, y as isize)
                    } else {
                        src.at(x as isize, y as isize + d)
                    };
                    acc += weight * v;
                }
                data[y * w + x] = acc;
            }
        }
        Plane {
            width: w,
            height: h,
            data,
        }
    };
    let across = pass(plane, true);
    pass(&across, false)
}

/// Pyramide de `levels` étages (0 = pleine résolution).
fn pyramid(plane: &Plane, levels: usize) -> Vec<Plane> {
    let mut out = vec![plane.clone()];
    while out.len() < levels {
        // `last()` existe toujours : `out` commence avec un élément.
        let Some(last) = out.last() else { break };
        let half = last.half();
        out.push(half);
    }
    out
}

/// Corrélation normalisée entre le motif et l'image, motif centré sur `center` (lecture
/// bilinéaire). Un motif réduit par `half` garde son centre en `(côté − 1) / 2` à un quart de
/// pixel près, ce que l'étage suivant rattrape.
fn ncc_at(image: &Plane, template: &Plane, center: Point) -> f64 {
    let (tw, th) = (template.width, template.height);
    let (cx, cy) = ((tw as f64 - 1.0) / 2.0, (th as f64 - 1.0) / 2.0);
    let n = (tw * th) as f64;
    let (mut st, mut si, mut stt, mut sii, mut sti) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for j in 0..th {
        let y = center.y + j as f64 - cy;
        for i in 0..tw {
            let t = f64::from(template.data[j * tw + i]);
            let v = f64::from(image.sample(center.x + i as f64 - cx, y));
            st += t;
            si += v;
            stt += t * t;
            sii += v * v;
            sti += t * v;
        }
    }
    let cov = sti - st * si / n;
    let var_t = stt - st * st / n;
    let var_i = sii - si * si / n;
    if var_t < 1e-9 || var_i < 1e-9 {
        return 0.0;
    }
    cov / (var_t * var_i).sqrt()
}

/// Descend un pic de l'étage `top` à l'étage 0 : à chaque étage, la position doublée est
/// reprise au meilleur des 5 × 5 voisins. Rend la corrélation et la position à l'étage 0.
fn descend(images: &[Plane], templates: &[Plane], coarse: Point, top: usize) -> (f64, Point) {
    let mut p = coarse;
    let mut score = f64::NEG_INFINITY;
    for level in (0..top).rev() {
        p = p.scale(2.0);
        score = f64::NEG_INFINITY;
        let mut best = p;
        for j in -2i32..=2 {
            for i in -2i32..=2 {
                let q = Point::new(p.x + f64::from(i), p.y + f64::from(j));
                let s = ncc_at(&images[level], &templates[level], q);
                if s > score {
                    score = s;
                    best = q;
                }
            }
        }
        p = best;
    }
    if top == 0 {
        score = ncc_at(&images[0], &templates[0], p);
    }
    (score, p)
}

/// Sommet de la parabole passant par la corrélation au pic et à ses voisins (x puis y),
/// à un demi-pixel au plus du pic.
fn parabola_peak(image: &Plane, template: &Plane, peak: Point) -> Point {
    let s = |dx: f64, dy: f64| ncc_at(image, template, Point::new(peak.x + dx, peak.y + dy));
    let centre = s(0.0, 0.0);
    let vertex = |minus: f64, plus: f64| {
        let curvature = minus - 2.0 * centre + plus;
        if curvature >= -1e-9 {
            0.0
        } else {
            ((minus - plus) / (2.0 * curvature)).clamp(-0.5, 0.5)
        }
    };
    Point::new(
        peak.x + vertex(s(-1.0, 0.0), s(1.0, 0.0)),
        peak.y + vertex(s(0.0, -1.0), s(0.0, 1.0)),
    )
}

/// `share` × `a` + (1 − `share`) × `b` (deux motifs de même taille).
fn blend(a: &Plane, b: &Plane, share: f32) -> Plane {
    let data = a
        .data
        .iter()
        .zip(&b.data)
        .map(|(x, y)| share * x + (1.0 - share) * y)
        .collect();
    Plane {
        width: a.width,
        height: a.height,
        data,
    }
}

fn spread(values: &[f32]) -> f64 {
    let n = values.len().max(1) as f64;
    let mean = values.iter().map(|&v| f64::from(v)).sum::<f64>() / n;
    (values
        .iter()
        .map(|&v| (f64::from(v) - mean).powi(2))
        .sum::<f64>()
        / n)
        .sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synthetic::{Texture, render_translated};

    const W: usize = 240;
    const H: usize = 180;

    fn setup(x: f64, y: f64) -> PointSetup {
        PointSetup {
            center: Point::new(x, y),
            feature: (12.0, 12.0),
            search: (40.0, 40.0),
        }
    }

    /// Suit un point posé en (120, 90) sur des images décalées de `shift(k)` ; rend l'écart
    /// maximal au vrai et les pas.
    fn follow(
        tex: &Texture,
        frames: usize,
        shift: impl Fn(usize) -> (f64, f64),
        options: PointOptions,
    ) -> (f64, Vec<PointStep>) {
        let (dx0, dy0) = shift(0);
        let first = render_translated(tex, W, H, dx0, dy0);
        let mut tracker =
            PointTracker::new(&first, setup(120.0, 90.0), options).expect("point posé");
        let mut worst = 0.0f64;
        let mut steps = Vec::new();
        for k in 1..frames {
            let (dx, dy) = shift(k);
            let step = tracker.step(&render_translated(tex, W, H, dx, dy));
            if step.state != PointState::Stopped {
                let truth = Point::new(120.0 + dx - dx0, 90.0 + dy - dy0);
                worst = worst.max(step.center.distance(truth));
            }
            steps.push(step);
        }
        (worst, steps)
    }

    #[test]
    fn a_subpixel_motion_is_found_within_five_hundredths_of_a_pixel() {
        let tex = Texture::new(21);
        let (worst, steps) = follow(
            &tex,
            12,
            |k| (1.37 * k as f64, -0.61 * k as f64),
            PointOptions::default(),
        );
        assert!(worst < 0.05, "écart {worst}");
        assert!(steps.iter().all(|s| s.state == PointState::Tracked));
        assert!(steps.iter().all(|s| s.confidence > 0.95), "{steps:?}");
    }

    #[test]
    fn without_subpixel_the_position_is_a_whole_pixel_step() {
        let tex = Texture::new(22);
        let options = PointOptions {
            subpixel: false,
            ..PointOptions::default()
        };
        let (worst, steps) = follow(&tex, 6, |k| (2.0 * k as f64, k as f64), options);
        assert!(worst < 0.01, "écart {worst}");
        for s in steps {
            assert_eq!(s.center.x, s.center.x.round());
            assert_eq!(s.center.y, s.center.y.round());
        }
    }

    #[test]
    fn a_fast_motion_within_the_search_region_is_caught_by_the_pyramid() {
        let tex = Texture::new(23);
        // 22 px par image : bien plus que le motif (25 px), dans la zone (± 28 px).
        let (worst, _) = follow(
            &tex,
            5,
            |k| (22.0 * k as f64, -6.0 * k as f64),
            PointOptions::default(),
        );
        assert!(worst < 0.1, "écart {worst}");
    }

    #[test]
    fn blur_and_sharpen_still_find_the_point() {
        let tex = Texture::new(24);
        for prefilter in [Prefilter::Blur(3.0), Prefilter::Sharpen] {
            let options = PointOptions {
                prefilter,
                ..PointOptions::default()
            };
            let (worst, _) = follow(&tex, 6, |k| (1.6 * k as f64, 0.8 * k as f64), options);
            assert!(worst < 0.1, "{prefilter:?} : écart {worst}");
        }
    }

    /// Le motif disparaît (autre décor) à partir de l'image 4.
    fn vanishing(options: PointOptions) -> Vec<PointStep> {
        let tex = Texture::new(25);
        let other = Texture::new(99);
        let first = render_translated(&tex, W, H, 0.0, 0.0);
        let mut tracker = PointTracker::new(&first, setup(120.0, 90.0), options).expect("posé");
        (1..8)
            .map(|k| {
                let t = if k < 4 { &tex } else { &other };
                tracker.step(&render_translated(t, W, H, 2.0 * k as f64, 0.0))
            })
            .collect()
    }

    #[test]
    fn under_the_threshold_the_stop_policy_ends_the_point() {
        let steps = vanishing(PointOptions::default());
        assert!(steps[..3].iter().all(|s| s.state == PointState::Tracked));
        assert!(steps[3..].iter().all(|s| s.state == PointState::Stopped));
    }

    #[test]
    fn under_the_threshold_extrapolation_carries_the_last_motion_on() {
        let options = PointOptions {
            below: BelowPolicy::Extrapolate,
            ..PointOptions::default()
        };
        let steps = vanishing(options);
        for (k, s) in steps.iter().enumerate().skip(3) {
            assert_eq!(s.state, PointState::Extrapolated, "image {}", k + 1);
            let truth = 120.0 + 2.0 * (k + 1) as f64;
            assert!((s.center.x - truth).abs() < 0.1, "{s:?}");
        }
    }

    #[test]
    fn under_the_threshold_continue_and_adapt_keep_what_they_find() {
        for (below, state) in [
            (BelowPolicy::Continue, PointState::Low),
            (BelowPolicy::Adapt, PointState::Adapted),
        ] {
            let options = PointOptions {
                below,
                ..PointOptions::default()
            };
            let steps = vanishing(options);
            assert_eq!(steps[3].state, state);
            assert!(steps[3].confidence < 0.8);
        }
    }

    #[test]
    fn an_adapted_pattern_follows_a_slow_change_of_look() {
        // L'image s'éclaircit et perd du contraste peu à peu : la corrélation normalisée y est
        // insensible ; on vérifie seulement que l'adaptation ne fait pas dériver le point.
        let tex = Texture::new(26);
        let options = PointOptions {
            adapt: true,
            ..PointOptions::default()
        };
        let first = render_translated(&tex, W, H, 0.0, 0.0);
        let mut tracker = PointTracker::new(&first, setup(120.0, 90.0), options).expect("posé");
        for k in 1..15 {
            let fade = 1.0 - 0.03 * k as f64;
            let frame = GrayFrame::from_fn(W, H, |x, y| {
                0.2 + fade * tex.value(x - 1.2 * k as f64, y - 0.4 * k as f64)
            });
            let s = tracker.step(&frame);
            let truth = Point::new(120.0 + 1.2 * k as f64, 90.0 + 0.4 * k as f64);
            assert!(s.center.distance(truth) < 0.1, "image {k} : {s:?}");
        }
    }

    #[test]
    fn a_repeated_pattern_has_no_sharp_peak() {
        // Rayures verticales : le motif se retrouve tous les 10 px le long de x.
        let stripes = |dx: f64| {
            GrayFrame::from_fn(W, H, move |x, _| {
                0.5 + 0.4 * ((x - dx) * std::f64::consts::TAU / 10.0).sin()
            })
        };
        let options = PointOptions {
            below: BelowPolicy::Continue,
            ..PointOptions::default()
        };
        let mut tracker = PointTracker::new(&stripes(0.0), setup(120.0, 90.0), options)
            .expect("les rayures ne sont pas unies");
        let s = tracker.step(&stripes(1.0));
        assert!(s.sharpness < 0.05, "{s:?}");
    }

    #[test]
    fn a_flat_pattern_or_one_outside_the_frame_is_refused() {
        let flat = GrayFrame::from_fn(W, H, |_, _| 0.5);
        assert_eq!(
            PointTracker::new(&flat, setup(120.0, 90.0), PointOptions::default()).err(),
            Some(PointError::TooUniform)
        );
        let tex = Texture::new(27);
        let frame = render_translated(&tex, W, H, 0.0, 0.0);
        assert_eq!(
            PointTracker::new(&frame, setup(5.0, 90.0), PointOptions::default()).err(),
            Some(PointError::Outside)
        );
    }

    #[test]
    fn a_point_leaving_the_frame_stops() {
        let tex = Texture::new(28);
        let (_, steps) = follow(
            &tex,
            12,
            |k| (12.0 * k as f64, 0.0),
            PointOptions::default(),
        );
        // Il part de x = 120 ; au-delà de 240 − 13 il sort de l'image.
        assert!(steps.iter().any(|s| s.state == PointState::Stopped));
        let first_stop = steps
            .iter()
            .position(|s| s.state == PointState::Stopped)
            .unwrap_or(0);
        assert!(
            steps[first_stop..]
                .iter()
                .all(|s| s.state == PointState::Stopped)
        );
    }
}
