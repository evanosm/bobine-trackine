//! Mouvement d'une image à la suivante, d'après les pistes de l'analyse : similitude, homographie,
//! maillage (une homographie par case d'une grille) et obturateur roulant.
//!
//! Tout est en coordonnées NORMALISÉES : origine au centre de l'image, demi-largeur = 1 (`Norm`).
//! Les mêmes nombres valent pour les images analysées (480 px) et pour le rendu (1080p).

use super::analysis::Match;
use crate::geometry::{Homography, RansacParams, Similarity, ransac_homography, ransac_similarity};
use crate::image::Point;
use nalgebra::{DMatrix, DVector};

/// Cases du maillage par côté (8 × 8 cases, 81 sommets).
pub const GRID: usize = 8;

/// Correspondances minimales pour croire un mouvement (sinon : immobile, image « non fiable »).
const MIN_MATCHES: usize = 12;

/// Passage pixels ↔ coordonnées normalisées pour une image `width` × `height`. Les pixels ont
/// leur centre aux coordonnées entières : (−0,5 ; −0,5) est le coin haut gauche de l'image.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Norm {
    pub width: f64,
    pub height: f64,
}

impl Norm {
    pub fn new(width: usize, height: usize) -> Self {
        Self {
            width: width as f64,
            height: height as f64,
        }
    }

    fn half(&self) -> f64 {
        self.width / 2.0
    }

    pub fn to_norm(&self, p: Point) -> Point {
        Point::new(
            (p.x + 0.5 - self.width / 2.0) / self.half(),
            (p.y + 0.5 - self.height / 2.0) / self.half(),
        )
    }

    pub fn to_pixels(&self, n: Point) -> Point {
        Point::new(
            n.x * self.half() + self.width / 2.0 - 0.5,
            n.y * self.half() + self.height / 2.0 - 0.5,
        )
    }

    /// Demi-hauteur de l'image en coordonnées normalisées (9/16 pour une image 16:9).
    pub fn half_height(&self) -> f64 {
        self.height / self.width
    }

    /// Le point normalisé est dans l'image (bords compris).
    pub fn inside(&self, n: Point) -> bool {
        n.x.abs() <= 1.0 + 1e-9 && n.y.abs() <= self.half_height() + 1e-9
    }
}

/// Mouvement d'une paire d'images, en coordonnées normalisées.
#[derive(Clone, Debug, PartialEq)]
pub struct PairMotion {
    /// Similitude image k − 1 → image k.
    pub similarity: Similarity,
    /// Homographie image k − 1 → image k.
    pub homography: Homography,
    /// Une homographie par case (`GRID × GRID`, ligne après ligne), si le maillage est demandé.
    pub cells: Vec<Homography>,
    pub reliable: bool,
}

/// Correspondances d'une paire, en coordonnées normalisées.
pub fn normalized(matches: &[Match], norm: &Norm) -> (Vec<Point>, Vec<Point>) {
    matches
        .iter()
        .map(|m| (norm.to_norm(m.from), norm.to_norm(m.to)))
        .unzip()
}

/// Mouvement d'une paire (points normalisés `src` → `dst`) ; `pixel` = taille d'un pixel analysé
/// en coordonnées normalisées (seuils de RANSAC), `mesh` : calculer aussi le maillage.
pub fn pair_motion(
    src: &[Point],
    dst: &[Point],
    pixel: f64,
    norm: &Norm,
    mesh: bool,
) -> PairMotion {
    let still = PairMotion {
        similarity: Similarity::IDENTITY,
        homography: Homography::IDENTITY,
        cells: if mesh {
            vec![Homography::IDENTITY; GRID * GRID]
        } else {
            Vec::new()
        },
        reliable: false,
    };
    if src.len() < MIN_MATCHES {
        return still;
    }
    // RANSAC raisonne en pixels (seuils, écart minimal des tirages) : on y passe par une simple
    // mise à l'échelle (`q = n / pixel`), puis on ramène les modèles en normalisé.
    let to_px = |list: &[Point]| {
        list.iter()
            .map(|p| p.scale(1.0 / pixel))
            .collect::<Vec<_>>()
    };
    let (src_px, dst_px) = (to_px(src), to_px(dst));
    let sim_params = RansacParams {
        threshold: 1.0,
        ..RansacParams::default()
    };
    let Some(sim) = ransac_similarity(&src_px, &dst_px, &sim_params)
        .filter(|r| r.inlier_count() >= MIN_MATCHES)
    else {
        return still;
    };
    let similarity = Similarity {
        tx: sim.model.tx * pixel,
        ty: sim.model.ty * pixel,
        ..sim.model
    };
    // L'homographie tolère un peu de parallaxe (2 px) : le maillage la reprend ensuite.
    let h_params = RansacParams {
        threshold: 2.0,
        ..RansacParams::default()
    };
    let homography = ransac_homography(&src_px, &dst_px, &h_params)
        .filter(|r| r.inlier_count() >= MIN_MATCHES)
        .map_or(Homography::from_similarity(&similarity), |r| {
            // H_n(x) = pixel · H_px(x / pixel).
            let m = r.model.m;
            Homography {
                m: [
                    m[0],
                    m[1],
                    m[2] * pixel,
                    m[3],
                    m[4],
                    m[5] * pixel,
                    m[6] / pixel,
                    m[7] / pixel,
                    m[8],
                ],
            }
        });
    let cells = if mesh {
        // Les points qui s'écartent beaucoup de l'homographie (objets qui bougent seuls) sortent ;
        // la parallaxe du décor (quelques pixels) reste pour le maillage.
        let (s, d): (Vec<Point>, Vec<Point>) = src
            .iter()
            .zip(dst)
            .filter(|(a, b)| homography.apply(**a).distance(**b) < 6.0 * pixel)
            .map(|(a, b)| (*a, *b))
            .unzip();
        mesh_motion(&s, &d, &homography, norm)
    } else {
        Vec::new()
    };
    PairMotion {
        similarity,
        homography,
        cells,
        reliable: true,
    }
}

/// Sommet `(i, j)` de la grille (colonne, ligne) en coordonnées normalisées.
pub fn vertex(i: usize, j: usize, norm: &Norm) -> Point {
    let h = norm.half_height();
    Point::new(
        -1.0 + 2.0 * i as f64 / GRID as f64,
        -h + 2.0 * h * j as f64 / GRID as f64,
    )
}

/// Case de la grille qui contient `p` et sa place dans la case (0 à 1).
pub fn cell_of(p: Point, norm: &Norm) -> (usize, usize, f64, f64) {
    let h = norm.half_height();
    let u = ((p.x + 1.0) / 2.0 * GRID as f64).clamp(0.0, GRID as f64 - 1e-9);
    let v = ((p.y + h) / (2.0 * h) * GRID as f64).clamp(0.0, GRID as f64 - 1e-9);
    let (i, j) = (u.floor() as usize, v.floor() as usize);
    (i, j, u - i as f64, v - j as f64)
}

/// Une ligne du système creux : `(inconnue, coefficient)` et le second membre.
struct Row {
    terms: Vec<(usize, f64)>,
    rhs: f64,
}

/// Maillage « aussi semblable que possible » : les sommets de la grille de l'image k − 1 sont
/// déplacés pour que chaque correspondance tombe juste (interpolation bilinéaire dans sa case),
/// chaque case restant proche d'une similitude ; une attache faible à `global` tient les cases
/// sans point. Renvoie l'homographie de chaque case (ses 4 coins avant → après).
pub fn mesh_motion(
    src: &[Point],
    dst: &[Point],
    global: &Homography,
    norm: &Norm,
) -> Vec<Homography> {
    let side = GRID + 1;
    let n = 2 * side * side;
    let idx = |i: usize, j: usize| j * side + i;
    let mut rows: Vec<Row> = Vec::new();
    // 1. Données : Σ wᵢ·V̂ᵢ = q, pour x puis y.
    for (p, q) in src.iter().zip(dst) {
        let (i, j, fu, fv) = cell_of(*p, norm);
        let corners = [
            (idx(i, j), (1.0 - fu) * (1.0 - fv)),
            (idx(i + 1, j), fu * (1.0 - fv)),
            (idx(i, j + 1), (1.0 - fu) * fv),
            (idx(i + 1, j + 1), fu * fv),
        ];
        for (axis, target) in [(0, q.x), (1, q.y)] {
            rows.push(Row {
                terms: corners.iter().map(|&(v, w)| (2 * v + axis, w)).collect(),
                rhs: target,
            });
        }
    }
    // 2. Forme : dans chaque case, un coin reste là où une similitude le mettrait d'après ses
    // deux voisins (V1 = V2 + u·(V3 − V2) + v·R90(V3 − V2)), u et v pris sur la grille déjà
    // déformée par l'homographie globale : une homographie seule ne coûte rien, le maillage
    // n'ajoute que les écarts locaux (parallaxe).

    let shape = 0.5;
    for j in 0..GRID {
        for i in 0..GRID {
            let c = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)];
            for k in 0..4 {
                let (a, b, d) = (c[(k + 3) % 4], c[k], c[(k + 1) % 4]);
                let (p1, p2, p3) = (
                    global.apply(vertex(a.0, a.1, norm)),
                    global.apply(vertex(b.0, b.1, norm)),
                    global.apply(vertex(d.0, d.1, norm)),
                );
                let e = p1.minus(p2);
                let f = p3.minus(p2);
                let len2 = f.x * f.x + f.y * f.y;
                let u = (e.x * f.x + e.y * f.y) / len2;
                let v = (e.x * -f.y + e.y * f.x) / len2;
                let (v1, v2, v3) = (idx(a.0, a.1), idx(b.0, b.1), idx(d.0, d.1));
                // x : V1x − V2x − u(V3x − V2x) + v(V3y − V2y) = 0 (R90(x, y) = (−y, x)).
                rows.push(Row {
                    terms: vec![
                        (2 * v1, shape),
                        (2 * v2, shape * (u - 1.0)),
                        (2 * v3, -shape * u),
                        (2 * v3 + 1, shape * v),
                        (2 * v2 + 1, -shape * v),
                    ],
                    rhs: 0.0,
                });
                // y : V1y − V2y − u(V3y − V2y) − v(V3x − V2x) = 0.
                rows.push(Row {
                    terms: vec![
                        (2 * v1 + 1, shape),
                        (2 * v2 + 1, shape * (u - 1.0)),
                        (2 * v3 + 1, -shape * u),
                        (2 * v3, -shape * v),
                        (2 * v2, shape * v),
                    ],
                    rhs: 0.0,
                });
            }
        }
    }
    // 3. Attache faible à l'homographie globale (cases sans point, système toujours inversible).
    let anchor = 0.05;
    for j in 0..side {
        for i in 0..side {
            let target = global.apply(vertex(i, j, norm));
            for (axis, t) in [(0, target.x), (1, target.y)] {
                rows.push(Row {
                    terms: vec![(2 * idx(i, j) + axis, anchor)],
                    rhs: anchor * t,
                });
            }
        }
    }
    // Équations normales AᵀA·x = Aᵀb (162 inconnues : une matrice pleine suffit).
    let mut ata = DMatrix::<f64>::zeros(n, n);
    let mut atb = DVector::<f64>::zeros(n);
    for row in &rows {
        for &(a, ca) in &row.terms {
            atb[a] += ca * row.rhs;
            for &(b, cb) in &row.terms {
                ata[(a, b)] += ca * cb;
            }
        }
    }
    let solved = ata.cholesky().map(|c| c.solve(&atb));
    let moved = |i: usize, j: usize| match &solved {
        Some(x) => Point::new(x[2 * idx(i, j)], x[2 * idx(i, j) + 1]),
        None => global.apply(vertex(i, j, norm)),
    };
    let mut cells = Vec::with_capacity(GRID * GRID);
    for j in 0..GRID {
        for i in 0..GRID {
            let corners = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)];
            let from: Vec<Point> = corners.iter().map(|&(a, b)| vertex(a, b, norm)).collect();
            let to: Vec<Point> = corners.iter().map(|&(a, b)| moved(a, b)).collect();
            cells.push(Homography::fit(&from, &to).unwrap_or(*global));
        }
    }
    cells
}

/// Obturateur roulant : une ligne `y` de l'image k est lue `ρ·(y/H − ½)` image après le milieu de
/// l'image, et l'image bouge de `v_k` (vitesse en coordonnées normalisées par image). Le décalage
/// d'une ligne vaut donc `κ_k·(y/H − ½)` avec `κ_k = ρ·v_k`. Estime `ρ` sur tout le clip.
///
/// `ρ` va de 0 à 2 : la vitesse mesurée d'une image à l'autre sous-estime un tremblement rapide
/// (quelques images par oscillation), et `ρ` effectif compense ; il peut donc dépasser une image.
///
/// Entre deux images, le décalage change de `ρ·(v_k − v_{k−1})·(y/H − ½)` : un cisaillement
/// horizontal et un étirement vertical qu'une similitude ne sait pas faire. On mesure ces deux
/// écarts par un ajustement affine de chaque paire et on cherche le `ρ` qui les explique.
pub fn estimate_readout(
    pairs: &[(Vec<Point>, Vec<Point>)],
    motions: &[PairMotion],
    norm: &Norm,
) -> f64 {
    let velocity = velocities(motions);
    let rows = 2.0 * norm.half_height();
    let (mut num, mut den) = (0.0, 0.0);
    for (k, ((src, dst), m)) in pairs.iter().zip(motions).enumerate() {
        if !m.reliable {
            continue;
        }
        let Some(affine) = fit_affine(src, dst, &m.similarity, 0.01) else {
            continue;
        };
        // Écarts à une similitude (unités : par unité normalisée de hauteur).
        let shear = affine[1] + affine[3];
        let stretch = affine[4] - affine[0];
        // Paire k = images k → k + 1 : vitesses des images k + 1 et k.
        let dv = velocity[k + 1].minus(velocity[k]);
        // Les écarts mesurés valent ρ·Δv / hauteur de l'image (normalisée).
        num += shear * dv.x / rows + stretch * dv.y / rows;
        den += (dv.x * dv.x + dv.y * dv.y) / (rows * rows);
    }
    if den < 1e-12 {
        return 0.0;
    }
    (num / den).clamp(0.0, 2.0)
}

/// Vitesse de l'image à chaque image (translation par image, moyenne des paires voisines) ;
/// `motions.len() + 1` valeurs.
pub fn velocities(motions: &[PairMotion]) -> Vec<Point> {
    let t: Vec<Point> = motions
        .iter()
        .map(|m| Point::new(m.similarity.tx, m.similarity.ty))
        .collect();
    (0..=t.len())
        .map(
            |k| match (k.checked_sub(1).and_then(|i| t.get(i)), t.get(k)) {
                (Some(a), Some(b)) => a.plus(*b).scale(0.5),
                (Some(a), None) => *a,
                (None, Some(b)) => *b,
                (None, None) => Point::default(),
            },
        )
        .collect()
}

/// Affine `[a, b, c, d, e, f]` (`x' = a·x + b·y + c`, `y' = d·x + e·y + f`) ajustée aux moindres
/// carrés sur les correspondances proches de `sim` (à moins de `tolerance`).
fn fit_affine(src: &[Point], dst: &[Point], sim: &Similarity, tolerance: f64) -> Option<[f64; 6]> {
    let mut ata = nalgebra::Matrix3::<f64>::zeros();
    let mut bx = nalgebra::Vector3::<f64>::zeros();
    let mut by = nalgebra::Vector3::<f64>::zeros();
    let mut used = 0;
    for (p, q) in src.iter().zip(dst) {
        if sim.apply(*p).distance(*q) > tolerance {
            continue;
        }
        let row = nalgebra::Vector3::new(p.x, p.y, 1.0);
        ata += row * row.transpose();
        bx += row * q.x;
        by += row * q.y;
        used += 1;
    }
    if used < MIN_MATCHES {
        return None;
    }
    let inv = ata.try_inverse()?;
    let x = inv * bx;
    let y = inv * by;
    Some([x[0], x[1], x[2], y[0], y[1], y[2]])
}

/// Corrige l'obturateur roulant d'un point de l'image (normalisé) : `κ` = décalage de l'image.
pub fn unroll(p: Point, kappa: Point, norm: &Norm) -> Point {
    let row = p.y / (2.0 * norm.half_height());
    p.minus(kappa.scale(row))
}

/// L'inverse (approché à l'ordre 1, `κ` petit) : point corrigé → point de l'image lue.
pub fn roll(p: Point, kappa: Point, norm: &Norm) -> Point {
    let row = p.y / (2.0 * norm.half_height());
    p.plus(kappa.scale(row))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid_points(norm: &Norm) -> Vec<Point> {
        let mut out = Vec::new();
        for j in 0..15 {
            for i in 0..25 {
                out.push(Point::new(
                    -0.95 + 1.9 * i as f64 / 24.0,
                    (-0.95 + 1.9 * j as f64 / 14.0) * norm.half_height(),
                ));
            }
        }
        out
    }

    #[test]
    fn pixels_and_normalized_coordinates_round_trip() {
        let norm = Norm::new(480, 270);
        let p = Point::new(12.25, 200.5);
        let back = norm.to_pixels(norm.to_norm(p));
        assert!(back.distance(p) < 1e-9);
        // Le même endroit de l'image à deux tailles a les mêmes coordonnées normalisées.
        let big = Norm::new(1920, 1080);
        let corner = Point::new(-0.5, -0.5);
        assert!(norm.to_norm(corner).distance(big.to_norm(corner)) < 1e-9);
    }

    #[test]
    fn a_global_homography_gives_the_same_homography_in_every_cell() {
        let norm = Norm::new(480, 270);
        let h = Homography {
            m: [1.01, 0.02, 0.03, -0.01, 0.99, -0.02, 0.01, -0.02, 1.0],
        };
        let src = grid_points(&norm);
        let dst: Vec<Point> = src.iter().map(|p| h.apply(*p)).collect();
        let cells = pair_motion(&src, &dst, 1.0 / 240.0, &norm, true).cells;
        for cell in &cells {
            for p in &src {
                assert!(cell.apply(*p).distance(h.apply(*p)) < 2e-3);
            }
        }
    }

    #[test]
    fn the_mesh_follows_two_planes_that_move_differently() {
        // Le haut de l'image glisse vers la droite, le bas vers la gauche, avec une transition
        // douce au milieu (parallaxe) : aucune homographie unique ne fait ce mouvement.
        let norm = Norm::new(480, 270);
        let src = grid_points(&norm);
        let shift = |p: &Point| Point::new(p.x + 0.01 * (6.0 * p.y).tanh(), p.y);
        let dst: Vec<Point> = src.iter().map(shift).collect();
        let m = pair_motion(&src, &dst, 1.0 / 240.0, &norm, true);
        let (mut mesh, mut single) = (0.0, 0.0);
        for p in &src {
            let (i, j, _, _) = cell_of(*p, &norm);
            mesh += m.cells[j * GRID + i].apply(*p).distance(shift(p));
            single += m.homography.apply(*p).distance(shift(p));
        }
        assert!(mesh < single * 0.5, "maillage {mesh}, homographie {single}");
    }

    #[test]
    fn rolling_shutter_readout_is_found_from_the_wobble() {
        // Vitesse horizontale qui oscille ; chaque image est cisaillée de ρ·v.
        let norm = Norm::new(480, 270);
        let rho = 0.6;
        // Position de la caméra (décalage horizontal de l'image) à chaque image.
        let offset = |k: usize| 0.05 * (k as f64 * 0.5).sin();
        // Vitesse au moment de l'image k : différence centrée, comme `velocities`.
        let speed = |k: usize| (offset(k + 1) - offset(k.max(1) - 1)) / 2.0;
        let scene = grid_points(&norm);
        let seen = |k: usize| -> Vec<Point> {
            let kappa = Point::new(rho * speed(k), 0.0);
            scene
                .iter()
                .map(|p| roll(Point::new(p.x + offset(k), p.y), kappa, &norm))
                .collect()
        };
        let mut pairs = Vec::new();
        let mut motions = Vec::new();
        for k in 1..40 {
            let (before, after) = (seen(k - 1), seen(k));
            motions.push(pair_motion(&before, &after, 1.0 / 240.0, &norm, false));
            pairs.push((before, after));
        }
        let found = estimate_readout(&pairs, &motions, &norm);
        assert!((found - rho).abs() < 0.1, "ρ = {found}");
    }
}
