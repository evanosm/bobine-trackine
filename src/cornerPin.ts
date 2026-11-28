// Sortie « Coins » (fonctions pures, testées) : 3 points (coins parallèles, le 4e déduit) ou 4
// points (perspective) posent les coins d'un clip cible par l'effet `corner_pin` de Bobine 0.6.4.
//
// Types du SDK 0.5.0 (`AddEffect`, `PasteKeyframes`, `CopiedKeyframe`). Interface de Bobine 0.6.4
// (`crates/core/src/clip_effects.rs`) : effet `corner_pin`, huit réglages
// `tl_x, tl_y, tr_x, tr_y, br_x, br_y, bl_x, bl_y` = déplacement de chaque coin de la source
// (haut gauche, haut droite, bas droite, bas gauche) en pixels de la source, avant la
// transformation du clip, 0 par défaut.
import type {
  Clip,
  CopiedKeyframe,
  PluginCommand,
  Project,
  Sequence,
  Vec2,
} from "@bobine/plugin-sdk";
import { type Sample, simplifyNumber } from "./keyframes";
import { fitOf, motionAt, placement } from "./model";
import { clipLocal, placedTrack } from "./pointOutputs";
import type { TrackPoint } from "./points";

export const CORNER_KEYS = [
  "tl_x",
  "tl_y",
  "tr_x",
  "tr_y",
  "br_x",
  "br_y",
  "bl_x",
  "bl_y",
] as const;
export type CornerKey = (typeof CORNER_KEYS)[number];

/** Les deux commandes d'une pose : `AddEffect` (effet `corner_pin`), puis `PasteKeyframes`. */
export type CornerPinCommand = Extract<PluginCommand, { type: "AddEffect" | "PasteKeyframes" }>;

/** Version de Bobine qui a l'effet `corner_pin`. */
export const CORNER_PIN_BOBINE: [number, number, number] = [0, 6, 4];

/** Plus petite version d'une plage `engines.bobine` (`>=0.6.4`, `^0.6.4`, `0.6.4`), sinon `null`. */
export function minimumVersion(range: string): [number, number, number] | null {
  const match = /^\s*(?:>=|\^|~)?\s*(\d+)\.(\d+)\.(\d+)/.exec(range);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function atLeast(v: [number, number, number], min: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    const a = v[i] ?? 0;
    const b = min[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

/**
 * Bobine sait-elle poser l'effet `corner_pin` ? Aucune méthode de l'API 0.4 ne le dit sans
 * effet visible (une commande refusée s'affiche à l'utilisateur). Deux preuves sans effet :
 * le manifeste du plugin exige Bobine 0.6.4 ou plus (Bobine refuse alors de le charger
 * ailleurs), ou le projet contient déjà un effet `corner_pin` (une version plus ancienne ne
 * l'aurait pas ouvert). Le SDK 0.5.0 n'a pas de sonde : rien de mieux à brancher.
 */
export function cornerPinSupported(engines: string | null, project: Project | null): boolean {
  const min = engines ? minimumVersion(engines) : null;
  if (min && atLeast(min, CORNER_PIN_BOBINE)) return true;
  if (!project) return false;
  return project.sequences.some((s) =>
    s.tracks.some((t) =>
      t.clips.some((c) => c.props.effects?.some((e) => e.kind === "corner_pin")),
    ),
  );
}

/** Un id d'effet libre sur ce clip (`trackine-coins`, puis `-2`, `-3`…). */
export function freeEffectId(clip: Clip): string {
  const used = new Set((clip.props.effects ?? []).map((e) => e.id));
  for (let i = 1; ; i++) {
    const id = i === 1 ? "trackine-coins" : `trackine-coins-${i}`;
    if (!used.has(id)) return id;
  }
}

/**
 * Coins visés (pixels de séquence) d'après les points d'attache 1 à 4 : haut gauche, haut droite,
 * bas gauche, bas droite. Avec 3 points, le bas droite complète le parallélogramme.
 * Ordre rendu : haut gauche, haut droite, bas droite, bas gauche (celui de l'effet).
 */
export function cornersOf(at: Vec2[]): [Vec2, Vec2, Vec2, Vec2] | null {
  const [tl, tr, bl, br] = at;
  if (!tl || !tr || !bl) return null;
  const last = br ?? { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y };
  return [tl, tr, last, bl];
}

/**
 * Déplacement des quatre coins de la source de `target` (pixels de sa source) pour qu'ils
 * tombent sur `corners` (pixels de séquence) à l'instant local `local` de la cible : chaque coin
 * visé est ramené dans le repère de la source par la transformation du clip à cet instant.
 */
export function cornerOffsets(
  sequence: Sequence,
  target: Clip,
  targetSize: { width: number; height: number },
  local: number,
  corners: [Vec2, Vec2, Vec2, Vec2],
): Record<CornerKey, number> {
  const place = placement(motionAt(target, local), fitOf(sequence, targetSize));
  const w = targetSize.width / 2;
  const h = targetSize.height / 2;
  const home: Vec2[] = [
    { x: -w, y: -h },
    { x: w, y: -h },
    { x: w, y: h },
    { x: -w, y: h },
  ];
  const d = corners.map((c, i) => {
    const s = place.toSource(c);
    const o = home[i] ?? { x: 0, y: 0 };
    return { x: s.x - o.x, y: s.y - o.y };
  });
  const [tl, tr, br, bl] = d as [Vec2, Vec2, Vec2, Vec2];
  return {
    tl_x: tl.x,
    tl_y: tl.y,
    tr_x: tr.x,
    tr_y: tr.y,
    br_x: br.x,
    br_y: br.y,
    bl_x: bl.x,
    bl_y: bl.y,
  };
}

/** Tolérance des images clés des coins : un quart de pixel de la source. */
const CORNER_TOLERANCE = 0.25;

/**
 * Commandes qui posent l'effet `corner_pin` sur `target` et l'animent d'après les points 1 à
 * 3 ou 4 du suivi du clip `video` ; vide si aucune image commune ne tombe dans la cible.
 */
export function cornerPinCommands(
  sequence: Sequence,
  video: Clip,
  source: { width: number; height: number },
  points: TrackPoint[],
  target: Clip,
  targetSize: { width: number; height: number },
  tolerance: number,
): CornerPinCommand[] {
  const used = points.slice(0, 4);
  if (used.length < 3) return [];
  const placed = placedTrack(sequence, video, source, used, tolerance);
  const offset = video.timeline_start - target.timeline_start;
  const entries: PinnedCorners[] = [];
  for (const p of placed) {
    const time = p.time + offset;
    const corners = cornersOf(p.at);
    if (corners) entries.push({ time, corners });
  }
  return pinCommands(sequence, target, targetSize, entries);
}

/** Coins visés (pixels de séquence, ordre de l'effet) à un instant relatif au début de la cible. */
export type PinnedCorners = { time: number; corners: [Vec2, Vec2, Vec2, Vec2] };

/**
 * Commandes qui posent l'effet `corner_pin` sur `target` et l'animent pour que ses coins tombent
 * sur `entries` ; les instants hors de la cible sont ignorés, vide s'il n'en reste aucun.
 */
export function pinCommands(
  sequence: Sequence,
  target: Clip,
  targetSize: { width: number; height: number },
  entries: PinnedCorners[],
): CornerPinCommand[] {
  const tracks: Record<CornerKey, Sample<number>[]> = {
    tl_x: [],
    tl_y: [],
    tr_x: [],
    tr_y: [],
    br_x: [],
    br_y: [],
    bl_x: [],
    bl_y: [],
  };
  for (const { time, corners } of entries) {
    if (time < 0 || time > target.duration) continue;
    const values = cornerOffsets(sequence, target, targetSize, time, corners);
    for (const key of CORNER_KEYS) tracks[key].push({ time, value: values[key] });
  }
  const start = tracks.tl_x[0]?.time;
  if (start === undefined) return [];
  const effect = freeEffectId(target);
  const keys: CopiedKeyframe[] = [];
  for (const key of CORNER_KEYS) {
    for (const s of simplifyNumber(tracks[key], CORNER_TOLERANCE)) {
      keys.push({
        prop: { effect: { effect, param: key } },
        offset: s.time - start,
        value: Math.round(s.value * 1000) / 1000,
        easing: { type: "linear" },
      });
    }
  }
  return [
    {
      type: "AddEffect",
      clips: [target.id],
      effect,
      kind: "corner_pin",
      preset: "none",
      index: null,
    },
    { type: "PasteKeyframes", clip: target.id, at: start, keys },
  ];
}

/**
 * Coins d'une surface suivie sur le clip `video` (instant du média, pixels de sa source : haut
 * gauche, haut droite, bas droite, bas gauche) posés sur `target` par l'effet `corner_pin` :
 * chaque surface passe par le placement de la vidéo à son instant (la vidéo peut être animée).
 */
export function quadPinCommands(
  sequence: Sequence,
  video: Clip,
  source: { width: number; height: number },
  quads: { t: number; q: [Vec2, Vec2, Vec2, Vec2] }[],
  target: Clip,
  targetSize: { width: number; height: number },
): CornerPinCommand[] {
  const fit = fitOf(sequence, source);
  const offset = video.timeline_start - target.timeline_start;
  const entries: PinnedCorners[] = [];
  for (const { t, q } of quads) {
    const time = clipLocal(video, t);
    if (time < 0 || time > video.duration) continue;
    const place = placement(motionAt(video, time), fit);
    const corners = q.map((p) =>
      place.toSequence({ x: p.x - source.width / 2, y: p.y - source.height / 2 }),
    ) as [Vec2, Vec2, Vec2, Vec2];
    entries.push({ time: time + offset, corners });
  }
  return pinCommands(sequence, target, targetSize, entries);
}
