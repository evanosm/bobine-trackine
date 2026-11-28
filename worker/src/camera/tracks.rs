//! Points suivis sur tout le clip : coins de Shi-Tomasi, Lucas-Kanade pyramidal aller-retour
//! d'image en image, et ré-ensemencement dans les zones vides quand des points se perdent.
//! Chaque point suivi (« piste ») garde sa position à chaque image où il est vu.

use crate::features::good_features;
use crate::frames::Failure;
use crate::image::{GrayFrame, Point, Rect};
use crate::lk::{LkParams, PointStatus, Pyramid, track_points};

/// Une position d'une piste.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sighting {
    pub frame: usize,
    pub at: Point,
}

/// Un point suivi : ses positions (images croissantes) et la somme de ses gris (0 à 255).
#[derive(Clone, Debug, Default)]
pub struct Track {
    pub sightings: Vec<Sighting>,
    gray_sum: f64,
}

impl Track {
    /// Gris moyen du point (0 à 255).
    pub fn gray(&self) -> f64 {
        if self.sightings.is_empty() {
            return 0.0;
        }
        self.gray_sum / self.sightings.len() as f64
    }

    /// Position à l'image `frame`, si le point y est vu.
    pub fn at(&self, frame: usize) -> Option<Point> {
        // Les images sont croissantes : recherche dichotomique.
        self.sightings
            .binary_search_by_key(&frame, |s| s.frame)
            .ok()
            .map(|i| self.sightings[i].at)
    }

    pub fn first_frame(&self) -> usize {
        self.sightings.first().map_or(0, |s| s.frame)
    }

    pub fn last_frame(&self) -> usize {
        self.sightings.last().map_or(0, |s| s.frame)
    }
}

/// Toutes les pistes d'un clip.
#[derive(Clone, Debug)]
pub struct ClipTracks {
    pub width: usize,
    pub height: usize,
    /// Images lues (ignorées comprises).
    pub frame_count: usize,
    /// Vrai pour une image analysée (ni ignorée, ni manquante).
    pub analyzed: Vec<bool>,
    pub tracks: Vec<Track>,
}

impl ClipTracks {
    /// Pistes vues à chaque image : `(piste, position)`.
    pub fn by_frame(&self) -> Vec<Vec<(usize, Point)>> {
        let mut out = vec![Vec::new(); self.frame_count];
        for (id, track) in self.tracks.iter().enumerate() {
            for s in &track.sightings {
                out[s.frame].push((id, s.at));
            }
        }
        out
    }
}

/// Réglages du suivi de clip.
#[derive(Clone, Copy, Debug)]
pub struct TrackingParams {
    /// Nombre de points suivis visé à chaque image.
    pub target: usize,
    pub lk: LkParams,
    /// Écart aller-retour maximal (pixels) d'un point gardé.
    pub forward_backward: f64,
}

impl Default for TrackingParams {
    fn default() -> Self {
        Self {
            target: 500,
            lk: LkParams::default(),
            forward_backward: 0.5,
        }
    }
}

/// Grille d'occupation : une case par `cell` pixels, pour garder les nouveaux points loin des
/// points déjà suivis sans comparer toutes les paires.
struct Occupancy {
    cell: f64,
    columns: usize,
    rows: usize,
    taken: Vec<bool>,
}

impl Occupancy {
    fn new(width: usize, height: usize, cell: f64) -> Self {
        let columns = (width as f64 / cell).ceil() as usize + 1;
        let rows = (height as f64 / cell).ceil() as usize + 1;
        Self {
            cell,
            columns,
            rows,
            taken: vec![false; columns * rows],
        }
    }

    fn index(&self, p: Point) -> usize {
        let cx = ((p.x.max(0.0) / self.cell) as usize).min(self.columns - 1);
        let cy = ((p.y.max(0.0) / self.cell) as usize).min(self.rows - 1);
        cy * self.columns + cx
    }

    fn is_free(&self, p: Point) -> bool {
        !self.taken[self.index(p)]
    }

    fn take(&mut self, p: Point) {
        let i = self.index(p);
        self.taken[i] = true;
    }
}

/// Suit des points sur tout le clip. `next_frame` donne les images dans l'ordre (`None` à la fin) ;
/// les images de `ignored` sont lues mais pas analysées (les points passent par-dessus).
/// `progress` reçoit l'avancement de 0 à 1 et renvoie faux pour arrêter (résultat partiel).
pub fn track_clip(
    next_frame: &mut dyn FnMut() -> Result<Option<GrayFrame>, Failure>,
    count: usize,
    ignored: &[usize],
    params: &TrackingParams,
    progress: &mut dyn FnMut(f64) -> bool,
) -> Result<ClipTracks, Failure> {
    let mut tracks: Vec<Track> = Vec::new();
    let mut analyzed = Vec::with_capacity(count);
    let mut active: Vec<usize> = Vec::new();
    let mut previous: Option<Pyramid> = None;
    let (mut width, mut height) = (0usize, 0usize);
    let border = params.lk.window_radius + 2;
    let mut index = 0usize;
    while let Some(frame) = next_frame()? {
        if !progress(index as f64 / count.max(1) as f64) {
            break;
        }
        if ignored.contains(&index) {
            analyzed.push(false);
            index += 1;
            continue;
        }
        analyzed.push(true);
        width = frame.width;
        height = frame.height;
        let pyramid = Pyramid::new(&frame, params.lk.levels);

        // 1. Les points suivis passent de l'image précédente à celle-ci (aller, puis retour pour
        // vérifier : un point qui ne revient pas à sa place a glissé).
        if let Some(prev) = &previous {
            let from: Vec<Point> = active
                .iter()
                .map(|&id| {
                    tracks[id]
                        .sightings
                        .last()
                        .map_or(Point::default(), |s| s.at)
                })
                .collect();
            let forward = track_points(prev, &pyramid, &from, None, &params.lk);
            let found: Vec<Point> = forward.iter().map(|t| t.position).collect();
            let backward = track_points(&pyramid, prev, &found, Some(&from), &params.lk);
            let mut kept = Vec::with_capacity(active.len());
            for (k, &id) in active.iter().enumerate() {
                let ok = forward[k].status == PointStatus::Tracked
                    && backward[k].status == PointStatus::Tracked
                    && backward[k].position.distance(from[k]) < params.forward_backward;
                if ok {
                    tracks[id].sightings.push(Sighting {
                        frame: index,
                        at: found[k],
                    });
                    kept.push(id);
                }
            }
            active = kept;
        }

        // 2. Nouveaux points dans les zones vides, quand il en manque.
        let spacing = ((width * height) as f64 / params.target.max(1) as f64)
            .sqrt()
            .clamp(6.0, 60.0)
            * 0.7;
        if active.len() < params.target * 9 / 10 {
            let mut grid = Occupancy::new(width, height, spacing);
            for &id in &active {
                if let Some(s) = tracks[id].sightings.last() {
                    grid.take(s.at);
                }
            }
            let whole = Rect::new(0.0, 0.0, width as f64, height as f64);
            let candidates = good_features(
                pyramid.base(),
                &whole,
                params.target * 2,
                spacing,
                1,
                border,
            );
            for p in candidates {
                if active.len() >= params.target {
                    break;
                }
                if grid.is_free(p) {
                    grid.take(p);
                    tracks.push(Track {
                        sightings: vec![Sighting {
                            frame: index,
                            at: p,
                        }],
                        gray_sum: 0.0,
                    });
                    active.push(tracks.len() - 1);
                }
            }
        }

        // 3. Gris de chaque point vu ici (couleur du nuage de points).
        let base = &pyramid.base().image;
        for &id in &active {
            if let Some(s) = tracks[id].sightings.last() {
                tracks[id].gray_sum += f64::from(base.sample(s.at.x, s.at.y)) * 255.0;
            }
        }
        previous = Some(pyramid);
        index += 1;
    }
    // Une piste vue une seule fois n'apporte rien.
    tracks.retain(|t| t.sightings.len() >= 2);
    Ok(ClipTracks {
        width,
        height,
        frame_count: analyzed.len(),
        analyzed,
        tracks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synthetic::{Texture, render_translated};

    fn frames_of(list: Vec<GrayFrame>) -> impl FnMut() -> Result<Option<GrayFrame>, Failure> {
        let mut list = list.into_iter();
        move || Ok(list.next())
    }

    #[test]
    fn points_follow_a_sliding_texture_for_the_whole_clip() {
        let tex = Texture::new(7);
        let frames: Vec<GrayFrame> = (0..10)
            .map(|k| render_translated(&tex, 160, 120, 1.5 * k as f64, 0.5 * k as f64))
            .collect();
        let mut next = frames_of(frames);
        let params = TrackingParams {
            target: 80,
            ..TrackingParams::default()
        };
        let clip = track_clip(&mut next, 10, &[], &params, &mut |_| true).expect("suivi");
        let long = clip
            .tracks
            .iter()
            .filter(|t| t.first_frame() == 0 && t.last_frame() == 9)
            .count();
        assert!(long >= 40, "{long} pistes de bout en bout");
        for t in clip.tracks.iter().filter(|t| t.first_frame() == 0) {
            let (a, b) = (t.sightings[0].at, t.sightings[t.sightings.len() - 1].at);
            let k = t.last_frame() as f64;
            assert!((b.x - a.x - 1.5 * k).abs() < 0.2 && (b.y - a.y - 0.5 * k).abs() < 0.2);
        }
    }

    #[test]
    fn ignored_frames_are_skipped_and_tracks_cross_them() {
        let tex = Texture::new(3);
        let frames: Vec<GrayFrame> = (0..6)
            .map(|k| render_translated(&tex, 160, 120, k as f64, 0.0))
            .collect();
        let mut next = frames_of(frames);
        let clip = track_clip(
            &mut next,
            6,
            &[2, 3],
            &TrackingParams::default(),
            &mut |_| true,
        )
        .expect("suivi");
        assert_eq!(clip.analyzed, vec![true, true, false, false, true, true]);
        assert!(clip.tracks.iter().all(|t| t.at(2).is_none()));
        assert!(
            clip.tracks
                .iter()
                .any(|t| t.at(1).is_some() && t.at(4).is_some())
        );
    }

    #[test]
    fn a_flat_image_gives_no_tracks() {
        let frames: Vec<GrayFrame> = (0..5)
            .map(|_| GrayFrame::from_fn(160, 120, |_, _| 0.5))
            .collect();
        let mut next = frames_of(frames);
        let clip = track_clip(&mut next, 5, &[], &TrackingParams::default(), &mut |_| true)
            .expect("suivi");
        assert!(clip.tracks.is_empty());
    }
}
