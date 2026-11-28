//! Banc de qualité du suivi de surface (lot T4) : une affiche ou un écran posé dans la pièce de
//! synthèse (`camera::scene`), filmé par une caméra connue, rendu en Rust (aucun FFmpeg), suivi
//! par le protocole (`track_surface`) comme dans Bobine. Les vrais coins sont ceux du panneau
//! projetés par la vraie caméra. Lancer depuis `worker/` :
//!
//! ```sh
//! cargo run --release --example surface_quality            # 300 images de 960 × 540
//! cargo run --release --example surface_quality -- 120     # autre nombre d'images
//! DETAIL=1 cargo run --release --example surface_quality   # écart image par image
//! ```
//!
//! Écarts aux coins en pixels d'une image 1080p (les images d'analyse font 960 px de large :
//! écart mesuré × 2) : moyenne sur toutes les images et tous les coins, pire coin, dernière image.

use nalgebra::Vector3;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Instant;
use trackine_worker::camera::math::Lens;
use trackine_worker::camera::scene::{Move, Scene, trajectory};
use trackine_worker::image::{GrayFrame, Point};
use trackine_worker::protocol::handle_line;

const WIDTH: usize = 960;
const HEIGHT: usize = 540;
/// Focale vraie : 0,9 fois la largeur (champ horizontal de 58°).
const FOCAL: f64 = 864.0;
/// Pixels 1080p par pixel d'analyse.
const TO_1080: f64 = 1920.0 / WIDTH as f64;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Surface {
    /// Affiche de 3 × 2 unités sur le mur du fond (z = 14).
    Poster,
    /// Écran de 2 × 1,2 unités flottant devant le décor (z = 7) : parallaxe avec le fond.
    Screen,
    /// Le même écran, texture trois fois moins fine : peu de détails dedans, des bords contrastés.
    PlainScreen,
}

struct Case {
    name: &'static str,
    kind: Move,
    surface: Surface,
    noisy: bool,
    backward: bool,
}

/// Bruit gaussien déterministe (hachage du pixel et de l'image, puis Box-Muller).
fn add_noise(frame: &mut GrayFrame, index: usize, sigma: f64) {
    let hash = |k: u64| -> f64 {
        let mut h = k.wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ (index as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F);
        h ^= h >> 33;
        h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
        h ^= h >> 33;
        ((h >> 11) as f64 / (1u64 << 53) as f64).max(1e-12)
    };
    for (i, v) in frame.data.iter_mut().enumerate() {
        let (u1, u2) = (hash(2 * i as u64), hash(2 * i as u64 + 1));
        let g = (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos();
        *v = (f64::from(*v) + sigma * g).round().clamp(0.0, 255.0) as u8;
    }
}

fn work_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join("trackine-surface-bench")
        .join(name);
    std::fs::create_dir_all(&dir).expect("dossier de travail");
    dir
}

fn write_frames(dir: &Path, frames: &[GrayFrame]) {
    let mut raw = Vec::with_capacity(WIDTH * HEIGHT * frames.len());
    for f in frames {
        raw.extend_from_slice(&f.data);
    }
    std::fs::write(dir.join("frames-1.raw"), raw).expect("écriture des images");
    let timestamps: Vec<f64> = (0..frames.len()).map(|i| i as f64 / 30.0).collect();
    let header = json!({
        "raw": "frames-1.raw",
        "count": frames.len(),
        "width": WIDTH,
        "height": HEIGHT,
        "format": "gray",
        "timestamps": timestamps,
    });
    std::fs::write(dir.join("frames-1.json"), header.to_string()).expect("écriture de l'en-tête");
}

fn call(dir: &Path, method: &str, params: Value) -> Value {
    let line = json!({ "id": 1, "method": method, "params": params }).to_string();
    let mut last = Value::Null;
    handle_line(dir, &line, &mut |v| last = v);
    last
}

/// La pièce avec sa surface, et les quatre coins de la surface dans le monde.
fn scene_with(surface: Surface) -> (Scene, [Vector3<f64>; 4]) {
    let mut scene = Scene::room();
    let corners = match surface {
        Surface::Poster => scene.add_panel(
            Vector3::new(-1.5, -2.6, 13.99),
            Vector3::x(),
            Vector3::y(),
            (3.0, 2.0),
            (41, 25.0),
        ),
        Surface::Screen | Surface::PlainScreen => scene.add_panel(
            Vector3::new(-1.0, -1.6, 7.0),
            Vector3::x(),
            Vector3::y(),
            (2.0, 1.2),
            (
                42,
                if surface == Surface::Screen {
                    80.0
                } else {
                    25.0
                },
            ),
        ),
    };
    (scene, corners)
}

fn main() {
    let frames: usize = std::env::args()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(300);
    let detail = std::env::var_os("DETAIL").is_some();
    let case = |name, kind, surface, noisy, backward| Case {
        name,
        kind,
        surface,
        noisy,
        backward,
    };
    let cases = [
        case(
            "affiche, main",
            Move::Handheld,
            Surface::Poster,
            false,
            false,
        ),
        case(
            "affiche, main, bruit",
            Move::Handheld,
            Surface::Poster,
            true,
            false,
        ),
        case(
            "affiche, main, en arrière",
            Move::Handheld,
            Surface::Poster,
            false,
            true,
        ),
        case(
            "affiche, pano + translation",
            Move::PanTranslate,
            Surface::Poster,
            false,
            false,
        ),
        case(
            "écran, travelling",
            Move::Travelling,
            Surface::Screen,
            false,
            false,
        ),
        case("écran, main", Move::Handheld, Surface::Screen, false, false),
        case(
            "écran peu détaillé, travelling",
            Move::Travelling,
            Surface::PlainScreen,
            false,
            false,
        ),
    ];
    println!(
        "{frames} images {WIDTH} × {HEIGHT}, écarts en pixels 1080p\n\n\
         | Plan | Images suivies | Écart moyen | Pire coin | Dernière image | Temps |\n\
         | --- | --- | --- | --- | --- | --- |"
    );
    for case in &cases {
        let (scene, world) = scene_with(case.surface);
        let path = trajectory(case.kind, frames);
        let lens = Lens {
            f: FOCAL,
            cx: (WIDTH as f64 - 1.0) / 2.0,
            cy: (HEIGHT as f64 - 1.0) / 2.0,
        };
        let truth: Vec<[Point; 4]> = path
            .iter()
            .map(|(pose, _)| {
                world.map(|x| {
                    lens.project(pose, &x)
                        .unwrap_or(Point::new(f64::NAN, f64::NAN))
                })
            })
            .collect();
        let dir = work_dir(&format!(
            "{:?}-{:?}-{}",
            case.kind, case.surface, case.noisy
        ));
        let mut images: Vec<GrayFrame> = path
            .iter()
            .map(|(pose, _)| scene.render(pose, &lens, WIDTH, HEIGHT))
            .collect();
        if case.noisy {
            for (i, image) in images.iter_mut().enumerate() {
                add_noise(image, i, 3.0);
            }
        }
        write_frames(&dir, &images);
        let first = if case.backward { frames - 1 } else { 0 };
        let start = truth[first].map(|p| [p.x, p.y]);
        let direction = if case.backward { "backward" } else { "forward" };
        let clock = Instant::now();
        let answer = call(
            &dir,
            "track_surface",
            json!({ "frames": "frames-1.json", "direction": direction, "corners": start }),
        );
        let seconds = clock.elapsed().as_secs_f64();
        let found = answer["result"]["frames"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let (mut sum, mut count, mut worst, mut last) = (0.0, 0usize, 0.0f64, 0.0);
        let mut every = Vec::new();
        for (n, f) in found.iter().enumerate() {
            let index = if case.backward { frames - 2 - n } else { n + 1 };
            let mut frame_worst = 0.0f64;
            for (k, real) in truth[index].iter().enumerate() {
                let c = &f["corners"][k];
                let p = Point::new(c[0].as_f64().unwrap_or(0.0), c[1].as_f64().unwrap_or(0.0));
                let e = p.distance(*real) * TO_1080;
                sum += e;
                count += 1;
                frame_worst = frame_worst.max(e);
            }
            worst = worst.max(frame_worst);
            last = frame_worst;
            if n % 10 == 0 {
                every.push(format!("{index}:{frame_worst:.2}"));
            }
        }
        if detail {
            eprintln!("{} : {}", case.name, every.join(" "));
        }
        let error = answer["error"]["code"].as_str().unwrap_or("");
        println!(
            "| {} | {} / {}{} | {:.2} px | {:.2} px | {:.2} px | {:.1} s |",
            case.name,
            found.len(),
            frames - 1,
            if error.is_empty() {
                String::new()
            } else {
                format!(" ({error})")
            },
            sum / count.max(1) as f64,
            worst,
            last,
            seconds,
        );
    }
}
