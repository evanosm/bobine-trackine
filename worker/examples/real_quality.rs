//! Banc sur plans RÉELS (`docs/qualite.md`, « Plans réels ») : les plans de
//! `scripts/quality/real-shots.json`, téléchargés par `scripts/quality/fetch-real.sh` dans
//! `quality/real/` (hors git). Lancer depuis `worker/` :
//!
//! ```sh
//! cargo run --release --example real_quality -- ../quality/real
//! # choix : SHOTS=tos-panel,tos-face TOOLS=points,surface,mask,stab,camera SIZES=plugin,full
//! # autre moteur (même protocole 1, même mesures) : ENGINE=/chemin/du/programme
//! ```
//!
//! Sans vérité terrain, on mesure ce qui se mesure sans elle :
//! - **aller-retour** : suivi en avant jusqu'à la dernière image suivie, puis en arrière depuis
//!   cette image et cette position ; l'écart au point de départ est une borne basse de l'erreur
//!   (une dérive qui revient sur ses pas ne se voit pas, une dérive ordinaire double) ;
//! - **part suivie** : images suivies avant l'arrêt, sur les images du plan ;
//! - **à-coups résiduels** de la stabilisation, mesurés sur des pistes indépendantes ;
//! - **reprojection** et part des images résolues de la caméra 3D ;
//! - **temps** de calcul.
//!
//! Avec des points annotés à la main (`scripts/quality/annotations/<plan>.json`), l'écart au vrai
//! en pixels de la source.
//!
//! Les images sont extraites comme Bobine les donne au plugin (`media.frames`, gris BT.709,
//! réduction bilinéaire, 30 im./s au plus) à la taille que le plugin demande (`plugin`) et à la
//! plus grande que Bobine accepte (`full`, 1920 px).
//!
//! Le moteur est une interface simple (`Engine`) : n'importe quel programme qui parle le
//! protocole 1 (`--bobine-worker 1`, `BOBINE_WORK_DIR`) se compare sur les mêmes plans.

use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;
use trackine_worker::geometry::Homography;
use trackine_worker::image::{GrayFrame, Point};
use trackine_worker::lk::{LkParams, PointStatus, Pyramid, track_points};
use trackine_worker::protocol::handle_line;

// ── Moteurs ──────────────────────────────────────────────────────────────────────────────────

/// Un moteur de suivi : une méthode du protocole 1 appelée dans un dossier de travail.
trait Engine {
    fn name(&self) -> String;
    /// `Ok(result)` ou `Err("code : message")`.
    fn call(&mut self, dir: &Path, method: &str, params: Value) -> Result<Value, String>;
}

/// Le programme natif de Trackine, appelé dans le processus (même code que dans Bobine).
struct Native;

impl Engine for Native {
    fn name(&self) -> String {
        "trackine".into()
    }
    fn call(&mut self, dir: &Path, method: &str, params: Value) -> Result<Value, String> {
        let line = json!({ "id": 1, "method": method, "params": params }).to_string();
        let mut last = Value::Null;
        handle_line(dir, &line, &mut |v| last = v);
        answer_of(last)
    }
}

/// Un autre programme qui parle le protocole 1 (un processus par appel, comme une session courte).
struct Program {
    path: PathBuf,
}

impl Engine for Program {
    fn name(&self) -> String {
        self.path
            .file_name()
            .map_or("programme".into(), |n| n.to_string_lossy().into_owned())
    }
    fn call(&mut self, dir: &Path, method: &str, params: Value) -> Result<Value, String> {
        let mut child = Command::new(&self.path)
            .args(["--bobine-worker", "1"])
            .env("BOBINE_WORK_DIR", dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("spawn : {e}"))?;
        let line = json!({ "id": 1, "method": method, "params": params }).to_string();
        if let Some(mut stdin) = child.stdin.take() {
            writeln!(stdin, "{line}").map_err(|e| e.to_string())?;
        }
        let stdout = child.stdout.take().ok_or("pas de sortie")?;
        let mut last = Value::Null;
        for l in BufReader::new(stdout).lines() {
            let Ok(l) = l else { break };
            let Ok(v) = serde_json::from_str::<Value>(&l) else {
                continue;
            };
            if v.get("result").is_some() || v.get("error").is_some() {
                last = v;
                break;
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        answer_of(last)
    }
}

fn answer_of(v: Value) -> Result<Value, String> {
    if let Some(e) = v.get("error") {
        return Err(format!(
            "{} : {}",
            e["code"].as_str().unwrap_or("?"),
            e["message"].as_str().unwrap_or("")
        ));
    }
    v.get("result")
        .cloned()
        .ok_or_else(|| "pas de réponse".into())
}

// ── Plans ────────────────────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct Manifest {
    shots: Vec<Shot>,
}

#[derive(Deserialize, Clone)]
struct Shot {
    name: String,
    license: String,
    /// Ce que le plan met à l'épreuve (affiché dans le rapport).
    tests: String,
    /// Surfaces planes à suivre : quatre coins à l'image 0, pixels de la source.
    #[serde(default)]
    surfaces: Vec<Quad>,
    /// Masques : tracé à l'image 0, pixels de la source, et méthode du masque.
    #[serde(default)]
    masks: Vec<MaskSpec>,
    /// Zone où choisir les points suivis (x, y, largeur, hauteur en pixels de la source) ;
    /// toute l'image par défaut.
    #[serde(default)]
    points_in: Option<[f64; 4]>,
    /// Plan pour la caméra 3D (décor fixe qui a de la parallaxe).
    #[serde(default)]
    camera: bool,
}

#[derive(Deserialize, Clone)]
struct Quad {
    name: String,
    corners: [[f64; 2]; 4],
}

#[derive(Deserialize, Clone)]
struct MaskSpec {
    name: String,
    method: String,
    outline: Vec<[f64; 2]>,
}

/// Points annotés à la main : `frames` = instant (indice d'image de la source) → position.
#[derive(Deserialize)]
struct Annotations {
    #[serde(default)]
    points: Vec<AnnotatedTrack>,
    #[serde(default)]
    surfaces: Vec<AnnotatedSurface>,
}

#[derive(Deserialize)]
struct AnnotatedTrack {
    id: String,
    /// Surface (nom du plan) sur laquelle le point est posé : sert à juger le suivi de surface.
    #[serde(default)]
    plane: Option<String>,
    frames: std::collections::BTreeMap<String, [f64; 2]>,
}

#[derive(Deserialize)]
struct AnnotatedSurface {
    id: String,
    frames: std::collections::BTreeMap<String, [[f64; 2]; 4]>,
}

/// Taille de la source et cadence lues par ffprobe.
struct Source {
    width: usize,
    height: usize,
    fps: f64,
    count: usize,
}

fn probe(file: &Path) -> Source {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-count_packets",
            "-show_entries",
            "stream=width,height,r_frame_rate,nb_read_packets",
            "-of",
            "json",
        ])
        .arg(file)
        .output()
        .expect("ffprobe");
    let v: Value = serde_json::from_slice(&out.stdout).expect("ffprobe json");
    let s = &v["streams"][0];
    let rate = s["r_frame_rate"].as_str().unwrap_or("24/1");
    let (n, d) = rate.split_once('/').unwrap_or((rate, "1"));
    let fps = n.parse::<f64>().unwrap_or(24.0) / d.parse::<f64>().unwrap_or(1.0);
    Source {
        width: s["width"].as_u64().unwrap_or(0) as usize,
        height: s["height"].as_u64().unwrap_or(0) as usize,
        fps,
        count: s["nb_read_packets"]
            .as_str()
            .and_then(|c| c.parse().ok())
            .unwrap_or(0),
    }
}

/// Un lot d'analyse : images d'un plan à une taille, écrites comme Bobine les écrit.
#[derive(Clone)]
struct Lot {
    dir: PathBuf,
    width: usize,
    height: usize,
    count: usize,
    fps: f64,
    /// Pixels de la source par pixel du lot.
    k: f64,
    label: String,
}

impl Lot {
    /// En-tête `name` couvrant les images `0..count` du lot (le même fichier brut).
    fn header(&self, name: &str, count: usize) -> String {
        let header = json!({
            "raw": "frames.raw", "count": count, "width": self.width, "height": self.height,
            "format": "gray", "fps": self.fps,
            "timestamps": (0..count).map(|i| i as f64 / self.fps).collect::<Vec<_>>(),
        });
        let file = format!("{name}.json");
        std::fs::write(self.dir.join(&file), header.to_string()).expect("en-tête");
        file
    }

    fn frames(&self) -> Vec<GrayFrame> {
        let raw = std::fs::read(self.dir.join("frames.raw")).expect("images");
        raw.chunks_exact(self.width * self.height)
            .take(self.count)
            .map(|c| GrayFrame::new(self.width, self.height, c.to_vec()).expect("image"))
            .collect()
    }
}

/// Taille d'une image dont la boîte fait `side` × `side` (`frameSize` du plugin).
fn frame_size(source: &Source, side: usize) -> (usize, usize) {
    let k = (side as f64 / source.width as f64)
        .min(side as f64 / source.height as f64)
        .min(1.0);
    (
        (source.width as f64 * k).round() as usize,
        (source.height as f64 * k).round() as usize,
    )
}

/// Extrait (ou relit du cache) le lot d'un plan à la boîte `side`.
fn lot_of(root: &Path, shot: &Shot, source: &Source, side: usize, label: &str) -> Lot {
    let (w, h) = frame_size(source, side);
    let fps = source.fps.min(30.0);
    let dir = root.join("cache").join(format!("{}-{w}", shot.name));
    std::fs::create_dir_all(&dir).expect("cache");
    let raw = dir.join("frames.raw");
    if !raw.exists() {
        // Bobine : swscale bilinéaire, puis luminance BT.709 des pixels RVB.
        let status = Command::new("ffmpeg")
            .args(["-loglevel", "error", "-y", "-i"])
            .arg(root.join(format!("{}.mp4", shot.name)))
            .args([
                "-vf",
                &format!(
                    "fps={fps},scale={w}:{h}:flags=bilinear,format=rgb24,colorchannelmixer=\
                     rr=0.2126:rg=0.7152:rb=0.0722:gr=0.2126:gg=0.7152:gb=0.0722:\
                     br=0.2126:bg=0.7152:bb=0.0722,format=gray"
                ),
                "-f",
                "rawvideo",
            ])
            .arg(&raw)
            .status()
            .expect("ffmpeg");
        assert!(status.success(), "ffmpeg a échoué pour {}", shot.name);
    }
    let bytes = std::fs::metadata(&raw).expect("images").len() as usize;
    Lot {
        dir,
        width: w,
        height: h,
        count: bytes / (w * h),
        fps,
        k: source.width as f64 / w as f64,
        label: label.to_string(),
    }
}

// ── Mesures ──────────────────────────────────────────────────────────────────────────────────

fn percentile(values: &[f64], p: f64) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    let mut v = values.to_vec();
    v.sort_by(f64::total_cmp);
    v[((v.len() - 1) as f64 * p).round() as usize]
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len().max(1) as f64
}

fn fmt(v: f64) -> String {
    if v.is_finite() {
        format!("{v:.2}").replace('.', ",")
    } else {
        "—".into()
    }
}

/// Coins les plus marqués (plus petite valeur propre de la matrice de structure, Shi-Tomasi),
/// `count` au plus, espacés de `spacing` pixels, dans `area` (pixels du lot).
fn corners_in(frame: &GrayFrame, area: [f64; 4], count: usize, spacing: f64) -> Vec<Point> {
    let (w, h) = (frame.width, frame.height);
    let at = |x: usize, y: usize| f64::from(frame.data[y * w + x]);
    let r = 3usize;
    let margin = 40usize;
    let x0 = (area[0].max(0.0) as usize).max(margin);
    let y0 = (area[1].max(0.0) as usize).max(margin);
    let x1 = ((area[0] + area[2]) as usize).min(w - margin);
    let y1 = ((area[1] + area[3]) as usize).min(h - margin);
    let mut scored = Vec::new();
    for y in (y0..y1).step_by(2) {
        for x in (x0..x1).step_by(2) {
            let (mut a, mut b, mut c) = (0.0, 0.0, 0.0);
            for yy in y - r..=y + r {
                for xx in x - r..=x + r {
                    let gx = at(xx + 1, yy) - at(xx - 1, yy);
                    let gy = at(xx, yy + 1) - at(xx, yy - 1);
                    a += gx * gx;
                    b += gx * gy;
                    c += gy * gy;
                }
            }
            let lambda = (a + c) / 2.0 - (((a - c) / 2.0).powi(2) + b * b).sqrt();
            scored.push((lambda, Point::new(x as f64, y as f64)));
        }
    }
    scored.sort_by(|p, q| q.0.total_cmp(&p.0));
    let mut kept: Vec<Point> = Vec::new();
    for (_, p) in scored {
        if kept.iter().all(|k| k.distance(p) >= spacing) {
            kept.push(p);
            if kept.len() == count {
                break;
            }
        }
    }
    kept
}

/// Résultat d'un outil sur un plan à une taille.
#[derive(Default)]
struct Row {
    tool: String,
    shot: String,
    size: String,
    target: String,
    /// Part des images suivies (0 à 1), moyenne des cibles.
    covered: f64,
    /// Écarts aller-retour (pixels de la source), une valeur par cible revenue au départ.
    round_trip: Vec<f64>,
    /// Écarts au vrai (pixels de la source), sur les images annotées.
    truth: Vec<f64>,
    seconds: f64,
    note: String,
}

impl Row {
    fn print(&self) {
        println!(
            "| {} | {} | {} | {} | {:.0} % | {} / {} | {} / {} | {} s | {} |",
            self.tool,
            self.shot,
            self.size,
            self.target,
            self.covered * 100.0,
            fmt(percentile(&self.round_trip, 0.5)),
            fmt(percentile(&self.round_trip, 1.0)),
            fmt(if self.truth.is_empty() {
                f64::NAN
            } else {
                (mean(&self.truth.iter().map(|v| v * v).collect::<Vec<_>>())).sqrt()
            }),
            fmt(percentile(&self.truth, 1.0)),
            fmt(self.seconds),
            self.note
        );
    }

    fn json(&self) -> Value {
        json!({
            "tool": self.tool, "shot": self.shot, "size": self.size, "target": self.target,
            "covered": self.covered, "round_trip": self.round_trip, "truth": self.truth,
            "seconds": self.seconds, "note": self.note,
        })
    }
}

// ── Suivi de points ──────────────────────────────────────────────────────────────────────────

/// Positions par image (indice du lot) d'un suivi de points ; `None` après l'arrêt.
type PointPaths = Vec<Vec<Option<Point>>>;

fn run_points(
    engine: &mut dyn Engine,
    lot: &Lot,
    count: usize,
    backward: bool,
    starts: &[Point],
) -> Result<PointPaths, String> {
    let header = lot.header("points", count);
    // Réglages par défaut du plugin (`src/points.ts`) : motif de 1,25 % et zone de 4,4 % de la
    // largeur de la source.
    let source_w = lot.width as f64 * lot.k;
    let feature = (source_w * 0.0125).round().max(6.0) / lot.k;
    let search = (source_w * 0.044).round().max(feature * lot.k + 8.0) / lot.k;
    let points: Vec<Value> = starts
        .iter()
        .enumerate()
        .map(|(i, p)| {
            json!({ "id": format!("p{i}"), "x": p.x, "y": p.y, "feature_w": feature,
                    "feature_h": feature, "search_w": search, "search_h": search })
        })
        .collect();
    // Politique sous le seuil : celle du plugin par défaut (`stop`), ou `BELOW=continue`, etc.
    let below = std::env::var("BELOW").unwrap_or_else(|_| "stop".into());
    let r = engine.call(
        &lot.dir,
        "track_points",
        json!({ "frames": header, "direction": if backward { "backward" } else { "forward" },
                "points": points,
                "options": { "prefilter": "blur", "blur": 2.0, "threshold": 0.8, "below": below } }),
    )?;
    let mut paths = vec![vec![None; count]; starts.len()];
    for (i, p) in starts.iter().enumerate() {
        paths[i][if backward { count - 1 } else { 0 }] = Some(*p);
    }
    for f in r["frames"].as_array().into_iter().flatten() {
        let index = (f["t"].as_f64().unwrap_or(0.0) * lot.fps).round() as usize;
        for p in f["points"].as_array().into_iter().flatten() {
            let id: usize = p["id"].as_str().unwrap_or("p0")[1..].parse().unwrap_or(0);
            if std::env::var("DIAG").is_ok() {
                eprintln!(
                    "point p{id} image {index} confiance {} {} x {} y {}",
                    p["confidence"], p["state"], p["x"], p["y"]
                );
            }
            if index < count && id < starts.len() {
                paths[id][index] = Some(Point::new(
                    p["x"].as_f64().unwrap_or(0.0),
                    p["y"].as_f64().unwrap_or(0.0),
                ));
            }
        }
    }
    Ok(paths)
}

/// Dernière image suivie sans trou depuis le départ (en avant).
fn last_tracked<T>(path: &[Option<T>]) -> usize {
    path.iter().take_while(|p| p.is_some()).count().max(1) - 1
}

fn points_bench(
    engine: &mut dyn Engine,
    lot: &Lot,
    shot: &Shot,
    notes: Option<&Annotations>,
) -> Row {
    let frames = lot.frames();
    let area = shot
        .points_in
        .map_or([0.0, 0.0, lot.width as f64, lot.height as f64], |a| {
            a.map(|v| v / lot.k)
        });
    let auto = corners_in(&frames[0], area, 12, lot.width as f64 / 10.0);
    let mut row = Row {
        tool: "points".into(),
        shot: shot.name.clone(),
        size: lot.label.clone(),
        target: format!("{} coins", auto.len()),
        ..Row::default()
    };
    let start = Instant::now();
    let forward = match run_points(engine, lot, lot.count, false, &auto) {
        Ok(p) => p,
        Err(e) => {
            row.note = e;
            return row;
        }
    };
    row.seconds = start.elapsed().as_secs_f64();
    let ends: Vec<usize> = forward.iter().map(|p| last_tracked(p)).collect();
    // Un point arrêté près du bord est sorti du cadre : suivi jusqu'au bout de ce qu'il pouvait.
    let edge = (lot.width as f64 * 0.06).max(12.0);
    let mut exits = 0;
    let shares: Vec<f64> = ends
        .iter()
        .enumerate()
        .map(|(i, &e)| {
            let out = forward[i][e].is_some_and(|p| {
                p.x < edge
                    || p.y < edge
                    || p.x > lot.width as f64 - edge
                    || p.y > lot.height as f64 - edge
            });
            if out && e + 1 < lot.count {
                exits += 1;
                1.0
            } else {
                (e + 1) as f64 / lot.count as f64
            }
        })
        .collect();
    row.covered = mean(&shares);
    if exits > 0 {
        row.note.push_str(&format!("{exits} sortis du cadre ; "));
    }
    // Retour : chaque point repart de sa dernière position, sur le lot coupé à cette image.
    for (i, &end) in ends.iter().enumerate() {
        if end < 4 {
            continue;
        }
        let Some(from) = forward[i][end] else {
            continue;
        };
        if let Ok(back) = run_points(engine, lot, end + 1, true, &[from])
            && let Some(p) = back[0][0]
        {
            row.round_trip.push(p.distance(auto[i]) * lot.k);
        }
    }
    // Points annotés : suivis depuis leur première annotation.
    if let Some(notes) = notes {
        for track in &notes.points {
            let keys: Vec<(usize, Point)> = track
                .frames
                .iter()
                .filter_map(|(k, v)| Some((k.parse().ok()?, Point::new(v[0], v[1]))))
                .collect();
            let Some(&(first, at)) = keys.first() else {
                continue;
            };
            if first != 0 {
                continue;
            }
            let start = at.scale(1.0 / lot.k);
            if let Ok(paths) = run_points(engine, lot, lot.count, false, &[start]) {
                for &(f, truth) in &keys[1..] {
                    match paths[0].get(f).copied().flatten() {
                        Some(p) => row.truth.push(p.scale(lot.k).distance(truth)),
                        None => row.note.push_str(&format!("{} perdu à {f} ; ", track.id)),
                    }
                }
            }
        }
    }
    row
}

// ── Surface ──────────────────────────────────────────────────────────────────────────────────

type Quads = Vec<Option<[Point; 4]>>;

fn run_surface(
    engine: &mut dyn Engine,
    lot: &Lot,
    count: usize,
    backward: bool,
    corners: [Point; 4],
) -> Result<Quads, String> {
    let header = lot.header("surface", count);
    let r = engine.call(
        &lot.dir,
        "track_surface",
        json!({ "frames": header, "direction": if backward { "backward" } else { "forward" },
                "corners": corners.map(|c| [c.x, c.y]) }),
    )?;
    let mut out = vec![None; count];
    out[if backward { count - 1 } else { 0 }] = Some(corners);
    for f in r["frames"].as_array().into_iter().flatten() {
        let index = (f["t"].as_f64().unwrap_or(0.0) * lot.fps).round() as usize;
        if std::env::var("DIAG").is_ok() {
            eprintln!(
                "surf {index} {} {} {}",
                f["state"], f["confidence"], f["corners"]
            );
        }
        let c = &f["corners"];
        let q: [Point; 4] = std::array::from_fn(|i| {
            Point::new(
                c[i][0].as_f64().unwrap_or(0.0),
                c[i][1].as_f64().unwrap_or(0.0),
            )
        });
        if index < count {
            out[index] = Some(q);
        }
    }
    Ok(out)
}

fn worst_corner(a: &[Point; 4], b: &[Point; 4]) -> f64 {
    (0..4).map(|i| a[i].distance(b[i])).fold(0.0, f64::max)
}

fn surface_bench(
    engine: &mut dyn Engine,
    lot: &Lot,
    shot: &Shot,
    quad: &Quad,
    notes: Option<&Annotations>,
) -> Row {
    let corners = quad.corners.map(|[x, y]| Point::new(x / lot.k, y / lot.k));
    let mut row = Row {
        tool: "surface".into(),
        shot: shot.name.clone(),
        size: lot.label.clone(),
        target: quad.name.clone(),
        ..Row::default()
    };
    let start = Instant::now();
    let forward = match run_surface(engine, lot, lot.count, false, corners) {
        Ok(q) => q,
        Err(e) => {
            row.note = e;
            return row;
        }
    };
    row.seconds = start.elapsed().as_secs_f64();
    let end = last_tracked(&forward);
    row.covered = (end + 1) as f64 / lot.count as f64;
    if end >= 4
        && let Some(last) = forward[end]
        && let Ok(back) = run_surface(engine, lot, end + 1, true, last)
        && let Some(q) = back[0]
    {
        row.round_trip.push(worst_corner(&q, &corners) * lot.k);
    }
    if let Some(s) = notes.and_then(|n| n.surfaces.iter().find(|s| s.id == quad.name)) {
        for (k, v) in &s.frames {
            let Ok(f) = k.parse::<usize>() else { continue };
            if f == 0 {
                continue;
            }
            let truth = v.map(|[x, y]| Point::new(x, y));
            match forward.get(f).copied().flatten() {
                Some(q) => row
                    .truth
                    .push(worst_corner(&q.map(|c| c.scale(lot.k)), &truth)),
                None => row.note.push_str(&format!("perdu avant {f} ; ")),
            }
        }
    }
    // Points annotés posés sur cette surface : portés par l'homographie suivie (coins de
    // l'image 0 → coins de l'image f), comparés à leur place annotée.
    let on_plane = notes
        .into_iter()
        .flat_map(|n| &n.points)
        .filter(|t| t.plane.as_deref() == Some(quad.name.as_str()));
    let start = corners.map(|c| c.scale(lot.k));
    for track in on_plane {
        let Some(origin) = track.frames.get("0").map(|v| Point::new(v[0], v[1])) else {
            continue;
        };
        for (k, v) in &track.frames {
            let Ok(f) = k.parse::<usize>() else { continue };
            if f == 0 || f >= lot.count {
                continue;
            }
            let truth = Point::new(v[0], v[1]);
            let found = forward
                .get(f)
                .copied()
                .flatten()
                .and_then(|q| Homography::fit(&start, &q.map(|c| c.scale(lot.k))));
            match found {
                Some(h) => {
                    let found = h.apply(origin);
                    if std::env::var("DIAG").is_ok() {
                        eprintln!(
                            "vrai {} {} image {f} : écart ({:.2}, {:.2})",
                            quad.name,
                            track.id,
                            found.x - truth.x,
                            found.y - truth.y
                        );
                    }
                    row.truth.push(found.distance(truth));
                }
                None => row.note.push_str(&format!("{} perdu à {f} ; ", track.id)),
            }
        }
    }
    row
}

// ── Masque ───────────────────────────────────────────────────────────────────────────────────

fn run_mask(
    engine: &mut dyn Engine,
    lot: &Lot,
    count: usize,
    backward: bool,
    outline: &[Point],
    method: &str,
) -> Result<Vec<Option<Vec<Point>>>, String> {
    let header = lot.header("mask", count);
    let r = engine.call(
        &lot.dir,
        "track_mask",
        json!({ "frames": header, "direction": if backward { "backward" } else { "forward" },
                "outline": outline.iter().map(|p| json!({ "x": p.x, "y": p.y })).collect::<Vec<_>>(),
                "method": method }),
    )?;
    let mut out = vec![None; count];
    out[if backward { count - 1 } else { 0 }] = Some(outline.to_vec());
    for f in r["frames"].as_array().into_iter().flatten() {
        let index = (f["t"].as_f64().unwrap_or(0.0) * lot.fps).round() as usize;
        let m: Vec<f64> = f["m"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| v.as_f64().unwrap_or(0.0))
            .collect();
        if m.len() != 9 || index >= count {
            continue;
        }
        let moved = outline
            .iter()
            .map(|p| {
                let w = m[6] * p.x + m[7] * p.y + m[8];
                Point::new(
                    (m[0] * p.x + m[1] * p.y + m[2]) / w,
                    (m[3] * p.x + m[4] * p.y + m[5]) / w,
                )
            })
            .collect();
        out[index] = Some(moved);
    }
    Ok(out)
}

fn mask_bench(engine: &mut dyn Engine, lot: &Lot, shot: &Shot, mask: &MaskSpec) -> Row {
    let outline: Vec<Point> = mask
        .outline
        .iter()
        .map(|[x, y]| Point::new(x / lot.k, y / lot.k))
        .collect();
    let mut row = Row {
        tool: "masque".into(),
        shot: shot.name.clone(),
        size: lot.label.clone(),
        target: format!("{} ({})", mask.name, mask.method),
        ..Row::default()
    };
    let start = Instant::now();
    let forward = match run_mask(engine, lot, lot.count, false, &outline, &mask.method) {
        Ok(q) => q,
        Err(e) => {
            row.note = e;
            return row;
        }
    };
    row.seconds = start.elapsed().as_secs_f64();
    let end = last_tracked(&forward);
    row.covered = (end + 1) as f64 / lot.count as f64;
    if end >= 4
        && let Some(last) = forward[end].clone()
        && let Ok(back) = run_mask(engine, lot, end + 1, true, &last, &mask.method)
        && let Some(q) = &back[0]
    {
        let worst = q
            .iter()
            .zip(&outline)
            .map(|(a, b)| a.distance(*b))
            .fold(0.0, f64::max);
        row.round_trip.push(worst * lot.k);
    }
    row
}

// ── Stabilisation ────────────────────────────────────────────────────────────────────────────

/// Pistes indépendantes du stabilisateur (Lucas-Kanade pyramidal à la taille du lot, contrôle
/// aller-retour à 0,3 px) : positions par image, `None` hors de la piste.
fn reference_tracks(frames: &[GrayFrame]) -> PointPaths {
    let (w, h) = (frames[0].width as f64, frames[0].height as f64);
    let seeds = corners_in(&frames[0], [0.0, 0.0, w, h], 300, w / 30.0);
    let params = LkParams {
        window_radius: 10,
        levels: 5,
        ..LkParams::default()
    };
    let mut paths = vec![vec![None; frames.len()]; seeds.len()];
    let mut now: Vec<Option<Point>> = seeds.iter().map(|&p| Some(p)).collect();
    for (i, p) in seeds.iter().enumerate() {
        paths[i][0] = Some(*p);
    }
    let mut prev = Pyramid::new(&frames[0], params.levels);
    for (j, frame) in frames.iter().enumerate().skip(1) {
        let next = Pyramid::new(frame, params.levels);
        let alive: Vec<usize> = (0..now.len()).filter(|&i| now[i].is_some()).collect();
        let from: Vec<Point> = alive.iter().filter_map(|&i| now[i]).collect();
        let fwd = track_points(&prev, &next, &from, None, &params);
        let to: Vec<Point> = fwd.iter().map(|t| t.position).collect();
        let bwd = track_points(&next, &prev, &to, Some(&from), &params);
        for (k, &i) in alive.iter().enumerate() {
            let ok = fwd[k].status == PointStatus::Tracked
                && bwd[k].status == PointStatus::Tracked
                && bwd[k].position.distance(from[k]) < 0.3;
            now[i] = ok.then_some(to[k]);
            paths[i][j] = now[i];
        }
        prev = next;
    }
    paths
}

/// À-coups d'un ensemble de pistes (pixels de la source) : pour chaque image, médiane sur les
/// pistes de la norme de la différence seconde, puis moyenne quadratique sur le plan. La médiane
/// écarte les points posés sur ce qui bouge seul (acteurs).
fn jitter(paths: &PointPaths, count: usize, k: f64, map: &dyn Fn(usize, Point) -> Point) -> f64 {
    let mut per_frame = Vec::new();
    for j in 1..count.saturating_sub(1) {
        let mut d = Vec::new();
        for path in paths {
            if let (Some(a), Some(b), Some(c)) = (path[j - 1], path[j], path[j + 1]) {
                let (a, b, c) = (map(j - 1, a), map(j, b), map(j + 1, c));
                d.push((a.x - 2.0 * b.x + c.x).hypot(a.y - 2.0 * b.y + c.y) * k);
            }
        }
        if d.len() >= 8 {
            per_frame.push(percentile(&d, 0.5));
        }
    }
    (mean(&per_frame.iter().map(|v| v * v).collect::<Vec<_>>())).sqrt()
}

fn stab_bench(engine: &mut dyn Engine, lot: &Lot, shot: &Shot) -> Row {
    let mut row = Row {
        tool: "stabilisation".into(),
        shot: shot.name.clone(),
        size: lot.label.clone(),
        target: "similitude, lissage 50".into(),
        covered: 1.0,
        ..Row::default()
    };
    let header = lot.header("stab", lot.count);
    let start = Instant::now();
    let key = format!("{}-{}", shot.name, lot.width);
    if let Err(e) = engine.call(
        &lot.dir,
        "stab_analyze",
        json!({ "frames": header, "key": key }),
    ) {
        row.note = e;
        return row;
    }
    let settings = json!({ "method": "similarity", "smoothing": 0.5, "locked": false,
        "keep_scale": false, "framing": "auto", "max_zoom": 1.5, "extra_zoom": 0.0,
        "rolling_shutter": false, "synth_range": 6, "feather": 24.0, "removed": [] });
    let solved = match engine.call(
        &lot.dir,
        "stab_solve",
        json!({ "key": key, "settings": settings }),
    ) {
        Ok(s) => s,
        Err(e) => {
            row.note = e;
            return row;
        }
    };
    row.seconds = start.elapsed().as_secs_f64();
    let corrections: Vec<[f64; 4]> = solved["corrections"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| {
            [
                c["dx"].as_f64().unwrap_or(0.0),
                c["dy"].as_f64().unwrap_or(0.0),
                c["rotation"].as_f64().unwrap_or(0.0),
                c["scale"].as_f64().unwrap_or(1.0),
            ]
        })
        .collect();
    if std::env::var("DIAG").is_ok() {
        for (j, c) in corrections.iter().enumerate() {
            eprintln!(
                "stab {j} dx {:.2} dy {:.2} rot {:.4} s {:.4}",
                c[0], c[1], c[2], c[3]
            );
        }
    }
    if corrections.len() < lot.count {
        row.note = format!(
            "{} corrections pour {} images",
            corrections.len(),
            lot.count
        );
        return row;
    }
    let frames = lot.frames();
    let tracks = reference_tracks(&frames);
    let center = Point::new(lot.width as f64 / 2.0, lot.height as f64 / 2.0);
    // Correction de la source : `p' = s·R(θ)·(p − c) + d + c` (origine au centre).
    let corrected = |j: usize, p: Point| {
        let [dx, dy, a, s] = corrections[j];
        let (sin, cos) = a.sin_cos();
        let q = p.minus(center);
        Point::new(
            s * (cos * q.x - sin * q.y) + dx + center.x,
            s * (sin * q.x + cos * q.y) + dy + center.y,
        )
    };
    let before = jitter(&tracks, lot.count, lot.k, &|_, p| p);
    let after = jitter(&tracks, lot.count, lot.k, &corrected);
    // Valeur « vraie » des à-coups : même pistes, différence seconde avant et après.
    row.round_trip = vec![after];
    row.note = format!(
        "brut {} px → {} px, zoom {}",
        fmt(before),
        fmt(after),
        fmt(solved["zoom"].as_f64().unwrap_or(f64::NAN))
    );
    row
}

// ── Caméra 3D ────────────────────────────────────────────────────────────────────────────────

fn camera_bench(engine: &mut dyn Engine, lot: &Lot, shot: &Shot) -> Row {
    let mut row = Row {
        tool: "caméra".into(),
        shot: shot.name.clone(),
        size: lot.label.clone(),
        target: "focale inconnue".into(),
        ..Row::default()
    };
    let header = lot.header("camera", lot.count);
    let start = Instant::now();
    let r = engine.call(
        &lot.dir,
        "camera_solve",
        json!({ "frames": header, "focal_mode": "fixed_unknown" }),
    );
    row.seconds = start.elapsed().as_secs_f64();
    match r {
        Ok(r) => {
            let frames = r["frames"].as_array().cloned().unwrap_or_default();
            let solved = frames.iter().filter(|f| f["solved"] == json!(true)).count();
            row.covered = solved as f64 / lot.count as f64;
            let width = r["width"].as_f64().unwrap_or(lot.width as f64);
            let scale = lot.width as f64 * lot.k / width;
            row.round_trip = vec![r["error"]["mean"].as_f64().unwrap_or(f64::NAN) * scale];
            let focal = frames
                .first()
                .and_then(|f| f["focal"].as_f64())
                .unwrap_or(f64::NAN)
                * scale;
            row.note = format!(
                "{} {}, {} points, focale {} px",
                r["status"].as_str().unwrap_or("?"),
                r["reason"].as_str().unwrap_or(""),
                r["points"].as_array().map_or(0, Vec::len),
                fmt(focal)
            );
        }
        Err(e) => row.note = e,
    }
    row
}

// ── Lancement ────────────────────────────────────────────────────────────────────────────────

fn wanted(var: &str, all: &[&str]) -> Vec<String> {
    std::env::var(var).map_or_else(
        |_| all.iter().map(|s| s.to_string()).collect(),
        |v| v.split(',').map(str::to_string).collect(),
    )
}

fn main() {
    let root = PathBuf::from(
        std::env::args()
            .nth(1)
            .unwrap_or_else(|| "../quality/real".into()),
    );
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/quality");
    let manifest: Manifest = serde_json::from_str(
        &std::fs::read_to_string(scripts.join("real-shots.json")).expect("real-shots.json"),
    )
    .expect("real-shots.json lisible");
    let mut engine: Box<dyn Engine> = match std::env::var("ENGINE") {
        Ok(path) => Box::new(Program {
            path: PathBuf::from(path),
        }),
        Err(_) => Box::new(Native),
    };
    let shots = wanted("SHOTS", &[]);
    let tools = wanted("TOOLS", &["points", "surface", "mask", "stab", "camera"]);
    let sizes = wanted("SIZES", &["plugin", "full"]);
    println!("Moteur : {}\n", engine.name());
    println!(
        "| Outil | Plan | Taille | Cible | Suivi | Aller-retour (médiane / max) | Au vrai (RMS / max) | Temps | Note |"
    );
    println!("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    let mut rows = Vec::new();
    for shot in &manifest.shots {
        if !shots.is_empty() && !shots.contains(&shot.name) {
            continue;
        }
        let file = root.join(format!("{}.mp4", shot.name));
        if !file.exists() {
            eprintln!("{} : absent (scripts/quality/fetch-real.sh)", shot.name);
            continue;
        }
        eprintln!("{} : {} ({})", shot.name, shot.tests, shot.license);
        let source = probe(&file);
        let notes: Option<Annotations> =
            std::fs::read_to_string(scripts.join(format!("annotations/{}.json", shot.name)))
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok());
        for size in &sizes {
            let full = size == "full";
            // Tailles du plugin : 960 px pour suivre (`trackPlan`), 480 pour stabiliser
            // (`analysisSide`) et pour la caméra (`CAMERA_BOX`).
            let track = lot_of(&root, shot, &source, if full { 1920 } else { 960 }, size);
            // `mid` : 960 px pour tout (stabilisation « détaillée », caméra à 960 px).
            let light_side = if full {
                1920
            } else if size == "mid" {
                960
            } else {
                480
            };
            let light = lot_of(&root, shot, &source, light_side, size);
            let _ = source.count;
            for tool in &tools {
                let mut add = |row: Row| {
                    row.print();
                    rows.push(row.json());
                };
                match tool.as_str() {
                    "points" => add(points_bench(engine.as_mut(), &track, shot, notes.as_ref())),
                    "surface" => {
                        for quad in &shot.surfaces {
                            add(surface_bench(
                                engine.as_mut(),
                                &track,
                                shot,
                                quad,
                                notes.as_ref(),
                            ));
                        }
                    }
                    "mask" => {
                        for mask in &shot.masks {
                            add(mask_bench(engine.as_mut(), &track, shot, mask));
                        }
                    }
                    "stab" => add(stab_bench(engine.as_mut(), &light, shot)),
                    "camera" if shot.camera => add(camera_bench(engine.as_mut(), &light, shot)),
                    _ => {}
                }
            }
        }
    }
    let out = root.join("results");
    std::fs::create_dir_all(&out).expect("résultats");
    let file = out.join(format!(
        "{}-{}.json",
        engine.name(),
        std::env::var("LABEL").unwrap_or_else(|_| "dernier".into())
    ));
    std::fs::write(&file, serde_json::to_string_pretty(&rows).expect("json")).expect("écriture");
    eprintln!("résultats : {}", file.display());
}
