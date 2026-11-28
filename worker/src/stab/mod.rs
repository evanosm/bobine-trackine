//! Stabilisateur complet (lot T3) : analyse gardée (pistes sur tout le clip), puis plan refait à
//! chaque réglage (méthode, lissage, cadrage, obturateur roulant, points retirés), puis rendu en
//! couleur pour ce que Bobine ne sait pas animer en images clés.
//!
//! - `analysis` : pistes du clip, gardées dans le dossier de travail ;
//! - `motion` : mouvement d'une image à la suivante (similitude, homographie, maillage),
//!   obturateur roulant ;
//! - `plan` : chemins lissés, déformation de chaque image, cadrage ;
//! - `render` : images RGBA corrigées, bords synthétisés ;
//! - `protocol` : méthodes `stab_*` du programme natif.

pub mod analysis;
pub mod motion;
pub mod plan;
pub mod protocol;
pub mod render;
