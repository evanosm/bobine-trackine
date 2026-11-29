//! Résolution de caméra 3D (lot T6) : à partir des images d'un clip, retrouver la caméra de chaque
//! image (rotation, position, focale) et un nuage de points 3D du décor.
//!
//! Étapes :
//! 1. points suivis sur tout le clip (`tracks.rs`) ;
//! 2. images clés (une tous les quelques pas de mouvement) ;
//! 3. paire de départ bien écartée : matrice essentielle, angle de triangulation médian suffisant
//!    (une rotation pure n'en donne aucun : la caméra est alors résolue en rotation seule,
//!    `rotation.rs`) ;
//! 4. ajout des images clés une à une (PnP + RANSAC, `pnp.rs`), triangulation des nouveaux points,
//!    ajustement de faisceaux (`bundle.rs`) et rejet des points à forte erreur de reprojection ;
//! 5. pose de toutes les autres images contre ce nuage (PnP) ;
//! 6. repère final : caméra de la première image résolue à l'origine, distance médiane des points
//!    à cette caméra = 1.

pub mod bundle;
pub mod math;
pub mod pnp;
pub mod protocol;
pub mod reproject;
pub mod rotation;
pub mod scene;
pub mod tracks;
pub mod two_view;

use crate::frames::Failure;
use crate::image::{GrayFrame, Point};
use bundle::{BundleSettings, FocalMode, Observation, bundle_adjust};
use math::{Lens, Pose, median};
use nalgebra::Vector3;
use pnp::{FocalPrior, ransac_pose};
use rayon::prelude::*;
use reproject::FrameCamera;
use std::collections::HashSet;
use tracks::{ClipTracks, TrackingParams, track_clip};

/// Ce que l'on sait de la focale.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Focal {
    /// Focale fixe et connue (pixels des images d'analyse).
    Known(f64),
    /// Focale fixe, inconnue : estimée.
    Unknown,
    /// Zoom : une focale par image, estimée.
    Varying,
}

/// Réglages de la résolution.
#[derive(Clone, Debug)]
pub struct SolveOptions {
    pub focal: Focal,
    /// Points suivis visés à chaque image (le « détail »).
    pub points: usize,
    /// Images à ne pas analyser (indices dans le lot) : leur caméra est interpolée.
    pub ignored: Vec<usize>,
    /// Angle de triangulation médian minimal (degrés) de la paire de départ ; en dessous partout,
    /// la caméra est jugée en rotation seule.
    pub min_parallax: f64,
    /// Erreur de reprojection moyenne maximale (pixels) d'un point gardé.
    pub max_point_error: f64,
}

impl Default for SolveOptions {
    fn default() -> Self {
        Self {
            focal: Focal::Unknown,
            points: 500,
            ignored: Vec::new(),
            min_parallax: 1.0,
            max_point_error: 1.0,
        }
    }
}

/// Issue de la résolution.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Solved,
    /// Pas de déplacement mesurable : rotations seules, points à distance 1 (directions).
    RotationOnly,
    Failed,
}

impl Status {
    pub fn name(self) -> &'static str {
        match self {
            Status::Solved => "solved",
            Status::RotationOnly => "rotation_only",
            Status::Failed => "failed",
        }
    }
}

/// Un point du nuage.
#[derive(Clone, Debug, PartialEq)]
pub struct CloudPoint {
    pub position: Vector3<f64>,
    /// Gris moyen (0 à 255).
    pub gray: f64,
    /// Erreur de reprojection moyenne (pixels).
    pub error: f64,
    /// Images où il est vu, et sa position mesurée (pixels).
    pub sightings: Vec<(usize, Point)>,
}

/// Résultat complet.
#[derive(Clone, Debug)]
pub struct Solution {
    pub status: Status,
    /// Raison d'un échec (code court) et explication.
    pub reason: Option<(&'static str, String)>,
    pub width: usize,
    pub height: usize,
    /// Une caméra par image du lot (vide en cas d'échec).
    pub cameras: Vec<FrameCamera>,
    pub points: Vec<CloudPoint>,
    /// Erreur de reprojection moyenne et quadratique moyenne (pixels), sur toutes les mesures gardées.
    pub error_mean: f64,
    pub error_rms: f64,
    pub keyframes: usize,
}

impl Solution {
    fn failed(clip: &ClipTracks, code: &'static str, message: &str) -> Solution {
        Solution {
            status: Status::Failed,
            reason: Some((code, message.to_string())),
            width: clip.width,
            height: clip.height,
            cameras: Vec::new(),
            points: Vec::new(),
            error_mean: 0.0,
            error_rms: 0.0,
            keyframes: 0,
        }
    }
}

/// Résout la caméra d'un lot d'images. `progress` reçoit l'avancement (0 à 1) et renvoie faux
/// pour arrêter (résultat `failed`, raison `stopped`). Seule la lecture des images peut échouer.
pub fn solve(
    next_frame: &mut dyn FnMut() -> Result<Option<GrayFrame>, Failure>,
    count: usize,
    options: &SolveOptions,
    progress: &mut dyn FnMut(f64) -> bool,
) -> Result<Solution, Failure> {
    let params = TrackingParams {
        target: options.points.clamp(50, 3000),
        ..TrackingParams::default()
    };
    let mut stopped = false;
    let clip = track_clip(next_frame, count, &options.ignored, &params, &mut |v| {
        stopped = !progress(0.6 * v);
        !stopped
    })?;
    if stopped {
        return Ok(Solution::failed(&clip, "stopped", "stopped by Bobine"));
    }
    Ok(solve_tracks(&clip, options, &mut |v| {
        progress(0.6 + 0.4 * v)
    }))
}

/// Résolution à partir des pistes déjà suivies.
pub fn solve_tracks(
    clip: &ClipTracks,
    options: &SolveOptions,
    progress: &mut dyn FnMut(f64) -> bool,
) -> Solution {
    let analyzed = clip.analyzed.iter().filter(|&&a| a).count();
    if analyzed < 3 {
        return Solution::failed(
            clip,
            "too_few_frames",
            "at least 3 analyzed frames are needed",
        );
    }
    let by_frame = clip.by_frame();
    let mut counts: Vec<f64> = (0..clip.frame_count)
        .filter(|&f| clip.analyzed[f])
        .map(|f| by_frame[f].len() as f64)
        .collect();
    if median(&mut counts) < 30.0 {
        return Solution::failed(
            clip,
            "not_enough_texture",
            "too few trackable points: the image is too uniform or too blurry",
        );
    }
    let side = clip.width.max(clip.height) as f64;
    let lens = Lens {
        f: match options.focal {
            Focal::Known(f) => f,
            _ => 1.2 * side,
        },
        cx: (clip.width as f64 - 1.0) / 2.0,
        cy: (clip.height as f64 - 1.0) / 2.0,
    };
    let keyframes = select_keyframes(clip, &by_frame);
    if !progress(0.05) {
        return Solution::failed(clip, "stopped", "stopped by Bobine");
    }
    let Some(start) = initial_pair(clip, &by_frame, &keyframes, &lens, options) else {
        return solve_rotation_only(clip, &by_frame, &keyframes, &lens, options);
    };
    let mut rec = Reconstruction::new(clip, &by_frame, &keyframes, start.lens, options);
    rec.start(start.a, start.b, &start.relative);
    if !rec.grow(progress) {
        return Solution::failed(clip, "stopped", "stopped by Bobine");
    }
    let solved_keys = rec.poses.iter().filter(|p| p.is_some()).count();
    if solved_keys < 2 || rec.point_count() < 12 {
        return Solution::failed(clip, "no_reconstruction", "the camera could not be solved");
    }
    let mut poses = rec.all_frames();
    let mut points = rec.points.clone();
    polish(clip, &mut poses, &mut points, 3);
    if !progress(0.95) {
        return Solution::failed(clip, "stopped", "stopped by Bobine");
    }
    finish(clip, &points, poses, keyframes.len(), options)
}

/// Images clés : une nouvelle dès que 25 % des points de la précédente sont perdus, qu'ils ont
/// bougé de plus de 4 % de l'image, ou toutes les 12 images.
fn select_keyframes(clip: &ClipTracks, by_frame: &[Vec<(usize, Point)>]) -> Vec<usize> {
    let side = clip.width.max(clip.height) as f64;
    let frames: Vec<usize> = (0..clip.frame_count)
        .filter(|&f| clip.analyzed[f])
        .collect();
    let mut keys = vec![frames[0]];
    for &f in &frames[1..] {
        let last = keys[keys.len() - 1];
        let base = by_frame[last].len().max(1);
        let mut moved: Vec<f64> = by_frame[last]
            .iter()
            .filter_map(|&(t, p)| clip.tracks[t].at(f).map(|q| q.distance(p)))
            .collect();
        let shared = moved.len();
        if shared * 4 < base * 3 || median(&mut moved) > 0.04 * side || f - last >= 12 {
            keys.push(f);
        }
    }
    let end = frames[frames.len() - 1];
    if keys[keys.len() - 1] != end {
        keys.push(end);
    }
    keys
}

/// Paire d'images clés de départ (indices `a` et `b` dans la liste des images clés), sa pose
/// relative et l'optique de départ.
struct StartPair {
    score: f64,
    a: usize,
    b: usize,
    relative: two_view::Relative,
    lens: Lens,
}

/// Paire de départ : beaucoup de points communs et un angle de triangulation médian d'au moins
/// `min_parallax`. `None` si aucune paire n'en a (rotation pure).
/// L'optique de départ : focale connue, ou celle qui explique le mieux la paire par une rotation
/// pure. Avec elle, une vraie rotation pure ne montre aucun angle de triangulation (une focale
/// supposée fausse en ferait apparaître un).
fn initial_pair(
    clip: &ClipTracks,
    by_frame: &[Vec<(usize, Point)>],
    keyframes: &[usize],
    lens: &Lens,
    options: &SolveOptions,
) -> Option<StartPair> {
    let mut pairs = Vec::new();
    // Écarts de 1, 2, 3, 4, 6, 8, 12… images clés : des paires proches et lointaines sans toutes
    // les essayer (celles sans assez de points communs sont écartées plus bas).
    for i in 0..keyframes.len() {
        for gap in [1, 2, 3, 4, 6, 8, 12, 16, 24, 32] {
            if i + gap < keyframes.len() {
                pairs.push((i, i + gap));
            }
        }
    }
    let side = clip.width.max(clip.height) as f64;
    // Chaque paire est indépendante : rayon les répartit, `collect` garde l'ordre (déterministe).
    let scored: Vec<Option<StartPair>> = pairs
        .par_iter()
        .map(|&(a, b)| {
            let (pa, pb) = rotation::matches(clip, by_frame, keyframes[a], keyframes[b]);
            if pa.len() < 40 {
                return None;
            }
            // Focale essayée : celle qui explique le mieux la paire par une rotation pure. Quand elle
            // part vers l'infini (plus de 2,5 fois le côté de l'image : une très longue focale rend
            // toute translation semblable à une rotation), elle ne dit plus rien ; on essaie alors
            // trois focales usuelles. Sans ça, un travelling dans une rue passait pour une rotation
            // pure (banc réel, plans `tos-street` et `tos-rail`). Une focale plausible est gardée
            // seule : d'autres feraient apparaître une fausse parallaxe sur une vraie rotation.
            let focals: Vec<f64> = match options.focal {
                Focal::Known(f) => vec![f],
                _ => {
                    let f = rotation::best_focal(&[(pa.clone(), pb.clone())], lens, side);
                    if f > 2.5 * side {
                        vec![0.9 * side, 1.3 * side, 2.0 * side]
                    } else {
                        vec![f]
                    }
                }
            };
            let seed = 0xCA3E + (a * 131 + b) as u64;
            let mut best_here: Option<StartPair> = None;
            for f in focals {
                let l = Lens { f, ..*lens };
                let ra: Vec<Vector3<f64>> = pa.iter().map(|&p| l.ray(p)).collect();
                let rb: Vec<Vector3<f64>> = pb.iter().map(|&p| l.ray(p)).collect();
                let Some(relative) = two_view::relative_pose(&ra, &rb, l.f, 2.0, seed) else {
                    continue;
                };
                let count = relative.triangulated();
                if relative.median_angle < options.min_parallax
                    || count < 30
                    || count * 2 < ra.len()
                {
                    continue;
                }
                let score = count as f64 * relative.median_angle.min(8.0);
                if best_here.as_ref().is_none_or(|s| score > s.score) {
                    best_here = Some(StartPair {
                        score,
                        a,
                        b,
                        relative,
                        lens: l,
                    });
                }
            }
            best_here
        })
        .collect();
    let mut best: Option<StartPair> = None;
    for s in scored.into_iter().flatten() {
        if best.as_ref().is_none_or(|b| s.score > b.score) {
            best = Some(s);
        }
    }
    best
}

/// Reconstruction en cours sur les images clés.
struct Reconstruction<'a> {
    // `'a` : la reconstruction lit les pistes du clip sans les copier.
    clip: &'a ClipTracks,
    by_frame: &'a [Vec<(usize, Point)>],
    keys: Vec<usize>,
    poses: Vec<Option<Pose>>,
    lenses: Vec<Lens>,
    failed: Vec<bool>,
    /// Point 3D de chaque piste (`None` : pas encore, ou écarté).
    points: Vec<Option<Vector3<f64>>>,
    /// Pistes écartées pour de bon (erreur trop forte).
    banned: Vec<bool>,
    /// Mesures écartées : (piste, image).
    rejected: HashSet<(usize, usize)>,
    first_key: usize,
    options: SolveOptions,
}

impl<'a> Reconstruction<'a> {
    fn new(
        clip: &'a ClipTracks,
        by_frame: &'a [Vec<(usize, Point)>],
        keys: &[usize],
        lens: Lens,
        options: &SolveOptions,
    ) -> Self {
        Self {
            clip,
            by_frame,
            keys: keys.to_vec(),
            poses: vec![None; keys.len()],
            lenses: vec![lens; keys.len()],
            failed: vec![false; keys.len()],
            points: vec![None; clip.tracks.len()],
            banned: vec![false; clip.tracks.len()],
            rejected: HashSet::new(),
            first_key: 0,
            options: options.clone(),
        }
    }

    fn point_count(&self) -> usize {
        self.points.iter().filter(|p| p.is_some()).count()
    }

    fn focal_mode(&self) -> FocalMode {
        match self.options.focal {
            Focal::Known(_) => FocalMode::Fixed,
            Focal::Unknown => FocalMode::Shared,
            Focal::Varying => FocalMode::PerCamera,
        }
    }

    fn focal_prior(&self) -> FocalPrior {
        match self.options.focal {
            Focal::Varying => FocalPrior::Free { weight: 0.05 },
            _ => FocalPrior::Fixed,
        }
    }

    /// Mesure gardée d'une piste à une image.
    fn seen(&self, track: usize, frame: usize) -> Option<Point> {
        if self.rejected.contains(&(track, frame)) {
            return None;
        }
        self.clip.tracks[track].at(frame)
    }

    fn start(&mut self, a: usize, b: usize, relative: &two_view::Relative) {
        self.first_key = a;
        self.poses[a] = Some(Pose::identity());
        self.poses[b] = Some(relative.pose);
        self.triangulate_new();
        self.adjust(15);
        self.reject_outliers();
        self.adjust(10);
    }

    /// Ajoute les images clés une à une ; faux si Bobine a demandé l'arrêt.
    fn grow(&mut self, progress: &mut dyn FnMut(f64) -> bool) -> bool {
        let total = self.keys.len();
        let mut since_full = 0usize;
        loop {
            let done = self.poses.iter().filter(|p| p.is_some()).count();
            if !progress(0.05 + 0.6 * done as f64 / total as f64) {
                return false;
            }
            // Prochaine image clé : celle qui voit le plus de points déjà construits.
            let mut best: Option<(usize, usize)> = None;
            for k in 0..total {
                if self.poses[k].is_some() || self.failed[k] {
                    continue;
                }
                let frame = self.keys[k];
                let n = self.by_frame[frame]
                    .iter()
                    .filter(|&&(t, _)| self.points[t].is_some())
                    .count();
                if best.is_none_or(|(_, bn)| n > bn) {
                    best = Some((k, n));
                }
            }
            let Some((k, n)) = best else { break };
            if n < 12 {
                break;
            }
            if !self.register(k) {
                self.failed[k] = true;
                continue;
            }
            self.triangulate_new();
            since_full += 1;
            // Ajustement court à chaque ajout, complet de temps en temps.
            if since_full >= 5 {
                self.adjust(10);
                self.reject_outliers();
                since_full = 0;
            } else {
                self.adjust(4);
            }
        }
        self.adjust(30);
        self.reject_outliers();
        self.adjust(20);
        true
    }

    /// Pose de l'image clé `k` par PnP contre les points déjà construits.
    fn register(&mut self, k: usize) -> bool {
        let frame = self.keys[k];
        // Image clé résolue la plus proche dans le temps : point de départ.
        let Some(near) = (0..self.keys.len())
            .filter(|&j| self.poses[j].is_some())
            .min_by_key(|&j| j.abs_diff(k))
        else {
            return false;
        };
        let Some(prior) = self.poses[near] else {
            return false;
        };
        let mut xs = Vec::new();
        let mut ps = Vec::new();
        for &(t, p) in &self.by_frame[frame] {
            if let Some(x) = self.points[t] {
                xs.push(x);
                ps.push(p);
            }
        }
        let lens = self.lenses[near];
        let Some((pose, lens, inliers)) = ransac_pose(
            &prior,
            &lens,
            self.focal_prior(),
            &xs,
            &ps,
            3.0,
            0x9A7 + k as u64,
        ) else {
            return false;
        };
        if inliers.iter().filter(|&&i| i).count() < 10 {
            return false;
        }
        self.poses[k] = Some(pose);
        self.lenses[k] = lens;
        true
    }

    /// Triangule les pistes vues par au moins deux images clés résolues, si l'angle suffit.
    fn triangulate_new(&mut self) {
        let solved: Vec<usize> = (0..self.keys.len())
            .filter(|&k| self.poses[k].is_some())
            .collect();
        for t in 0..self.clip.tracks.len() {
            if self.points[t].is_some() || self.banned[t] {
                continue;
            }
            let mut poses = Vec::new();
            let mut rays = Vec::new();
            let mut lenses = Vec::new();
            let mut pixels = Vec::new();
            for &k in &solved {
                if let (Some(p), Some(pose)) = (self.seen(t, self.keys[k]), self.poses[k]) {
                    poses.push(pose);
                    rays.push(self.lenses[k].ray(p));
                    lenses.push(self.lenses[k]);
                    pixels.push(p);
                }
            }
            if poses.len() < 2 {
                continue;
            }
            let Some(x) = two_view::triangulate(&poses, &rays) else {
                continue;
            };
            if two_view::parallax(&poses, &x).to_degrees() < self.options.min_parallax {
                continue;
            }
            let good = poses
                .iter()
                .zip(&lenses)
                .zip(&pixels)
                .all(|((pose, lens), p)| {
                    lens.project(pose, &x).is_some_and(|q| q.distance(*p) < 3.0)
                });
            if good {
                self.points[t] = Some(x);
            }
        }
    }

    /// Ajustement de faisceaux sur toutes les images clés résolues.
    fn adjust(&mut self, iterations: usize) {
        let cams: Vec<usize> = (0..self.keys.len())
            .filter(|&k| self.poses[k].is_some())
            .collect();
        let pts: Vec<usize> = (0..self.points.len())
            .filter(|&t| self.points[t].is_some())
            .collect();
        let mut point_index = vec![usize::MAX; self.points.len()];
        for (i, &t) in pts.iter().enumerate() {
            point_index[t] = i;
        }
        let mut observations = Vec::new();
        for (c, &k) in cams.iter().enumerate() {
            for &(t, _) in &self.by_frame[self.keys[k]] {
                if point_index[t] == usize::MAX {
                    continue;
                }
                if let Some(at) = self.seen(t, self.keys[k]) {
                    observations.push(Observation {
                        camera: c,
                        point: point_index[t],
                        at,
                    });
                }
            }
        }
        let mut poses: Vec<Pose> = cams.iter().filter_map(|&k| self.poses[k]).collect();
        let mut lenses: Vec<Lens> = cams.iter().map(|&k| self.lenses[k]).collect();
        let mut points: Vec<Vector3<f64>> = pts.iter().filter_map(|&t| self.points[t]).collect();
        let fixed = cams.iter().position(|&k| k == self.first_key).unwrap_or(0);
        let settings = BundleSettings {
            iterations,
            huber: 1.0,
            fixed_camera: fixed,
            focal: self.focal_mode(),
            ..BundleSettings::default()
        };
        bundle_adjust(
            &mut poses,
            &mut lenses,
            &mut points,
            &observations,
            &settings,
        );
        for (c, &k) in cams.iter().enumerate() {
            self.poses[k] = Some(poses[c]);
            self.lenses[k] = lenses[c];
        }
        for (i, &t) in pts.iter().enumerate() {
            self.points[t] = Some(points[i]);
        }
        // Focale commune : les images clés pas encore résolues partent de la dernière estimation.
        if self.focal_mode() == FocalMode::Shared
            && let Some(l) = lenses.first().copied()
        {
            self.lenses.iter_mut().for_each(|x| *x = l);
        }
    }

    /// Écarte les mesures à plus de 3 px, puis les points à erreur moyenne trop forte ou vus
    /// moins de deux fois.
    fn reject_outliers(&mut self) {
        for t in 0..self.points.len() {
            let Some(x) = self.points[t] else { continue };
            let mut errors = Vec::new();
            for k in 0..self.keys.len() {
                let (Some(pose), frame) = (self.poses[k], self.keys[k]) else {
                    continue;
                };
                let Some(p) = self.seen(t, frame) else {
                    continue;
                };
                let e = self.lenses[k]
                    .project(&pose, &x)
                    .map_or(f64::INFINITY, |q| q.distance(p));
                if e > 3.0 {
                    self.rejected.insert((t, frame));
                } else {
                    errors.push(e);
                }
            }
            let mean = errors.iter().sum::<f64>() / errors.len().max(1) as f64;
            if errors.len() < 2 || mean > self.options.max_point_error * 1.5 {
                self.points[t] = None;
                self.banned[t] = true;
            }
        }
    }

    /// Pose de chaque image analysée : images clés résolues, puis PnP pour les autres (point de
    /// départ interpolé entre les images clés voisines). `None` : non résolue.
    fn all_frames(&self) -> Vec<Option<(Pose, Lens)>> {
        let solved_keys: Vec<usize> = (0..self.keys.len())
            .filter(|&k| self.poses[k].is_some())
            .collect();
        let frames: Vec<usize> = (0..self.clip.frame_count).collect();
        // Chaque image est indépendante : rayon les répartit, `collect` garde l'ordre.
        frames
            .par_iter()
            .map(|&frame| {
                if !self.clip.analyzed[frame] {
                    return None;
                }
                if let Some(k) = self.keys.iter().position(|&f| f == frame)
                    && let Some(pose) = self.poses[k]
                {
                    return Some((pose, self.lenses[k]));
                }
                let before = solved_keys
                    .iter()
                    .rev()
                    .find(|&&k| self.keys[k] <= frame)
                    .copied();
                let after = solved_keys
                    .iter()
                    .find(|&&k| self.keys[k] >= frame)
                    .copied();
                let (prior, lens) = match (before, after) {
                    (Some(a), Some(b)) if a != b => {
                        let (fa, fb) = (self.keys[a] as f64, self.keys[b] as f64);
                        let k = (frame as f64 - fa) / (fb - fa);
                        let pa = self.poses[a]?;
                        let pb = self.poses[b]?;
                        let mut lens = self.lenses[a];
                        lens.f = self.lenses[a].f * (1.0 - k) + self.lenses[b].f * k;
                        (pa.blend(&pb, k), lens)
                    }
                    (Some(a), _) => (self.poses[a]?, self.lenses[a]),
                    (None, Some(b)) => (self.poses[b]?, self.lenses[b]),
                    (None, None) => return None,
                };
                let mut xs = Vec::new();
                let mut ps = Vec::new();
                for &(t, p) in &self.by_frame[frame] {
                    if let Some(x) = self.points[t] {
                        xs.push(x);
                        ps.push(p);
                    }
                }
                // Focale (zoom) interpolée entre les images clés voisines : un zoom est lisse, et
                // la libérer ici ajouterait surtout du bruit.
                let (pose, lens, inliers) = ransac_pose(
                    &prior,
                    &lens,
                    FocalPrior::Fixed,
                    &xs,
                    &ps,
                    3.0,
                    0x5EED + frame as u64,
                )?;
                (inliers.iter().filter(|&&i| i).count() >= 8).then_some((pose, lens))
            })
            .collect()
    }
}

/// Affinage final sur TOUTES les images (pas seulement les images clés), en alternant : chaque
/// point recalculé contre toutes les caméras qui le voient, puis chaque caméra contre tous ses
/// points. Peu coûteux (petits systèmes indépendants) et chaque mesure du clip compte.
fn polish(
    clip: &ClipTracks,
    poses: &mut [Option<(Pose, Lens)>],
    points: &mut [Option<Vector3<f64>>],
    rounds: usize,
) {
    let by_frame = clip.by_frame();
    for _ in 0..rounds {
        let current: &[Option<(Pose, Lens)>] = poses;
        // Points : chacun indépendant, rayon les répartit, `collect` garde l'ordre.
        let refined: Vec<Option<Vector3<f64>>> = points
            .par_iter()
            .enumerate()
            .map(|(t, point)| {
                let x = (*point)?;
                let seen: Vec<(Pose, Lens, Point)> = clip.tracks[t]
                    .sightings
                    .iter()
                    .filter_map(|s| {
                        let (pose, lens) = current[s.frame]?;
                        let q = lens.project(&pose, &x)?;
                        (q.distance(s.at) < 3.0).then_some((pose, lens, s.at))
                    })
                    .collect();
                Some(refine_point(&x, &seen))
            })
            .collect();
        points.copy_from_slice(&refined);
        let current_points: &[Option<Vector3<f64>>] = points;
        // Caméras : chacune contre ses points, focale tenue.
        let moved: Vec<Option<(Pose, Lens)>> = poses
            .par_iter()
            .enumerate()
            .map(|(frame, pose)| {
                let (pose, lens) = (*pose)?;
                let mut xs = Vec::new();
                let mut ps = Vec::new();
                for &(t, p) in &by_frame[frame] {
                    if let Some(x) = current_points[t]
                        && lens.project(&pose, &x).is_some_and(|q| q.distance(p) < 3.0)
                    {
                        xs.push(x);
                        ps.push(p);
                    }
                }
                if xs.len() < 8 {
                    return Some((pose, lens));
                }
                Some(pnp::refine_pose(
                    &pose,
                    &lens,
                    FocalPrior::Fixed,
                    &xs,
                    &ps,
                    10,
                    1.0,
                ))
            })
            .collect();
        poses.copy_from_slice(&moved);
    }
}

/// Point qui minimise l'erreur de reprojection dans les caméras données (Gauss-Newton, Huber).
fn refine_point(start: &Vector3<f64>, seen: &[(Pose, Lens, Point)]) -> Vector3<f64> {
    let cost = |x: &Vector3<f64>| -> f64 {
        seen.iter()
            .map(|(pose, lens, at)| {
                lens.project(pose, x)
                    .map_or(1e6, |q| pnp::huber_cost(q.distance(*at), 1.0))
            })
            .sum()
    };
    let mut x = *start;
    if seen.len() < 2 {
        return x;
    }
    let mut current = cost(&x);
    for _ in 0..5 {
        let mut h = nalgebra::Matrix3::<f64>::zeros();
        let mut g = Vector3::zeros();
        for (pose, lens, at) in seen {
            let Some(p) = math::project_with_derivatives(pose, lens, &x) else {
                continue;
            };
            let r = p.uv - nalgebra::Vector2::new(at.x, at.y);
            let w = pnp::huber_weight(r.norm(), 1.0);
            h += p.d_point.transpose() * p.d_point * w;
            g += p.d_point.transpose() * r * w;
        }
        for k in 0..3 {
            h[(k, k)] *= 1.0 + 1e-6;
        }
        let Some(step) = h.try_inverse().map(|inv| -(inv * g)) else {
            break;
        };
        let next = x + step;
        let c = cost(&next);
        if c >= current {
            break;
        }
        x = next;
        current = c;
    }
    x
}

/// Repère final, caméras de toutes les images (interpolées là où elles manquent), nuage et erreurs.
fn finish(
    clip: &ClipTracks,
    points: &[Option<Vector3<f64>>],
    poses: Vec<Option<(Pose, Lens)>>,
    keyframes: usize,
    options: &SolveOptions,
) -> Solution {
    let solved = poses.iter().filter(|p| p.is_some()).count();
    let analyzed = clip.analyzed.iter().filter(|&&a| a).count();
    if solved * 2 < analyzed {
        return Solution::failed(clip, "lost", "the camera was lost on most of the clip");
    }
    let Some((origin, _)) = poses.iter().flatten().next().copied() else {
        return Solution::failed(clip, "lost", "no frame was solved");
    };
    // Nuage : chaque point gardé, ses mesures sur toutes les images résolues.
    let mut cloud = Vec::new();
    let mut all_errors = Vec::new();
    for (t, point) in points.iter().enumerate() {
        let Some(x) = point else { continue };
        let mut sightings = Vec::new();
        let mut errors = Vec::new();
        for s in &clip.tracks[t].sightings {
            let Some((pose, lens)) = poses[s.frame] else {
                continue;
            };
            let Some(q) = lens.project(&pose, x) else {
                continue;
            };
            let e = q.distance(s.at);
            if e < 3.0 {
                sightings.push((s.frame, s.at));
                errors.push(e);
            }
        }
        let mean = errors.iter().sum::<f64>() / errors.len().max(1) as f64;
        if errors.len() < 2 || mean > options.max_point_error {
            continue;
        }
        all_errors.extend(errors);
        cloud.push(CloudPoint {
            position: origin.to_camera(x),
            gray: clip.tracks[t].gray(),
            error: mean,
            sightings,
        });
    }
    if cloud.len() < 12 {
        return Solution::failed(clip, "no_reconstruction", "too few points survived");
    }
    let mut distances: Vec<f64> = cloud.iter().map(|p| p.position.norm()).collect();
    let scale = 1.0 / median(&mut distances).max(1e-12);
    for p in &mut cloud {
        p.position *= scale;
    }
    // Pose dans le nouveau repère : x_c = R·X + t avec X = origineᵀ(X' − t0) / s… soit
    // R' = R·R0ᵀ et t' = s·(t − R·R0ᵀ·t0).
    let rebase = |pose: &Pose| -> Pose {
        let r = pose.r * origin.r.transpose();
        Pose {
            r,
            t: (pose.t - r * origin.t) * scale,
        }
    };
    let cameras = fill_cameras(&poses, &rebase);
    let (error_mean, error_rms) = error_stats(&all_errors);
    Solution {
        status: Status::Solved,
        reason: None,
        width: clip.width,
        height: clip.height,
        cameras,
        points: cloud,
        error_mean,
        error_rms,
        keyframes,
    }
}

/// Caméra de chaque image ; une image non résolue reçoit le mélange de ses voisines résolues.
fn fill_cameras(
    poses: &[Option<(Pose, Lens)>],
    rebase: &dyn Fn(&Pose) -> Pose,
) -> Vec<FrameCamera> {
    let solved: Vec<usize> = (0..poses.len()).filter(|&i| poses[i].is_some()).collect();
    (0..poses.len())
        .map(|i| {
            if let Some((pose, lens)) = poses[i] {
                return FrameCamera::from_pose(&rebase(&pose), lens.f, true);
            }
            let before = solved.iter().rev().find(|&&j| j < i).copied();
            let after = solved.iter().find(|&&j| j > i).copied();
            let (pose, f) = match (before, after) {
                (Some(a), Some(b)) => {
                    let k = (i - a) as f64 / (b - a) as f64;
                    let (pa, la) = poses[a].unwrap_or((
                        Pose::identity(),
                        Lens {
                            f: 1.0,
                            cx: 0.0,
                            cy: 0.0,
                        },
                    ));
                    let (pb, lb) = poses[b].unwrap_or((pa, la));
                    (pa.blend(&pb, k), la.f * (1.0 - k) + lb.f * k)
                }
                (Some(j), None) | (None, Some(j)) => {
                    let (p, l) = poses[j].unwrap_or((
                        Pose::identity(),
                        Lens {
                            f: 1.0,
                            cx: 0.0,
                            cy: 0.0,
                        },
                    ));
                    (p, l.f)
                }
                (None, None) => (Pose::identity(), 1.0),
            };
            FrameCamera::from_pose(&rebase(&pose), f, false)
        })
        .collect()
}

fn error_stats(errors: &[f64]) -> (f64, f64) {
    if errors.is_empty() {
        return (0.0, 0.0);
    }
    let n = errors.len() as f64;
    (
        errors.iter().sum::<f64>() / n,
        (errors.iter().map(|e| e * e).sum::<f64>() / n).sqrt(),
    )
}

/// Rotation seule : focale (connue ou estimée), rotation de chaque image, points en directions.
fn solve_rotation_only(
    clip: &ClipTracks,
    by_frame: &[Vec<(usize, Point)>],
    keyframes: &[usize],
    lens: &Lens,
    options: &SolveOptions,
) -> Solution {
    let mut lens = *lens;
    if !matches!(options.focal, Focal::Known(_)) {
        lens.f = rotation::estimate_focal(clip, by_frame, keyframes, &lens);
    }
    let rotations = rotation::rotations(clip, by_frame, keyframes, &lens);
    let poses: Vec<Option<(Pose, Lens)>> = rotations
        .iter()
        .map(|r| {
            r.map(|r| {
                (
                    Pose {
                        r,
                        t: Vector3::zeros(),
                    },
                    lens,
                )
            })
        })
        .collect();
    let solved = poses.iter().filter(|p| p.is_some()).count();
    let analyzed = clip.analyzed.iter().filter(|&&a| a).count();
    if solved * 2 < analyzed {
        return Solution::failed(clip, "lost", "the camera was lost on most of the clip");
    }
    let Some((origin, _)) = poses.iter().flatten().next().copied() else {
        return Solution::failed(clip, "lost", "no frame was solved");
    };
    let mut cloud = Vec::new();
    let mut all_errors = Vec::new();
    for track in &clip.tracks {
        // Direction moyenne du point dans le monde, vue de chaque image résolue.
        let mut dir = Vector3::zeros();
        let mut seen = Vec::new();
        for s in &track.sightings {
            if let Some((pose, l)) = poses[s.frame] {
                dir += (pose.r.transpose() * l.ray(s.at)).normalize();
                seen.push((s.frame, s.at, pose, l));
            }
        }
        if seen.len() < 2 || dir.norm() < 1e-9 {
            continue;
        }
        let x = dir.normalize();
        let mut sightings = Vec::new();
        let mut errors = Vec::new();
        for (frame, at, pose, l) in seen {
            let Some(q) = l.project(&pose, &x) else {
                continue;
            };
            let e = q.distance(at);
            if e < 3.0 {
                sightings.push((frame, at));
                errors.push(e);
            }
        }
        let mean = errors.iter().sum::<f64>() / errors.len().max(1) as f64;
        if errors.len() < 2 || mean > options.max_point_error {
            continue;
        }
        all_errors.extend(errors);
        cloud.push(CloudPoint {
            position: origin.r * x,
            gray: track.gray(),
            error: mean,
            sightings,
        });
    }
    let rebase = |pose: &Pose| -> Pose {
        Pose {
            r: pose.r * origin.r.transpose(),
            t: Vector3::zeros(),
        }
    };
    let cameras = fill_cameras(&poses, &rebase);
    let (error_mean, error_rms) = error_stats(&all_errors);
    Solution {
        status: Status::RotationOnly,
        reason: Some((
            "no_parallax",
            "the camera only rotates (tripod): depth cannot be measured, points are directions at distance 1"
                .to_string(),
        )),
        width: clip.width,
        height: clip.height,
        cameras,
        points: cloud,
        error_mean,
        error_rms,
        keyframes: keyframes.len(),
    }
}

#[cfg(test)]
mod tests;
