//! Suivi d'une surface plane (« Suivre une surface », moteur à la Mocha) : quatre coins posés sur
//! une image (un écran, une affiche, un panneau), suivis image par image, en avant ou en arrière.
//!
//! Chaque image, TOUTE la surface de l'image de départ est recalée sur l'image courante par
//! alignement direct robuste (`align.rs` : pyramide, gain et décalage de luminosité, poids de
//! Tukey) : pas de points à perdre, pas de dérive (on se compare toujours au départ), et ce qui
//! passe devant (une main, un reflet) ne pèse plus rien. Le départ de chaque recalage est la
//! surface prédite (mouvement de l'image précédente prolongé), puis la surface précédente ; une
//! recherche de la translation à l'étage le plus réduit rattrape un grand mouvement.
//!
//! Quand le départ ne se reconnaît plus assez (surface très tournée, éclairage qui change), un
//! recalage sur l'image PRÉCÉDENTE (mouvement d'image à image) donne la surface, puis un nouveau
//! recalage sur le départ à partir de là. Surface cachée ou méconnaissable : elle est portée par
//! le mouvement prédit (images « doubtful ») pendant 2 s au plus, jusqu'à ce qu'elle se
//! reconnaisse de nouveau ; jamais reconnue, le suivi s'arrête à la dernière image sûre (rien
//! d'inventé).
//!
//! Méthode du protocole `track_surface` `{frames, direction, steps?, corners, motion?, exclude?,
//! search?}` :
//! - `corners` : les quatre coins à la première image analysée (la dernière du lot en arrière),
//!   haut gauche, haut droite, bas droite, bas gauche, en pixels des images du lot ;
//! - `motion` (facultatif) : `translation`, `similarity`, `affine` ou `perspective` (défaut) ;
//! - `exclude` (facultatif) : polygones (pixels du lot, même image que `corners`) DANS la surface
//!   à ne pas comparer, attachés à elle (l'image d'un écran qui change, un reflet fixe) ;
//! - `search` (facultatif) : rayon de la recherche de grand mouvement, en pixels du lot (6 % du
//!   plus grand côté par défaut).
//!
//! Réponse : `start` (instant de l'image de départ), `frames` (par image suivie : `t`, `corners`,
//! `confidence` de 0 à 1 et `state` : `reliable` ou `doubtful`), `lost` (vrai si le suivi s'est
//! arrêté avant la fin).

use crate::align::{Aligned, Motion, Reference};
use crate::frames::{Failure, FrameSet};
use crate::geometry::Homography;
use crate::image::{GrayFrame, Point};
use crate::lk::Pyramid;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Debug, Deserialize)]
struct SurfaceRequest {
    frames: String,
    /// `forward` : de la première image du lot à la dernière ; `backward` : l'inverse.
    direction: String,
    /// Images analysées au plus après celle de départ (toutes par défaut).
    steps: Option<usize>,
    /// Haut gauche, haut droite, bas droite, bas gauche (pixels du lot).
    corners: [[f64; 2]; 4],
    #[serde(default)]
    motion: Option<String>,
    #[serde(default)]
    exclude: Vec<Vec<[f64; 2]>>,
    #[serde(default)]
    search: Option<f64>,
}

fn bad_params(error: serde_json::Error) -> Failure {
    Failure::new("bad_params", error.to_string())
}

/// Arrondi au millième : la précision du suivi, sans alourdir la réponse.
fn r3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn corners_json(corners: &[Point; 4]) -> Value {
    json!(corners.map(|c| [r3(c.x), r3(c.y)]))
}

/// Étages de la pyramide (l'alignement s'arrête plus tôt pour une petite surface).
const LEVELS: usize = 6;
/// Durée maximale d'une surface cachée portée par le mouvement prédit.
const MAX_HIDDEN_SECONDS: f64 = 2.0;
/// Seuils d'une image sûre : part de la surface qui suit le modèle et ressemblance au départ.
const RELIABLE_INLIERS: f64 = 0.5;
const RELIABLE_CORRELATION: f64 = 0.8;
/// Seuils d'une image douteuse (en dessous : surface cachée ou méconnaissable).
const DOUBTFUL_INLIERS: f64 = 0.25;
const DOUBTFUL_CORRELATION: f64 = 0.5;

/// Jugement d'un recalage.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Verdict {
    Hidden,
    Doubtful,
    Reliable,
}

fn verdict(a: &Aligned) -> Verdict {
    if a.inliers >= RELIABLE_INLIERS && a.correlation >= RELIABLE_CORRELATION {
        Verdict::Reliable
    } else if a.inliers >= DOUBTFUL_INLIERS && a.correlation >= DOUBTFUL_CORRELATION {
        Verdict::Doubtful
    } else {
        Verdict::Hidden
    }
}

/// Note d'un recalage pour choisir entre plusieurs départs.
fn score(a: &Aligned) -> f64 {
    a.inliers * a.correlation.max(0.0)
}

/// Plus grand écart (pixels) entre les coins `corners` vus par deux homographies.
fn corners_gap(a: &Homography, b: &Homography, corners: &[Point; 4]) -> f64 {
    corners
        .iter()
        .map(|c| a.apply(*c).distance(b.apply(*c)))
        .fold(0.0, f64::max)
}

/// Vrai si les coins forment un quadrilatère convexe, dans le bon sens, d'aire raisonnable.
fn plausible(model: &Homography, corners: &[Point; 4], start_area: f64) -> bool {
    let q = corners.map(|c| model.apply(c));
    if q.iter().any(|p| !p.x.is_finite() || !p.y.is_finite()) {
        return false;
    }
    let signs: Vec<f64> = (0..4)
        .map(|i| {
            let (o, a, b) = (q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
            (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
        })
        .collect();
    let convex = signs.iter().all(|&s| s > 0.0) || signs.iter().all(|&s| s < 0.0);
    let area = quad_area(&q);
    convex && area > start_area / 25.0 && area < start_area * 25.0
}

fn quad_area(q: &[Point; 4]) -> f64 {
    let mut a = 0.0;
    for i in 0..4 {
        let (p, n) = (q[i], q[(i + 1) % 4]);
        a += p.x * n.y - n.x * p.y;
    }
    (a / 2.0).abs()
}

/// `track_surface` : voir l'en-tête du module.
pub fn track_surface(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: SurfaceRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    let backward = match p.direction.as_str() {
        "forward" => false,
        "backward" => true,
        _ => return Err(Failure::new("bad_params", "direction: forward or backward")),
    };
    let motion = match p.motion.as_deref() {
        None => Motion::Perspective,
        Some(name) => Motion::from_name(name).ok_or_else(|| {
            Failure::new(
                "bad_params",
                "motion: translation, similarity, affine or perspective",
            )
        })?,
    };
    let finite = p.corners.iter().flatten().all(|v| v.is_finite())
        && p.exclude.iter().flatten().flatten().all(|v| v.is_finite())
        && p.search.is_none_or(f64::is_finite);
    if !finite {
        return Err(Failure::new("bad_params", "numbers must be finite"));
    }
    if p.exclude.len() > 32 || p.exclude.iter().any(|e| e.len() < 3 || e.len() > 1024) {
        return Err(Failure::new(
            "bad_params",
            "exclude: up to 32 polygons of 3 to 1024 points",
        ));
    }
    let corners = p.corners.map(|[x, y]| Point::new(x, y));
    let exclude: Vec<Vec<Point>> = p
        .exclude
        .iter()
        .map(|e| e.iter().map(|[x, y]| Point::new(*x, *y)).collect())
        .collect();
    let mut set = FrameSet::open(work_dir, &p.frames)?;
    let total = set.count;
    // Ordre des images analysées : la première est celle où la surface est posée.
    let order: Vec<usize> = if backward {
        (0..total).rev().collect()
    } else {
        (0..total).collect()
    };
    let wanted = p.steps.map_or(total, |s| (s + 1).min(total));
    let first = set
        .frame_at(order[0])?
        .ok_or_else(|| Failure::new("bad_header", "no frames"))?;
    let inside = |c: &Point| {
        c.x >= 0.0
            && c.y >= 0.0
            && c.x <= first.width as f64 - 1.0
            && c.y <= first.height as f64 - 1.0
    };
    let start_area = quad_area(&corners);
    if !corners.iter().all(inside)
        || start_area < 64.0
        || !plausible(&Homography::IDENTITY, &corners, start_area)
    {
        return Err(Failure::new(
            "bad_region",
            "the surface is outside the image or too small",
        ));
    }
    let search = p
        .search
        .unwrap_or(0.06 * first.width.max(first.height) as f64)
        .clamp(0.0, first.width.max(first.height) as f64);
    let start = set.timestamps[order[0]];
    let (steps, lost) = follow_zone(
        &mut set,
        &order[..wanted],
        first,
        &corners,
        &exclude,
        motion,
        search,
        progress,
    )?
    .ok_or_else(|| Failure::new("too_uniform", "the surface is too uniform to be tracked"))?;
    let frames: Vec<Value> = steps
        .iter()
        .map(|s| {
            json!({
                "t": s.t,
                "corners": corners_json(&corners.map(|c| s.model.apply(c))),
                "confidence": r3(s.confidence),
                "state": if s.reliable { "reliable" } else { "doubtful" },
            })
        })
        .collect();
    Ok(json!({
        "width": set.width,
        "height": set.height,
        "start": start,
        "frames": frames,
        "lost": lost,
    }))
}

/// Une image suivie d'une zone : instant, modèle départ → image, confiance (0 à 1) et sûreté.
pub(crate) struct ZoneStep {
    pub t: f64,
    pub model: Homography,
    pub confidence: f64,
    pub reliable: bool,
}

/// Suit la zone `shape` (polygone, pixels de `first`) sur les images `order` du lot (la
/// première est `first`), par alignement direct robuste : voir l'en-tête du module. Rend les
/// images suivies (sans la première) et vrai si le suivi s'est arrêté avant la fin ; `None` si
/// la zone est trop unie.
#[allow(clippy::too_many_arguments)]
pub(crate) fn follow_zone(
    set: &mut FrameSet,
    order: &[usize],
    first: GrayFrame,
    shape: &[Point],
    exclude: &[Vec<Point>],
    motion: Motion,
    search: f64,
    progress: &mut dyn FnMut(f64),
) -> Result<Option<(Vec<ZoneStep>, bool)>, Failure> {
    let pyramid = Pyramid::new(&first, LEVELS);
    let Some(reference) = Reference::new(&pyramid, shape, exclude, motion) else {
        return Ok(None);
    };
    // Coins du rectangle englobant : jugent la vraisemblance d'un modèle et servent à recaler
    // les images cachées.
    let x0 = shape.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
    let x1 = shape.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
    let y0 = shape.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
    let y1 = shape.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
    let corners = [
        Point::new(x0, y0),
        Point::new(x1, y0),
        Point::new(x1, y1),
        Point::new(x0, y1),
    ];
    let start_area = quad_area(&corners);
    let backward = order.len() > 1 && order[1] < order[0];
    let rate = frame_rate(&set.timestamps);
    let max_hidden = ((MAX_HIDDEN_SECONDS * rate).ceil() as usize).max(1);
    let wanted = order.len();

    // Zone retenue aux deux images précédentes (départ → image) et image précédente.
    let mut last = Homography::IDENTITY;
    let mut before_last = Homography::IDENTITY;
    let mut previous: (GrayFrame, Homography) = (first, Homography::IDENTITY);
    let mut steps: Vec<ZoneStep> = Vec::new();
    // Images portées par la prédiction en attendant que la zone se reconnaisse.
    let mut hidden: Vec<ZoneStep> = Vec::new();
    let mut lost = false;
    progress(1.0 / wanted as f64);
    for (n, &index) in order.iter().enumerate().skip(1) {
        // En arrière, chaque image se lit à sa place ; en avant, à la suite.
        let frame: Option<GrayFrame> = if backward {
            set.frame_at(index)?
        } else {
            set.next_frame()?
        };
        let Some(frame) = frame else { break };
        let image = Pyramid::new(&frame, LEVELS);
        // Prédiction : le mouvement de la dernière image, prolongé.
        let predicted = before_last
            .inverse()
            .and_then(|back| back.then(&last))
            .and_then(|step| last.then(&step))
            .filter(|h| plausible(h, &corners, start_area))
            .unwrap_or(last);
        let top = reference.level_count();
        let mut best: Option<Aligned> = None;
        let consider = |best: &mut Option<Aligned>, a: Option<Aligned>| {
            if let Some(a) = a.filter(|a| plausible(&a.model, &corners, start_area))
                && best.is_none_or(|b| score(&a) > score(&b))
            {
                *best = Some(a);
            }
        };
        consider(&mut best, reference.align(&image, &predicted, top, search));
        if best.is_none_or(|b| verdict(&b) != Verdict::Reliable)
            && corners_gap(&predicted, &last, &corners) > 0.5
        {
            consider(&mut best, reference.align(&image, &last, top, search));
        }
        // Le départ ne se reconnaît plus assez : mouvement d'image à image, puis de nouveau
        // contre le départ.
        if best.is_none_or(|b| verdict(&b) != Verdict::Reliable) {
            let moved_shape: Vec<Point> = shape.iter().map(|c| previous.1.apply(*c)).collect();
            let earlier = Pyramid::new(&previous.0, LEVELS);
            // `previous.1` : départ → image précédente ; le pas cherché va de l'image précédente
            // à la courante.
            if let Some(recent) = Reference::new(&earlier, &moved_shape, &[], motion)
                && let Some(step) = previous.1.inverse().and_then(|back| back.then(&predicted))
                && let Some(moved) = recent.align(&image, &step, recent.level_count(), search)
                && let Some(model) = previous.1.then(&moved.model)
            {
                let refined = reference.align(&image, &model, 1, 0.0);
                consider(&mut best, refined);
                if refined.is_none_or(|r| verdict(&r) == Verdict::Hidden) {
                    // Image à image seulement : douteuse au mieux (elle peut dériver).
                    consider(
                        &mut best,
                        Some(Aligned {
                            model,
                            inliers: moved.inliers.min(DOUBTFUL_INLIERS),
                            correlation: moved.correlation.min(RELIABLE_CORRELATION - 0.01),
                            ..moved
                        }),
                    );
                }
            }
        }
        let t = set.timestamps[index];
        match best.map(|b| (verdict(&b), b)) {
            Some((v, b)) if v != Verdict::Hidden => {
                // Zone reconnue : les images cachées sont recalées entre la dernière place sûre
                // et celle-ci, puis gardées.
                if !hidden.is_empty() {
                    let from = corners.map(|c| last_kept(&steps).apply(c));
                    let to = corners.map(|c| b.model.apply(c));
                    let count = hidden.len() + 1;
                    for (i, h) in hidden.iter_mut().enumerate() {
                        let k = (i + 1) as f64 / count as f64;
                        let q: [Point; 4] = std::array::from_fn(|j| {
                            Point::new(
                                from[j].x + (to[j].x - from[j].x) * k,
                                from[j].y + (to[j].y - from[j].y) * k,
                            )
                        });
                        h.model = Homography::fit(&corners, &q).unwrap_or(h.model);
                    }
                    steps.append(&mut hidden);
                }
                steps.push(ZoneStep {
                    t,
                    model: b.model,
                    confidence: b.correlation.clamp(0.0, 1.0),
                    reliable: v == Verdict::Reliable,
                });
                before_last = last;
                last = b.model;
                previous = (frame, b.model);
            }
            _ => {
                if hidden.len() >= max_hidden {
                    lost = true;
                    break;
                }
                hidden.push(ZoneStep {
                    t,
                    model: predicted,
                    confidence: 0.0,
                    reliable: false,
                });
                before_last = last;
                last = predicted;
            }
        }
        progress((n + 1) as f64 / wanted as f64);
    }
    // Jamais reconnue après s'être cachée : rien d'inventé, arrêt à la dernière image sûre.
    if !hidden.is_empty() {
        lost = true;
    }
    progress(1.0);
    Ok(Some((steps, lost)))
}

/// Modèle de la dernière image gardée (l'identité s'il n'y en a pas).
fn last_kept(steps: &[ZoneStep]) -> Homography {
    steps.last().map_or(Homography::IDENTITY, |s| s.model)
}
/// Images par seconde du lot (médiane des écarts entre instants), 30 par défaut.
fn frame_rate(timestamps: &[f64]) -> f64 {
    let mut steps: Vec<f64> = timestamps
        .windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .filter(|d| *d > 1e-6)
        .collect();
    if steps.is_empty() {
        return 30.0;
    }
    steps.sort_by(f64::total_cmp);
    1.0 / steps[steps.len() / 2]
}

#[cfg(test)]
mod tests {
    use crate::image::{GrayFrame, Point};
    use crate::protocol::handle_line;
    use crate::synthetic::{Texture, apply_h, render_homography};
    use nalgebra::Matrix3;
    use serde_json::{Value, json};
    use std::path::{Path, PathBuf};

    const W: usize = 240;
    const H: usize = 160;

    fn work_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("trackine-surface-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dossier de test");
        dir
    }

    fn write_set(dir: &Path, frames: &[GrayFrame]) {
        let mut raw = Vec::new();
        for f in frames {
            raw.extend_from_slice(&f.data);
        }
        std::fs::write(dir.join("frames-1.raw"), raw).expect("raw");
        let header = json!({
            "raw": "frames-1.raw",
            "count": frames.len(),
            "width": frames[0].width,
            "height": frames[0].height,
            "format": "gray",
            "timestamps": (0..frames.len()).map(|i| i as f64 / 10.0).collect::<Vec<_>>(),
        });
        std::fs::write(dir.join("frames-1.json"), header.to_string()).expect("json");
    }

    fn send(dir: &Path, params: Value) -> Value {
        let line = json!({ "id": 1, "method": "track_surface", "params": params }).to_string();
        let mut last = Value::Null;
        handle_line(dir, &line, &mut |v| last = v);
        last
    }

    /// Une surface qui glisse, tourne un peu et bascule en perspective.
    fn truth(k: usize) -> Matrix3<f64> {
        let t = k as f64;
        Matrix3::new(
            1.0 + 0.008 * t,
            0.008 * t,
            1.5 * t,
            -0.004 * t,
            1.0 - 0.004 * t,
            0.8 * t,
            0.0001 * t,
            -0.00006 * t,
            1.0,
        )
    }

    const SURFACE: [Point; 4] = [
        Point { x: 70.0, y: 45.0 },
        Point { x: 160.0, y: 45.0 },
        Point { x: 160.0, y: 115.0 },
        Point { x: 70.0, y: 115.0 },
    ];

    fn corners_of(frame: &Value) -> Vec<Point> {
        frame["corners"]
            .as_array()
            .expect("coins")
            .iter()
            .map(|c| Point::new(c[0].as_f64().unwrap_or(0.0), c[1].as_f64().unwrap_or(0.0)))
            .collect()
    }

    fn worst(found: &[Point], k: usize) -> f64 {
        found
            .iter()
            .zip(SURFACE)
            .map(|(f, s)| f.distance(apply_h(&truth(k), s)))
            .fold(0.0, f64::max)
    }

    fn surface_json(k: usize) -> Value {
        json!(SURFACE.map(|s| {
            let p = apply_h(&truth(k), s);
            [p.x, p.y]
        }))
    }

    #[test]
    fn a_surface_is_followed_forward_with_its_four_corners() {
        let dir = work_dir("forward");
        let tex = Texture::new(31);
        let frames: Vec<GrayFrame> = (0..10)
            .map(|k| render_homography(&tex, W, H, &truth(k)))
            .collect();
        write_set(&dir, &frames);
        let reply = send(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward", "corners": surface_json(0) }),
        );
        let result = &reply["result"];
        assert_eq!(result["start"], 0.0);
        assert_eq!(result["lost"], false);
        let found = result["frames"].as_array().expect("images");
        assert_eq!(found.len(), 9);
        for (i, f) in found.iter().enumerate() {
            let e = worst(&corners_of(f), i + 1);
            assert!(e < 0.5, "image {} : pire coin {e} px", i + 1);
            assert!(f["confidence"].as_f64().unwrap_or(0.0) > 0.75);
        }
    }

    #[test]
    fn a_surface_that_grows_by_half_keeps_its_corners_without_drift() {
        // Agrandie de 50 % en 40 images, autour du centre de la surface : au-delà de 10 %, le
        // premier étage ne se compare plus à l'image de départ ; le recalage direct, si.
        let grow = |k: usize| {
            let s = 1.0 + 0.0125 * k as f64;
            let (cx, cy) = (115.0, 80.0);
            Matrix3::new(
                s,
                0.0,
                cx * (1.0 - s),
                0.0,
                s,
                cy * (1.0 - s),
                0.0,
                0.0,
                1.0,
            )
        };
        let small = [
            Point::new(85.0, 60.0),
            Point::new(145.0, 60.0),
            Point::new(145.0, 100.0),
            Point::new(85.0, 100.0),
        ];
        let dir = work_dir("grow");
        let tex = Texture::new(34);
        let frames: Vec<GrayFrame> = (0..=40)
            .map(|k| render_homography(&tex, W, H, &grow(k)))
            .collect();
        write_set(&dir, &frames);
        let reply = send(
            &dir,
            json!({
                "frames": "frames-1.json",
                "direction": "forward",
                "corners": small.map(|p| [p.x, p.y]),
            }),
        );
        let found = reply["result"]["frames"].as_array().expect("images");
        assert_eq!(found.len(), 40);
        let last = corners_of(&found[39]);
        let worst = last
            .iter()
            .zip(small)
            .map(|(f, s)| f.distance(apply_h(&grow(40), s)))
            .fold(0.0, f64::max);
        assert!(worst < 0.1, "pire coin {worst} px");
    }

    #[test]
    fn a_surface_is_followed_backward_one_step_at_a_time() {
        let dir = work_dir("backward");
        let tex = Texture::new(32);
        let frames: Vec<GrayFrame> = (0..6)
            .map(|k| render_homography(&tex, W, H, &truth(k)))
            .collect();
        write_set(&dir, &frames);
        let reply = send(
            &dir,
            json!({
                "frames": "frames-1.json",
                "direction": "backward",
                "steps": 1,
                "corners": surface_json(5),
            }),
        );
        let result = &reply["result"];
        assert_eq!(result["start"], 0.5);
        let found = result["frames"].as_array().expect("images");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0]["t"], 0.4);
        assert!(worst(&corners_of(&found[0]), 4) < 0.5);
    }

    #[test]
    fn a_surface_that_disappears_stops_the_tracking() {
        let dir = work_dir("lost");
        let tex = Texture::new(33);
        let other = Texture::new(99);
        let mut frames: Vec<GrayFrame> = (0..4)
            .map(|k| render_homography(&tex, W, H, &truth(k)))
            .collect();
        // Plan suivant : une autre image, la surface n'y est plus.
        frames.push(render_homography(&other, W, H, &truth(4)));
        write_set(&dir, &frames);
        let reply = send(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward", "corners": surface_json(0) }),
        );
        let result = &reply["result"];
        assert_eq!(result["lost"], true);
        assert_eq!(result["frames"].as_array().map(Vec::len), Some(3));
    }

    #[test]
    fn bad_surfaces_are_refused_with_clear_codes() {
        let dir = work_dir("bad");
        let flat = GrayFrame::from_fn(W, H, |_, _| 0.5);
        write_set(&dir, &[flat.clone(), flat]);
        let uniform = send(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "forward", "corners": surface_json(0) }),
        );
        assert_eq!(uniform["error"]["code"], "too_uniform");
        let outside = send(
            &dir,
            json!({
                "frames": "frames-1.json",
                "direction": "forward",
                "corners": [[-50, -50], [10, -50], [10, 10], [-50, 10]],
            }),
        );
        assert_eq!(outside["error"]["code"], "bad_region");
        let sideways = send(
            &dir,
            json!({ "frames": "frames-1.json", "direction": "up", "corners": surface_json(0) }),
        );
        assert_eq!(sideways["error"]["code"], "bad_params");
    }
}
