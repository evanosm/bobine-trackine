// Suivre une surface (fonctions pures, testées) : quatre coins posés sur l'image d'un clip vidéo
// (un écran, une affiche, un panneau), suivis image par image en homographie par le programme
// natif (`track_surface`). Ce fichier tient le format gardé (version 1), la vue envoyée au
// panneau, les messages entre le panneau et la logique, et la géométrie des sorties (centre de la
// surface, homographie, masque déformé).
import type { BezierPath, BezierPoint, Vec2 } from "@bobine/plugin-sdk";
import { type Sample, simplify } from "./keyframes";
import type { Direction } from "./trackMessages";

export const SURFACE_FORMAT = 1;

type Size = { width: number; height: number };

/** Quatre coins, en pixels de la source : haut gauche, haut droite, bas droite, bas gauche. */
export type Quad = [Vec2, Vec2, Vec2, Vec2];

/** `set` : posée ou corrigée à la main ; sinon ce que dit le suivi à cette image. */
export type SurfaceState = "set" | "reliable" | "doubtful";

/** La surface à un instant du média (secondes), `c` = confiance de 0 à 1. */
export type SurfaceSample = { t: number; q: Quad; c: number; state: SurfaceState };

/**
 * Ce que le moteur cherche d'une image à l'autre (`motion` de `track_surface`) : la position seule,
 * plus l'échelle et la rotation, plus le cisaillement, ou toute la perspective (défaut).
 */
export type SurfaceMotion = "translation" | "similarity" | "affine" | "perspective";
export const SURFACE_MOTIONS: SurfaceMotion[] = [
  "translation",
  "similarity",
  "affine",
  "perspective",
];

/** Recherche d'un grand mouvement, en % du plus grand côté de l'image (défaut du moteur : 6 %). */
export const SURFACE_SEARCH = 6;
export const SURFACE_SEARCH_MAX = 40;
/** Zones exclues au plus (le moteur en accepte 32), sommets par zone. */
export const MAX_EXCLUDE = 16;
export const MAX_EXCLUDE_POINTS = 64;

/**
 * Une zone exclue : un polygone DANS la surface, en coordonnées de la surface (0 à 1 de son bord
 * gauche à son bord droit, de son haut à son bas) : elle suit la surface d'une image à l'autre.
 */
export type ExcludeZone = Vec2[];

/** Ce que Trackine garde d'un suivi de surface (programme natif, `track_save`). */
export type SurfaceData = {
  version: typeof SURFACE_FORMAT;
  clip: string;
  media: string;
  source: Size;
  samples: SurfaceSample[];
  /** Réglages du suivi (absents des suivis gardés avant la 2.2 : valeurs par défaut). */
  motion: SurfaceMotion;
  search: number;
  exclude: ExcludeZone[];
};

/** Clé du suivi de surface : celle du suivi de points du même clip (`trackKey`), marquée. */
export const surfaceKey = (trackKey: string): string => `${trackKey}|surface`;

export function emptySurface(clip: string, media: string, source: Size): SurfaceData {
  return {
    version: SURFACE_FORMAT,
    clip,
    media,
    source,
    samples: [],
    motion: "perspective",
    search: SURFACE_SEARCH,
    exclude: [],
  };
}

/** Le quadrilatère unité : la surface dans ses propres coordonnées. */
const UNIT: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

/** Une zone exclue posée sur la surface `q` (pixels de la source). */
export function zoneOnQuad(zone: ExcludeZone, q: Quad): Vec2[] {
  const h = homographyOf(UNIT, q);
  return h ? zone.map((p) => applyHomography(h, p)) : [];
}

/** Un polygone dessiné sur la surface `q` (pixels de la source), en coordonnées de la surface. */
export function zoneFromQuad(polygon: Vec2[], q: Quad): ExcludeZone | null {
  const h = homographyOf(q, UNIT);
  if (!h || polygon.length < 3) return null;
  const r = (v: number) => Math.round(v * 10_000) / 10_000;
  return polygon.map((p) => {
    const u = applyHomography(h, p);
    return { x: r(u.x), y: r(u.y) };
  });
}

/** Zones bien formées (3 à `MAX_EXCLUDE_POINTS` sommets finis), `MAX_EXCLUDE` au plus. */
export function asZones(value: unknown): ExcludeZone[] | null {
  if (!Array.isArray(value) || value.length > MAX_EXCLUDE) return null;
  const zones: ExcludeZone[] = [];
  for (const z of value as unknown[]) {
    if (!Array.isArray(z) || z.length < 3 || z.length > MAX_EXCLUDE_POINTS) return null;
    const points = z.map(asVec);
    if (!points.every((p): p is Vec2 => p !== null)) return null;
    zones.push(points);
  }
  return zones;
}

const clampSearch = (v: number) => Math.min(SURFACE_SEARCH_MAX, Math.max(1, v));

/**
 * Paramètres facultatifs de `track_surface` pour la surface `q` (pixels de la source) analysée
 * dans un lot (`k` : pixels du lot par pixel de la source) : modèle, rayon de recherche et zones
 * exclues en pixels du lot.
 */
export function surfaceParams(
  data: Pick<SurfaceData, "motion" | "search" | "exclude">,
  q: Quad,
  k: { x: number; y: number },
  lot: Size,
): { motion: SurfaceMotion; search: number; exclude?: number[][][] } {
  const search = Math.round((clampSearch(data.search) / 100) * Math.max(lot.width, lot.height));
  const exclude = data.exclude
    .map((zone) => zoneOnQuad(zone, q).map((p) => toLot(p, k)))
    .filter((poly) => poly.length >= 3)
    .map((poly) => poly.map((p) => [p.x, p.y]));
  return { motion: data.motion, search, ...(exclude.length > 0 ? { exclude } : {}) };
}

/** Réglages d'un suivi gardé ou d'une vue : ceux qui sont bien formés, les défauts sinon. */
function surfaceSettings(
  d: Record<string, unknown>,
): Pick<SurfaceData, "motion" | "search" | "exclude"> {
  const motion = SURFACE_MOTIONS.find((m) => m === d.motion) ?? "perspective";
  const search = isNumber(d.search) ? clampSearch(d.search) : SURFACE_SEARCH;
  return { motion, search, exclude: asZones(d.exclude ?? []) ?? [] };
}

/** Surface posée par défaut : un rectangle au milieu de l'image, la moitié de sa largeur. */
export function defaultQuad(source: Size): Quad {
  const w = source.width * 0.25;
  const h = source.height * 0.25;
  const cx = source.width / 2;
  const cy = source.height / 2;
  return [
    { x: cx - w, y: cy - h },
    { x: cx + w, y: cy - h },
    { x: cx + w, y: cy + h },
    { x: cx - w, y: cy + h },
  ];
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function asVec(v: unknown): Vec2 | null {
  if (typeof v !== "object" || v === null) return null;
  const p = v as Record<string, unknown>;
  return isNumber(p.x) && isNumber(p.y) ? { x: p.x, y: p.y } : null;
}

export function asQuad(v: unknown): Quad | null {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const q = v.map(asVec);
  return q.every((p) => p !== null) ? (q as Quad) : null;
}

const STATES: SurfaceState[] = ["set", "reliable", "doubtful"];

/** Un suivi gardé, s'il a la forme attendue et la bonne version ; sinon `null`. */
export function asSurfaceData(value: unknown): SurfaceData | null {
  if (typeof value !== "object" || value === null) return null;
  const d = value as Record<string, unknown>;
  const source = d.source as Record<string, unknown> | undefined;
  if (d.version !== SURFACE_FORMAT || typeof d.clip !== "string" || typeof d.media !== "string") {
    return null;
  }
  if (!source || !isNumber(source.width) || !isNumber(source.height)) return null;
  if (!Array.isArray(d.samples)) return null;
  const samples: SurfaceSample[] = [];
  for (const s of d.samples as unknown[]) {
    if (typeof s !== "object" || s === null) return null;
    const r = s as Record<string, unknown>;
    const q = asQuad(r.q);
    const state = STATES.find((x) => x === r.state);
    if (!q || !isNumber(r.t) || !isNumber(r.c) || !state) return null;
    samples.push({ t: r.t, q, c: r.c, state });
  }
  return {
    ...emptySurface(d.clip, d.media, { width: source.width, height: source.height }),
    samples,
    ...surfaceSettings(d),
  };
}

/** La surface à l'instant `t` (à `tolerance` près), ou `null`. */
export function surfaceAt(
  samples: SurfaceSample[],
  t: number,
  tolerance: number,
): SurfaceSample | null {
  let best: SurfaceSample | null = null;
  for (const s of samples) {
    if (Math.abs(s.t - t) <= tolerance && (!best || Math.abs(s.t - t) < Math.abs(best.t - t))) {
      best = s;
    }
  }
  return best;
}

/** La surface la plus proche de `t` (pour la dessiner estompée là où elle n'est pas suivie). */
export function nearestSurface(samples: SurfaceSample[], t: number): SurfaceSample | null {
  let best: SurfaceSample | null = null;
  for (const s of samples) if (!best || Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
  return best;
}

/** Pose (ou corrige) la surface à l'instant `t` : une position `set`, les autres gardées. */
export function setSurface(
  samples: SurfaceSample[],
  t: number,
  q: Quad,
  tolerance: number,
): SurfaceSample[] {
  const kept = samples.filter((s) => Math.abs(s.t - t) > tolerance);
  kept.push({ t, q, c: 1, state: "set" });
  return kept.sort((a, b) => a.t - b.t);
}

/** Le suivi continue après `t` : une correction à `t` relance l'analyse depuis là. */
export function hasSurfaceAfter(samples: SurfaceSample[], t: number, tolerance: number): boolean {
  return samples.some((s) => s.t > t + tolerance && s.state !== "set");
}

/** Pixels de la source → pixels du lot (centres de pixels alignés), et l'inverse. */
export function toLot(p: Vec2, k: { x: number; y: number }): Vec2 {
  return { x: (p.x + 0.5) * k.x - 0.5, y: (p.y + 0.5) * k.y - 0.5 };
}

export function fromLot(p: Vec2, k: { x: number; y: number }): Vec2 {
  return { x: (p.x + 0.5) / k.x - 0.5, y: (p.y + 0.5) / k.y - 0.5 };
}

/** Rapport pixels du lot / pixels de la source, sur chaque axe. */
export function lotScale(source: Size, lot: Size): { x: number; y: number } {
  return { x: lot.width / source.width, y: lot.height / source.height };
}

/** Réponse de `track_surface` (pixels du lot, instants du média). */
export type SurfaceResult = {
  width: number;
  height: number;
  start: number;
  lost: boolean;
  frames: { t: number; corners: number[][]; confidence: number; state: string }[];
};

/**
 * Pose le résultat d'une analyse dans le suivi : les surfaces de l'intervalle analysé (image de
 * départ exclue) sont remplacées par les nouvelles ; le reste est gardé.
 */
export function mergeSurface(
  samples: SurfaceSample[],
  result: SurfaceResult,
  range: { from: number; to: number },
  k: { x: number; y: number },
  tolerance: number,
): SurfaceSample[] {
  const lo = Math.min(range.from, range.to);
  const hi = Math.max(range.from, range.to);
  const kept = samples.filter(
    (s) =>
      Math.abs(s.t - result.start) <= tolerance || s.t < lo - tolerance || s.t > hi + tolerance,
  );
  for (const f of result.frames) {
    const corners = f.corners.map(([x, y]) => fromLot({ x: x ?? 0, y: y ?? 0 }, k));
    const q = asQuad(corners);
    if (!q) continue;
    kept.push({
      t: f.t,
      q,
      c: Math.min(1, Math.max(0, f.confidence)),
      state: f.state === "doubtful" ? "doubtful" : "reliable",
    });
  }
  return kept.sort((a, b) => a.t - b.t);
}

// ── Vue du panneau ───────────────────────────────────────────────────────────────────────────

/** Vue d'un suivi de surface pour le panneau (un message fait 64 Ko au plus). */
export type SurfaceView = {
  clip: string;
  source: Size;
  /** Instants en millisecondes, coins au dixième de pixel (8 nombres par image), confiance en %. */
  t: number[];
  q: number[];
  c: number[];
  /** Une lettre par image : `s` posée, `r` fiable, `d` douteuse. */
  s: string;
  /** Réglages du suivi (`SurfaceData`). */
  motion: SurfaceMotion;
  search: number;
  exclude: ExcludeZone[];
};

/** Images gardées au plus dans une vue (une sur `n` au-delà ; les surfaces posées restent). */
export const SURFACE_VIEW_SAMPLES = 1000;

const LETTER: Record<SurfaceState, string> = { set: "s", reliable: "r", doubtful: "d" };
const STATE_OF: Record<string, SurfaceState> = { s: "set", r: "reliable", d: "doubtful" };

export function surfaceView(data: SurfaceData): SurfaceView {
  const stride = Math.max(1, Math.ceil(data.samples.length / SURFACE_VIEW_SAMPLES));
  const kept = data.samples.filter((s, i) => i % stride === 0 || s.state === "set");
  return {
    clip: data.clip,
    source: data.source,
    t: kept.map((s) => Math.round(s.t * 1000)),
    q: kept.flatMap((s) => s.q.flatMap((p) => [Math.round(p.x * 10), Math.round(p.y * 10)])),
    c: kept.map((s) => Math.round(s.c * 100)),
    s: kept.map((s) => LETTER[s.state]).join(""),
    motion: data.motion,
    search: data.search,
    exclude: data.exclude,
  };
}

export function samplesOfView(view: SurfaceView): SurfaceSample[] {
  return view.t.map((t, i) => {
    const v = (k: number) => (view.q[i * 8 + k] ?? 0) / 10;
    return {
      t: t / 1000,
      q: [
        { x: v(0), y: v(1) },
        { x: v(2), y: v(3) },
        { x: v(4), y: v(5) },
        { x: v(6), y: v(7) },
      ],
      c: (view.c[i] ?? 0) / 100,
      state: STATE_OF[view.s[i] ?? "r"] ?? "reliable",
    };
  });
}

export function asSurfaceView(value: unknown): SurfaceView | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const source = v.source as Record<string, unknown> | undefined;
  if (typeof v.clip !== "string" || !source || !isNumber(source.width)) return null;
  if (!isNumber(source.height) || typeof v.s !== "string") return null;
  const arrays = [v.t, v.q, v.c];
  if (!arrays.every((a) => Array.isArray(a) && a.every(isNumber))) return null;
  const n = (v.t as number[]).length;
  if ((v.q as number[]).length !== n * 8 || (v.c as number[]).length !== n || v.s.length !== n) {
    return null;
  }
  return { ...(value as SurfaceView), ...surfaceSettings(v) };
}

// ── Messages ─────────────────────────────────────────────────────────────────────────────────

/** Où va la surface : les coins d'un clip, un nul au centre, ou un masque du clip suivi. */
export type SurfaceOutput =
  | { kind: "corners"; target: string }
  | { kind: "null" }
  | { kind: "mask"; mask: string };

export type SurfaceOutputKind = SurfaceOutput["kind"];
export const SURFACE_OUTPUTS: SurfaceOutputKind[] = ["corners", "null", "mask"];

export type SurfaceMessage =
  | { type: "surface-open"; clip: string }
  | { type: "surface-set"; clip: string; t: number; q: Quad }
  | { type: "surface-run"; clip: string; direction: Direction; steps: number | null; from: number }
  | { type: "surface-apply"; clip: string; output: SurfaceOutput; at: number }
  /** Modèle et recherche du suivi (seuls ceux donnés changent). */
  | { type: "surface-settings"; clip: string; motion?: SurfaceMotion; search?: number }
  /** Toutes les zones exclues (la liste remplace la précédente). */
  | { type: "surface-exclude"; clip: string; exclude: ExcludeZone[] }
  /** Retrouver la surface après une perte (XFeat), à partir de la dernière image sûre avant `from`. */
  | { type: "surface-recover"; clip: string; from: number }
  | { type: "surface"; view: SurfaceView };

function asSurfaceOutput(value: unknown): SurfaceOutput | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  if (o.kind === "null") return { kind: "null" };
  if (o.kind === "corners" && typeof o.target === "string") {
    return { kind: "corners", target: o.target };
  }
  if (o.kind === "mask" && typeof o.mask === "string") return { kind: "mask", mask: o.mask };
  return null;
}

/** Un message du suivi de surface, s'il a la forme attendue (le reste est ignoré). */
export function asSurfaceMessage(data: unknown): SurfaceMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "surface") {
    const view = asSurfaceView(m.view);
    return view ? { type: "surface", view } : null;
  }
  if (typeof m.clip !== "string") return null;
  const clip = m.clip;
  switch (m.type) {
    case "surface-open":
      return { type: "surface-open", clip };
    case "surface-set": {
      const q = asQuad(m.q);
      return q && isNumber(m.t) ? { type: "surface-set", clip, t: m.t, q } : null;
    }
    case "surface-run": {
      if (m.direction !== "forward" && m.direction !== "backward") return null;
      if (!isNumber(m.from)) return null;
      const steps = m.steps === null ? null : isNumber(m.steps) && m.steps >= 1 ? m.steps : -1;
      if (steps === -1) return null;
      return { type: "surface-run", clip, direction: m.direction, steps, from: m.from };
    }
    case "surface-apply": {
      const output = asSurfaceOutput(m.output);
      return output && isNumber(m.at) ? { type: "surface-apply", clip, output, at: m.at } : null;
    }
    case "surface-settings": {
      const motion = SURFACE_MOTIONS.find((x) => x === m.motion);
      const search = isNumber(m.search) ? clampSearch(m.search) : undefined;
      if (!motion && search === undefined) return null;
      return {
        type: "surface-settings",
        clip,
        ...(motion ? { motion } : {}),
        ...(search !== undefined ? { search } : {}),
      };
    }
    case "surface-exclude": {
      const exclude = asZones(m.exclude);
      return exclude ? { type: "surface-exclude", clip, exclude } : null;
    }
    case "surface-recover":
      return isNumber(m.from) ? { type: "surface-recover", clip, from: m.from } : null;
    default:
      return null;
  }
}

// ── Géométrie ────────────────────────────────────────────────────────────────────────────────

/** Homographie 3 × 3 rangée par lignes, dernier coefficient à 1. */
export type Homography = number[];

/**
 * L'homographie qui envoie les quatre coins de `from` sur ceux de `to` (système 8 × 8 résolu par
 * élimination de Gauss), ou `null` si trois coins sont alignés.
 */
export function homographyOf(from: Quad, to: Quad): Homography | null {
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i] as Vec2;
    const { x: u, y: v } = to[i] as Vec2;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) {
      if (Math.abs(a[r]?.[col] ?? 0) > Math.abs(a[pivot]?.[col] ?? 0)) pivot = r;
    }
    const p = a[pivot] as number[];
    if (Math.abs(p[col] ?? 0) < 1e-12) return null;
    [a[col], a[pivot]] = [p, a[col] as number[]];
    const row = a[col] as number[];
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const other = a[r] as number[];
      const f = (other[col] ?? 0) / (row[col] ?? 1);
      for (let c = col; c < 9; c++) other[c] = (other[c] ?? 0) - f * (row[c] ?? 0);
    }
  }
  const h = a.map((row, i) => (row[8] ?? 0) / (row[i] ?? 1));
  return [...h, 1];
}

export function applyHomography(h: Homography, p: Vec2): Vec2 {
  const w = (h[6] ?? 0) * p.x + (h[7] ?? 0) * p.y + (h[8] ?? 1);
  return {
    x: ((h[0] ?? 1) * p.x + (h[1] ?? 0) * p.y + (h[2] ?? 0)) / w,
    y: ((h[3] ?? 0) * p.x + (h[4] ?? 1) * p.y + (h[5] ?? 0)) / w,
  };
}

/** Centre d'une surface vue en perspective : le croisement de ses diagonales. */
export function quadCenter(q: Quad): Vec2 {
  const [a, b, c, d] = q;
  // a + s·(c − a) = b + u·(d − b) : deux équations, deux inconnues.
  const r = { x: c.x - a.x, y: c.y - a.y };
  const s = { x: d.x - b.x, y: d.y - b.y };
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-12) {
    return { x: (a.x + b.x + c.x + d.x) / 4, y: (a.y + b.y + c.y + d.y) / 4 };
  }
  const k = ((b.x - a.x) * s.y - (b.y - a.y) * s.x) / den;
  return { x: a.x + k * r.x, y: a.y + k * r.y };
}

/** Taille et rotation apparentes d'une surface par rapport à `reference` (racine du rapport des
 * aires, angle du bord haut en degrés, sens horaire). */
export function quadMotion(q: Quad, reference: Quad): { scale: number; rotation: number } {
  const area = (p: Quad) =>
    Math.abs(
      p.reduce((sum, a, i) => {
        const b = p[(i + 1) % 4] as Vec2;
        return sum + a.x * b.y - b.x * a.y;
      }, 0) / 2,
    );
  const angle = (p: Quad) => Math.atan2(p[1].y - p[0].y, p[1].x - p[0].x);
  return {
    scale: Math.sqrt(area(q) / (area(reference) || 1)),
    rotation: ((angle(q) - angle(reference)) * 180) / Math.PI,
  };
}

/**
 * Le tracé `path` (pixels de séquence depuis le centre du calque) déformé par `h` (pixels de la
 * source → pixels de la source) : chaque point et l'extrémité de chaque poignée passent par
 * `h`. `fit` = pixels de séquence par pixel de la source, `source` = taille de la source.
 */
export function warpPath(path: BezierPath, h: Homography, fit: number, source: Size): BezierPath {
  const toSource = (p: Vec2) => ({
    x: p.x / fit + source.width / 2,
    y: p.y / fit + source.height / 2,
  });
  const toLayer = (p: Vec2) => ({
    x: (p.x - source.width / 2) * fit,
    y: (p.y - source.height / 2) * fit,
  });
  const move = (p: Vec2) => toLayer(applyHomography(h, toSource(p)));
  const points = path.points.map((point): BezierPoint => {
    const at = move(point.position);
    const handle = (offset: Vec2 | undefined) => {
      if (!offset || (offset.x === 0 && offset.y === 0)) return offset;
      const end = move({ x: point.position.x + offset.x, y: point.position.y + offset.y });
      return { x: end.x - at.x, y: end.y - at.y };
    };
    const out: BezierPoint = { position: at };
    const inHandle = handle(point.in_handle);
    const outHandle = handle(point.out_handle);
    if (inHandle) out.in_handle = inHandle;
    if (outHandle) out.out_handle = outHandle;
    return out;
  });
  return path.closed === undefined ? { points } : { closed: path.closed, points };
}

/** Plus grand écart (pixels) entre deux tracés de même nombre de points. */
function pathDistance(a: BezierPath, b: BezierPath): number {
  let worst = 0;
  const gap = (p?: Vec2, q?: Vec2) =>
    Math.hypot((p?.x ?? 0) - (q?.x ?? 0), (p?.y ?? 0) - (q?.y ?? 0));
  a.points.forEach((p, i) => {
    const q = b.points[i];
    if (!q) return;
    worst = Math.max(
      worst,
      gap(p.position, q.position),
      gap(p.in_handle, q.in_handle),
      gap(p.out_handle, q.out_handle),
    );
  });
  return worst;
}

function lerpPath(a: BezierPath, b: BezierPath, k: number): BezierPath {
  const mix = (p?: Vec2, q?: Vec2): Vec2 => ({
    x: (p?.x ?? 0) + ((q?.x ?? 0) - (p?.x ?? 0)) * k,
    y: (p?.y ?? 0) + ((q?.y ?? 0) - (p?.y ?? 0)) * k,
  });
  return {
    ...a,
    points: a.points.map((p, i) => {
      const q = b.points[i] ?? p;
      return {
        position: mix(p.position, q.position),
        in_handle: mix(p.in_handle, q.in_handle),
        out_handle: mix(p.out_handle, q.out_handle),
      };
    }),
  };
}

/** Tolérance des images clés d'un masque suivi : un quart de pixel de séquence. */
export const MASK_TOLERANCE = 0.25;

/**
 * Images clés d'un tracé suivi, allégées (seules celles que l'interpolation linéaire ne retrouve
 * pas), au plus `max` (une sur deux, puis une sur trois… au-delà).
 */
export function simplifyPaths(samples: Sample<BezierPath>[], max: number): Sample<BezierPath>[] {
  let kept = simplify(samples, pathDistance, lerpPath, MASK_TOLERANCE);
  for (let stride = 2; kept.length > max; stride++) {
    const last = kept[kept.length - 1];
    kept = kept.filter((_, i) => i % stride === 0);
    if (last && kept[kept.length - 1] !== last) kept.push(last);
  }
  return kept;
}

// ── Retrouver une surface perdue (XFeat) ─────────────────────────────────────────────────────

/**
 * Correspondances cohérentes au moins pour croire une surface retrouvée. Banc sur plans réels
 * (`worker/examples/recover_quality.rs`) : au-dessus de 90, le pire coin reste sous 8 px de la
 * surface suivie ; sous 60, il monte jusqu'à 170 px (panneau presque uni, porte derrière une
 * rambarde). Mieux vaut ne rien retrouver qu'une surface fausse.
 */
export const RECOVER_MIN_INLIERS = 60;
/** Part des correspondances de la surface que l'homographie doit expliquer. */
export const RECOVER_MIN_RATIO = 0.3;

/** La dernière surface sûre (posée ou suivie, pas portée par la prédiction) jusqu'à `from`. */
export function recoverAnchor(
  samples: SurfaceSample[],
  from: number,
  tolerance: number,
): SurfaceSample | null {
  let best: SurfaceSample | null = null;
  for (const s of samples) {
    if (s.state !== "doubtful" && s.t <= from + tolerance && (!best || s.t > best.t)) best = s;
  }
  return best;
}

/** Aire signée d'un quadrilatère (positive dans le sens des coins). */
function signedArea(q: Quad): number {
  return (
    q.reduce((sum, a, i) => {
      const b = q[(i + 1) % 4] as Vec2;
      return sum + a.x * b.y - b.x * a.y;
    }, 0) / 2
  );
}

/** Quatre coins dans le même sens de rotation : le quadrilatère ne se croise pas. */
function convex(q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Vec2;
    const b = q[(i + 1) % 4] as Vec2;
    const c = q[(i + 2) % 4] as Vec2;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-9) return false;
    if (sign !== 0 && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return true;
}

/**
 * La surface retrouvée par une paire de `ml_match` (avec `within`) : les coins `quad` de l'image
 * `a` passés par l'homographie a → b, si assez de correspondances la portent et si la forme reste
 * plausible (convexe, même sens, aire entre le quart et le quadruple).
 */
export function recoveredQuad(
  pair: { homography?: number[]; inliers?: number; matches: unknown[] },
  quad: Quad,
): Quad | null {
  const h = pair.homography;
  const inliers = pair.inliers ?? 0;
  if (h?.length !== 9 || !h.every(Number.isFinite)) return null;
  if (inliers < RECOVER_MIN_INLIERS || inliers < RECOVER_MIN_RATIO * pair.matches.length) {
    return null;
  }
  const s = h[8] || 1;
  const moved = quad.map((p) =>
    applyHomography(
      h.map((v) => v / s),
      p,
    ),
  ) as Quad;
  if (!moved.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) || !convex(moved)) {
    return null;
  }
  const before = signedArea(quad);
  const after = signedArea(moved);
  if (Math.sign(before) !== Math.sign(after)) return null;
  const ratio = Math.abs(after / (before || 1));
  return ratio >= 0.25 && ratio <= 4 ? moved : null;
}

/** La première image où la surface est retrouvée, parmi les paires rangées dans l'ordre du temps. */
export function firstRecovery<
  P extends { b: number; tb: number; homography?: number[]; inliers?: number; matches: unknown[] },
>(pairs: P[], quad: Quad): { pair: P; quad: Quad } | null {
  for (const pair of [...pairs].sort((x, y) => x.b - y.b)) {
    const found = recoveredQuad(pair, quad);
    if (found) return { pair, quad: found };
  }
  return null;
}
