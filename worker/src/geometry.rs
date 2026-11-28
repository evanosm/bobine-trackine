//! Transformations du plan : similitude (translation, échelle, rotation) et homographie
//! (plan vu en perspective), avec leur estimation robuste par RANSAC.

use crate::image::Point;
use crate::rng::{Rng, ransac_iterations};
use nalgebra::{Matrix3, SMatrix, SymmetricEigen, Vector3};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

/// Similitude `x' = a·x − b·y + tx`, `y' = b·x + a·y + ty` (échelle = √(a²+b²), angle = atan2(b, a)).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Similarity {
    pub a: f64,
    pub b: f64,
    pub tx: f64,
    pub ty: f64,
}

impl Similarity {
    pub const IDENTITY: Similarity = Similarity {
        a: 1.0,
        b: 0.0,
        tx: 0.0,
        ty: 0.0,
    };

    pub fn translation(dx: f64, dy: f64) -> Self {
        Self {
            tx: dx,
            ty: dy,
            ..Self::IDENTITY
        }
    }

    /// Échelle et rotation (radians) autour de l'origine, puis translation.
    pub fn from_parts(scale: f64, angle: f64, tx: f64, ty: f64) -> Self {
        let (s, c) = angle.sin_cos();
        Self {
            a: scale * c,
            b: scale * s,
            tx,
            ty,
        }
    }

    /// Échelle et rotation autour de `center`, puis translation.
    pub fn about(center: Point, scale: f64, angle: f64, tx: f64, ty: f64) -> Self {
        let rot = Self::from_parts(scale, angle, 0.0, 0.0);
        let moved = rot.apply(center);
        Self {
            tx: center.x - moved.x + tx,
            ty: center.y - moved.y + ty,
            ..rot
        }
    }

    pub fn scale(&self) -> f64 {
        self.a.hypot(self.b)
    }

    pub fn angle(&self) -> f64 {
        self.b.atan2(self.a)
    }

    pub fn apply(&self, p: Point) -> Point {
        Point::new(
            self.a * p.x - self.b * p.y + self.tx,
            self.b * p.x + self.a * p.y + self.ty,
        )
    }

    /// `self` puis `next` : `(self.then(next)).apply(p) == next.apply(self.apply(p))`.
    pub fn then(&self, next: &Similarity) -> Similarity {
        Similarity {
            a: next.a * self.a - next.b * self.b,
            b: next.b * self.a + next.a * self.b,
            tx: next.a * self.tx - next.b * self.ty + next.tx,
            ty: next.b * self.tx + next.a * self.ty + next.ty,
        }
    }

    pub fn inverse(&self) -> Similarity {
        let d = self.a * self.a + self.b * self.b;
        let (a, b) = (self.a / d, -self.b / d);
        Similarity {
            a,
            b,
            tx: -(a * self.tx - b * self.ty),
            ty: -(b * self.tx + a * self.ty),
        }
    }

    /// Moindres carrés (forme fermée) : la similitude qui envoie au mieux `src` sur `dst`.
    pub fn fit(src: &[Point], dst: &[Point]) -> Option<Similarity> {
        if src.len() < 2 || src.len() != dst.len() {
            return None;
        }
        let n = src.len() as f64;
        let cs = centroid(src);
        let cd = centroid(dst);
        let (mut num_a, mut num_b, mut den) = (0.0, 0.0, 0.0);
        for (s, d) in src.iter().zip(dst) {
            let (x, y) = (s.x - cs.x, s.y - cs.y);
            let (u, v) = (d.x - cd.x, d.y - cd.y);
            num_a += x * u + y * v;
            num_b += x * v - y * u;
            den += x * x + y * y;
        }
        if den < 1e-9 * n {
            return None;
        }
        let rot = Similarity {
            a: num_a / den,
            b: num_b / den,
            tx: 0.0,
            ty: 0.0,
        };
        let moved = rot.apply(cs);
        Some(Similarity {
            tx: cd.x - moved.x,
            ty: cd.y - moved.y,
            ..rot
        })
    }
}

/// Homographie 3×3 rangée par lignes, normalisée pour que `m[8] = 1`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Homography {
    pub m: [f64; 9],
}

impl Homography {
    pub const IDENTITY: Homography = Homography {
        m: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
    };

    pub(crate) fn from_matrix(h: &Matrix3<f64>) -> Option<Homography> {
        let k = h[(2, 2)];
        if k.abs() < 1e-12 || !k.is_finite() {
            return None;
        }
        let mut m = [0.0; 9];
        for r in 0..3 {
            for c in 0..3 {
                m[r * 3 + c] = h[(r, c)] / k;
            }
        }
        Some(Homography { m })
    }

    pub(crate) fn matrix(&self) -> Matrix3<f64> {
        Matrix3::from_row_slice(&self.m)
    }

    pub fn from_similarity(s: &Similarity) -> Homography {
        Homography {
            m: [s.a, -s.b, s.tx, s.b, s.a, s.ty, 0.0, 0.0, 1.0],
        }
    }

    pub fn apply(&self, p: Point) -> Point {
        let m = &self.m;
        let w = m[6] * p.x + m[7] * p.y + m[8];
        Point::new(
            (m[0] * p.x + m[1] * p.y + m[2]) / w,
            (m[3] * p.x + m[4] * p.y + m[5]) / w,
        )
    }

    pub fn inverse(&self) -> Option<Homography> {
        self.matrix()
            .try_inverse()
            .and_then(|h| Homography::from_matrix(&h))
    }

    /// `self` puis `next`.
    pub fn then(&self, next: &Homography) -> Option<Homography> {
        Homography::from_matrix(&(next.matrix() * self.matrix()))
    }

    /// Transformation linéaire directe normalisée (Hartley) sur au moins 4 correspondances.
    pub fn fit(src: &[Point], dst: &[Point]) -> Option<Homography> {
        if src.len() < 4 || src.len() != dst.len() {
            return None;
        }
        let ts = normalizing_transform(src)?;
        let td = normalizing_transform(dst)?;
        // On accumule AᵀA (9×9) : son plus petit vecteur propre est la solution de A·h = 0.
        let mut ata = SMatrix::<f64, 9, 9>::zeros();
        for (s, d) in src.iter().zip(dst) {
            let p = apply_m(&ts, *s);
            let q = apply_m(&td, *d);
            let r1 = [-p.x, -p.y, -1.0, 0.0, 0.0, 0.0, q.x * p.x, q.x * p.y, q.x];
            let r2 = [0.0, 0.0, 0.0, -p.x, -p.y, -1.0, q.y * p.x, q.y * p.y, q.y];
            for row in [r1, r2] {
                for i in 0..9 {
                    for j in 0..9 {
                        ata[(i, j)] += row[i] * row[j];
                    }
                }
            }
        }
        let h = smallest_eigenvector9(&ata);
        let hn = Matrix3::new(h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], h[8]);
        let td_inv = td.try_inverse()?;
        Homography::from_matrix(&(td_inv * hn * ts))
    }
}

pub(crate) fn smallest_eigenvector9(ata: &SMatrix<f64, 9, 9>) -> [f64; 9] {
    let eig = SymmetricEigen::new(*ata);
    let mut best = 0;
    for i in 1..9 {
        if eig.eigenvalues[i] < eig.eigenvalues[best] {
            best = i;
        }
    }
    let v = eig.eigenvectors.column(best);
    let mut out = [0.0; 9];
    for (i, x) in out.iter_mut().enumerate() {
        *x = v[i];
    }
    out
}

pub(crate) fn centroid(points: &[Point]) -> Point {
    let n = points.len().max(1) as f64;
    let (sx, sy) = points
        .iter()
        .fold((0.0, 0.0), |(sx, sy), p| (sx + p.x, sy + p.y));
    Point::new(sx / n, sy / n)
}

/// Translation au barycentre puis échelle telle que la distance moyenne vaille √2.
pub(crate) fn normalizing_transform(points: &[Point]) -> Option<Matrix3<f64>> {
    let c = centroid(points);
    let mean = points.iter().map(|p| p.distance(c)).sum::<f64>() / points.len() as f64;
    if mean < 1e-12 {
        return None;
    }
    let s = std::f64::consts::SQRT_2 / mean;
    Some(Matrix3::new(
        s,
        0.0,
        -s * c.x,
        0.0,
        s,
        -s * c.y,
        0.0,
        0.0,
        1.0,
    ))
}

pub(crate) fn apply_m(m: &Matrix3<f64>, p: Point) -> Point {
    let v = m * Vector3::new(p.x, p.y, 1.0);
    Point::new(v.x / v.z, v.y / v.z)
}

/// Réglages de RANSAC.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RansacParams {
    /// Distance (pixels) sous laquelle une correspondance est un inlier.
    pub threshold: f64,
    pub max_iterations: usize,
    pub seed: u64,
}

impl Default for RansacParams {
    fn default() -> Self {
        Self {
            threshold: 1.5,
            max_iterations: 500,
            seed: 0x7AC4_1E00,
        }
    }
}

/// Résultat d'une estimation robuste : le modèle, l'appartenance de chaque correspondance aux
/// inliers, et l'erreur moyenne (pixels) sur les inliers.
#[derive(Clone, Debug)]
pub struct Robust<T> {
    pub model: T,
    pub inliers: Vec<bool>,
    pub rms: f64,
}

impl<T> Robust<T> {
    pub fn inlier_count(&self) -> usize {
        self.inliers.iter().filter(|&&i| i).count()
    }
}

/// RANSAC générique : `fit` estime un modèle sur des indices, `error` mesure une correspondance.
pub(crate) fn ransac<T: Copy + Send>(
    n: usize,
    sample_size: usize,
    params: &RansacParams,
    parallel: bool,
    fit: impl Fn(&[usize]) -> Option<T> + Sync,
    error: impl Fn(&T, usize) -> f64 + Sync,
) -> Option<Robust<T>> {
    if n < sample_size {
        return None;
    }
    // Tirages évalués par paquets : les échantillons sortent TOUS du même générateur, dans le
    // même ordre que la boucle simple ; seule leur évaluation (ajustement + comptage des
    // inliers) est répartie sur les cœurs. Les résultats sont ensuite relus dans l'ordre des
    // tirages avec la même règle d'arrêt : modèle et inliers identiques au bit près.
    const BATCH: usize = 32;
    let mut rng = Rng::new(params.seed);
    let mut best: Option<(T, usize)> = None;
    let mut needed = params.max_iterations;
    let mut iteration = 0;
    let evaluate = |sample: &Vec<usize>| {
        fit(sample).map(|model| {
            let count = (0..n)
                .filter(|&i| error(&model, i) < params.threshold)
                .count();
            (model, count)
        })
    };
    while iteration < needed {
        let take = if parallel { BATCH } else { 1 }.min(needed - iteration);
        let samples: Vec<Vec<usize>> = (0..take).map(|_| rng.distinct(n, sample_size)).collect();
        let scored: Vec<Option<(T, usize)>> = if parallel {
            samples.par_iter().map(evaluate).collect()
        } else {
            samples.iter().map(evaluate).collect()
        };
        for result in scored {
            iteration += 1;
            if let Some((model, count)) = result
                && best.is_none_or(|(_, c)| count > c)
            {
                best = Some((model, count));
                needed =
                    ransac_iterations(count as f64 / n as f64, sample_size, params.max_iterations);
            }
            if iteration >= needed {
                break;
            }
        }
    }
    let (mut model, _) = best?;
    // Deux passes de réestimation sur tous les inliers.
    let mut inliers: Vec<bool> = vec![false; n];
    for _ in 0..2 {
        inliers = (0..n)
            .map(|i| error(&model, i) < params.threshold)
            .collect();
        let idx: Vec<usize> = (0..n).filter(|&i| inliers[i]).collect();
        if idx.len() < sample_size {
            break;
        }
        if let Some(refit) = fit(&idx) {
            model = refit;
        }
    }
    inliers = (0..n)
        .map(|i| error(&model, i) < params.threshold)
        .collect();
    let errors: Vec<f64> = (0..n)
        .filter(|&i| inliers[i])
        .map(|i| error(&model, i))
        .collect();
    if errors.len() < sample_size {
        return None;
    }
    let rms = (errors.iter().map(|e| e * e).sum::<f64>() / errors.len() as f64).sqrt();
    Some(Robust {
        model,
        inliers,
        rms,
    })
}

/// Similitude robuste (échantillons de 2 correspondances).
pub fn ransac_similarity(
    src: &[Point],
    dst: &[Point],
    params: &RansacParams,
) -> Option<Robust<Similarity>> {
    let pick = |idx: &[usize], from: &[Point]| idx.iter().map(|&i| from[i]).collect::<Vec<_>>();
    ransac(
        src.len().min(dst.len()),
        2,
        params,
        false, // ajustement très court : le parallélisme coûterait plus qu'il ne rapporte
        |idx| {
            let s = pick(idx, src);
            if idx.len() == 2 && s[0].distance(s[1]) < 2.0 {
                return None;
            }
            Similarity::fit(&s, &pick(idx, dst))
        },
        |m, i| m.apply(src[i]).distance(dst[i]),
    )
}

/// Homographie robuste (échantillons de 4 correspondances, jamais trois alignées).
pub fn ransac_homography(
    src: &[Point],
    dst: &[Point],
    params: &RansacParams,
) -> Option<Robust<Homography>> {
    let pick = |idx: &[usize], from: &[Point]| idx.iter().map(|&i| from[i]).collect::<Vec<_>>();
    ransac(
        src.len().min(dst.len()),
        4,
        params,
        true, // SVD 9 x 9 par tirage : les tirages se répartissent sur les cœurs
        |idx| {
            let s = pick(idx, src);
            let d = pick(idx, dst);
            if idx.len() == 4 && (has_collinear_triple(&s) || has_collinear_triple(&d)) {
                return None;
            }
            Homography::fit(&s, &d)
        },
        |m, i| m.apply(src[i]).distance(dst[i]),
    )
}

fn has_collinear_triple(p: &[Point]) -> bool {
    let area = |a: Point, b: Point, c: Point| {
        ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)).abs()
    };
    let scale = p.iter().map(|q| q.distance(p[0])).fold(1.0, f64::max);
    let limit = 0.01 * scale * scale;
    area(p[0], p[1], p[2]) < limit
        || area(p[0], p[1], p[3]) < limit
        || area(p[0], p[2], p[3]) < limit
        || area(p[1], p[2], p[3]) < limit
}

// ── Suivi de masque (T2) : translation, rotation seule et affine, robustes ───────────────────

/// Transformation affine `x' = a·x + b·y + c`, `y' = d·x + e·y + f` (déplacement, rotation,
/// échelle, inclinaison : un parallélogramme reste un parallélogramme).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Affine {
    pub m: [f64; 6],
}

impl Affine {
    pub fn apply(&self, p: Point) -> Point {
        let m = &self.m;
        Point::new(
            m[0] * p.x + m[1] * p.y + m[2],
            m[3] * p.x + m[4] * p.y + m[5],
        )
    }

    pub fn to_homography(&self) -> Homography {
        let m = &self.m;
        Homography {
            m: [m[0], m[1], m[2], m[3], m[4], m[5], 0.0, 0.0, 1.0],
        }
    }

    /// Moindres carrés sur au moins 3 correspondances non alignées : la partie linéaire `A`
    /// vaut `(Σ d·sᵀ)(Σ s·sᵀ)⁻¹` sur les points centrés, puis la translation recale les centres.
    pub fn fit(src: &[Point], dst: &[Point]) -> Option<Affine> {
        if src.len() < 3 || src.len() != dst.len() {
            return None;
        }
        let cs = centroid(src);
        let cd = centroid(dst);
        // s·sᵀ (symétrique : sxx, sxy, syy) et d·sᵀ (uxx = Σ u·x, uxy = Σ u·y, …).
        let (mut sxx, mut sxy, mut syy) = (0.0, 0.0, 0.0);
        let (mut uxx, mut uxy, mut vxx, mut vxy) = (0.0, 0.0, 0.0, 0.0);
        for (s, d) in src.iter().zip(dst) {
            let (x, y) = (s.x - cs.x, s.y - cs.y);
            let (u, v) = (d.x - cd.x, d.y - cd.y);
            sxx += x * x;
            sxy += x * y;
            syy += y * y;
            uxx += u * x;
            uxy += u * y;
            vxx += v * x;
            vxy += v * y;
        }
        let det = sxx * syy - sxy * sxy;
        // Points alignés (ou confondus) : l'inclinaison n'est pas mesurable.
        if det.abs() <= 1e-9 * (sxx + syy).powi(2) || det.abs() < 1e-12 {
            return None;
        }
        let (i00, i01, i11) = (syy / det, -sxy / det, sxx / det);
        let a = uxx * i00 + uxy * i01;
        let b = uxx * i01 + uxy * i11;
        let d = vxx * i00 + vxy * i01;
        let e = vxx * i01 + vxy * i11;
        Some(Affine {
            m: [
                a,
                b,
                cd.x - (a * cs.x + b * cs.y),
                d,
                e,
                cd.y - (d * cs.x + e * cs.y),
            ],
        })
    }
}

/// Déplacement et rotation seuls (échelle 1), moindres carrés : l'angle qui aligne au mieux les
/// points centrés (méthode de Kabsch dans le plan).
pub fn fit_rigid(src: &[Point], dst: &[Point]) -> Option<Similarity> {
    if src.is_empty() || src.len() != dst.len() {
        return None;
    }
    let cs = centroid(src);
    let cd = centroid(dst);
    let (mut dot, mut cross) = (0.0, 0.0);
    for (s, d) in src.iter().zip(dst) {
        let (x, y) = (s.x - cs.x, s.y - cs.y);
        let (u, v) = (d.x - cd.x, d.y - cd.y);
        dot += x * u + y * v;
        cross += x * v - y * u;
    }
    // Un seul point (ou des points confondus) : pas d'angle, translation seule.
    let angle = if dot.hypot(cross) < 1e-9 {
        0.0
    } else {
        cross.atan2(dot)
    };
    let rot = Similarity::from_parts(1.0, angle, 0.0, 0.0);
    let moved = rot.apply(cs);
    Some(Similarity {
        tx: cd.x - moved.x,
        ty: cd.y - moved.y,
        ..rot
    })
}

fn pick(idx: &[usize], from: &[Point]) -> Vec<Point> {
    idx.iter().map(|&i| from[i]).collect()
}

/// Translation robuste (échantillons d'une correspondance, puis moyenne des inliers).
pub fn ransac_translation(
    src: &[Point],
    dst: &[Point],
    params: &RansacParams,
) -> Option<Robust<Similarity>> {
    ransac(
        src.len().min(dst.len()),
        1,
        params,
        false,
        |idx| {
            let d = centroid(&pick(idx, dst)).minus(centroid(&pick(idx, src)));
            Some(Similarity::translation(d.x, d.y))
        },
        |m, i| m.apply(src[i]).distance(dst[i]),
    )
}

/// Déplacement et rotation robustes (échantillons de 2 correspondances).
pub fn ransac_rigid(
    src: &[Point],
    dst: &[Point],
    params: &RansacParams,
) -> Option<Robust<Similarity>> {
    ransac(
        src.len().min(dst.len()),
        2,
        params,
        false,
        |idx| {
            let s = pick(idx, src);
            if idx.len() == 2 && s[0].distance(s[1]) < 2.0 {
                return None;
            }
            fit_rigid(&s, &pick(idx, dst))
        },
        |m, i| m.apply(src[i]).distance(dst[i]),
    )
}

/// Affine robuste (échantillons de 3 correspondances, jamais alignées).
pub fn ransac_affine(
    src: &[Point],
    dst: &[Point],
    params: &RansacParams,
) -> Option<Robust<Affine>> {
    ransac(
        src.len().min(dst.len()),
        3,
        params,
        false,
        |idx| {
            let s = pick(idx, src);
            if idx.len() == 3 {
                let area = ((s[1].x - s[0].x) * (s[2].y - s[0].y)
                    - (s[1].y - s[0].y) * (s[2].x - s[0].x))
                    .abs();
                let size = s[1].distance(s[0]).max(s[2].distance(s[0])).max(1.0);
                if area < 0.01 * size * size {
                    return None;
                }
            }
            Affine::fit(&s, &pick(idx, dst))
        },
        |m, i| m.apply(src[i]).distance(dst[i]),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rng::Rng;

    fn cloud(n: usize, seed: u64) -> Vec<Point> {
        let mut rng = Rng::new(seed);
        (0..n)
            .map(|_| Point::new(rng.unit() * 200.0, rng.unit() * 150.0))
            .collect()
    }

    #[test]
    fn similarity_composition_and_inverse_round_trip() {
        let s = Similarity::from_parts(1.3, 0.4, 5.0, -2.0);
        let t = Similarity::from_parts(0.9, -0.1, 1.0, 3.0);
        let p = Point::new(12.0, 7.0);
        let q = s.then(&t).apply(p);
        assert!(q.distance(t.apply(s.apply(p))) < 1e-9);
        assert!(s.inverse().apply(s.apply(p)).distance(p) < 1e-9);
    }

    #[test]
    fn similarity_fit_recovers_exact_transform() {
        let truth = Similarity::about(Point::new(100.0, 75.0), 1.1, 0.2, 4.0, -3.0);
        let src = cloud(10, 1);
        let dst: Vec<Point> = src.iter().map(|&p| truth.apply(p)).collect();
        let fit = Similarity::fit(&src, &dst).expect("similitude");
        assert!((fit.scale() - 1.1).abs() < 1e-9);
        assert!((fit.angle() - 0.2).abs() < 1e-9);
    }

    #[test]
    fn ransac_similarity_ignores_outliers() {
        let truth = Similarity::from_parts(0.95, -0.05, 10.0, 2.0);
        let src = cloud(60, 2);
        let mut dst: Vec<Point> = src.iter().map(|&p| truth.apply(p)).collect();
        let mut rng = Rng::new(9);
        for d in dst.iter_mut().take(20) {
            *d = Point::new(rng.unit() * 200.0, rng.unit() * 150.0);
        }
        let r = ransac_similarity(&src, &dst, &RansacParams::default()).expect("modèle");
        assert!(r.inlier_count() >= 40);
        assert!((r.model.scale() - 0.95).abs() < 1e-6);
    }

    #[test]
    fn ransac_homography_recovers_perspective_with_outliers() {
        let truth = Homography {
            m: [1.1, 0.05, 3.0, -0.02, 0.95, 5.0, 0.0008, -0.0004, 1.0],
        };
        let src = cloud(80, 3);
        let mut dst: Vec<Point> = src.iter().map(|&p| truth.apply(p)).collect();
        let mut rng = Rng::new(4);
        for d in dst.iter_mut().take(25) {
            *d = Point::new(rng.unit() * 200.0, rng.unit() * 150.0);
        }
        let r = ransac_homography(&src, &dst, &RansacParams::default()).expect("modèle");
        let p = Point::new(150.0, 20.0);
        assert!(r.model.apply(p).distance(truth.apply(p)) < 1e-6);
        assert!(r.inlier_count() >= 55);
    }

    #[test]
    fn ransac_affine_recovers_a_skew_despite_outliers() {
        let truth = Affine {
            m: [1.08, 0.12, -4.0, -0.05, 0.93, 6.5],
        };
        let src = cloud(60, 5);
        let mut dst: Vec<Point> = src.iter().map(|&p| truth.apply(p)).collect();
        let mut rng = Rng::new(6);
        for d in dst.iter_mut().take(20) {
            *d = Point::new(rng.unit() * 200.0, rng.unit() * 150.0);
        }
        let r = ransac_affine(&src, &dst, &RansacParams::default()).expect("modèle");
        let p = Point::new(180.0, 140.0);
        assert!(r.model.apply(p).distance(truth.apply(p)) < 1e-6);
        assert!(r.inlier_count() >= 40);
    }

    #[test]
    fn an_affine_of_aligned_points_is_refused() {
        let line: Vec<Point> = (0..5)
            .map(|i| Point::new(i as f64, 2.0 * i as f64))
            .collect();
        assert!(Affine::fit(&line, &line).is_none());
    }

    #[test]
    fn a_rigid_fit_keeps_the_scale_at_one() {
        // Des points tournés de 0,3 rad ET agrandis : le modèle rigide garde l'angle, pas l'échelle.
        let truth = Similarity::about(Point::new(100.0, 75.0), 1.2, 0.3, 7.0, -2.0);
        let src = cloud(30, 7);
        let dst: Vec<Point> = src.iter().map(|&p| truth.apply(p)).collect();
        let fit = fit_rigid(&src, &dst).expect("rigide");
        assert!((fit.scale() - 1.0).abs() < 1e-12);
        assert!((fit.angle() - 0.3).abs() < 1e-9);
    }

    #[test]
    fn ransac_translation_ignores_outliers() {
        let src = cloud(40, 8);
        let mut dst: Vec<Point> = src.iter().map(|p| p.plus(Point::new(3.5, -1.25))).collect();
        dst[0] = Point::new(0.0, 0.0);
        dst[1] = Point::new(50.0, 50.0);
        let r = ransac_translation(&src, &dst, &RansacParams::default()).expect("modèle");
        assert!((r.model.tx - 3.5).abs() < 1e-9 && (r.model.ty + 1.25).abs() < 1e-9);
        assert_eq!(r.inlier_count(), 38);
    }
}
