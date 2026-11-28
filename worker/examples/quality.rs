//! Mesure de la qualité du suivi et de la stabilisation sur des plans à mouvement connu
//! (`scripts/quality/make-clips.mjs`). Lancer depuis `worker/` :
//!
//! ```sh
//! cargo run --release --example quality -- ../quality/clips
//! ```
//!
//! Les calculs passent par le protocole (`handle_line`), comme dans Bobine. Le résultat est jugé
//! sur CHAQUE image du clip (30 im./s), images clés interpolées linéairement comme dans Bobine,
//! et non sur les seules images analysées. Chiffres en pixels d'une image 1080p.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use trackine_worker::geometry::Similarity;
use trackine_worker::image::{GrayFrame, Point};
use trackine_worker::protocol::handle_line;
use trackine_worker::stabilize::{MotionEstimator, MotionParams};

const SCENES: [&str; 5] = ["net", "main", "flou", "occultation", "marche"];
/// Zone suivie : un point du décor (pixels de l'image fixe) et la taille d'un titre en 1080p.
const ZONE: (f64, f64) = (1000.0, 600.0);
const ZONE_SIZE: (f64, f64) = (360.0, 120.0);
/// Images non fiables de suite au-delà desquelles le plugin s'arrête (`MAX_DOUBTFUL_RUN`).
const MAX_DOUBTFUL_RUN: usize = 3;

/// Caméra d'une image du clip : `p = h + zoom · R(a) · (s − c)` (image fixe → pixels 1080p).
struct Camera {
    cx: f64,
    cy: f64,
    a: f64,
}

struct Truth {
    zoom: f64,
    width: f64,
    height: f64,
    fps: f64,
    cameras: Vec<Camera>,
}

impl Truth {
    fn read(path: &Path) -> Truth {
        let text = std::fs::read_to_string(path).expect("truth.json");
        let v: Value = serde_json::from_str(&text).expect("truth.json lisible");
        let num = |v: &Value| v.as_f64().expect("nombre");
        Truth {
            zoom: num(&v["zoom"]),
            width: num(&v["width"]),
            height: num(&v["height"]),
            fps: num(&v["fps"]),
            cameras: v["frames"]
                .as_array()
                .expect("frames")
                .iter()
                .map(|f| Camera {
                    cx: num(&f["cx"]),
                    cy: num(&f["cy"]),
                    a: num(&f["a"]),
                })
                .collect(),
        }
    }

    /// Image fixe → pixels 1080p de l'image `j` du clip.
    fn to_frame(&self, j: usize, s: Point) -> Point {
        let c = &self.cameras[j];
        let (sin, cos) = c.a.sin_cos();
        let (dx, dy) = (s.x - c.cx, s.y - c.cy);
        Point::new(
            self.width / 2.0 + self.zoom * (cos * dx - sin * dy),
            self.height / 2.0 + self.zoom * (sin * dx + cos * dy),
        )
    }

    /// Pixels 1080p de l'image `j` du clip → image fixe.
    fn to_still(&self, j: usize, p: Point) -> Point {
        let c = &self.cameras[j];
        let (sin, cos) = c.a.sin_cos();
        let (u, v) = (
            (p.x - self.width / 2.0) / self.zoom,
            (p.y - self.height / 2.0) / self.zoom,
        );
        Point::new(c.cx + cos * u + sin * v, c.cy - sin * u + cos * v)
    }
}

/// Une façon d'analyser : taille des images (largeur) et cadence.
#[derive(Clone, Copy)]
struct Analysis {
    width: usize,
    fps: usize,
}

impl Analysis {
    fn height(self) -> usize {
        self.width * 9 / 16
    }

    fn raw(self, dir: &Path) -> PathBuf {
        dir.join(format!("{}-{}.raw", self.width, self.fps))
    }

    fn label(self) -> String {
        format!("{} px, {} im./s", self.width, self.fps)
    }
}

/// Pixels 1080p → pixels d'une image réduite de `f` (réduction par moyenne : centres décalés).
fn down(p: Point, f: f64) -> Point {
    Point::new(f * p.x + (f - 1.0) / 2.0, f * p.y + (f - 1.0) / 2.0)
}

fn up(p: Point, f: f64) -> Point {
    Point::new((p.x - (f - 1.0) / 2.0) / f, (p.y - (f - 1.0) / 2.0) / f)
}

/// Lot d'images dans un dossier de travail, comme Bobine l'écrit.
fn work_dir(name: &str, raw: &Path, a: Analysis, count: usize) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("trackine-quality-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("dossier de travail");
    std::fs::copy(raw, dir.join("frames-1.raw")).expect("copie des images");
    let header = json!({
        "raw": "frames-1.raw",
        "count": count,
        "width": a.width,
        "height": a.height(),
        "format": "gray",
        "fps": a.fps,
        "bytes_per_frame": a.width * a.height(),
        "timestamps": (0..count).map(|i| i as f64 / a.fps as f64).collect::<Vec<_>>(),
    });
    std::fs::write(dir.join("frames-1.json"), header.to_string()).expect("en-tête");
    dir
}

fn call(dir: &Path, method: &str, params: Value) -> Value {
    let mut reply = Value::Null;
    let request = json!({ "id": 1, "method": method, "params": params });
    handle_line(dir, &request.to_string(), &mut |v| reply = v);
    reply
}

fn frames_of(raw: &Path, a: Analysis) -> Vec<GrayFrame> {
    let bytes = std::fs::read(raw).expect("images");
    bytes
        .chunks_exact(a.width * a.height())
        .map(|c| GrayFrame::new(a.width, a.height(), c.to_vec()).expect("image"))
        .collect()
}

fn percentile(values: &[f64], p: f64) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    let mut v = values.to_vec();
    v.sort_by(f64::total_cmp);
    v[((v.len() - 1) as f64 * p).round() as usize]
}

fn rms(values: &[f64]) -> f64 {
    (values.iter().map(|v| v * v).sum::<f64>() / values.len().max(1) as f64).sqrt()
}

/// À-coups d'une trajectoire : moyenne quadratique de la différence seconde d'image en image.
fn jerk(points: &[Point]) -> f64 {
    let d: Vec<f64> = points
        .windows(3)
        .map(|w| {
            let x = w[2].x - 2.0 * w[1].x + w[0].x;
            let y = w[2].y - 2.0 * w[1].y + w[0].y;
            x.hypot(y)
        })
        .collect();
    rms(&d)
}

/// Valeur à l'instant `t` d'une suite d'images clés `(instant, valeur)` interpolées linéairement.
fn lerp_at(keys: &[(f64, [f64; 4])], t: f64) -> [f64; 4] {
    let Some(&(t0, v0)) = keys.first() else {
        return [0.0; 4];
    };
    if t <= t0 {
        return v0;
    }
    for w in keys.windows(2) {
        let ((ta, a), (tb, b)) = (w[0], w[1]);
        if t <= tb {
            let k = (t - ta) / (tb - ta).max(1e-9);
            return std::array::from_fn(|i| a[i] + (b[i] - a[i]) * k);
        }
    }
    keys.last().map(|k| k.1).unwrap_or([0.0; 4])
}

struct Stab {
    motion_p50: f64,
    motion_p95: f64,
    unreliable: usize,
    jerk_after: f64,
    zoom: f64,
}

/// Points du décor dont on suit les à-coups : coins (à 10 % du bord) et centre de l'image 0.
fn probes(truth: &Truth) -> Vec<Point> {
    [(0.1, 0.1), (0.9, 0.1), (0.1, 0.9), (0.9, 0.9), (0.5, 0.5)]
        .iter()
        .map(|&(u, v)| Point::new(u * truth.width, v * truth.height))
        .collect()
}

/// À-coups du plan brut (avant toute correction), sur chaque image du clip.
fn jerk_before(truth: &Truth) -> f64 {
    let list: Vec<f64> = probes(truth)
        .iter()
        .map(|&p| {
            let s = truth.to_still(0, p);
            let seen: Vec<Point> = (0..truth.cameras.len())
                .map(|j| truth.to_frame(j, s))
                .collect();
            jerk(&seen)
        })
        .collect();
    list.iter().sum::<f64>() / list.len() as f64
}

fn stabilize(scene: &str, dir: &Path, truth: &Truth, a: Analysis) -> Stab {
    let f = a.width as f64 / truth.width;
    let step = (truth.fps as usize / a.fps).max(1);
    let raw = a.raw(dir);
    let frames = frames_of(&raw, a);
    let n = frames.len();

    // 1. Mouvement mesuré d'image analysée en image analysée, contre le vrai, aux coins et au centre.
    let mut estimator = MotionEstimator::new(MotionParams::default());
    let mut errors = Vec::new();
    for (k, frame) in frames.iter().enumerate() {
        let Some(motion) = estimator.push(frame) else {
            continue;
        };
        let err = probes(truth)
            .iter()
            .map(|&p| {
                let truth_next = truth.to_frame(k * step, truth.to_still((k - 1) * step, p));
                let seen = up(motion.transform.apply(down(p, f)), f);
                seen.distance(truth_next)
            })
            .fold(0.0, f64::max);
        errors.push(err);
    }

    // 2. Stabilisation complète (protocole), corrections interpolées sur chaque image du clip.
    let work = work_dir(scene, &raw, a, n);
    let reply = call(
        &work,
        "stabilize",
        json!({ "frames": "frames-1.json", "smoothing": 0.5, "max_zoom": 1.5 }),
    );
    let _ = std::fs::remove_dir_all(&work);
    let result = &reply["result"];
    let keys: Vec<(f64, [f64; 4])> = result["corrections"]
        .as_array()
        .expect("corrections")
        .iter()
        .map(|c| {
            let g = |k: &str| c[k].as_f64().expect("nombre");
            (g("t"), [g("dx"), g("dy"), g("rotation"), g("scale")])
        })
        .collect();
    let centre = Point::new(a.width as f64 / 2.0, a.height() as f64 / 2.0);
    let clip_frames = truth.cameras.len().min(n * step);
    let mut after = Vec::new();
    for probe in probes(truth) {
        let scene_point = truth.to_still(0, probe);
        let fixed: Vec<Point> = (0..clip_frames)
            .map(|j| {
                let [dx, dy, rotation, scale] = lerp_at(&keys, j as f64 / truth.fps);
                let c = Similarity::from_parts(scale, rotation, dx, dy);
                let p = down(truth.to_frame(j, scene_point), f);
                up(c.apply(p.minus(centre)).plus(centre), f)
            })
            .collect();
        after.push(jerk(&fixed));
    }
    Stab {
        motion_p50: percentile(&errors, 0.5),
        motion_p95: percentile(&errors, 0.95),
        unreliable: result["unreliable"].as_u64().unwrap_or(0) as usize,
        jerk_after: after.iter().sum::<f64>() / after.len() as f64,
        zoom: result["zoom"].as_f64().unwrap_or(f64::NAN),
    }
}

struct Track {
    /// Part du clip couverte (images du clip jusqu'à l'arrêt du suivi).
    covered: usize,
    total: usize,
    rms: f64,
    max: f64,
}

/// Suit la zone `ZONE` posée sur la première image ; garde les poses comme le plugin, puis juge
/// la position interpolée sur chaque image du clip.
fn track(scene: &str, dir: &Path, truth: &Truth, a: Analysis, scale: bool) -> Track {
    let f = a.width as f64 / truth.width;
    let raw = a.raw(dir);
    let n = frames_of(&raw, a).len();
    let work = work_dir(scene, &raw, a, n);
    // « marche » : la caméra file à droite, la zone part du bord droit (elle traverse l'image).
    let zone = if scene == "marche" {
        Point::new(ZONE.0 - 50.0, ZONE.1)
    } else {
        Point::new(ZONE.0, ZONE.1)
    };
    let centre = down(truth.to_frame(0, zone), f);
    let (zw, zh) = (ZONE_SIZE.0 * f, ZONE_SIZE.1 * f);
    let reply = call(
        &work,
        "track_region",
        json!({
            "frames": "frames-1.json",
            "rect": { "x": centre.x - zw / 2.0, "y": centre.y - zh / 2.0, "w": zw, "h": zh },
            "scale": scale,
        }),
    );
    let _ = std::fs::remove_dir_all(&work);
    let poses = reply["result"]["poses"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    // Règle du plugin : arrêt au début d'une série de 3 images douteuses ; une image « hidden »
    // (zone cachée, portée par la caméra puis recalée) est une image clé ordinaire.
    let mut kept: Vec<(f64, [f64; 4])> = Vec::new();
    let mut run = 0usize;
    for pose in &poses {
        let confidence = pose["confidence"].as_str().unwrap_or("lost");
        run = if confidence == "doubtful" { run + 1 } else { 0 };
        if run >= MAX_DOUBTFUL_RUN {
            let start = kept.len() + 1 - run;
            kept.truncate(start);
            break;
        }
        let g = |k: &str| pose[k].as_f64().expect("nombre");
        kept.push((g("t"), [g("x"), g("y"), 0.0, 0.0]));
    }
    let end = kept.last().map(|k| k.0).unwrap_or(0.0);
    let covered = ((end * truth.fps).round() as usize + 1).min(truth.cameras.len());
    let errors: Vec<f64> = (0..covered)
        .map(|j| {
            let [x, y, _, _] = lerp_at(&kept, j as f64 / truth.fps);
            up(Point::new(x, y), f).distance(truth.to_frame(j, zone))
        })
        .collect();
    Track {
        covered,
        total: truth.cameras.len(),
        rms: rms(&errors),
        max: errors.iter().copied().fold(0.0, f64::max),
    }
}

/// Points suivis (pixels 1080p de la première image) : quatre détails du décor ; pour
/// « marche », plus à droite (la caméra file à droite, le décor traverse l'image vers la gauche).
fn point_spots(scene: &str) -> Vec<Point> {
    let shift: f64 = if scene == "marche" { 500.0 } else { 0.0 };
    [
        (960.0, 540.0),
        (700.0, 400.0),
        (1250.0, 700.0),
        (1100.0, 350.0),
    ]
    .iter()
    .map(|&(x, y)| Point::new((x + shift).min(1800.0), y))
    .collect()
}

struct PointsRun {
    /// Images du clip couvertes, en moyenne par point.
    covered: f64,
    total: usize,
    rms: f64,
    max: f64,
}

/// Suit des points (`track_points`, comme le panneau les pose) ; demi-côtés du motif et de la
/// zone de recherche en pixels 1080p. Juge chaque image analysée contre la vérité.
fn track_points_bench(
    scene: &str,
    dir: &Path,
    truth: &Truth,
    a: Analysis,
    spots: &[Point],
    // Demi-côtés du motif puis de la zone de recherche.
    (feature, search): ((f64, f64), (f64, f64)),
    options: Value,
) -> PointsRun {
    let f = a.width as f64 / truth.width;
    let step = (truth.fps as usize / a.fps).max(1);
    let raw = a.raw(dir);
    let n = frames_of(&raw, a).len();
    let work = work_dir(scene, &raw, a, n);
    let points: Vec<Value> = spots
        .iter()
        .enumerate()
        .map(|(i, &p)| {
            let c = down(p, f);
            json!({ "id": format!("p{i}"), "x": c.x, "y": c.y,
                    "feature_w": feature.0 * f, "feature_h": feature.1 * f,
                    "search_w": search.0 * f, "search_h": search.1 * f })
        })
        .collect();
    let reply = call(
        &work,
        "track_points",
        json!({ "frames": "frames-1.json", "direction": "forward", "points": points,
                "options": options }),
    );
    let _ = std::fs::remove_dir_all(&work);
    let frames = reply["result"]["frames"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let stills: Vec<Point> = spots.iter().map(|&p| truth.to_still(0, p)).collect();
    let mut errors = Vec::new();
    let mut covered = vec![1usize; spots.len()];
    for (k, frame) in frames.iter().enumerate() {
        let j = (k + 1) * step;
        if j >= truth.cameras.len() {
            break;
        }
        for p in frame["points"].as_array().cloned().unwrap_or_default() {
            let i: usize = p["id"].as_str().unwrap_or("p0")[1..].parse().unwrap_or(0);
            let g = |key: &str| p[key].as_f64().expect("nombre");
            let seen = up(Point::new(g("x"), g("y")), f);
            errors.push(seen.distance(truth.to_frame(j, stills[i])));
            covered[i] = (k + 2) * step;
        }
    }
    PointsRun {
        covered: covered.iter().sum::<usize>() as f64 / covered.len() as f64,
        total: truth.cameras.len(),
        rms: rms(&errors),
        max: errors.iter().copied().fold(0.0, f64::max),
    }
}

/// Suivi de points : quatre points, motif de 48 px et zone de recherche de ± 84 px (1080p), à
/// 640, 960 et 1280 px ; puis une zone de 360 × 120 px (un titre) au même moteur, pour la
/// comparer au suivi de zone d'« Accrocher le texte ».
fn points_report(root: &Path, scenes: &[&str]) {
    println!();
    println!("Suivi de points : quatre points, motif 48 × 48 px, recherche ± 84 px (1080p).");
    println!();
    println!("| Plan | Analyse | Réglages | Clip couvert (moyenne) | Écart (RMS / max) |");
    println!("| --- | --- | --- | --- | --- |");
    let widths = [640usize, 960, 1280];
    for &scene in scenes {
        let dir = root.join(scene);
        let truth = Truth::read(&dir.join("truth.json"));
        let mut runs: Vec<(usize, &str, Value)> = widths
            .iter()
            .map(|&w| (w, "sans traitement", json!({})))
            .collect();
        for (width, blur) in [(640, 1.0), (960, 1.0), (960, 2.0), (1280, 2.0)] {
            let label = if blur == 1.0 {
                "flou 1 px"
            } else {
                "flou 2 px"
            };
            runs.push((width, label, json!({ "prefilter": "blur", "blur": blur })));
        }
        if scene == "occultation" {
            runs.push((960, "extrapoler", json!({ "below": "extrapolate" })));
        }
        if scene == "flou" || scene == "marche" {
            runs.push((960, "seuil 70 %", json!({ "threshold": 0.7 })));
            runs.push((960, "motif adapté", json!({ "adapt": true })));
            runs.push((960, "adapter sous le seuil", json!({ "below": "adapt" })));
        }
        for (width, label, options) in runs {
            let a = Analysis { width, fps: 30 };
            let r = track_points_bench(
                scene,
                &dir,
                &truth,
                a,
                &point_spots(scene),
                ((24.0, 24.0), (84.0, 84.0)),
                options,
            );
            println!(
                "| {scene} | {} | {label} | {:.0} / {} | {:.2} / {:.2} px |",
                a.label(),
                r.covered,
                r.total,
                r.rms,
                r.max
            );
        }
    }
    println!();
    println!("Zone de 360 × 120 px (un titre) suivie comme un point, position seule.");
    println!();
    println!("| Plan | Analyse | Clip couvert | Écart (RMS / max) |");
    println!("| --- | --- | --- | --- |");
    for &scene in scenes {
        let dir = root.join(scene);
        let truth = Truth::read(&dir.join("truth.json"));
        let zone = if scene == "marche" {
            Point::new(ZONE.0 - 50.0, ZONE.1)
        } else {
            Point::new(ZONE.0, ZONE.1)
        };
        let spot = truth.to_frame(0, zone);
        let a = Analysis {
            width: 640,
            fps: 30,
        };
        let r = track_points_bench(
            scene,
            &dir,
            &truth,
            a,
            &[spot],
            (
                (ZONE_SIZE.0 / 2.0, ZONE_SIZE.1 / 2.0),
                (ZONE_SIZE.0 / 2.0 + 150.0, ZONE_SIZE.1 / 2.0 + 150.0),
            ),
            json!({ "below": "extrapolate" }),
        );
        println!(
            "| {scene} | {} | {:.0} / {} | {:.2} / {:.2} px |",
            a.label(),
            r.covered,
            r.total,
            r.rms,
            r.max
        );
    }
}

fn main() {
    let root = PathBuf::from(
        std::env::args()
            .nth(1)
            .unwrap_or_else(|| "../quality/clips".into()),
    );
    // `POINTS=1` : seulement le suivi de points (plus rapide).
    if std::env::var("POINTS").is_ok() {
        points_report(&root, &SCENES);
        return;
    }
    let stab_runs = [
        Analysis {
            width: 480,
            fps: 15,
        },
        Analysis {
            width: 480,
            fps: 30,
        },
        Analysis {
            width: 640,
            fps: 30,
        },
    ];
    println!("Stabilisation (lissage 50) : à-coups d'un point du décor sur chaque image du clip.");
    println!();
    println!(
        "| Plan | Brut | Analyse | Mouvement mesuré (p50 / p95) | Non fiables | À-coups après | Recadrage |"
    );
    println!("| --- | --- | --- | --- | --- | --- | --- |");
    for scene in SCENES {
        let dir = root.join(scene);
        let truth =
            Truth::read(&dir.join(std::env::var("TRUTH").unwrap_or_else(|_| "truth.json".into())));
        let before = jerk_before(&truth);
        for a in stab_runs {
            let s = stabilize(scene, &dir, &truth, a);
            println!(
                "| {scene} | {before:.2} px | {} | {:.2} / {:.2} px | {} | {:.2} px | {:.0} % |",
                a.label(),
                s.motion_p50,
                s.motion_p95,
                s.unreliable,
                s.jerk_after,
                s.zoom * 100.0
            );
        }
    }
    println!();
    println!("Suivi d'une zone de 360 × 120 px : écart au vrai sur chaque image du clip.");
    println!();
    println!("| Plan | Analyse | Mode | Clip couvert | Erreur (RMS / max) |");
    println!("| --- | --- | --- | --- | --- |");
    let track_runs = [
        Analysis {
            width: 640,
            fps: 15,
        },
        Analysis {
            width: 640,
            fps: 30,
        },
    ];
    for scene in SCENES {
        let dir = root.join(scene);
        let truth =
            Truth::read(&dir.join(std::env::var("TRUTH").unwrap_or_else(|_| "truth.json".into())));
        for a in track_runs {
            for scale in [false, true] {
                let t = track(scene, &dir, &truth, a, scale);
                println!(
                    "| {scene} | {} | {} | {} / {} | {:.1} / {:.1} px |",
                    a.label(),
                    if scale {
                        "position, taille"
                    } else {
                        "position"
                    },
                    t.covered,
                    t.total,
                    t.rms,
                    t.max
                );
            }
        }
    }
    points_report(&root, &SCENES);
}
