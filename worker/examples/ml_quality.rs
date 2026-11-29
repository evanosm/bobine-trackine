//! Qualité du suivi de masque par IA (docs/ia.md, « Mesures ») sur un cas de
//! `scripts/models/edgetam/reference.py` : IoU par image avec le masque du prédicteur vidéo
//! officiel (PyTorch), pour
//! - le masque d'EdgeTAM du programme natif (fidélité de la conversion) ;
//! - le tracé rendu au plugin (`ml_mask_track`, 16, 32 et 64 sommets) ;
//! - le suivi de masque classique (`track_mask`), sur les mêmes images en gris (une image
//!   après l'arrêt du suivi compte 0).
//!
//!   cargo run --release --example ml_quality -- <ressources> <cas>

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Instant;
use trackine_worker::image::Point;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (Some(resources), Some(case)) = (args.get(1), args.get(2)) else {
        eprintln!("usage : ml_quality <ressources> <cas>");
        std::process::exit(2);
    };
    let case = PathBuf::from(case);
    let info: Value =
        serde_json::from_str(&std::fs::read_to_string(case.join("case.json")).expect("case.json"))
            .expect("json");
    let (w, h) = (
        info["width"].as_u64().expect("width") as usize,
        info["height"].as_u64().expect("height") as usize,
    );
    let count = info["count"].as_u64().expect("count") as usize;
    let reference: Vec<bool> = std::fs::read(case.join("reference.raw"))
        .expect("reference.raw")
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]) > 0.0)
        .collect();
    let truth = |i: usize| &reference[i * w * h..(i + 1) * w * h];
    let outline: Vec<Value> = info["outline"]
        .as_array()
        .expect("outline")
        .iter()
        .map(|p| json!({"x": p[0], "y": p[1]}))
        .collect();

    // Dossier de travail jetable : images couleur et gris, ressources.
    let work = std::env::temp_dir().join(format!("trackine-mlq-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).expect("dossier");
    link(Path::new(resources), &work.join("resources"));
    for f in ["frames-1.json", "frames-1.raw"] {
        link(&case.join(f), &work.join(f));
    }
    write_gray(&case, &work, w, h, count);

    println!("{} : {count} images {w}×{h}", case.display());
    for points in [16usize, 32, 64] {
        let started = Instant::now();
        let result = call(
            &work,
            "ml_mask_track",
            json!({
                "frames": "frames-1.json", "outline": outline, "session": format!("q{points}"), "points": points,
            }),
        );
        let ms = started.elapsed().as_secs_f64() * 1000.0 / count as f64;
        let frames = result["frames"].as_array().expect("frames");
        let ious: Vec<f64> = (1..frames.len())
            .map(|i| {
                let path = &frames[i]["path"];
                let mask = if path.is_null() {
                    vec![false; w * h]
                } else {
                    raster_path(path, w, h)
                };
                iou(&mask, truth(i))
            })
            .collect();
        report(
            &format!("IA, tracé de {points} sommets ({ms:.0} ms/image)"),
            &ious,
        );
    }
    for method in ["position", "similarity", "perspective"] {
        let started = Instant::now();
        let result = call(
            &work,
            "track_mask",
            json!({
                "frames": "gray.json", "direction": "forward", "outline": outline, "method": method,
            }),
        );
        let ms = started.elapsed().as_secs_f64() * 1000.0 / count as f64;
        let poly: Vec<Point> = outline
            .iter()
            .map(|p| {
                Point::new(
                    p["x"].as_f64().unwrap_or(0.0),
                    p["y"].as_f64().unwrap_or(0.0),
                )
            })
            .collect();
        let frames = result["frames"].as_array().cloned().unwrap_or_default();
        println!(
            "  classique {method} : {} images suivies sur {} avant arrêt",
            frames.len(),
            count - 1
        );
        let ious: Vec<f64> = (1..count)
            .map(|i| match frames.get(i - 1) {
                Some(f) => {
                    let m: Vec<f64> = f["m"]
                        .as_array()
                        .expect("m")
                        .iter()
                        .filter_map(Value::as_f64)
                        .collect();
                    let moved: Vec<Point> = poly.iter().map(|p| apply(&m, *p)).collect();
                    let mask =
                        trackine_worker::ml::raster::fill_polygon(&moved, w as f64, h as f64, w, h);
                    iou(&mask.iter().map(|v| *v == 1).collect::<Vec<_>>(), truth(i))
                }
                // Suivi arrêté (perdu) : rien.
                None => 0.0,
            })
            .collect();
        report(&format!("classique {method} ({ms:.0} ms/image)"), &ious);
    }
    let _ = std::fs::remove_dir_all(&work);
}

fn link(from: &Path, to: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(from, to).expect("lien");
    #[cfg(not(unix))]
    std::fs::copy(from, to).map(|_| ()).expect("copie");
}

fn write_gray(case: &Path, work: &Path, w: usize, h: usize, count: usize) {
    let rgba = std::fs::read(case.join("frames-1.raw")).expect("images");
    let gray: Vec<u8> = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .take(w * h * count)
        .map(|p| {
            ((u32::from(p[0]) * 299 + u32::from(p[1]) * 587 + u32::from(p[2]) * 114) / 1000) as u8
        })
        .collect();
    std::fs::write(work.join("gray.raw"), gray).expect("gris");
    let header = json!({"raw": "gray.raw", "count": count, "width": w, "height": h, "format": "gray",
        "timestamps": (0..count).map(|i| i as f64 / 24.0).collect::<Vec<_>>()});
    std::fs::write(work.join("gray.json"), header.to_string()).expect("en-tête");
}

fn call(work: &Path, method: &str, params: Value) -> Value {
    let mut answer = Value::Null;
    let line = json!({"id": 1, "method": method, "params": params}).to_string();
    trackine_worker::protocol::handle_line(work, &line, &mut |v| {
        if v.get("id").is_some() {
            answer = v;
        }
    });
    if answer["result"].is_null() {
        eprintln!("{method} : {answer}");
    }
    answer["result"].clone()
}

fn apply(m: &[f64], p: Point) -> Point {
    let z = m[6] * p.x + m[7] * p.y + m[8];
    Point::new(
        (m[0] * p.x + m[1] * p.y + m[2]) / z,
        (m[3] * p.x + m[4] * p.y + m[5]) / z,
    )
}

/// Tracé de Bézier (réponse de `ml_mask_track`) aplati (16 pas par segment) puis rastérisé.
fn raster_path(path: &Value, w: usize, h: usize) -> Vec<bool> {
    let pts: Vec<[f64; 6]> = path
        .as_array()
        .expect("tracé")
        .iter()
        .map(|q| ["x", "y", "ix", "iy", "ox", "oy"].map(|k| q[k].as_f64().unwrap_or(0.0)))
        .collect();
    let n = pts.len();
    let mut poly = Vec::new();
    for i in 0..n {
        let (a, b) = (pts[i], pts[(i + 1) % n]);
        let p0 = (a[0], a[1]);
        let p1 = (a[0] + a[4], a[1] + a[5]);
        let p2 = (b[0] + b[2], b[1] + b[3]);
        let p3 = (b[0], b[1]);
        for s in 0..16 {
            let t = s as f64 / 16.0;
            let u = 1.0 - t;
            let c = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
            poly.push(Point::new(
                c[0] * p0.0 + c[1] * p1.0 + c[2] * p2.0 + c[3] * p3.0,
                c[0] * p0.1 + c[1] * p1.1 + c[2] * p2.1 + c[3] * p3.1,
            ));
        }
    }
    trackine_worker::ml::raster::fill_polygon(&poly, w as f64, h as f64, w, h)
        .iter()
        .map(|v| *v == 1)
        .collect()
}

fn iou(a: &[bool], b: &[bool]) -> f64 {
    let inter = a.iter().zip(b).filter(|(x, y)| **x && **y).count();
    let union = a.iter().zip(b).filter(|(x, y)| **x || **y).count();
    if union == 0 {
        1.0
    } else {
        inter as f64 / union as f64
    }
}

fn report(name: &str, ious: &[f64]) {
    let mean = ious.iter().sum::<f64>() / ious.len().max(1) as f64;
    let min = ious.iter().copied().fold(1.0, f64::min);
    let last = ious.last().copied().unwrap_or(0.0);
    println!("  {name:44} IoU moyenne {mean:.3}, min {min:.3}, dernière image {last:.3}");
}
