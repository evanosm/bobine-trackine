// Suivre la caméra (fonctions pures, testées) : la résolution du programme natif
// (`camera_solve`) gardée par Trackine (format version 1), ses points vus à une image, le choix
// de points (clic, lasso), le rectangle posé sur un plan du décor et ses coins projetés à chaque
// image, les messages entre le panneau et la logique.
//
// Unités : la résolution est en pixels du LOT (images d'analyse) ; le panneau et les sorties
// travaillent en pixels de la SOURCE (`toSource`). Monde : caméra de la première image résolue à
// l'origine, x à droite, y vers le bas, z vers l'avant.
import type { Vec2 } from "@bobine/plugin-sdk";
import { fromLot } from "./surface";
import { frameSize, TRACK_BUDGET } from "./trackPlan";

export const CAMERA_FORMAT = 1;

type Size = { width: number; height: number };
export type Vec3 = [number, number, number];

/** Focale : inconnue mais fixe (le plus juste), connue, ou variable (seulement un vrai zoom). */
export type FocalMode = "unknown" | "known" | "varying";
export const FOCAL_MODES: FocalMode[] = ["unknown", "known", "varying"];
/** Une focale connue se donne en pixels de la source, ou en millimètres avec la largeur du capteur. */
export type FocalUnit = "px" | "mm";
/** Nombre de points suivis par image : moins (plus rapide), ou plus (plus juste sur un décor riche). */
export type Detail = "light" | "normal" | "fine";
export const DETAILS: Detail[] = ["light", "normal", "fine"];
const DETAIL_POINTS: Record<Detail, number> = { light: 250, normal: 500, fine: 1000 };

export type CameraSettings = {
  focal: FocalMode;
  unit: FocalUnit;
  /** Focale connue : pixels de la source (`px`) ou millimètres (`mm`). */
  length: number;
  /** Largeur du capteur en millimètres (focale en `mm`) ; 36 = plein format. */
  sensor: number;
  detail: Detail;
};

export const DEFAULT_CAMERA: CameraSettings = {
  focal: "unknown",
  unit: "mm",
  length: 35,
  sensor: 36,
  detail: "normal",
};

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function asCameraSettings(v: unknown): CameraSettings | null {
  if (typeof v !== "object" || v === null) return null;
  const s = v as Record<string, unknown>;
  const focal = FOCAL_MODES.find((m) => m === s.focal);
  const unit = s.unit === "px" || s.unit === "mm" ? s.unit : null;
  const detail = DETAILS.find((d) => d === s.detail);
  if (!focal || !unit || !detail || !isNumber(s.length) || !isNumber(s.sensor)) return null;
  if (s.length <= 0 || s.sensor <= 0) return null;
  return { focal, unit, length: s.length, sensor: s.sensor, detail };
}

/** Focale en pixels de la source d'après les réglages (millimètres × largeur / capteur). */
export function focalPixels(s: CameraSettings, source: Size): number {
  return s.unit === "px" ? s.length : (s.length / s.sensor) * source.width;
}

/** Paramètres de `camera_solve` (sans le lot) pour ces réglages et ce lot. */
export function solveParams(
  s: CameraSettings,
  source: Size,
  lot: Size,
): { focal_mode: string; focal?: number; points: number } {
  const points = DETAIL_POINTS[s.detail];
  if (s.focal === "varying") return { focal_mode: "varying", points };
  if (s.focal === "unknown") return { focal_mode: "fixed_unknown", points };
  const focal = (focalPixels(s, source) * lot.width) / source.width;
  return { focal_mode: "fixed_known", focal, points };
}

/** Le plus d'images qu'une résolution analyse (les caméras repartent dans un appel de 1 Mo). */
export const CAMERA_MAX_FRAMES = 3000;
/**
 * Côté des images d'analyse : 960 px (sur les plans réels, l'erreur de reprojection est divisée
 * par 2 à 3 par rapport à 480, `docs/qualite.md`), 480 quand le lot serait trop lourd.
 */
export const CAMERA_BOX = 960;
export const CAMERA_BOX_LIGHT = 480;

/** Cadence d'analyse : celle du média (30 au plus), moins quand le clip est long. */
export function cameraFps(
  mediaFps: number,
  seconds: number,
  maxFrames = CAMERA_MAX_FRAMES,
): number {
  const rate = Math.min(30, Math.ceil(mediaFps > 0 ? mediaFps : 30));
  const most = Math.floor(maxFrames / Math.max(seconds, 0.001));
  return Math.max(1, Math.min(rate, most));
}

/**
 * Taille et cadence de l'analyse de la caméra : 960 px si tout le clip tient dans un lot de Bobine
 * à la cadence du média ; sinon 480 px, et une cadence plus basse au-delà de ce que le lot porte.
 */
export function cameraPlan(
  source: Size,
  mediaFps: number,
  seconds: number,
): { box: number; fps: number } {
  const full = cameraFps(mediaFps, seconds);
  const fine = frameSize(source, CAMERA_BOX);
  const count = Math.ceil(Math.max(seconds, 0) * full) + 1;
  if (count * fine.width * fine.height <= TRACK_BUDGET) return { box: CAMERA_BOX, fps: full };
  const light = frameSize(source, CAMERA_BOX_LIGHT);
  const most = Math.min(CAMERA_MAX_FRAMES, Math.floor(TRACK_BUDGET / (light.width * light.height)));
  return { box: CAMERA_BOX_LIGHT, fps: cameraFps(mediaFps, seconds, most) };
}

// ── Résolution gardée ────────────────────────────────────────────────────────────────────────

/** Caméra d'une image : rotation caméra → monde `[w, x, y, z]`, position, focale (pixels du lot). */
export type CameraFrame = {
  t: number;
  rotation: [number, number, number, number];
  position: Vec3;
  focal: number;
  solved: boolean;
};

/** Point du nuage : position, erreur de reprojection (pixels du lot), images où il est vu. */
export type CloudPoint = { position: Vec3; error: number; from: number; to: number };

export type SolveStatus = "solved" | "rotation_only" | "failed";

export type Solve = {
  status: SolveStatus;
  reason: string | null;
  width: number;
  height: number;
  error: { mean: number; rms: number };
  frames: CameraFrame[];
  points: CloudPoint[];
};

/** Réponse brute de `camera_solve` : `seen` = `[image, x, y]` par image où le point est vu. */
export type SolveResult = {
  status: string;
  reason: string | null;
  width: number;
  height: number;
  error: { mean: number; rms: number };
  frames: CameraFrame[];
  points: { position: number[]; error: number; seen: number[][] }[];
};

const round = (v: number, digits: number) => {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
};

/**
 * La résolution telle que Trackine la garde : chaque point ne retient que la première et la
 * dernière image où il est vu (le panneau le reprojette par la caméra), nombres arrondis.
 */
export function compactSolve(r: SolveResult): Solve {
  const status: SolveStatus =
    r.status === "solved" || r.status === "rotation_only" ? r.status : "failed";
  return {
    status,
    reason: r.reason,
    width: r.width,
    height: r.height,
    error: r.error,
    frames: r.frames.map((f) => ({
      t: round(f.t, 4),
      rotation: f.rotation.map((v) => round(v, 6)) as [number, number, number, number],
      position: f.position.map((v) => round(v, 5)) as Vec3,
      focal: round(f.focal, 2),
      solved: f.solved,
    })),
    points: r.points.flatMap((p) => {
      const frames = p.seen.map((s) => s[0] ?? 0);
      if (frames.length === 0 || p.position.length !== 3) return [];
      return [
        {
          position: p.position.map((v) => round(v, 5)) as Vec3,
          error: round(p.error, 2),
          from: Math.min(...frames),
          to: Math.max(...frames),
        },
      ];
    }),
  };
}

export type CameraData = {
  version: typeof CAMERA_FORMAT;
  clip: string;
  media: string;
  source: Size;
  settings: CameraSettings;
  /** Plage du média analysée (secondes) : une autre plage demande une nouvelle résolution. */
  range: { start: number; end: number } | null;
  solve: Solve | null;
};

/** Clé de la caméra : celle du suivi de points du même clip (`trackKey`), marquée. */
export const cameraKey = (trackKey: string): string => `${trackKey}|camera`;

export function emptyCamera(clip: string, media: string, source: Size): CameraData {
  return {
    version: CAMERA_FORMAT,
    clip,
    media,
    source,
    settings: DEFAULT_CAMERA,
    range: null,
    solve: null,
  };
}

function asSolve(v: unknown): Solve | null {
  if (typeof v !== "object" || v === null) return null;
  const s = v as Record<string, unknown>;
  const status = ["solved", "rotation_only", "failed"].find((x) => x === s.status);
  const error = s.error as Record<string, unknown> | undefined;
  if (!status || !isNumber(s.width) || !isNumber(s.height) || !error) return null;
  if (!Array.isArray(s.frames) || !Array.isArray(s.points)) return null;
  const vec = (a: unknown, n: number) => Array.isArray(a) && a.length === n && a.every(isNumber);
  const framesOk = (s.frames as unknown[]).every((f) => {
    const r = f as Record<string, unknown>;
    return (
      typeof f === "object" &&
      f !== null &&
      isNumber(r.t) &&
      vec(r.rotation, 4) &&
      vec(r.position, 3) &&
      isNumber(r.focal) &&
      typeof r.solved === "boolean"
    );
  });
  const pointsOk = (s.points as unknown[]).every((p) => {
    const r = p as Record<string, unknown>;
    return (
      typeof p === "object" &&
      p !== null &&
      vec(r.position, 3) &&
      isNumber(r.error) &&
      isNumber(r.from) &&
      isNumber(r.to)
    );
  });
  if (!framesOk || !pointsOk) return null;
  return v as Solve;
}

/** Une caméra gardée, si elle a la forme attendue et la bonne version ; sinon `null`. */
export function asCameraData(value: unknown): CameraData | null {
  if (typeof value !== "object" || value === null) return null;
  const d = value as Record<string, unknown>;
  const source = d.source as Record<string, unknown> | undefined;
  if (d.version !== CAMERA_FORMAT || typeof d.clip !== "string" || typeof d.media !== "string") {
    return null;
  }
  if (!source || !isNumber(source.width) || !isNumber(source.height)) return null;
  const settings = asCameraSettings(d.settings);
  if (!settings) return null;
  const range = d.range as Record<string, unknown> | null | undefined;
  const solve = d.solve === null ? null : asSolve(d.solve);
  if (d.solve !== null && !solve) return null;
  return {
    version: CAMERA_FORMAT,
    clip: d.clip,
    media: d.media,
    source: { width: source.width, height: source.height },
    settings,
    range:
      range && isNumber(range.start) && isNumber(range.end)
        ? { start: range.start, end: range.end }
        : null,
    solve,
  };
}

// ── Projection ───────────────────────────────────────────────────────────────────────────────

/** Rotation caméra → monde (matrice 3 × 3 par lignes) d'un quaternion `[w, x, y, z]`. */
export function rotationMatrix(q: [number, number, number, number]): number[] {
  const n = Math.hypot(...q) || 1;
  const [w, x, y, z] = q.map((v) => v / n) as [number, number, number, number];
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    2 * (x * y + w * z),
    1 - 2 * (x * x + z * z),
    2 * (y * z - w * x),
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    1 - 2 * (x * x + y * y),
  ];
}

/** Le point `x` du monde dans le repère de la caméra (z = profondeur). */
export function toCamera(cam: CameraFrame, x: Vec3): Vec3 {
  const r = rotationMatrix(cam.rotation);
  const d = [x[0] - cam.position[0], x[1] - cam.position[1], x[2] - cam.position[2]];
  // Monde → caméra = transposée de caméra → monde.
  const at = (i: number) =>
    (r[i] ?? 0) * (d[0] ?? 0) + (r[i + 3] ?? 0) * (d[1] ?? 0) + (r[i + 6] ?? 0) * (d[2] ?? 0);
  return [at(0), at(1), at(2)];
}

/** Pixel (du lot) du point `x` vu par `cam`, ou `null` derrière la caméra. */
export function project(cam: CameraFrame, lot: Size, x: Vec3): Vec2 | null {
  const [cx, cy, cz] = toCamera(cam, x);
  if (cz <= 1e-9) return null;
  return {
    x: (cam.focal * cx) / cz + (lot.width - 1) / 2,
    y: (cam.focal * cy) / cz + (lot.height - 1) / 2,
  };
}

/** Rayon du monde (origine, direction) qui passe par le pixel `p` (du lot) de `cam`. */
export function rayThrough(cam: CameraFrame, lot: Size, p: Vec2): { from: Vec3; dir: Vec3 } {
  const r = rotationMatrix(cam.rotation);
  const v = [(p.x - (lot.width - 1) / 2) / cam.focal, (p.y - (lot.height - 1) / 2) / cam.focal, 1];
  const dir = [0, 1, 2].map(
    (i) => (r[3 * i] ?? 0) * (v[0] ?? 0) + (r[3 * i + 1] ?? 0) * (v[1] ?? 0) + (r[3 * i + 2] ?? 0),
  ) as Vec3;
  return { from: cam.position, dir };
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** Où le rayon coupe le plan (point, normale), ou `null` s'il lui est parallèle ou le fuit. */
export function hitPlane(
  ray: { from: Vec3; dir: Vec3 },
  plane: { origin: Vec3; normal: Vec3 },
): Vec3 | null {
  const den = dot(plane.normal, ray.dir);
  if (Math.abs(den) < 1e-12) return null;
  const k = dot(plane.normal, add(plane.origin, ray.from, -1)) / den;
  return k > 0 ? add(ray.from, ray.dir, k) : null;
}

/** L'image du lot la plus proche de l'instant `t` du média. */
export function frameIndexAt(frames: CameraFrame[], t: number): number {
  let best = 0;
  frames.forEach((f, i) => {
    if (Math.abs(f.t - t) < Math.abs((frames[best]?.t ?? Infinity) - t)) best = i;
  });
  return best;
}

/** Un point du nuage tel que le panneau le dessine : son numéro, sa place (source), son erreur. */
export type ShownPoint = { i: number; x: number; y: number; e: number };

/** Points vus à l'image `index`, reprojetés en pixels de la source (erreur en pixels du lot). */
export function pointsAt(solve: Solve, source: Size, index: number): ShownPoint[] {
  const cam = solve.frames[index];
  if (!cam) return [];
  const lot = { width: solve.width, height: solve.height };
  const k = { x: lot.width / source.width, y: lot.height / source.height };
  const out: ShownPoint[] = [];
  solve.points.forEach((p, i) => {
    if (index < p.from || index > p.to) return;
    const at = project(cam, lot, p.position);
    if (!at) return;
    const s = fromLot(at, k);
    out.push({ i, x: Math.round(s.x * 10) / 10, y: Math.round(s.y * 10) / 10, e: p.error });
  });
  return out;
}

/** Couleur d'un point selon son erreur de reprojection : bon, moyen, mauvais. */
export type ErrorLevel = "good" | "fair" | "poor";
export function errorLevel(error: number): ErrorLevel {
  return error < 0.5 ? "good" : error < 1 ? "fair" : "poor";
}

// ── Choix de points ──────────────────────────────────────────────────────────────────────────

/** Le point dessiné le plus proche de `p` à moins de `radius`, ou `null`. */
export function pickPoint(shown: ShownPoint[], p: Vec2, radius: number): number | null {
  let best: ShownPoint | null = null;
  let distance = radius;
  for (const s of shown) {
    const d = Math.hypot(s.x - p.x, s.y - p.y);
    if (d <= distance) {
      distance = d;
      best = s;
    }
  }
  return best ? best.i : null;
}

/** Le point `p` est dans le polygone `poly` (règle du nombre de croisements). */
export function insidePolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i] as Vec2;
    const b = poly[j] as Vec2;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Points pris par un lasso. */
export function lassoPoints(shown: ShownPoint[], lasso: Vec2[]): number[] {
  if (lasso.length < 3) return [];
  return shown.filter((s) => insidePolygon(s, lasso)).map((s) => s.i);
}

/**
 * Nouvelle sélection : un clic remplace (ou vide), Maj+clic ajoute ou retire le point, un lasso
 * remplace (ou ajoute avec Maj).
 */
export function nextSelection(current: number[], picked: number[], add: boolean): number[] {
  if (!add) return [...new Set(picked)];
  const out = new Set(current);
  if (picked.length === 1) {
    const [only] = picked as [number];
    if (out.has(only)) out.delete(only);
    else out.add(only);
  } else for (const i of picked) out.add(i);
  return [...out];
}

// ── Plan et rectangle ────────────────────────────────────────────────────────────────────────

/**
 * Plan du décor ajusté sur les points choisis (`camera_plane`) et ce qu'il faut pour y poser un
 * rectangle : axes du plan (droite et bas vus de l'image de référence) et côté par défaut.
 */
export type Plane = {
  origin: Vec3;
  normal: Vec3;
  u: Vec3;
  v: Vec3;
  center: Vec3;
  side: number;
};

/** Le rectangle réglé dans le panneau : centre sur le plan, taille (% du côté par défaut), angle. */
export type PlaneRect = { center: Vec3; size: number; ratio: number; angle: number };

/** Réponse utile de `camera_plane` → le plan et ses axes (rectangle par défaut sans rotation). */
export function planeOf(answer: {
  plane: { origin: number[]; normal: number[] };
  rect: { center: number[]; width: number; corners: number[][] };
}): Plane | null {
  const v3 = (a: number[] | undefined): Vec3 | null =>
    a && a.length === 3 && a.every(isNumber) ? (a as Vec3) : null;
  const origin = v3(answer.plane.origin);
  const normal = v3(answer.plane.normal);
  const center = v3(answer.rect.center);
  const [c0, c1, , c3] = answer.rect.corners.map((c) => v3(c));
  if (!origin || !normal || !center || !c0 || !c1 || !c3) return null;
  const u = add(c1, c0, -1);
  const v = add(c3, c0, -1);
  const lu = norm(u);
  const lv = norm(v);
  if (lu < 1e-12 || lv < 1e-12) return null;
  return {
    origin,
    normal,
    u: [u[0] / lu, u[1] / lu, u[2] / lu],
    v: [v[0] / lv, v[1] / lv, v[2] / lv],
    center,
    side: answer.rect.width,
  };
}

/**
 * Les 4 coins du rectangle dans le monde (haut gauche, haut droite, bas droite, bas gauche) :
 * largeur = côté × taille / 100, hauteur = largeur / `ratio`, tourné de `angle` degrés dans le plan.
 */
export function rectCorners(plane: Plane, rect: PlaneRect): [Vec3, Vec3, Vec3, Vec3] {
  const rad = (rect.angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const a = add(plane.u.map((x) => x * c) as Vec3, plane.v, s);
  const b = add(plane.v.map((x) => x * c) as Vec3, plane.u, -s);
  const hw = (plane.side * rect.size) / 100 / 2;
  const hh = hw / (rect.ratio > 0 ? rect.ratio : 1);
  const at = (i: number, j: number) => add(add(rect.center, a, i * hw), b, j * hh);
  return [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
}

/** Un point du monde, dans le plan (le centre glissé reste dessus). */
export function ontoPlane(plane: Plane, x: Vec3): Vec3 {
  return add(x, plane.normal, -dot(add(x, plane.origin, -1), plane.normal));
}

/**
 * Coins du rectangle à chaque image résolue, en pixels de la source (ordre de l'effet `corner_pin`),
 * instant du média ; une image où un coin passe derrière la caméra est sautée.
 */
export function planeQuads(
  solve: Solve,
  source: Size,
  corners: [Vec3, Vec3, Vec3, Vec3],
): { t: number; q: [Vec2, Vec2, Vec2, Vec2] }[] {
  const lot = { width: solve.width, height: solve.height };
  const k = { x: lot.width / source.width, y: lot.height / source.height };
  return solve.frames.flatMap((cam) => {
    const q = corners.map((x) => project(cam, lot, x));
    if (q.some((p) => p === null)) return [];
    return [{ t: cam.t, q: (q as Vec2[]).map((p) => fromLot(p, k)) as [Vec2, Vec2, Vec2, Vec2] }];
  });
}

/** Lignes d'une grille posée dans le rectangle (`n` cases par côté), chacune par ses deux bouts. */
export function gridLines(corners: [Vec3, Vec3, Vec3, Vec3], n: number): [Vec3, Vec3][] {
  const [tl, tr, br, bl] = corners;
  const lerp = (a: Vec3, b: Vec3, k: number): Vec3 => add(a, add(b, a, -1), k);
  const lines: [Vec3, Vec3][] = [];
  for (let i = 0; i <= n; i++) {
    const k = i / n;
    lines.push([lerp(tl, tr, k), lerp(bl, br, k)]);
    lines.push([lerp(tl, bl, k), lerp(tr, br, k)]);
  }
  return lines;
}

// ── Messages ─────────────────────────────────────────────────────────────────────────────────

/** Ce que le panneau reçoit de la caméra d'un clip (sans le nuage : il demande une image). */
export type CameraView = {
  clip: string;
  settings: CameraSettings;
  status: SolveStatus | null;
  reason: string | null;
  points: number;
  error: number | null;
  /** Largeur et hauteur du lot (`null` sans résolution). */
  lot: Size | null;
};

/** Points vus à une image, et la caméra de cette image (le panneau y dessine et y pose le plan). */
export type CameraFrameView = {
  clip: string;
  index: number;
  t: number;
  camera: CameraFrame;
  points: ShownPoint[];
};

export type CameraOutput =
  | { kind: "nulls"; points: number[] }
  | { kind: "plane"; target: string; points: number[]; rect: PlaneRect };

export type CameraMessage =
  | { type: "camera-open"; clip: string }
  | { type: "camera-settings"; clip: string; settings: CameraSettings }
  | { type: "camera-solve"; clip: string }
  | { type: "camera-frame-get"; clip: string; t: number }
  | { type: "camera-plane-get"; clip: string; points: number[]; reference: number }
  | { type: "camera-apply"; clip: string; output: CameraOutput; reference: number }
  | { type: "camera"; view: CameraView }
  | { type: "camera-frame"; view: CameraFrameView }
  | { type: "camera-plane"; clip: string; points: number[]; plane: Plane | null };

export function cameraView(data: CameraData): CameraView {
  const s = data.solve;
  return {
    clip: data.clip,
    settings: data.settings,
    status: s?.status ?? null,
    reason: s?.reason ?? null,
    points: s?.points.length ?? 0,
    error: s ? s.error.mean : null,
    lot: s ? { width: s.width, height: s.height } : null,
  };
}

const isIndexList = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length <= 1000 && v.every((i) => Number.isInteger(i) && i >= 0);

function asVec3(v: unknown): Vec3 | null {
  return Array.isArray(v) && v.length === 3 && v.every(isNumber) ? (v as Vec3) : null;
}

function asPlaneRect(v: unknown): PlaneRect | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  const center = asVec3(r.center);
  if (!center || !isNumber(r.size) || !isNumber(r.ratio) || !isNumber(r.angle)) return null;
  if (r.size <= 0 || r.ratio <= 0) return null;
  return { center, size: r.size, ratio: r.ratio, angle: r.angle };
}

function asPlane(v: unknown): Plane | null {
  if (typeof v !== "object" || v === null) return null;
  const p = v as Record<string, unknown>;
  const [origin, normal, u, w, center] = [p.origin, p.normal, p.u, p.v, p.center].map(asVec3);
  if (!origin || !normal || !u || !w || !center || !isNumber(p.side)) return null;
  return { origin, normal, u, v: w, center, side: p.side };
}

function asOutput(v: unknown): CameraOutput | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!isIndexList(o.points)) return null;
  if (o.kind === "nulls") return { kind: "nulls", points: o.points };
  const rect = asPlaneRect(o.rect);
  if (o.kind === "plane" && typeof o.target === "string" && rect) {
    return { kind: "plane", target: o.target, points: o.points, rect };
  }
  return null;
}

function asCameraFrame(v: unknown): CameraFrame | null {
  if (typeof v !== "object" || v === null) return null;
  const f = v as Record<string, unknown>;
  const r = f.rotation;
  const ok =
    isNumber(f.t) &&
    Array.isArray(r) &&
    r.length === 4 &&
    r.every(isNumber) &&
    asVec3(f.position) !== null &&
    isNumber(f.focal) &&
    typeof f.solved === "boolean";
  return ok ? (v as CameraFrame) : null;
}

/** Un message de la caméra, s'il a la forme attendue (le reste est ignoré). */
export function asCameraMessage(data: unknown): CameraMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "camera") {
    const v = m.view as Record<string, unknown> | undefined;
    const settings = asCameraSettings(v?.settings);
    if (!v || typeof v.clip !== "string" || !settings || !isNumber(v.points)) return null;
    return { type: "camera", view: { ...(v as CameraView), settings } };
  }
  if (m.type === "camera-frame") {
    const v = m.view as Record<string, unknown> | undefined;
    const camera = asCameraFrame(v?.camera);
    if (!v || typeof v.clip !== "string" || !camera || !isNumber(v.index) || !isNumber(v.t)) {
      return null;
    }
    if (!Array.isArray(v.points)) return null;
    const points = (v.points as unknown[]).filter((p): p is ShownPoint => {
      const r = p as Record<string, unknown>;
      return (
        typeof p === "object" &&
        p !== null &&
        isNumber(r.i) &&
        isNumber(r.x) &&
        isNumber(r.y) &&
        isNumber(r.e)
      );
    });
    return {
      type: "camera-frame",
      view: { clip: v.clip, index: v.index, t: v.t, camera, points },
    };
  }
  if (typeof m.clip !== "string") return null;
  const clip = m.clip;
  switch (m.type) {
    case "camera-open":
      return { type: "camera-open", clip };
    case "camera-solve":
      return { type: "camera-solve", clip };
    case "camera-settings": {
      const settings = asCameraSettings(m.settings);
      return settings ? { type: "camera-settings", clip, settings } : null;
    }
    case "camera-frame-get":
      return isNumber(m.t) ? { type: "camera-frame-get", clip, t: m.t } : null;
    case "camera-plane-get":
      return isIndexList(m.points) && isNumber(m.reference)
        ? { type: "camera-plane-get", clip, points: m.points, reference: m.reference }
        : null;
    case "camera-plane":
      if (!isIndexList(m.points)) return null;
      return { type: "camera-plane", clip, points: m.points, plane: asPlane(m.plane) };
    case "camera-apply": {
      const output = asOutput(m.output);
      return output && isNumber(m.reference)
        ? { type: "camera-apply", clip, output, reference: m.reference }
        : null;
    }
    default:
      return null;
  }
}
