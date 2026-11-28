// Lecture du projet de Bobine (fonctions pures, testées) : clips, valeurs animées, placement
// d'un calque dans le cadre de la séquence (comme `crates/render/src/layout.rs::layer_matrix`).
import {
  type Animatable,
  type Animatable2,
  type Clip,
  FLICKS_PER_SECOND,
  type MediaInfo,
  type Project,
  type Sequence,
  type Vec2,
} from "@bobine/plugin-sdk";

export type Found = { clip: Clip; trackIndex: number };

/** Le clip `id` de la séquence, avec l'index de sa piste (0 = piste du haut, dessinée devant). */
export function findClip(sequence: Sequence, id: string): Found | null {
  for (const [trackIndex, track] of sequence.tracks.entries()) {
    const clip = track.clips.find((c) => c.id === id);
    if (clip) return { clip, trackIndex };
  }
  return null;
}

export function isVideoMedia(sequence: Sequence, found: Found): boolean {
  return sequence.tracks[found.trackIndex]?.kind === "video" && found.clip.source.type === "media";
}

/** Le clip vidéo (média) le plus haut à l'instant `at` (flicks), sur les pistes à partir de `fromTrack`. */
export function videoClipAt(sequence: Sequence, at: number, fromTrack = 0): Found | null {
  for (const [trackIndex, track] of sequence.tracks.entries()) {
    if (trackIndex < fromTrack || track.kind !== "video" || track.muted) continue;
    const clip = track.clips.find(
      (c) =>
        c.enabled &&
        c.source.type === "media" &&
        c.timeline_start <= at &&
        at < c.timeline_start + c.duration,
    );
    if (clip) return { clip, trackIndex };
  }
  return null;
}

/** Taille affichée du média d'un clip (rotation comprise), ou `null` s'il n'est pas prêt. */
export function mediaSize(project: Project, clip: Clip): { width: number; height: number } | null {
  if (clip.source.type !== "media") return null;
  const id = clip.source.id;
  const asset = project.media.find((m) => m.id === id) as { info?: MediaInfo | null } | undefined;
  const info = asset?.info;
  if (!info || info.width <= 0 || info.height <= 0) return null;
  return { width: info.width, height: info.height };
}

/**
 * Valeur d'une propriété animée à `t` (flicks relatifs au début du clip). Interpolation linéaire
 * entre images clés : une courbe d'accélération n'est pas suivie, ce qui suffit pour une valeur de
 * départ ou un placement entre deux images clés proches.
 */
export function numberAt(anim: Animatable, t: number): number {
  if (anim.type === "static") return anim.value;
  return lerpKeys(anim.value, t, (a, b, k) => a + (b - a) * k, 0);
}

export function vecAt(anim: Animatable2, t: number): Vec2 {
  if (anim.type === "static") return anim.value;
  return lerpKeys(
    anim.value,
    t,
    (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }),
    { x: 0, y: 0 },
  );
}

function lerpKeys<T>(
  keys: { time: number; value: T }[],
  t: number,
  lerp: (a: T, b: T, k: number) => T,
  empty: T,
): T {
  const first = keys[0];
  if (!first) return empty;
  if (t <= first.time) return first.value;
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1];
    const b = keys[i];
    if (!a || !b) break;
    if (t <= b.time) return lerp(a.value, b.value, (t - a.time) / Math.max(1, b.time - a.time));
  }
  return keys[keys.length - 1]?.value ?? empty;
}

/** Transformation d'un clip à un instant (flicks relatifs à son début). */
export type Motion = {
  position: Vec2;
  scale: number;
  scaleXy: Vec2;
  /** Degrés, sens horaire. */
  rotation: number;
  anchor: Vec2;
};

export function motionAt(clip: Clip, local: number): Motion {
  const t = clip.props.transform;
  return {
    position: vecAt(t.position, local),
    scale: numberAt(t.scale, local),
    scaleXy: t.scale_xy ? vecAt(t.scale_xy, local) : { x: 1, y: 1 },
    rotation: numberAt(t.rotation, local),
    anchor: { x: t.anchor?.x ?? 0, y: t.anchor?.y ?? 0 },
  };
}

/**
 * Placement d'un calque : un point de sa source (pixels, origine au centre de la source) vers
 * le cadre de la séquence (pixels, origine au centre, y vers le bas), et l'inverse.
 * `fit` = ajustement de la source au cadre (1 pour un texte, dessiné en pixels de séquence).
 */
export type Placement = {
  toSequence(p: Vec2): Vec2;
  toSource(p: Vec2): Vec2;
};

export function placement(motion: Motion, fit: number): Placement {
  const { position, scale, scaleXy, rotation, anchor } = motion;
  const k = fit * scale;
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    toSequence(p) {
      const lx = k * scaleXy.x * (p.x - anchor.x);
      const ly = k * scaleXy.y * (p.y - anchor.y);
      return {
        x: position.x + fit * anchor.x + cos * lx - sin * ly,
        y: position.y + fit * anchor.y + sin * lx + cos * ly,
      };
    },
    toSource(p) {
      const dx = p.x - position.x - fit * anchor.x;
      const dy = p.y - position.y - fit * anchor.y;
      const lx = cos * dx + sin * dy;
      const ly = -sin * dx + cos * dy;
      return {
        x: anchor.x + lx / (k * scaleXy.x || 1),
        y: anchor.y + ly / (k * scaleXy.y || 1),
      };
    },
  };
}

/** Ajustement « dans le cadre » d'une source à la séquence. */
export function fitOf(sequence: Sequence, size: { width: number; height: number }): number {
  return Math.min(sequence.width / size.width, sequence.height / size.height);
}

export function seconds(flicks: number): number {
  return flicks / FLICKS_PER_SECOND;
}

/** Un média : `fingerprint` = taille et empreinte du fichier (Bobine), vide si absente. */
export type Media = { id: string; path: string; fingerprint: string; info: MediaInfo };

/** Le média d'un clip et son analyse, ou `null` s'il n'est pas encore analysé. */
export function mediaOf(project: Project, clip: Clip): Media | null {
  if (clip.source.type !== "media") return null;
  const id = clip.source.id;
  const asset = project.media.find((m) => m.id === id) as
    | { id: string; path?: string; fingerprint?: string; info?: MediaInfo | null }
    | undefined;
  const info = asset?.info;
  if (!asset || !info || info.width <= 0 || info.height <= 0) return null;
  const fingerprint = typeof asset.fingerprint === "string" ? asset.fingerprint : "";
  return { id, path: typeof asset.path === "string" ? asset.path : "", fingerprint, info };
}

export function fpsOf(rate: { num: number; den: number }): number {
  return rate.den > 0 ? rate.num / rate.den : 0;
}

/**
 * Instant du média (secondes) montré par `clip` à l'instant `at` de la timeline (secondes) ; le
 * milieu du clip si `at` tombe en dehors.
 */
export function mediaTimeAt(clip: Clip, at: number): number {
  const rate = speedRate(clip);
  const start = seconds(clip.timeline_start);
  const length = seconds(clip.duration);
  const local = at >= start && at < start + length ? at - start : length / 2;
  return seconds(clip.source_in) + local * rate;
}

/** Nom du fichier d'un média, sans son dossier. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? "";
}

/** Vitesse constante d'un clip (1 sans réglage) ; une courbe ou un arrêt sur image comptent pour 1. */
export function speedRate(clip: Clip): number {
  const speed = clip.props.speed;
  return speed?.type === "constant" ? speed.rate : 1;
}
