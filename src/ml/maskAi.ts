// « Masque (IA) » (fonctions pures, testées) : le tracé d'un masque suivi par EdgeTAM dans le
// programme natif (`ml_mask_track`, docs/ia.md), ramené dans le repère du calque, puis en images
// clés du tracé. Le moteur classique (`maskTrack.ts`) déplace le tracé de l'utilisateur ; l'IA,
// elle, redessine le contour de l'objet à chaque image : un tracé de `points` sommets, le même
// nombre à chaque image (Bobine l'exige d'une image clé à l'autre).
import type { BezierPoint, Mask, PluginCommand, Vec2 } from "@bobine/plugin-sdk";
import {
  applyH,
  type ClipTiming,
  type Frame,
  flatten,
  layerToLot,
  localAt,
  lotToLayer,
  MAX_COMMANDS,
  transformPath,
} from "../maskTrack";
import { type AiAvailability, type AiFeature, isAvailability } from "./resources";

/** Sommet rendu par le programme natif : pixels du lot, origine au coin, poignées relatives. */
export type AiPathPoint = { x: number; y: number; ix: number; iy: number; ox: number; oy: number };

/** État d'une image : départ (`set`), sûre, douteuse, ou objet perdu (caché, sorti). */
export type AiState = "set" | "reliable" | "doubtful" | "lost";

export type AiMaskFrame = {
  /** Instant de l'image (secondes du média). */
  t: number;
  /** `null` quand l'objet est perdu. */
  path: AiPathPoint[] | null;
  /** Part de l'image couverte par l'objet (0 à 1). */
  area: number;
  /** IoU estimée par le modèle (0 à 1) et score d'objet (> 0 = visible). */
  iou: number;
  score: number;
  confidence: number;
  state: AiState;
};

/** Réponse de `ml_mask_track`. */
export type AiMaskResult = {
  session: string;
  /** La mémoire du suivi précédent a été reprise (sinon, nouveau départ depuis `outline`). */
  resumed: boolean;
  width: number;
  height: number;
  points: number;
  frames: AiMaskFrame[];
};

/** Réponse de `ml_status` : ce qui est déjà sur la machine. */
export type AiStatus = {
  resources: "bobine" | "work";
  runtime: boolean;
  models: { edgetam: boolean; xfeat?: boolean };
};

/** Sommets du tracé par défaut : 32 suivent un corps (IoU ~0,98 avec le masque), 64 les détails. */
export const AI_POINTS = 32;
export const AI_POINTS_MIN = 4;
export const AI_POINTS_MAX = 128;
/** Images par appel natif : ~30 s de calcul sur le processeur, réponse sous 1 Mo. */
export const AI_LOT = 48;
/** Cadence d'analyse par défaut : les images clés sont linéaires entre deux images analysées. */
export const AI_FPS = 12;

export function isAiStatus(value: unknown): value is AiStatus {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  const models = v.models as Record<string, unknown> | undefined;
  return typeof v.runtime === "boolean" && typeof models?.edgetam === "boolean";
}

/** Tout est là pour « Masque (IA) » ? */
export const aiReady = (s: AiStatus): boolean => s.runtime && s.models.edgetam;

/** Le tracé de Bobine (repère du calque) aplati en polygone dans le repère du lot. */
export function aiOutline(points: BezierPoint[], frame: Frame): Vec2[] {
  const toLot = layerToLot(frame);
  return flatten(points).map((p) => applyH(toLot, p));
}

/** Un tracé rendu par le programme natif, dans le repère du calque. */
export function aiPathToLayer(path: AiPathPoint[], frame: Frame): BezierPoint[] {
  const lot: BezierPoint[] = path.map((p) => ({
    position: { x: p.x, y: p.y },
    in_handle: { x: p.ix, y: p.iy },
    out_handle: { x: p.ox, y: p.oy },
  }));
  return transformPath(lot, lotToLayer(frame));
}

/** Images d'un suivi (plusieurs lots), une par instant : la dernière reçue gagne. */
export function mergeAiFrames(
  a: AiMaskFrame[],
  b: AiMaskFrame[],
  tolerance: number,
): AiMaskFrame[] {
  const out = a.filter((f) => !b.some((g) => Math.abs(g.t - f.t) <= tolerance));
  return [...out, ...b].sort((x, y) => x.t - y.t);
}

/** Les images clés : instants du clip (flicks) et tracés du calque, images perdues sautées. */
export function aiKeys(
  frames: AiMaskFrame[],
  frame: Frame,
  timing: ClipTiming,
): { time: number; path: BezierPoint[] }[] {
  const byTime = new Map<number, BezierPoint[]>();
  for (const f of frames) {
    if (!f.path) continue;
    const local = localAt(timing, f.t);
    if (local === null) continue;
    byTime.set(local, aiPathToLayer(f.path, frame));
  }
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([time, path]) => ({ time, path }));
}

/**
 * Les commandes : le tracé est REMPLACÉ en entier (un `SetMaskPath` sans instant efface son
 * animation, puis une image clé linéaire par image gardée), en une étape d'historique. Au-delà du
 * plafond de commandes d'une transaction, une image sur `stride` est gardée (la dernière toujours).
 */
export function aiMaskCommands(
  clip: string,
  mask: Mask,
  keys: { time: number; path: BezierPoint[] }[],
): { commands: PluginCommand[]; keys: number; stride: number } | null {
  const first = keys[0];
  if (!first) return null;
  const room = MAX_COMMANDS - 1;
  const stride = Math.max(1, Math.ceil(keys.length / room));
  const chosen = keys.filter((_, i) => i % stride === 0 || i === keys.length - 1);
  const reset: PluginCommand = {
    type: "SetMaskPath",
    clip,
    mask: mask.id,
    path: { closed: true, points: first.path },
    time: null,
  };
  const set: PluginCommand[] = chosen.map((k) => ({
    type: "SetMaskPath",
    clip,
    mask: mask.id,
    path: { closed: true, points: k.path },
    time: k.time,
    easing: { type: "linear" },
  }));
  return { commands: [reset, ...set], keys: chosen.length, stride };
}

// ── Messages entre le panneau et la logique ──────────────────────────────────────────────────

/**
 * - `mask-ai-check` (panneau → logique) : la logique répond par `mask-ai-status` (`status`, `null`
 *   si le programme natif ne répond pas ; `availability` : ce que l'espace peut dire de chaque usage
 *   de l'IA, `src/ml/resources.ts`). Elle le renvoie aussi pendant et après un téléchargement.
 * - `ai-fetch` (panneau → logique, sur un geste de l'utilisateur) : télécharger les fichiers d'un
 *   usage par Bobine (accord demandé par Bobine) ; erreur dite par une notification.
 * - `mask-ai-run` : suivre le masque `mask` du clip `clip` par l'IA, de `from` à `to` (secondes du
 *   média ; fin du clip si absent), `points` sommets, `fps` images analysées par seconde.
 * - `mask-ai-done` (logique → panneau) : fin d'un suivi (`frames` analysées, `lost` perdues,
 *   `applied` si l'utilisateur a appliqué la proposition).
 */
export type MaskAiMessage =
  | { type: "mask-ai-check" }
  | {
      type: "mask-ai-status";
      status: AiStatus | null;
      availability: Record<AiFeature, AiAvailability> | null;
    }
  | { type: "ai-fetch"; feature: AiFeature }
  | {
      type: "mask-ai-run";
      clip: string;
      mask: string;
      from: number;
      to?: number | null;
      points?: number;
      fps?: number;
    }
  | {
      type: "mask-ai-done";
      clip: string;
      mask: string;
      frames: number;
      lost: number;
      applied: boolean;
    };

export function asMaskAiMessage(data: unknown): MaskAiMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "mask-ai-check") return { type: "mask-ai-check" };
  if (m.type === "mask-ai-status") {
    const a = m.availability as Record<string, unknown> | null | undefined;
    const availability =
      a && isAvailability(a.mask) && isAvailability(a.match)
        ? { mask: a.mask, match: a.match }
        : null;
    return {
      type: "mask-ai-status",
      status: isAiStatus(m.status) ? m.status : null,
      availability,
    };
  }
  if (m.type === "ai-fetch") {
    return m.feature === "mask" || m.feature === "match"
      ? { type: "ai-fetch", feature: m.feature }
      : null;
  }
  if (typeof m.clip !== "string" || typeof m.mask !== "string") return null;
  if (m.type === "mask-ai-run" && typeof m.from === "number" && Number.isFinite(m.from)) {
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const to = num(m.to);
    const points = num(m.points);
    const fps = num(m.fps);
    return {
      type: "mask-ai-run",
      clip: m.clip,
      mask: m.mask,
      from: m.from,
      ...(to !== undefined ? { to } : {}),
      ...(points !== undefined
        ? { points: Math.round(Math.min(Math.max(points, AI_POINTS_MIN), AI_POINTS_MAX)) }
        : {}),
      ...(fps !== undefined ? { fps: Math.min(Math.max(fps, 1), 30) } : {}),
    };
  }
  if (m.type === "mask-ai-done") {
    return {
      type: "mask-ai-done",
      clip: m.clip,
      mask: m.mask,
      frames: typeof m.frames === "number" ? m.frames : 0,
      lost: typeof m.lost === "number" ? m.lost : 0,
      applied: m.applied === true,
    };
  }
  return null;
}
