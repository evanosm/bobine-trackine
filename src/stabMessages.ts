// Messages du stabilisateur entre le panneau et la logique (fonctions pures, testées). Le panneau
// demande les points suivis à l'image affichée et le résumé du réglage en cours, en retire ou les
// remet ; la logique garde l'analyse et les points retirés, et répond par `stab-state`.
import type { Options } from "./options";

/** Un point suivi à l'image affichée : place dans l'image (0 à 1) et accord avec le décor. */
export type StabPoint = { id: number; x: number; y: number; agrees: boolean };

/** Ce que donnent les réglages en cours, sans relancer l'analyse (`stab_solve`). */
export type StabSummary = {
  keyframes: boolean;
  zoom: number;
  zoom_capped: boolean;
  /** Part de l'image perdue au recadrage (0 à 1). */
  cropped: number;
  /** Part moyenne de la sortie restée sans image (0 à 1). */
  uncovered: number;
  /** Vitesse de lecture estimée de l'obturateur roulant (en images, 0 à 2). */
  readout: number;
};

export type StabState = {
  type: "stab-state";
  clip: string;
  analyzed: boolean;
  points: StabPoint[];
  removed: number[];
  summary: StabSummary | null;
};

export type StabMessage =
  /** Points à l'instant `time` (temps du média) et résumé pour ces réglages. */
  | { type: "stab-look"; clip: string; time: number; options: Options }
  /** Analyser seulement (pour choisir les points avant de stabiliser). */
  | { type: "stab-analyze"; clip: string; time: number; options: Options }
  | { type: "stab-remove"; clip: string; ids: number[]; time: number; options: Options }
  | { type: "stab-restore"; clip: string; time: number; options: Options }
  | StabState;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function asPoint(value: unknown): StabPoint | null {
  if (typeof value !== "object" || value === null) return null;
  const p = value as Record<string, unknown>;
  return Number.isInteger(p.id) && finite(p.x) && finite(p.y) && typeof p.agrees === "boolean"
    ? { id: p.id as number, x: p.x, y: p.y, agrees: p.agrees }
    : null;
}

function asSummary(value: unknown): StabSummary | null {
  if (typeof value !== "object" || value === null) return null;
  const s = value as Record<string, unknown>;
  if (
    typeof s.keyframes !== "boolean" ||
    typeof s.zoom_capped !== "boolean" ||
    !finite(s.zoom) ||
    !finite(s.cropped) ||
    !finite(s.uncovered) ||
    !finite(s.readout)
  ) {
    return null;
  }
  return {
    keyframes: s.keyframes,
    zoom: s.zoom,
    zoom_capped: s.zoom_capped,
    cropped: s.cropped,
    uncovered: s.uncovered,
    readout: s.readout,
  };
}

const ids = (v: unknown): number[] | null =>
  Array.isArray(v) && v.length <= 20_000 && v.every((i) => Number.isInteger(i) && i >= 0)
    ? (v as number[])
    : null;

/**
 * Message du stabilisateur bien formé, sinon `null`. `asOptions` vérifie les réglages (celui de
 * `options.ts`, passé ici pour ne pas dépendre de l'ordre des modules).
 */
export function asStabMessage(
  data: unknown,
  asOptions: (value: unknown) => Options | null,
): StabMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (typeof m.clip !== "string") return null;
  if (m.type === "stab-state") {
    const points = Array.isArray(m.points) ? m.points.map(asPoint) : null;
    const removed = ids(m.removed);
    if (typeof m.analyzed !== "boolean" || !points || points.includes(null) || !removed) {
      return null;
    }
    return {
      type: "stab-state",
      clip: m.clip,
      analyzed: m.analyzed,
      points: points.filter((p) => p !== null),
      removed,
      summary: asSummary(m.summary),
    };
  }
  const options = asOptions(m.options);
  if (!options || !finite(m.time)) return null;
  const base = { clip: m.clip, time: m.time, options };
  if (m.type === "stab-look") return { type: "stab-look", ...base };
  if (m.type === "stab-analyze") return { type: "stab-analyze", ...base };
  if (m.type === "stab-restore") return { type: "stab-restore", ...base };
  if (m.type === "stab-remove") {
    const list = ids(m.ids);
    return list ? { type: "stab-remove", ...base, ids: list } : null;
  }
  return null;
}

/** Les points dans le polygone `lasso` (même repère que les points : 0 à 1). */
export function pointsInLasso(points: StabPoint[], lasso: { x: number; y: number }[]): number[] {
  if (lasso.length < 3) return [];
  const inside = (p: StabPoint) => {
    // Règle du rayon horizontal : un point est dedans s'il croise un nombre impair de côtés.
    let hit = false;
    for (let i = 0, j = lasso.length - 1; i < lasso.length; j = i++) {
      const a = lasso[i];
      const b = lasso[j];
      if (!a || !b) continue;
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
        hit = !hit;
      }
    }
    return hit;
  };
  return points.filter(inside).map((p) => p.id);
}
