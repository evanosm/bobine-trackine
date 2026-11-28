// Ce qu'une analyse de points demande à Bobine (fonctions pures, testées) : la taille et la
// cadence des images, l'intervalle du média à lire selon le sens et le nombre d'images.
import { MAX_ANALYSIS_FPS } from "./stabilize";
import type { Direction } from "./trackMessages";

/**
 * Largeurs d'analyse essayées, de la plus fine à la plus légère. 960 px mesure un peu mieux que
 * 640 sur le banc (`docs/qualite.md`) ; 640 sert quand le lot serait trop lourd.
 */
export const TRACK_WIDTHS = [960, 640] as const;
/** Volume d'un lot : sous les 512 Mo de Bobine, avec de la marge. */
export const TRACK_BUDGET = 480 * 1024 * 1024;

type Size = { width: number; height: number };

/** Taille des images d'un lot dont la boîte fait `box` × `box` (proportions gardées, jamais agrandie). */
export function frameSize(source: Size, box: number): Size {
  const k = Math.min(1, box / source.width, box / source.height);
  return { width: Math.round(source.width * k), height: Math.round(source.height * k) };
}

/**
 * Taille de boîte et cadence d'une analyse de `seconds` secondes : la plus grande largeur dont le
 * lot tient dans le budget à la cadence de la séquence (30 im./s au plus) ; sinon 640 px et une
 * cadence plus basse.
 */
export function trackPlan(
  source: Size,
  seconds: number,
  sequenceFps: number,
): { box: number; fps: number } {
  const rate = Math.min(MAX_ANALYSIS_FPS, Math.ceil(sequenceFps > 0 ? sequenceFps : 30));
  const count = Math.ceil(Math.max(seconds, 0) * rate) + 1;
  for (const box of TRACK_WIDTHS) {
    const f = frameSize(source, box);
    if (count * f.width * f.height <= TRACK_BUDGET) return { box, fps: rate };
  }
  const light = frameSize(source, 640);
  const most = Math.floor(TRACK_BUDGET / (light.width * light.height));
  const fps = Math.max(1, Math.min(rate, Math.floor(most / Math.max(seconds, 0.001))));
  return { box: 640, fps };
}

/** Instant ramené sur la grille des images du média. */
export function snapTime(t: number, mediaFps: number): number {
  if (!(mediaFps > 0)) return t;
  return Math.round(t * mediaFps) / mediaFps;
}

/**
 * Intervalle du média (secondes, fin exclue) à lire pour analyser depuis `from` : en avant,
 * de `from` à la fin du clip (ou `steps` images) ; en arrière, du début du clip (ou `steps`
 * images avant) jusqu'à `from` compris, calé pour qu'une image tombe pile sur `from`.
 * `null` s'il n'y a rien à analyser dans ce sens.
 */
export function lotRange(
  direction: Direction,
  steps: number | null,
  from: number,
  clip: { start: number; end: number },
  fps: number,
): { from: number; to: number } | null {
  const frame = 1 / fps;
  if (direction === "forward") {
    const to = steps === null ? clip.end : Math.min(clip.end, from + (steps + 0.5) * frame);
    return to - from > frame * 0.75 ? { from, to } : null;
  }
  const available = Math.floor((from - clip.start) * fps + 1e-6);
  const n = steps === null ? available : Math.min(steps, available);
  if (n < 1) return null;
  return { from: from - n * frame, to: from + 0.5 * frame };
}
