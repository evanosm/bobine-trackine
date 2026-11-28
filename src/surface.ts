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

/** Ce que Trackine garde d'un suivi de surface (programme natif, `track_save`). */
export type SurfaceData = {
  version: typeof SURFACE_FORMAT;
  clip: string;
  media: string;
  source: Size;
  samples: SurfaceSample[];
};

/** Clé du suivi de surface : celle du suivi de points du même clip (`trackKey`), marquée. */
export const surfaceKey = (trackKey: string): string => `${trackKey}|surface`;

export function emptySurface(clip: string, media: string, source: Size): SurfaceData {
  return { version: SURFACE_FORMAT, clip, media, source, samples: [] };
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
    version: SURFACE_FORMAT,
    clip: d.clip,
    media: d.media,
    source: { width: source.width, height: source.height },
    samples,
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
  return value as SurfaceView;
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
