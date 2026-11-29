//! EdgeTAM dans le programme natif comparé au prédicteur vidéo officiel (PyTorch).
//!
//! Il faut ONNX Runtime, les poids et un cas de référence, hors git :
//!   python -I scripts/models/edgetam/reference.py … <cas>      (docs/ia.md, « Vérifier »)
//!   TRACKINE_ML_RESOURCES=<ressources> TRACKINE_ML_CASE=<cas> cargo test --release --test ml_edgetam
//! Sans ces deux variables, les tests ne vérifient rien et le disent.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use trackine_worker::image::Point;
use trackine_worker::ml::edgetam::{self, EdgeTam, IMAGE};
use trackine_worker::ml::raster::fill_polygon;
use trackine_worker::ml::resample::bilinear;
use trackine_worker::ml::rgba::RgbaFrames;
use trackine_worker::ml::runtime::Runtime;

fn setup() -> Option<(PathBuf, PathBuf)> {
    let resources = std::env::var_os("TRACKINE_ML_RESOURCES").map(PathBuf::from);
    let case = std::env::var_os("TRACKINE_ML_CASE").map(PathBuf::from);
    match (resources, case) {
        (Some(r), Some(c)) => Some((r, c)),
        _ => {
            eprintln!("TRACKINE_ML_RESOURCES ou TRACKINE_ML_CASE absent : rien de vérifié");
            None
        }
    }
}

fn read_f32(path: &Path) -> Vec<f32> {
    let bytes = std::fs::read(path).expect("fichier de référence");
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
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

#[test]
fn edgetam_masks_match_the_pytorch_video_predictor() {
    let Some((resources, case)) = setup() else {
        return;
    };
    let info: Value =
        serde_json::from_str(&std::fs::read_to_string(case.join("case.json")).expect("case.json"))
            .expect("json");
    let mut set = RgbaFrames::open(&case, "frames-1.json").expect("images");
    let (w, h) = (set.width, set.height);
    let outline: Vec<Point> = info["outline"]
        .as_array()
        .expect("outline")
        .iter()
        .map(|p| Point::new(p[0].as_f64().unwrap_or(0.0), p[1].as_f64().unwrap_or(0.0)))
        .collect();
    let mask = fill_polygon(&outline, w as f64, h as f64, IMAGE, IMAGE);
    // Même masque de départ que la référence.
    let reference_mask = std::fs::read(case.join("mask1024.raw")).expect("mask1024.raw");
    assert_eq!(
        mask, reference_mask,
        "rastérisation différente de la référence"
    );

    let runtime = Runtime::shared(&resources).expect("ONNX Runtime");
    let mut model = EdgeTam::load(runtime, &resources).expect("EdgeTAM");
    let reference = read_f32(&case.join("reference.raw"));
    let first = set.next_frame().expect("lecture").expect("image 0");
    let started = std::time::Instant::now();
    let (mut track, _) = model
        .start_with_mask(edgetam::preprocess(&first, w, h), &mask)
        .expect("départ");
    let mut ious = Vec::new();
    for index in 1..set.count {
        let rgba = set.next_frame().expect("lecture").expect("image");
        let frame = model
            .step(&mut track, edgetam::preprocess(&rgba, w, h))
            .expect("suivi");
        let mine: Vec<bool> = bilinear(&frame.logits, w, h)
            .data
            .iter()
            .map(|v| *v > 0.0)
            .collect();
        let theirs: Vec<bool> = reference[index * w * h..(index + 1) * w * h]
            .iter()
            .map(|v| *v > 0.0)
            .collect();
        ious.push(iou(&mine, &theirs));
    }
    let per_frame = started.elapsed().as_secs_f64() * 1000.0 / set.count as f64;
    let min = ious.iter().copied().fold(1.0, f64::min);
    let mean = ious.iter().sum::<f64>() / ious.len() as f64;
    eprintln!(
        "{} images {w}×{h} : IoU avec PyTorch min {min:.4}, moyenne {mean:.4} ; {per_frame:.0} ms par image",
        set.count
    );
    // Poids f16 (calcul f32) contre PyTorch f32 : quelques pixels de bord peuvent changer.
    assert!(min > 0.98, "IoU minimale {min}");
    assert!(mean > 0.99, "IoU moyenne {mean}");
}

#[cfg(unix)]
#[test]
fn the_protocol_returns_one_path_per_frame_with_a_fixed_point_count() {
    let Some((resources, case)) = setup() else {
        return;
    };
    // Le protocole lit les ressources dans `resources/` du dossier de travail (sans Bobine) :
    // un dossier de travail jetable qui pointe vers le cas et les ressources.
    let work = std::env::temp_dir().join(format!("trackine-ml-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).expect("dossier");
    std::os::unix::fs::symlink(&resources, work.join("resources")).expect("lien ressources");
    for f in ["frames-1.json", "frames-1.raw"] {
        std::os::unix::fs::symlink(case.join(f), work.join(f)).expect("lien images");
    }
    let info: Value =
        serde_json::from_str(&std::fs::read_to_string(case.join("case.json")).expect("case.json"))
            .expect("json");
    let outline: Vec<Value> = info["outline"]
        .as_array()
        .expect("outline")
        .iter()
        .map(|p| json!({"x": p[0], "y": p[1]}))
        .collect();
    let request = json!({"id": 1, "method": "ml_mask_track",
        "params": {"frames": "frames-1.json", "outline": outline, "session": "s1", "points": 24}});
    let mut answer = Value::Null;
    trackine_worker::protocol::handle_line(&work, &request.to_string(), &mut |v| {
        if v.get("id").is_some() {
            answer = v;
        }
    });
    let result = &answer["result"];
    assert_eq!(result["session"], "s1", "{answer}");
    let frames = result["frames"].as_array().expect("frames");
    assert_eq!(frames.len() as u64, info["count"].as_u64().expect("count"));
    assert_eq!(frames[0]["state"], "set");
    for f in frames {
        let path = f["path"].as_array().expect("le chien reste visible");
        assert_eq!(path.len(), 24);
    }
    // Un second appel avec la même session reprend la mémoire.
    let request = json!({"id": 2, "method": "ml_mask_track",
        "params": {"frames": "frames-1.json", "session": "s1", "points": 24}});
    trackine_worker::protocol::handle_line(&work, &request.to_string(), &mut |v| {
        if v.get("id").is_some() {
            answer = v;
        }
    });
    assert_eq!(answer["result"]["resumed"], true, "{answer}");
    let _ = std::fs::remove_dir_all(&work);
}
