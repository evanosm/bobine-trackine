// Messages du suivi de points entre le panneau et la logique (fonctions pures, testées). Le
// panneau pose et change les points ; la logique garde le suivi, lance l'analyse et applique les
// sorties, puis renvoie la vue du suivi (`track`) à tous les panneaux.
import { AXES, type Axes } from "./pointOutputs";
import {
  asOptions,
  asShape,
  asTrackView,
  type PointShape,
  type TrackOptions,
  type TrackView,
} from "./points";

export type Direction = "forward" | "backward";

/** Où va le suivi : le clip lui-même, un autre clip, des objets nuls, les coins d'un clip. */
export type TrackOutput =
  | { kind: "stabilize" }
  | { kind: "transform"; target: string; axes: Axes; rotation: boolean; scale: boolean }
  | { kind: "raw" }
  | { kind: "corners"; target: string };

export type OutputKind = TrackOutput["kind"];
export const OUTPUT_KINDS: OutputKind[] = ["stabilize", "transform", "raw", "corners"];

/**
 * Sorties possibles d'après le nombre de points et ce que Bobine sait faire : les coins
 * demandent 3 points ou plus et l'effet `corner_pin`, l'objet nul Bobine 0.5.
 */
export function outputKinds(
  points: number,
  can: { nulls: boolean; cornerPin: boolean },
): OutputKind[] {
  if (points === 0) return [];
  return OUTPUT_KINDS.filter(
    (k) => (k !== "raw" || can.nulls) && (k !== "corners" || (can.cornerPin && points >= 3)),
  );
}

export type TrackMessage =
  | { type: "track-open"; clip: string }
  | { type: "track-shapes"; clip: string; points: PointShape[]; options: TrackOptions }
  | { type: "track-set"; clip: string; point: string; t: number; x: number; y: number }
  | { type: "track-run"; clip: string; direction: Direction; steps: number | null; from: number }
  | { type: "track-apply"; clip: string; output: TrackOutput }
  | { type: "track"; view: TrackView };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function asOutput(value: unknown): TrackOutput | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  if (o.kind === "stabilize" || o.kind === "raw") return { kind: o.kind };
  if (o.kind === "corners" && typeof o.target === "string") {
    return { kind: "corners", target: o.target };
  }
  if (
    o.kind === "transform" &&
    typeof o.target === "string" &&
    AXES.includes(o.axes as Axes) &&
    typeof o.rotation === "boolean" &&
    typeof o.scale === "boolean"
  ) {
    return {
      kind: "transform",
      target: o.target,
      axes: o.axes as Axes,
      rotation: o.rotation,
      scale: o.scale,
    };
  }
  return null;
}

/** Un message du suivi de points, s'il a la forme attendue (le reste est ignoré). */
export function asTrackMessage(data: unknown): TrackMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "track") {
    const view = asTrackView(m.view);
    return view ? { type: "track", view } : null;
  }
  if (typeof m.clip !== "string") return null;
  const clip = m.clip;
  switch (m.type) {
    case "track-open":
      return { type: "track-open", clip };
    case "track-shapes": {
      const options = asOptions(m.options);
      if (!options || !Array.isArray(m.points)) return null;
      const points = m.points.map(asShape);
      if (points.some((p) => p === null)) return null;
      return { type: "track-shapes", clip, points: points as PointShape[], options };
    }
    case "track-set":
      if (typeof m.point !== "string" || !finite(m.t) || !finite(m.x) || !finite(m.y)) return null;
      return { type: "track-set", clip, point: m.point, t: m.t, x: m.x, y: m.y };
    case "track-run": {
      const direction = m.direction === "backward" ? "backward" : "forward";
      if (m.direction !== direction || !finite(m.from)) return null;
      const steps = m.steps === null ? null : finite(m.steps) && m.steps >= 1 ? m.steps : -1;
      if (steps === -1) return null;
      return { type: "track-run", clip, direction, steps, from: m.from };
    }
    case "track-apply": {
      const output = asOutput(m.output);
      return output ? { type: "track-apply", clip, output } : null;
    }
    default:
      return null;
  }
}
