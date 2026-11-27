// « Stabiliser le plan » (fonctions pures, testées) : les corrections du programme natif, en
// pixels des images analysées, deviennent une trajectoire de position, rotation et échelle du
// clip, qui annule le tremblement.
import { type Clip, flicks, type PluginCommand, type Vec2 } from "@bobine/plugin-sdk";
import type { Sample } from "./keyframes";
import { motionAt } from "./model";
import { applyToClip, type Trajectory } from "./trajectory";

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

/** Plus grande cadence d'analyse : celle que Bobine sait donner (`media.frames`). */
export const MAX_ANALYSIS_FPS = 30;

/**
 * Images par seconde de l'analyse : la cadence de la séquence (30 au plus), pour corriger CHAQUE
 * image et pas une sur deux ; moins pour un long clip, `maxFrames` images au plus (budget d'un
 * lot de Bobine et du temps de calcul).
 */
export function analysisFps(
  durationSeconds: number,
  sequenceFps: number,
  maxFrames: number,
): number {
  const rate = Math.min(MAX_ANALYSIS_FPS, Math.ceil(sequenceFps > 0 ? sequenceFps : 30));
  return Math.max(1, Math.min(rate, Math.floor(maxFrames / Math.max(durationSeconds, 0.001))));
}

/**
 * Trajectoire qui stabilise `clip` : pour chaque image analysée, la transformation du clip est
 * composée avec la correction. `source` = taille du média, `fit` = son ajustement au cadre.
 *
 * Le calque est dessiné par `seq = P + fit·a + R(rot)·k·(src − a)` (k = fit × échelle, a = ancre).
 * Corriger la source (`src' = s·R(θ)·src + d`) revient à : échelle × s, rotation + θ et
 * `P' = P + R(rot)·k·(d − a) + R(rot + θ)·k·s·a`.
 */
export function stabilizeTrajectory(
  clip: Clip,
  result: StabilizeResult,
  source: { width: number; height: number },
  fit: number,
): Trajectory {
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
  return { position, rotation, scale };
}

/** Commandes qui stabilisent `clip` (sa trajectoire posée sur lui-même). */
export function stabilizeCommands(
  clip: Clip,
  result: StabilizeResult,
  source: { width: number; height: number },
  fit: number,
): PluginCommand[] {
  return applyToClip(clip.id, stabilizeTrajectory(clip, result, source, fit));
}
