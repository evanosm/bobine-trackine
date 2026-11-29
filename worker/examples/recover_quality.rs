//! Banc de « Retrouver la surface » (XFeat, `ml_match`) sur les plans réels (`docs/ia.md` § 8,
//! `docs/qualite.md`). Le plugin, quand le suivi d'une surface s'arrête, cherche la dernière surface
//! sûre dans les images suivantes par correspondances XFeat (homographie par RANSAC), puis reprend
//! le suivi classique de là. Ici, sans vraie occultation annotée, on simule la perte : la surface
//! suivie par le moteur classique sur tout le plan sert de référence ; on saute `gap` images d'un
//! coup (ce qu'aucun suivi image par image ne fait) et l'on mesure :
//!
//! - **retrouvée** : part des sauts où la surface est acceptée (mêmes seuils que le plugin : 60
//!   correspondances cohérentes au moins et 30 % de celles de la surface, forme plausible) ;
//! - **écart** au saut : pire coin, pixels de la source, contre la surface de référence ;
//! - **après reprise** : pire coin 24 images plus loin, le suivi classique reparti de la surface
//!   retrouvée.
//!
//! Lancer depuis `worker/`, avec les lots déjà extraits par `real_quality` (dossier `cache/`) et les
//! fichiers de l'IA (`BOBINE_RESOURCES_DIR`, docs/ia.md § 9) :
//!
//! ```sh
//! BOBINE_RESOURCES_DIR=<res> cargo run --release --example recover_quality -- ../quality/real
//! ```

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use trackine_worker::protocol::handle_line;

fn call(dir: &Path, method: &str, params: Value) -> Result<Value, String> {
    let line = json!({ "id": 1, "method": method, "params": params }).to_string();
    let mut last = Value::Null;
    handle_line(dir, &line, &mut |v| last = v);
    if let Some(e) = last.get("error") {
        eprintln!("{method} : {e}");
        return Err(e.to_string());
    }
    last.get("result")
        .cloned()
        .ok_or_else(|| "pas de réponse".into())
}

type Quad = [[f64; 2]; 4];

struct Lot {
    dir: PathBuf,
    width: usize,
    height: usize,
    count: usize,
    fps: f64,
    raw: Vec<u8>,
}

impl Lot {
    /// Les images `from..=to` du lot, écrites à part sous `name` (en-tête + images brutes).
    fn slice(&self, name: &str, from: usize, to: usize) -> String {
        let size = self.width * self.height;
        let bytes = &self.raw[from * size..(to + 1) * size];
        std::fs::write(self.dir.join(format!("{name}.raw")), bytes).expect("images");
        let count = to + 1 - from;
        let header = json!({
            "raw": format!("{name}.raw"), "count": count, "width": self.width,
            "height": self.height, "format": "gray", "fps": self.fps,
            "timestamps": (0..count).map(|i| (from + i) as f64 / self.fps).collect::<Vec<_>>(),
        });
        let file = format!("{name}.json");
        std::fs::write(self.dir.join(&file), header.to_string()).expect("en-tête");
        file
    }
}

fn quads_of(result: &Value, fps: f64, offset: usize, count: usize) -> Vec<Option<Quad>> {
    let mut out = vec![None; count];
    for f in result["frames"].as_array().into_iter().flatten() {
        let i = (f["t"].as_f64().unwrap_or(0.0) * fps).round() as usize;
        if i < offset || i - offset >= count || f["state"] != json!("reliable") {
            continue;
        }
        let c = &f["corners"];
        out[i - offset] = Some(std::array::from_fn(|k| {
            [
                c[k][0].as_f64().unwrap_or(0.0),
                c[k][1].as_f64().unwrap_or(0.0),
            ]
        }));
    }
    out
}

fn worst(a: &Quad, b: &Quad) -> f64 {
    (0..4)
        .map(|i| (a[i][0] - b[i][0]).hypot(a[i][1] - b[i][1]))
        .fold(0.0, f64::max)
}

fn apply(h: &[f64], p: [f64; 2]) -> [f64; 2] {
    let w = h[6] * p[0] + h[7] * p[1] + h[8];
    [
        (h[0] * p[0] + h[1] * p[1] + h[2]) / w,
        (h[3] * p[0] + h[4] * p[1] + h[5]) / w,
    ]
}

fn area(q: &Quad) -> f64 {
    (0..4)
        .map(|i| {
            let (a, b) = (q[i], q[(i + 1) % 4]);
            a[0] * b[1] - b[0] * a[1]
        })
        .sum::<f64>()
        / 2.0
}

/// Mêmes règles que `recoveredQuad` du plugin (`src/surface.ts`).
fn recovered(pair: &Value, quad: &Quad) -> Option<Quad> {
    let h: Vec<f64> = pair["homography"]
        .as_array()?
        .iter()
        .filter_map(Value::as_f64)
        .collect();
    let inliers = pair["inliers"].as_f64().unwrap_or(0.0);
    let matches = pair["matches"].as_array().map_or(0, Vec::len) as f64;
    if h.len() != 9 || inliers < 60.0 || inliers < 0.3 * matches {
        return None;
    }
    let moved: Quad = std::array::from_fn(|i| apply(&h, quad[i]));
    let (before, after) = (area(quad), area(&moved));
    let ratio = (after / before).abs();
    (before.signum() == after.signum() && (0.25..=4.0).contains(&ratio)).then_some(moved)
}

fn main() {
    let root = PathBuf::from(std::env::args().nth(1).unwrap_or("../quality/real".into()));
    let shots: Value = serde_json::from_str(
        &std::fs::read_to_string("../scripts/quality/real-shots.json").expect("plans"),
    )
    .expect("plans");
    const GAPS: [usize; 4] = [6, 12, 24, 48];
    const AFTER: usize = 24;
    println!(
        "| Plan, surface | Saut (images) | Retrouvée | Écart au saut (méd. / max) | Après reprise +{AFTER} (méd. / max) |"
    );
    println!("| --- | --- | --- | --- | --- |");
    for shot in shots["shots"].as_array().into_iter().flatten() {
        let name = shot["name"].as_str().unwrap_or("");
        let dir = root.join("cache").join(format!("{name}-960"));
        let Ok(text) = std::fs::read_to_string(dir.join("surface.json")) else {
            continue;
        };
        let head: Value = serde_json::from_str(&text).expect("en-tête");
        let width = head["width"].as_u64().unwrap_or(0) as usize;
        let raw = std::fs::read(dir.join("frames.raw")).expect("images");
        let lot = Lot {
            dir: dir.clone(),
            width,
            height: head["height"].as_u64().unwrap_or(0) as usize,
            count: raw.len() / (width * head["height"].as_u64().unwrap_or(1) as usize),
            fps: head["fps"].as_f64().unwrap_or(24.0),
            raw,
        };
        let k = 1920.0 / lot.width as f64;
        for surface in shot["surfaces"].as_array().into_iter().flatten() {
            let start: Quad = std::array::from_fn(|i| {
                let c = &surface["corners"][i];
                [
                    c[0].as_f64().unwrap_or(0.0) / k,
                    c[1].as_f64().unwrap_or(0.0) / k,
                ]
            });
            let all = lot.slice("recover-all", 0, lot.count - 1);
            let Ok(r) = call(
                &lot.dir,
                "track_surface",
                json!({ "frames": all, "direction": "forward", "corners": start }),
            ) else {
                continue;
            };
            let mut reference = quads_of(&r, lot.fps, 0, lot.count);
            reference[0] = Some(start);
            for gap in GAPS {
                let (mut tried, mut found) = (0, 0);
                let (mut at_jump, mut after) = (Vec::new(), Vec::new());
                for a in (0..lot.count).step_by(15) {
                    let b = a + gap;
                    let (Some(Some(qa)), Some(Some(qb))) = (reference.get(a), reference.get(b))
                    else {
                        continue;
                    };
                    tried += 1;
                    let header = lot.slice("recover-pair", a, b);
                    let Ok(m) = call(
                        &lot.dir,
                        "ml_match",
                        json!({ "frames": header, "pairs": [[0, gap]],
                                "within": qa.map(|[x, y]| json!({ "x": x, "y": y })) }),
                    ) else {
                        continue;
                    };
                    let Some(q) = recovered(&m["pairs"][0], qa) else {
                        continue;
                    };
                    found += 1;
                    at_jump.push(worst(&q, qb) * k);
                    if std::env::var("DIAG").is_ok() {
                        let p = &m["pairs"][0];
                        eprintln!(
                            "{name} {gap} {a}: {} / {} cohérentes, écart {:.1}",
                            p["inliers"],
                            p["matches"].as_array().map_or(0, Vec::len),
                            worst(&q, qb) * k
                        );
                    }
                    // Reprise : le suivi classique repart de la surface retrouvée.
                    let end = (b + AFTER).min(lot.count - 1);
                    let Some(Some(qe)) = reference.get(end) else {
                        continue;
                    };
                    let header = lot.slice("recover-run", b, end);
                    if let Ok(r) = call(
                        &lot.dir,
                        "track_surface",
                        json!({ "frames": header, "direction": "forward", "corners": q }),
                    ) && let Some(Some(last)) = quads_of(&r, lot.fps, b, end + 1 - b).last()
                    {
                        after.push(worst(last, qe) * k);
                    }
                }
                let stat = |v: &mut Vec<f64>| {
                    if v.is_empty() {
                        return "-".to_string();
                    }
                    v.sort_by(f64::total_cmp);
                    format!("{:.2} / {:.2}", v[v.len() / 2], v[v.len() - 1])
                };
                println!(
                    "| {name}, {} | {gap} | {found}/{tried} | {} | {} |",
                    surface["name"].as_str().unwrap_or(""),
                    stat(&mut at_jump),
                    stat(&mut after)
                );
            }
        }
        for f in ["recover-all", "recover-pair", "recover-run"] {
            let _ = std::fs::remove_file(lot.dir.join(format!("{f}.raw")));
            let _ = std::fs::remove_file(lot.dir.join(format!("{f}.json")));
        }
    }
}
