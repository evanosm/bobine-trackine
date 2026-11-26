//! Points caractéristiques : coins de Shi-Tomasi (plus petite valeur propre de la matrice de
//! structure) et détecteur FAST-9, classés par score et espacés.

use crate::image::{Plane, Point, Rect};
use crate::lk::Level;
use rayon::prelude::*;

/// Score de Shi-Tomasi au pixel (x, y) : plus petite valeur propre moyenne de la matrice de
/// structure sur une fenêtre de (2r+1)².
pub(crate) fn min_eigen(level: &Level, x: isize, y: isize, r: isize) -> f64 {
    let (mut gxx, mut gxy, mut gyy) = (0.0f64, 0.0f64, 0.0f64);
    let w = level.gx.width as isize;
    let inside = x >= r && y >= r && x + r < w && y + r < level.gx.height as isize;
    if inside {
        // Intérieur : lignes de la fenêtre lues par tranches (pas de coordonnées à ramener),
        // mêmes additions dans le même ordre que le cas général.
        let side = (2 * r + 1) as usize;
        for dy in -r..=r {
            let start = ((y + dy) * w + x - r) as usize;
            let gx_row = &level.gx.data[start..start + side];
            let gy_row = &level.gy.data[start..start + side];
            for (&gx, &gy) in gx_row.iter().zip(gy_row) {
                let (ix, iy) = (f64::from(gx), f64::from(gy));
                gxx += ix * ix;
                gxy += ix * iy;
                gyy += iy * iy;
            }
        }
    } else {
        for dy in -r..=r {
            for dx in -r..=r {
                let ix = f64::from(level.gx.at(x + dx, y + dy));
                let iy = f64::from(level.gy.at(x + dx, y + dy));
                gxx += ix * ix;
                gxy += ix * iy;
                gyy += iy * iy;
            }
        }
    }
    let n = ((2 * r + 1) * (2 * r + 1)) as f64;
    let half_trace = (gxx + gyy) / 2.0;
    let det = gxx * gyy - gxy * gxy;
    (half_trace - (half_trace * half_trace - det).max(0.0).sqrt()) / n
}

/// Pixels entiers de `rect` gardés à `margin` du bord de l'image.
fn pixel_range(plane: &Plane, rect: &Rect, margin: isize) -> (isize, isize, isize, isize) {
    let x0 = (rect.x.ceil() as isize).max(margin);
    let y0 = (rect.y.ceil() as isize).max(margin);
    let x1 = ((rect.x + rect.width).floor() as isize).min(plane.width as isize - 1 - margin);
    let y1 = ((rect.y + rect.height).floor() as isize).min(plane.height as isize - 1 - margin);
    (x0, y0, x1, y1)
}

/// Garde les meilleurs candidats (score décroissant) espacés d'au moins `min_distance`.
fn select(mut candidates: Vec<(Point, f64)>, max: usize, min_distance: f64) -> Vec<Point> {
    candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
    // Grille de cases de côté `min_distance` : un point gardé à moins de `min_distance` d'un
    // candidat est forcément dans la case du candidat ou une case voisine. Mêmes décisions que
    // la comparaison avec tous les points gardés (même calcul de distance), bien moins de paires.
    let cell = min_distance.max(1.0);
    let cell_of = |v: f64| (v.max(0.0) / cell) as usize;
    let columns = candidates
        .iter()
        .map(|(p, _)| cell_of(p.x))
        .max()
        .unwrap_or(0)
        + 1;
    let rows = candidates
        .iter()
        .map(|(p, _)| cell_of(p.y))
        .max()
        .unwrap_or(0)
        + 1;
    let mut grid: Vec<Vec<Point>> = vec![Vec::new(); columns * rows];
    let mut out: Vec<Point> = Vec::new();
    for (p, _) in candidates {
        if out.len() >= max {
            break;
        }
        let (cx, cy) = (cell_of(p.x), cell_of(p.y));
        let far_enough = (cy.saturating_sub(1)..=(cy + 1).min(rows - 1)).all(|y| {
            (cx.saturating_sub(1)..=(cx + 1).min(columns - 1)).all(|x| {
                grid[y * columns + x]
                    .iter()
                    .all(|q| q.distance(p) >= min_distance)
            })
        });
        if far_enough {
            grid[cy * columns + cx].push(p);
            out.push(p);
        }
    }
    out
}

/// Coins de Shi-Tomasi dans `rect` : maxima locaux dont le score dépasse `quality` × meilleur
/// score (et `min_score` dans l'absolu), au plus `max`, espacés de `min_distance`.
/// `step` > 1 n'évalue qu'un pixel sur `step` (images entières).
pub(crate) fn good_features(
    level: &Level,
    rect: &Rect,
    max: usize,
    min_distance: f64,
    step: usize,
    border: usize,
) -> Vec<Point> {
    const QUALITY: f64 = 0.05;
    const MIN_SCORE: f64 = 1e-5;
    let (x0, y0, x1, y1) = pixel_range(&level.image, rect, border as isize);
    let step = step.max(1);
    // Une tâche rayon par ligne ; `collect` garde l'ordre des lignes, donc la liste des
    // candidats est identique à celle d'une boucle simple (le tri et `select` en dépendent).
    let ys: Vec<isize> = (y0..=y1).step_by(step).collect();
    let rows: Vec<Vec<(isize, isize, f64)>> = ys
        .par_iter()
        .with_min_len(16)
        .map(|&y| {
            (x0..=x1)
                .step_by(step)
                .map(|x| (x, y, min_eigen(level, x, y, 2)))
                .filter(|&(_, _, s)| s > MIN_SCORE)
                .collect()
        })
        .collect();
    let scored: Vec<(isize, isize, f64)> = rows.into_iter().flatten().collect();
    let best = scored.iter().fold(0.0f64, |best, &(_, _, s)| best.max(s));
    let candidates = scored
        .into_iter()
        .filter(|&(_, _, s)| s >= QUALITY * best)
        .map(|(x, y, s)| (Point::new(x as f64, y as f64), s))
        .collect();
    select(candidates, max, min_distance)
}

/// Les 16 pixels du cercle de Bresenham de rayon 3 utilisé par FAST.
const CIRCLE: [(isize, isize); 16] = [
    (0, -3),
    (1, -3),
    (2, -2),
    (3, -1),
    (3, 0),
    (3, 1),
    (2, 2),
    (1, 3),
    (0, 3),
    (-1, 3),
    (-2, 2),
    (-3, 1),
    (-3, 0),
    (-3, -1),
    (-2, -2),
    (-1, -3),
];

/// Vrai si au moins 9 pixels contigus du cercle sont tous plus clairs (ou tous plus sombres)
/// que le centre de plus de `threshold`. `data[center]` est le centre, `offsets` les 16 pixels
/// du cercle relatifs au centre (le pixel est à 3 px au moins du bord : jamais hors image).
fn is_fast_corner(data: &[f32], center: usize, offsets: &[isize; 16], threshold: f32) -> bool {
    let c = data[center];
    let (hi, lo) = (c + threshold, c - threshold);
    // Un bit par pixel du cercle : plus clair (`bright`) ou plus sombre (`dark`).
    let (mut bright, mut dark) = (0u16, 0u16);
    for (k, &off) in offsets.iter().enumerate() {
        let v = data[(center as isize + off) as usize];
        bright |= u16::from(v > hi) << k;
        dark |= u16::from(v < lo) << k;
    }
    // Neuf bits contigus (en tournant) : on double le cercle sur 32 bits puis on garde les
    // positions où les 9 bits suivants sont tous à 1.
    let has_arc = |mask: u16| {
        let doubled = u32::from(mask) | (u32::from(mask) << 16);
        let mut run = doubled;
        for shift in 1..9 {
            run &= doubled >> shift;
        }
        run != 0
    };
    has_arc(bright) || has_arc(dark)
}

/// Coins FAST-9 dans `rect`, classés par score de Shi-Tomasi (plus stable que le score FAST),
/// au plus `max`, espacés de `min_distance`. `threshold` = écart d'intensité (0 à 1).
pub(crate) fn fast_corners(
    level: &Level,
    rect: &Rect,
    threshold: f32,
    max: usize,
    min_distance: f64,
    border: usize,
) -> Vec<Point> {
    let border = (border as isize).max(3);
    let (x0, y0, x1, y1) = pixel_range(&level.image, rect, border);
    let width = level.image.width as isize;
    let offsets: [isize; 16] = std::array::from_fn(|k| CIRCLE[k].1 * width + CIRCLE[k].0);
    // Une tâche rayon par ligne, lignes rassemblées dans l'ordre (candidats identiques à une
    // boucle simple).
    let ys: Vec<isize> = (y0..=y1).collect();
    let rows: Vec<Vec<(Point, f64)>> = ys
        .par_iter()
        .with_min_len(16)
        .map(|&y| {
            (x0..=x1)
                .filter(|&x| {
                    let center = (y * width + x) as usize;
                    is_fast_corner(&level.image.data, center, &offsets, threshold)
                })
                .map(|x| (Point::new(x as f64, y as f64), min_eigen(level, x, y, 2)))
                .collect()
        })
        .collect();
    select(rows.into_iter().flatten().collect(), max, min_distance)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image::GrayFrame;
    use crate::lk::Pyramid;
    use crate::synthetic::{Texture, render_translated};

    #[test]
    fn a_bright_square_has_fast_corners_at_its_corners() {
        let frame = GrayFrame::from_fn(64, 64, |x, y| {
            if (20.0..40.0).contains(&x) && (20.0..40.0).contains(&y) {
                0.9
            } else {
                0.1
            }
        });
        let pyr = Pyramid::new(&frame, 1);
        let corners = fast_corners(
            pyr.base(),
            &Rect::new(0.0, 0.0, 64.0, 64.0),
            0.2,
            10,
            5.0,
            4,
        );
        assert!(corners.len() >= 4);
        for target in [Point::new(20.0, 20.0), Point::new(39.0, 39.0)] {
            assert!(
                corners.iter().any(|c| c.distance(target) < 3.0),
                "{corners:?}"
            );
        }
    }

    #[test]
    fn flat_image_has_no_features() {
        let frame = GrayFrame::from_fn(64, 64, |_, _| 0.4);
        let pyr = Pyramid::new(&frame, 1);
        let rect = Rect::new(0.0, 0.0, 64.0, 64.0);
        assert!(good_features(pyr.base(), &rect, 20, 4.0, 1, 4).is_empty());
        assert!(fast_corners(pyr.base(), &rect, 0.05, 20, 4.0, 4).is_empty());
    }

    #[test]
    fn textured_image_gives_spread_out_features() {
        let frame = render_translated(&Texture::new(5), 120, 90, 0.0, 0.0);
        let pyr = Pyramid::new(&frame, 1);
        let points = good_features(pyr.base(), &Rect::new(0.0, 0.0, 120.0, 90.0), 30, 8.0, 1, 8);
        assert!(points.len() >= 20, "{}", points.len());
        for (i, p) in points.iter().enumerate() {
            for q in &points[i + 1..] {
                assert!(p.distance(*q) >= 8.0);
            }
        }
    }
}
