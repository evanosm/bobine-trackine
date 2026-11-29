//! Suivi de masque (lot T2) : la zone entourée par le tracé d'un masque, suivie image par image.
//!
//! Le tracé arrive aplati en polygone (`outline`, pixels des images du lot) sur l'image de départ.
//! Des points caractéristiques sont choisis DANS le polygone, loin de son bord de préférence (le
//! bord voit souvent le fond, qui ne bouge pas comme l'objet). À chaque image, ils sont placés dans
//! l'image précédente par le modèle courant (départ → image), suivis par Lucas-Kanade (aller puis
//! retour), et le modèle de la méthode choisie est réestimé par RANSAC à graine fixe : translation,
//! déplacement et rotation, similitude, affine ou homographie. Tant que la zone ressemble encore au
//! départ, un second passage compare directement à l'image de départ (pas de dérive).
//!
//! Le résultat d'une image est le modèle départ → image (une homographie, quelle que soit la
//! méthode) : le plugin l'applique aux sommets ET aux poignées du tracé. Même politique que les
//! autres outils : une image douteuse attend la suivante ; perdue, ou trop d'images douteuses de
//! suite, le suivi s'arrête à la dernière image sûre plutôt que d'inventer la suite.

use crate::align::Motion;
use crate::features::good_features;
use crate::frames::{Failure, FrameSet};
use crate::geometry::{
    Homography, RansacParams, ransac_affine, ransac_homography, ransac_rigid, ransac_similarity,
    ransac_translation,
};
use crate::image::{GrayFrame, Point, Rect};
use crate::lk::{Level, LkParams, PointStatus, Pyramid, track_points};
use crate::surface::follow_zone;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

/// Ce que le masque suit de la zone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaskMethod {
    /// Position seule.
    Position,
    /// Position et rotation (la taille ne change pas).
    PositionRotation,
    /// Position, échelle et rotation.
    PositionScaleRotation,
    /// Position, échelle, rotation et inclinaison.
    Affine,
    /// Plan vu en perspective (homographie).
    Perspective,
}

impl MaskMethod {
    /// Nom dans le protocole.
    pub fn from_name(name: &str) -> Option<MaskMethod> {
        match name {
            "position" => Some(MaskMethod::Position),
            "rotation" => Some(MaskMethod::PositionRotation),
            "similarity" => Some(MaskMethod::PositionScaleRotation),
            "affine" => Some(MaskMethod::Affine),
            "perspective" => Some(MaskMethod::Perspective),
            _ => None,
        }
    }

    /// Points cohérents au moins pour un résultat (sinon la zone est perdue).
    fn min_points(self) -> usize {
        match self {
            MaskMethod::Position => 2,
            MaskMethod::PositionRotation => 3,
            MaskMethod::PositionScaleRotation => 3,
            MaskMethod::Affine => 4,
            MaskMethod::Perspective => 6,
        }
    }

    /// Points cohérents au moins pour un résultat sûr.
    fn reliable_points(self) -> usize {
        match self {
            MaskMethod::Position => 4,
            MaskMethod::PositionRotation => 5,
            MaskMethod::PositionScaleRotation => 6,
            MaskMethod::Affine => 8,
            MaskMethod::Perspective => 10,
        }
    }
}

/// Confiance dans le résultat d'une image (mêmes seuils que le suivi de zone, `region.rs`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaskConfidence {
    Lost,
    Doubtful,
    Reliable,
}

/// Résultat d'une image.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MaskStep {
    /// Image de départ → cette image.
    pub model: Homography,
    pub confidence: MaskConfidence,
    /// Ressemblance de la zone à celle du départ (corrélation normalisée, −1 à 1).
    pub correlation: f64,
    /// Points cohérents avec le modèle / points suivis.
    pub inliers: usize,
    pub points: usize,
    /// Écart moyen des points au modèle, en pixels.
    pub rms: f64,
}

/// Réglages du suivi de masque.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MaskParams {
    /// Mouvement maximal entre deux images (pixels) : fixe le nombre de niveaux de la pyramide.
    pub search_margin: f64,
    pub window_radius: usize,
    /// Points suivis au plus dans la zone.
    pub max_points: usize,
    /// Écart aller-retour maximal (pixels) d'un point gardé.
    pub forward_backward: f64,
    pub ransac: RansacParams,
}

impl MaskParams {
    /// Réglages pour des images de cette taille : marge de 15 % du plus grand côté, 48 px au
    /// moins (comme le suivi de zone).
    pub fn for_size(width: usize, height: usize) -> MaskParams {
        MaskParams {
            search_margin: (0.15 * width.max(height) as f64).max(48.0),
            window_radius: 7,
            max_points: 80,
            forward_backward: 0.5,
            ransac: RansacParams {
                threshold: 1.0,
                ..RansacParams::default()
            },
        }
    }

    fn lk(&self) -> LkParams {
        // Il faut 2^(niveaux − 1) × rayon ≥ marge.
        let ratio = (self.search_margin / self.window_radius as f64).max(1.0);
        let levels = 1 + ratio.log2().ceil() as usize;
        LkParams {
            window_radius: self.window_radius,
            levels: levels.clamp(1, 6),
            ..LkParams::default()
        }
    }
}

/// Masque impossible à suivre.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaskError {
    /// Le tracé est hors de l'image, ou trop petit (moins de 8 pixels de côté dans l'image).
    Outside,
    /// Trop peu de détails dans la zone entourée.
    TooUniform,
}

/// Suivi d'un masque, image par image (dans le sens choisi par l'appelant).
pub struct MaskTracker {
    method: MaskMethod,
    params: MaskParams,
    lk: LkParams,
    reference: Pyramid,
    /// Points suivis, posés dans l'image de départ.
    ref_points: Vec<Point>,
    /// Grille de la zone (dans le tracé) et ses valeurs au départ : la ressemblance.
    grid: Vec<Point>,
    ref_values: Vec<f64>,
    /// Centre du tracé au départ (prédiction du mouvement, saut maximal).
    center: Point,
    /// Coins de la boîte du tracé au départ (un modèle qui les retourne est refusé).
    box_corners: [Point; 4],
    /// Partie de l'image de départ ramenée à chaque recalage (boîte du tracé et une marge).
    area: Rect,
    prev: Pyramid,
    /// Départ → image précédente.
    model: Homography,
    velocity: Point,
    last: MaskStep,
}

impl MaskTracker {
    /// Pose le tracé `outline` (polygone fermé, pixels de `frame`) sur `frame`.
    pub fn new(
        frame: &GrayFrame,
        outline: &[Point],
        method: MaskMethod,
        params: MaskParams,
    ) -> Result<MaskTracker, MaskError> {
        if outline.len() < 3 || outline.iter().any(|p| !p.x.is_finite() || !p.y.is_finite()) {
            return Err(MaskError::Outside);
        }
        let image = Rect::new(
            1.0,
            1.0,
            frame.width as f64 - 3.0,
            frame.height as f64 - 3.0,
        );
        let bounds = bounding_box(outline);
        let visible = intersect(&bounds, &image).ok_or(MaskError::Outside)?;
        if visible.width < 8.0 || visible.height < 8.0 {
            return Err(MaskError::Outside);
        }
        let lk = params.lk();
        let reference = Pyramid::new(frame, lk.levels);
        let ref_points = pick_points(&reference, outline, &visible, method, &params);
        if ref_points.len() < method.min_points().max(3) {
            return Err(MaskError::TooUniform);
        }
        let grid = inside_grid(outline, &visible);
        let ref_values = sample(&reference, &grid, &Homography::IDENTITY);
        let points = ref_points.len();
        let last = MaskStep {
            model: Homography::IDENTITY,
            confidence: MaskConfidence::Reliable,
            correlation: 1.0,
            inliers: points,
            points,
            rms: 0.0,
        };
        Ok(MaskTracker {
            method,
            params,
            lk,
            prev: reference.clone(),
            reference,
            ref_points,
            grid,
            ref_values,
            center: centroid(outline),
            box_corners: bounds.corners(),
            area: intersect(&visible.grown(params.window_radius as f64 + 4.0), &image)
                .unwrap_or(visible),
            model: Homography::IDENTITY,
            velocity: Point::default(),
            last,
        })
    }

    /// Points suivis, dans l'image de départ.
    pub fn points(&self) -> &[Point] {
        &self.ref_points
    }

    pub fn last(&self) -> MaskStep {
        self.last
    }

    /// Suit la zone dans l'image suivante. Après `Lost`, rend `Lost` sans calcul.
    pub fn step(&mut self, frame: &GrayFrame) -> MaskStep {
        if self.last.confidence == MaskConfidence::Lost {
            return self.last;
        }
        let next = Pyramid::new(frame, self.lk.levels);
        let step = self
            .estimate(&next)
            .and_then(|(model, inliers, rms)| self.judge(&next, model, inliers, rms))
            .unwrap_or(MaskStep {
                confidence: MaskConfidence::Lost,
                correlation: 0.0,
                inliers: 0,
                rms: f64::INFINITY,
                ..self.last
            });
        if step.confidence != MaskConfidence::Lost {
            let before = self.model.apply(self.center);
            self.velocity = step.model.apply(self.center).minus(before);
            self.model = step.model;
            self.prev = next;
        }
        self.last = step;
        step
    }

    /// Nouveau modèle départ → `next`, nombre de points cohérents et écart moyen.
    fn estimate(&self, next: &Pyramid) -> Option<(Homography, usize, f64)> {
        let in_prev: Vec<Point> = self
            .ref_points
            .iter()
            .map(|&p| self.model.apply(p))
            .collect();
        let guesses: Vec<Point> = in_prev.iter().map(|p| p.plus(self.velocity)).collect();
        let forward = track_points(&self.prev, next, &in_prev, Some(&guesses), &self.lk);
        let found: Vec<Point> = forward.iter().map(|t| t.position).collect();
        let backward = track_points(next, &self.prev, &found, Some(&in_prev), &self.lk);
        let mut src = Vec::new();
        let mut dst = Vec::new();
        for i in 0..self.ref_points.len() {
            let ok = forward[i].status == PointStatus::Tracked
                && backward[i].status != PointStatus::OutOfBounds
                && backward[i].position.distance(in_prev[i]) < self.params.forward_backward;
            if ok {
                src.push(self.ref_points[i]);
                dst.push(found[i]);
            }
        }
        let mut best = self.fit(&src, &dst)?;
        // Recalage contre l'image de départ (deux passes) : la zone ne dérive pas d'image en image.
        for _ in 0..2 {
            let (src2, dst2) = self.direct_matches(next, &best.0);
            match self.fit(&src2, &dst2) {
                Some(refined)
                    if src2.len() >= src.len().min(self.method.reliable_points())
                        && refined.1 >= best.1.min(src2.len()) =>
                {
                    best = refined
                }
                _ => break,
            }
        }
        Some(best)
    }

    /// Points de départ retrouvés dans `next` contre l'image de DÉPART : `next` est d'abord
    /// ramenée dans le repère du départ par `guess`, si bien qu'il ne reste à chaque point qu'un
    /// petit écart, quel que soit le mouvement (rotation, échelle, perspective).
    fn direct_matches(&self, next: &Pyramid, guess: &Homography) -> (Vec<Point>, Vec<Point>) {
        let fine = LkParams {
            levels: 1,
            ..self.lk
        };
        let warped = warp_into(next, guess, &self.area, &self.reference);
        let direct = track_points(&self.reference, &warped, &self.ref_points, None, &fine);
        let mut src = Vec::new();
        let mut dst = Vec::new();
        for (p, t) in self.ref_points.iter().zip(&direct) {
            if t.status == PointStatus::Tracked && t.position.distance(*p) < 1.5 {
                src.push(*p);
                // Le point du départ en `p` se voit en `q` dans l'image ramenée, donc en
                // `guess(q)` dans `next`.
                dst.push(guess.apply(t.position));
            }
        }
        (src, dst)
    }

    /// Modèle de la méthode, en homographie.
    fn fit(&self, src: &[Point], dst: &[Point]) -> Option<(Homography, usize, f64)> {
        if src.len() < self.method.min_points() {
            return None;
        }
        let ransac = &self.params.ransac;
        // Chaque estimateur rend un `Robust<…>` de son propre type : on le ramène à une homographie.
        match self.method {
            MaskMethod::Position => ransac_translation(src, dst, ransac).map(|r| {
                let count = r.inlier_count();
                (Homography::from_similarity(&r.model), count, r.rms)
            }),
            MaskMethod::PositionRotation => ransac_rigid(src, dst, ransac).map(|r| {
                let count = r.inlier_count();
                (Homography::from_similarity(&r.model), count, r.rms)
            }),
            MaskMethod::PositionScaleRotation => ransac_similarity(src, dst, ransac).map(|r| {
                let count = r.inlier_count();
                (Homography::from_similarity(&r.model), count, r.rms)
            }),
            MaskMethod::Affine => ransac_affine(src, dst, ransac).map(|r| {
                let count = r.inlier_count();
                (r.model.to_homography(), count, r.rms)
            }),
            MaskMethod::Perspective => ransac_homography(src, dst, ransac).map(|r| {
                let count = r.inlier_count();
                (r.model, count, r.rms)
            }),
        }
    }

    /// Confiance d'un modèle ; `None` si la zone est perdue (sortie, saut, retournée).
    fn judge(
        &self,
        next: &Pyramid,
        model: Homography,
        inliers: usize,
        rms: f64,
    ) -> Option<MaskStep> {
        let center = model.apply(self.center);
        let image = Rect::new(
            0.0,
            0.0,
            next.width() as f64 - 1.0,
            next.height() as f64 - 1.0,
        );
        let predicted = self.model.apply(self.center).plus(self.velocity);
        let corners = self.box_corners.map(|c| model.apply(c));
        if !image.contains(center)
            || center.distance(predicted) > self.params.search_margin
            || !same_turn(&self.box_corners, &corners)
        {
            return None;
        }
        let correlation = correlation(&self.ref_values, &sample(next, &self.grid, &model));
        let total = self.ref_points.len();
        let ratio = inliers as f64 / total as f64;
        let method = self.method;
        let confidence = if inliers >= method.reliable_points()
            && ratio >= 0.5
            && correlation >= 0.75
            && rms <= 1.0
        {
            MaskConfidence::Reliable
        } else if inliers >= method.min_points()
            && ratio >= 0.25
            && correlation >= 0.5
            && rms <= 2.5
        {
            MaskConfidence::Doubtful
        } else {
            MaskConfidence::Lost
        };
        Some(MaskStep {
            model,
            confidence,
            correlation,
            inliers,
            points: total,
            rms,
        })
    }
}

/// Points caractéristiques de la zone : dans le tracé, à plus d'une fenêtre de son bord tant
/// qu'il y en a assez ; sinon on complète avec ceux du bord (toujours dans le tracé).
fn pick_points(
    pyr: &Pyramid,
    outline: &[Point],
    visible: &Rect,
    method: MaskMethod,
    params: &MaskParams,
) -> Vec<Point> {
    let border = params.window_radius + 1;
    let spacing = (visible.width.min(visible.height) / 10.0).clamp(3.0, 10.0);
    let candidates = good_features(
        pyr.base(),
        visible,
        params.max_points * 3,
        spacing,
        1,
        border,
    );
    let keep = params.window_radius as f64 + 2.0;
    let (mut deep, edge): (Vec<Point>, Vec<Point>) = candidates
        .into_iter()
        .filter(|&p| contains(outline, p))
        .partition(|&p| distance_to_outline(outline, p) >= keep);
    if deep.len() < method.reliable_points() {
        deep.extend(edge);
    }
    deep.truncate(params.max_points);
    deep
}

/// Grille régulière (24 × 24 au plus) des points de la zone dans le tracé.
fn inside_grid(outline: &[Point], visible: &Rect) -> Vec<Point> {
    const N: usize = 24;
    let mut grid = Vec::new();
    for j in 0..N {
        for i in 0..N {
            let p = Point::new(
                visible.x + (i as f64 + 0.5) / N as f64 * visible.width,
                visible.y + (j as f64 + 0.5) / N as f64 * visible.height,
            );
            if contains(outline, p) {
                grid.push(p);
            }
        }
    }
    grid
}

/// L'image `next` ramenée dans le repère du départ par `model` sur `area` (ailleurs : l'image de
/// départ elle-même), en une pyramide d'un seul niveau.
fn warp_into(next: &Pyramid, model: &Homography, area: &Rect, reference: &Pyramid) -> Pyramid {
    let source = &next.base().image;
    let mut image = reference.base().image.clone();
    let (w, h) = (image.width, image.height);
    let x0 = area.x.floor().max(0.0) as usize;
    let y0 = area.y.floor().max(0.0) as usize;
    let x1 = ((area.x + area.width).ceil() as usize).min(w - 1);
    let y1 = ((area.y + area.height).ceil() as usize).min(h - 1);
    for y in y0..=y1 {
        for x in x0..=x1 {
            let q = model.apply(Point::new(x as f64, y as f64));
            image.data[y * w + x] = source.sample(q.x, q.y);
        }
    }
    let (gx, gy) = image.gradients();
    Pyramid {
        levels: vec![Level { image, gx, gy }],
    }
}

fn sample(pyr: &Pyramid, grid: &[Point], model: &Homography) -> Vec<f64> {
    let image = &pyr.base().image;
    grid.iter()
        .map(|&p| {
            let q = model.apply(p);
            f64::from(image.sample(q.x, q.y))
        })
        .collect()
}

/// Corrélation normalisée de deux séries de valeurs (0 si l'une est uniforme).
fn correlation(a: &[f64], b: &[f64]) -> f64 {
    let n = a.len().min(b.len());
    if n == 0 {
        return 0.0;
    }
    let ma = a[..n].iter().sum::<f64>() / n as f64;
    let mb = b[..n].iter().sum::<f64>() / n as f64;
    let (mut sab, mut saa, mut sbb) = (0.0, 0.0, 0.0);
    for (x, y) in a.iter().zip(b) {
        sab += (x - ma) * (y - mb);
        saa += (x - ma) * (x - ma);
        sbb += (y - mb) * (y - mb);
    }
    if saa < 1e-12 || sbb < 1e-12 {
        return 0.0;
    }
    sab / (saa * sbb).sqrt()
}

fn centroid(points: &[Point]) -> Point {
    let n = points.len().max(1) as f64;
    points
        .iter()
        .fold(Point::default(), |a, p| a.plus(*p))
        .scale(1.0 / n)
}

fn bounding_box(points: &[Point]) -> Rect {
    let x0 = points.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
    let y0 = points.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
    let x1 = points.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
    let y1 = points.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
    Rect::new(x0, y0, x1 - x0, y1 - y0)
}

fn intersect(a: &Rect, b: &Rect) -> Option<Rect> {
    let x0 = a.x.max(b.x);
    let y0 = a.y.max(b.y);
    let x1 = (a.x + a.width).min(b.x + b.width);
    let y1 = (a.y + a.height).min(b.y + b.height);
    (x1 > x0 && y1 > y0).then(|| Rect::new(x0, y0, x1 - x0, y1 - y0))
}

/// Le point est dans le polygone (règle pair-impair : un rayon horizontal croise le bord un
/// nombre impair de fois).
pub fn contains(outline: &[Point], p: Point) -> bool {
    let mut inside = false;
    let n = outline.len();
    for i in 0..n {
        let a = outline[i];
        let b = outline[(i + n - 1) % n];
        if (a.y > p.y) != (b.y > p.y) {
            let x = a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x);
            if p.x < x {
                inside = !inside;
            }
        }
    }
    inside
}

/// Distance du point au bord du polygone.
fn distance_to_outline(outline: &[Point], p: Point) -> f64 {
    let n = outline.len();
    (0..n)
        .map(|i| {
            let a = outline[i];
            let b = outline[(i + 1) % n];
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

fn cross(o: Point, a: Point, b: Point) -> f64 {
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

/// La boîte transformée tourne dans le même sens que celle du départ et reste convexe (une
/// zone retournée ou croisée n'est plus la même surface).
fn same_turn(from: &[Point; 4], to: &[Point; 4]) -> bool {
    let sign = cross(from[0], from[1], from[2]).signum();
    (0..4).all(|i| cross(to[i], to[(i + 1) % 4], to[(i + 2) % 4]) * sign > 0.0)
}

// ── Protocole : méthode `track_mask` ─────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
struct OutlinePoint {
    x: f64,
    y: f64,
}

#[derive(Debug, Deserialize)]
struct TrackMaskRequest {
    frames: String,
    /// `forward` : de la première image du lot à la dernière ; `backward` : l'inverse.
    direction: String,
    /// Images analysées au plus après celle de départ (toutes par défaut).
    steps: Option<usize>,
    /// Tracé aplati, pixels des images du lot, à l'image de départ.
    outline: Vec<OutlinePoint>,
    /// `position`, `rotation`, `similarity`, `affine` ou `perspective`.
    method: String,
}

/// Points au plus dans un tracé aplati.
const MAX_OUTLINE: usize = 8192;
/// Images douteuses de suite au-delà desquelles le suivi s'arrête (comme le suivi de zone).
const MAX_DOUBTFUL_RUN: usize = 3;

fn state_name(c: MaskConfidence) -> &'static str {
    match c {
        MaskConfidence::Reliable => "reliable",
        MaskConfidence::Doubtful => "doubtful",
        MaskConfidence::Lost => "lost",
    }
}

/// Suit le masque posé sur la première image analysée (la dernière du lot en arrière). Rend,
/// par image suivie, le modèle départ → image (`m`, homographie rangée par lignes), la confiance
/// (0 à 1) et l'état ; `lost` dit si le suivi s'est arrêté avant la fin du lot.
pub fn track_mask(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: TrackMaskRequest = serde_json::from_value(params.clone())
        .map_err(|e| Failure::new("bad_params", e.to_string()))?;
    let backward = match p.direction.as_str() {
        "forward" => false,
        "backward" => true,
        _ => return Err(Failure::new("bad_params", "direction: forward or backward")),
    };
    let method = MaskMethod::from_name(&p.method).ok_or_else(|| {
        Failure::new(
            "bad_params",
            "method: position, rotation, similarity, affine or perspective",
        )
    })?;
    if p.outline.len() < 3 || p.outline.len() > MAX_OUTLINE {
        return Err(Failure::new("bad_params", "outline: 3 to 8192 points"));
    }
    let outline: Vec<Point> = p.outline.iter().map(|o| Point::new(o.x, o.y)).collect();
    let mut set = FrameSet::open(work_dir, &p.frames)?;
    let total = set.count;
    let order: Vec<usize> = if backward {
        (0..total).rev().collect()
    } else {
        (0..total).collect()
    };
    let wanted = p.steps.map_or(total, |s| (s + 1).min(total));
    let first_index = *order
        .first()
        .ok_or_else(|| Failure::new("bad_header", "no frames"))?;
    let first = set
        .frame_at(first_index)?
        .ok_or_else(|| Failure::new("bad_header", "no frames"))?;
    let params = MaskParams::for_size(set.width, set.height);
    let mut tracker = MaskTracker::new(&first, &outline, method, params).map_err(|e| match e {
        MaskError::Outside => Failure::new("bad_region", "the mask is outside the image"),
        MaskError::TooUniform => Failure::new("too_uniform", "the masked area is too uniform"),
    })?;
    // Méthodes qu'a l'alignement direct (`surface::follow_zone`, moteur à la Mocha) : toute la
    // zone du masque recalée sur chaque image, sans points à perdre. « Position et rotation »
    // (sans échelle) garde le suivi par points ci-dessous.
    let direct = match method {
        MaskMethod::Position => Some(Motion::Translation),
        MaskMethod::PositionScaleRotation => Some(Motion::Similarity),
        MaskMethod::Affine => Some(Motion::Affine),
        MaskMethod::Perspective => Some(Motion::Perspective),
        MaskMethod::PositionRotation => None,
    };
    if let Some(motion) = direct {
        let search = 0.06 * set.width.max(set.height) as f64;
        let start = set.timestamps.get(first_index).copied().unwrap_or(0.0);
        let followed = follow_zone(
            &mut set,
            &order[..wanted],
            first,
            &outline,
            &[],
            motion,
            search,
            progress,
        )?;
        if let Some((steps, lost)) = followed {
            let frames: Vec<Value> = steps
                .iter()
                .map(|s| {
                    json!({
                        "t": s.t,
                        "m": s.model.m,
                        "confidence": s.confidence,
                        "state": if s.reliable { "reliable" } else { "doubtful" },
                    })
                })
                .collect();
            return Ok(json!({
                "width": set.width,
                "height": set.height,
                "start": start,
                "points": tracker.points().len(),
                "lost": lost,
                "frames": frames,
            }));
        }
        return Err(Failure::new(
            "too_uniform",
            "the masked area is too uniform",
        ));
    }
    let frame_json = |t: f64, step: &MaskStep| {
        json!({
            "t": t,
            "m": step.model.m,
            "confidence": step.correlation.clamp(0.0, 1.0),
            "state": state_name(step.confidence),
        })
    };
    let mut frames = Vec::new();
    // Images douteuses en attente : gardées si une image sûre suit, ou à la fin du lot.
    let mut doubtful = Vec::new();
    let mut lost = false;
    progress(1.0 / wanted as f64);
    for (n, &index) in order.iter().enumerate().take(wanted).skip(1) {
        let frame = if backward {
            set.frame_at(index)?
        } else {
            set.next_frame()?
        };
        let Some(frame) = frame else { break };
        let step = tracker.step(&frame);
        let t = set.timestamps.get(index).copied().unwrap_or(0.0);
        match step.confidence {
            MaskConfidence::Reliable => {
                frames.append(&mut doubtful);
                frames.push(frame_json(t, &step));
            }
            MaskConfidence::Doubtful if doubtful.len() + 1 < MAX_DOUBTFUL_RUN => {
                doubtful.push(frame_json(t, &step));
            }
            _ => {
                // Perdue, ou douteuse trop longtemps : arrêt à la dernière image sûre.
                doubtful.clear();
                lost = true;
                break;
            }
        }
        progress((n + 1) as f64 / wanted as f64);
    }
    frames.append(&mut doubtful);
    progress(1.0);
    Ok(json!({
        "width": set.width,
        "height": set.height,
        "start": set.timestamps.get(first_index).copied().unwrap_or(0.0),
        "points": tracker.points().len(),
        "lost": lost,
        "frames": frames,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synthetic::{Texture, apply_h, similarity_h};
    use nalgebra::Matrix3;

    const W: usize = 320;
    const H: usize = 240;

    /// Quadrilatère de l'objet au départ (pixels).
    fn object_quad() -> Vec<Point> {
        vec![
            Point::new(110.0, 80.0),
            Point::new(210.0, 85.0),
            Point::new(205.0, 165.0),
            Point::new(115.0, 160.0),
        ]
    }

    /// Une forme texturée (texture `fg`, bornée par `object_quad` élargi de 12 px) posée sur un
    /// fond texturé immobile, l'objet déplacé par `motion` (point du départ → point de l'image).
    fn scene(motion: &Matrix3<f64>) -> GrayFrame {
        let fg = Texture::new(11);
        let bg = Texture::new(23);
        let inverse = motion.try_inverse().unwrap_or_else(Matrix3::identity);
        let shape = Rect::new(98.0, 68.0, 124.0, 109.0);
        GrayFrame::from_fn(W, H, |x, y| {
            // L'objet lit sa texture dans son propre repère ; le fond ne bouge pas.
            let q = apply_h(&inverse, Point::new(x, y));
            if shape.contains(q) {
                fg.value(q.x, q.y)
            } else {
                bg.value(x, y)
            }
        })
    }

    fn track(motions: &[Matrix3<f64>], method: MaskMethod) -> Vec<MaskStep> {
        let first = scene(&Matrix3::identity());
        let mut tracker =
            MaskTracker::new(&first, &object_quad(), method, MaskParams::for_size(W, H))
                .expect("masque posé");
        motions.iter().map(|m| tracker.step(&scene(m))).collect()
    }

    fn worst_vertex_error(steps: &[MaskStep], motions: &[Matrix3<f64>]) -> f64 {
        let mut worst = 0.0f64;
        for (step, truth) in steps.iter().zip(motions) {
            for &v in &object_quad() {
                worst = worst.max(step.model.apply(v).distance(apply_h(truth, v)));
            }
        }
        worst
    }

    #[test]
    fn a_sliding_shape_is_followed_by_its_position_over_a_still_background() {
        let motions: Vec<Matrix3<f64>> = (1..=10)
            .map(|i| {
                similarity_h(
                    Point::new(160.0, 120.0),
                    1.0,
                    0.0,
                    2.3 * i as f64,
                    -1.1 * i as f64,
                )
            })
            .collect();
        let steps = track(&motions, MaskMethod::Position);
        assert!(
            steps
                .iter()
                .all(|s| s.confidence == MaskConfidence::Reliable)
        );
        assert!(worst_vertex_error(&steps, &motions) < 0.1);
    }

    #[test]
    fn a_turning_and_growing_shape_is_followed_by_its_similarity() {
        let motions: Vec<Matrix3<f64>> = (1..=10)
            .map(|i| {
                let k = i as f64;
                similarity_h(
                    Point::new(160.0, 122.0),
                    1.0 + 0.012 * k,
                    0.02 * k,
                    1.5 * k,
                    0.5 * k,
                )
            })
            .collect();
        let steps = track(&motions, MaskMethod::PositionScaleRotation);
        assert!(steps.iter().all(|s| s.confidence != MaskConfidence::Lost));
        let e = worst_vertex_error(&steps, &motions);
        assert!(e < 0.15, "similitude : {e}");
    }

    #[test]
    fn rotation_only_keeps_the_size_of_the_mask() {
        let motions: Vec<Matrix3<f64>> = (1..=6)
            .map(|i| similarity_h(Point::new(160.0, 122.0), 1.0, 0.025 * i as f64, 1.0, 0.0))
            .collect();
        let steps = track(&motions, MaskMethod::PositionRotation);
        let last = steps.last().expect("une image");
        let a = last.model.apply(object_quad()[0]);
        let b = last.model.apply(object_quad()[1]);
        let before = object_quad()[0].distance(object_quad()[1]);
        assert!((a.distance(b) - before).abs() < 1e-6);
        let e = worst_vertex_error(&steps, &motions);
        assert!(e < 0.15, "rotation : {e}");
    }

    #[test]
    fn a_shape_seen_in_perspective_is_followed_by_its_homography() {
        let motions: Vec<Matrix3<f64>> = (1..=8)
            .map(|i| {
                let k = i as f64;
                let tilt = Matrix3::new(
                    1.0 + 0.01 * k,
                    0.02 * k,
                    0.0,
                    -0.01 * k,
                    1.0,
                    0.0,
                    0.0003 * k,
                    -0.0002 * k,
                    1.0,
                );
                // Perspective autour du centre de l'objet, puis un léger déplacement.
                let to = Matrix3::new(1.0, 0.0, -160.0, 0.0, 1.0, -122.0, 0.0, 0.0, 1.0);
                let back = Matrix3::new(
                    1.0,
                    0.0,
                    160.0 + k,
                    0.0,
                    1.0,
                    122.0 - 0.5 * k,
                    0.0,
                    0.0,
                    1.0,
                );
                back * tilt * to
            })
            .collect();
        let affine = track(&motions, MaskMethod::Affine);
        let perspective = track(&motions, MaskMethod::Perspective);
        assert!(
            perspective
                .iter()
                .all(|s| s.confidence != MaskConfidence::Lost)
        );
        let exact = worst_vertex_error(&perspective, &motions);
        assert!(exact < 0.25, "perspective : {exact}");
        // L'affine ne sait pas rendre la fuite : la perspective fait mieux.
        assert!(exact < worst_vertex_error(&affine, &motions));
    }

    #[test]
    fn points_are_taken_inside_the_mask_away_from_its_edge() {
        let first = scene(&Matrix3::identity());
        let quad = object_quad();
        let tracker = MaskTracker::new(
            &first,
            &quad,
            MaskMethod::Perspective,
            MaskParams::for_size(W, H),
        )
        .expect("masque posé");
        assert!(tracker.points().len() >= 10);
        for &p in tracker.points() {
            assert!(contains(&quad, p));
            assert!(distance_to_outline(&quad, p) >= 9.0);
        }
    }

    #[test]
    fn a_mask_over_a_flat_area_is_refused_and_one_outside_the_image_too() {
        let flat = GrayFrame::from_fn(W, H, |_, _| 0.5);
        let quad = object_quad();
        let params = MaskParams::for_size(W, H);
        assert_eq!(
            MaskTracker::new(&flat, &quad, MaskMethod::Position, params).err(),
            Some(MaskError::TooUniform)
        );
        let away: Vec<Point> = quad
            .iter()
            .map(|p| p.plus(Point::new(1000.0, 0.0)))
            .collect();
        assert_eq!(
            MaskTracker::new(
                &scene(&Matrix3::identity()),
                &away,
                MaskMethod::Position,
                params
            )
            .err(),
            Some(MaskError::Outside)
        );
    }

    #[test]
    fn a_shape_that_vanishes_is_lost_and_stays_lost() {
        let first = scene(&Matrix3::identity());
        let mut tracker = MaskTracker::new(
            &first,
            &object_quad(),
            MaskMethod::PositionScaleRotation,
            MaskParams::for_size(W, H),
        )
        .expect("masque posé");
        let blank = GrayFrame::from_fn(W, H, |_, _| 0.5);
        assert_eq!(tracker.step(&blank).confidence, MaskConfidence::Lost);
        // Même l'objet revenu ne relance pas un suivi perdu : on ne devine pas.
        assert_eq!(tracker.step(&first).confidence, MaskConfidence::Lost);
    }

    #[test]
    fn an_outline_point_test_follows_the_even_odd_rule() {
        let quad = object_quad();
        assert!(contains(&quad, Point::new(160.0, 120.0)));
        assert!(!contains(&quad, Point::new(50.0, 120.0)));
        assert!(!contains(&quad, Point::new(160.0, 200.0)));
    }

    // ── Protocole ───────────────────────────────────────────────────────────────────────────

    fn work_dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("trackine-mask-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dossier de test");
        dir
    }

    /// Écrit un lot comme le fait Bobine : `frames-1.json` + `frames-1.raw`, 10 im./s.
    fn write_set(dir: &Path, frames: &[GrayFrame]) {
        let raw: Vec<u8> = frames.iter().flat_map(|f| f.data.iter().copied()).collect();
        std::fs::write(dir.join("frames-1.raw"), raw).expect("raw");
        let header = json!({
            "raw": "frames-1.raw",
            "count": frames.len(),
            "width": W,
            "height": H,
            "format": "gray",
            "fps": 10,
            "bytes_per_frame": W * H,
            "timestamps": (0..frames.len()).map(|i| i as f64 / 10.0).collect::<Vec<_>>(),
        });
        std::fs::write(dir.join("frames-1.json"), header.to_string()).expect("json");
    }

    fn sliding(i: usize) -> Matrix3<f64> {
        similarity_h(Point::new(160.0, 120.0), 1.0, 0.0, 2.0 * i as f64, 0.0)
    }

    fn outline_json(quad: &[Point]) -> Value {
        json!(
            quad.iter()
                .map(|p| json!({ "x": p.x, "y": p.y }))
                .collect::<Vec<_>>()
        )
    }

    fn request(dir: &Path, params: Value) -> Value {
        let mut lines = Vec::new();
        let line = json!({ "id": 1, "method": "track_mask", "params": params }).to_string();
        crate::protocol::handle_line(dir, &line, &mut |v| lines.push(v));
        lines.pop().expect("une réponse")
    }

    #[test]
    fn the_protocol_tracks_a_mask_forward_and_backward() {
        let dir = work_dir("both-ways");
        let frames: Vec<GrayFrame> = (0..6).map(|i| scene(&sliding(i))).collect();
        write_set(&dir, &frames);
        let forward = request(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward",
                    "outline": outline_json(&object_quad()), "method": "position" }),
        );
        let result = &forward["result"];
        assert_eq!(result["lost"], json!(false));
        assert_eq!(result["start"], json!(0.0));
        let last = &result["frames"][4];
        assert_eq!(last["t"], json!(0.5));
        // Modèle de translation : 2 px par image, 10 px à la dernière.
        assert!((last["m"][2].as_f64().expect("tx") - 10.0).abs() < 0.1);
        assert_eq!(last["state"], json!("reliable"));

        // En arrière, d'une image : le tracé posé sur la dernière image remonte de 2 px.
        let at_end: Vec<Point> = object_quad()
            .iter()
            .map(|p| p.plus(Point::new(10.0, 0.0)))
            .collect();
        let backward = request(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "backward", "steps": 1,
                    "outline": outline_json(&at_end), "method": "perspective" }),
        );
        let result = &backward["result"];
        assert_eq!(result["start"], json!(0.5));
        let frames = result["frames"].as_array().expect("images");
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0]["t"], json!(0.4));
        let m: Vec<f64> = frames[0]["m"]
            .as_array()
            .expect("modèle")
            .iter()
            .filter_map(Value::as_f64)
            .collect();
        let h = Homography {
            m: m.try_into().expect("9 nombres"),
        };
        let moved = h.apply(at_end[0]);
        assert!(moved.distance(at_end[0].minus(Point::new(2.0, 0.0))) < 0.1);
    }

    #[test]
    fn a_mask_hidden_for_one_frame_is_carried_through_and_found_again() {
        let dir = work_dir("hidden");
        let mut frames: Vec<GrayFrame> = (0..3).map(|i| scene(&sliding(i))).collect();
        frames.push(GrayFrame::from_fn(W, H, |_, _| 0.5));
        frames.push(scene(&sliding(4)));
        write_set(&dir, &frames);
        let reply = request(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward",
                    "outline": outline_json(&object_quad()), "method": "similarity" }),
        );
        let result = &reply["result"];
        assert_eq!(result["lost"], json!(false));
        let found = result["frames"].as_array().expect("images");
        assert_eq!(found.len(), 4);
        // L'image vide est portée par le mouvement, marquée douteuse.
        assert_eq!(found[2]["state"], json!("doubtful"));
        assert_eq!(found[3]["state"], json!("reliable"));
    }

    #[test]
    fn the_protocol_stops_where_the_mask_is_lost_and_says_so() {
        let dir = work_dir("lost");
        let mut frames: Vec<GrayFrame> = (0..3).map(|i| scene(&sliding(i))).collect();
        frames.push(GrayFrame::from_fn(W, H, |_, _| 0.5));
        frames.push(GrayFrame::from_fn(W, H, |_, _| 0.5));
        write_set(&dir, &frames);
        let reply = request(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward",
                    "outline": outline_json(&object_quad()), "method": "similarity" }),
        );
        let result = &reply["result"];
        assert_eq!(result["lost"], json!(true));
        // Les deux images avant la perte, rien d'inventé après.
        assert_eq!(result["frames"].as_array().map(Vec::len), Some(2));
    }

    #[test]
    fn the_protocol_refuses_bad_masks_with_clear_codes() {
        let dir = work_dir("bad");
        write_set(&dir, &[scene(&sliding(0)), scene(&sliding(1))]);
        let code = |params: Value| request(&dir, params)["error"]["code"].clone();
        let quad = outline_json(&object_quad());
        assert_eq!(
            code(json!({ "frames": "frames-1.json", "direction": "forward",
                         "outline": quad, "method": "visage" })),
            json!("bad_params")
        );
        assert_eq!(
            code(json!({ "frames": "frames-1.json", "direction": "forward",
                         "outline": [{ "x": 1.0, "y": 1.0 }], "method": "position" })),
            json!("bad_params")
        );
        let away: Vec<Point> = object_quad()
            .iter()
            .map(|p| p.plus(Point::new(900.0, 0.0)))
            .collect();
        assert_eq!(
            code(json!({ "frames": "frames-1.json", "direction": "forward",
                         "outline": outline_json(&away), "method": "position" })),
            json!("bad_region")
        );
    }
}
