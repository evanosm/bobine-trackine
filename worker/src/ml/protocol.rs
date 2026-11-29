//! Méthodes du protocole pour l'IA locale (docs/ia.md) :
//! - `ml_status` → ressources présentes (ONNX Runtime, poids de chaque modèle) ;
//! - `ml_mask_track` `{frames, outline | box, session?, points?}` → un tracé par image (EdgeTAM).
//!
//! L'état d'un suivi (mémoire d'EdgeTAM) reste dans le processus entre deux appels : un long
//! plan se suit lot après lot (`session` identique, images qui reprennent après la dernière
//! suivie). Bobine arrête le programme après 60 s sans appel : la session est alors perdue et le
//! plugin repart du dernier tracé (`outline`), réponse `resumed: false`.

use super::contour::{PathPoint, fit_path, largest_region, outer_boundary, signed_area};
use super::edgetam::{self, EdgeTam, FrameMask, IMAGE, Track};
use super::raster::fill_polygon;
use super::resample::bilinear;
use super::rgba::RgbaFrames;
use super::runtime::{RESOURCES_ENV, Runtime, resources_dir, runtime_path};
use crate::frames::Failure;
use crate::image::Point;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Mutex;

/// Ce qui vit d'un appel à l'autre : les modèles ouverts, le suivi en cours (ONNX Runtime :
/// `Runtime::shared`).
struct State {
    edgetam: Option<EdgeTam>,
    mask: Option<MaskSession>,
}

struct MaskSession {
    id: String,
    track: Track,
    points: usize,
    clockwise: bool,
    anchor: Option<Point>,
    last_area: Option<f64>,
}

// `Mutex::new` est `const` : l'état se crée sans initialisation paresseuse.
static STATE: Mutex<State> = Mutex::new(State {
    edgetam: None,
    mask: None,
});

fn bad_params(error: serde_json::Error) -> Failure {
    Failure::new("bad_params", error.to_string())
}

/// Ressources présentes, sans rien charger.
pub fn ml_status(work_dir: &Path) -> Result<Value, Failure> {
    let resources = resources_dir(work_dir);
    Ok(json!({
        "resources": if std::env::var_os(RESOURCES_ENV).is_some() { "bobine" } else { "work" },
        "runtime": runtime_path(&resources).is_file(),
        "models": {
            "edgetam": edgetam::available(&resources),
            "xfeat": super::xfeat::available(&resources),
        },
    }))
}

#[derive(Deserialize)]
struct XY {
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
struct BoxParams {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Deserialize)]
struct MaskParams {
    frames: String,
    #[serde(default)]
    outline: Option<Vec<XY>>,
    #[serde(rename = "box", default)]
    bbox: Option<BoxParams>,
    #[serde(default)]
    session: Option<String>,
    #[serde(default)]
    points: Option<usize>,
    /// La première image du lot est la dernière de l'appel précédent (voir plus bas).
    #[serde(default)]
    overlap: bool,
}

/// Nombre de sommets du tracé rendu, par défaut et bornes.
const DEFAULT_POINTS: usize = 32;
const MIN_POINTS: usize = 4;
const MAX_POINTS: usize = 128;
/// Sous cette IoU estimée, une image est douteuse.
const DOUBTFUL_IOU: f32 = 0.5;
/// Une aire qui change de plus de ce facteur d'une image à l'autre est douteuse.
const AREA_JUMP: f64 = 2.0;

pub fn ml_mask_track(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: MaskParams = serde_json::from_value(params.clone()).map_err(bad_params)?;
    let points = p
        .points
        .unwrap_or(DEFAULT_POINTS)
        .clamp(MIN_POINTS, MAX_POINTS);
    let mut set = RgbaFrames::open(work_dir, &p.frames)?;
    let (w, h) = (set.width, set.height);
    let resources = resources_dir(work_dir);

    // Un appel qui a paniqué laisse le verrou « empoisonné » : on reprend l'état tel quel.
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let state = &mut *guard;
    if state.edgetam.is_none() {
        state.edgetam = Some(EdgeTam::load(Runtime::shared(&resources)?, &resources)?);
    }
    let model = state
        .edgetam
        .as_mut()
        .ok_or_else(|| Failure::new("ml_model", "not loaded"))?;

    let resumable = match (&p.session, &state.mask) {
        (Some(id), Some(s)) => s.id == *id,
        _ => false,
    };
    let mut out = Vec::with_capacity(set.count);
    let mut session = if resumable {
        state
            .mask
            .take()
            .ok_or_else(|| Failure::new("ml_model", "no session"))?
    } else {
        // Départ : la première image du lot porte le tracé ou la boîte.
        let first = set
            .next_frame()?
            .ok_or_else(|| Failure::new("bad_header", "no frames"))?;
        let image = edgetam::preprocess(&first, w, h);
        let (track, frame, clockwise) = if let Some(outline) = &p.outline {
            let pts: Vec<Point> = outline.iter().map(|q| Point::new(q.x, q.y)).collect();
            if pts.len() < 3 || pts.iter().any(|q| !q.x.is_finite() || !q.y.is_finite()) {
                return Err(Failure::new(
                    "bad_params",
                    "outline needs 3 finite points or more",
                ));
            }
            let mask = fill_polygon(&pts, w as f64, h as f64, IMAGE, IMAGE);
            if mask.iter().all(|m| *m == 0) {
                return Err(Failure::new("bad_region", "the outline covers no pixel"));
            }
            let (track, frame) = model.start_with_mask(image, &mask)?;
            (track, frame, signed_area(&pts) >= 0.0)
        } else if let Some(b) = &p.bbox {
            if ![b.x, b.y, b.w, b.h].iter().all(|v| v.is_finite()) || b.w < 2.0 || b.h < 2.0 {
                return Err(Failure::new(
                    "bad_params",
                    "box must be finite, 2 px or more",
                ));
            }
            let (sx, sy) = (IMAGE as f64 / w as f64, IMAGE as f64 / h as f64);
            let bbox = [
                (b.x * sx) as f32,
                (b.y * sy) as f32,
                ((b.x + b.w) * sx) as f32,
                ((b.y + b.h) * sy) as f32,
            ];
            let (track, frame) = model.start_with_box(image, bbox)?;
            (track, frame, true)
        } else {
            return Err(Failure::new(
                "bad_params",
                "outline or box is required to start",
            ));
        };
        let mut s = MaskSession {
            id: p.session.clone().unwrap_or_default(),
            track,
            points,
            clockwise,
            anchor: p
                .outline
                .as_ref()
                .and_then(|o| o.first())
                .map(|q| Point::new(q.x, q.y)),
            last_area: None,
        };
        out.push(frame_json(set.timestamps[0], &frame, &mut s, w, h, true));
        progress(1.0 / set.count as f64);
        s
    };
    session.points = points;
    // Lots qui se recouvrent d'une image (la dernière suivie, qui porte aussi le tracé de repli) :
    // en reprise, elle est déjà dans la mémoire, on la saute.
    if resumable && p.overlap {
        set.next_frame()?;
        out.push(Value::Null);
    }
    let start_index = out.len();
    for index in start_index..set.count {
        let Some(rgba) = set.next_frame()? else {
            break;
        };
        let frame = model.step(&mut session.track, edgetam::preprocess(&rgba, w, h))?;
        out.push(frame_json(
            set.timestamps[index],
            &frame,
            &mut session,
            w,
            h,
            false,
        ));
        progress((index + 1) as f64 / set.count as f64);
    }
    let id = session.id.clone();
    state.mask = Some(session);
    out.retain(|f| !f.is_null());
    Ok(json!({
        "session": id,
        "resumed": resumable,
        "width": w,
        "height": h,
        "points": points,
        "frames": out,
    }))
}

/// Une image du résultat : le tracé (repère du lot, origine au coin) ou `null` si l'objet est perdu.
fn frame_json(
    t: f64,
    frame: &FrameMask,
    s: &mut MaskSession,
    w: usize,
    h: usize,
    start: bool,
) -> Value {
    let path = if frame.visible() {
        path_of(frame, s, w, h)
    } else {
        None
    };
    let Some((path, area)) = path else {
        return json!({ "t": t, "path": null, "area": 0.0, "iou": frame.iou, "score": frame.score,
                       "confidence": 0.0, "state": "lost" });
    };
    let jump = s
        .last_area
        .map(|a| area / a > AREA_JUMP || a / area > AREA_JUMP)
        .unwrap_or(false);
    s.last_area = Some(area);
    s.anchor = path.first().map(|q| q.position);
    let state = if start {
        "set"
    } else if frame.iou < DOUBTFUL_IOU || jump {
        "doubtful"
    } else {
        "reliable"
    };
    let points: Vec<Value> = path
        .iter()
        .map(|q| {
            // Au centième de pixel : la réponse reste sous le plafond de 1 Mo de Bobine.
            json!({
                "x": cent(q.position.x), "y": cent(q.position.y),
                "ix": cent(q.in_handle.x), "iy": cent(q.in_handle.y),
                "ox": cent(q.out_handle.x), "oy": cent(q.out_handle.y),
            })
        })
        .collect();
    json!({
        "t": t,
        "path": points,
        "area": area / (w * h) as f64,
        "iou": frame.iou,
        "score": frame.score,
        "confidence": if start { 1.0 } else { f64::from(frame.iou.clamp(0.0, 1.0)) },
        "state": state,
    })
}

fn cent(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Masque 256² → taille du lot (comme `video_res_masks` du prédicteur) → bord → tracé.
fn path_of(
    frame: &FrameMask,
    s: &MaskSession,
    w: usize,
    h: usize,
) -> Option<(Vec<PathPoint>, f64)> {
    let logits = bilinear(&frame.logits, w, h);
    let (region, area) = largest_region(&logits.data, w, h);
    if area == 0 {
        return None;
    }
    let contour = outer_boundary(&logits.data, &region, w, h);
    let path = fit_path(&contour, s.points, s.anchor, s.clockwise);
    if path.len() < 3 {
        return None;
    }
    Some((path, area as f64))
}
