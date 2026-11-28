//! Plan de stabilisation : à partir de l'analyse et des réglages, la déformation de chaque image
//! (où lire la source pour chaque pixel de sortie), le zoom de cadrage et ce qu'on perd.
//! Refait à chaque changement de réglage, sans relire les images.
//!
//! Conventions (coordonnées normalisées, `motion::Norm`) : `C_k` envoie le décor (image 0) sur
//! l'image k, `P_k` envoie le décor sur la sortie lissée. La correction de l'image k est
//! `B_k = P_k ∘ C_k⁻¹` ; pour rendre, on lit la source en `B_k⁻¹ = C_k ∘ P_k⁻¹`.

use super::analysis::Analysis;
use super::motion::{
    GRID, Norm, PairMotion, cell_of, estimate_readout, normalized, pair_motion, roll, unroll,
    velocities, vertex,
};
use crate::geometry::{Homography, Similarity};
use crate::image::Point;
use crate::stabilize::gaussian_smooth;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

/// Ce que la stabilisation corrige.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Method {
    /// Déplacement seul.
    Position,
    /// Déplacement, rotation et échelle.
    Similarity,
    /// Homographie : le plan du décor vu en perspective.
    Perspective,
    /// Une homographie par case d'une grille, chemins de caméra lissés ensemble.
    Mesh,
}

/// Que faire des bords vides de l'image stabilisée.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Framing {
    /// Stabiliser seulement : les bords restent visibles (noirs).
    None,
    /// Recadrer : on ne garde que la zone toujours couverte, sans agrandir (bandes noires).
    Crop,
    /// Recadrer et agrandir juste assez pour cacher les bords.
    Auto,
    /// Remplir les bords avec les images voisines recalées.
    Synthesize,
}

/// Réglages de la stabilisation (le message du plugin, bornes vérifiées par `checked`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    pub method: Method,
    /// Lissage, 0 à 1 (de 0,17 s à 1,33 s).
    #[serde(default = "half")]
    pub smoothing: f64,
    /// Caméra fixe : tout mouvement est annulé.
    #[serde(default)]
    pub locked: bool,
    /// Ne pas corriger les zooms (l'échelle suit l'original).
    #[serde(default)]
    pub keep_scale: bool,
    pub framing: Framing,
    /// Agrandissement maximal du cadrage automatique (1 à 1,5).
    #[serde(default = "max_zoom")]
    pub max_zoom: f64,
    /// Agrandissement en plus, 0 à 0,5 (+0 à +50 %).
    #[serde(default)]
    pub extra_zoom: f64,
    /// Corriger l'obturateur roulant (vitesse de lecture estimée).
    #[serde(default)]
    pub rolling_shutter: bool,
    /// Bords synthétisés : images voisines lues de chaque côté (1 à 15).
    #[serde(default = "synth_range")]
    pub synth_range: usize,
    /// Bords synthétisés : largeur du raccord adouci, en pixels du rendu (0 à 100).
    #[serde(default = "feather")]
    pub feather: f64,
    /// Pistes retirées par l'utilisateur.
    #[serde(default)]
    pub removed: Vec<usize>,
}

fn half() -> f64 {
    0.5
}
fn max_zoom() -> f64 {
    1.5
}
fn synth_range() -> usize {
    6
}
fn feather() -> f64 {
    24.0
}

impl Settings {
    /// Réglages ramenés dans leurs bornes (un nombre illisible prend sa valeur par défaut).
    pub fn checked(mut self) -> Settings {
        let clean = |v: f64, fallback: f64, lo: f64, hi: f64| {
            if v.is_finite() {
                v.clamp(lo, hi)
            } else {
                fallback
            }
        };
        self.smoothing = clean(self.smoothing, 0.5, 0.0, 1.0);
        self.max_zoom = clean(self.max_zoom, 1.5, 1.0, 1.5);
        self.extra_zoom = clean(self.extra_zoom, 0.0, 0.0, 0.5);
        self.feather = clean(self.feather, 24.0, 0.0, 100.0);
        self.synth_range = self.synth_range.clamp(1, 15);
        self.removed.sort_unstable();
        self.removed.dedup();
        self
    }

    /// Le résultat s'écrit en images clés de position, rotation et échelle (sinon : rendu).
    pub fn keyframes(&self) -> bool {
        matches!(self.method, Method::Position | Method::Similarity)
            && !self.rolling_shutter
            && matches!(self.framing, Framing::None | Framing::Auto)
    }
}

/// Déformation d'une image : où lire la source pour un point de sortie (avant zoom).
#[derive(Clone, Debug, PartialEq)]
pub struct FrameWarp {
    /// Instant (secondes depuis le début du clip).
    pub t: f64,
    /// `C_k` : décor → image k (corrigée de l'obturateur roulant).
    pub c: Homography,
    /// `P_k⁻¹` : sortie lissée → décor.
    pub p_inv: Homography,
    /// `B_k⁻¹ = C_k ∘ P_k⁻¹` : sortie → image k.
    pub inverse: Homography,
    /// Maillage : position dans l'image k de chaque sommet de la grille de sortie
    /// (`(GRID + 1)²`, ligne après ligne) ; vide hors maillage.
    pub mesh: Vec<Point>,
    /// Obturateur roulant : décalage de l'image pendant la lecture (`motion::roll`).
    pub kappa: Point,
}

/// Le plan complet.
#[derive(Clone, Debug)]
pub struct Plan {
    pub settings: Settings,
    /// Taille des images analysées.
    pub width: usize,
    pub height: usize,
    pub frames: Vec<FrameWarp>,
    /// Agrandissement de la sortie (cadrage et agrandissement en plus).
    pub zoom: f64,
    /// Recadrer : zoom de la zone toujours couverte (en dehors, noir).
    pub crop: Option<f64>,
    /// Zoom qu'il faudrait pour cacher tous les bords.
    pub needed_zoom: f64,
    /// `needed_zoom` dépasse le maximum : des bords restent visibles.
    pub zoom_capped: bool,
    /// Paires d'images sans mouvement fiable.
    pub unreliable: usize,
    /// Vitesse de lecture estimée de l'obturateur roulant (en images, 0 à 2 : voir `motion::estimate_readout`), 0 sans correction.
    pub readout: f64,
    /// Corrections en similitude (normalisées, zoom compris) pour les images clés.
    pub similarities: Vec<Similarity>,
}

impl Plan {
    pub fn norm(&self) -> Norm {
        Norm::new(self.width, self.height)
    }

    /// Déformation à l'instant `t` (interpolée entre les deux images analysées voisines).
    pub fn at(&self, t: f64) -> FrameWarp {
        let n = self.frames.len();
        let after = self.frames.partition_point(|f| f.t <= t);
        if after == 0 {
            return self.frames[0].clone();
        }
        if after >= n {
            return self.frames[n - 1].clone();
        }
        let (a, b) = (&self.frames[after - 1], &self.frames[after]);
        let k = ((t - a.t) / (b.t - a.t).max(1e-9)).clamp(0.0, 1.0);
        let c = lerp_h(&a.c, &b.c, k);
        let p_inv = lerp_h(&a.p_inv, &b.p_inv, k);
        FrameWarp {
            t,
            c,
            p_inv,
            inverse: compose(&p_inv, &c),
            mesh: a
                .mesh
                .iter()
                .zip(&b.mesh)
                .map(|(p, q)| p.scale(1.0 - k).plus(q.scale(k)))
                .collect(),
            kappa: a.kappa.scale(1.0 - k).plus(b.kappa.scale(k)),
        }
    }

    /// Point de sortie `o` (normalisé) → point lu dans l'image de `w` (normalisé), ou `None`
    /// s'il est masqué par le recadrage.
    pub fn source_of(&self, w: &FrameWarp, o: Point) -> Option<Point> {
        let u = o.scale(1.0 / self.zoom);
        if let Some(z) = self.crop {
            let hh = self.norm().half_height();
            if u.x.abs() > 1.0 / z + 1e-9 || u.y.abs() > hh / z + 1e-9 {
                return None;
            }
        }
        Some(self.unzoomed_source(w, u))
    }

    /// Point de sortie avant zoom `u` → point lu dans l'image.
    fn unzoomed_source(&self, w: &FrameWarp, u: Point) -> Point {
        let corrected = if w.mesh.is_empty() {
            w.inverse.apply(u)
        } else {
            mesh_lookup(&w.mesh, u, &self.norm())
        };
        roll(corrected, w.kappa, &self.norm())
    }

    /// Point de sortie de l'image `at` → point lu dans une image VOISINE `other` (bords
    /// synthétisés) : sortie → décor (`P_at⁻¹`) → image voisine (`C_other`).
    pub fn neighbour_source(&self, at: &FrameWarp, other: &FrameWarp, o: Point) -> Point {
        let u = o.scale(1.0 / self.zoom);
        let scene = at.p_inv.apply(u);
        roll(other.c.apply(scene), other.kappa, &self.norm())
    }

    /// Point de l'image `w` (normalisé) → sa place dans la sortie : inverse de `source_of` par
    /// la méthode de Newton (sert au banc et aux tests).
    pub fn output_of(&self, w: &FrameWarp, p: Point) -> Point {
        let unzoomed = |o: Point| self.unzoomed_source(w, o.scale(1.0 / self.zoom));
        let mut o = p;
        for _ in 0..30 {
            let f = unzoomed(o).minus(p);
            if f.x.hypot(f.y) < 1e-10 {
                break;
            }
            let e = 1e-5;
            let fx = unzoomed(Point::new(o.x + e, o.y))
                .minus(p)
                .minus(f)
                .scale(1.0 / e);
            let fy = unzoomed(Point::new(o.x, o.y + e))
                .minus(p)
                .minus(f)
                .scale(1.0 / e);
            let det = fx.x * fy.y - fy.x * fx.y;
            if det.abs() < 1e-12 {
                break;
            }
            o = Point::new(
                o.x - (fy.y * f.x - fy.x * f.y) / det,
                o.y - (-fx.y * f.x + fx.x * f.y) / det,
            );
        }
        o
    }

    /// Part moyenne de la sortie laissée sans image (noire), sur une grille de points.
    pub fn uncovered(&self) -> f64 {
        let norm = self.norm();
        let hh = norm.half_height();
        let (cols, rows) = (32, 18);
        let samples: Vec<Point> = (0..rows)
            .flat_map(|j| {
                (0..cols).map(move |i| {
                    Point::new(
                        -1.0 + (2.0 * i as f64 + 1.0) / cols as f64,
                        -hh + (2.0 * j as f64 + 1.0) * hh / rows as f64,
                    )
                })
            })
            .collect();
        let range = if self.settings.framing == Framing::Synthesize {
            self.settings.synth_range
        } else {
            0
        };
        let n = self.frames.len();
        let empty: usize = (0..n)
            .into_par_iter()
            .map(|k| {
                let w = &self.frames[k];
                samples
                    .iter()
                    .filter(|&&o| {
                        let Some(s) = self.source_of(w, o) else {
                            return false; // masqué par le recadrage : compté dans `cropped`
                        };
                        if norm.inside(s) {
                            return false;
                        }
                        let lo = k.saturating_sub(range);
                        let hi = (k + range).min(n - 1);
                        !(lo..=hi).any(|j| {
                            j != k && norm.inside(self.neighbour_source(w, &self.frames[j], o))
                        })
                    })
                    .count()
            })
            .sum();
        empty as f64 / (samples.len() * n.max(1)) as f64
    }

    /// Part de l'image d'origine perdue par le recadrage (aire).
    pub fn cropped(&self) -> f64 {
        // Recadrer : la zone gardée fait 1/crop de côté, ou moins si l'agrandissement en plus
        // la dépasse.
        let z = self.crop.unwrap_or(1.0).max(self.zoom);
        1.0 - 1.0 / (z * z)
    }
}

fn lerp_h(a: &Homography, b: &Homography, k: f64) -> Homography {
    Homography {
        m: std::array::from_fn(|i| a.m[i] * (1.0 - k) + b.m[i] * k),
    }
}

/// `first` puis `second` (l'identité si la composée est dégénérée).
fn compose(first: &Homography, second: &Homography) -> Homography {
    first.then(second).unwrap_or(Homography::IDENTITY)
}

fn invert(h: &Homography) -> Homography {
    h.inverse().unwrap_or(Homography::IDENTITY)
}

fn scaling(k: f64) -> Homography {
    Homography {
        m: [k, 0.0, 0.0, 0.0, k, 0.0, 0.0, 0.0, 1.0],
    }
}

/// Échelle locale d'une homographie à l'origine (racine du déterminant de sa jacobienne).
fn local_scale(h: &Homography) -> f64 {
    let m = &h.m;
    let (a, b) = (m[0] - m[2] * m[6], m[1] - m[2] * m[7]);
    let (c, d) = (m[3] - m[5] * m[6], m[4] - m[5] * m[7]);
    (a * d - b * c).abs().sqrt().max(1e-9)
}

/// Lecture bilinéaire du maillage : `u` (sortie) → position dans l'image.
fn mesh_lookup(mesh: &[Point], u: Point, norm: &Norm) -> Point {
    let (i, j, fu, fv) = cell_of(u, norm);
    let side = GRID + 1;
    let at = |a: usize, b: usize| mesh[b * side + a];
    let top = at(i, j).scale(1.0 - fu).plus(at(i + 1, j).scale(fu));
    let bottom = at(i, j + 1)
        .scale(1.0 - fu)
        .plus(at(i + 1, j + 1).scale(fu));
    // Hors de la grille (zoom < 1 n'existe pas, mais un point du bord peut déborder) : on
    // prolonge la case du bord linéairement.
    let base = top.scale(1.0 - fv).plus(bottom.scale(fv));
    let corner = vertex(i, j, norm);
    let cell_w = 2.0 / GRID as f64;
    let cell_h = 2.0 * norm.half_height() / GRID as f64;
    let du = (u.x - corner.x) / cell_w - fu;
    let dv = (u.y - corner.y) / cell_h - fv;
    if du.abs() < 1e-12 && dv.abs() < 1e-12 {
        return base;
    }
    let ex = at(i + 1, j).minus(at(i, j));
    let ey = at(i, j + 1).minus(at(i, j));
    base.plus(ex.scale(du)).plus(ey.scale(dv))
}

/// Paramètres d'une similitude : translation, angle, logarithme de l'échelle.
#[derive(Clone, Copy, Debug, Default)]
struct SimParams {
    tx: f64,
    ty: f64,
    angle: f64,
    log_scale: f64,
}

/// Lissage d'une suite de valeurs : gaussien (`strength` images) ou moyenne (caméra fixe).
fn smooth(values: &[f64], locked: bool, strength: f64) -> Vec<f64> {
    if locked {
        let mean = values.iter().sum::<f64>() / values.len().max(1) as f64;
        vec![mean; values.len()]
    } else {
        gaussian_smooth(values, strength)
    }
}

/// Lisse chaque coefficient d'une suite d'homographies.
fn smooth_homographies(path: &[Homography], locked: bool, strength: f64) -> Vec<Homography> {
    let columns: Vec<Vec<f64>> = (0..8)
        .map(|i| {
            smooth(
                &path.iter().map(|h| h.m[i]).collect::<Vec<_>>(),
                locked,
                strength,
            )
        })
        .collect();
    (0..path.len())
        .map(|k| Homography {
            m: std::array::from_fn(|i| if i == 8 { 1.0 } else { columns[i][k] }),
        })
        .collect()
}

/// Images par seconde des images analysées (30 si on ne peut pas le dire).
fn fps_of(timestamps: &[f64]) -> f64 {
    match (timestamps.first(), timestamps.last()) {
        (Some(a), Some(b)) if timestamps.len() > 1 && b > a => {
            (timestamps.len() - 1) as f64 / (b - a)
        }
        _ => 30.0,
    }
}

/// Construit le plan. `progress` reçoit 0 à 1.
pub fn build(analysis: &Analysis, settings: &Settings, progress: &mut dyn FnMut(f64)) -> Plan {
    let settings = settings.clone().checked();
    let norm = Norm::new(analysis.width, analysis.height);
    let pixel = 2.0 / analysis.width as f64;
    let mesh = settings.method == Method::Mesh;
    let n = analysis.frame_count();
    let pairs: Vec<(Vec<Point>, Vec<Point>)> = analysis
        .pairs(&settings.removed)
        .iter()
        .map(|m| normalized(m, &norm))
        .collect();
    let estimate = |pairs: &[(Vec<Point>, Vec<Point>)], mesh: bool| -> Vec<PairMotion> {
        // Une paire par tâche : les paires sont indépendantes, l'ordre du résultat est gardé.
        pairs
            .par_iter()
            .map(|(s, d)| pair_motion(s, d, pixel, &norm, mesh))
            .collect()
    };
    // 1. Obturateur roulant : vitesse de lecture estimée, puis points redressés avant la mesure.
    let mut kappa = vec![Point::default(); n];
    let mut readout = 0.0;
    let motions = if settings.rolling_shutter {
        let first = estimate(&pairs, false);
        readout = estimate_readout(&pairs, &first, &norm);
        progress(0.3);
        kappa = velocities(&first)
            .iter()
            .map(|v| v.scale(readout))
            .collect();
        let corrected: Vec<(Vec<Point>, Vec<Point>)> = pairs
            .iter()
            .enumerate()
            .map(|(k, (s, d))| {
                (
                    s.iter().map(|p| unroll(*p, kappa[k], &norm)).collect(),
                    d.iter().map(|p| unroll(*p, kappa[k + 1], &norm)).collect(),
                )
            })
            .collect();
        estimate(&corrected, mesh)
    } else {
        estimate(&pairs, mesh)
    };
    progress(0.6);
    let unreliable = motions.iter().filter(|m| !m.reliable).count();
    let strength =
        crate::protocol::smoothing_strength(settings.smoothing, fps_of(&analysis.timestamps));
    let locked = settings.locked;

    // 2. Chemins de la caméra (décor → image k), lissés.
    let (c, p): (Vec<Homography>, Vec<Homography>) = match settings.method {
        Method::Position | Method::Similarity => {
            let mut cumulative = vec![Similarity::IDENTITY];
            for m in &motions {
                let last = cumulative[cumulative.len() - 1];
                cumulative.push(last.then(&m.similarity));
            }
            let mut params: Vec<SimParams> = cumulative
                .iter()
                .map(|s| SimParams {
                    tx: s.tx,
                    ty: s.ty,
                    angle: s.angle(),
                    log_scale: s.scale().ln(),
                })
                .collect();
            // Évite les sauts de 2π entre deux angles consécutifs.
            for i in 1..params.len() {
                let d = params[i].angle - params[i - 1].angle;
                let d = (d + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU)
                    - std::f64::consts::PI;
                params[i].angle = params[i - 1].angle + d;
            }
            let column = |f: fn(&SimParams) -> f64| params.iter().map(f).collect::<Vec<_>>();
            let tx = smooth(&column(|p| p.tx), locked, strength);
            let ty = smooth(&column(|p| p.ty), locked, strength);
            // Position seule : rotation et échelle ne sont pas corrigées (le chemin lissé les
            // garde telles quelles) ; « garder l'échelle » fait de même pour l'échelle.
            let angle = if settings.method == Method::Position {
                column(|p| p.angle)
            } else {
                smooth(&column(|p| p.angle), locked, strength)
            };
            let scale = if settings.method == Method::Position || settings.keep_scale {
                column(|p| p.log_scale)
            } else {
                smooth(&column(|p| p.log_scale), locked, strength)
            };
            let p = (0..n)
                .map(|k| {
                    Homography::from_similarity(&Similarity::from_parts(
                        scale[k].exp(),
                        angle[k],
                        tx[k],
                        ty[k],
                    ))
                })
                .collect();
            let c = cumulative.iter().map(Homography::from_similarity).collect();
            (c, p)
        }
        Method::Perspective | Method::Mesh => {
            let mut cumulative = vec![Homography::IDENTITY];
            for m in &motions {
                let last = cumulative[cumulative.len() - 1];
                cumulative.push(compose(&last, &m.homography));
            }
            let smoothed = smooth_homographies(&cumulative, locked, strength);
            let p = cumulative
                .iter()
                .zip(&smoothed)
                .map(|(c, p)| {
                    if !settings.keep_scale {
                        return *p;
                    }
                    // Garder l'échelle : la correction perd son zoom, puis P = B ∘ C.
                    let b = compose(&invert(c), p);
                    let kept = compose(&b, &scaling(1.0 / local_scale(&b)));
                    compose(c, &kept)
                })
                .collect();
            (cumulative, p)
        }
    };
    progress(0.75);

    // 3. Maillage : un chemin par case, lissés ensemble (chaque case tirée vers ses voisines).
    let meshes: Vec<Vec<Point>> = if mesh {
        mesh_vertices(&motions, &c, &p, &settings, strength, &norm)
    } else {
        vec![Vec::new(); n]
    };
    progress(0.9);

    let frames: Vec<FrameWarp> = (0..n)
        .map(|k| {
            let p_inv = invert(&p[k]);
            FrameWarp {
                t: analysis.timestamps[k],
                c: c[k],
                p_inv,
                inverse: compose(&p_inv, &c[k]),
                mesh: meshes[k].clone(),
                kappa: kappa[k],
            }
        })
        .collect();
    let mut plan = Plan {
        settings: settings.clone(),
        width: analysis.width,
        height: analysis.height,
        frames,
        zoom: 1.0,
        crop: None,
        needed_zoom: 1.0,
        zoom_capped: false,
        unreliable,
        readout,
        similarities: Vec::new(),
    };
    // 4. Cadrage.
    let needed = plan
        .frames
        .par_iter()
        .map(|w| needed_zoom(&plan, w))
        .reduce(|| 1.0, f64::max);
    let fitted = needed.min(settings.max_zoom);
    let extra = 1.0 + settings.extra_zoom;
    plan.needed_zoom = needed;
    plan.zoom_capped = needed > settings.max_zoom + 1e-9;
    match settings.framing {
        Framing::Auto => plan.zoom = fitted * extra,
        Framing::Crop => {
            plan.zoom = extra;
            plan.crop = Some(fitted);
        }
        Framing::None | Framing::Synthesize => plan.zoom = extra,
    }
    // 5. Images clés : la correction de chaque image en similitude (zoom compris).
    if settings.keyframes() {
        plan.similarities = c
            .iter()
            .zip(&p)
            .map(|(c, p)| {
                let b = compose(&invert(c), p);
                let z = plan.zoom;
                // Une similitude composée de similitudes : a, b, tx, ty se lisent dans la matrice.
                Similarity {
                    a: b.m[0] * z,
                    b: b.m[3] * z,
                    tx: b.m[2] * z,
                    ty: b.m[5] * z,
                }
            })
            .collect();
    }
    progress(1.0);
    plan
}

/// Plus petit zoom (autour du centre) tel que l'image `w` couvre toute la sortie.
fn needed_zoom(plan: &Plan, w: &FrameWarp) -> f64 {
    let norm = plan.norm();
    let hh = norm.half_height();
    let border: Vec<Point> = (0..=8)
        .flat_map(|i| {
            let s = -1.0 + i as f64 / 4.0;
            [
                Point::new(s, -hh),
                Point::new(s, hh),
                Point::new(-1.0, s * hh),
                Point::new(1.0, s * hh),
            ]
        })
        .collect();
    let covered = |z: f64| {
        border
            .iter()
            .all(|o| norm.inside(plan.unzoomed_source(w, o.scale(1.0 / z))))
    };
    if covered(1.0) {
        return 1.0;
    }
    let (mut lo, mut hi) = (1.0, 4.0);
    if !covered(hi) {
        return hi;
    }
    // Dichotomie jusqu'au dix-millième.
    while hi - lo > 1e-4 {
        let mid = (lo + hi) / 2.0;
        if covered(mid) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    hi
}

/// Chemins par case : `C^c_k = F^c_k ∘ C^c_{k−1}`, lissés dans le temps et tirés vers les cases
/// voisines (« chemins de caméra groupés », Liu et al. 2013, avec un lissage gaussien fixe). Les
/// sommets de la grille de sortie sont ensuite ramenés dans l'image k par chaque case voisine
/// (`C^c ∘ (P^c)⁻¹`), et la moyenne est gardée.
fn mesh_vertices(
    motions: &[PairMotion],
    c_global: &[Homography],
    p_global: &[Homography],
    settings: &Settings,
    strength: f64,
    norm: &Norm,
) -> Vec<Vec<Point>> {
    let n = c_global.len();
    let cells = GRID * GRID;
    // Chemin de chaque case.
    let paths: Vec<Vec<Homography>> = (0..cells)
        .map(|cell| {
            let mut path = vec![Homography::IDENTITY];
            for m in motions {
                let last = path[path.len() - 1];
                let f = m.cells.get(cell).copied().unwrap_or(m.homography);
                path.push(compose(&last, &f));
            }
            path
        })
        .collect();
    let neighbours = |cell: usize| -> Vec<usize> {
        let (i, j) = (cell % GRID, cell / GRID);
        let mut out = Vec::new();
        if i > 0 {
            out.push(cell - 1);
        }
        if i + 1 < GRID {
            out.push(cell + 1);
        }
        if j > 0 {
            out.push(cell - GRID);
        }
        if j + 1 < GRID {
            out.push(cell + GRID);
        }
        out
    };
    // Lissage groupé : quelques passes « mélange avec les voisines, puis lissage dans le temps ».
    let pull = 0.5;
    let mut smoothed: Vec<Vec<Homography>> = paths
        .par_iter()
        .map(|path| smooth_homographies(path, settings.locked, strength))
        .collect();
    for _ in 0..3 {
        smoothed = (0..cells)
            .into_par_iter()
            .map(|cell| {
                let around = neighbours(cell);
                let blended: Vec<Homography> = (0..n)
                    .map(|k| {
                        let mut m = paths[cell][k].m;
                        for &o in &around {
                            for (x, y) in m.iter_mut().zip(smoothed[o][k].m) {
                                *x += pull * y;
                            }
                        }
                        let total = 1.0 + pull * around.len() as f64;
                        Homography {
                            m: std::array::from_fn(|i| m[i] / total),
                        }
                    })
                    .collect();
                smooth_homographies(&blended, settings.locked, strength)
            })
            .collect();
    }
    let side = GRID + 1;
    (0..n)
        .into_par_iter()
        .map(|k| {
            // Garder l'échelle : celle de la correction globale est retirée de chaque case.
            let keep = if settings.keep_scale {
                let b = compose(&invert(&c_global[k]), &p_global[k]);
                1.0 / local_scale(&b)
            } else {
                1.0
            };
            let mut vertices = Vec::with_capacity(side * side);
            for j in 0..side {
                for i in 0..side {
                    let v = vertex(i, j, norm).scale(1.0 / keep);
                    let mut sum = Point::default();
                    let mut count = 0.0;
                    for (ci, cj) in [(i, j), (i.wrapping_sub(1), j), (i, j.wrapping_sub(1))]
                        .into_iter()
                        .chain([(i.wrapping_sub(1), j.wrapping_sub(1))])
                    {
                        if ci >= GRID || cj >= GRID {
                            continue;
                        }
                        let cell = cj * GRID + ci;
                        let back = compose(&invert(&smoothed[cell][k]), &paths[cell][k]);
                        sum = sum.plus(back.apply(v));
                        count += 1.0;
                    }
                    vertices.push(sum.scale(1.0 / count));
                }
            }
            vertices
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stab::analysis::Track;

    const W: usize = 480;
    const H: usize = 270;

    /// Analyse synthétique : une grille de points du décor vue par une caméra qui tremble
    /// (`camera(k)` : décor → image, en pixels).
    fn shaky_analysis(n: usize, camera: impl Fn(usize) -> Homography) -> Analysis {
        let mut tracks = Vec::new();
        for j in 0..12 {
            for i in 0..20 {
                let s = Point::new(20.0 + 22.0 * i as f64, 15.0 + 22.0 * j as f64);
                let xy = (0..n)
                    .flat_map(|k| {
                        let p = camera(k).apply(s);
                        [p.x as f32, p.y as f32]
                    })
                    .collect();
                tracks.push(Track { start: 0, xy });
            }
        }
        Analysis {
            version: 1,
            width: W,
            height: H,
            timestamps: (0..n).map(|k| k as f64 / 30.0).collect(),
            detailed: false,
            tracks,
        }
    }

    fn shake(k: usize) -> Homography {
        let t = k as f64;
        let s = Similarity::about(
            Point::new(240.0, 135.0),
            1.0 + 0.004 * (t * 1.3).sin(),
            0.01 * (t * 0.7).sin(),
            4.0 * (t * 1.1).sin() + 0.5 * t,
            3.0 * (t * 0.9).cos(),
        );
        Homography::from_similarity(&s)
    }

    fn settings(method: Method, framing: Framing) -> Settings {
        Settings {
            method,
            smoothing: 0.5,
            locked: false,
            keep_scale: false,
            framing,
            max_zoom: 1.5,
            extra_zoom: 0.0,
            rolling_shutter: false,
            synth_range: 4,
            feather: 24.0,
            removed: Vec::new(),
        }
    }

    /// À-coups (différence seconde) d'un point du décor dans la sortie, en pixels analysés.
    fn jerk_of(plan: &Plan, camera: impl Fn(usize) -> Homography) -> f64 {
        let norm = plan.norm();
        let scene = Point::new(240.0, 135.0);
        let seen: Vec<Point> = plan
            .frames
            .iter()
            .enumerate()
            .map(|(k, w)| norm.to_pixels(plan.output_of(w, norm.to_norm(camera(k).apply(scene)))))
            .collect();
        let sum: f64 = seen
            .windows(3)
            .map(|w| {
                let d = w[2].minus(w[1].scale(2.0)).plus(w[0]);
                d.x * d.x + d.y * d.y
            })
            .sum();
        (sum / (seen.len() - 2) as f64).sqrt()
    }

    #[test]
    fn every_method_removes_most_of_the_shake() {
        let a = shaky_analysis(60, shake);
        let raw = {
            let plan = build(&a, &settings(Method::Position, Framing::None), &mut |_| ());
            // Le plan brut : une sortie qui ne corrige rien.
            let identity = Plan {
                frames: plan
                    .frames
                    .iter()
                    .map(|w| FrameWarp {
                        c: Homography::IDENTITY,
                        p_inv: Homography::IDENTITY,
                        inverse: Homography::IDENTITY,
                        ..w.clone()
                    })
                    .collect(),
                ..plan
            };
            jerk_of(&identity, shake)
        };
        for method in [
            Method::Position,
            Method::Similarity,
            Method::Perspective,
            Method::Mesh,
        ] {
            let plan = build(&a, &settings(method, Framing::Auto), &mut |_| ());
            let after = jerk_of(&plan, shake);
            eprintln!(
                "mesure : {method:?} à-coups {raw:.2} → {after:.3} px, zoom {:.3}",
                plan.zoom
            );
            assert!(after < raw * 0.2, "{method:?} : {raw} → {after}");
        }
    }

    #[test]
    fn auto_framing_covers_the_whole_output() {
        let a = shaky_analysis(40, shake);
        for method in [Method::Similarity, Method::Perspective, Method::Mesh] {
            let plan = build(&a, &settings(method, Framing::Auto), &mut |_| ());
            assert!(plan.zoom > 1.0 && !plan.zoom_capped);
            assert!(plan.uncovered() < 1e-3, "{method:?} : {}", plan.uncovered());
        }
    }

    #[test]
    fn without_framing_borders_show_and_neighbours_fill_them() {
        let a = shaky_analysis(40, shake);
        let bare = build(
            &a,
            &settings(Method::Similarity, Framing::None),
            &mut |_| (),
        );
        let filled = build(
            &a,
            &settings(Method::Similarity, Framing::Synthesize),
            &mut |_| (),
        );
        assert_eq!(bare.zoom, 1.0);
        assert!(bare.uncovered() > 0.0);
        assert!(filled.uncovered() < bare.uncovered() * 0.5);
    }

    #[test]
    fn crop_masks_the_edges_without_enlarging() {
        let a = shaky_analysis(40, shake);
        let plan = build(
            &a,
            &settings(Method::Similarity, Framing::Crop),
            &mut |_| (),
        );
        assert_eq!(plan.zoom, 1.0);
        let z = plan.crop.expect("recadrage");
        assert!(z > 1.0);
        let w = &plan.frames[10];
        assert!(plan.source_of(w, Point::new(0.0, 0.0)).is_some());
        assert!(plan.source_of(w, Point::new(0.999, 0.0)).is_none());
    }

    #[test]
    fn keeping_the_scale_leaves_a_zoom_uncorrected() {
        // Un zoom avant régulier, avec tremblement : gardé, il reste dans la sortie.
        let zooming = |k: usize| {
            let z = Similarity::about(
                Point::new(240.0, 135.0),
                1.0 + 0.01 * k as f64,
                0.0,
                0.0,
                0.0,
            );
            compose(&Homography::from_similarity(&z), &shake(k))
        };
        let a = shaky_analysis(40, zooming);
        let mut s = settings(Method::Similarity, Framing::None);
        s.locked = true;
        let corrected = build(&a, &s, &mut |_| ());
        s.keep_scale = true;
        let kept = build(&a, &s, &mut |_| ());
        let scale_of =
            |plan: &Plan, k: usize| local_scale(&compose(&plan.frames[k].p_inv, &plan.frames[k].c));
        // Caméra fixe : sans « garder l'échelle », la fin du plan est ramenée à l'échelle moyenne.
        let ratio_corrected = scale_of(&corrected, 39) / scale_of(&corrected, 0);
        let ratio_kept = scale_of(&kept, 39) / scale_of(&kept, 0);
        assert!((ratio_corrected - 1.0).abs() > 0.2, "{ratio_corrected}");
        assert!((ratio_kept - 1.0).abs() < 0.05, "{ratio_kept}");
    }

    #[test]
    fn position_only_keeps_rotation_out_of_the_correction() {
        let a = shaky_analysis(40, shake);
        let plan = build(&a, &settings(Method::Position, Framing::Auto), &mut |_| ());
        for s in &plan.similarities {
            assert!(s.angle().abs() < 1e-9);
            assert!((s.scale() - plan.zoom).abs() < 1e-9);
        }
    }

    #[test]
    fn only_position_and_similarity_without_extras_become_keyframes() {
        assert!(settings(Method::Similarity, Framing::Auto).keyframes());
        assert!(settings(Method::Position, Framing::None).keyframes());
        assert!(!settings(Method::Perspective, Framing::Auto).keyframes());
        assert!(!settings(Method::Similarity, Framing::Synthesize).keyframes());
        assert!(!settings(Method::Similarity, Framing::Crop).keyframes());
        let mut rs = settings(Method::Similarity, Framing::Auto);
        rs.rolling_shutter = true;
        assert!(!rs.keyframes());
    }

    #[test]
    fn removed_tracks_no_longer_pull_the_correction() {
        // La moitié des pistes suit un objet qui bouge seul : retirées, le plan suit le décor.
        let mut a = shaky_analysis(30, shake);
        let half = a.tracks.len() / 2;
        for t in a.tracks.iter_mut().take(half) {
            for (i, v) in t.xy.iter_mut().enumerate() {
                if i % 2 == 0 {
                    *v += (i / 2) as f32 * 3.0;
                }
            }
        }
        let mut s = settings(Method::Similarity, Framing::None);
        s.removed = (0..half).collect();
        let plan = build(&a, &s, &mut |_| ());
        assert!(jerk_of(&plan, shake) < 0.5);
    }
}
