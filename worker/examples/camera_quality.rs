//! Banc de qualité de la caméra 3D : la pièce de synthèse (`camera::scene`) filmée par une caméra
//! connue, rendue en Rust (aucun FFmpeg), résolue par le protocole (`camera_solve`) comme dans
//! Bobine. Lancer depuis `worker/` :
//!
//! ```sh
//! cargo run --release --example camera_quality            # 300 images de 480 × 270
//! cargo run --release --example camera_quality -- 120     # autre nombre d'images
//! DETAIL=1 cargo run --release --example camera_quality   # écarts image par image
//! ```
//!
//! Mesures : erreur de reprojection (moyenne, quadratique), dérive de la trajectoire après
//! alignement de similitude (écart maximal et quadratique en % du chemin parcouru), écart
//! d'orientation maximal (degrés, la première caméra servant de repère aux deux), erreur de
//! focale, temps de calcul du programme natif seul (rendu des images à part).

use nalgebra::{Quaternion, UnitQuaternion, Vector3};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Instant;
use trackine_worker::camera::scene::{
    Move, Scene, aligned_errors, path_length, render_clip, trajectory, trajectory_error,
};
use trackine_worker::image::GrayFrame;
use trackine_worker::protocol::handle_line;

const WIDTH: usize = 480;
const HEIGHT: usize = 270;
/// Focale vraie : 0,9 fois la largeur (champ horizontal de 58°).
const FOCAL: f64 = 432.0;

/// Aspect des images.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Look {
    /// Rendu net.
    Clean,
    /// Bruit de capteur (écart type 3 niveaux de gris sur 255).
    Noisy,
    /// Pièce toute grise.
    Bare,
}

struct Case {
    name: &'static str,
    kind: Move,
    look: Look,
    focal_mode: &'static str,
}

fn case(name: &'static str, kind: Move, look: Look, focal_mode: &'static str) -> Case {
    Case {
        name,
        kind,
        look,
        focal_mode,
    }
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
        .join("trackine-camera-bench")
        .join(name);
    std::fs::create_dir_all(&dir).expect("dossier de travail");
    dir
}

/// Écrit le lot comme Bobine (`frames-1.json` + `frames-1.raw`).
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

fn num(v: &Value) -> f64 {
    v.as_f64().unwrap_or(0.0)
}

fn main() {
    let frames: usize = std::env::args()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(300);
    let detail = std::env::var_os("DETAIL").is_some();
    let cases = [
        case("travelling", Move::Travelling, Look::Clean, "fixed_known"),
        case("travelling", Move::Travelling, Look::Clean, "fixed_unknown"),
        case(
            "pano + translation",
            Move::PanTranslate,
            Look::Clean,
            "fixed_known",
        ),
        case(
            "pano + translation",
            Move::PanTranslate,
            Look::Clean,
            "fixed_unknown",
        ),
        case(
            "pano + translation",
            Move::PanTranslate,
            Look::Clean,
            "varying",
        ),
        case("main", Move::Handheld, Look::Clean, "fixed_known"),
        case("main", Move::Handheld, Look::Clean, "fixed_unknown"),
        case("main, bruit", Move::Handheld, Look::Noisy, "fixed_unknown"),
        case("pano + zoom", Move::PanZoom, Look::Clean, "varying"),
        case(
            "travelling avant + zoom",
            Move::DollyZoom,
            Look::Clean,
            "varying",
        ),
        case(
            "rotation seule",
            Move::RotationOnly,
            Look::Clean,
            "fixed_unknown",
        ),
        case(
            "sans texture",
            Move::PanTranslate,
            Look::Bare,
            "fixed_unknown",
        ),
    ];
    println!(
        "{frames} images {WIDTH} × {HEIGHT}, focale vraie {FOCAL} px\n\n\
         | Plan | Focale | Résultat | Reprojection (moy. / RMS) | Dérive (max / RMS) | Orientation (max) | Focale | Temps |\n\
         | --- | --- | --- | --- | --- | --- | --- | --- |"
    );
    let mut rendered: Option<(Move, Look, PathBuf)> = None;
    for case in &cases {
        if rendered
            .as_ref()
            .is_none_or(|(k, l, _)| *k != case.kind || *l != case.look)
        {
            let dir = work_dir(&format!("{:?}-{:?}", case.kind, case.look));
            let scene = if case.look == Look::Bare {
                Scene::bare_room()
            } else {
                Scene::room()
            };
            let mut images = render_clip(&scene, case.kind, frames, WIDTH, HEIGHT, FOCAL);
            if case.look == Look::Noisy {
                for (i, image) in images.iter_mut().enumerate() {
                    add_noise(image, i, 3.0);
                }
            }
            write_frames(&dir, &images);
            rendered = Some((case.kind, case.look, dir));
        }
        let Some((_, _, dir)) = rendered.clone() else {
            continue;
        };
        let mut params = json!({ "frames": "frames-1.json", "focal_mode": case.focal_mode });
        if case.focal_mode == "fixed_known" {
            params["focal"] = json!(FOCAL);
        }
        let start = Instant::now();
        let answer = call(&dir, "camera_solve", params);
        let seconds = start.elapsed().as_secs_f64();
        let r = &answer["result"];
        let status = r["status"].as_str().unwrap_or("erreur").to_string();
        let reason = r["reason"]
            .as_str()
            .map(|s| format!(" ({s})"))
            .unwrap_or_default();
        let truth = trajectory(case.kind, frames);
        let (mut drift, mut orientation, mut focal) =
            ("—".to_string(), "—".to_string(), "—".to_string());
        if let Some(cams) = r["frames"].as_array().filter(|c| !c.is_empty()) {
            let est: Vec<Vector3<f64>> = cams
                .iter()
                .map(|c| {
                    Vector3::new(
                        num(&c["position"][0]),
                        num(&c["position"][1]),
                        num(&c["position"][2]),
                    )
                })
                .collect();
            let real: Vec<Vector3<f64>> = truth.iter().map(|(p, _)| p.center()).collect();
            let length = path_length(&real);
            if status == "solved" {
                let (rms, max) = trajectory_error(&est, &real);
                drift = format!(
                    "{:.2} % / {:.2} %",
                    100.0 * max / length,
                    100.0 * rms / length
                );
                if detail {
                    let e = aligned_errors(&est, &real);
                    let every: Vec<String> = (0..e.len())
                        .step_by(if detail { 5 } else { 15 })
                        .map(|i| format!("{i}:{:.2}", 100.0 * e[i] / length))
                        .collect();
                    eprintln!(
                        "{} {} : dérive % {}",
                        case.name,
                        case.focal_mode,
                        every.join(" ")
                    );
                }
            }
            // Orientation de chaque caméra par rapport à la première, estimée contre vraie.
            let to_world0 = truth[0].0.r.transpose();
            let worst = cams
                .iter()
                .zip(&truth)
                .map(|(c, (pose, _))| {
                    let q = &c["rotation"];
                    let est = UnitQuaternion::from_quaternion(Quaternion::new(
                        num(&q[0]),
                        num(&q[1]),
                        num(&q[2]),
                        num(&q[3]),
                    ));
                    let real =
                        UnitQuaternion::from_matrix(&(to_world0.transpose() * pose.r.transpose()));
                    est.angle_to(&real).to_degrees()
                })
                .fold(0.0, f64::max);
            orientation = format!("{worst:.2}°");
            // Focale : écart relatif moyen sur toutes les images (zoom compris).
            let errs: Vec<f64> = cams
                .iter()
                .zip(&truth)
                .map(|(c, (_, zoom))| (num(&c["focal"]) / (FOCAL * zoom) - 1.0).abs())
                .collect();
            focal = format!(
                "{:.1} %",
                100.0 * errs.iter().sum::<f64>() / errs.len() as f64
            );
        }
        let error = format!(
            "{:.2} / {:.2} px",
            num(&r["error"]["mean"]),
            num(&r["error"]["rms"])
        );
        let points = r["points"].as_array().map_or(0, Vec::len);
        let unsolved = r["frames"].as_array().map_or(0, |c| {
            c.iter().filter(|f| f["solved"] == json!(false)).count()
        });
        println!(
            "| {} | {} | {status}{reason}, {points} points, {unsolved} non résolues | {error} | {drift} | {orientation} | {focal} | {seconds:.1} s |",
            case.name, case.focal_mode
        );
    }
}
