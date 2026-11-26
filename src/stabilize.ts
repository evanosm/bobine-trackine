// « Stabiliser le plan » (fonctions pures, testées) : les corrections du programme natif, en
// pixels des images analysées, deviennent des images clés de position, rotation et échelle du
// clip, qui annulent le tremblement.
import { type Clip, flicks, type PluginCommand, type Vec2 } from "@bobine/plugin-sdk";
import { keyframeCommands, type Sample, simplifyNumber, simplifyVec, TOLERANCE } from "./keyframes";
import { motionAt } from "./model";

/** Correction d'une image : `p' = scale · R(rotation) · p + (dx, dy)`, origine au centre. */
export type Correction = { t: number; dx: number; dy: number; rotation: number; scale: number };

export type StabilizeResult = {
  width: number;
  height: number;
  zoom: number;
  needed_zoom: number;
  zoom_capped: boolean;
  unreliable: number;
  corrections: Correction[];
};

/** Images par seconde de l'analyse : 15, moins pour un long clip (3 000 images au plus). */
export function analysisFps(durationSeconds: number): number {
  return Math.max(1, Math.min(15, Math.floor(3000 / Math.max(durationSeconds, 0.001))));
}

/**
 * Commandes qui stabilisent `clip` : pour chaque image analysée, la transformation du clip est
 * composée avec la correction. `source` = taille du média, `fit` = son ajustement au cadre.
 *
 * Le calque est dessiné par `seq = P + fit·a + R(rot)·k·(src − a)` (k = fit × échelle, a = ancre).
 * Corriger la source (`src' = s·R(θ)·src + d`) revient à : échelle × s, rotation + θ et
 * `P' = P + R(rot)·k·(d − a) + R(rot + θ)·k·s·a`.
 */
export function stabilizeCommands(
  clip: Clip,
  result: StabilizeResult,
  source: { width: number; height: number },
  fit: number,
): PluginCommand[] {
  // Pixels d'analyse → pixels de la source.
  const toSource = source.width / result.width;
  const base = motionAt(clip, 0);
  const k = fit * base.scale;
  const rotate = (v: Vec2, degrees: number): Vec2 => {
    const r = (degrees * Math.PI) / 180;
    return {
      x: Math.cos(r) * v.x - Math.sin(r) * v.y,
      y: Math.sin(r) * v.x + Math.cos(r) * v.y,
    };
  };
  const position: Sample<Vec2>[] = [];
  const rotation: Sample<number>[] = [];
  const scale: Sample<number>[] = [];
  for (const c of result.corrections) {
    const time = Math.min(Math.max(flicks(c.t), 0), clip.duration);
    const theta = (c.rotation * 180) / Math.PI;
    const d = { x: c.dx * toSource, y: c.dy * toSource };
    const a = base.anchor;
    const moved = rotate({ x: k * (d.x - a.x), y: k * (d.y - a.y) }, base.rotation);
    const pivot = rotate({ x: k * c.scale * a.x, y: k * c.scale * a.y }, base.rotation + theta);
    position.push({
      time,
      value: {
        x: base.position.x + moved.x + pivot.x,
        y: base.position.y + moved.y + pivot.y,
      },
    });
    rotation.push({ time, value: base.rotation + theta });
    scale.push({ time, value: base.scale * c.scale });
  }
  return keyframeCommands(clip.id, [
    { prop: "position", samples: simplifyVec(dedupe(position), TOLERANCE.position) },
    { prop: "rotation", samples: simplifyNumber(dedupe(rotation), TOLERANCE.rotation) },
    { prop: "scale", samples: simplifyNumber(dedupe(scale), TOLERANCE.scale) },
  ]);
}

/** Une seule image clé par instant (deux images trop proches tombent sur le même instant). */
export function dedupe<T>(samples: Sample<T>[]): Sample<T>[] {
  const out: Sample<T>[] = [];
  for (const s of samples) {
    if (out.length > 0 && out[out.length - 1]?.time === s.time) continue;
    out.push(s);
  }
  return out;
}
