//! Tests de bout en bout de la résolution sur la pièce de synthèse (`scene.rs`).

use super::scene::{Move, Scene, path_length, render_clip, trajectory, trajectory_error};
use super::*;

const W: usize = 320;
const H: usize = 180;
const F: f64 = 290.0;

fn run(scene: &Scene, kind: Move, frames: usize, options: &SolveOptions) -> Solution {
    let images = render_clip(scene, kind, frames, W, H, F);
    let mut list = images.into_iter();
    let mut next = move || Ok(list.next());
    solve(&mut next, frames, options, &mut |_| true).expect("lecture des images")
}

/// Dérive : écart maximal de la trajectoire après alignement, en % du chemin parcouru.
fn drift_percent(solution: &Solution, kind: Move, frames: usize) -> f64 {
    let truth: Vec<Vector3<f64>> = trajectory(kind, frames)
        .iter()
        .map(|(p, _)| p.center())
        .collect();
    let estimated: Vec<Vector3<f64>> = solution
        .cameras
        .iter()
        .map(|c| Vector3::from(c.position))
        .collect();
    let (_, max) = trajectory_error(&estimated, &truth);
    100.0 * max / path_length(&truth)
}

#[test]
fn a_pan_with_translation_is_solved_below_half_a_pixel() {
    let options = SolveOptions {
        focal: Focal::Known(F),
        points: 300,
        ..SolveOptions::default()
    };
    let s = run(&Scene::room(), Move::PanTranslate, 40, &options);
    assert_eq!(s.status, Status::Solved, "{:?}", s.reason);
    assert_eq!(s.cameras.len(), 40);
    assert!(s.error_mean < 0.5, "erreur {}", s.error_mean);
    let drift = drift_percent(&s, Move::PanTranslate, 40);
    assert!(drift < 2.0, "dérive {drift} %");
    // Repère : la première caméra à l'origine, distance médiane des points = 1.
    assert!(Vector3::from(s.cameras[0].position).norm() < 1e-9);
    let mut d: Vec<f64> = s.points.iter().map(|p| p.position.norm()).collect();
    assert!((median(&mut d) - 1.0).abs() < 1e-9);
}

#[test]
fn an_unknown_focal_is_estimated() {
    let options = SolveOptions {
        focal: Focal::Unknown,
        points: 300,
        ..SolveOptions::default()
    };
    let s = run(&Scene::room(), Move::PanTranslate, 40, &options);
    assert_eq!(s.status, Status::Solved, "{:?}", s.reason);
    let f = s.cameras[0].focal;
    assert!((f - F).abs() / F < 0.05, "focale {f}");
}

#[test]
fn a_camera_on_a_tripod_is_solved_in_rotation_only() {
    let options = SolveOptions {
        focal: Focal::Unknown,
        points: 300,
        ..SolveOptions::default()
    };
    let s = run(&Scene::room(), Move::RotationOnly, 30, &options);
    assert_eq!(s.status, Status::RotationOnly, "{:?}", s.reason);
    assert!(
        s.cameras
            .iter()
            .all(|c| Vector3::from(c.position).norm() < 1e-9)
    );
    assert!(s.error_mean < 0.5, "erreur {}", s.error_mean);
    let f = s.cameras[0].focal;
    assert!((f - F).abs() / F < 0.05, "focale {f}");
}

#[test]
fn an_untextured_scene_fails_cleanly() {
    let s = run(
        &Scene::bare_room(),
        Move::PanTranslate,
        10,
        &SolveOptions::default(),
    );
    assert_eq!(s.status, Status::Failed);
    assert_eq!(s.reason.map(|r| r.0), Some("not_enough_texture"));
    assert!(s.cameras.is_empty());
}

#[test]
fn stopping_returns_a_stopped_failure() {
    let images = render_clip(&Scene::room(), Move::PanTranslate, 6, W, H, F);
    let mut list = images.into_iter();
    let mut next = move || Ok(list.next());
    let mut calls = 0;
    let s = solve(&mut next, 6, &SolveOptions::default(), &mut |_| {
        calls += 1;
        calls < 3
    })
    .expect("lecture");
    assert_eq!(s.reason.map(|r| r.0), Some("stopped"));
}

#[test]
fn ignored_frames_get_an_interpolated_camera() {
    let options = SolveOptions {
        focal: Focal::Known(F),
        points: 300,
        ignored: vec![12, 13],
        ..SolveOptions::default()
    };
    let s = run(&Scene::room(), Move::PanTranslate, 30, &options);
    assert_eq!(s.status, Status::Solved, "{:?}", s.reason);
    assert_eq!(s.cameras.len(), 30);
    assert!(!s.cameras[12].solved && !s.cameras[13].solved);
    assert!(s.cameras[11].solved && s.cameras[14].solved);
    let mid = Vector3::from(s.cameras[12].position);
    let (a, b) = (
        Vector3::from(s.cameras[11].position),
        Vector3::from(s.cameras[14].position),
    );
    assert!((mid - (a * 2.0 + b) / 3.0).norm() < 1e-6);
    assert!(
        s.points
            .iter()
            .all(|p| p.sightings.iter().all(|(f, _)| *f != 12))
    );
}

#[test]
fn cloud_points_reproject_onto_their_sightings_through_the_output_cameras() {
    let options = SolveOptions {
        focal: Focal::Unknown,
        points: 300,
        ..SolveOptions::default()
    };
    let s = run(&Scene::room(), Move::Handheld, 30, &options);
    assert_eq!(s.status, Status::Solved, "{:?}", s.reason);
    for p in s.points.iter().step_by(10) {
        let track = reproject::project_point(&s.cameras, W, H, &p.position, 0);
        for (frame, at) in &p.sightings {
            let q = track[*frame].expect("le point est vu");
            assert!(Point::new(q.x, q.y).distance(*at) < 3.0);
        }
    }
}

/// Plan long (300 images de 480 × 270, caméra à la main) : les repères du banc. Lourd : lancer
/// avec `cargo test --release -- --ignored`.
#[test]
#[ignore]
fn a_long_handheld_shot_meets_the_quality_targets() {
    let (w, h, f, frames) = (480, 270, 432.0, 300);
    let images = render_clip(&Scene::room(), Move::Handheld, frames, w, h, f);
    let mut list = images.into_iter();
    let mut next = move || Ok(list.next());
    let options = SolveOptions::default();
    let s = solve(&mut next, frames, &options, &mut |_| true).expect("lecture");
    assert_eq!(s.status, Status::Solved, "{:?}", s.reason);
    assert!(s.error_mean < 0.5, "erreur {}", s.error_mean);
    let drift = drift_percent(&s, Move::Handheld, frames);
    assert!(drift < 1.0, "dérive {drift} %");
    assert!((s.cameras[0].focal - f).abs() / f < 0.02);
}
