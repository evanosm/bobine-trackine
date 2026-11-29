//! Rastérisation d'un polygone (le tracé aplati d'un masque de Bobine) en masque binaire.
//!
//! Règle : un pixel est dedans si son CENTRE est dans le polygone (pair-impair). Le script de
//! référence (`scripts/models/edgetam/reference.py`, `rasterize`) applique la même règle, pour que
//! le masque de départ soit identique des deux côtés.

use crate::image::Point;

/// Masque `width × height` (1 = dedans) du polygone `points`, donné dans un repère où l'image
/// mesure `source_w × source_h` : il est étiré à la taille du masque.
pub fn fill_polygon(
    points: &[Point],
    source_w: f64,
    source_h: f64,
    width: usize,
    height: usize,
) -> Vec<u8> {
    let sx = width as f64 / source_w;
    let sy = height as f64 / source_h;
    let pts: Vec<(f64, f64)> = points.iter().map(|p| (p.x * sx, p.y * sy)).collect();
    let mut mask = vec![0u8; width * height];
    let n = pts.len();
    if n < 3 {
        return mask;
    }
    let mut crossings = Vec::new();
    for row in 0..height {
        let cy = row as f64 + 0.5;
        crossings.clear();
        for i in 0..n {
            let (x0, y0) = pts[i];
            let (x1, y1) = pts[(i + 1) % n];
            // Bord demi-ouvert [y0, y1) : un sommet sur la ligne ne compte qu'une fois.
            if (y0 <= cy && cy < y1) || (y1 <= cy && cy < y0) {
                crossings.push(x0 + (cy - y0) * (x1 - x0) / (y1 - y0));
            }
        }
        crossings.sort_by(f64::total_cmp);
        // `as_chunks` : paires de croisements (entrée, sortie), le reste impair est ignoré.
        for pair in crossings.as_chunks::<2>().0 {
            // Pixels dont le centre `col + 0.5` est dans [a, b).
            let c0 = (pair[0] - 0.5).ceil().max(0.0) as usize;
            let c1 = ((pair[1] - 0.5).ceil().max(0.0) as usize).min(width);
            if c1 > c0 {
                mask[row * width + c0..row * width + c1].fill(1);
            }
        }
    }
    mask
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(x: f64, y: f64) -> Point {
        Point::new(x, y)
    }

    #[test]
    fn a_square_covers_the_pixels_whose_centre_it_contains() {
        let square = [p(1.0, 1.0), p(3.0, 1.0), p(3.0, 3.0), p(1.0, 3.0)];
        let mask = fill_polygon(&square, 4.0, 4.0, 4, 4);
        #[rustfmt::skip]
        let want = [
            0, 0, 0, 0,
            0, 1, 1, 0,
            0, 1, 1, 0,
            0, 0, 0, 0,
        ];
        assert_eq!(mask, want);
    }

    #[test]
    fn the_polygon_is_stretched_to_the_mask_size() {
        // Moitié gauche d'une image 10 × 10, rastérisée en 4 × 2.
        let half = [p(0.0, 0.0), p(5.0, 0.0), p(5.0, 10.0), p(0.0, 10.0)];
        assert_eq!(
            fill_polygon(&half, 10.0, 10.0, 4, 2),
            vec![1, 1, 0, 0, 1, 1, 0, 0]
        );
    }

    #[test]
    fn fewer_than_three_points_give_an_empty_mask() {
        assert!(
            fill_polygon(&[p(0.0, 0.0), p(4.0, 4.0)], 4.0, 4.0, 4, 4)
                .iter()
                .all(|v| *v == 0)
        );
    }
}
