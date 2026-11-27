// « Accrocher le texte à ce qu'il recouvre » (fonctions pures, testées) : la boîte du texte est
// projetée sur la vidéo du dessous pour donner la zone à suivre ; les poses suivies donnent la
// trajectoire du point suivi (`trackedPath`, ce que porterait un objet nul), puis celle du texte
// qui garde sa place par rapport à lui (`pinTrajectory`).
import {
  type Clip,
  flicks,
  type PluginCommand,
  type Sequence,
  type TextStyle,
  type Vec2,
} from "@bobine/plugin-sdk";
import type { Sample } from "./keyframes";
import { fitOf, motionAt, placement } from "./model";
import { applyToClip, type Trajectory } from "./trajectory";

/**
 * Taille approchée d'un texte en pixels de séquence. Bobine la mesure en Rust (polices réelles),
 * ce qu'un plugin ne voit pas : une estimation suffit à poser la zone à suivre.
 */
export function textSize(text: string, style: TextStyle): { width: number; height: number } {
  const lines = text.split("\n");
  const glyph = style.font_size * (style.uppercase ? 0.68 : 0.58);
  const longest = Math.max(1, ...lines.map((l) => [...l].length));
  let width = longest * (glyph + style.letter_spacing);
  let count = lines.length;
  if (style.max_width > 0 && width > style.max_width) {
    count = Math.max(count, Math.ceil(width / style.max_width));
    width = style.max_width;
  }
  const height = count * style.font_size * style.line_height;
  return { width: Math.max(width, 8), height: Math.max(height, 8) };
}

/** Rectangle dans les pixels des images analysées. */
export type Rect = { x: number; y: number; w: number; h: number };

/**
 * Zone à suivre : la boîte du texte au début du clip texte, projetée dans les images de la vidéo
 * du dessous (`frame` = taille des images analysées, `source` = taille du média).
 */
export function regionUnderText(
  sequence: Sequence,
  text: Clip,
  textBox: { width: number; height: number },
  video: Clip,
  source: { width: number; height: number },
  frame: { width: number; height: number },
): Rect {
  const textPlace = placement(motionAt(text, 0), 1);
  const videoLocal = text.timeline_start - video.timeline_start;
  const videoPlace = placement(motionAt(video, videoLocal), fitOf(sequence, source));
  const toFrame = frame.width / source.width;
  const corners = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
  ].map(([u = 0, v = 0]) => {
    const seq = textPlace.toSequence({ x: u * textBox.width, y: v * textBox.height });
    const src = videoPlace.toSource(seq);
    return {
      x: (src.x + source.width / 2) * toFrame,
      y: (src.y + source.height / 2) * toFrame,
    };
  });
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * Pose suivie (pixels des images analysées), `t` en secondes depuis le début du clip vidéo.
 * `hidden` : la zone était cachée (un passant, un objet devant) ; sa place est déduite du
 * mouvement de la caméra puis recalée sur l'endroit où elle réapparaît.
 */
export type Pose = {
  t: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  confidence: "reliable" | "doubtful" | "hidden" | "lost";
};

export type TrackResult = {
  width: number;
  height: number;
  total: number;
  lost: boolean;
  poses: Pose[];
  /** Moments où la zone était cachée (secondes depuis le début du clip vidéo). */
  gaps?: { from: number; to: number }[];
};

/** Images douteuses de suite au-delà desquelles on s'arrête plutôt que d'inventer. */
export const MAX_DOUBTFUL_RUN = 3;

/**
 * Poses gardées : jusqu'à la perte (déjà coupée par le programme natif) ou jusqu'au début d'une
 * série de `MAX_DOUBTFUL_RUN` images douteuses. `stopped` dit si le suivi s'est arrêté avant la fin.
 */
export function trustedPoses(result: TrackResult): { poses: Pose[]; stopped: boolean } {
  let run = 0;
  for (const [i, pose] of result.poses.entries()) {
    run = pose.confidence === "doubtful" || pose.confidence === "lost" ? run + 1 : 0;
    if (run >= MAX_DOUBTFUL_RUN) {
      return { poses: result.poses.slice(0, i - run + 1), stopped: true };
    }
  }
  return { poses: result.poses, stopped: result.lost || result.poses.length < result.total };
}

/**
 * Trajectoire du point suivi, en pixels de séquence (origine au centre), instants depuis le début
 * du texte : position du point, rotation (degrés) et échelle depuis la première pose. La vidéo
 * peut elle-même bouger : chaque pose passe par son placement à cet instant.
 */
export function trackedPath(
  sequence: Sequence,
  text: Clip,
  video: Clip,
  source: { width: number; height: number },
  result: TrackResult,
  poses: Pose[],
): Trajectory {
  const first = poses[0];
  if (!first) return { position: [] };
  const fit = fitOf(sequence, source);
  const toSource = source.width / result.width;
  const offset = text.timeline_start - video.timeline_start;
  const videoAt = (pose: Pose) => motionAt(video, flicks(pose.t));
  const onSequence = (pose: Pose): Vec2 =>
    placement(videoAt(pose), fit).toSequence({
      x: pose.x * toSource - source.width / 2,
      y: pose.y * toSource - source.height / 2,
    });
  const turn = (pose: Pose) => (pose.rotation * 180) / Math.PI + videoAt(pose).rotation;
  const size = (pose: Pose) => pose.scale * videoAt(pose).scale;
  const position: Sample<Vec2>[] = [];
  const rotation: Sample<number>[] = [];
  const scale: Sample<number>[] = [];
  for (const pose of poses) {
    const time = flicks(pose.t) - offset;
    if (time < 0 || time > text.duration) continue;
    position.push({ time, value: onSequence(pose) });
    rotation.push({ time, value: turn(pose) - turn(first) });
    scale.push({ time, value: size(pose) / (size(first) || 1) });
  }
  return { position, rotation, scale };
}

/** Ce que le texte suit en plus de la position. */
export type Follow = { scale: boolean; rotation: boolean };

/**
 * Trajectoire du texte accroché au point suivi : il garde son écart au point, tourné et mis à
 * l'échelle avec lui si on le demande ; sa rotation et son échelle de départ sont gardées.
 */
export function pinTrajectory(text: Clip, path: Trajectory, follow: Follow): Trajectory {
  const start = path.position[0]?.value;
  if (!start) return { position: [] };
  const base = motionAt(text, 0);
  const gap = { x: base.position.x - start.x, y: base.position.y - start.y };
  const position: Sample<Vec2>[] = [];
  const rotation: Sample<number>[] = [];
  const scale: Sample<number>[] = [];
  for (const [i, p] of path.position.entries()) {
    const s = follow.scale ? (path.scale?.[i]?.value ?? 1) : 1;
    const degrees = follow.rotation ? (path.rotation?.[i]?.value ?? 0) : 0;
    const r = (degrees * Math.PI) / 180;
    position.push({
      time: p.time,
      value: {
        x: p.value.x + s * (Math.cos(r) * gap.x - Math.sin(r) * gap.y),
        y: p.value.y + s * (Math.sin(r) * gap.x + Math.cos(r) * gap.y),
      },
    });
    rotation.push({ time: p.time, value: base.rotation + degrees });
    scale.push({ time: p.time, value: base.scale * s });
  }
  return {
    position,
    ...(follow.rotation ? { rotation } : {}),
    ...(follow.scale ? { scale } : {}),
  };
}

/** Commandes qui accrochent le texte (sa trajectoire posée sur lui-même). */
export function followCommands(
  sequence: Sequence,
  text: Clip,
  video: Clip,
  source: { width: number; height: number },
  result: TrackResult,
  poses: Pose[],
  follow: Follow,
): PluginCommand[] {
  const path = trackedPath(sequence, text, video, source, result, poses);
  return applyToClip(text.id, pinTrajectory(text, path, follow));
}
