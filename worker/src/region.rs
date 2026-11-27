//! Suivi d'une zone : un cadre motif posé sur une image
//! de référence, suivi image par image, en avant ou en arrière selon l'ordre des images
//! données. Trois modes : position, position + taille + rotation, surface plane (4 coins).
//!
//! Principe : des points sont choisis dans le cadre de référence. À chaque image, on les place
//! dans l'image précédente par le modèle courant (référence → image), on les suit par
//! Lucas-Kanade (aller puis retour pour écarter les points douteux), puis on réestime le
//! modèle référence → nouvelle image : translation (médiane), similitude ou homographie (RANSAC).
//! Placer les points par le modèle, et non par leur dernière position, empêche chacun de
//! dériver de son côté. Tant que la zone ressemble encore à la référence (échelle ±10 %,
//! rotation ±6°), un second passage compare directement à l'image de référence : pas de dérive.

use crate::features::{fast_corners, good_features};
use crate::geometry::{Homography, RansacParams, Similarity, ransac_homography, ransac_similarity};
use crate::image::{GrayFrame, Point, Rect};
use crate::lk::{LkParams, PointStatus, Pyramid, track_points};
use serde::{Deserialize, Serialize};
use std::fmt;

/// Ce que l'on suit.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrackMode {
    /// Position seule (par défaut).
    Position,
    /// Position, taille et rotation (similitude estimée sur plusieurs points du cadre).
    PositionScaleRotation,
    /// Surface plane : quatre coins (homographie). Débloque « Remplacer l'écran ».
    Planar,
}

/// Confiance dans le résultat d'une image.
///
/// Seuils (voir `RegionParams`) :
/// - `Reliable` : au moins `reliable_points(mode)` points cohérents, au moins 50 % des points
///   de départ retrouvés, ressemblance au motif de référence (corrélation normalisée) ≥ 0,75 et
///   écart moyen au modèle ≤ 1 px ;
/// - `Doubtful` : au moins `min_points(mode)` points, 25 % des points retrouvés, corrélation
///   ≥ 0,5 et écart ≤ 2,5 px ;
/// - `Lost` : en dessous, ou modèle impossible, ou zone sortie de l'image ou de sa zone de
///   recherche. Le suivi s'arrête alors (voir `RegionTracker::restart`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Confidence {
    Lost,
    Doubtful,
    Reliable,
}

/// Position de la zone dans une image.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct RegionPose {
    /// Coins du cadre motif : haut gauche, haut droit, bas droit, bas gauche.
    pub corners: [Point; 4],
    pub center: Point,
    /// Échelle par rapport au cadre posé au départ (1 = même taille).
    pub scale: f64,
    /// Rotation par rapport au cadre de départ, en radians (sens horaire à l'écran, y vers le bas).
    pub rotation: f64,
}

/// Résultat d'une image.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrackStep {
    pub pose: RegionPose,
    pub confidence: Confidence,
    /// Points cohérents avec le modèle / points de départ.
    pub inliers: usize,
    pub points: usize,
    /// Écart moyen des points au modèle, en pixels.
    pub rms: f64,
    /// Corrélation normalisée entre le motif de référence et la zone trouvée (−1 à 1).
    pub correlation: f64,
}

/// Réglages du suivi de zone.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RegionParams {
    /// Zone de recherche : marge autour du cadre motif, en pixels (mouvement maximal entre
    /// deux images). Fixe le nombre de niveaux de la pyramide.
    pub search_margin: f64,
    pub window_radius: usize,
    /// Nombre maximal de points suivis dans le cadre.
    pub max_points: usize,
    /// Écart aller-retour maximal (pixels) d'un point gardé.
    pub forward_backward: f64,
    pub ransac: RansacParams,
}

impl Default for RegionParams {
    fn default() -> Self {
        Self {
            search_margin: 48.0,
            window_radius: 7,
            max_points: 40,
            forward_backward: 0.5,
            ransac: RansacParams {
                threshold: 1.0,
                ..RansacParams::default()
            },
        }
    }
}

impl RegionParams {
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

/// Points minimaux pour un résultat (sinon `Lost`).
pub fn min_points(mode: TrackMode) -> usize {
    match mode {
        TrackMode::Position => 2,
        TrackMode::PositionScaleRotation => 3,
        TrackMode::Planar => 6,
    }
}

/// Points minimaux pour un résultat fiable.
pub fn reliable_points(mode: TrackMode) -> usize {
    match mode {
        TrackMode::Position => 4,
        TrackMode::PositionScaleRotation => 6,
        TrackMode::Planar => 10,
    }
}

/// Cadre impossible à suivre.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegionError {
    /// Le cadre sort de l'image ou est trop petit (moins de 8 pixels de côté).
    InvalidFrame,
    /// Trop peu de détails dans le cadre (« Choisis un endroit contrasté »).
    TooUniform,
}

impl fmt::Display for RegionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RegionError::InvalidFrame => write!(f, "cadre hors de l'image ou trop petit"),
            RegionError::TooUniform => write!(f, "zone trop unie pour être suivie"),
        }
    }
}

impl std::error::Error for RegionError {}

/// Suivi d'une zone, appelé image par image (depuis une tâche de fond : l'appelant décode les
/// images, vérifie l'annulation entre deux appels et compte la progression).
pub struct RegionTracker {
    mode: TrackMode,
    params: RegionParams,
    lk: LkParams,
    /// Coins du cadre posé au tout début (référence de l'échelle et de la rotation).
    origin_corners: [Point; 4],
    reference: Pyramid,
    /// Coins du cadre dans l'image de référence.
    ref_corners: [Point; 4],
    ref_points: Vec<Point>,
    ref_patch: Patch,
    prev: Pyramid,
    /// Référence → image précédente.
    model: Homography,
    velocity: Point,
    last: TrackStep,
    /// Modèle et résultat de la dernière image FIABLE : point de départ d'une reprise.
    reliable_model: Homography,
    reliable: TrackStep,
}

/// Corrélation minimale pour reprendre une zone retrouvée après une occultation (plus exigeant
/// que le suivi ordinaire : on ne veut pas accrocher un motif voisin qui lui ressemble).
const REACQUIRE_CORRELATION: f64 = 0.8;

impl RegionTracker {
    /// Pose le cadre `pattern` sur `frame`.
    pub fn new(
        frame: &GrayFrame,
        pattern: Rect,
        mode: TrackMode,
        params: RegionParams,
    ) -> Result<Self, RegionError> {
        Self::start(frame, pattern.corners(), pattern.corners(), mode, params)
    }

    /// Pose un cadre quelconque (`corners`, quatre coins) sur `frame`, l'échelle et la rotation
    /// étant mesurées par rapport à `origin` (le cadre de départ du suivi, posé sur une autre
    /// image). Sert à reprendre un suivi après une correction, dans une nouvelle tâche.
    pub fn with_origin(
        frame: &GrayFrame,
        corners: [Point; 4],
        origin: [Point; 4],
        mode: TrackMode,
        params: RegionParams,
    ) -> Result<Self, RegionError> {
        Self::start(frame, corners, origin, mode, params)
    }

    fn start(
        frame: &GrayFrame,
        corners: [Point; 4],
        origin_corners: [Point; 4],
        mode: TrackMode,
        params: RegionParams,
    ) -> Result<Self, RegionError> {
        let lk = params.lk();
        let bounds = bounding_rect(&corners);
        let inside = Rect::new(
            0.0,
            0.0,
            frame.width as f64 - 1.0,
            frame.height as f64 - 1.0,
        );
        if bounds.width < 8.0 || bounds.height < 8.0 || !corners.iter().all(|&c| inside.contains(c))
        {
            return Err(RegionError::InvalidFrame);
        }
        let reference = Pyramid::new(frame, lk.levels);
        let ref_points = pick_points(&reference, &corners, mode, &params);
        if ref_points.len() < min_points(mode).max(3) {
            return Err(RegionError::TooUniform);
        }
        let ref_patch = Patch::sample(&reference, &corners, &Homography::IDENTITY);
        let pose = pose_of(corners, &origin_corners);
        let points = ref_points.len();
        let first = TrackStep {
            pose,
            confidence: Confidence::Reliable,
            inliers: points,
            points,
            rms: 0.0,
            correlation: 1.0,
        };
        Ok(Self {
            mode,
            params,
            lk,
            origin_corners,
            prev: reference.clone(),
            reference,
            ref_corners: corners,
            ref_points,
            ref_patch,
            model: Homography::IDENTITY,
            velocity: Point::default(),
            last: first,
            reliable_model: Homography::IDENTITY,
            reliable: first,
        })
    }

    /// Reprend depuis un cadre corrigé par l'utilisateur (`corners` sur `frame`). L'échelle et
    /// la rotation restent mesurées par rapport au cadre de départ.
    pub fn restart(&mut self, frame: &GrayFrame, corners: [Point; 4]) -> Result<(), RegionError> {
        *self = Self::start(frame, corners, self.origin_corners, self.mode, self.params)?;
        Ok(())
    }

    pub fn mode(&self) -> TrackMode {
        self.mode
    }

    /// Dernier résultat (la pose de départ juste après `new` ou `restart`).
    pub fn last(&self) -> TrackStep {
        self.last
    }

    pub fn is_lost(&self) -> bool {
        self.last.confidence == Confidence::Lost
    }

    /// Dernier résultat fiable (la pose de départ si aucune image ne l'a été depuis).
    pub fn last_reliable(&self) -> TrackStep {
        self.reliable
    }

    /// Zone de recherche autour de la dernière pose (pour l'affichage en pointillés).
    pub fn search_rect(&self) -> Rect {
        bounding_rect(&self.last.pose.corners).grown(self.params.search_margin)
    }

    /// Suit la zone dans l'image suivante (dans le sens choisi par l'appelant). Après `Lost`,
    /// renvoie `Lost` sans calcul jusqu'au prochain `restart`.
    pub fn step(&mut self, frame: &GrayFrame) -> TrackStep {
        if self.is_lost() {
            return self.last;
        }
        let next = Pyramid::new(frame, self.lk.levels);
        let result = self.estimate(&next);
        let step = match result {
            Some((model, inliers, rms)) => self.judge(&next, model, inliers, rms),
            None => None,
        };
        let step = step.unwrap_or(TrackStep {
            confidence: Confidence::Lost,
            inliers: 0,
            rms: f64::INFINITY,
            correlation: 0.0,
            ..self.last
        });
        if step.confidence != Confidence::Lost {
            self.velocity = step.pose.center.minus(self.last.pose.center);
            self.prev = next;
        }
        if step.confidence == Confidence::Reliable {
            self.reliable_model = self.model;
            self.reliable = step;
        }
        self.last = step;
        step
    }

    /// Reprise après une occultation : cherche la zone de la dernière image fiable dans `frame`,
    /// autour de `center` (centre prédit) et à `radius` pixels au plus, par corrélation du motif
    /// de référence, puis affine par Lucas-Kanade contre l'image de référence. Rend une image
    /// `Reliable` si la zone est retrouvée sans doute possible (le suivi reprend alors par
    /// `step`), sinon `None` (l'état du suivi ne change pas).
    pub fn reacquire(
        &mut self,
        frame: &GrayFrame,
        center: Point,
        radius: f64,
    ) -> Option<TrackStep> {
        let next = Pyramid::new(frame, self.lk.levels);
        let inside = Rect::new(
            1.0,
            1.0,
            next.width() as f64 - 3.0,
            next.height() as f64 - 3.0,
        );
        let base = self.reliable_model;
        let shift = center.minus(self.reliable.pose.center);
        let moved = |dx: f64, dy: f64| {
            let t = Similarity::translation(shift.x + dx, shift.y + dy);
            base.then(&Homography::from_similarity(&t))
        };
        let score = |model: &Homography| {
            let corners = self.ref_corners.map(|c| model.apply(c));
            if !corners.iter().all(|&c| inside.contains(c)) {
                return f64::NEG_INFINITY;
            }
            self.ref_patch
                .correlation(&Patch::sample(&next, &self.ref_corners, model))
        };
        // Grille grossière (pas de 4 px), puis fine (1 px) autour du meilleur.
        // `best` passé en paramètre : la fermeture n'emprunte rien qu'on relise entre deux passes.
        let scan = |best: &mut (f64, f64, f64), from: (f64, f64), reach: f64, step: f64| {
            let n = (reach / step).ceil() as i64;
            for j in -n..=n {
                for i in -n..=n {
                    let (dx, dy) = (from.0 + i as f64 * step, from.1 + j as f64 * step);
                    if dx.hypot(dy) > radius + step {
                        continue;
                    }
                    if let Some(model) = moved(dx, dy) {
                        let s = score(&model);
                        if s > best.0 {
                            *best = (s, dx, dy);
                        }
                    }
                }
            }
        };
        let mut best = (f64::NEG_INFINITY, 0.0, 0.0);
        scan(&mut best, (0.0, 0.0), radius, 4.0);
        let coarse = (best.1, best.2);
        scan(&mut best, coarse, 4.0, 1.0);
        if best.0 < REACQUIRE_CORRELATION - 0.1 {
            return None;
        }
        let guess = moved(best.1, best.2)?;
        let (src, dst) = self.direct_matches(&next, &guess, 2.0);
        let (model, inliers, rms) = self.fit(&src, &dst)?;
        let corners = self.ref_corners.map(|c| model.apply(c));
        if !corners.iter().all(|&c| inside.contains(c)) || !is_convex(&corners) {
            return None;
        }
        let correlation =
            self.ref_patch
                .correlation(&Patch::sample(&next, &self.ref_corners, &model));
        let ratio = inliers as f64 / self.ref_points.len() as f64;
        if inliers < reliable_points(self.mode)
            || ratio < 0.5
            || correlation < REACQUIRE_CORRELATION
            || rms > 1.0
        {
            return None;
        }
        let step = TrackStep {
            pose: pose_of(corners, &self.origin_corners),
            confidence: Confidence::Reliable,
            inliers,
            points: self.ref_points.len(),
            rms,
            correlation,
        };
        self.model = model;
        self.prev = next;
        self.velocity = Point::default();
        self.last = step;
        self.reliable_model = model;
        self.reliable = step;
        Some(step)
    }

    /// Points de référence suivis directement de l'image de référence vers `next` en partant de
    /// `guess` ; gardés s'ils finissent à moins de `tolerance` pixels de leur départ.
    fn direct_matches(
        &self,
        next: &Pyramid,
        guess: &Homography,
        tolerance: f64,
    ) -> (Vec<Point>, Vec<Point>) {
        let fine = LkParams {
            levels: 1,
            ..self.lk
        };
        let guesses: Vec<Point> = self.ref_points.iter().map(|&p| guess.apply(p)).collect();
        let direct = track_points(
            &self.reference,
            next,
            &self.ref_points,
            Some(&guesses),
            &fine,
        );
        let mut src = Vec::new();
        let mut dst = Vec::new();
        for (i, t) in direct.iter().enumerate() {
            if t.status == PointStatus::Tracked && t.position.distance(guesses[i]) < tolerance {
                src.push(self.ref_points[i]);
                dst.push(t.position);
            }
        }
        (src, dst)
    }

    /// Nouveau modèle référence → `next`, nombre d'inliers et écart moyen.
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
        let first = self.fit(&src, &dst)?;
        // Second passage contre l'image de référence quand la zone lui ressemble encore.
        let sim = similarity_of(&self.ref_corners, &first.0);
        if (sim.scale() - 1.0).abs() < 0.1 && sim.angle().abs() < 6f64.to_radians() {
            let (src2, dst2) = self.direct_matches(next, &first.0, 1.5);
            if src2.len() >= src.len().min(reliable_points(self.mode))
                && let Some(refined) = self.fit(&src2, &dst2)
                && refined.1 >= first.1
            {
                return Some(refined);
            }
        }
        Some(first)
    }

    fn fit(&self, src: &[Point], dst: &[Point]) -> Option<(Homography, usize, f64)> {
        if src.len() < min_points(self.mode) {
            return None;
        }
        match self.mode {
            TrackMode::Position => {
                let t = robust_translation(src, dst, self.params.ransac.threshold)?;
                Some((
                    Homography::from_similarity(&Similarity::translation(t.0.x, t.0.y)),
                    t.1,
                    t.2,
                ))
            }
            TrackMode::PositionScaleRotation => {
                let r = ransac_similarity(src, dst, &self.params.ransac)?;
                Some((
                    Homography::from_similarity(&r.model),
                    r.inlier_count(),
                    r.rms,
                ))
            }
            TrackMode::Planar => {
                let r = ransac_homography(src, dst, &self.params.ransac)?;
                Some((r.model, r.inlier_count(), r.rms))
            }
        }
    }

    /// Transforme un modèle en résultat, avec sa confiance ; `None` si la zone est perdue.
    fn judge(
        &mut self,
        next: &Pyramid,
        model: Homography,
        inliers: usize,
        rms: f64,
    ) -> Option<TrackStep> {
        let corners = self.ref_corners.map(|c| model.apply(c));
        let pose = pose_of(corners, &self.origin_corners);
        let image = Rect::new(
            0.0,
            0.0,
            next.width() as f64 - 1.0,
            next.height() as f64 - 1.0,
        );
        let jump = pose
            .center
            .distance(self.last.pose.center.plus(self.velocity));
        if !image.contains(pose.center) || jump > self.params.search_margin || !is_convex(&corners)
        {
            return None;
        }
        let correlation =
            self.ref_patch
                .correlation(&Patch::sample(next, &self.ref_corners, &model));
        let total = self.ref_points.len();
        let ratio = inliers as f64 / total as f64;
        let confidence = if inliers >= reliable_points(self.mode)
            && ratio >= 0.5
            && correlation >= 0.75
            && rms <= 1.0
        {
            Confidence::Reliable
        } else if inliers >= min_points(self.mode)
            && ratio >= 0.25
            && correlation >= 0.5
            && rms <= 2.5
        {
            Confidence::Doubtful
        } else {
            Confidence::Lost
        };
        if confidence != Confidence::Lost {
            self.model = model;
        }
        Some(TrackStep {
            pose,
            confidence,
            inliers,
            points: total,
            rms,
            correlation,
        })
    }
}

/// Suit une zone sur une suite d'images (l'ordre donne le sens : en avant ou en arrière) et
/// s'arrête sur `Lost`, sur annulation (`cancelled()` vérifié avant chaque image) ou à la fin.
/// `progress(index, résultat)` est appelé après chaque image.
pub fn track_region(
    tracker: &mut RegionTracker,
    frames: impl IntoIterator<Item = GrayFrame>,
    cancelled: impl Fn() -> bool,
    mut progress: impl FnMut(usize, &TrackStep),
) -> Vec<TrackStep> {
    let mut out = Vec::new();
    for (i, frame) in frames.into_iter().enumerate() {
        if cancelled() {
            break;
        }
        let step = tracker.step(&frame);
        progress(i, &step);
        out.push(step);
        if step.confidence == Confidence::Lost {
            break;
        }
    }
    out
}

fn pick_points(
    pyr: &Pyramid,
    corners: &[Point; 4],
    mode: TrackMode,
    params: &RegionParams,
) -> Vec<Point> {
    let rect = bounding_rect(corners);
    let border = params.window_radius + 1;
    let spacing = (rect.width.min(rect.height) / 8.0).clamp(3.0, 10.0);
    let mut points = match mode {
        TrackMode::Planar => {
            let fast = fast_corners(pyr.base(), &rect, 0.04, params.max_points, spacing, border);
            if fast.len() >= reliable_points(mode) {
                fast
            } else {
                good_features(pyr.base(), &rect, params.max_points, spacing, 1, border)
            }
        }
        _ => good_features(pyr.base(), &rect, params.max_points, spacing, 1, border),
    };
    points.retain(|p| point_in_quad(*p, corners));
    points
}

/// Translation robuste : médiane, puis moyenne des déplacements proches de la médiane.
fn robust_translation(src: &[Point], dst: &[Point], threshold: f64) -> Option<(Point, usize, f64)> {
    let d: Vec<Point> = src.iter().zip(dst).map(|(s, t)| t.minus(*s)).collect();
    let median = Point::new(median(d.iter().map(|p| p.x)), median(d.iter().map(|p| p.y)));
    let close: Vec<Point> = d
        .iter()
        .copied()
        .filter(|p| p.distance(median) < threshold)
        .collect();
    if close.is_empty() {
        return None;
    }
    let n = close.len() as f64;
    let mean = close
        .iter()
        .fold(Point::default(), |acc, p| acc.plus(*p))
        .scale(1.0 / n);
    let rms = (close.iter().map(|p| p.distance(mean).powi(2)).sum::<f64>() / n).sqrt();
    Some((mean, close.len(), rms))
}

fn median(values: impl Iterator<Item = f64>) -> f64 {
    let mut v: Vec<f64> = values.collect();
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(f64::total_cmp);
    let m = v.len() / 2;
    if v.len().is_multiple_of(2) {
        (v[m - 1] + v[m]) / 2.0
    } else {
        v[m]
    }
}

fn bounding_rect(corners: &[Point; 4]) -> Rect {
    let x0 = corners.iter().map(|c| c.x).fold(f64::INFINITY, f64::min);
    let y0 = corners.iter().map(|c| c.y).fold(f64::INFINITY, f64::min);
    let x1 = corners
        .iter()
        .map(|c| c.x)
        .fold(f64::NEG_INFINITY, f64::max);
    let y1 = corners
        .iter()
        .map(|c| c.y)
        .fold(f64::NEG_INFINITY, f64::max);
    Rect::new(x0, y0, x1 - x0, y1 - y0)
}

fn cross(o: Point, a: Point, b: Point) -> f64 {
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

/// Les quatre coins forment un quadrilatère convexe (pas retourné ni croisé).
fn is_convex(c: &[Point; 4]) -> bool {
    let signs: Vec<f64> = (0..4)
        .map(|i| cross(c[i], c[(i + 1) % 4], c[(i + 2) % 4]))
        .collect();
    signs.iter().all(|&s| s > 0.0) || signs.iter().all(|&s| s < 0.0)
}

fn point_in_quad(p: Point, c: &[Point; 4]) -> bool {
    let signs: Vec<f64> = (0..4).map(|i| cross(c[i], c[(i + 1) % 4], p)).collect();
    signs.iter().all(|&s| s >= 0.0) || signs.iter().all(|&s| s <= 0.0)
}

fn similarity_of(from: &[Point; 4], model: &Homography) -> Similarity {
    let to = from.map(|c| model.apply(c));
    Similarity::fit(from, &to).unwrap_or(Similarity::IDENTITY)
}

fn pose_of(corners: [Point; 4], origin: &[Point; 4]) -> RegionPose {
    let sim = Similarity::fit(origin, &corners).unwrap_or(Similarity::IDENTITY);
    let center = corners
        .iter()
        .fold(Point::default(), |a, c| a.plus(*c))
        .scale(0.25);
    RegionPose {
        corners,
        center,
        scale: sim.scale(),
        rotation: sim.angle(),
    }
}

/// Échantillons du motif sur une grille (coordonnées du cadre de référence projetées par le
/// modèle), pour la corrélation normalisée.
struct Patch {
    values: Vec<f64>,
}

impl Patch {
    const GRID: usize = 16;

    fn sample(pyr: &Pyramid, ref_corners: &[Point; 4], model: &Homography) -> Patch {
        let [a, b, _, d] = *ref_corners;
        let image = &pyr.base().image;
        let mut values = Vec::with_capacity(Self::GRID * Self::GRID);
        for j in 0..Self::GRID {
            for i in 0..Self::GRID {
                let u = (i as f64 + 0.5) / Self::GRID as f64;
                let v = (j as f64 + 0.5) / Self::GRID as f64;
                // Le cadre de référence est un parallélogramme (un rectangle au départ).
                let p = a.plus(b.minus(a).scale(u)).plus(d.minus(a).scale(v));
                let q = model.apply(p);
                values.push(f64::from(image.sample(q.x, q.y)));
            }
        }
        Patch { values }
    }

    fn correlation(&self, other: &Patch) -> f64 {
        let n = self.values.len() as f64;
        let ma = self.values.iter().sum::<f64>() / n;
        let mb = other.values.iter().sum::<f64>() / n;
        let (mut sab, mut saa, mut sbb) = (0.0, 0.0, 0.0);
        for (x, y) in self.values.iter().zip(&other.values) {
            sab += (x - ma) * (y - mb);
            saa += (x - ma) * (x - ma);
            sbb += (y - mb) * (y - mb);
        }
        if saa < 1e-12 || sbb < 1e-12 {
            return 0.0;
        }
        sab / (saa * sbb).sqrt()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synthetic::{
        Texture, apply_h, render, render_homography, render_translated, similarity_h,
    };
    use nalgebra::Matrix3;

    const W: usize = 240;
    const H: usize = 180;

    fn pattern() -> Rect {
        Rect::new(90.0, 65.0, 60.0, 50.0)
    }

    fn worst_corner(step: &TrackStep, truth: &[Point; 4]) -> f64 {
        step.pose
            .corners
            .iter()
            .zip(truth)
            .map(|(a, b)| a.distance(*b))
            .fold(0.0, f64::max)
    }

    #[test]
    fn position_mode_follows_a_subpixel_translation_within_a_tenth_of_a_pixel() {
        let tex = Texture::new(21);
        let shift = |k: usize| (k as f64 * 1.73, k as f64 * -0.91);
        let first = render_translated(&tex, W, H, 0.0, 0.0);
        let mut tracker = RegionTracker::new(
            &first,
            pattern(),
            TrackMode::Position,
            RegionParams::default(),
        )
        .expect("cadre suivable");
        let frames: Vec<GrayFrame> = (1..=12)
            .map(|k| {
                let (dx, dy) = shift(k);
                render_translated(&tex, W, H, dx, dy)
            })
            .collect();
        let steps = track_region(&mut tracker, frames, || false, |_, _| {});
        assert_eq!(steps.len(), 12);
        let mut worst: f64 = 0.0;
        for (k, step) in steps.iter().enumerate() {
            let (dx, dy) = shift(k + 1);
            let truth = pattern().center().plus(Point::new(dx, dy));
            worst = worst.max(step.pose.center.distance(truth));
            assert_eq!(step.confidence, Confidence::Reliable, "image {k}: {step:?}");
        }
        eprintln!("mesure : pire écart {worst:.4} px");
        assert!(worst < 0.1, "pire écart {worst} px");
    }

    #[test]
    fn tracking_backward_is_the_same_as_tracking_forward() {
        let tex = Texture::new(22);
        let frames: Vec<GrayFrame> = (0..=8)
            .map(|k| render_translated(&tex, W, H, k as f64 * 2.2, k as f64 * 0.7))
            .collect();
        let last = &frames[8];
        let start = Rect::new(pattern().x + 8.0 * 2.2, pattern().y + 8.0 * 0.7, 60.0, 50.0);
        let mut tracker =
            RegionTracker::new(last, start, TrackMode::Position, RegionParams::default())
                .expect("cadre suivable");
        let backward: Vec<GrayFrame> = frames[..8].iter().rev().cloned().collect();
        let steps = track_region(&mut tracker, backward, || false, |_, _| {});
        let end = steps.last().expect("au moins une image");
        assert!(
            end.pose.center.distance(pattern().center()) < 0.1,
            "{:?}",
            end.pose.center
        );
    }

    #[test]
    fn scale_rotation_mode_measures_zoom_and_rotation() {
        let tex = Texture::new(23);
        let c = pattern().center();
        let truth = |k: usize| {
            similarity_h(
                c,
                1.0 + 0.02 * k as f64,
                0.025 * k as f64,
                1.5 * k as f64,
                0.5 * k as f64,
            )
        };
        let first = render_homography(&tex, W, H, &truth(0));
        let mut tracker = RegionTracker::new(
            &first,
            pattern(),
            TrackMode::PositionScaleRotation,
            RegionParams::default(),
        )
        .expect("cadre suivable");
        let frames: Vec<GrayFrame> = (1..=10)
            .map(|k| render_homography(&tex, W, H, &truth(k)))
            .collect();
        let steps = track_region(&mut tracker, frames, || false, |_, _| {});
        assert_eq!(steps.len(), 10);
        let end = steps[9];
        eprintln!(
            "mesure : échelle {:.5}, rotation {:.5}, pire coin {:.4} px",
            end.pose.scale,
            end.pose.rotation,
            worst_corner(&end, &pattern().corners().map(|p| apply_h(&truth(10), p)))
        );
        assert!(
            (end.pose.scale - 1.2).abs() < 0.005,
            "échelle {}",
            end.pose.scale
        );
        assert!(
            (end.pose.rotation - 0.25).abs() < 0.005,
            "rotation {}",
            end.pose.rotation
        );
        let expected = pattern().corners().map(|p| apply_h(&truth(10), p));
        assert!(worst_corner(&end, &expected) < 0.5);
    }

    #[test]
    fn planar_mode_finds_the_four_corners_within_half_a_pixel() {
        let tex = Texture::new(24);
        let truth = |k: usize| {
            let t = k as f64;
            Matrix3::new(
                1.0 + 0.01 * t,
                0.01 * t,
                1.2 * t,
                -0.005 * t,
                1.0 - 0.005 * t,
                0.6 * t,
                0.00012 * t,
                -0.00008 * t,
                1.0,
            )
        };
        let first = render_homography(&tex, W, H, &truth(0));
        let mut tracker = RegionTracker::new(
            &first,
            pattern(),
            TrackMode::Planar,
            RegionParams::default(),
        )
        .expect("cadre suivable");
        let frames: Vec<GrayFrame> = (1..=12)
            .map(|k| render_homography(&tex, W, H, &truth(k)))
            .collect();
        let steps = track_region(&mut tracker, frames, || false, |_, _| {});
        assert_eq!(steps.len(), 12);
        let mut worst: f64 = 0.0;
        for (k, step) in steps.iter().enumerate() {
            let expected = pattern().corners().map(|p| apply_h(&truth(k + 1), p));
            worst = worst.max(worst_corner(step, &expected));
            assert_ne!(step.confidence, Confidence::Lost);
        }
        eprintln!("mesure : pire coin {worst:.4} px");
        assert!(worst < 0.5, "pire coin {worst} px");
    }

    #[test]
    fn occlusion_stops_the_tracking_and_restart_resumes_it() {
        let tex = Texture::new(25);
        let first = render_translated(&tex, W, H, 0.0, 0.0);
        let mut tracker = RegionTracker::new(
            &first,
            pattern(),
            TrackMode::Position,
            RegionParams::default(),
        )
        .expect("cadre suivable");
        let other = Texture::new(99);
        // Un autre objet passe devant toute la zone.
        let hidden = render(&tex, W, H, |p| p);
        let hidden = GrayFrame::from_fn(W, H, |x, y| {
            if pattern().grown(15.0).contains(Point::new(x, y)) {
                other.value(x, y)
            } else {
                f64::from(hidden.data[y as usize * W + x as usize]) / 255.0
            }
        });
        let steps = track_region(
            &mut tracker,
            [
                render_translated(&tex, W, H, 1.0, 0.0),
                hidden,
                first.clone(),
            ],
            || false,
            |_, _| {},
        );
        assert_eq!(steps.len(), 2, "le suivi s'arrête sur l'image perdue");
        assert_eq!(steps[1].confidence, Confidence::Lost);
        assert!(tracker.is_lost());
        let corrected = Rect::new(pattern().x + 3.0, pattern().y, 60.0, 50.0);
        let reprise = render_translated(&tex, W, H, 3.0, 0.0);
        tracker
            .restart(&reprise, corrected.corners())
            .expect("reprise");
        let step = tracker.step(&render_translated(&tex, W, H, 4.0, 0.0));
        assert_eq!(step.confidence, Confidence::Reliable);
        assert!(
            step.pose
                .center
                .distance(pattern().center().plus(Point::new(4.0, 0.0)))
                < 0.1
        );
    }

    #[test]
    fn uniform_area_is_refused() {
        let flat = GrayFrame::from_fn(W, H, |_, _| 0.5);
        let r = RegionTracker::new(
            &flat,
            pattern(),
            TrackMode::Position,
            RegionParams::default(),
        );
        assert_eq!(r.err(), Some(RegionError::TooUniform));
    }

    #[test]
    fn cancellation_stops_before_the_next_frame() {
        let tex = Texture::new(26);
        let first = render_translated(&tex, W, H, 0.0, 0.0);
        let mut tracker = RegionTracker::new(
            &first,
            pattern(),
            TrackMode::Position,
            RegionParams::default(),
        )
        .expect("cadre suivable");
        let count = std::cell::Cell::new(0);
        let frames = (1..=5).map(|k| render_translated(&tex, W, H, k as f64, 0.0));
        let steps = track_region(
            &mut tracker,
            frames,
            || count.get() >= 2,
            |_, _| count.set(count.get() + 1),
        );
        assert_eq!(steps.len(), 2);
    }
}
