//! Protocole 1 des programmes natifs de Bobine : une requête JSON par ligne sur stdin
//! (`{id, method, params}`), une réponse par ligne sur stdout (`{id, result}` ou
//! `{id, error: {code, message}}`), et des lignes de progression `{progress: {id, value}}`.
//!
//! Méthodes :
//! - `ping` → `"pong"` ;
//! - `track_region` `{frames, rect: {x, y, w, h}, scale?}` → une pose par image suivie ;
//! - `stabilize` `{frames, smoothing?, max_zoom?}` → une correction par image ;
//! - `camera_solve`, `camera_project`, `camera_plane` : caméra 3D (voir `camera/protocol.rs`).
//!
//! `frames` est le chemin relatif de l'en-tête renvoyé par `media.frames` (champ `header`).

use crate::frames::{Failure, FrameSet};
use crate::geometry::Similarity;
use crate::image::{GrayFrame, Point, Rect};
use crate::region::{Confidence, RegionError, RegionParams, RegionTracker, TrackMode, TrackStep};
use crate::stabilize::{MotionEstimator, MotionParams, Smoothing, StabilizeParams, stabilize};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

/// Traite une ligne reçue. `emit` écrit une ligne JSON sur stdout (progression puis réponse).
/// Une ligne illisible ou sans `id` est ignorée (rien à quoi répondre).
pub fn handle_line(work_dir: &Path, line: &str, emit: &mut dyn FnMut(Value)) {
    let Ok(request) = serde_json::from_str::<Value>(line) else {
        eprintln!("trackine : requête illisible ignorée");
        return;
    };
    let id = request["id"].clone();
    if id.is_null() {
        eprintln!("trackine : requête sans id ignorée");
        return;
    }
    let method = request["method"].as_str().unwrap_or("");
    let params = &request["params"];
    let mut last_percent = -1i64;
    let mut progress = |value: f64| {
        // Une ligne par pour cent au plus : Bobine n'en affiche que quelques-unes par seconde.
        let percent = (value.clamp(0.0, 1.0) * 100.0).floor() as i64;
        if percent != last_percent {
            last_percent = percent;
            emit(json!({ "progress": { "id": id, "value": percent as f64 / 100.0 } }));
        }
    };
    let outcome = match method {
        "ping" => Ok(json!("pong")),
        "track_region" => track_region(work_dir, params, &mut progress),
        "stabilize" => stabilize_frames(work_dir, params, &mut progress),
        "camera_solve" => crate::camera::protocol::camera_solve(work_dir, params, &mut progress),
        "camera_project" => crate::camera::protocol::camera_project(params),
        "camera_plane" => crate::camera::protocol::camera_plane(params),
        other => Err(Failure::new(
            "unknown_method",
            other.chars().take(64).collect::<String>(),
        )),
    };
    emit(match outcome {
        Ok(result) => json!({ "id": id, "result": result }),
        Err(f) => json!({ "id": id, "error": { "code": f.code, "message": f.message } }),
    });
}

fn bad_params(error: serde_json::Error) -> Failure {
    Failure::new("bad_params", error.to_string())
}

#[derive(Debug, Deserialize)]
struct RectParams {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Debug, Deserialize)]
struct TrackParams {
    frames: String,
    rect: RectParams,
    /// Suivre aussi la taille et la rotation (sinon la position seule).
    #[serde(default)]
    scale: bool,
}

/// Confiance en texte, telle que le plugin la lit.
fn confidence_name(c: Confidence) -> &'static str {
    match c {
        Confidence::Reliable => "reliable",
        Confidence::Doubtful => "doubtful",
        Confidence::Lost => "lost",
    }
}

/// Réglages du suivi pour des images de cette taille : la marge de recherche (mouvement maximal
/// entre deux images) vaut 15 % du plus grand côté, 48 px au moins (96 px pour 640 px de large).
/// Une caméra à la main bouge vite à 15 images par seconde.
pub fn region_params(width: usize, height: usize) -> RegionParams {
    RegionParams {
        search_margin: (0.15 * width.max(height) as f64).max(48.0),
        ..RegionParams::default()
    }
}

/// Suit la zone `rect` (pixels des images) posée sur la première image, jusqu'à la dernière ou
/// jusqu'à ce que le suivi soit perdu : les images après la perte ne sont pas renvoyées.
fn track_region(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: TrackParams = serde_json::from_value(params.clone()).map_err(bad_params)?;
    let mut set = FrameSet::open(work_dir, &p.frames)?;
    let all = [p.rect.x, p.rect.y, p.rect.w, p.rect.h];
    if all.iter().any(|v| !v.is_finite()) {
        return Err(Failure::new("bad_params", "rect must be finite numbers"));
    }
    // La zone est ramenée dans l'image (une marge d'un pixel, exigée par le suivi).
    let (fw, fh) = (set.width as f64 - 2.0, set.height as f64 - 2.0);
    let x0 = p.rect.x.clamp(1.0, fw);
    let y0 = p.rect.y.clamp(1.0, fh);
    let x1 = (p.rect.x + p.rect.w).clamp(1.0, fw);
    let y1 = (p.rect.y + p.rect.h).clamp(1.0, fh);
    let rect = Rect::new(x0, y0, x1 - x0, y1 - y0);

    let mode = if p.scale {
        TrackMode::PositionScaleRotation
    } else {
        TrackMode::Position
    };
    let first = set
        .next_frame()?
        .ok_or_else(|| Failure::new("bad_header", "no frames"))?;
    let mut tracker = RegionTracker::new(&first, rect, mode, region_params(set.width, set.height))
        .map_err(|e| match e {
            RegionError::InvalidFrame => {
                Failure::new("bad_region", "the region is outside the image or too small")
            }
            RegionError::TooUniform => {
                Failure::new("too_uniform", "the region is too uniform to be tracked")
            }
        })?;

    let pose = |t: f64, step: &crate::region::TrackStep| {
        json!({
            "t": t,
            "x": step.pose.center.x,
            "y": step.pose.center.y,
            "scale": step.pose.scale,
            "rotation": step.pose.rotation,
            "confidence": confidence_name(step.confidence),
        })
    };
    // Une zone cachée (passant, flou) n'arrête pas le suivi : après une perte ou
    // `MAX_DOUBTFUL_RUN` images douteuses de suite, elle suit le mouvement de l'image entière (la
    // caméra) depuis sa dernière image fiable, et on la cherche autour de cette position pendant
    // `MAX_HIDDEN_SECONDS` au plus. Retrouvée, les poses du trou (« hidden ») sont recalées pour
    // finir sur elle ; jamais retrouvée, le suivi s'arrête à la dernière image fiable.
    let total = set.count;
    let max_hidden = (MAX_HIDDEN_SECONDS * fps_of(&set.timestamps)).ceil() as usize;
    let margin = region_params(set.width, set.height).search_margin;
    let mut poses = vec![pose(set.timestamps[0], &tracker.last())];
    // Poses douteuses en attente : gardées si une image fiable suit avant la fin de la série.
    let mut doubtful = Vec::new();
    // Dernières images (la courante comprise) : de quoi mesurer la caméra depuis la dernière
    // image fiable quand la zone se cache.
    let mut history: Vec<GrayFrame> = vec![first];
    let mut last_reliable = 0usize;
    let mut hiding: Option<Hiding> = None;
    let mut gaps = Vec::new();
    let mut lost = false;
    progress(1.0 / total as f64);
    for index in 1..total {
        let Some(frame) = set.next_frame()? else {
            break;
        };
        let t = set.timestamps[index];
        history.push(frame.clone());
        if history.len() > MAX_DOUBTFUL_RUN + 1 {
            history.remove(0);
        }
        if let Some(h) = hiding.as_mut() {
            if index - h.since > max_hidden {
                lost = true;
                break;
            }
            h.push(t, &frame);
            let radius = (margin + 4.0 * (index - h.since) as f64).min(2.0 * margin);
            if let Some(step) = tracker.reacquire(&frame, h.center(), radius) {
                gaps.push(json!({ "from": set.timestamps[h.since], "to": t }));
                if let Some(h) = hiding.take() {
                    poses.extend(h.finish(step.pose.center));
                }
                poses.push(pose(t, &step));
                last_reliable = index;
            }
        } else {
            let step = tracker.step(&frame);
            match step.confidence {
                Confidence::Reliable => {
                    poses.append(&mut doubtful);
                    poses.push(pose(t, &step));
                    last_reliable = index;
                }
                Confidence::Doubtful if doubtful.len() + 1 < MAX_DOUBTFUL_RUN => {
                    doubtful.push(pose(t, &step));
                }
                _ => {
                    doubtful.clear();
                    // Images depuis la dernière fiable (comprise), toutes dans `history`.
                    let keep = (index - last_reliable + 1).min(history.len());
                    let since = index + 1 - keep;
                    let frames = &history[history.len() - keep..];
                    let times = &set.timestamps[since..=index];
                    hiding = Some(Hiding::start(since, tracker.last_reliable(), frames, times));
                }
            }
        }
        progress((index + 1) as f64 / total as f64);
    }
    // Encore cachée à la fin : le suivi s'arrête à la dernière image fiable.
    if hiding.is_some() {
        lost = true;
    }
    poses.append(&mut doubtful);
    progress(1.0);
    Ok(json!({
        "width": set.width,
        "height": set.height,
        "total": total,
        "lost": lost,
        "rect": { "x": rect.x, "y": rect.y, "w": rect.width, "h": rect.height },
        "poses": poses,
        "gaps": gaps,
    }))
}

/// Images douteuses de suite au-delà desquelles la zone est tenue pour cachée.
const MAX_DOUBTFUL_RUN: usize = 3;
/// Durée maximale d'une occultation : au-delà, le suivi s'arrête à la dernière image fiable.
const MAX_HIDDEN_SECONDS: f64 = 2.0;

/// Zone cachée : elle suit le mouvement de l'image entière (la caméra) depuis sa dernière image
/// fiable, en attendant d'être retrouvée.
struct Hiding {
    /// Index de la dernière image fiable.
    since: usize,
    /// Son résultat.
    from: TrackStep,
    estimator: MotionEstimator,
    /// Mouvement de la caméra depuis l'image `since` jusqu'à la dernière image vue.
    carried: Similarity,
    /// Instant et mouvement cumulé de chaque image cachée.
    steps: Vec<(f64, Similarity)>,
}

impl Hiding {
    /// `frames` et `times` : de l'image `since` (comprise) à l'image courante.
    fn start(since: usize, from: TrackStep, frames: &[GrayFrame], times: &[f64]) -> Hiding {
        let mut hiding = Hiding {
            since,
            from,
            estimator: MotionEstimator::new(MotionParams::default()),
            carried: Similarity::IDENTITY,
            steps: Vec::new(),
        };
        for (i, frame) in frames.iter().enumerate() {
            if i == 0 {
                hiding.estimator.push(frame);
            } else {
                hiding.push(times[i], frame);
            }
        }
        hiding
    }

    /// Image cachée suivante : le mouvement de la caméra s'ajoute (identité si non mesurable).
    fn push(&mut self, t: f64, frame: &GrayFrame) {
        if let Some(motion) = self.estimator.push(frame) {
            self.carried = self.carried.then(&motion.transform);
        }
        self.steps.push((t, self.carried));
    }

    /// Centre de la zone portée par la caméra, dans la dernière image vue.
    fn center(&self) -> Point {
        self.carried.apply(self.from.pose.center)
    }

    /// Zone retrouvée en `found` (dernière image vue) : poses des images cachées d'avant, recalées
    /// pour finir sur elle (l'écart est réparti sur le trou, nul au début, entier à la fin).
    fn finish(self, found: Point) -> Vec<Value> {
        let error = found.minus(self.center());
        let n = self.steps.len();
        let from = self.from;
        self.steps
            .iter()
            .take(n.saturating_sub(1))
            .enumerate()
            .map(|(k, (t, cum))| {
                let c = cum
                    .apply(from.pose.center)
                    .plus(error.scale((k + 1) as f64 / n as f64));
                json!({
                    "t": t,
                    "x": c.x,
                    "y": c.y,
                    "scale": from.pose.scale * cum.scale(),
                    "rotation": from.pose.rotation + cum.angle(),
                    "confidence": "hidden",
                })
            })
            .collect()
    }
}

#[derive(Debug, Deserialize)]
struct StabilizeRequest {
    frames: String,
    /// 0 (léger) à 1 (fort) ; 0,5 par défaut.
    #[serde(default = "half")]
    smoothing: f64,
    /// Zoom maximal pour cacher les bords : 1 = aucun recadrage, 1,5 au plus.
    #[serde(default = "default_zoom")]
    max_zoom: f64,
    /// Caméra fixe, comme sur un pied : tout mouvement est annulé (`smoothing` ignoré).
    #[serde(default)]
    locked: bool,
}

fn half() -> f64 {
    0.5
}

fn default_zoom() -> f64 {
    1.5
}

/// Images par seconde d'un lot d'après ses instants (30 si on ne peut pas le dire).
fn fps_of(timestamps: &[f64]) -> f64 {
    match (timestamps.first(), timestamps.last()) {
        (Some(a), Some(b)) if timestamps.len() > 1 && b > a => {
            (timestamps.len() - 1) as f64 / (b - a)
        }
        _ => 30.0,
    }
}

/// Lissage 0..1 → écart type du lissage gaussien, en images : de 5 à 40 images à 30 im./s,
/// c'est-à-dire de 0,17 s à 1,33 s quel que soit le nombre d'images par seconde du lot.
pub fn smoothing_strength(smoothing: f64, fps: f64) -> f64 {
    let seconds = (5.0 + 35.0 * smoothing.clamp(0.0, 1.0)) / 30.0;
    (seconds * fps).max(0.5)
}

/// Correction en coordonnées CENTRÉES (origine au centre de l'image, pixels du lot) :
/// `p' = scale · R(rotation) · p + (dx, dy)`.
pub fn centered(correction: &Similarity, width: usize, height: usize) -> Similarity {
    let (cx, cy) = (width as f64 / 2.0, height as f64 / 2.0);
    Similarity::translation(cx, cy)
        .then(correction)
        .then(&Similarity::translation(-cx, -cy))
}

/// Mesure le mouvement global image par image, le lisse, et renvoie la correction de chaque image.
fn stabilize_frames(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: StabilizeRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    if !p.smoothing.is_finite() || !p.max_zoom.is_finite() {
        return Err(Failure::new(
            "bad_params",
            "smoothing and max_zoom must be numbers",
        ));
    }
    let mut set = FrameSet::open(work_dir, &p.frames)?;
    let total = set.count;
    let mut estimator = MotionEstimator::new(MotionParams::default());
    let mut motions = Vec::with_capacity(total.saturating_sub(1));
    let mut unreliable = 0usize;
    let mut index = 0usize;
    while let Some(frame) = set.next_frame()? {
        if let Some(motion) = estimator.push(&frame) {
            if !motion.reliable {
                unreliable += 1;
            }
            motions.push(motion.transform);
        }
        index += 1;
        // L'analyse fait l'essentiel du travail : 95 %, le lissage le reste.
        progress(0.95 * index as f64 / total as f64);
    }
    let fps = fps_of(&set.timestamps);
    let settings = StabilizeParams {
        smoothing: if p.locked {
            Smoothing::Locked
        } else {
            Smoothing::Smooth {
                strength: smoothing_strength(p.smoothing, fps),
            }
        },
        max_zoom: p.max_zoom.clamp(1.0, 1.5),
        ..StabilizeParams::default()
    };
    let result = stabilize(&motions, set.width, set.height, &settings);
    let corrections: Vec<Value> = result
        .corrections
        .iter()
        .zip(&set.timestamps)
        .map(|(c, t)| {
            let c = centered(c, set.width, set.height);
            json!({ "t": t, "dx": c.tx, "dy": c.ty, "rotation": c.angle(), "scale": c.scale() })
        })
        .collect();
    progress(1.0);
    Ok(json!({
        "width": set.width,
        "height": set.height,
        "zoom": result.zoom,
        "needed_zoom": result.needed_zoom,
        "zoom_capped": result.zoom_capped,
        "unreliable": unreliable,
        "corrections": corrections,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image::{GrayFrame, Point};
    use crate::synthetic::{Texture, render, render_translated};
    use std::path::PathBuf;

    /// Dossier de travail propre à un test (sous le dossier temporaire du système).
    fn work_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("trackine-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dossier de test");
        dir
    }

    /// Écrit un lot comme le fait Bobine : `frames-1.json` + `frames-1.raw`, 10 im./s.
    fn write_set(dir: &Path, frames: &[GrayFrame]) {
        let mut raw = Vec::new();
        for f in frames {
            raw.extend_from_slice(&f.data);
        }
        std::fs::write(dir.join("frames-1.raw"), raw).expect("raw");
        let header = json!({
            "raw": "frames-1.raw",
            "count": frames.len(),
            "width": frames[0].width,
            "height": frames[0].height,
            "format": "gray",
            "fps": 10,
            "bytes_per_frame": frames[0].width * frames[0].height,
            "timestamps": (0..frames.len()).map(|i| i as f64 / 10.0).collect::<Vec<_>>(),
        });
        std::fs::write(dir.join("frames-1.json"), header.to_string()).expect("json");
    }

    /// Envoie une requête et rend (lignes de progression, réponse).
    fn send(dir: &Path, request: Value) -> (Vec<Value>, Value) {
        let mut lines = Vec::new();
        handle_line(dir, &request.to_string(), &mut |v| lines.push(v));
        let reply = lines.pop().expect("une réponse");
        (lines, reply)
    }

    #[test]
    fn ping_answers_pong() {
        let dir = work_dir("ping");
        let (_, reply) = send(&dir, json!({ "id": 1, "method": "ping" }));
        assert_eq!(reply, json!({ "id": 1, "result": "pong" }));
    }

    #[test]
    fn an_unknown_method_is_an_error_with_the_same_id() {
        let dir = work_dir("unknown");
        let (_, reply) = send(&dir, json!({ "id": "a", "method": "fly" }));
        assert_eq!(reply["id"], "a");
        assert_eq!(reply["error"]["code"], "unknown_method");
    }

    #[test]
    fn an_unreadable_line_gets_no_answer() {
        let dir = work_dir("garbage");
        let mut lines = Vec::new();
        handle_line(&dir, "pas du json", &mut |v| lines.push(v));
        handle_line(&dir, "{\"method\":\"ping\"}", &mut |v| lines.push(v));
        assert!(lines.is_empty());
    }

    #[test]
    fn frames_outside_the_work_folder_are_refused() {
        let dir = work_dir("escape");
        for path in ["../frames-1.json", "/etc/hosts"] {
            let (_, reply) = send(
                &dir,
                json!({ "id": 2, "method": "stabilize", "params": { "frames": path } }),
            );
            assert_eq!(reply["error"]["code"], "bad_path", "{path}");
        }
    }

    #[test]
    fn a_region_moving_steadily_is_followed_frame_by_frame_with_progress() {
        let dir = work_dir("track");
        let tex = Texture::new(5);
        let frames: Vec<GrayFrame> = (0..12)
            .map(|k| render_translated(&tex, 160, 120, 1.5 * k as f64, 0.5 * k as f64))
            .collect();
        write_set(&dir, &frames);
        let (progress, reply) = send(
            &dir,
            json!({ "id": 3, "method": "track_region", "params": {
                "frames": "frames-1.json", "rect": { "x": 50, "y": 40, "w": 40, "h": 30 } } }),
        );
        let result = &reply["result"];
        assert_eq!(result["lost"], false);
        let poses = result["poses"].as_array().expect("poses");
        assert_eq!(poses.len(), 12);
        for (k, pose) in poses.iter().enumerate() {
            let x = pose["x"].as_f64().expect("x");
            let y = pose["y"].as_f64().expect("y");
            assert!((x - (70.0 + 1.5 * k as f64)).abs() < 0.1, "x {k}: {x}");
            assert!((y - (55.0 + 0.5 * k as f64)).abs() < 0.1, "y {k}: {y}");
            assert!((pose["t"].as_f64().expect("t") - k as f64 / 10.0).abs() < 1e-9);
        }
        assert!(!progress.is_empty());
        assert_eq!(
            progress.last().expect("progression")["progress"]["value"],
            1.0
        );
        assert!(progress.iter().all(|p| p["progress"]["id"] == 3));
    }

    #[test]
    fn tracking_stops_where_the_region_is_lost() {
        let dir = work_dir("lost");
        let tex = Texture::new(9);
        let other = Texture::new(77);
        // Cinq images du même décor, puis un tout autre décor : le suivi s'arrête là.
        let frames: Vec<GrayFrame> = (0..10)
            .map(|k| {
                let t = if k < 5 { &tex } else { &other };
                render_translated(t, 160, 120, k as f64, 0.0)
            })
            .collect();
        write_set(&dir, &frames);
        let (_, reply) = send(
            &dir,
            json!({ "id": 4, "method": "track_region", "params": {
                "frames": "frames-1.json", "rect": { "x": 60, "y": 40, "w": 40, "h": 30 } } }),
        );
        assert_eq!(reply["result"]["lost"], true);
        assert_eq!(reply["result"]["poses"].as_array().expect("poses").len(), 5);
    }

    #[test]
    fn a_region_hidden_by_a_passer_by_is_followed_through_the_gap() {
        let dir = work_dir("hidden");
        let tex = Texture::new(13);
        let (w, h) = (200usize, 150usize);
        let shift = |k: usize| (2.0 * k as f64, 0.6 * k as f64);
        // Une barre sombre cache toute la zone des images 5 à 8 ; le décor reste visible à côté.
        let frames: Vec<GrayFrame> = (0..14)
            .map(|k| {
                let (dx, dy) = shift(k);
                GrayFrame::from_fn(w, h, |x, y| {
                    if (5..=8).contains(&k) && (60.0..130.0).contains(&x) {
                        0.1
                    } else {
                        tex.value(x - dx, y - dy)
                    }
                })
            })
            .collect();
        write_set(&dir, &frames);
        let (_, reply) = send(
            &dir,
            json!({ "id": 7, "method": "track_region", "params": {
                "frames": "frames-1.json", "rect": { "x": 70, "y": 50, "w": 40, "h": 30 } } }),
        );
        let result = &reply["result"];
        assert_eq!(result["lost"], false, "{result}");
        let poses = result["poses"].as_array().expect("poses");
        assert_eq!(poses.len(), 14, "une pose par image, trou compris");
        assert_eq!(result["gaps"].as_array().expect("gaps").len(), 1);
        for (k, pose) in poses.iter().enumerate() {
            let (dx, dy) = shift(k);
            let x = pose["x"].as_f64().expect("x");
            let y = pose["y"].as_f64().expect("y");
            let hidden = pose["confidence"] == "hidden";
            // Pendant le trou, la zone suit le décor encore visible ; hors du trou, la mesure.
            let tolerance = if hidden { 2.0 } else { 0.2 };
            let error = (x - (90.0 + dx)).hypot(y - (65.0 + dy));
            assert!(error < tolerance, "image {k} : écart {error}, {pose}");
            assert_eq!(hidden, (5..=8).contains(&k), "image {k} : {pose}");
        }
    }

    #[test]
    fn a_uniform_region_is_refused_with_a_clear_code() {
        let dir = work_dir("uniform");
        let flat = GrayFrame::from_fn(96, 96, |_, _| 0.4);
        write_set(&dir, &[flat.clone(), flat]);
        let (_, reply) = send(
            &dir,
            json!({ "id": 5, "method": "track_region", "params": {
                "frames": "frames-1.json", "rect": { "x": 20, "y": 20, "w": 40, "h": 40 } } }),
        );
        assert_eq!(reply["error"]["code"], "too_uniform");
    }

    #[test]
    fn stabilizing_a_shaky_shot_brings_every_frame_back_onto_the_first() {
        let dir = work_dir("stabilize");
        let tex = Texture::new(31);
        let (w, h) = (192usize, 144usize);
        // Tremblement : petites translations et rotations autour d'une caméra immobile.
        let shakes = [
            (0.0, 0.0, 0.0),
            (3.0, -2.0, 0.01),
            (-2.5, 1.5, -0.008),
            (1.0, 2.5, 0.006),
            (-3.0, -1.0, -0.004),
            (2.0, 1.0, 0.009),
            (0.5, -2.5, -0.01),
            (-1.5, 2.0, 0.003),
        ];
        let c = Point::new(w as f64 / 2.0, h as f64 / 2.0);
        let frames: Vec<GrayFrame> = shakes
            .iter()
            .map(|&(dx, dy, angle)| {
                // Pixel de l'image → point du décor : inverse du tremblement autour du centre.
                let shake = Similarity::about(c, 1.0, angle, dx, dy);
                let back = shake.inverse();
                render(&tex, w, h, |p| back.apply(p))
            })
            .collect();
        write_set(&dir, &frames);
        let (_, reply) = send(
            &dir,
            json!({ "id": 6, "method": "stabilize", "params": {
                "frames": "frames-1.json", "smoothing": 1.0, "max_zoom": 1.5 } }),
        );
        let result = &reply["result"];
        let corrections = result["corrections"].as_array().expect("corrections");
        assert_eq!(corrections.len(), shakes.len());
        let zoom = result["zoom"].as_f64().expect("zoom");
        assert!(zoom > 1.0 && zoom < 1.2, "zoom {zoom}");
        // Un point du décor, vu dans chaque image puis corrigé, doit rester presque immobile.
        let scene = Point::new(20.0, -15.0);
        let placed: Vec<Point> = shakes
            .iter()
            .zip(corrections)
            .map(|(&(dx, dy, angle), corr)| {
                let seen = Similarity::from_parts(1.0, angle, dx, dy).apply(scene);
                let fix = Similarity::from_parts(
                    corr["scale"].as_f64().expect("scale"),
                    corr["rotation"].as_f64().expect("rotation"),
                    corr["dx"].as_f64().expect("dx"),
                    corr["dy"].as_f64().expect("dy"),
                );
                fix.apply(seen)
            })
            .collect();
        // Le plan garde son mouvement voulu (lent) mais perd le tremblement : l'énergie des
        // différences secondes (à-coups d'une image à l'autre) chute.
        let jitter = |points: &[Point]| -> f64 {
            points
                .windows(3)
                .map(|w| {
                    let ddx = w[2].x - 2.0 * w[1].x + w[0].x;
                    let ddy = w[2].y - 2.0 * w[1].y + w[0].y;
                    ddx * ddx + ddy * ddy
                })
                .sum()
        };
        let seen: Vec<Point> = shakes
            .iter()
            .map(|&(dx, dy, a)| Similarity::from_parts(1.0, a, dx, dy).apply(scene))
            .collect();
        let (before, after) = (jitter(&seen), jitter(&placed));
        assert!(
            after < before / 50.0,
            "à-coups {after} (sans correction {before})"
        );
    }

    #[test]
    fn a_locked_shot_holds_the_scene_still_like_a_tripod() {
        let dir = work_dir("locked");
        let tex = Texture::new(37);
        let (w, h) = (192usize, 144usize);
        // Une caméra qui dérive (panoramique) en tremblant : la caméra fixe annule les deux.
        let moves: Vec<(f64, f64)> = (0..10)
            .map(|k| {
                (
                    1.5 * k as f64 + [0.0, 2.0, -1.5][k % 3],
                    [0.0, -1.0, 1.5][k % 3],
                )
            })
            .collect();
        let frames: Vec<GrayFrame> = moves
            .iter()
            .map(|&(dx, dy)| render_translated(&tex, w, h, dx, dy))
            .collect();
        write_set(&dir, &frames);
        let (_, reply) = send(
            &dir,
            json!({ "id": 8, "method": "stabilize", "params": {
                "frames": "frames-1.json", "locked": true, "max_zoom": 1.5 } }),
        );
        let corrections = reply["result"]["corrections"]
            .as_array()
            .expect("corrections");
        let placed: Vec<Point> = moves
            .iter()
            .zip(corrections)
            .map(|(&(dx, dy), corr)| {
                let fix = Similarity::from_parts(
                    corr["scale"].as_f64().expect("scale"),
                    corr["rotation"].as_f64().expect("rotation"),
                    corr["dx"].as_f64().expect("dx"),
                    corr["dy"].as_f64().expect("dy"),
                );
                // Le point du décor au centre de la première image, vu dans l'image k
                // (coordonnées centrées, comme les corrections).
                fix.apply(Point::new(dx, dy))
            })
            .collect();
        for p in &placed {
            assert!(p.distance(placed[0]) < 0.2, "{p:?} contre {:?}", placed[0]);
        }
    }

    #[test]
    fn the_search_margin_grows_with_the_frame_size() {
        assert_eq!(region_params(640, 360).search_margin, 96.0);
        assert_eq!(region_params(160, 120).search_margin, 48.0);
    }

    #[test]
    fn smoothing_is_set_in_seconds_whatever_the_frame_rate() {
        assert!((smoothing_strength(0.0, 30.0) - 5.0).abs() < 1e-9);
        assert!((smoothing_strength(1.0, 30.0) - 40.0).abs() < 1e-9);
        assert!((smoothing_strength(1.0, 15.0) - 20.0).abs() < 1e-9);
    }
}
