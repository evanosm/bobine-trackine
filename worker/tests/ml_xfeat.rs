//! XFeat dans le programme natif comparé à `XFeat.detectAndCompute` + `XFeat.match` (PyTorch).
//!
//!   python -I scripts/models/xfeat/export.py <dépôt> <cas> --pair a.png b.png   (docs/ia.md)
//!   TRACKINE_ML_RESOURCES=<ressources> TRACKINE_ML_XFEAT_CASE=<cas> cargo test --release --test ml_xfeat
//! Sans ces deux variables, les tests ne vérifient rien et le disent.

use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::PathBuf;
use trackine_worker::ml::runtime::Runtime;
use trackine_worker::ml::xfeat::{XFeat, match_mutual};

fn setup() -> Option<(PathBuf, PathBuf, Value)> {
    let resources = std::env::var_os("TRACKINE_ML_RESOURCES").map(PathBuf::from);
    let case = std::env::var_os("TRACKINE_ML_XFEAT_CASE").map(PathBuf::from);
    let (Some(r), Some(c)) = (resources, case) else {
        eprintln!("TRACKINE_ML_RESOURCES ou TRACKINE_ML_XFEAT_CASE absent : rien de vérifié");
        return None;
    };
    let text = std::fs::read_to_string(c.join("xfeat_reference.json")).expect("référence");
    Some((r, c, serde_json::from_str(&text).expect("json")))
}

fn size(reference: &Value) -> (usize, usize) {
    let a = &reference["a"];
    (
        a["width"].as_u64().expect("width") as usize,
        a["height"].as_u64().expect("height") as usize,
    )
}

#[test]
fn xfeat_points_and_matches_match_pytorch() {
    let Some((resources, case, reference)) = setup() else {
        return;
    };
    let (w, h) = size(&reference);
    let mut model = XFeat::load(
        Runtime::shared(&resources).expect("ONNX Runtime"),
        &resources,
    )
    .expect("XFeat");
    let mut found = Vec::new();
    for name in ["a", "b"] {
        let gray = std::fs::read(case.join(format!("xfeat_{name}.raw"))).expect("image");
        let f = model.detect(&gray, w, h, 2048).expect("points");
        let theirs: Vec<(i64, i64)> = reference[name]["keypoints"]
            .as_array()
            .expect("points")
            .iter()
            .map(|p| {
                let (x, y) = (p[0].as_f64().unwrap_or(0.0), p[1].as_f64().unwrap_or(0.0));
                ((x * 100.0).round() as i64, (y * 100.0).round() as i64)
            })
            .collect();
        let mine: HashSet<(i64, i64)> = f
            .points
            .iter()
            .map(|p| ((p.x * 100.0).round() as i64, (p.y * 100.0).round() as i64))
            .collect();
        let common = theirs.iter().filter(|p| mine.contains(p)).count();
        let share = common as f64 / theirs.len() as f64;
        eprintln!(
            "image {name} : {} points, {:.1} % communs avec PyTorch",
            f.points.len(),
            share * 100.0
        );
        assert!(share > 0.98, "points communs {share}");
        found.push(f);
    }
    let matches = match_mutual(&found[0], &found[1], 0.82);
    let pairs: HashSet<((i64, i64), (i64, i64))> = matches
        .iter()
        .map(|(i, j, _)| {
            let (a, b) = (found[0].points[*i], found[1].points[*j]);
            (
                ((a.x * 100.0).round() as i64, (a.y * 100.0).round() as i64),
                ((b.x * 100.0).round() as i64, (b.y * 100.0).round() as i64),
            )
        })
        .collect();
    let point = |name: &str, i: u64| {
        let p = &reference[name]["keypoints"][i as usize];
        let (x, y) = (p[0].as_f64().unwrap_or(0.0), p[1].as_f64().unwrap_or(0.0));
        ((x * 100.0).round() as i64, (y * 100.0).round() as i64)
    };
    let theirs: Vec<_> = reference["matches"]
        .as_array()
        .expect("correspondances")
        .iter()
        .map(|m| {
            (
                point("a", m[0].as_u64().unwrap_or(0)),
                point("b", m[1].as_u64().unwrap_or(0)),
            )
        })
        .collect();
    let common = theirs.iter().filter(|m| pairs.contains(m)).count();
    let share = common as f64 / theirs.len() as f64;
    eprintln!(
        "{} correspondances (PyTorch {}), {:.1} % communes",
        matches.len(),
        theirs.len(),
        share * 100.0
    );
    assert!(share > 0.97, "correspondances communes {share}");
}

#[cfg(unix)]
#[test]
fn ml_match_finds_the_surface_again_with_a_homography() {
    let Some((resources, case, reference)) = setup() else {
        return;
    };
    let (w, h) = size(&reference);
    let work = std::env::temp_dir().join(format!("trackine-xfeat-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).expect("dossier");
    std::os::unix::fs::symlink(&resources, work.join("resources")).expect("lien");
    let mut raw = std::fs::read(case.join("xfeat_a.raw")).expect("a");
    raw.extend(std::fs::read(case.join("xfeat_b.raw")).expect("b"));
    std::fs::write(work.join("gray.raw"), raw).expect("lot");
    let header = json!({"raw": "gray.raw", "count": 2, "width": w, "height": h, "format": "gray",
                        "timestamps": [0.0, 0.8]});
    std::fs::write(work.join("gray.json"), header.to_string()).expect("en-tête");
    // La moitié basse de l'image (la route) comme surface.
    let (fw, fh) = (w as f64, h as f64);
    let within = json!([{"x": 0, "y": fh * 0.5}, {"x": fw, "y": fh * 0.5}, {"x": fw, "y": fh}, {"x": 0, "y": fh}]);
    let request = json!({"id": 1, "method": "ml_match",
        "params": {"frames": "gray.json", "pairs": [[0, 1]], "within": within}});
    let mut answer = Value::Null;
    trackine_worker::protocol::handle_line(&work, &request.to_string(), &mut |v| {
        if v.get("id").is_some() {
            answer = v;
        }
    });
    let pair = &answer["result"]["pairs"][0];
    let n = pair["matches"].as_array().map_or(0, Vec::len);
    assert!(n >= 20, "{answer}");
    assert!(
        pair["matches"]
            .as_array()
            .expect("m")
            .iter()
            .all(|m| m[1].as_f64().unwrap_or(0.0) >= fh * 0.5)
    );
    assert_eq!(
        pair["homography"].as_array().map(Vec::len),
        Some(9),
        "{pair}"
    );
    eprintln!(
        "{n} correspondances dans la surface, {} cohérentes",
        pair["inliers"]
    );
    let _ = std::fs::remove_dir_all(&work);
}
