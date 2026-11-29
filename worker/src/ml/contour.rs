//! Du masque d'un modèle (logits, positifs = dedans) au tracé d'un masque de Bobine.
//!
//! 1. Garder la plus grande zone (4-connexité) : un tracé de Bobine est UNE courbe fermée.
//! 2. Suivre son bord extérieur au sous-pixel (carrés marchants sur les logits : le bord passe là
//!    où le logit s'annule, interpolé entre deux centres de pixels). Les trous sont ignorés.
//! 3. Rééchantillonner ce bord en `count` sommets également espacés, en partant du point le plus
//!    proche du premier sommet de l'image précédente et dans le même sens : d'une image à l'autre,
//!    le sommet `i` reste au même endroit de l'objet, et l'interpolation entre images clés ne
//!    tourne pas.
//! 4. Poignées de Catmull-Rom : une courbe lisse qui passe par chaque sommet.
//!
//! Repère : pixels de l'image, origine au COIN haut gauche (le pixel `(i, j)` couvre
//! `[i, i + 1) × [j, j + 1)`, son centre est en `(i + 0.5, j + 0.5)`), comme `layerToLot` du plugin.

use crate::image::Point;
use std::collections::VecDeque;

/// Sommet d'un tracé de Bézier ; poignées RELATIVES au sommet (comme `BezierPoint` de Bobine).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PathPoint {
    pub position: Point,
    pub in_handle: Point,
    pub out_handle: Point,
}

/// La plus grande zone 4-connexe des pixels `> 0` : un masque 0 / 1 et son aire (0 = rien).
pub fn largest_region(logits: &[f32], width: usize, height: usize) -> (Vec<u8>, usize) {
    let mut label = vec![0u32; width * height];
    let mut best = (0u32, 0usize);
    let mut next = 0u32;
    let mut queue = VecDeque::new();
    for start in 0..width * height {
        if logits[start] <= 0.0 || label[start] != 0 {
            continue;
        }
        next += 1;
        label[start] = next;
        queue.push_back(start);
        let mut area = 0usize;
        while let Some(i) = queue.pop_front() {
            area += 1;
            let (x, y) = (i % width, i / width);
            let mut visit = |j: usize| {
                if logits[j] > 0.0 && label[j] == 0 {
                    label[j] = next;
                    queue.push_back(j);
                }
            };
            if x > 0 {
                visit(i - 1);
            }
            if x + 1 < width {
                visit(i + 1);
            }
            if y > 0 {
                visit(i - width);
            }
            if y + 1 < height {
                visit(i + width);
            }
        }
        if area > best.1 {
            best = (next, area);
        }
    }
    let mask = label
        .iter()
        .map(|l| u8::from(*l == best.0 && best.1 > 0))
        .collect();
    (mask, best.1)
}

/// Bord extérieur de la zone `region` (0 / 1), au sous-pixel d'après `logits`. Sens : celui du
/// suivi (horaire à l'écran, y vers le bas) ; vide si la zone est vide.
pub fn outer_boundary(logits: &[f32], region: &[u8], width: usize, height: usize) -> Vec<Point> {
    // Champ bordé d'une rangée « dehors » : le bord se referme toujours. Le vrai logit des deux
    // côtés du bord (interpolation juste) ; un pixel positif d'une AUTRE zone compte comme tout
    // juste dehors.
    let (pw, ph) = (width + 2, height + 2);
    let mut field = vec![-1f32; pw * ph];
    let mut first = None;
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            field[(y + 1) * pw + x + 1] = if region[i] == 1 {
                if first.is_none() {
                    first = Some((x + 1, y + 1));
                }
                logits[i].max(1e-3)
            } else {
                logits[i].min(-1e-3)
            };
        }
    }
    let Some((fx, fy)) = first else {
        return Vec::new();
    };
    let inside = |x: usize, y: usize| field[y * pw + x] > 0.0;
    // Point du bord sur l'arête `edge` de la cellule (coin haut gauche = échantillon (cx, cy)).
    let point = |cx: usize, cy: usize, edge: u8| -> Point {
        let (a, b) = match edge {
            0 => ((cx, cy), (cx + 1, cy)),
            1 => ((cx + 1, cy), (cx + 1, cy + 1)),
            2 => ((cx, cy + 1), (cx + 1, cy + 1)),
            _ => ((cx, cy), (cx, cy + 1)),
        };
        let va = field[a.1 * pw + a.0];
        let vb = field[b.1 * pw + b.0];
        let t = if (va - vb).abs() > f32::EPSILON {
            va / (va - vb)
        } else {
            0.5
        };
        let t = f64::from(t.clamp(0.0, 1.0));
        // Échantillon (X, Y) du champ bordé = centre du pixel (X − 1, Y − 1) = (X − 0.5, Y − 0.5).
        let x = a.0 as f64 + (b.0 as f64 - a.0 as f64) * t - 0.5;
        let y = a.1 as f64 + (b.1 as f64 - a.1 as f64) * t - 0.5;
        Point::new(x, y)
    };
    // Arête de sortie d'une cellule, entrée par `entry` ; les cas ambigus séparent les coins
    // intérieurs en diagonale (4-connexité, comme `largest_region`).
    let exit = |cx: usize, cy: usize, entry: u8| -> Option<u8> {
        let case = (u8::from(inside(cx, cy)) << 3)
            | (u8::from(inside(cx + 1, cy)) << 2)
            | (u8::from(inside(cx + 1, cy + 1)) << 1)
            | u8::from(inside(cx, cy + 1));
        let pairs: &[(u8, u8)] = match case {
            1 | 14 => &[(3, 2)],
            2 | 13 => &[(2, 1)],
            3 | 12 => &[(3, 1)],
            4 | 11 => &[(0, 1)],
            5 => &[(3, 2), (0, 1)],
            6 | 9 => &[(0, 2)],
            7 | 8 => &[(0, 3)],
            10 => &[(0, 3), (2, 1)],
            _ => &[],
        };
        pairs.iter().find_map(|&(a, b)| {
            if a == entry {
                Some(b)
            } else if b == entry {
                Some(a)
            } else {
                None
            }
        })
    };
    // Départ : la cellule dont le coin bas droit est le premier pixel de la zone (cas 2 :
    // arêtes bas et droite). On sort par la droite.
    let (sx, sy) = (fx - 1, fy - 1);
    let (mut cx, mut cy, mut edge) = (sx, sy, 1u8);
    let mut out = Vec::new();
    for _ in 0..4 * pw * ph {
        out.push(point(cx, cy, edge));
        // Cellule voisine par l'arête `edge`, où l'on entre par l'arête opposée.
        let (nx, ny, entry) = match edge {
            0 => (cx, cy - 1, 2),
            1 => (cx + 1, cy, 3),
            2 => (cx, cy + 1, 0),
            _ => (cx - 1, cy, 1),
        };
        let Some(next) = exit(nx, ny, entry) else {
            break;
        };
        (cx, cy, edge) = (nx, ny, next);
        if (cx, cy, edge) == (sx, sy, 1) {
            break;
        }
    }
    out
}

/// Aire signée (positive = sens horaire à l'écran, y vers le bas).
pub fn signed_area(points: &[Point]) -> f64 {
    let n = points.len();
    (0..n)
        .map(|i| {
            let (a, b) = (points[i], points[(i + 1) % n]);
            a.x * b.y - b.x * a.y
        })
        .sum::<f64>()
        / 2.0
}

/// `count` points également espacés le long du contour fermé, à partir du point du contour le
/// plus proche de `anchor` (s'il est donné), dans le sens de `clockwise`.
pub fn resample(
    contour: &[Point],
    count: usize,
    anchor: Option<Point>,
    clockwise: bool,
) -> Vec<Point> {
    if contour.len() < 3 || count < 3 {
        return Vec::new();
    }
    let mut ring: Vec<Point> = contour.to_vec();
    if (signed_area(&ring) > 0.0) != clockwise {
        ring.reverse();
    }
    // Départ : le sommet le plus proche de l'ancre, puis le point exact sur le segment qui suit
    // ou précède (projection).
    let start = anchor
        .map(|a| {
            (0..ring.len())
                .min_by(|&i, &j| ring[i].distance(a).total_cmp(&ring[j].distance(a)))
                .unwrap_or(0)
        })
        .unwrap_or(0);
    ring.rotate_left(start);
    let n = ring.len();
    let lengths: Vec<f64> = (0..n)
        .map(|i| ring[i].distance(ring[(i + 1) % n]))
        .collect();
    let total: f64 = lengths.iter().sum();
    if total <= 0.0 {
        return Vec::new();
    }
    let step = total / count as f64;
    let mut out = Vec::with_capacity(count);
    let (mut seg, mut walked) = (0usize, 0f64);
    for k in 0..count {
        let target = k as f64 * step;
        while seg < n - 1 && walked + lengths[seg] < target {
            walked += lengths[seg];
            seg += 1;
        }
        let t = if lengths[seg] > 0.0 {
            ((target - walked) / lengths[seg]).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let (a, b) = (ring[seg], ring[(seg + 1) % n]);
        out.push(a.plus(b.minus(a).scale(t)));
    }
    out
}

/// Échantillons du contour entre deux sommets voisins, pour ajuster les poignées.
const SAMPLES_PER_SEGMENT: usize = 8;

/// Tracé de `count` sommets qui épouse le contour : sommets également espacés (voir `resample`),
/// et pour chaque segment les deux poignées qui collent au mieux, au sens des moindres carrés, aux
/// points du contour entre ses deux sommets (extrémités fixes, comme l'algorithme de Schneider).
/// Les poignées d'entrée et de sortie d'un sommet sont libres : un coin reste un coin.
pub fn fit_path(
    contour: &[Point],
    count: usize,
    anchor: Option<Point>,
    clockwise: bool,
) -> Vec<PathPoint> {
    let k = SAMPLES_PER_SEGMENT;
    let dense = resample(contour, count * k, anchor, clockwise);
    if dense.len() != count * k {
        return Vec::new();
    }
    let mut path: Vec<PathPoint> = (0..count)
        .map(|i| PathPoint {
            position: dense[i * k],
            in_handle: Point::default(),
            out_handle: Point::default(),
        })
        .collect();
    for i in 0..count {
        let p0 = dense[i * k];
        let p3 = dense[((i + 1) * k) % dense.len()];
        // Normales : [a11 a12; a12 a22] · [P1; P2] = [r1; r2] (x et y séparément).
        let (mut a11, mut a12, mut a22) = (0.0, 0.0, 0.0);
        let (mut r1, mut r2) = (Point::default(), Point::default());
        for j in 1..k {
            let t = j as f64 / k as f64;
            let u = 1.0 - t;
            let (b0, b1, b2, b3) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
            let q = dense[(i * k + j) % dense.len()];
            let rest = q.minus(p0.scale(b0)).minus(p3.scale(b3));
            a11 += b1 * b1;
            a12 += b1 * b2;
            a22 += b2 * b2;
            r1 = r1.plus(rest.scale(b1));
            r2 = r2.plus(rest.scale(b2));
        }
        let det = a11 * a22 - a12 * a12;
        let (p1, p2) = if det.abs() > 1e-12 {
            (
                r1.scale(a22).minus(r2.scale(a12)).scale(1.0 / det),
                r2.scale(a11).minus(r1.scale(a12)).scale(1.0 / det),
            )
        } else {
            // Segment dégénéré : droit.
            (p0, p3)
        };
        path[i].out_handle = p1.minus(p0);
        path[(i + 1) % count].in_handle = p2.minus(p3);
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Disque de rayon `r` centré en (cx, cy) : logit = r − distance au centre du pixel.
    fn disc(width: usize, height: usize, cx: f64, cy: f64, r: f64) -> Vec<f32> {
        (0..width * height)
            .map(|i| {
                let (x, y) = ((i % width) as f64 + 0.5, (i / width) as f64 + 0.5);
                (r - (x - cx).hypot(y - cy)) as f32
            })
            .collect()
    }

    #[test]
    fn the_boundary_of_a_disc_lies_on_its_circle_at_subpixel_precision() {
        let logits = disc(64, 48, 30.3, 22.7, 12.4);
        let (region, area) = largest_region(&logits, 64, 48);
        assert!(area > 400);
        let contour = outer_boundary(&logits, &region, 64, 48);
        assert!(contour.len() > 40);
        for p in &contour {
            let d = (p.x - 30.3).hypot(p.y - 22.7);
            assert!((d - 12.4).abs() < 0.05, "{p:?} à {d}");
        }
        assert!(signed_area(&contour).abs() > 450.0);
    }

    #[test]
    fn only_the_largest_region_is_kept() {
        let mut logits = disc(80, 40, 20.0, 20.0, 10.0);
        let other = disc(80, 40, 62.0, 20.0, 5.0);
        for (a, b) in logits.iter_mut().zip(other) {
            *a = a.max(b);
        }
        let (region, area) = largest_region(&logits, 80, 40);
        let contour = outer_boundary(&logits, &region, 80, 40);
        assert!(area > 280 && area < 340, "{area}");
        assert!(contour.iter().all(|p| p.x < 40.0));
    }

    #[test]
    fn a_hole_does_not_change_the_outer_boundary() {
        let ring: Vec<f32> = disc(60, 60, 30.0, 30.0, 20.0)
            .iter()
            .zip(disc(60, 60, 30.0, 30.0, 8.0))
            .map(|(outer, inner)| outer.min(-inner))
            .collect();
        let (region, _) = largest_region(&ring, 60, 60);
        let contour = outer_boundary(&ring, &region, 60, 60);
        assert!(
            contour
                .iter()
                .all(|p| ((p.x - 30.0).hypot(p.y - 30.0) - 20.0).abs() < 0.1)
        );
    }

    #[test]
    fn resampling_starts_near_the_anchor_and_keeps_the_asked_direction() {
        let logits = disc(64, 64, 32.0, 32.0, 20.0);
        let (region, _) = largest_region(&logits, 64, 64);
        let contour = outer_boundary(&logits, &region, 64, 64);
        for clockwise in [true, false] {
            let pts = resample(&contour, 16, Some(Point::new(32.0, 0.0)), clockwise);
            assert_eq!(pts.len(), 16);
            assert!(
                pts[0].distance(Point::new(32.0, 12.0)) < 1.0,
                "{:?}",
                pts[0]
            );
            assert_eq!(signed_area(&pts) > 0.0, clockwise);
            // Également espacés : 2π·20 / 16 ≈ 7,8 px.
            for i in 0..16 {
                let d = pts[i].distance(pts[(i + 1) % 16]);
                assert!((d - 7.8).abs() < 0.3, "{d}");
            }
        }
    }

    #[test]
    fn a_fitted_path_of_eight_points_hugs_a_circle() {
        let logits = disc(80, 80, 40.0, 40.0, 25.0);
        let (region, _) = largest_region(&logits, 80, 80);
        let contour = outer_boundary(&logits, &region, 80, 80);
        let path = fit_path(&contour, 8, None, true);
        assert_eq!(path.len(), 8);
        for i in 0..8 {
            let (a, b) = (path[i], path[(i + 1) % 8]);
            let p1 = a.position.plus(a.out_handle);
            let p2 = b.position.plus(b.in_handle);
            for s in 0..=10 {
                let t = s as f64 / 10.0;
                let u = 1.0 - t;
                let q = a
                    .position
                    .scale(u * u * u)
                    .plus(p1.scale(3.0 * u * u * t))
                    .plus(p2.scale(3.0 * u * t * t))
                    .plus(b.position.scale(t * t * t));
                let d = (q.x - 40.0).hypot(q.y - 40.0);
                assert!((d - 25.0).abs() < 0.15, "segment {i}, t {t} : {d}");
            }
        }
    }
}
