// Suivi de points (fonctions pures, testées) : les points posés sur un clip vidéo, leurs positions
// image par image, les réglages de l'analyse, et ce qu'on garde d'un suivi (format JSON versionné,
// `TrackData`). Positions en pixels de la SOURCE (origine en haut à gauche), instants en secondes
// du MÉDIA : un suivi reste juste si le clip est rogné ou déplacé.
import type { Vec2 } from "@bobine/plugin-sdk";

/** Version du format gardé ; un suivi d'une autre version est ignoré (repart de zéro). */
export const TRACK_FORMAT = 1;
/** Points de suivi au plus. */
export const MAX_POINTS = 4;

/** Demi-côtés d'un rectangle centré (pixels de la source). */
export type HalfSize = { w: number; h: number };

/**
 * Comment la position d'une image a été obtenue : posée à la main, trouvée (au-dessus du
 * seuil), trouvée sous le seuil et gardée, déduite du mouvement, trouvée avec motif adapté.
 */
export type SampleState = "set" | "tracked" | "low" | "extrapolated" | "adapted";

/** Position du centre du motif à un instant ; `c` = confiance, 0 à 1. */
export type Sample = { t: number; x: number; y: number; c: number; state: SampleState };

export type TrackPoint = {
  id: string;
  feature: HalfSize;
  search: HalfSize;
  /** Point d'attache : décalage depuis le centre du motif (pixels de la source). */
  attach: Vec2;
  /** Triés par instant, un par image au plus. */
  samples: Sample[];
};

export type Prefilter = "none" | "blur" | "sharpen";
export type Below = "continue" | "stop" | "extrapolate" | "adapt";
export const PREFILTERS: Prefilter[] = ["none", "blur", "sharpen"];
export const BELOW: Below[] = ["adapt", "stop", "continue", "extrapolate"];

export type TrackOptions = {
  prefilter: Prefilter;
  /** Rayon du flou, en pixels de l'image analysée (960 px de large au plus). */
  blur: number;
  subpixel: boolean;
  /** Adapter le motif à chaque image fiable (mélange du motif de départ et du dernier trouvé). */
  adapt: boolean;
  /** Seuil de confiance, 0 à 100 %. */
  threshold: number;
  below: Below;
};

/**
 * Réglages par défaut : un flou léger avant comparaison mesure mieux qu'aucun traitement sur les
 * plans du banc (`docs/qualite.md`) ; sous 80 %, le motif est adapté plutôt que le point arrêté
 * (la confiance est robuste depuis la 2.2 : un arrêt coupait des points encore justes sur les plans
 * réels, une vis au reflet chromé dès la 2e image).
 */
export const DEFAULT_OPTIONS: TrackOptions = {
  prefilter: "blur",
  blur: 2,
  subpixel: true,
  adapt: false,
  threshold: 80,
  below: "adapt",
};

/** Ce que Trackine garde d'un suivi (programme natif, `track_save`). */
export type TrackData = {
  version: typeof TRACK_FORMAT;
  clip: string;
  media: string;
  source: { width: number; height: number };
  points: TrackPoint[];
  options: TrackOptions;
};

export function emptyTrack(
  clip: string,
  media: string,
  source: { width: number; height: number },
): TrackData {
  return { version: TRACK_FORMAT, clip, media, source, points: [], options: DEFAULT_OPTIONS };
}

/**
 * Clé d'un suivi : l'id du clip et l'empreinte du média (taille et contenu du fichier), sinon son
 * chemin, sa taille d'image et sa durée.
 */
export function trackKey(
  clip: string,
  media: { path: string; fingerprint?: string; width: number; height: number; duration: number },
): string {
  const file = media.fingerprint
    ? `f:${media.fingerprint}`
    : `p:${media.path}|${media.width}x${media.height}|${media.duration}`;
  return `${clip}|${file}`;
}

/** Un suivi gardé, s'il a la forme attendue et la bonne version ; sinon `null`. */
export function asTrackData(value: unknown): TrackData | null {
  if (typeof value !== "object" || value === null) return null;
  const d = value as Record<string, unknown>;
  if (d.version !== TRACK_FORMAT || typeof d.clip !== "string" || typeof d.media !== "string") {
    return null;
  }
  const source = d.source as Record<string, unknown> | undefined;
  if (!source || !isPositive(source.width) || !isPositive(source.height)) return null;
  if (!Array.isArray(d.points) || d.points.length > MAX_POINTS) return null;
  const points = d.points.map(asPoint);
  if (points.some((p) => p === null)) return null;
  const options = asOptions(d.options);
  if (!options) return null;
  return {
    version: TRACK_FORMAT,
    clip: d.clip,
    media: d.media,
    source: { width: source.width as number, height: source.height as number },
    points: points as TrackPoint[],
    options,
  };
}

function isNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isPositive(v: unknown): v is number {
  return isNumber(v) && v > 0;
}

function asHalf(v: unknown): HalfSize | null {
  if (typeof v !== "object" || v === null) return null;
  const s = v as Record<string, unknown>;
  return isPositive(s.w) && isPositive(s.h) ? { w: s.w, h: s.h } : null;
}

const STATES: SampleState[] = ["set", "tracked", "low", "extrapolated", "adapted"];

function asPoint(v: unknown): TrackPoint | null {
  if (typeof v !== "object" || v === null) return null;
  const p = v as Record<string, unknown>;
  const feature = asHalf(p.feature);
  const search = asHalf(p.search);
  const attach = p.attach as Record<string, unknown> | undefined;
  if (typeof p.id !== "string" || !feature || !search || !attach) return null;
  if (!isNumber(attach.x) || !isNumber(attach.y) || !Array.isArray(p.samples)) return null;
  const samples: Sample[] = [];
  for (const s of p.samples as unknown[]) {
    if (typeof s !== "object" || s === null) return null;
    const r = s as Record<string, unknown>;
    if (!isNumber(r.t) || !isNumber(r.x) || !isNumber(r.y) || !isNumber(r.c)) return null;
    if (!STATES.includes(r.state as SampleState)) return null;
    samples.push({ t: r.t, x: r.x, y: r.y, c: r.c, state: r.state as SampleState });
  }
  return { id: p.id, feature, search, attach: { x: attach.x, y: attach.y }, samples };
}

/** Réglages valides (bornes comprises), sinon `null`. */
export function asOptions(v: unknown): TrackOptions | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!PREFILTERS.includes(o.prefilter as Prefilter) || !BELOW.includes(o.below as Below)) {
    return null;
  }
  if (!isNumber(o.blur) || o.blur < 0.5 || o.blur > 20) return null;
  if (!isNumber(o.threshold) || o.threshold < 0 || o.threshold > 100) return null;
  if (typeof o.subpixel !== "boolean" || typeof o.adapt !== "boolean") return null;
  return {
    prefilter: o.prefilter as Prefilter,
    blur: o.blur,
    subpixel: o.subpixel,
    adapt: o.adapt,
    threshold: o.threshold,
    below: o.below as Below,
  };
}

/** Taille par défaut d'un point : motif de 2,5 % et zone de 9 % de la largeur de la source. */
export function newPoint(
  id: string,
  center: Vec2,
  t: number,
  source: { width: number; height: number },
): TrackPoint {
  const feature = Math.max(6, Math.round(source.width * 0.0125));
  const search = Math.max(feature + 8, Math.round(source.width * 0.044));
  return {
    id,
    feature: { w: feature, h: feature },
    search: { w: search, h: search },
    attach: { x: 0, y: 0 },
    samples: [{ t, x: center.x, y: center.y, c: 1, state: "set" }],
  };
}

/** Un id de point libre (`p1` à `p4`). */
export function freePointId(points: TrackPoint[]): string {
  for (let i = 1; ; i++) {
    const id = `p${i}`;
    if (!points.some((p) => p.id === id)) return id;
  }
}

/** La position à `t` (à `tolerance` secondes près), sinon `null`. */
export function sampleAt(point: TrackPoint, t: number, tolerance: number): Sample | null {
  let best: Sample | null = null;
  for (const s of point.samples) {
    const d = Math.abs(s.t - t);
    if (d <= tolerance && (!best || d < Math.abs(best.t - t))) best = s;
  }
  return best;
}

/** La position la plus proche de `t` (pour dessiner un point là où il n'a pas été analysé). */
export function nearestSample(point: TrackPoint, t: number): Sample | null {
  return sampleAt(point, t, Number.POSITIVE_INFINITY);
}

/** Pose le point à `t` (position « posée »), en remplaçant celle de cette image. */
export function setPosition(point: TrackPoint, t: number, at: Vec2, tolerance: number): TrackPoint {
  const samples = point.samples.filter((s) => Math.abs(s.t - t) > tolerance);
  samples.push({ t, x: at.x, y: at.y, c: 1, state: "set" });
  samples.sort((a, b) => a.t - b.t);
  return { ...point, samples };
}

/** Le point a-t-il des positions après `t` (une correction relance alors l'analyse) ? */
export function hasSamplesAfter(point: TrackPoint, t: number, tolerance: number): boolean {
  return point.samples.some((s) => s.t > t + tolerance);
}

/** Point d'attache à une position : centre du motif + décalage. */
export function attachOf(point: TrackPoint, s: { x: number; y: number }): Vec2 {
  return { x: s.x + point.attach.x, y: s.y + point.attach.y };
}

/** Un point tel que le programme natif l'attend (pixels des images analysées). */
export type WorkerPoint = {
  id: string;
  x: number;
  y: number;
  feature_w: number;
  feature_h: number;
  search_w: number;
  search_h: number;
};

/**
 * Points qui partent de `t` : ceux qui ont une position à cette image. `scale` = pixels des
 * images analysées par pixel de la source.
 */
export function startingPoints(
  points: TrackPoint[],
  t: number,
  scale: number,
  tolerance: number,
): WorkerPoint[] {
  const out: WorkerPoint[] = [];
  for (const p of points) {
    const s = sampleAt(p, t, tolerance);
    if (!s) continue;
    out.push({
      id: p.id,
      x: s.x * scale,
      y: s.y * scale,
      feature_w: p.feature.w * scale,
      feature_h: p.feature.h * scale,
      search_w: p.search.w * scale,
      search_h: p.search.h * scale,
    });
  }
  return out;
}

/** Paramètres `options` de `track_points`. */
export function workerOptions(o: TrackOptions): Record<string, unknown> {
  return {
    prefilter: o.prefilter,
    blur: o.blur,
    subpixel: o.subpixel,
    adapt: o.adapt,
    threshold: o.threshold / 100,
    below: o.below,
  };
}

/** Réponse de `track_points` (pixels des images analysées, instants du média). */
export type PointsResult = {
  width: number;
  height: number;
  start: number;
  frames: {
    t: number;
    points: { id: string; x: number; y: number; confidence: number; state: string }[];
  }[];
};

function stateOf(name: string): SampleState {
  return name === "low" || name === "extrapolated" || name === "adapted" ? name : "tracked";
}

/**
 * Pose le résultat d'une analyse dans le suivi. Pour chaque point analysé, les positions de
 * l'intervalle analysé (`range`, image de départ exclue) sont remplacées par les nouvelles ;
 * l'amont (et l'aval hors de l'intervalle) est gardé. `scale` = pixels analysés par pixel source.
 */
export function mergeAnalysis(
  points: TrackPoint[],
  analysed: string[],
  result: PointsResult,
  range: { from: number; to: number },
  scale: number,
  tolerance: number,
): TrackPoint[] {
  const lo = Math.min(range.from, range.to);
  const hi = Math.max(range.from, range.to);
  return points.map((point) => {
    if (!analysed.includes(point.id)) return point;
    const kept = point.samples.filter(
      (s) =>
        Math.abs(s.t - result.start) <= tolerance || s.t < lo - tolerance || s.t > hi + tolerance,
    );
    for (const frame of result.frames) {
      const found = frame.points.find((p) => p.id === point.id);
      if (!found) continue;
      kept.push({
        t: frame.t,
        x: found.x / scale,
        y: found.y / scale,
        c: Math.min(1, Math.max(0, found.confidence)),
        state: stateOf(found.state),
      });
    }
    kept.sort((a, b) => a.t - b.t);
    return { ...point, samples: kept };
  });
}

/** Points arrêtés avant la fin de l'analyse : id et dernier instant trouvé. */
export function stoppedPoints(
  analysed: string[],
  result: PointsResult,
): { id: string; at: number }[] {
  const last = result.frames[result.frames.length - 1];
  if (!last) return [];
  const out: { id: string; at: number }[] = [];
  for (const id of analysed) {
    if (last.points.some((p) => p.id === id)) continue;
    let at = result.start;
    for (const f of result.frames) if (f.points.some((p) => p.id === id)) at = f.t;
    out.push({ id, at });
  }
  return out;
}

/**
 * Instants où TOUS ces points ont une position (à `tolerance` près), dans l'ordre : ce qu'une
 * sortie à plusieurs points peut utiliser.
 */
export function commonTimes(points: TrackPoint[], tolerance: number): number[] {
  const [first, ...rest] = points;
  if (!first) return [];
  return first.samples
    .map((s) => s.t)
    .filter((t) => rest.every((p) => sampleAt(p, t, tolerance) !== null));
}

/** Vue d'un suivi pour le panneau, assez petite pour un message (64 Ko). */
export type TrackView = {
  clip: string;
  source: { width: number; height: number };
  options: TrackOptions;
  points: {
    id: string;
    feature: HalfSize;
    search: HalfSize;
    attach: Vec2;
    /** Instants (ms), positions (dixièmes de pixel), confiances (%), état (initiale). */
    t: number[];
    x: number[];
    y: number[];
    c: number[];
    s: string;
  }[];
};

/** Positions envoyées au panneau au plus, tous points confondus. */
export const VIEW_SAMPLES = 2400;

const STATE_LETTER: Record<SampleState, string> = {
  set: "s",
  tracked: "t",
  low: "l",
  extrapolated: "e",
  adapted: "a",
};

/** Vue compacte d'un suivi (une position sur `n` si le suivi est long). */
export function viewOf(data: TrackData): TrackView {
  const total = data.points.reduce((n, p) => n + p.samples.length, 0);
  const stride = Math.max(1, Math.ceil(total / VIEW_SAMPLES));
  return {
    clip: data.clip,
    source: data.source,
    options: data.options,
    points: data.points.map((p) => {
      // Les positions posées restent toujours (le panneau les dessine à leur image).
      const kept = p.samples.filter((s, i) => i % stride === 0 || s.state === "set");
      return {
        id: p.id,
        feature: p.feature,
        search: p.search,
        attach: p.attach,
        t: kept.map((s) => Math.round(s.t * 1000)),
        x: kept.map((s) => Math.round(s.x * 10)),
        y: kept.map((s) => Math.round(s.y * 10)),
        c: kept.map((s) => Math.round(s.c * 100)),
        s: kept.map((s) => STATE_LETTER[s.state]).join(""),
      };
    }),
  };
}

const LETTER_STATE: Record<string, SampleState> = {
  s: "set",
  t: "tracked",
  l: "low",
  e: "extrapolated",
  a: "adapted",
};

/** Points du panneau, relus depuis la vue. */
export function pointsOfView(view: TrackView): TrackPoint[] {
  return view.points.map((p) => ({
    id: p.id,
    feature: p.feature,
    search: p.search,
    attach: p.attach,
    samples: p.t.map((t, i) => ({
      t: t / 1000,
      x: (p.x[i] ?? 0) / 10,
      y: (p.y[i] ?? 0) / 10,
      c: (p.c[i] ?? 0) / 100,
      state: LETTER_STATE[p.s[i] ?? "t"] ?? "tracked",
    })),
  }));
}

/** Une vue reçue par message, si elle a la forme attendue. */
export function asTrackView(value: unknown): TrackView | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const source = v.source as Record<string, unknown> | undefined;
  if (typeof v.clip !== "string" || !source || !isPositive(source.width)) return null;
  if (!isPositive(source.height) || !asOptions(v.options) || !Array.isArray(v.points)) return null;
  const ok = (v.points as unknown[]).every((p) => {
    if (typeof p !== "object" || p === null) return false;
    const r = p as Record<string, unknown>;
    const arrays = [r.t, r.x, r.y, r.c];
    return (
      typeof r.id === "string" &&
      asHalf(r.feature) !== null &&
      asHalf(r.search) !== null &&
      typeof r.s === "string" &&
      arrays.every((a) => Array.isArray(a) && a.every(isNumber))
    );
  });
  return ok ? (value as TrackView) : null;
}

/** Forme d'un point (sans positions), telle que le panneau la change. */
export type PointShape = { id: string; feature: HalfSize; search: HalfSize; attach: Vec2 };

export function asShape(value: unknown): PointShape | null {
  if (typeof value !== "object" || value === null) return null;
  const p = value as Record<string, unknown>;
  const feature = asHalf(p.feature);
  const search = asHalf(p.search);
  const attach = p.attach as Record<string, unknown> | undefined;
  if (typeof p.id !== "string" || !/^p\d$/.test(p.id) || !feature || !search || !attach) {
    return null;
  }
  if (!isNumber(attach.x) || !isNumber(attach.y)) return null;
  return {
    id: p.id,
    feature,
    search: fitSearch(feature, search),
    attach: { x: attach.x, y: attach.y },
  };
}

/** La zone de recherche contient toujours le motif. */
export function fitSearch(feature: HalfSize, search: HalfSize): HalfSize {
  return { w: Math.max(search.w, feature.w + 2), h: Math.max(search.h, feature.h + 2) };
}

/**
 * Applique des formes de points (le panneau a ajouté, retiré, redimensionné ou déplacé l'attache
 * de points) : les positions des points gardés ne bougent pas ; un nouveau point n'en a pas
 * encore (le panneau le pose ensuite par `setPosition`).
 */
export function withShapes(points: TrackPoint[], shapes: PointShape[]): TrackPoint[] {
  return shapes.slice(0, MAX_POINTS).map((shape) => {
    const old = points.find((p) => p.id === shape.id);
    return { ...shape, samples: old ? old.samples : [] };
  });
}
