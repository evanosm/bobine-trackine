//! Redimensionnement d'images flottantes (un plan, rangé par lignes), au calcul près de
//! `torch.nn.functional.interpolate(mode="bilinear", align_corners=False)` : les modèles ont été
//! entraînés et leurs références calculées avec lui, un autre filtre déplacerait les bords des masques.

/// Un plan d'image flottant (un canal), rangé par lignes.
#[derive(Clone, Debug, PartialEq)]
pub struct Plane {
    pub width: usize,
    pub height: usize,
    pub data: Vec<f32>,
}

impl Plane {
    pub fn new(width: usize, height: usize, data: Vec<f32>) -> Plane {
        assert_eq!(data.len(), width * height, "plan de taille incohérente");
        Plane {
            width,
            height,
            data,
        }
    }

    pub fn filled(width: usize, height: usize, value: f32) -> Plane {
        Plane::new(width, height, vec![value; width * height])
    }

    pub fn at(&self, x: usize, y: usize) -> f32 {
        self.data[y * self.width + x]
    }
}

/// Poids d'un pixel de sortie : les pixels d'entrée lus et leur part.
#[derive(Clone, Debug)]
struct Taps {
    first: usize,
    weights: Vec<f32>,
}

/// Bilinéaire simple (sans anticrénelage) : deux voisins, centre de pixel décalé d'un demi-pixel,
/// bord répété. Comme PyTorch, la source est calculée en f32.
fn bilinear_taps(input: usize, output: usize) -> Vec<Taps> {
    let scale = input as f32 / output as f32;
    (0..output)
        .map(|i| {
            let src = (scale * (i as f32 + 0.5) - 0.5).max(0.0);
            let i0 = (src.floor() as usize).min(input - 1);
            let i1 = (i0 + 1).min(input - 1);
            let l1 = src - i0 as f32;
            if i1 == i0 {
                Taps {
                    first: i0,
                    weights: vec![1.0],
                }
            } else {
                Taps {
                    first: i0,
                    weights: vec![1.0 - l1, l1],
                }
            }
        })
        .collect()
}

/// Bilinéaire avec anticrénelage (`antialias=True` de PyTorch, filtre triangle de PIL) : en
/// réduction, chaque pixel de sortie moyenne tous les pixels d'entrée qu'il couvre.
fn antialias_taps(input: usize, output: usize) -> Vec<Taps> {
    let scale = input as f64 / output as f64;
    let support = if scale >= 1.0 { scale } else { 1.0 };
    let inv = if scale >= 1.0 { 1.0 / scale } else { 1.0 };
    (0..output)
        .map(|i| {
            let center = scale * (i as f64 + 0.5);
            // `as usize` tronque vers zéro, comme le `(int64_t)` de PyTorch sur un nombre positif.
            let xmin = (center - support + 0.5).max(0.0) as usize;
            let xmax = ((center + support + 0.5) as usize).min(input);
            let mut weights: Vec<f64> = (xmin..xmax)
                .map(|j| {
                    let x = (j as f64 - center + 0.5) * inv;
                    (1.0 - x.abs()).max(0.0)
                })
                .collect();
            let total: f64 = weights.iter().sum();
            if total > 0.0 {
                for w in &mut weights {
                    *w /= total;
                }
            }
            Taps {
                first: xmin,
                weights: weights.iter().map(|w| *w as f32).collect(),
            }
        })
        .collect()
}

fn apply(plane: &Plane, width: usize, height: usize, xs: &[Taps], ys: &[Taps]) -> Plane {
    // Lignes d'abord (largeur finale), puis colonnes.
    let mut rows = vec![0f32; width * plane.height];
    for y in 0..plane.height {
        let line = &plane.data[y * plane.width..(y + 1) * plane.width];
        for (x, taps) in xs.iter().enumerate() {
            let mut sum = 0f32;
            for (k, w) in taps.weights.iter().enumerate() {
                sum += line[taps.first + k] * w;
            }
            rows[y * width + x] = sum;
        }
    }
    let mut out = vec![0f32; width * height];
    for (y, taps) in ys.iter().enumerate() {
        let target = &mut out[y * width..(y + 1) * width];
        for (k, w) in taps.weights.iter().enumerate() {
            let source = &rows[(taps.first + k) * width..(taps.first + k + 1) * width];
            for (t, s) in target.iter_mut().zip(source) {
                *t += s * w;
            }
        }
    }
    Plane::new(width, height, out)
}

/// `interpolate(mode="bilinear", align_corners=False)`.
pub fn bilinear(plane: &Plane, width: usize, height: usize) -> Plane {
    let xs = bilinear_taps(plane.width, width);
    let ys = bilinear_taps(plane.height, height);
    apply(plane, width, height, &xs, &ys)
}

/// `interpolate(mode="bilinear", align_corners=False, antialias=True)`.
pub fn bilinear_antialias(plane: &Plane, width: usize, height: usize) -> Plane {
    let xs = antialias_taps(plane.width, width);
    let ys = antialias_taps(plane.height, height);
    apply(plane, width, height, &xs, &ys)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_upscale_by_two_interpolates_between_neighbours() {
        let p = Plane::new(2, 1, vec![0.0, 4.0]);
        let out = bilinear(&p, 4, 1);
        // Centres en -0.25 (ramené à 0), 0.25, 0.75, 1.25 (bord répété).
        assert_eq!(out.data, vec![0.0, 1.0, 3.0, 4.0]);
    }

    #[test]
    fn a_constant_image_stays_constant_whatever_the_filter() {
        let p = Plane::filled(37, 23, 2.5);
        for out in [bilinear(&p, 100, 9), bilinear_antialias(&p, 9, 5)] {
            assert!(out.data.iter().all(|v| (v - 2.5).abs() < 1e-5));
        }
    }

    #[test]
    fn an_antialiased_reduction_matches_pytorch() {
        // Valeurs de `F.interpolate(..., antialias=True)` (PyTorch 2.15).
        let p = Plane::new(8, 1, vec![0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0]);
        let out = bilinear_antialias(&p, 2, 1);
        assert_close(&out.data, &[0.142_857_15, 0.857_142_9]);
        let p = Plane::new(8, 5, (0..40).map(|i| (i as f32).sin()).collect());
        let out = bilinear_antialias(&p, 3, 2);
        let torch = [
            0.130_885_75,
            -0.158_791_4,
            0.170_231_69,
            0.049_693_074,
            0.066_862_49,
            -0.176_484_93,
        ];
        assert_close(&out.data, &torch);
    }

    #[test]
    fn a_plain_bilinear_resize_matches_pytorch() {
        let p = Plane::new(4, 3, (0..12).map(|i| (i as f32).powf(1.5)).collect());
        let out = bilinear(&p, 5, 7);
        let torch = [
            0.0,
            0.700_000_05,
            1.914_213_5,
            3.538_744_5,
            5.196_152,
            1.142_857_2,
            2.060_891_2,
            3.489_131_5,
            5.296_629,
            7.099_596_5,
            4.571_429,
            6.143_564_7,
            8.213_885,
            10.570_282,
            12.809_929,
            8.0,
            10.226_238,
            12.938_639,
            15.843_935,
            18.520_26,
            14.268_893,
            16.852_804,
            19.955_532,
            23.231_165,
            26.218_525,
            20.537_786,
            23.479_37,
            26.972_425,
            30.618_397,
            33.916_786,
            22.627_417,
            25.688_227,
            29.311_388,
            33.080_807,
            36.482_872,
        ];
        assert_close(&out.data, &torch);
    }

    fn assert_close(got: &[f32], want: &[f32]) {
        assert_eq!(got.len(), want.len());
        for (g, w) in got.iter().zip(want) {
            assert!((g - w).abs() < 1e-4, "{got:?} ≠ {want:?}");
        }
    }
}
