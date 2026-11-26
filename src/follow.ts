// « Accrocher le texte à ce qu'il recouvre » (fonctions pures, testées) : la boîte du texte est
// projetée sur la vidéo du dessous pour donner la zone à suivre, puis les poses suivies
// deviennent des images clés de position (et d'échelle) du texte.
import {
  type Clip,
  flicks,
  type PluginCommand,
  type Sequence,
  type TextStyle,
  type Vec2,
} from "@bobine/plugin-sdk";
import { keyframeCommands, type Sample, simplifyNumber, simplifyVec, TOLERANCE } from "./keyframes";
import { fitOf, motionAt, placement } from "./model";
import { dedupe } from "./stabilize";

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

/** Pose suivie (pixels des images analysées), `t` en secondes depuis le début du clip vidéo. */
export type Pose = {
  t: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  confidence: "reliable" | "doubtful" | "lost";
};

export type TrackResult = {
  width: number;
  height: number;
  total: number;
  lost: boolean;
  poses: Pose[];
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
    run = pose.confidence === "reliable" ? 0 : run + 1;
    if (run >= MAX_DOUBTFUL_RUN) {
      return { poses: result.poses.slice(0, i - run + 1), stopped: true };
    }
  }
  return { poses: result.poses, stopped: result.lost || result.poses.length < result.total };
}

/**
 * Images clés du texte : sa position de départ plus le déplacement du point suivi, ramené en
 * pixels de séquence à travers le placement de la vidéo à chaque instant. Avec `withScale`,
 * l'échelle du texte suit celle de la zone.
 */
export function followCommands(
  sequence: Sequence,
  text: Clip,
  video: Clip,
  source: { width: number; height: number },
  result: TrackResult,
  poses: Pose[],
  withScale: boolean,
): PluginCommand[] {
  const first = poses[0];
  if (!first) return [];
  const fit = fitOf(sequence, source);
  const toSource = source.width / result.width;
  const offset = text.timeline_start - video.timeline_start;
  const onSequence = (pose: Pose): Vec2 => {
    const place = placement(motionAt(video, flicks(pose.t)), fit);
    return place.toSequence({
      x: pose.x * toSource - source.width / 2,
      y: pose.y * toSource - source.height / 2,
    });
  };
  const videoScale = (pose: Pose) => motionAt(video, flicks(pose.t)).scale;
  const origin = onSequence(first);
  const base = motionAt(text, 0);
  const position: Sample<Vec2>[] = [];
  const scale: Sample<number>[] = [];
  for (const pose of poses) {
    const time = flicks(pose.t) - offset;
    if (time < 0 || time > text.duration) continue;
    const at = onSequence(pose);
    position.push({
      time,
      value: { x: base.position.x + at.x - origin.x, y: base.position.y + at.y - origin.y },
    });
    scale.push({
      time,
      value: (base.scale * pose.scale * videoScale(pose)) / (videoScale(first) || 1),
    });
  }
  return keyframeCommands(text.id, [
    { prop: "position", samples: simplifyVec(dedupe(position), TOLERANCE.position) },
    ...(withScale
      ? [{ prop: "scale" as const, samples: simplifyNumber(dedupe(scale), TOLERANCE.scale) }]
      : []),
  ]);
}
