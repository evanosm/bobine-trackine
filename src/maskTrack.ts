// Suivi de masque (fonctions pures, testées) : le tracé d'un masque de Bobine, sa place image par
// image après analyse, ce qu'on garde d'un suivi (format JSON versionné) et les commandes qui
// l'appliquent (images clés du tracé, une étape d'historique).
//
// Repères : le tracé d'un masque est en pixels de SÉQUENCE depuis le centre du calque, à
// l'échelle 1 (`masks.rs` de Bobine) ; pour un média, c'est son image ajustée au cadre, donc
// `calque = (source − centre de la source) × ajustement`. Les images analysées sont la source
// réduite (`lot = source × échelle`). Instants en secondes du MÉDIA, comme le suivi de points.
import {
  type Animatable3,
  type BezierPoint,
  type Clip,
  type Easing,
  FLICKS_PER_SECOND,
  type Mask,
  type PluginCommand,
  type Vec2,
} from "@bobine/plugin-sdk";

/** Version du format gardé ; un suivi d'une autre version est ignoré. */
export const MASK_FORMAT = 1;

/** Ce que le masque suit : du plus simple (position) au plus libre (perspective). */
export type MaskMethod = "position" | "rotation" | "similarity" | "affine" | "perspective";
export const MASK_METHODS: MaskMethod[] = [
  "position",
  "rotation",
  "similarity",
  "affine",
  "perspective",
];

/** Matrice 3 × 3 rangée par lignes (homographie : `p' = M · p` en coordonnées homogènes). */
export type Mat3 = number[];
export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const out: number[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += (a[r * 3 + k] ?? 0) * (b[k * 3 + c] ?? 0);
      out.push(sum);
    }
  }
  return out;
}

export function applyH(m: Mat3, p: Vec2): Vec2 {
  const [a = 1, b = 0, c = 0, d = 0, e = 1, f = 0, g = 0, h = 0, i = 1] = m;
  const w = g * p.x + h * p.y + i;
  return { x: (a * p.x + b * p.y + c) / w, y: (d * p.x + e * p.y + f) / w };
}

export const translation = (dx: number, dy: number): Mat3 => [1, 0, dx, 0, 1, dy, 0, 0, 1];

/** Le tracé transformé : chaque sommet, et chaque poignée prise comme point (puis redevenue relative). */
export function transformPath(points: BezierPoint[], m: Mat3): BezierPoint[] {
  return points.map((p) => {
    const at = applyH(m, p.position);
    const handle = (h: Vec2 | undefined): Vec2 => {
      if (!h || (h.x === 0 && h.y === 0)) return { x: 0, y: 0 };
      const q = applyH(m, { x: p.position.x + h.x, y: p.position.y + h.y });
      return { x: q.x - at.x, y: q.y - at.y };
    };
    return { position: at, in_handle: handle(p.in_handle), out_handle: handle(p.out_handle) };
  });
}

/** Passage du calque (pixels de séquence, centre du calque) aux images du lot, et retour. */
export type Frame = {
  source: { width: number; height: number };
  /** Ajustement de la source au cadre de la séquence. */
  fit: number;
  /** Pixels du lot par pixel de la source. */
  scale: number;
};

/** Calque → lot : `lot = (calque / ajustement + centre) × échelle`. */
export function layerToLot(f: Frame): Mat3 {
  const k = f.scale / f.fit;
  return [k, 0, (f.scale * f.source.width) / 2, 0, k, (f.scale * f.source.height) / 2, 0, 0, 1];
}

/** Lot → calque (l'inverse de `layerToLot`). */
export function lotToLayer(f: Frame): Mat3 {
  const k = f.fit / f.scale;
  return [k, 0, (-f.fit * f.source.width) / 2, 0, k, (-f.fit * f.source.height) / 2, 0, 0, 1];
}

/** Le modèle du programme natif (lot → lot) exprimé dans le repère du calque. */
export function layerModel(lotModel: Mat3, f: Frame): Mat3 {
  return multiply(lotToLayer(f), multiply(lotModel, layerToLot(f)));
}

/** Point du calque → pixels de la source (le panneau dessine sur l'image de la source). */
export const layerToSource = (p: Vec2, f: Frame): Vec2 => ({
  x: p.x / f.fit + f.source.width / 2,
  y: p.y / f.fit + f.source.height / 2,
});

/**
 * Le tracé aplati en polygone (`steps` points par segment, fermeture comprise) : ce que le
 * programme natif reçoit pour choisir ses points dans la zone.
 */
export function flatten(points: BezierPoint[], steps = 8): Vec2[] {
  const out: Vec2[] = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (!a || !b) continue;
    const p0 = a.position;
    const p1 = { x: p0.x + (a.out_handle?.x ?? 0), y: p0.y + (a.out_handle?.y ?? 0) };
    const p3 = b.position;
    const p2 = { x: p3.x + (b.in_handle?.x ?? 0), y: p3.y + (b.in_handle?.y ?? 0) };
    const straight = p1.x === p0.x && p1.y === p0.y && p2.x === p3.x && p2.y === p3.y;
    const parts = straight ? 1 : steps;
    for (let s = 0; s < parts; s++) {
      const t = s / parts;
      const u = 1 - t;
      out.push({
        x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
      });
    }
  }
  return out;
}

/**
 * Le tracé à `local` (flicks depuis le début du clip). Entre deux images clés : point à point,
 * linéaire (une image clé « maintenir » garde sa valeur ; les autres courbes d'accélération sont
 * prises linéaires, comme `numberAt`).
 */
export function pathAt(anim: Animatable3, local: number): BezierPoint[] {
  if (anim.type === "static") return anim.value.points;
  const keys = anim.value;
  const first = keys[0];
  if (!first) return [];
  if (local <= first.time) return first.value.points;
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1];
    const b = keys[i];
    if (!a || !b) break;
    if (local > b.time) continue;
    if (a.easing.type === "hold") return a.value.points;
    const k = (local - a.time) / Math.max(1, b.time - a.time);
    const mix = (u: Vec2 | undefined, v: Vec2 | undefined): Vec2 => ({
      x: (u?.x ?? 0) + ((v?.x ?? 0) - (u?.x ?? 0)) * k,
      y: (u?.y ?? 0) + ((v?.y ?? 0) - (u?.y ?? 0)) * k,
    });
    return a.value.points.map((p, j) => {
      const q = b.value.points[j];
      return {
        position: mix(p.position, q?.position ?? p.position),
        in_handle: mix(p.in_handle, q?.in_handle ?? p.in_handle),
        out_handle: mix(p.out_handle, q?.out_handle ?? p.out_handle),
      };
    });
  }
  return keys[keys.length - 1]?.value.points ?? [];
}

// ── Temps du clip ────────────────────────────────────────────────────────────────────────────

/** Ce qu'il faut du clip pour passer d'un instant du média au temps du clip. */
export type ClipTiming = { sourceIn: number; rate: number; duration: number };

export function timingOf(clip: Clip, rate: number): ClipTiming {
  return {
    sourceIn: clip.source_in / FLICKS_PER_SECOND,
    rate: rate || 1,
    duration: clip.duration,
  };
}

/** Instant du média (secondes) → temps du clip (flicks), ou `null` hors du clip. */
export function localAt(timing: ClipTiming, t: number): number | null {
  const local = Math.round(((t - timing.sourceIn) / timing.rate) * FLICKS_PER_SECOND);
  // Une demi-image au bord compte encore (arrondi de la grille des images).
  const slack = FLICKS_PER_SECOND / 120;
  if (local < -slack || local > timing.duration + slack) return null;
  return Math.min(Math.max(local, 0), timing.duration);
}

// ── Suivi gardé ──────────────────────────────────────────────────────────────────────────────

/**
 * Comment le tracé d'une image a été obtenu : posé ou déplacé à la main (`set`), trouvé sûr
 * (`tracked`), ou trouvé douteux (`low`).
 */
export type MaskState = "set" | "tracked" | "low";

/**
 * Le tracé d'une image : `bases[base]` transformé par `m` (repère du calque). `c` = confiance,
 * 0 à 1. Garder une base par analyse et une matrice par image tient le suivi dans un message.
 */
export type MaskSample = { t: number; base: number; m: Mat3; c: number; state: MaskState };

export type MaskTrackData = {
  version: typeof MASK_FORMAT;
  clip: string;
  media: string;
  mask: string;
  method: MaskMethod;
  source: { width: number; height: number };
  /** Tracés de départ des analyses (repère du calque), tous du même nombre de points. */
  bases: BezierPoint[][];
  /** Triés par instant, un par image au plus. */
  samples: MaskSample[];
};

export function emptyMaskTrack(
  clip: string,
  media: string,
  mask: string,
  source: { width: number; height: number },
): MaskTrackData {
  return {
    version: MASK_FORMAT,
    clip,
    media,
    mask,
    method: "similarity",
    source,
    bases: [],
    samples: [],
  };
}

/** Clé d'un suivi de masque : celle du suivi de points du clip, plus le masque. */
export const maskKey = (clipKey: string, mask: string) => `${clipKey}|mask:${mask}`;

export function pathOf(data: MaskTrackData, s: MaskSample): BezierPoint[] {
  return transformPath(data.bases[s.base] ?? [], s.m);
}

export function sampleAt(data: MaskTrackData, t: number, tolerance: number): MaskSample | null {
  return data.samples.find((s) => Math.abs(s.t - t) <= tolerance) ?? null;
}

export function nearestSample(data: MaskTrackData, t: number): MaskSample | null {
  let best: MaskSample | null = null;
  for (const s of data.samples) {
    if (!best || Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
  }
  return best;
}

export function hasSamplesAfter(data: MaskTrackData, t: number, tolerance: number): boolean {
  return data.samples.some((s) => s.t > t + tolerance);
}

/** Retire les bases que plus aucune image n'utilise (et renumérote). */
function tidy(data: MaskTrackData): MaskTrackData {
  const used = [...new Set(data.samples.map((s) => s.base))].sort((a, b) => a - b);
  const index = new Map(used.map((b, i) => [b, i]));
  return {
    ...data,
    bases: used.map((b) => data.bases[b] ?? []),
    samples: data.samples.map((s) => ({ ...s, base: index.get(s.base) ?? 0 })),
  };
}

/** Le tracé tel qu'il est à `t` : une image du suivi, sinon `fallback` (celui du projet). */
export function pathFor(
  data: MaskTrackData,
  t: number,
  tolerance: number,
  fallback: BezierPoint[],
): BezierPoint[] {
  const s = sampleAt(data, t, tolerance);
  return s ? pathOf(data, s) : fallback;
}

/** Une image de l'analyse : instant, modèle (repère du calque, depuis le tracé de départ), confiance. */
export type MaskFrame = { t: number; m: Mat3; c: number; state: "reliable" | "doubtful" };

/**
 * Pose une analyse partie de `start` avec le tracé `base` : les images de `range` (bornes
 * comprises, dans un sens ou l'autre) sont remplacées par celles trouvées ; l'image de départ
 * reçoit le tracé de départ (gardée telle quelle si elle était posée à la main).
 */
export function mergeMaskRun(
  data: MaskTrackData,
  base: BezierPoint[],
  start: number,
  frames: MaskFrame[],
  range: { from: number; to: number },
  tolerance: number,
): MaskTrackData {
  const lo = Math.min(range.from, range.to) - tolerance;
  const hi = Math.max(range.from, range.to) + tolerance;
  const index = data.bases.length;
  const kept = data.samples.filter(
    (s) => s.t < lo || s.t > hi || (Math.abs(s.t - start) <= tolerance && s.state === "set"),
  );
  const startSample = kept.some((s) => Math.abs(s.t - start) <= tolerance)
    ? []
    : [{ t: start, base: index, m: IDENTITY, c: 1, state: "set" as const }];
  const found: MaskSample[] = frames
    .filter((f) => Math.abs(f.t - start) > tolerance)
    .map((f) => ({
      t: f.t,
      base: index,
      m: f.m,
      c: f.c,
      state: f.state === "reliable" ? "tracked" : "low",
    }));
  const samples = [...kept, ...startSample, ...found].sort((a, b) => a.t - b.t);
  return tidy({ ...data, bases: [...data.bases, base], samples });
}

/** Le tracé déplacé à la main à `t` : `path` (le tracé montré à cette image) décalé de `d`. */
export function shiftMask(
  data: MaskTrackData,
  t: number,
  path: BezierPoint[],
  d: Vec2,
  tolerance: number,
): MaskTrackData {
  const samples = data.samples.filter((s) => Math.abs(s.t - t) > tolerance);
  const sample: MaskSample = {
    t,
    base: data.bases.length,
    m: translation(d.x, d.y),
    c: 1,
    state: "set",
  };
  return tidy({
    ...data,
    bases: [...data.bases, path],
    samples: [...samples, sample].sort((a, b) => a.t - b.t),
  });
}

/** Le suivi ne vaut plus pour ce tracé (un autre nombre de points) : il repart de zéro. */
export function fitsPath(data: MaskTrackData, points: number): boolean {
  return data.bases.every((b) => b.length === points);
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const STATES: MaskState[] = ["set", "tracked", "low"];

function asVec(value: unknown): Vec2 | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  return finite(v.x) && finite(v.y) ? { x: v.x, y: v.y } : null;
}

function asBezierPoints(value: unknown): BezierPoint[] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > 1024) return null;
  const out: BezierPoint[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const p = item as Record<string, unknown>;
    const position = asVec(p.position);
    if (!position) return null;
    out.push({
      position,
      in_handle: asVec(p.in_handle) ?? { x: 0, y: 0 },
      out_handle: asVec(p.out_handle) ?? { x: 0, y: 0 },
    });
  }
  return out;
}

function asMat(value: unknown): Mat3 | null {
  return Array.isArray(value) && value.length === 9 && value.every(finite) ? value : null;
}

/** Un suivi gardé, s'il a la forme attendue et la bonne version ; sinon `null`. */
export function asMaskTrackData(value: unknown): MaskTrackData | null {
  if (typeof value !== "object" || value === null) return null;
  const d = value as Record<string, unknown>;
  if (
    d.version !== MASK_FORMAT ||
    typeof d.clip !== "string" ||
    typeof d.media !== "string" ||
    typeof d.mask !== "string" ||
    !MASK_METHODS.includes(d.method as MaskMethod)
  ) {
    return null;
  }
  const source = d.source as Record<string, unknown> | undefined;
  if (!source || !finite(source.width) || !finite(source.height)) return null;
  if (!Array.isArray(d.bases) || !Array.isArray(d.samples)) return null;
  const bases = d.bases.map(asBezierPoints);
  if (bases.some((b) => b === null)) return null;
  const samples: MaskSample[] = [];
  for (const item of d.samples) {
    if (typeof item !== "object" || item === null) return null;
    const s = item as Record<string, unknown>;
    const m = asMat(s.m);
    if (!finite(s.t) || !finite(s.base) || !m || !finite(s.c)) return null;
    if (!STATES.includes(s.state as MaskState) || s.base < 0 || s.base >= bases.length) return null;
    samples.push({ t: s.t, base: s.base, m, c: s.c, state: s.state as MaskState });
  }
  return {
    version: MASK_FORMAT,
    clip: d.clip,
    media: d.media,
    mask: d.mask,
    method: d.method as MaskMethod,
    source: { width: source.width, height: source.height },
    bases: bases as BezierPoint[][],
    samples,
  };
}

/** Matrice arrondie (un message de Bobine pèse 64 Ko au plus) : précision selon le terme. */
function roundMat(m: Mat3): Mat3 {
  const digits = [6, 6, 3, 6, 6, 3, 9, 9, 6];
  return m.map((v, i) => Number(v.toFixed(digits[i] ?? 6)));
}

/** Un suivi qui tient dans un message (`bobine.post`) : `budget` caractères de JSON au plus. */
export function maskView(data: MaskTrackData, budget = 56_000): MaskTrackData {
  const rounded: MaskTrackData = {
    ...data,
    samples: data.samples.map((s) => ({ ...s, m: roundMat(s.m), c: Math.round(s.c * 100) / 100 })),
  };
  const size = JSON.stringify(rounded).length;
  if (size <= budget) return rounded;
  // Trop long : une image sur `stride` (les tracés posés à la main restent), assez pour l'aperçu.
  const stride = Math.ceil(size / budget) + 1;
  return tidy({
    ...rounded,
    samples: rounded.samples.filter((s, i) => i % stride === 0 || s.state === "set"),
  });
}

// ── Appliquer ────────────────────────────────────────────────────────────────────────────────

/** Commandes par proposition au plus (`LIMITS.commandsPerTransaction`). */
export const MAX_COMMANDS = 500;
const LINEAR: Easing = { type: "linear" };

/**
 * Les images clés du tracé, une par image suivie : celles du masque comprises dans la plage
 * suivie sont retirées, les autres gardées. Plus d'images que la limite d'une proposition :
 * une image sur `stride` (et la dernière). `null` : rien à poser.
 */
export function maskCommands(
  clip: Clip,
  mask: Mask,
  data: MaskTrackData,
  timing: ClipTiming,
): { commands: PluginCommand[]; keys: number; stride: number } | null {
  const keyed = data.samples.flatMap((s) => {
    const local = localAt(timing, s.t);
    return local === null ? [] : [{ local, path: pathOf(data, s) }];
  });
  // Deux images sur le même instant du clip (vitesse > 1) : la dernière gagne.
  const byTime = new Map(keyed.map((k) => [k.local, k.path]));
  const times = [...byTime.keys()].sort((a, b) => a - b);
  const first = times[0];
  const last = times[times.length - 1];
  if (first === undefined || last === undefined) return null;
  const prop = { mask: { mask: mask.id, param: "path" as const } };
  const removed: PluginCommand[] =
    mask.path.type === "keyframed"
      ? mask.path.value
          .filter((k) => k.time >= first && k.time <= last && !byTime.has(k.time))
          .map((k) => ({ type: "RemoveKeyframe", clip: clip.id, prop, time: k.time }))
      : [];
  const room = MAX_COMMANDS - removed.length;
  if (room < 2) return null;
  const stride = Math.max(1, Math.ceil(times.length / room));
  const chosen = times.filter((_, i) => i % stride === 0 || i === times.length - 1);
  const set: PluginCommand[] = chosen.map((time) => ({
    type: "SetMaskPath",
    clip: clip.id,
    mask: mask.id,
    path: { closed: true, points: byTime.get(time) ?? [] },
    time,
    easing: LINEAR,
  }));
  return { commands: [...removed, ...set], keys: chosen.length, stride };
}

// ── Messages entre le panneau et la logique ──────────────────────────────────────────────────

export type MaskDirection = "forward" | "backward";

export type MaskMessage =
  | { type: "mask-open"; clip: string; mask: string }
  | { type: "mask-method"; clip: string; mask: string; method: MaskMethod }
  | {
      type: "mask-run";
      clip: string;
      mask: string;
      direction: MaskDirection;
      steps: number | null;
      from: number;
    }
  | { type: "mask-set"; clip: string; mask: string; t: number; dx: number; dy: number }
  | { type: "mask-apply"; clip: string; mask: string }
  | { type: "mask"; view: MaskTrackData };

/** Un message du suivi de masque, s'il a la forme attendue (le reste est ignoré). */
export function asMaskMessage(data: unknown): MaskMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "mask") {
    const view = asMaskTrackData(m.view);
    return view ? { type: "mask", view } : null;
  }
  if (typeof m.clip !== "string" || typeof m.mask !== "string") return null;
  const { clip, mask } = m as { clip: string; mask: string };
  switch (m.type) {
    case "mask-open":
      return { type: "mask-open", clip, mask };
    case "mask-apply":
      return { type: "mask-apply", clip, mask };
    case "mask-method":
      return MASK_METHODS.includes(m.method as MaskMethod)
        ? { type: "mask-method", clip, mask, method: m.method as MaskMethod }
        : null;
    case "mask-set":
      if (!finite(m.t) || !finite(m.dx) || !finite(m.dy)) return null;
      return { type: "mask-set", clip, mask, t: m.t, dx: m.dx, dy: m.dy };
    case "mask-run": {
      if (m.direction !== "forward" && m.direction !== "backward") return null;
      if (!finite(m.from)) return null;
      if (m.steps !== null && !(finite(m.steps) && m.steps >= 1)) return null;
      return {
        type: "mask-run",
        clip,
        mask,
        direction: m.direction,
        steps: m.steps as number | null,
        from: m.from,
      };
    }
    default:
      return null;
  }
}
