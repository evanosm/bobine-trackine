//! Banc de qualité du suivi de masque (lot T2) : une forme texturée qui bouge sur un fond texturé,
//! filmée par la caméra à la main de `scripts/quality/make-clips.mjs` (plan `main` : tremblement de
//! 1 à 9 Hz, roulis, panoramique lent, deux images à 120 im./s mélangées pour le flou de bougé),
//! rendue en Rust (aucun FFmpeg), suivie par le protocole (`track_mask`) comme dans Bobine. Lancer
//! depuis `worker/` :
//!
//! ```sh
//! cargo run --release --example mask_quality
//! ```
//!
//! Le masque est posé sur le contour de la forme à la première image. Mesure : écart des sommets
//! du tracé suivi (le modèle de chaque image appliqué au tracé de départ) à leur vraie place, sur
//! chaque image analysée (30 im./s, 960 × 540 comme le plugin), en pixels d'une image 1080p.

use nalgebra::{Matrix3, Vector3};
use rayon::prelude::*;
use serde_json::{Value, json};
use std::f64::consts::{PI, TAU};
use std::path::{Path, PathBuf};
use std::time::Instant;
use trackine_worker::image::{GrayFrame, Point};
use trackine_worker::protocol::handle_line;

/// Images analysées : 960 × 540 (la moitié d'une image 1080p), 30 im./s pendant 4 s.
const WIDTH: usize = 960;
const HEIGHT: usize = 540;
const TO_1080P: f64 = 2.0;
const FPS: f64 = 30.0;
const FRAMES: usize = 120;
/// Caméra de `make-clips.mjs` : pixels 1080p par pixel de l'image fixe, et plan `main`.
const ZOOM: f64 = 1.5;
const PAN: f64 = 60.0;
const SHAKE_X: [[f64; 3]; 3] = [[9.0, 1.3, 0.4], [6.0, 3.1, 1.1], [3.0, 6.7, 2.0]];
const SHAKE_Y: [[f64; 3]; 3] = [[7.0, 1.7, 2.2], [5.0, 4.3, 0.3], [2.0, 8.9, 1.7]];
const ROLL: [[f64; 3]; 2] = [[0.6, 1.1, 0.0], [0.3, 3.7, 0.5]];

fn sines(terms: &[[f64; 3]], t: f64) -> f64 {
    terms
        .iter()
        .map(|[amp, f, p]| amp * (TAU * f * t + p).sin())
        .sum()
}

/// Image fixe → pixels 1080p à l'instant `t` : `p = (960, 540) + zoom · R(a) · (s − c)`.
fn camera(t: f64) -> Matrix3<f64> {
    let cx = 960.0 + (PAN * (t - 2.0) + sines(&SHAKE_X, t)) / ZOOM;
    let cy = 540.0 + sines(&SHAKE_Y, t) / ZOOM;
    let a = sines(&ROLL, t) * PI / 180.0;
    let (s, c) = a.sin_cos();
    let to = Matrix3::new(1.0, 0.0, -cx, 0.0, 1.0, -cy, 0.0, 0.0, 1.0);
    let rot = Matrix3::new(
        ZOOM * c,
        -ZOOM * s,
        960.0,
        ZOOM * s,
        ZOOM * c,
        540.0,
        0.0,
        0.0,
        1.0,
    );
    rot * to
}

/// Mouvement propre de la forme : sa place dans l'image fixe à l'instant `t` (repère de la forme,
/// centré sur elle → image fixe).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Motion {
    Translation,
    Rotation,
    Scale,
    Perspective,
}

fn object(motion: Motion, t: f64) -> Matrix3<f64> {
    let place = |x: f64, y: f64| Matrix3::new(1.0, 0.0, x, 0.0, 1.0, y, 0.0, 0.0, 1.0);
    let turn = |a: f64| {
        let (s, c) = a.sin_cos();
        Matrix3::new(c, -s, 0.0, s, c, 0.0, 0.0, 0.0, 1.0)
    };
    let grow = |k: f64| Matrix3::new(k, 0.0, 0.0, 0.0, k, 0.0, 0.0, 0.0, 1.0);
    let drift = place(
        900.0 + 60.0 * t + 20.0 * (TAU * 0.7 * t).sin(),
        560.0 + 25.0 * (TAU * 0.5 * t).sin(),
    );
    match motion {
        Motion::Translation => drift,
        // 20° par seconde, 80° en tout.
        Motion::Rotation => drift * turn(0.35 * t),
        // De 100 % à 148 %, en tournant un peu.
        Motion::Scale => drift * turn(0.1 * t) * grow(1.0 + 0.12 * t),
        // Un panneau qui pivote : la fuite passe de 0 à ±20 % de part et d'autre de la forme.
        Motion::Perspective => {
            let gx = 0.0015 * (TAU * 0.25 * t).sin();
            let gy = 0.001 * (1.0 - (TAU * 0.25 * t).cos());
            let tilt = Matrix3::new(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, gx, gy, 1.0);
            drift * turn(0.1 * t) * tilt
        }
    }
}

fn apply(m: &Matrix3<f64>, p: Point) -> Point {
    let v = m * Vector3::new(p.x, p.y, 1.0);
    Point::new(v.x / v.z, v.y / v.z)
}

/// Contour de la forme (repère de la forme, pixels de l'image fixe) : un octogone de 280 × 200.
fn outline() -> Vec<Point> {
    (0..8)
        .map(|i| {
            let a = TAU * (i as f64 + 0.5) / 8.0;
            Point::new(150.0 * a.cos(), 108.0 * a.sin())
        })
        .collect()
}

fn inside(poly: &[Point], p: Point) -> bool {
    let mut inside = false;
    for i in 0..poly.len() {
        let a = poly[i];
        let b = poly[(i + poly.len() - 1) % poly.len()];
        if (a.y > p.y) != (b.y > p.y) && p.x < a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x) {
            inside = !inside;
        }
    }
    inside
}

/// Bruit de valeurs lissé (comme `synthetic.rs`) : une texture définie partout, sans bord.
fn noise(seed: u64, x: f64, y: f64) -> f64 {
    let lattice = |i: i64, j: i64| {
        let mut h = (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ (j as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F)
            ^ seed.wrapping_mul(0x1656_67B1_9E37_79F9);
        h ^= h >> 33;
        h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
        h ^= h >> 33;
        (h >> 11) as f64 / (1u64 << 53) as f64
    };
    let (x0, y0) = (x.floor(), y.floor());
    let fade = |t: f64| t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
    let (u, v) = (fade(x - x0), fade(y - y0));
    let (i, j) = (x0 as i64, y0 as i64);
    let top = lattice(i, j) + (lattice(i + 1, j) - lattice(i, j)) * u;
    let bottom = lattice(i, j + 1) + (lattice(i + 1, j + 1) - lattice(i, j + 1)) * u;
    top + (bottom - top) * v
}

fn texture(seed: u64, x: f64, y: f64) -> f64 {
    0.1 + 0.8 * (0.6 * noise(seed, x / 9.0, y / 9.0) + 0.4 * noise(seed + 1, x / 4.0, y / 4.0))
}

/// Une image analysée : deux instants à 120 im./s mélangés (flou de bougé), bruit de capteur.
fn render(motion: Motion, index: usize, shape: &[Point]) -> GrayFrame {
    let times = [index as f64 / FPS, index as f64 / FPS + 1.0 / 120.0];
    // Pixel analysé → image fixe, puis → repère de la forme, pour chaque instant.
    let maps: Vec<(Matrix3<f64>, Matrix3<f64>)> = times
        .iter()
        .map(|&t| {
            let to_still = camera(t).try_inverse().unwrap_or_else(Matrix3::identity);
            let to_shape = object(motion, t)
                .try_inverse()
                .unwrap_or_else(Matrix3::identity);
            (to_still, to_shape)
        })
        .collect();
    let rows: Vec<Vec<u8>> = (0..HEIGHT)
        .into_par_iter()
        .map(|y| {
            (0..WIDTH)
                .map(|x| {
                    let p = Point::new(x as f64 * TO_1080P, y as f64 * TO_1080P);
                    let mut v = 0.0;
                    for (to_still, to_shape) in &maps {
                        let s = apply(to_still, p);
                        let u = apply(to_shape, s);
                        v += if inside(shape, u) {
                            texture(77, u.x + 5000.0, u.y)
                        } else {
                            texture(5, s.x, s.y)
                        };
                    }
                    v /= maps.len() as f64;
                    // Bruit de capteur déterministe (± 2 niveaux environ).
                    let grain = noise(900 + index as u64, x as f64 * 0.9, y as f64 * 0.9) - 0.5;
                    ((v * 255.0 + 4.0 * grain).round()).clamp(0.0, 255.0) as u8
                })
                .collect()
        })
        .collect();
    let data = rows.into_iter().flatten().collect();
    GrayFrame::new(WIDTH, HEIGHT, data).expect("image")
}

/// Vraie place des sommets dans l'image analysée (moyenne des deux instants mélangés).
fn truth(motion: Motion, index: usize, shape: &[Point]) -> Vec<Point> {
    let times = [index as f64 / FPS, index as f64 / FPS + 1.0 / 120.0];
    shape
        .iter()
        .map(|&u| {
            let sum = times.iter().fold(Point::default(), |acc, &t| {
                acc.plus(apply(&(camera(t) * object(motion, t)), u))
            });
            sum.scale(1.0 / times.len() as f64 / TO_1080P)
        })
        .collect()
}

fn work_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join("trackine-mask-bench").join(name);
    std::fs::create_dir_all(&dir).expect("dossier de travail");
    dir
}

fn write_frames(dir: &Path, frames: &[GrayFrame]) {
    let raw: Vec<u8> = frames.iter().flat_map(|f| f.data.iter().copied()).collect();
    std::fs::write(dir.join("frames-1.raw"), raw).expect("écriture des images");
    let header = json!({
        "raw": "frames-1.raw",
        "count": frames.len(),
        "width": WIDTH,
        "height": HEIGHT,
        "format": "gray",
        "timestamps": (0..frames.len()).map(|i| i as f64 / FPS).collect::<Vec<_>>(),
    });
    std::fs::write(dir.join("frames-1.json"), header.to_string()).expect("écriture de l'en-tête");
}

fn main() {
    let shape = outline();
    let cases = [
        ("translation", Motion::Translation, "position"),
        ("translation", Motion::Translation, "perspective"),
        ("rotation", Motion::Rotation, "rotation"),
        ("échelle", Motion::Scale, "similarity"),
        ("perspective", Motion::Perspective, "affine"),
        ("perspective", Motion::Perspective, "perspective"),
    ];
    println!(
        "{FRAMES} images {WIDTH} × {HEIGHT} à {FPS} im./s, caméra `main`, écarts en px 1080p\n\n\
         | Mouvement | Méthode | Couvert | Écart des sommets (RMS / max) | Temps |\n\
         | --- | --- | --- | --- | --- |"
    );
    let mut rendered: Option<(Motion, PathBuf)> = None;
    for (name, motion, method) in cases {
        if rendered.as_ref().is_none_or(|(m, _)| *m != motion) {
            let dir = work_dir(name);
            let frames: Vec<GrayFrame> = (0..FRAMES).map(|i| render(motion, i, &shape)).collect();
            write_frames(&dir, &frames);
            rendered = Some((motion, dir));
        }
        let Some((_, dir)) = rendered.clone() else {
            continue;
        };
        let start = truth(motion, 0, &shape);
        let outline: Vec<Value> = start
            .iter()
            .map(|p| json!({ "x": p.x, "y": p.y }))
            .collect();
        let line = json!({ "id": 1, "method": "track_mask", "params": {
            "frames": "frames-1.json", "direction": "forward", "outline": outline, "method": method,
        }})
        .to_string();
        let clock = Instant::now();
        let mut reply = Value::Null;
        handle_line(&dir, &line, &mut |v| reply = v);
        let seconds = clock.elapsed().as_secs_f64();
        let Some(frames) = reply["result"]["frames"].as_array() else {
            println!("| {name} | {method} | erreur {} | — | — |", reply["error"]);
            continue;
        };
        let (mut sum, mut count, mut worst) = (0.0, 0usize, 0.0f64);
        for f in frames {
            let m: Vec<f64> = f["m"]
                .as_array()
                .map(|a| a.iter().filter_map(Value::as_f64).collect())
                .unwrap_or_default();
            let Ok(m) = <[f64; 9]>::try_from(m) else {
                continue;
            };
            let h = Matrix3::from_row_slice(&m);
            let index = (f["t"].as_f64().unwrap_or(0.0) * FPS).round() as usize;
            for (p, real) in start.iter().zip(truth(motion, index, &shape)) {
                let e = apply(&h, *p).distance(real) * TO_1080P;
                sum += e * e;
                count += 1;
                worst = worst.max(e);
            }
        }
        let rms = (sum / count.max(1) as f64).sqrt();
        println!(
            "| {name} | {method} | {} / {FRAMES} | {rms:.2} / {worst:.2} px | {seconds:.1} s |",
            frames.len() + 1
        );
    }
}
