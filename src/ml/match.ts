// Correspondances XFeat (`ml_match`, docs/ia.md § 8) : retrouver une surface après une occultation
// ou un grand mouvement, amorcer la caméra. Le programme natif rend des correspondances au pixel
// près (repère du moteur classique) ; l'affinage sous-pixel reste au suivi classique.
import { native } from "../tools/job";

/** Une correspondance : position dans l'image `a`, dans l'image `b`, similarité (0 à 1). */
export type AiMatch = [xa: number, ya: number, xb: number, yb: number, similarity: number];

export type AiMatchPair = {
  a: number;
  b: number;
  /** Instants des deux images (secondes du média). */
  ta: number;
  tb: number;
  matches: AiMatch[];
  /** Avec `within` : homographie a → b (3 × 3 par lignes) et correspondances cohérentes. */
  homography?: number[];
  inliers?: number;
};

export type AiMatchRequest = {
  /** En-tête d'un lot GRIS de `media.frames` (le même que le moteur classique). */
  frames: string;
  /** Indices d'images du lot, 64 paires au plus. */
  pairs: [number, number][];
  /** Points par image (2048 par défaut, 16 à 8192). */
  top_k?: number;
  /** Similarité minimale (0,82 par défaut). */
  min_cossim?: number;
  /** Tracé dans l'image `a` : seuls ses points comptent, et une homographie est estimée. */
  within?: { x: number; y: number }[];
};

export async function aiMatch(request: AiMatchRequest): Promise<AiMatchPair[]> {
  const result = await native<{ pairs: AiMatchPair[] }>("ml_match", request);
  return result.pairs;
}
