//! EdgeTAM (Meta, Apache-2.0) : suivi d'un objet par segmentation, image après image.
//!
//! Le modèle est exporté en quatre graphes (`scripts/models/edgetam/export.py`) ; ce fichier refait
//! ce que `SAM2VideoPredictor` fait autour d'eux pour UN objet suivi en avant, à l'identique
//! (vérifié par `scripts/models/edgetam/reference.py`, IoU ≥ 0,999 avec le prédicteur PyTorch) :
//!
//! - image : RGB redimensionné en 1024 × 1024 (bilinéaire, proportions NON gardées), moyenne et
//!   écart d'ImageNet ;
//! - image de départ (« conditionnement ») : le masque donné sert de sortie ; le décodeur ne sert
//!   qu'à son pointeur d'objet. Avec une boîte, le décodeur la segmente (un masque, repli sur le
//!   meilleur des trois s'il est instable) ;
//! - images suivantes : l'attention mémoire relie les traits de l'image à la mémoire (image de
//!   départ + 6 dernières images, 512 jetons de 64 chacune) et aux pointeurs d'objet (départ + 15
//!   derniers, 4 jetons chacun) ; le décodeur rend 3 masques, on garde celui d'IoU estimée la
//!   plus haute ; un score d'objet négatif = objet caché (masque vide, pointeur « pas d'objet ») ;
//! - mémoire de chaque image : l'encodeur de mémoire reçoit le masque 1024² (sigmoïde × 20 − 10,
//!   ou binarisé pour l'image de départ) ; elle est arrondie en bfloat16 comme dans le prédicteur.
//!
//! Non repris : le bouchage des petits trous (`fill_hole_area`, opération CUDA que le prédicteur
//! saute lui-même sur processeur) et le suivi de plusieurs objets à la fois.

use super::resample::{Plane, bilinear, bilinear_antialias};
use super::runtime::{Input, Runtime, run, take};
use crate::frames::Failure;
use ort::session::Session;
use serde::Deserialize;
use std::collections::VecDeque;
use std::path::Path;

/// Côté de l'image d'entrée du modèle.
pub const IMAGE: usize = 1024;
/// Côté des masques du décodeur.
pub const LOW: usize = 256;
const FEAT: usize = 64;
const MEM_TOKENS: usize = 512;
const MEM_DIM: usize = 64;
const HIDDEN: usize = 256;
/// Images gardées en mémoire en plus de celle de départ.
const RECENT_MEMORIES: usize = 6;
/// Pointeurs d'objet gardés en plus de celui de départ.
const RECENT_POINTERS: usize = 15;
/// Valeur d'un masque quand l'objet est caché (`NO_OBJ_SCORE` de SAM 2).
const NO_OBJECT: f32 = -1024.0;
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];

/// Petites constantes du modèle (`edgetam.json`).
#[derive(Deserialize)]
struct Constants {
    maskmem_tpos_enc: Vec<Vec<f32>>,
    no_mem_embed: Vec<f32>,
    no_obj_ptr: Vec<f32>,
}

/// Les quatre graphes et les tables de RoPE.
pub struct EdgeTam {
    encoder: Session,
    mem_attn: Session,
    decoder: Session,
    mem_enc: Session,
    tpos: Vec<Vec<f32>>,
    no_mem_embed: Vec<f32>,
    no_obj_ptr: Vec<f32>,
    q_cos: Vec<f32>,
    q_sin: Vec<f32>,
    k_cos16: Vec<f32>,
    k_sin16: Vec<f32>,
}

/// Fichiers du modèle, relatifs au dossier des ressources.
pub const FILES: [&str; 5] = [
    "edgetam/edgetam_encoder.onnx",
    "edgetam/edgetam_mem_attn.onnx",
    "edgetam/edgetam_decoder.onnx",
    "edgetam/edgetam_mem_enc.onnx",
    "edgetam/edgetam.json",
];

/// Tous les fichiers du modèle sont-ils là ?
pub fn available(resources: &Path) -> bool {
    FILES.iter().all(|f| resources.join(f).is_file())
}

/// Tables cos / sin de la RoPE axiale de SAM 2 (`compute_axial_cis`) : `end_x × end_y` jetons,
/// `dim / 2` angles par jeton (moitié selon x, moitié selon y).
pub fn axial_rope(dim: usize, end_x: usize, end_y: usize) -> (Vec<f32>, Vec<f32>) {
    let quarter = dim / 4;
    let freqs: Vec<f32> = (0..quarter)
        .map(|i| 1.0 / 10000f32.powf((4 * i) as f32 / dim as f32))
        .collect();
    let mut cos = Vec::with_capacity(end_x * end_y * dim / 2);
    let mut sin = Vec::with_capacity(end_x * end_y * dim / 2);
    for t in 0..end_x * end_y {
        let (tx, ty) = ((t % end_x) as f32, (t / end_x) as f32);
        for axis in [tx, ty] {
            for f in &freqs {
                let angle = axis * f;
                cos.push(angle.cos());
                sin.push(angle.sin());
            }
        }
    }
    (cos, sin)
}

/// Arrondi au plus proche pair en bfloat16 (8 bits de mantisse), rendu en f32.
pub fn round_bf16(x: f32) -> f32 {
    if !x.is_finite() {
        return x;
    }
    let bits = x.to_bits();
    let rounded = bits.wrapping_add(0x7fff + ((bits >> 16) & 1));
    f32::from_bits(rounded & 0xffff_0000)
}

/// Image RGBA (`width × height`) → entrée du modèle `[3, 1024, 1024]`.
pub fn preprocess(rgba: &[u8], width: usize, height: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(3 * IMAGE * IMAGE);
    for c in 0..3 {
        let plane: Vec<f32> = rgba
            .as_chunks::<4>()
            .0
            .iter()
            .map(|px| f32::from(px[c]) / 255.0)
            .collect();
        let resized = bilinear(&Plane::new(width, height, plane), IMAGE, IMAGE);
        out.extend(resized.data.iter().map(|v| (v - MEAN[c]) / STD[c]));
    }
    out
}

/// Traits d'une image (sorties de l'encodeur).
struct Features {
    s0: Vec<f32>,
    s1: Vec<f32>,
    vision: Vec<f32>,
    vision_pos: Vec<f32>,
}

/// Sortie du décodeur pour une image.
struct Decoded {
    masks: Vec<f32>,
    ious: Vec<f32>,
    ptrs: Vec<f32>,
    score: f32,
}

/// Résultat d'une image : logits du masque (256²), IoU estimée, score d'objet (> 0 = visible).
#[derive(Clone, Debug)]
pub struct FrameMask {
    pub logits: Plane,
    pub iou: f32,
    pub score: f32,
}

impl FrameMask {
    pub fn visible(&self) -> bool {
        self.score > 0.0
    }
}

/// Mémoire d'un suivi en cours (un objet).
pub struct Track {
    cond_memory: Vec<f32>,
    cond_pointer: Vec<f32>,
    memories: VecDeque<Vec<f32>>,
    pointers: VecDeque<Vec<f32>>,
    memory_pos: Vec<f32>,
    /// Images vues depuis le départ (0 = image de départ).
    pub frames: usize,
}

const F32: fn(Vec<i64>, Vec<f32>) -> Input = Input::F32;

impl EdgeTam {
    pub fn load(runtime: &Runtime, resources: &Path) -> Result<EdgeTam, Failure> {
        if !available(resources) {
            return Err(super::runtime::missing("edgetam"));
        }
        let open = |i: usize| runtime.session(&resources.join(FILES[i]));
        let text = std::fs::read_to_string(resources.join(FILES[4]))
            .map_err(|e| Failure::new("io", e.to_string()))?;
        let c: Constants =
            serde_json::from_str(&text).map_err(|e| Failure::new("ml_model", e.to_string()))?;
        if c.maskmem_tpos_enc.len() != RECENT_MEMORIES + 1
            || c.no_mem_embed.len() != HIDDEN
            || c.no_obj_ptr.len() != HIDDEN
        {
            return Err(Failure::new("ml_model", "edgetam.json: unexpected sizes"));
        }
        let (q_cos, q_sin) = axial_rope(HIDDEN, FEAT, FEAT);
        let (k_cos16, k_sin16) = axial_rope(HIDDEN, 16, 16);
        Ok(EdgeTam {
            encoder: open(0)?,
            mem_attn: open(1)?,
            decoder: open(2)?,
            mem_enc: open(3)?,
            tpos: c.maskmem_tpos_enc,
            no_mem_embed: c.no_mem_embed,
            no_obj_ptr: c.no_obj_ptr,
            q_cos,
            q_sin,
            k_cos16,
            k_sin16,
        })
    }

    fn encode(&mut self, image: Vec<f32>) -> Result<Features, Failure> {
        let mut out = run(
            &mut self.encoder,
            vec![("image", F32(vec![1, 3, IMAGE as i64, IMAGE as i64], image))],
        )?;
        Ok(Features {
            s0: take(&mut out, "feat_s0")?.data,
            s1: take(&mut out, "feat_s1")?.data,
            vision: take(&mut out, "vision")?.data,
            vision_pos: take(&mut out, "vision_pos")?.data,
        })
    }

    /// Décodeur. `prompt` : points (repère 1024²) et étiquettes ; `mask` : masque 1024² d'invite.
    fn decode(
        &mut self,
        pix: Vec<f32>,
        f: &Features,
        prompt: Option<(Vec<f32>, Vec<i32>)>,
        mask: Option<Vec<f32>>,
    ) -> Result<Decoded, Failure> {
        // Sans invite, SAM 2 passe un point factice (étiquette −1).
        let (coords, labels) = prompt.unwrap_or((vec![0.0, 0.0], vec![-1]));
        let p = labels.len() as i64;
        let has = if mask.is_some() { 1.0 } else { 0.0 };
        let mask = mask.unwrap_or_else(|| vec![0.0; IMAGE * IMAGE]);
        let mut out = run(
            &mut self.decoder,
            vec![
                (
                    "pix",
                    F32(vec![1, HIDDEN as i64, FEAT as i64, FEAT as i64], pix),
                ),
                ("feat_s0", F32(vec![1, 32, 256, 256], f.s0.clone())),
                ("feat_s1", F32(vec![1, 64, 128, 128], f.s1.clone())),
                ("coords", F32(vec![1, p, 2], coords)),
                ("labels", Input::I32(vec![1, p], labels)),
                ("mask", F32(vec![1, 1, IMAGE as i64, IMAGE as i64], mask)),
                ("has_mask", F32(vec![1], vec![has])),
            ],
        )?;
        Ok(Decoded {
            masks: take(&mut out, "masks")?.data,
            ious: take(&mut out, "ious")?.data,
            ptrs: take(&mut out, "obj_ptrs")?.data,
            score: take(&mut out, "score")?
                .data
                .first()
                .copied()
                .unwrap_or(-1.0),
        })
    }

    /// Mémoire d'une image : `mask_for_mem` déjà mis à l'échelle (sigmoïde × 20 − 10).
    fn encode_memory(
        &mut self,
        f: &Features,
        mask_for_mem: Vec<f32>,
    ) -> Result<(Vec<f32>, Vec<f32>), Failure> {
        let mut out = run(
            &mut self.mem_enc,
            vec![
                (
                    "vision",
                    F32(
                        vec![1, HIDDEN as i64, FEAT as i64, FEAT as i64],
                        f.vision.clone(),
                    ),
                ),
                (
                    "mask_for_mem",
                    F32(vec![1, 1, IMAGE as i64, IMAGE as i64], mask_for_mem),
                ),
            ],
        )?;
        let memory: Vec<f32> = take(&mut out, "mem")?
            .data
            .into_iter()
            .map(round_bf16)
            .collect();
        let pos = take(&mut out, "mem_pos")?.data;
        if memory.len() != MEM_TOKENS * MEM_DIM || pos.len() != MEM_TOKENS * MEM_DIM {
            return Err(Failure::new("ml_model", "unexpected memory size"));
        }
        Ok((memory, pos))
    }

    /// Pointeur d'objet : celui du jeton choisi, ou « pas d'objet » si l'objet est caché.
    fn pointer(&self, d: &Decoded, token: usize, visible: bool) -> Vec<f32> {
        if visible {
            d.ptrs[token * HIDDEN..(token + 1) * HIDDEN].to_vec()
        } else {
            self.no_obj_ptr.clone()
        }
    }

    /// Départ depuis un masque 1024² (0 / 1) posé sur l'image `image` (déjà `preprocess`).
    pub fn start_with_mask(
        &mut self,
        image: Vec<f32>,
        mask: &[u8],
    ) -> Result<(Track, FrameMask), Failure> {
        let f = self.encode(image)?;
        let mask_f: Vec<f32> = mask.iter().map(|m| f32::from(*m)).collect();
        // `_use_mask_as_output` : le décodeur (sans mémoire) ne sert qu'au pointeur d'objet.
        let d = self.decode(f.vision.clone(), &f, None, Some(mask_f.clone()))?;
        let visible = mask.iter().any(|m| *m > 0);
        let pointer = self.pointer(&d, 0, visible);
        let high = Plane::new(
            IMAGE,
            IMAGE,
            mask_f.iter().map(|m| m * 20.0 - 10.0).collect(),
        );
        let low = bilinear_antialias(&high, LOW, LOW);
        // Mémoire : le masque bas (256²) remonté en 1024², binarisé (image d'interaction).
        let up = bilinear(&low, IMAGE, IMAGE);
        let for_mem = up
            .data
            .iter()
            .map(|v| if *v > 0.0 { 10.0 } else { -10.0 })
            .collect();
        let (memory, pos) = self.encode_memory(&f, for_mem)?;
        let frame = FrameMask {
            logits: low,
            iou: 1.0,
            score: if visible { 10.0 } else { -10.0 },
        };
        Ok((Track::new(memory, pointer, pos), frame))
    }

    /// Départ depuis une boîte `[x0, y0, x1, y1]` (repère 1024²) : le décodeur la segmente.
    pub fn start_with_box(
        &mut self,
        image: Vec<f32>,
        bbox: [f32; 4],
    ) -> Result<(Track, FrameMask), Failure> {
        let f = self.encode(image)?;
        let pix = self.add_no_memory(&f.vision);
        let prompt = (bbox.to_vec(), vec![2, 3]);
        let d = self.decode(pix, &f, Some(prompt), None)?;
        // Un seul masque demandé : le jeton 0, sauf s'il est instable (`dynamic_multimask`).
        let first = &d.masks[..LOW * LOW];
        let chosen = if stability(first) >= 0.98 {
            0
        } else {
            best_of_three(&d.ious)
        };
        let visible = d.score > 0.0;
        let pointer = self.pointer(&d, 0, visible);
        let low = self.mask_of(&d, chosen, visible);
        let up = bilinear(&low, IMAGE, IMAGE);
        let for_mem = up
            .data
            .iter()
            .map(|v| if *v > 0.0 { 10.0 } else { -10.0 })
            .collect();
        let (memory, pos) = self.encode_memory(&f, for_mem)?;
        let frame = FrameMask {
            logits: low,
            iou: d.ious[chosen],
            score: d.score,
        };
        Ok((Track::new(memory, pointer, pos), frame))
    }

    /// Image suivante du suivi.
    pub fn step(&mut self, track: &mut Track, image: Vec<f32>) -> Result<FrameMask, Failure> {
        let f = self.encode(image)?;
        let pix = self.attend(track, &f)?;
        let d = self.decode(pix, &f, None, None)?;
        let best = best_of_three(&d.ious);
        let visible = d.score > 0.0;
        let low = self.mask_of(&d, best, visible);
        let pointer = self.pointer(&d, best, visible);
        let up = bilinear(&low, IMAGE, IMAGE);
        let for_mem = up.data.iter().map(|v| sigmoid(*v) * 20.0 - 10.0).collect();
        let (memory, _) = self.encode_memory(&f, for_mem)?;
        track.push(memory, pointer);
        Ok(FrameMask {
            logits: low,
            iou: d.ious[best],
            score: d.score,
        })
    }

    fn mask_of(&self, d: &Decoded, index: usize, visible: bool) -> Plane {
        let data = if visible {
            d.masks[index * LOW * LOW..(index + 1) * LOW * LOW].to_vec()
        } else {
            vec![NO_OBJECT; LOW * LOW]
        };
        Plane::new(LOW, LOW, data)
    }

    /// Traits de l'image de départ : le plongement « pas de mémoire » ajouté à chaque canal.
    fn add_no_memory(&self, vision: &[f32]) -> Vec<f32> {
        let area = FEAT * FEAT;
        vision
            .iter()
            .enumerate()
            .map(|(i, v)| v + self.no_mem_embed[i / area])
            .collect()
    }

    /// Attention mémoire : traits de l'image conditionnés par la mémoire du suivi.
    fn attend(&mut self, track: &Track, f: &Features) -> Result<Vec<f32>, Failure> {
        let bank = track.bank(&self.tpos, &self.k_cos16, &self.k_sin16);
        let n = bank.tokens as i64;
        let side = vec![1, HIDDEN as i64, FEAT as i64, FEAT as i64];
        let mut out = run(
            &mut self.mem_attn,
            vec![
                ("vision", F32(side.clone(), f.vision.clone())),
                ("vision_pos", F32(side, f.vision_pos.clone())),
                ("memory", F32(vec![1, n, MEM_DIM as i64], bank.memory)),
                (
                    "memory_pos",
                    F32(vec![1, n, MEM_DIM as i64], bank.memory_pos),
                ),
                ("q_cos", F32(vec![4096, 128], self.q_cos.clone())),
                ("q_sin", F32(vec![4096, 128], self.q_sin.clone())),
                ("k_cos", F32(vec![n, 128], bank.k_cos)),
                ("k_sin", F32(vec![n, 128], bank.k_sin)),
            ],
        )?;
        Ok(take(&mut out, "pix")?.data)
    }
}

/// Mémoire assemblée pour l'attention : jetons, positions et tables de RoPE des clés.
pub struct Bank {
    pub tokens: usize,
    pub memory: Vec<f32>,
    pub memory_pos: Vec<f32>,
    pub k_cos: Vec<f32>,
    pub k_sin: Vec<f32>,
}

impl Track {
    fn new(memory: Vec<f32>, pointer: Vec<f32>, memory_pos: Vec<f32>) -> Track {
        Track {
            cond_memory: memory,
            cond_pointer: pointer,
            memories: VecDeque::new(),
            pointers: VecDeque::new(),
            memory_pos,
            frames: 1,
        }
    }

    fn push(&mut self, memory: Vec<f32>, pointer: Vec<f32>) {
        self.memories.push_back(memory);
        if self.memories.len() > RECENT_MEMORIES {
            self.memories.pop_front();
        }
        self.pointers.push_back(pointer);
        if self.pointers.len() > RECENT_POINTERS {
            self.pointers.pop_front();
        }
        self.frames += 1;
    }

    /// Ordre de `_prepare_memory_conditioned_features` : image de départ (position temporelle 6),
    /// puis les images récentes de la plus ancienne (distance 6 → position 5) à la dernière
    /// (distance 1 → position 0) ; puis les pointeurs : départ, puis du plus récent au plus
    /// ancien, chacun coupé en 4 jetons de 64, sans position. Dans chaque image, les 256 premiers
    /// jetons (latents 1D du percepteur) n'ont pas de RoPE, les 256 suivants (grille 16 × 16) oui.
    pub fn bank(&self, tpos: &[Vec<f32>], k_cos16: &[f32], k_sin16: &[f32]) -> Bank {
        let mut b = Bank {
            tokens: 0,
            memory: Vec::new(),
            memory_pos: Vec::new(),
            k_cos: Vec::new(),
            k_sin: Vec::new(),
        };
        let count = self.memories.len();
        let frames = std::iter::once((&self.cond_memory, RECENT_MEMORIES)).chain(
            self.memories
                .iter()
                .enumerate()
                // La i-ième (0 = la plus ancienne) est à `count − i` images : position `count − i − 1`.
                .map(|(i, m)| (m, count - i - 1)),
        );
        for (memory, t) in frames {
            b.memory.extend_from_slice(memory);
            for token in 0..MEM_TOKENS {
                for c in 0..MEM_DIM {
                    b.memory_pos
                        .push(self.memory_pos[token * MEM_DIM + c] + tpos[t][c]);
                }
            }
            b.k_cos.extend(std::iter::repeat_n(1.0, 256 * 128));
            b.k_sin.extend(std::iter::repeat_n(0.0, 256 * 128));
            b.k_cos.extend_from_slice(k_cos16);
            b.k_sin.extend_from_slice(k_sin16);
            b.tokens += MEM_TOKENS;
        }
        let pointers = std::iter::once(&self.cond_pointer).chain(self.pointers.iter().rev());
        for pointer in pointers {
            b.memory.extend_from_slice(pointer);
            b.memory_pos.extend(std::iter::repeat_n(0.0, HIDDEN));
            b.k_cos.extend(std::iter::repeat_n(1.0, 4 * 128));
            b.k_sin.extend(std::iter::repeat_n(0.0, 4 * 128));
            b.tokens += HIDDEN / MEM_DIM;
        }
        b
    }
}

fn sigmoid(x: f32) -> f32 {
    1.0 / (1.0 + (-x).exp())
}

/// Le meilleur des masques 1 à 3 selon l'IoU estimée.
fn best_of_three(ious: &[f32]) -> usize {
    (1..4)
        .max_by(|&a, &b| ious[a].total_cmp(&ious[b]).then(b.cmp(&a)))
        .unwrap_or(1)
}

/// Stabilité d'un masque (`_get_stability_scores`) : aire au-dessus de +0,05 / aire au-dessus de −0,05.
fn stability(logits: &[f32]) -> f32 {
    let inner = logits.iter().filter(|v| **v > 0.05).count();
    let outer = logits.iter().filter(|v| **v > -0.05).count();
    if outer == 0 {
        1.0
    } else {
        inner as f32 / outer as f32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bfloat16_rounding_keeps_eight_bits_of_mantissa_to_nearest_even() {
        assert_eq!(round_bf16(1.0), 1.0);
        // 1 + 2⁻⁸ est à mi-chemin entre 1 et 1 + 2⁻⁷ : pair = 1.
        assert_eq!(round_bf16(1.0 + 1.0 / 256.0), 1.0);
        assert_eq!(round_bf16(1.0 + 3.0 / 256.0), 1.0 + 4.0 / 256.0);
        assert_eq!(round_bf16(-2.5), -2.5);
    }

    #[test]
    fn the_axial_rope_tables_follow_x_then_y() {
        let (cos, sin) = axial_rope(8, 3, 2);
        // 2 fréquences (1 et 10000^-0.5) pour x puis pour y ; jeton 4 = (x 1, y 1).
        assert_eq!(cos.len(), 6 * 4);
        assert!((sin[4 * 4] - 1f32.sin()).abs() < 1e-6);
        assert!((sin[4 * 4 + 2] - 1f32.sin()).abs() < 1e-6);
        assert!((cos[0] - 1.0).abs() < 1e-6);
    }

    #[test]
    fn the_memory_bank_puts_the_start_first_and_recent_frames_from_oldest() {
        let mut track = Track::new(
            vec![1.0; MEM_TOKENS * MEM_DIM],
            vec![10.0; HIDDEN],
            vec![0.0; MEM_TOKENS * MEM_DIM],
        );
        for k in 0..8 {
            track.push(
                vec![2.0 + k as f32; MEM_TOKENS * MEM_DIM],
                vec![20.0 + k as f32; HIDDEN],
            );
        }
        let tpos: Vec<Vec<f32>> = (0..7).map(|t| vec![t as f32 * 100.0; MEM_DIM]).collect();
        let (c16, s16) = axial_rope(HIDDEN, 16, 16);
        let bank = track.bank(&tpos, &c16, &s16);
        // 1 + 6 images, 1 + 8 pointeurs (moins de 15 vus).
        assert_eq!(bank.tokens, 7 * 512 + 9 * 4);
        let frame = |i: usize| bank.memory[i * 512 * 64];
        assert_eq!(frame(0), 1.0);
        // Les 6 dernières des 8 images poussées (k = 2..7), de la plus ancienne à la dernière.
        assert_eq!(
            (1..7).map(frame).collect::<Vec<_>>(),
            vec![4.0, 5.0, 6.0, 7.0, 8.0, 9.0]
        );
        let pos = |i: usize| bank.memory_pos[i * 512 * 64];
        assert_eq!(
            (0..7).map(pos).collect::<Vec<_>>(),
            vec![600.0, 500.0, 400.0, 300.0, 200.0, 100.0, 0.0]
        );
        // Pointeurs : départ, puis le plus récent d'abord.
        let ptr = |i: usize| bank.memory[7 * 512 * 64 + i * 256];
        assert_eq!((0..3).map(ptr).collect::<Vec<_>>(), vec![10.0, 27.0, 26.0]);
        // RoPE : les latents 1D et les pointeurs ne tournent pas.
        assert_eq!(bank.k_cos[0], 1.0);
        assert_eq!(bank.k_sin[256 * 128 + 1], s16[1]);
        assert!(bank.k_sin[7 * 512 * 128..].iter().all(|s| *s == 0.0));
    }

    #[test]
    fn the_best_mask_is_chosen_among_the_three_multimask_outputs() {
        assert_eq!(best_of_three(&[0.99, 0.2, 0.9, 0.5]), 2);
    }

    #[test]
    fn a_crisp_mask_is_stable() {
        assert_eq!(stability(&[5.0, -5.0, 5.0]), 1.0);
        assert!(stability(&[5.0, 0.0, 0.0, -5.0]) < 0.98);
    }
}
