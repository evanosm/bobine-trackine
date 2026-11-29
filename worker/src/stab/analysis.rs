//! Analyse d'un plan à stabiliser : des points suivis sur tout le clip (pistes), gardés dans le
//! dossier de travail. C'est la partie longue ; le lissage et le rendu en repartent sans relire les
//! images, et une piste retirée par l'utilisateur est simplement ignorée.

use crate::camera::tracks::{TrackingParams, track_clip};
use crate::frames::{Failure, FrameSet};
use crate::geometry::{RansacParams, ransac_similarity};
use crate::image::Point;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Version du format gardé (une analyse d'une autre version est refaite).
const VERSION: u32 = 1;
const FOLDER: &str = "stab";

/// Une piste : un point du décor vu sur des images consécutives.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Track {
    /// Première image où il est vu.
    pub start: usize,
    /// Positions `[x0, y0, x1, y1, …]` (pixels des images analysées), une par image.
    pub xy: Vec<f32>,
}

impl Track {
    pub fn len(&self) -> usize {
        self.xy.len() / 2
    }

    pub fn is_empty(&self) -> bool {
        self.xy.is_empty()
    }

    /// Position à l'image `frame`, si la piste y est vue.
    pub fn at(&self, frame: usize) -> Option<Point> {
        let i = frame.checked_sub(self.start)?;
        if i >= self.len() {
            return None;
        }
        Some(Point::new(
            f64::from(self.xy[2 * i]),
            f64::from(self.xy[2 * i + 1]),
        ))
    }
}

/// L'analyse d'un clip : taille des images analysées, instants et pistes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Analysis {
    pub version: u32,
    pub width: usize,
    pub height: usize,
    /// Instant de chaque image analysée, en secondes depuis le début du clip.
    pub timestamps: Vec<f64>,
    pub detailed: bool,
    pub tracks: Vec<Track>,
}

/// Une correspondance d'une image à la suivante : la piste et ses deux positions.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Match {
    pub track: usize,
    pub from: Point,
    pub to: Point,
}

impl Analysis {
    pub fn frame_count(&self) -> usize {
        self.timestamps.len()
    }

    /// Correspondances de chaque paire d'images `(k − 1, k)`, `k` de 1 à n − 1 (indice `k − 1`),
    /// sans les pistes `removed`.
    pub fn pairs(&self, removed: &[usize]) -> Vec<Vec<Match>> {
        let n = self.frame_count();
        let mut out = vec![Vec::new(); n.saturating_sub(1)];
        let mut skip = vec![false; self.tracks.len()];
        for &id in removed {
            if let Some(s) = skip.get_mut(id) {
                *s = true;
            }
        }
        for (id, track) in self.tracks.iter().enumerate() {
            if skip[id] {
                continue;
            }
            for i in 1..track.len() {
                let k = track.start + i;
                if let (Some(from), Some(to), Some(list)) =
                    (track.at(k - 1), track.at(k), out.get_mut(k - 1))
                {
                    list.push(Match {
                        track: id,
                        from,
                        to,
                    });
                }
            }
        }
        out
    }

    /// Points vus à l'image `frame` : `(piste, position, suit le mouvement de l'image)`. Le
    /// dernier champ est faux pour un point qui bouge autrement que le décor (un objet qui passe).
    pub fn points_at(&self, frame: usize) -> Vec<(usize, Point, bool)> {
        let mut seen: Vec<(usize, Point)> = Vec::new();
        let mut moved: Vec<(usize, Point, Point)> = Vec::new();
        for (id, track) in self.tracks.iter().enumerate() {
            let Some(p) = track.at(frame) else { continue };
            seen.push((id, p));
            // Le mouvement vers l'image voisine (suivante, sinon précédente) sert au verdict.
            let other = track.at(frame + 1).or_else(|| {
                frame
                    .checked_sub(1)
                    .and_then(|f| track.at(f))
                    .map(|q| p.plus(p.minus(q)))
            });
            if let Some(q) = other {
                moved.push((id, p, q));
            }
        }
        let src: Vec<Point> = moved.iter().map(|m| m.1).collect();
        let dst: Vec<Point> = moved.iter().map(|m| m.2).collect();
        let params = RansacParams {
            threshold: 1.0,
            ..RansacParams::default()
        };
        let mut agrees = vec![true; self.tracks.len()];
        if let Some(r) = ransac_similarity(&src, &dst, &params) {
            for (m, inlier) in moved.iter().zip(&r.inliers) {
                agrees[m.0] = *inlier;
            }
        }
        seen.into_iter()
            .map(|(id, p)| (id, p, agrees[id]))
            .collect()
    }
}

/// Points suivis visés par image : 250, ou 600 pour une analyse détaillée.
pub fn target_points(detailed: bool) -> usize {
    if detailed { 600 } else { 250 }
}

/// Analyse le lot `set` : pistes sur tout le clip. `progress` reçoit 0 à 1.
pub fn analyze(
    set: &mut FrameSet,
    detailed: bool,
    progress: &mut dyn FnMut(f64),
) -> Result<Analysis, Failure> {
    let params = TrackingParams {
        target: target_points(detailed),
        ..TrackingParams::default()
    };
    let count = set.count;
    let tracks = track_clip(&mut || set.next_frame(), count, &[], &params, &mut |v| {
        progress(v);
        true
    })?;
    let tracks = tracks
        .tracks
        .iter()
        .map(|t| Track {
            start: t.first_frame(),
            // Au centième de pixel : le fichier reste deux fois plus petit.
            xy: t
                .sightings
                .iter()
                .flat_map(|s| [round2(s.at.x), round2(s.at.y)])
                .collect(),
        })
        .collect();
    Ok(Analysis {
        version: VERSION,
        width: set.width,
        height: set.height,
        timestamps: set.timestamps.clone(),
        detailed,
        tracks,
    })
}

fn round2(v: f64) -> f32 {
    ((v * 100.0).round() / 100.0) as f32
}

fn path_of(work_dir: &Path, key: &str) -> PathBuf {
    crate::store::data_dir(work_dir)
        .join(FOLDER)
        .join(crate::store::file_name(&format!("stab:{key}")))
}

/// Garde l'analyse sous `key` dans le dossier de données (`store::data_dir`).
pub fn save(work_dir: &Path, key: &str, analysis: &Analysis) -> Result<(), Failure> {
    let io = |e: std::io::Error| Failure::new("io", e.to_string());
    let text = serde_json::to_string(analysis).map_err(|e| Failure::new("io", e.to_string()))?;
    std::fs::create_dir_all(crate::store::data_dir(work_dir).join(FOLDER)).map_err(io)?;
    // Écrit à côté puis renomme : un fichier n'est jamais lu à moitié écrit.
    let path = path_of(work_dir, key);
    let partial = path.with_extension("part");
    std::fs::write(&partial, text).map_err(io)?;
    std::fs::rename(&partial, &path).map_err(io)
}

/// L'analyse gardée sous `key`, ou `None` (jamais faite, illisible ou d'une autre version).
pub fn load(work_dir: &Path, key: &str) -> Option<Analysis> {
    let text = std::fs::read_to_string(path_of(work_dir, key)).ok()?;
    let analysis: Analysis = serde_json::from_str(&text).ok()?;
    (analysis.version == VERSION && analysis.timestamps.len() >= 2).then_some(analysis)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(start: usize, points: &[(f32, f32)]) -> Track {
        Track {
            start,
            xy: points.iter().flat_map(|&(x, y)| [x, y]).collect(),
        }
    }

    fn sample() -> Analysis {
        Analysis {
            version: VERSION,
            width: 100,
            height: 50,
            timestamps: vec![0.0, 0.1, 0.2],
            detailed: false,
            tracks: vec![
                track(0, &[(1.0, 1.0), (2.0, 1.0), (3.0, 1.0)]),
                track(1, &[(5.0, 5.0), (6.0, 5.0)]),
            ],
        }
    }

    #[test]
    fn pairs_list_every_track_seen_on_both_images() {
        let pairs = sample().pairs(&[]);
        assert_eq!(pairs.len(), 2);
        assert_eq!(pairs[0].len(), 1);
        assert_eq!(pairs[1].len(), 2);
        assert_eq!(pairs[1][1].from, Point::new(5.0, 5.0));
    }

    #[test]
    fn a_removed_track_is_ignored_everywhere() {
        let pairs = sample().pairs(&[0]);
        assert!(pairs[0].is_empty());
        assert_eq!(pairs[1].len(), 1);
        assert_eq!(pairs[1][0].track, 1);
    }

    #[test]
    fn analysis_is_kept_and_read_back_by_its_key() {
        let dir = std::env::temp_dir().join(format!("trackine-stab-{}", std::process::id()));
        let a = sample();
        save(&dir, "clip-1", &a).expect("gardée");
        assert_eq!(load(&dir, "clip-1"), Some(a));
        assert_eq!(load(&dir, "clip-2"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
