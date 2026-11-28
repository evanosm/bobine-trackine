//! Banc de qualité de la caméra 3D : la pièce de synthèse (`camera::scene`) filmée par une caméra
//! connue, rendue en Rust (aucun FFmpeg), résolue par le protocole (`camera_solve`) comme dans
//! Bobine. Lancer depuis `worker/` :
//!
//! ```sh
//! cargo run --release --example camera_quality            # 300 images de 480 × 270
//! cargo run --release --example camera_quality -- 120     # autre nombre d'images
//! ```
//!
//! Mesures : erreur de reprojection (moyenne, quadratique), dérive de la trajectoire après
//! alignement de similitude (écart maximal et quadratique en % du chemin parcouru), erreur de
//! focale, temps de calcul du programme natif seul (rendu des images à part).

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Instant;
use trackine_worker::camera::scene::{
    Move, Scene, aligned_errors, path_length, render_clip, trajectory, trajectory_error,
};
use trackine_worker::protocol::handle_line;

const WIDTH: usize = 480;
const HEIGHT: usize = 270;
/// Focale vraie : 0,9 fois la largeur (champ horizontal de 58°).
const FOCAL: f64 = 432.0;

struct Case {
    name: &'static str,
    kind: Move,
    bare: bool,
    focal_mode: &'static str,
}

fn work_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join("trackine-camera-bench")
        .join(name);
    std::fs::create_dir_all(&dir).expect("dossier de travail");
    dir
}

/// Écrit le lot comme Bobine (`frames-1.json` + `frames-1.raw`).
fn write_frames(dir: &Path, frames: &[trackine_worker::image::GrayFrame]) {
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

fn main() {
    let frames: usize = std::env::args()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(300);
    let cases = [
        Case {
            name: "travelling",
            kind: Move::Travelling,
            bare: false,
            focal_mode: "fixed_known",
        },
        Case {
            name: "travelling",
            kind: Move::Travelling,
            bare: false,
            focal_mode: "fixed_unknown",
        },
        Case {
            name: "pano+translation",
            kind: Move::PanTranslate,
            bare: false,
            focal_mode: "fixed_known",
        },
        Case {
            name: "pano+translation",
            kind: Move::PanTranslate,
            bare: false,
            focal_mode: "fixed_unknown",
        },
        Case {
            name: "main",
            kind: Move::Handheld,
            bare: false,
            focal_mode: "fixed_known",
        },
        Case {
            name: "main",
            kind: Move::Handheld,
            bare: false,
            focal_mode: "fixed_unknown",
        },
        Case {
            name: "travelling+zoom",
            kind: Move::DollyZoom,
            bare: false,
            focal_mode: "varying",
        },
        Case {
            name: "pano+zoom",
            kind: Move::PanZoom,
            bare: false,
            focal_mode: "varying",
        },
        Case {
            name: "pano+translation",
            kind: Move::PanTranslate,
            bare: false,
            focal_mode: "varying",
        },
        Case {
            name: "rotation seule",
            kind: Move::RotationOnly,
            bare: false,
            focal_mode: "fixed_unknown",
        },
        Case {
            name: "sans texture",
            kind: Move::PanTranslate,
            bare: true,
            focal_mode: "fixed_unknown",
        },
    ];
    println!(
        "{frames} images {WIDTH} × {HEIGHT}, focale vraie {FOCAL} px\n\n\
         | Plan | Focale | État | Reprojection (moy. / RMS) | Dérive max / RMS | Focale | Temps |\n\
         | --- | --- | --- | --- | --- | --- | --- |"
    );
    let mut rendered: Option<(Move, bool, PathBuf)> = None;
    for case in &cases {
        let dir = work_dir(&format!(
            "{}-{}",
            case.name.replace(['+', ' '], "_"),
            case.bare
        ));
        if rendered
            .as_ref()
            .is_none_or(|(k, b, _)| *k != case.kind || *b != case.bare)
        {
            let scene = if case.bare {
                Scene::bare_room()
            } else {
                Scene::room()
            };
            let images = render_clip(&scene, case.kind, frames, WIDTH, HEIGHT, FOCAL);
            write_frames(&dir, &images);
            rendered = Some((case.kind, case.bare, dir.clone()));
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
        let mut drift = "—".to_string();
        let mut focal = "—".to_string();
        if let Some(cams) = r["frames"].as_array().filter(|c| !c.is_empty()) {
            let est: Vec<nalgebra::Vector3<f64>> = cams
                .iter()
                .map(|c| {
                    let p = &c["position"];
                    nalgebra::Vector3::new(
                        p[0].as_f64().unwrap_or(0.0),
                        p[1].as_f64().unwrap_or(0.0),
                        p[2].as_f64().unwrap_or(0.0),
                    )
                })
                .collect();
            let real: Vec<nalgebra::Vector3<f64>> = truth.iter().map(|(p, _)| p.center()).collect();
            let length = path_length(&real);
            if length > 1e-9 && status == "solved" {
                let (rms, max) = trajectory_error(&est, &real);
                if std::env::var_os("DETAIL").is_some() {
                    let e = aligned_errors(&est, &real);
                    let every: Vec<String> = (0..e.len())
                        .step_by(15)
                        .map(|i| format!("{i}:{:.2}", 100.0 * e[i] / length))
                        .collect();
                    eprintln!("{} {} : {}", case.name, case.focal_mode, every.join(" "));
                }
                drift = format!(
                    "{:.2} % / {:.2} %",
                    100.0 * max / length,
                    100.0 * rms / length
                );
            }
            // Focale : écart relatif moyen sur toutes les images (zoom compris).
            let errs: Vec<f64> = cams
                .iter()
                .zip(&truth)
                .map(|(c, (_, zoom))| {
                    (c["focal"].as_f64().unwrap_or(0.0) / (FOCAL * zoom) - 1.0).abs()
                })
                .collect();
            focal = format!(
                "{:.1} %",
                100.0 * errs.iter().sum::<f64>() / errs.len() as f64
            );
        }
        let error = format!(
            "{:.2} / {:.2} px",
            r["error"]["mean"].as_f64().unwrap_or(0.0),
            r["error"]["rms"].as_f64().unwrap_or(0.0)
        );
        let points = r["points"].as_array().map_or(0, Vec::len);
        let unsolved = r["frames"].as_array().map_or(0, |c| {
            c.iter().filter(|f| f["solved"] == json!(false)).count()
        });
        println!(
            "| {} | {} | {status}{reason}, {points} points, {unsolved} images non résolues | {error} | {drift} | {focal} | {seconds:.1} s |",
            case.name, case.focal_mode
        );
    }
}
