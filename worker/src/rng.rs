//! Générateur pseudo-aléatoire à graine fixe (SplitMix64) pour RANSAC : mêmes images, même
//! résultat, à chaque calcul et sur chaque machine. Pas besoin du crate `rand` pour si peu.

#[derive(Clone, Debug)]
pub(crate) struct Rng {
    state: u64,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    pub fn next_u64(&mut self) -> u64 {
        // `wrapping_*` : dépassement voulu (arithmétique modulo 2^64), sans panique en debug.
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Entier dans `0..n` (n > 0).
    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }

    #[cfg(test)]
    /// Flottant dans `[0, 1)`.
    pub fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    /// Bruit gaussien centré d'écart type 1 (Box-Muller).
    #[cfg(test)]
    pub fn gaussian(&mut self) -> f64 {
        let u1 = self.unit().max(1e-12);
        let u2 = self.unit();
        (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
    }

    /// `k` indices distincts dans `0..n` (k ≤ n).
    pub fn distinct(&mut self, n: usize, k: usize) -> Vec<usize> {
        let mut out: Vec<usize> = Vec::with_capacity(k);
        while out.len() < k {
            let i = self.below(n);
            if !out.contains(&i) {
                out.push(i);
            }
        }
        out
    }
}

/// Nombre de tirages RANSAC pour trouver un échantillon sans aberrant avec 99 % de chances,
/// d'après la part d'inliers observée, borné par `max`.
pub(crate) fn ransac_iterations(inlier_ratio: f64, sample_size: usize, max: usize) -> usize {
    let w = inlier_ratio.clamp(1e-3, 1.0);
    let p_good = w.powi(sample_size as i32);
    if p_good >= 1.0 - 1e-12 {
        return 1;
    }
    // `ln_1p(−p)` = ln(1 − p) sans perte de précision quand p est minuscule (sinon 0 tirage).
    let n = (1.0f64 - 0.99).ln() / (-p_good).ln_1p();
    (n.ceil() as usize).clamp(1, max)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_seed_gives_same_sequence() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..10 {
            assert_eq!(a.next_u64(), b.next_u64());
        }
    }

    #[test]
    fn distinct_indices_are_all_different() {
        let mut rng = Rng::new(1);
        let picked = rng.distinct(10, 10);
        let mut sorted = picked.clone();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), 10);
    }

    #[test]
    fn ransac_needs_more_draws_with_more_outliers() {
        assert!(ransac_iterations(0.5, 4, 10_000) > ransac_iterations(0.9, 4, 10_000));
        assert_eq!(ransac_iterations(1.0, 4, 10_000), 1);
        assert_eq!(ransac_iterations(0.0, 8, 1000), 1000);
    }
}
