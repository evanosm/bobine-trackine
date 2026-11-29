//! IA locale (docs/ia.md) : des modèles légers sous licence permissive, exécutés par ONNX Runtime
//! sur le processeur, poids et bibliothèque téléchargés au premier usage. L'IA retrouve l'objet ;
//! le moteur classique reste là et affine.
//!
//! - `runtime` : chargement d'ONNX Runtime et des graphes, dossier des ressources ;
//! - `edgetam` : suivi de masque par segmentation (EdgeTAM) ;
//! - `xfeat`, `matching` : points appris et correspondances (XFeat), méthode `ml_match` ;
//! - `contour`, `raster`, `resample`, `rgba` : du tracé au masque et retour, images couleur ;
//! - `protocol` : méthodes `ml_*` du protocole.

pub mod contour;
pub mod edgetam;
pub mod matching;
pub mod protocol;
pub mod raster;
pub mod resample;
pub mod rgba;
pub mod runtime;
pub mod xfeat;
