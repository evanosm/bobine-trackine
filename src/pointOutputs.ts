// Ce qu'on fait d'un suivi de points (fonctions pures, testées) : stabiliser le clip suivi
// (mouvement inverse), transformer un autre clip (il suit le point), un objet nul par point
// (données brutes), ou les coins d'un clip (effet `corner_pin`, `cornerPin.ts`).
import {
  type Clip,
  flicks,
  type NullRequest,
  type PluginCommand,
  type Sequence,
  type Vec2,
} from "@bobine/plugin-sdk";
import type { Sample as Key } from "./keyframes";
import { fitOf, motionAt, placement, seconds } from "./model";
import { attachOf, commonTimes, sampleAt, type TrackPoint } from "./points";
import { type Correction, stabilizeTrajectory } from "./stabilize";
import { applyToClip, nullRequest, type Trajectory } from "./trajectory";

type Size = { width: number; height: number };

/** Instant local d'un clip (flicks depuis son début) qui montre l'instant `t` du média. */
export function clipLocal(clip: Clip, t: number): number {
  const rate = clip.props.speed?.rate ?? 1;
  return flicks((t - seconds(clip.source_in)) / (rate || 1));
}

/** Instant du média montré au temps local `local` (flicks) du clip. */
export function mediaTime(clip: Clip, local: number): number {
  const rate = clip.props.speed?.rate ?? 1;
  return seconds(clip.source_in) + seconds(local) * rate;
}

/** Points d'attache aux instants communs à `points`, en pixels de séquence. */
export type Placed = { time: number; at: Vec2[] };

/**
 * Où sont les points d'attache dans le cadre de la séquence, à chaque image commune à tous les
 * points et montrée par le clip `video` (`time` en flicks depuis son début). La vidéo peut
 * elle-même être animée : chaque image passe par son placement à cet instant.
 */
export function placedTrack(
  sequence: Sequence,
  video: Clip,
  source: Size,
  points: TrackPoint[],
  tolerance: number,
): Placed[] {
  const fit = fitOf(sequence, source);
  const out: Placed[] = [];
  for (const t of commonTimes(points, tolerance)) {
    const time = clipLocal(video, t);
    if (time < 0 || time > video.duration) continue;
    const place = placement(motionAt(video, time), fit);
    const at: Vec2[] = [];
    for (const p of points) {
      const s = sampleAt(p, t, tolerance);
      if (!s) break;
      const a = attachOf(p, s);
      at.push(place.toSequence({ x: a.x - source.width / 2, y: a.y - source.height / 2 }));
    }
    if (at.length === points.length) out.push({ time, at });
  }
  return out;
}

// ── Stabiliser ───────────────────────────────────────────────────────────────────────────────

/**
 * Corrections qui ramènent les points d'attache à leur place de la première image commune, en
 * pixels de la source centrés : 1 point = déplacement ; 2 points = aussi rotation et échelle
 * (le segment entre eux garde sa longueur et son angle).
 */
export function stabilizeCorrections(
  video: Clip,
  source: Size,
  points: TrackPoint[],
  tolerance: number,
): Correction[] {
  const used = points.slice(0, 2);
  const centred = (p: TrackPoint, t: number): Vec2 | null => {
    const s = sampleAt(p, t, tolerance);
    if (!s) return null;
    const a = attachOf(p, s);
    return { x: a.x - source.width / 2, y: a.y - source.height / 2 };
  };
  const times = commonTimes(used, tolerance).filter((t) => {
    const local = clipLocal(video, t);
    return local >= 0 && local <= video.duration;
  });
  const first = times[0];
  if (first === undefined) return [];
  const [p1, p2] = used;
  if (!p1) return [];
  const ref1 = centred(p1, first);
  const ref2 = p2 ? centred(p2, first) : null;
  if (!ref1) return [];
  const out: Correction[] = [];
  for (const t of times) {
    const a = centred(p1, t);
    if (!a) continue;
    let scale = 1;
    let rotation = 0;
    const b = p2 ? centred(p2, t) : null;
    if (ref2 && b) {
      const before = { x: b.x - a.x, y: b.y - a.y };
      const after = { x: ref2.x - ref1.x, y: ref2.y - ref1.y };
      const length = Math.hypot(before.x, before.y);
      if (length > 1e-6) {
        scale = Math.hypot(after.x, after.y) / length;
        rotation = Math.atan2(after.y, after.x) - Math.atan2(before.y, before.x);
      }
    }
    // `ref1 = s·R(θ)·a + d` : d = ref1 − s·R(θ)·a.
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    out.push({
      t: seconds(clipLocal(video, t)),
      dx: ref1.x - scale * (cos * a.x - sin * a.y),
      dy: ref1.y - scale * (sin * a.x + cos * a.y),
      rotation,
      scale,
    });
  }
  return out;
}

/** Commandes qui stabilisent le clip suivi (position, plus rotation et échelle à 2 points). */
export function stabilizeByPoints(
  sequence: Sequence,
  video: Clip,
  source: Size,
  points: TrackPoint[],
  tolerance: number,
): PluginCommand[] {
  const corrections = stabilizeCorrections(video, source, points, tolerance);
  const path = stabilizeTrajectory(
    video,
    {
      width: source.width,
      height: source.height,
      zoom: 1,
      needed_zoom: 1,
      zoom_capped: false,
      unreliable: 0,
      corrections,
    },
    source,
    fitOf(sequence, source),
  );
  const both = points.length >= 2;
  return applyToClip(video.id, {
    position: path.position,
    ...(both ? { rotation: path.rotation, scale: path.scale } : {}),
  });
}

// ── Transformer ──────────────────────────────────────────────────────────────────────────────

export type Axes = "xy" | "x" | "y";
export const AXES: Axes[] = ["xy", "x", "y"];

export type TransformChoice = {
  axes: Axes;
  /** Avec 2 points : la cible tourne et change de taille avec le segment entre eux. */
  rotation: boolean;
  scale: boolean;
};

/**
 * Trajectoire de la cible : elle garde son écart au point d'attache 1 (pris à la première image
 * commune), tourne et change de taille avec le segment 1 → 2 si on le demande. Instants
 * relatifs au début de la cible ; seules les images où elle existe comptent.
 */
export function transformTrajectory(
  sequence: Sequence,
  video: Clip,
  source: Size,
  points: TrackPoint[],
  target: Clip,
  choice: TransformChoice,
  tolerance: number,
): Trajectory {
  const used = points.slice(0, 2);
  const placed = placedTrack(sequence, video, source, used, tolerance);
  const offset = video.timeline_start - target.timeline_start;
  const inTarget = placed
    .map((p) => ({ ...p, time: p.time + offset }))
    .filter((p) => p.time >= 0 && p.time <= target.duration);
  const first = inTarget[0];
  if (!first) return { position: [] };
  const segment = (p: Placed) => {
    const [a, b] = p.at;
    return a && b ? { x: b.x - a.x, y: b.y - a.y } : null;
  };
  const start = segment(first);
  const twoPoints = used.length >= 2 && start !== null;
  const rotate = twoPoints && choice.rotation;
  const grow = twoPoints && choice.scale;
  const base = motionAt(target, first.time);
  const anchor = first.at[0] ?? { x: 0, y: 0 };
  const gap = { x: base.position.x - anchor.x, y: base.position.y - anchor.y };
  const position: Key<Vec2>[] = [];
  const rotation: Key<number>[] = [];
  const scale: Key<number>[] = [];
  for (const p of inTarget) {
    const a = p.at[0];
    if (!a) continue;
    const seg = segment(p);
    let s = 1;
    let r = 0;
    if (start && seg) {
      const ratio = Math.hypot(seg.x, seg.y) / (Math.hypot(start.x, start.y) || 1);
      if (grow) s = ratio;
      if (rotate) r = Math.atan2(seg.y, seg.x) - Math.atan2(start.y, start.x);
    }
    const cos = Math.cos(r);
    const sin = Math.sin(r);
    const value = {
      x: a.x + s * (cos * gap.x - sin * gap.y),
      y: a.y + s * (sin * gap.x + cos * gap.y),
    };
    // Un seul axe : l'autre garde la valeur de départ de la cible.
    if (choice.axes === "x") value.y = base.position.y;
    if (choice.axes === "y") value.x = base.position.x;
    position.push({ time: p.time, value });
    rotation.push({ time: p.time, value: base.rotation + (r * 180) / Math.PI });
    scale.push({ time: p.time, value: base.scale * s });
  }
  return {
    position,
    ...(rotate ? { rotation } : {}),
    ...(grow ? { scale } : {}),
  };
}

export function transformCommands(
  sequence: Sequence,
  video: Clip,
  source: Size,
  points: TrackPoint[],
  target: Clip,
  choice: TransformChoice,
  tolerance: number,
): PluginCommand[] {
  return applyToClip(
    target.id,
    transformTrajectory(sequence, video, source, points, target, choice, tolerance),
  );
}

// ── Brut : un objet nul par point ────────────────────────────────────────────────────────────

/** Un objet nul par point, qui porte la position de son point d'attache. */
export function nullRequests(
  label: (id: string) => string,
  sequence: Sequence,
  video: Clip,
  source: Size,
  points: TrackPoint[],
  tolerance: number,
): NullRequest[] {
  const out: NullRequest[] = [];
  for (const p of points) {
    const placed = placedTrack(sequence, video, source, [p], tolerance);
    const position = placed.flatMap((q) => (q.at[0] ? [{ time: q.time, value: q.at[0] }] : []));
    const request = nullRequest(
      label(p.id),
      { position },
      video.timeline_start,
      video.duration,
      [],
    );
    if (request) out.push(request);
  }
  return out;
}
