//! Méthodes du protocole pour la caméra 3D (branchées dans `crate::protocol::handle_line`) :
//! - `camera_solve` : résout la caméra d'un lot d'images ;
//! - `camera_project` : points 3D → position, échelle et rotation à chaque image (objets nuls) ;
//! - `camera_plane` : plan ajusté sur des points 3D et rectangle posé dessus, coins projetés à
//!   chaque image (effet `corner_pin`).
//!
//! `camera_project` et `camera_plane` sont sans état : le plugin leur renvoie les `cameras` reçues
//! de `camera_solve` (rien n'est gardé en mémoire ni sur disque entre deux appels).
//!
//! Unités : pixels des images du lot (`width` × `height`) ; pour l'image source, multiplier
//! positions et focale par `largeur source / width`. Repère du monde : caméra de la première
//! image résolue à l'origine (x à droite, y vers le bas, z vers l'avant), distance médiane des
//! points à cette caméra = 1.

use super::reproject::{
    FrameCamera, PlaneRect, default_rect, fit_plane, project_point, project_rect, rect_corners,
};
use super::{Focal, SolveOptions, solve};
use crate::frames::{Failure, FrameSet};
use nalgebra::Vector3;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

fn bad_params(error: serde_json::Error) -> Failure {
    Failure::new("bad_params", error.to_string())
}

/// Arrondi au centième : des sorties lisibles et un JSON deux fois plus court.
fn r2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Arrondi au millionième (positions 3D, rotations).
fn r6(v: f64) -> f64 {
    (v * 1e6).round() / 1e6
}

#[derive(Debug, Deserialize)]
struct SolveRequest {
    frames: String,
    /// `fixed_known` (avec `focal`), `fixed_unknown` (défaut) ou `varying` (zoom).
    #[serde(default = "unknown")]
    focal_mode: String,
    /// Focale en pixels des images du lot (`fixed_known`).
    focal: Option<f64>,
    /// Points suivis visés par image (50 à 3 000 ; 500 par défaut).
    #[serde(default = "default_points")]
    points: usize,
    /// Indices (dans le lot) des images à ne pas analyser.
    #[serde(default)]
    ignore: Vec<usize>,
    /// Vrai : `seen` ne garde que la première et la dernière image où le point est vu (une
    /// réponse bien plus courte sur un long clip, assez pour savoir quand le dessiner).
    #[serde(default)]
    seen_ends: bool,
}

fn unknown() -> String {
    "fixed_unknown".to_string()
}

fn default_points() -> usize {
    500
}

/// `camera_solve` : voir le README (« Protocole »).
pub fn camera_solve(
    work_dir: &Path,
    params: &Value,
    progress: &mut dyn FnMut(f64),
) -> Result<Value, Failure> {
    let p: SolveRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    let focal = match (p.focal_mode.as_str(), p.focal) {
        ("fixed_known", Some(f)) if f.is_finite() && f > 1.0 => Focal::Known(f),
        ("fixed_known", _) => {
            return Err(Failure::new(
                "bad_params",
                "fixed_known needs a focal > 1 (pixels)",
            ));
        }
        ("fixed_unknown", _) => Focal::Unknown,
        ("varying", _) => Focal::Varying,
        _ => {
            return Err(Failure::new(
                "bad_params",
                "focal_mode must be fixed_known, fixed_unknown or varying",
            ));
        }
    };
    let mut set = FrameSet::open(work_dir, &p.frames)?;
    let options = SolveOptions {
        focal,
        points: p.points.clamp(50, 3000),
        ignored: p.ignore,
        ..SolveOptions::default()
    };
    let ends = p.seen_ends;
    let count = set.count;
    let mut next = || set.next_frame();
    // Bobine arrête un calcul en tuant le programme : rien n'est écrit sur disque, l'arrêt est sûr.
    let solution = solve(&mut next, count, &options, &mut |v| {
        progress(v);
        true
    })?;
    progress(1.0);
    let timestamps = set.timestamps.clone();
    let frames: Vec<Value> = solution
        .cameras
        .iter()
        .enumerate()
        .map(|(i, c)| {
            json!({
                "t": timestamps.get(i).copied().unwrap_or(i as f64),
                "rotation": c.rotation.map(r6),
                "position": c.position.map(r6),
                "focal": r2(c.focal),
                "solved": c.solved,
            })
        })
        .collect();
    let points: Vec<Value> = solution
        .points
        .iter()
        .map(|p| {
            let all: Vec<[f64; 3]> = p
                .sightings
                .iter()
                .map(|(f, at)| [*f as f64, r2(at.x), r2(at.y)])
                .collect();
            let seen = match (all.first(), all.last()) {
                (Some(first), Some(last)) if ends && all.len() > 2 => vec![*first, *last],
                _ => all,
            };
            json!({
                "position": [r6(p.position.x), r6(p.position.y), r6(p.position.z)],
                "gray": p.gray.round(),
                "error": r2(p.error),
                "seen": seen,
            })
        })
        .collect();
    let (reason, message) = match &solution.reason {
        Some((code, message)) => (json!(code), json!(message)),
        None => (Value::Null, Value::Null),
    };
    Ok(json!({
        "status": solution.status.name(),
        "reason": reason,
        "message": message,
        "width": solution.width,
        "height": solution.height,
        "error": { "mean": r2(solution.error_mean), "rms": r2(solution.error_rms) },
        "keyframes": solution.keyframes,
        "frames": frames,
        "points": points,
    }))
}

#[derive(Debug, Deserialize)]
struct ProjectRequest {
    width: usize,
    height: usize,
    /// Les `frames` rendues par `camera_solve`.
    cameras: Vec<FrameCamera>,
    /// Image où l'échelle vaut 1 et la rotation 0 (0 par défaut).
    #[serde(default)]
    reference: usize,
    points: Vec<[f64; 3]>,
}

fn check_size(width: usize, height: usize, cameras: &[FrameCamera]) -> Result<(), Failure> {
    if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
        return Err(Failure::new("bad_params", "width and height out of range"));
    }
    if cameras.is_empty() || cameras.len() > 20_000 {
        return Err(Failure::new("bad_params", "1 to 20000 cameras expected"));
    }
    let finite = cameras.iter().all(|c| {
        c.rotation.iter().chain(&c.position).all(|v| v.is_finite())
            && c.focal.is_finite()
            && c.focal > 0.0
    });
    if !finite {
        return Err(Failure::new(
            "bad_params",
            "cameras must hold finite numbers",
        ));
    }
    Ok(())
}

fn finite_point(p: &[f64; 3]) -> Result<Vector3<f64>, Failure> {
    if p.iter().all(|v| v.is_finite()) {
        Ok(Vector3::from(*p))
    } else {
        Err(Failure::new("bad_params", "points must be finite numbers"))
    }
}

/// `camera_project` : pour chaque point, une pose par image (`null` si le point est derrière la caméra).
pub fn camera_project(params: &Value) -> Result<Value, Failure> {
    let p: ProjectRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    check_size(p.width, p.height, &p.cameras)?;
    if p.points.is_empty() || p.points.len() > 1000 {
        return Err(Failure::new("bad_params", "1 to 1000 points expected"));
    }
    let mut tracks = Vec::with_capacity(p.points.len());
    for point in &p.points {
        let x = finite_point(point)?;
        let poses: Vec<Value> = project_point(&p.cameras, p.width, p.height, &x, p.reference)
            .iter()
            .map(|pose| match pose {
                Some(n) => json!({
                    "x": r2(n.x),
                    "y": r2(n.y),
                    "scale": r6(n.scale),
                    "rotation": r6(n.rotation),
                }),
                None => Value::Null,
            })
            .collect();
        tracks.push(Value::Array(poses));
    }
    Ok(json!({ "tracks": tracks }))
}

#[derive(Debug, Deserialize)]
struct PlaneRequest {
    width: usize,
    height: usize,
    cameras: Vec<FrameCamera>,
    #[serde(default)]
    reference: usize,
    /// Points choisis (3 au moins) ; au-delà de 3, RANSAC écarte ceux hors du plan.
    points: Vec<[f64; 3]>,
    /// Distance au plan (unités de la scène) d'un point gardé ; 0,02 par défaut.
    #[serde(default = "plane_threshold")]
    threshold: f64,
    /// Centre du rectangle (ramené sur le plan) ; par défaut le centre des points.
    center: Option<[f64; 3]>,
    /// Largeur et hauteur (unités de la scène) ; par défaut un carré de deux fois l'écart médian
    /// des points à leur centre.
    size: Option<[f64; 2]>,
    /// Rotation dans le plan (radians).
    #[serde(default)]
    angle: f64,
}

fn plane_threshold() -> f64 {
    0.02
}

/// `camera_plane` : plan, rectangle et coins projetés à chaque image.
pub fn camera_plane(params: &Value) -> Result<Value, Failure> {
    let p: PlaneRequest = serde_json::from_value(params.clone()).map_err(bad_params)?;
    check_size(p.width, p.height, &p.cameras)?;
    if p.points.len() < 3 || p.points.len() > 10_000 {
        return Err(Failure::new("bad_params", "3 to 10000 points expected"));
    }
    if !p.threshold.is_finite() || p.threshold <= 0.0 || !p.angle.is_finite() {
        return Err(Failure::new(
            "bad_params",
            "threshold and angle must be finite",
        ));
    }
    let points = p
        .points
        .iter()
        .map(finite_point)
        .collect::<Result<Vec<Vector3<f64>>, Failure>>()?;
    let Some(plane) = fit_plane(&points, p.threshold) else {
        return Err(Failure::new(
            "no_plane",
            "the points are aligned: no plane goes through them",
        ));
    };
    let kept: Vec<Vector3<f64>> = points
        .iter()
        .zip(&plane.inliers)
        .filter(|(_, keep)| **keep)
        .map(|(x, _)| *x)
        .collect();
    let mut rect: PlaneRect = default_rect(&kept);
    if let Some(c) = &p.center {
        rect.center = finite_point(c)?;
    }
    if let Some([w, h]) = p.size {
        if !(w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0) {
            return Err(Failure::new("bad_params", "size must be positive numbers"));
        }
        rect.width = w;
        rect.height = h;
    }
    rect.angle = p.angle;
    let Some(reference) = p.cameras.get(p.reference) else {
        return Err(Failure::new("bad_params", "reference is not a frame index"));
    };
    let Some(corners) = rect_corners(&plane, &rect, reference) else {
        return Err(Failure::new("no_plane", "the plane is seen edge-on"));
    };
    let projected: Vec<Value> = project_rect(&p.cameras, p.width, p.height, &corners)
        .iter()
        .map(|c| match c {
            Some(c) => json!(c.map(|q| [r2(q.x), r2(q.y)])),
            None => Value::Null,
        })
        .collect();
    Ok(json!({
        "plane": {
            "origin": plane.origin.map(r6),
            "normal": plane.normal.map(r6),
            "inliers": plane.inliers,
        },
        "rect": {
            "center": [r6(rect.center.x), r6(rect.center.y), r6(rect.center.z)],
            "width": r6(rect.width),
            "height": r6(rect.height),
            "angle": rect.angle,
            "corners": corners.map(|c| [r6(c.x), r6(c.y), r6(c.z)]),
        },
        "corners": projected,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::math::Pose;
    use crate::protocol::handle_line;

    fn call(method: &str, params: Value) -> Value {
        let mut out = Vec::new();
        let line = json!({ "id": 1, "method": method, "params": params }).to_string();
        handle_line(Path::new("/nowhere"), &line, &mut |v| out.push(v));
        out.pop().unwrap_or(Value::Null)
    }

    fn cameras() -> Value {
        let cams: Vec<FrameCamera> = (0..3)
            .map(|k| {
                FrameCamera::from_pose(
                    &Pose::from_center(
                        nalgebra::Matrix3::identity(),
                        Vector3::new(0.1 * k as f64, 0.0, 0.0),
                    ),
                    300.0,
                    true,
                )
            })
            .collect();
        json!(cams)
    }

    #[test]
    fn camera_project_answers_one_pose_per_frame() {
        let v = call(
            "camera_project",
            json!({ "width": 320, "height": 180, "cameras": cameras(), "points": [[0.0, 0.0, 2.0]] }),
        );
        let track = &v["result"]["tracks"][0];
        assert_eq!(track.as_array().map(Vec::len), Some(3));
        assert_eq!(track[0]["x"], json!(159.5));
        assert_eq!(track[1]["x"], json!(159.5 - 15.0));
    }

    #[test]
    fn camera_plane_answers_four_corners_per_frame() {
        let v = call(
            "camera_plane",
            json!({
                "width": 320, "height": 180, "cameras": cameras(),
                "points": [[-0.5, 1.0, 2.0], [0.5, 1.0, 2.0], [0.0, 1.0, 3.0]],
                "size": [0.4, 0.2],
            }),
        );
        let corners = &v["result"]["corners"];
        assert_eq!(corners.as_array().map(Vec::len), Some(3));
        assert_eq!(corners[0].as_array().map(Vec::len), Some(4));
    }

    #[test]
    fn camera_solve_refuses_an_unknown_focal_mode() {
        let v = call(
            "camera_solve",
            json!({ "frames": "frames-1.json", "focal_mode": "zoom" }),
        );
        assert_eq!(v["error"]["code"], json!("bad_params"));
    }

    #[test]
    fn camera_plane_refuses_aligned_points() {
        let v = call(
            "camera_plane",
            json!({
                "width": 320, "height": 180, "cameras": cameras(),
                "points": [[0.0, 1.0, 2.0], [1.0, 1.0, 2.0], [2.0, 1.0, 2.0]],
            }),
        );
        assert_eq!(v["error"]["code"], json!("no_plane"));
    }
}
