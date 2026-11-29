//! Trackine : moteur de suivi et de stabilisation 2D (images en niveaux de gris en entrée,
//! géométrie en sortie) et protocole 1 des programmes natifs de Bobine.
//!
//! Le moteur vient de `crates/tracking` de Bobine (tag `avant-refresh`) : pur, déterministe
//! (RANSAC à graine fixe, `rng.rs`), sans OpenCV ni dépendance GPL.

pub mod align;
pub mod camera;
pub mod features;
pub mod frames;
pub mod geometry;
pub mod image;
pub mod lk;
pub mod mask;
pub mod ml;
pub mod points;
pub mod protocol;
pub mod region;
pub mod rng;
pub mod stab;
pub mod stabilize;
pub mod store;
pub mod surface;
#[cfg(test)]
mod synthetic;
