//! Méthodes du stabilisateur complet (protocole 1, voir `crate::protocol`) :
//!
//! - `stab_analyze` `{frames, key, detailed?}` : pistes sur tout le clip (lot en gris), gardées
//!   sous `key` dans le dossier de travail ;
//! - `stab_points` `{key, t}` : les points suivis à l'instant `t` (affichés dans le panneau) ;
//! - `stab_solve` `{key, settings}` : lissage et cadrage, sans relire les images ; corrections
//!   par image si le résultat s'écrit en images clés ;
//! - `stab_estimate` `{key, settings, width, height}` : durée de rendu d'une image, mesurée ;
//! - `stab_render` `{key, settings, frames, from, to, offset, rate, progress?}` : rend les images
//!   du lot (en couleur) dont l'instant est dans `[from, to)` et renvoie le fichier pour
//!   `media.encode.append`.
//!
//! Sans analyse gardée sous `key` (dossier vidé, autre session), l'erreur est `no_analysis` :
//! le plugin relance l'analyse.

use super::analysis::{self, Analysis};
use super::plan::{self, Plan, Settings};
use super::render::{ColorLot, output_size, render_frame, render_lot};
use crate::frames::{Failure, FrameSet};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex};

/// Dernière analyse lue et dernier plan construit : changer un réglage ne refait que le plan,
/// rendre un lot ne refait rien. `Arc` : partagé sans copie entre le cache et l'appel en cours.
struct Cache {
    key: String,
    analysis: Arc<Analysis>,
    plan: Option<Arc<Plan>>,
}

// `Mutex` dans une `static` : le programme garde ce cache d'un appel à l'autre.
static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

fn bad_params(e: serde_json::Error) -> Failure {
    Failure::new("bad_params", e.to_string())
}

fn check_key(key: &str) -> Result<(), Failure> {
    if key.is_empty() || key.len() > 2048 {
        return Err(Failure::new("bad_params", "key must be 1 to 2048 bytes"));
    }
    Ok(())
}

/// L'analyse gardée sous `key` (cache, sinon disque).
fn analysis_of(work_dir: &Path, key: &str) -> Result<Arc<Analysis>, Failure> {
    check_key(key)?;
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = cache.as_ref().filter(|c| c.key == key) {
        return Ok(c.analysis.clone());
    }
    let a = Arc::new(analysis::load(work_dir, key).ok_or_else(|| {
        Failure::new("no_analysis", "no stabilization analysis kept for this key")
    })?);
    *cache = Some(Cache {
        key: key.to_string(),
        analysis: a.clone(),
        plan: None,
    });
    Ok(a)
}

/// Le plan pour ces réglages (refait seulement s'ils ont changé).
fn plan_of(
    work_dir: &Path,
    key: &str,
    settings: Settings,
    progress: &mut dyn FnMut(f64),
) -> Result<Arc<Plan>, Failure> {
    let analysis = analysis_of(work_dir, key)?;
    let settings = settings.checked();
    {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(p) = cache
            .as_ref()
            .filter(|c| c.key == key)
            .and_then(|c| c.plan.as_ref())
            .filter(|p| p.settings == settings)
        {
            return Ok(p.clone());
        }
    }
    let built = Arc::new(plan::build(&analysis, &settings, progress));
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = cache.as_mut().filter(|c| c.key == key) {
        c.plan = Some(built.clone());
    }
    Ok(built)
}

#[derive(Deserialize)]
struct AnalyzeRequest {
    frames: String,
    key: String,
    #[serde(default)]
    detailed: bool,
}

pub fn stab_analyze(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: AnalyzeRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    check_key(&p.key)?;
    let mut set = FrameSet::open(work_dir, &p.frames)?;
    if set.count < 2 {
        return Err(Failure::new("too_short", "at least two frames are needed"));
    }
    let a = analysis::analyze(&mut set, p.detailed, &mut |v| progress(0.98 * v))?;
    analysis::save(work_dir, &p.key, &a)?;
    let summary = json!({
        "frames": a.frame_count(),
        "width": a.width,
        "height": a.height,
        "tracks": a.tracks.len(),
    });
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some(Cache {
        key: p.key,
        analysis: Arc::new(a),
        plan: None,
    });
    progress(1.0);
    Ok(summary)
}

#[derive(Deserialize)]
struct PointsRequest {
    key: String,
    /// Instant (secondes depuis le début du clip).
    t: f64,
}

/// Points suivis à l'image analysée la plus proche de `t`, en coordonnées 0 à 1 de l'image.
pub fn stab_points(work_dir: &Path, params: &Value) -> Result<Value, Failure> {
    let p: PointsRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    let a = match analysis_of(work_dir, &p.key) {
        Ok(a) => a,
        Err(f) if f.code == "no_analysis" => return Ok(json!({ "analyzed": false })),
        Err(f) => return Err(f),
    };
    let frame = a
        .timestamps
        .iter()
        .enumerate()
        .min_by(|x, y| (x.1 - p.t).abs().total_cmp(&(y.1 - p.t).abs()))
        .map_or(0, |(i, _)| i);
    let (w, h) = (a.width as f64, a.height as f64);
    let points: Vec<Value> = a
        .points_at(frame)
        .iter()
        .map(|(id, at, agrees)| {
            json!({
                "id": id,
                "x": (at.x + 0.5) / w,
                "y": (at.y + 0.5) / h,
                "agrees": agrees,
            })
        })
        .collect();
    Ok(json!({
        "analyzed": true,
        "t": a.timestamps[frame],
        "tracks": a.tracks.len(),
        "points": points,
    }))
}

#[derive(Deserialize)]
struct SolveRequest {
    key: String,
    settings: Settings,
}

pub fn stab_solve(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: SolveRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    let plan = plan_of(work_dir, &p.key, p.settings, progress)?;
    let half = plan.width as f64 / 2.0;
    let keyframes = plan.settings.keyframes();
    // Corrections en pixels des images analysées, origine au centre (comme `stabilize`).
    let corrections: Vec<Value> = if keyframes {
        plan.similarities
            .iter()
            .zip(&plan.frames)
            .map(|(s, f)| {
                json!({
                    "t": f.t,
                    "dx": s.tx * half,
                    "dy": s.ty * half,
                    "rotation": s.angle(),
                    "scale": s.scale(),
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    progress(1.0);
    Ok(json!({
        "width": plan.width,
        "height": plan.height,
        "keyframes": keyframes,
        "corrections": corrections,
        "zoom": plan.zoom,
        "needed_zoom": plan.needed_zoom,
        "zoom_capped": plan.zoom_capped,
        "unreliable": plan.unreliable,
        "readout": plan.readout,
        "cropped": plan.cropped(),
        "uncovered": plan.uncovered(),
    }))
}

#[derive(Deserialize)]
struct EstimateRequest {
    key: String,
    settings: Settings,
    width: usize,
    height: usize,
}

/// Durée de rendu d'une image de `width × height`, mesurée sur des images de bruit.
pub fn stab_estimate(work_dir: &Path, params: &Value) -> Result<Value, Failure> {
    let p: EstimateRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    if !(16..=4096).contains(&p.width) || !(16..=4096).contains(&p.height) {
        return Err(Failure::new("bad_params", "size out of range"));
    }
    let plan = plan_of(work_dir, &p.key, p.settings, &mut |_| ())?;
    let n = 1 + 2 * plan.settings.synth_range.min(3);
    let mut seed: u32 = 0x9E37_79B9;
    let frames: Vec<Vec<u8>> = (0..n)
        .map(|_| {
            (0..p.width * p.height * 4)
                .map(|_| {
                    // Petit générateur congruentiel : du bruit, rien de plus.
                    seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    (seed >> 24) as u8
                })
                .collect()
        })
        .collect();
    let mid = plan.frames.len() / 2;
    let t0 = plan.frames[mid].t;
    let lot = ColorLot {
        width: p.width,
        height: p.height,
        timestamps: (0..n).map(|i| t0 + i as f64 / 30.0).collect(),
        frames,
    };
    let (ow, oh) = output_size(p.width, p.height);
    let start = std::time::Instant::now();
    let runs = 2;
    for _ in 0..runs {
        let _ = render_frame(&plan, &lot, &lot.timestamps, n / 2, ow, oh);
    }
    Ok(json!({ "seconds_per_frame": start.elapsed().as_secs_f64() / runs as f64 }))
}

#[derive(Deserialize)]
struct RenderRequest {
    key: String,
    settings: Settings,
    frames: String,
    /// Images rendues : celles du lot dont l'instant (temps du média) est dans `[from, to)` ; les
    /// autres servent de voisines aux bords synthétisés.
    from: f64,
    to: f64,
    /// Instant du média où commence le clip (secondes) et vitesse du clip : instant du clip =
    /// (instant du média − offset) / rate.
    offset: f64,
    #[serde(default = "one")]
    rate: f64,
    /// Part de la tâche entière que couvre cet appel : `[début, longueur]` (0 à 1).
    #[serde(default)]
    progress: Option<[f64; 2]>,
}

fn one() -> f64 {
    1.0
}

/// Numéro du prochain fichier rendu (noms uniques dans le dossier de travail).
static RENDERED: Mutex<u64> = Mutex::new(0);

pub fn stab_render(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: RenderRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    if !p.offset.is_finite() || !p.rate.is_finite() || p.rate <= 0.0 {
        return Err(Failure::new(
            "bad_params",
            "offset and rate must be numbers",
        ));
    }
    let plan = plan_of(work_dir, &p.key, p.settings, &mut |_| ())?;
    let lot = ColorLot::open(work_dir, &p.frames)?;
    let first = lot.timestamps.partition_point(|t| *t < p.from);
    let end = lot.timestamps.partition_point(|t| *t < p.to).max(first);
    let name = {
        let mut n = RENDERED.lock().unwrap_or_else(|e| e.into_inner());
        *n += 1;
        format!("stab-render-{}-{}.raw", std::process::id(), *n)
    };
    let [base, span] = p.progress.unwrap_or([0.0, 1.0]);
    let to_clip = |t: f64| (t - p.offset) / p.rate;
    let (count, width, height) = render_lot(
        &plan,
        &lot,
        first,
        end - first,
        &to_clip,
        &work_dir.join(&name),
        &mut |v| progress(base + span * v),
    )?;
    let time = |i: usize| (i < end).then(|| lot.timestamps[i]);
    Ok(json!({
        "raw": name,
        "count": count,
        "width": width,
        "height": height,
        "first_time": time(first),
        "last_time": end.checked_sub(1).filter(|&i| i >= first).and_then(time),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image::{GrayFrame, Point};
    use crate::protocol::handle_line;
    use crate::synthetic::{Texture, render};
    use std::path::PathBuf;

    fn work_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("trackine-stabp-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dossier");
        dir
    }

    fn send(dir: &Path, request: Value) -> Value {
        let mut last = Value::Null;
        handle_line(dir, &request.to_string(), &mut |v| last = v);
        last
    }

    /// Lot en gris d'un plan qui tremble, et le même en couleur.
    fn write_lots(dir: &Path, n: usize) {
        let tex = Texture::new(5);
        let (w, h) = (192, 108);
        let frames: Vec<GrayFrame> = (0..n)
            .map(|k| {
                let t = k as f64;
                let (dx, dy) = (3.0 * (t * 1.3).sin() + 0.4 * t, 2.0 * (t * 0.8).cos());
                render(&tex, w, h, move |p: Point| Point::new(p.x - dx, p.y - dy))
            })
            .collect();
        let gray: Vec<u8> = frames.iter().flat_map(|f| f.data.clone()).collect();
        let rgba: Vec<u8> = gray
            .iter()
            .flat_map(|&g| [g, g / 2, 255 - g, 255])
            .collect();
        std::fs::write(dir.join("gray.raw"), gray).expect("gris");
        std::fs::write(dir.join("rgba.raw"), rgba).expect("couleur");
        let times: Vec<f64> = (0..n).map(|k| k as f64 / 30.0).collect();
        for (name, format) in [("gray", "gray"), ("rgba", "rgba")] {
            let header = json!({ "raw": format!("{name}.raw"), "count": n, "width": w,
                "height": h, "format": format, "timestamps": times });
            std::fs::write(dir.join(format!("{name}.json")), header.to_string()).expect("en-tête");
        }
    }

    fn settings(method: &str, framing: &str) -> Value {
        json!({ "method": method, "framing": framing, "smoothing": 0.5 })
    }

    #[test]
    fn analysis_is_kept_and_settings_change_without_reanalysis() {
        let dir = work_dir("solve");
        write_lots(&dir, 24);
        let reply = send(
            &dir,
            json!({ "id": 1, "method": "stab_analyze",
            "params": { "frames": "gray.json", "key": "clip-a" } }),
        );
        assert!(
            reply["result"]["tracks"].as_u64().unwrap_or(0) > 50,
            "{reply}"
        );
        // Les images peuvent disparaître : la suite ne les relit pas.
        let _ = std::fs::remove_file(dir.join("gray.raw"));
        for method in ["position", "similarity", "perspective", "mesh"] {
            let reply = send(
                &dir,
                json!({ "id": 2, "method": "stab_solve",
                "params": { "key": "clip-a", "settings": settings(method, "auto") } }),
            );
            let r = &reply["result"];
            assert_eq!(
                r["keyframes"],
                json!(method == "position" || method == "similarity")
            );
            assert!(r["zoom"].as_f64().unwrap_or(0.0) >= 1.0, "{reply}");
        }
        let points = send(
            &dir,
            json!({ "id": 3, "method": "stab_points",
            "params": { "key": "clip-a", "t": 0.2 } }),
        );
        assert_eq!(points["result"]["analyzed"], json!(true));
        assert!(
            !points["result"]["points"]
                .as_array()
                .is_none_or(|p| p.is_empty())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unknown_key_asks_for_a_new_analysis() {
        let dir = work_dir("unknown");
        let reply = send(
            &dir,
            json!({ "id": 1, "method": "stab_solve",
            "params": { "key": "nothing", "settings": settings("mesh", "auto") } }),
        );
        assert_eq!(reply["error"]["code"], "no_analysis");
        let points = send(
            &dir,
            json!({ "id": 2, "method": "stab_points",
            "params": { "key": "nothing", "t": 0 } }),
        );
        assert_eq!(points["result"]["analyzed"], json!(false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_render_writes_colour_frames_for_the_encoder() {
        let dir = work_dir("render");
        write_lots(&dir, 16);
        send(
            &dir,
            json!({ "id": 1, "method": "stab_analyze",
            "params": { "frames": "gray.json", "key": "clip-r" } }),
        );
        let estimate = send(
            &dir,
            json!({ "id": 2, "method": "stab_estimate",
            "params": { "key": "clip-r", "settings": settings("perspective", "synthesize"),
                "width": 192, "height": 108 } }),
        );
        assert!(
            estimate["result"]["seconds_per_frame"]
                .as_f64()
                .unwrap_or(-1.0)
                >= 0.0
        );
        let reply = send(
            &dir,
            json!({ "id": 3, "method": "stab_render",
            "params": { "key": "clip-r", "settings": settings("perspective", "synthesize"),
                "frames": "rgba.json", "from": 0.05, "to": 0.21, "offset": 0.0 } }),
        );
        let r = &reply["result"];
        assert_eq!(r["count"], 5, "{reply}");
        let raw = r["raw"].as_str().expect("fichier");
        let bytes = std::fs::read(dir.join(raw)).expect("rendu");
        assert_eq!(bytes.len(), 5 * 192 * 108 * 4);
        // En couleur : les canaux diffèrent (le gris donnerait trois fois la même valeur).
        let colourful = bytes.chunks(4).filter(|p| p[0] != p[2]).count();
        assert!(colourful > bytes.len() / 8, "{colourful}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_gray_lot_is_refused_for_rendering() {
        let dir = work_dir("gray");
        write_lots(&dir, 12);
        send(
            &dir,
            json!({ "id": 1, "method": "stab_analyze",
            "params": { "frames": "gray.json", "key": "clip-g" } }),
        );
        let reply = send(
            &dir,
            json!({ "id": 2, "method": "stab_render",
            "params": { "key": "clip-g", "settings": settings("mesh", "auto"),
                "frames": "gray.json", "from": 0.0, "to": 0.1, "offset": 0.0 } }),
        );
        assert_eq!(reply["error"]["code"], "bad_format");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
