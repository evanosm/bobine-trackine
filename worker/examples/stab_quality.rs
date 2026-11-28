//! Banc du stabilisateur complet (lot T3) : à-coups avant et après par méthode, part de l'image
//! perdue au cadrage, bords vides, et temps de calcul extrapolé à 1 min de 1080p. Lancer depuis
//! `worker/`, après `node scripts/quality/make-clips.mjs` :
//!
//! ```sh
//! cargo run --release --example stab_quality -- ../quality/clips
//! ```
//!
//! Plans : `main`, `flou`, `marche` (FFmpeg, vérité dans `truth.json`, voir `quality.rs`) et
//! `obturateur`, fabriqué ici : une caméra qui tremble vite, filmée par un capteur à obturateur
//! roulant (chaque ligne lue un peu plus tard que la précédente).
//!
//! « À-coups » = moyenne quadratique de la différence seconde de la position d'un point du décor
//! dans l'image de SORTIE, d'image en image (coins à 10 % du bord et centre), en pixels 1080p.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Instant;
use trackine_worker::frames::FrameSet;
use trackine_worker::image::Point;
use trackine_worker::stab::analysis::{Analysis, analyze};
use trackine_worker::stab::motion::Norm;
use trackine_worker::stab::plan::{Framing, Method, Plan, Settings, build};
use trackine_worker::stab::render::{ColorLot, render_frame};

const W: f64 = 1920.0;
const H: f64 = 1080.0;
const AW: usize = 480;
const AH: usize = 270;

/// Où un point du décor apparaît dans l'image `j` du plan (pixels 1080p).
trait Scene {
    fn frames(&self) -> usize;
    fn seen(&self, j: usize, scene: Point) -> Point;
    /// Point du décor vu en `p` (pixels 1080p) à l'image 0.
    fn scene_of(&self, p: Point) -> Point;
}

/// Plans FFmpeg : `p = centre + zoom · R(a) · (s − c)` (voir `quality.rs`).
struct Truth {
    zoom: f64,
    cameras: Vec<(f64, f64, f64)>,
}

impl Truth {
    fn read(path: &Path) -> Truth {
        let text = std::fs::read_to_string(path).expect("truth.json");
        let v: Value = serde_json::from_str(&text).expect("truth.json lisible");
        let num = |v: &Value| v.as_f64().expect("nombre");
        Truth {
            zoom: num(&v["zoom"]),
            cameras: v["frames"]
                .as_array()
                .expect("frames")
                .iter()
                .map(|f| (num(&f["cx"]), num(&f["cy"]), num(&f["a"])))
                .collect(),
        }
    }
}

impl Scene for Truth {
    fn frames(&self) -> usize {
        self.cameras.len()
    }

    fn seen(&self, j: usize, s: Point) -> Point {
        let (cx, cy, a) = self.cameras[j];
        let (sin, cos) = a.sin_cos();
        let (dx, dy) = (s.x - cx, s.y - cy);
        Point::new(
            W / 2.0 + self.zoom * (cos * dx - sin * dy),
            H / 2.0 + self.zoom * (sin * dx + cos * dy),
        )
    }

    fn scene_of(&self, p: Point) -> Point {
        let (cx, cy, a) = self.cameras[0];
        let (sin, cos) = a.sin_cos();
        let (u, v) = ((p.x - W / 2.0) / self.zoom, (p.y - H / 2.0) / self.zoom);
        Point::new(cx + cos * u + sin * v, cy - sin * u + cos * v)
    }
}

/// Plan à obturateur roulant : la ligne `y` de l'image `j` est lue à l'instant
/// `j + ρ·(y/H − ½)` (en images) ; la caméra glisse et tremble vite.
struct Rolling {
    count: usize,
    readout: f64,
}

impl Rolling {
    /// Décalage de la caméra (pixels 1080p) à l'instant `t` (en images à 30 im./s).
    fn camera(t: f64) -> Point {
        let s = t / 30.0;
        Point::new(
            120.0 * s
                + 22.0 * (2.0 * std::f64::consts::PI * 4.1 * s).sin()
                + 9.0 * (2.0 * std::f64::consts::PI * 7.3 * s + 1.0).sin(),
            14.0 * (2.0 * std::f64::consts::PI * 3.3 * s + 0.4).sin()
                + 6.0 * (2.0 * std::f64::consts::PI * 8.9 * s).sin(),
        )
    }
}

impl Scene for Rolling {
    fn frames(&self) -> usize {
        self.count
    }

    fn seen(&self, j: usize, s: Point) -> Point {
        // La ligne où le point apparaît dépend de l'instant où elle est lue : point fixe.
        let mut p = s.minus(Rolling::camera(j as f64));
        for _ in 0..20 {
            let t = j as f64 + self.readout * (p.y / H - 0.5);
            p = s.minus(Rolling::camera(t));
        }
        p
    }

    fn scene_of(&self, p: Point) -> Point {
        let t = self.readout * (p.y / H - 0.5);
        p.plus(Rolling::camera(t))
    }
}

/// Bruit de valeurs à plusieurs octaves (le décor du plan à obturateur roulant).
fn texture(x: f64, y: f64) -> f64 {
    let hash = |i: i64, j: i64, o: i64| -> f64 {
        let mut h = (i.wrapping_mul(73_856_093)
            ^ j.wrapping_mul(19_349_663)
            ^ o.wrapping_mul(83_492_791)) as u64;
        h ^= h >> 13;
        h = h.wrapping_mul(0x5bd1_e995);
        h ^= h >> 15;
        (h & 0xffff) as f64 / 65_535.0
    };
    let mut value = 0.0;
    let mut weight = 0.0;
    for (o, cell) in [(1, 64.0), (2, 24.0), (3, 9.0)] {
        let (u, v) = (x / cell, y / cell);
        let (i, j) = (u.floor() as i64, v.floor() as i64);
        let (fu, fv) = (u - u.floor(), v - v.floor());
        let (su, sv) = (fu * fu * (3.0 - 2.0 * fu), fv * fv * (3.0 - 2.0 * fv));
        let top = hash(i, j, o) * (1.0 - su) + hash(i + 1, j, o) * su;
        let bottom = hash(i, j + 1, o) * (1.0 - su) + hash(i + 1, j + 1, o) * su;
        let w = cell / 64.0;
        value += w * (top * (1.0 - sv) + bottom * sv);
        weight += w;
    }
    value / weight
}

/// Images d'analyse (480 px, gris) du plan à obturateur roulant.
fn rolling_frames(scene: &Rolling) -> Vec<u8> {
    let f = W / AW as f64;
    let mut out = Vec::with_capacity(scene.count * AW * AH);
    for j in 0..scene.count {
        for y in 0..AH {
            // Moyenne de 2 × 2 sous-pixels (réduction par moyenne, comme FFmpeg `area`).
            for x in 0..AW {
                let mut sum = 0.0;
                for (dx, dy) in [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)] {
                    let p = Point::new((x as f64 + dx) * f, (y as f64 + dy) * f);
                    let t = j as f64 + scene.readout * (p.y / H - 0.5);
                    let s = p.plus(Rolling::camera(t));
                    sum += texture(s.x, s.y);
                }
                out.push((sum / 4.0 * 255.0).round().clamp(0.0, 255.0) as u8);
            }
        }
    }
    out
}

/// Pixels 1080p → pixels d'analyse (réduction par moyenne : centres décalés).
fn down(p: Point) -> Point {
    let f = AW as f64 / W;
    Point::new(f * p.x + (f - 1.0) / 2.0, f * p.y + (f - 1.0) / 2.0)
}

/// Analyse d'un lot de 480 px écrit dans un dossier de travail temporaire.
fn analysis_of(name: &str, raw: &[u8], count: usize) -> (Analysis, f64) {
    let dir = std::env::temp_dir().join(format!("trackine-stabq-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("dossier");
    std::fs::write(dir.join("f.raw"), raw).expect("images");
    let header = json!({ "raw": "f.raw", "count": count, "width": AW, "height": AH,
        "format": "gray", "timestamps": (0..count).map(|i| i as f64 / 30.0).collect::<Vec<_>>() });
    std::fs::write(dir.join("f.json"), header.to_string()).expect("en-tête");
    let mut set = FrameSet::open(&dir, "f.json").expect("lot");
    let start = Instant::now();
    let a = analyze(&mut set, false, &mut |_| ()).expect("analyse");
    let seconds = start.elapsed().as_secs_f64();
    let _ = std::fs::remove_dir_all(&dir);
    (a, seconds)
}

fn rms(values: &[f64]) -> f64 {
    (values.iter().map(|v| v * v).sum::<f64>() / values.len().max(1) as f64).sqrt()
}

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

fn probes() -> Vec<Point> {
    [(0.1, 0.1), (0.9, 0.1), (0.1, 0.9), (0.9, 0.9), (0.5, 0.5)]
        .iter()
        .map(|&(u, v)| Point::new(u * W, v * H))
        .collect()
}

/// À-coups moyens des points du décor : bruts (`plan` absent) ou dans la sortie du plan.
fn jerk_of(scene: &dyn Scene, plan: Option<&Plan>) -> f64 {
    let analysis = Norm::new(AW, AH);
    let output = Norm::new(1920, 1080);
    let n = plan.map_or(scene.frames(), |p| p.frames.len().min(scene.frames()));
    let list: Vec<f64> = probes()
        .iter()
        .map(|&probe| {
            let s = scene.scene_of(probe);
            let path: Vec<Point> = (0..n)
                .map(|j| {
                    let p = scene.seen(j, s);
                    match plan {
                        None => p,
                        Some(plan) => {
                            let o = plan.output_of(&plan.frames[j], analysis.to_norm(down(p)));
                            output.to_pixels(o)
                        }
                    }
                })
                .collect();
            jerk(&path)
        })
        .collect();
    list.iter().sum::<f64>() / list.len() as f64
}

fn settings(method: Method, framing: Framing, rolling_shutter: bool) -> Settings {
    Settings {
        method,
        smoothing: 0.5,
        locked: false,
        keep_scale: false,
        framing,
        max_zoom: 1.5,
        extra_zoom: 0.0,
        rolling_shutter,
        synth_range: 6,
        feather: 24.0,
        removed: Vec::new(),
    }
}

const METHODS: [(Method, &str); 4] = [
    (Method::Position, "position"),
    (Method::Similarity, "similitude"),
    (Method::Perspective, "perspective"),
    (Method::Mesh, "déformation locale"),
];

fn report(name: &str, scene: &dyn Scene, analysis: &Analysis, seconds: f64) {
    let before = jerk_of(scene, None);
    println!(
        "### {name} ({} images, analyse {:.2} s, {:.0} pistes)\n",
        analysis.frame_count(),
        seconds,
        analysis.tracks.len()
    );
    println!(
        "| Méthode | Obturateur roulant | À-coups | Recadrage | Image perdue | Calcul du plan |"
    );
    println!("| --- | --- | --- | --- | --- | --- |");
    println!("| brut | | {before:.2} px | | | |");
    let runs: Vec<(Method, &str, bool)> = METHODS
        .iter()
        .map(|&(m, label)| (m, label, false))
        .chain([
            (Method::Similarity, "similitude", true),
            (Method::Mesh, "déformation locale", true),
        ])
        .collect();
    for (method, label, rs) in runs {
        let start = Instant::now();
        let plan = build(analysis, &settings(method, Framing::Auto, rs), &mut |_| ());
        let elapsed = start.elapsed().as_secs_f64();
        let after = jerk_of(scene, Some(&plan));
        let readout = if rs {
            format!("oui (lecture {:.0} %)", plan.readout * 100.0)
        } else {
            "non".into()
        };
        println!(
            "| {label} | {readout} | {after:.2} px | {:.0} %{} | {:.0} % | {:.2} s |",
            plan.zoom * 100.0,
            if plan.zoom_capped { " (plafond)" } else { "" },
            plan.cropped() * 100.0,
            elapsed
        );
    }
    let bare = build(
        analysis,
        &settings(Method::Similarity, Framing::None, false),
        &mut |_| (),
    );
    let synth = build(
        analysis,
        &settings(Method::Similarity, Framing::Synthesize, false),
        &mut |_| (),
    );
    let crop = build(
        analysis,
        &settings(Method::Similarity, Framing::Crop, false),
        &mut |_| (),
    );
    println!(
        "\nSimilitude, cadrage : stabiliser seulement {:.1} % de bords vides ; bords synthétisés {:.2} % ; recadrer {:.0} % de l'image perdue (bandes noires, sans agrandir).\n",
        bare.uncovered() * 100.0,
        synth.uncovered() * 100.0,
        crop.cropped() * 100.0
    );
}

/// Temps de rendu d'une image 1080p par méthode et cadrage, extrapolé à 1 min à 30 im./s.
fn render_times(analysis: &Analysis) {
    let (w, h) = (1920, 1080);
    let n = 13;
    let mut seed: u32 = 1;
    let frames: Vec<Vec<u8>> = (0..n)
        .map(|_| {
            (0..w * h * 4)
                .map(|_| {
                    seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    (seed >> 24) as u8
                })
                .collect()
        })
        .collect();
    let lot = ColorLot {
        width: w,
        height: h,
        timestamps: (0..n).map(|i| 1.0 + i as f64 / 30.0).collect(),
        frames,
    };
    println!("| Méthode | Cadrage | Rendu d'une image 1080p | 1 min à 30 im./s (calcul seul) |");
    println!("| --- | --- | --- | --- |");
    for (method, label) in METHODS {
        for (framing, flabel) in [
            (Framing::Auto, "recadrer et agrandir"),
            (Framing::Synthesize, "bords synthétisés"),
        ] {
            let plan = build(analysis, &settings(method, framing, false), &mut |_| ());
            let runs = 4;
            let start = Instant::now();
            for _ in 0..runs {
                let _ = render_frame(&plan, &lot, &lot.timestamps, n / 2, w, h);
            }
            let per = start.elapsed().as_secs_f64() / runs as f64;
            println!(
                "| {label} | {flabel} | {:.0} ms | {:.0} s |",
                per * 1000.0,
                per * 1800.0
            );
        }
    }
}

fn main() {
    let root = PathBuf::from(
        std::env::args()
            .nth(1)
            .unwrap_or_else(|| "../quality/clips".into()),
    );
    let mut first: Option<Analysis> = None;
    for name in ["main", "flou", "marche"] {
        let dir = root.join(name);
        let truth = Truth::read(&dir.join("truth.json"));
        let raw = std::fs::read(dir.join("480-30.raw")).expect("480-30.raw");
        let count = raw.len() / (AW * AH);
        let (analysis, seconds) = analysis_of(name, &raw, count);
        report(name, &truth, &analysis, seconds);
        first.get_or_insert(analysis);
    }
    let rolling = Rolling {
        count: 120,
        readout: 0.8,
    };
    let raw = rolling_frames(&rolling);
    let (analysis, seconds) = analysis_of("obturateur", &raw, rolling.count);
    report(
        "obturateur (lecture 80 % d'image)",
        &rolling,
        &analysis,
        seconds,
    );
    if let Some(a) = first {
        render_times(&a);
    }
}
