// Géométrie de l'espace de suivi (fonctions pures, testées) : où l'image se place selon le zoom et
// le déplacement, ce que fait la molette ou le pincement, la taille d'image à demander à Bobine, la
// loupe, la barre de temps et le clavier.
import type { Vec2 } from "@bobine/plugin-sdk";
import { fitView, toSource, type View } from "./panelGeometry";

type Size = { width: number; height: number };

/**
 * Cadrage de l'image : `zoom` = 1 quand elle tient dans la zone (« Ajuster »), `center` = point
 * de la source (pixels) au milieu de la zone.
 */
export type Camera = { zoom: number; center: Vec2 };

/** Zoom le plus petit (l'image à moitié de sa place) et le plus grand (32 fois l'ajusté). */
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 32;

/** L'image ajustée à la zone, centrée. */
export const fitCamera = (source: Size): Camera => ({
  zoom: 1,
  center: { x: source.width / 2, y: source.height / 2 },
});

/** Placement de l'image (`canvas = o + k · source`) pour ce cadrage. */
export function viewOf(canvas: Size, source: Size, camera: Camera): View {
  const k = fitView(canvas, source).k * camera.zoom;
  return {
    ox: canvas.width / 2 - k * camera.center.x,
    oy: canvas.height / 2 - k * camera.center.y,
    k,
  };
}

/** Le centre reste sur l'image : on ne peut pas la perdre en la poussant hors de la zone. */
function kept(camera: Camera, source: Size): Camera {
  return {
    zoom: camera.zoom,
    center: {
      x: Math.min(source.width, Math.max(0, camera.center.x)),
      y: Math.min(source.height, Math.max(0, camera.center.y)),
    },
  };
}

/**
 * Zoom de `factor` autour du point `at` de la zone (pixels du canvas) : le point de l'image sous
 * le pointeur y reste. Le zoom est borné ; à la borne, rien ne bouge.
 */
export function zoomAt(
  camera: Camera,
  canvas: Size,
  source: Size,
  at: Vec2,
  factor: number,
): Camera {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.zoom * factor));
  if (zoom === camera.zoom) return camera;
  const under = toSource(viewOf(canvas, source, camera), at);
  const k = fitView(canvas, source).k * zoom;
  return kept(
    {
      zoom,
      center: {
        x: under.x - (at.x - canvas.width / 2) / k,
        y: under.y - (at.y - canvas.height / 2) / k,
      },
    },
    source,
  );
}

/** L'image suit le pointeur de `delta` (pixels du canvas). */
export function panBy(camera: Camera, canvas: Size, source: Size, delta: Vec2): Camera {
  const k = fitView(canvas, source).k * camera.zoom;
  return kept(
    {
      zoom: camera.zoom,
      center: { x: camera.center.x - delta.x / k, y: camera.center.y - delta.y / k },
    },
    source,
  );
}

/**
 * Facteur de zoom d'un événement de molette. Le pincement d'un pavé tactile arrive en molette avec
 * Ctrl (Chromium, WebKit) et de petits pas : il est plus sensible. `deltaMode` 1 = lignes.
 */
export function wheelFactor(e: { deltaY: number; deltaMode: number; ctrlKey: boolean }): number {
  const pixels = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  const rate = e.ctrlKey ? 0.01 : 0.002;
  return Math.exp(-Math.max(-200, Math.min(200, pixels)) * rate);
}

/** Hauteurs d'image demandées à Bobine : des paliers, pour que le cache serve d'un zoom à l'autre. */
export const THUMB_STEPS = [256, 360, 540, 720, 1080, 1440, 2160] as const;

/**
 * Hauteur d'image à demander pour une image affichée sur `shown` pixels de haut (pixels de
 * l'écran) : le premier palier qui suffit, jamais plus que la source.
 */
export function thumbHeight(shown: number, sourceHeight: number): number {
  const need = Math.ceil(Math.max(1, shown));
  const step = THUMB_STEPS.find((s) => s >= need) ?? 2160;
  return Math.max(1, Math.min(sourceHeight, step));
}

/**
 * Taille d'une cible au pointeur : 24 pixels de l'écran de large (12 de rayon), quel que soit le
 * zoom. Renvoie le rayon en pixels de la source.
 */
export const HIT_RADIUS = 12;
export function hitRadius(view: View, ratio: number): number {
  return (HIT_RADIUS * ratio) / view.k;
}

/** Loupe : rayon (pixels CSS) et grossissement par rapport à l'image affichée. */
export const LOUPE = { radius: 64, magnify: 4, gap: 28 };

/**
 * Où se pose la loupe pour un pointeur en `at` (pixels du canvas) : en haut à gauche du pointeur,
 * de l'autre côté quand elle sortirait de la zone (le doigt ou la souris ne la cachent pas).
 */
export function loupeCenter(at: Vec2, canvas: Size, ratio: number): Vec2 {
  const r = LOUPE.radius * ratio;
  const d = r + LOUPE.gap * ratio;
  const x = at.x - d < r ? at.x + d : at.x - d;
  const y = at.y - d < r ? at.y + d : at.y - d;
  return {
    x: Math.min(canvas.width - r, Math.max(r, x)),
    y: Math.min(canvas.height - r, Math.max(r, y)),
  };
}

/** Placement de l'image dans la loupe : `source` (pixels de la source) tombe au centre `center`. */
export function loupeView(view: View, source: Vec2, center: Vec2): View {
  const k = view.k * LOUPE.magnify;
  return { ox: center.x - k * source.x, oy: center.y - k * source.y, k };
}

// ── Barre de temps ──────────────────────────────────────────────────────────────────────────
/** Plage du média montrée par le clip (secondes) et sa cadence. */
export type Span = { start: number; end: number; fps: number };

/** Instant du média → abscisse de la barre (0 à `width`). */
export function timeToX(span: Span, t: number, width: number): number {
  return ((t - span.start) / (span.end - span.start || 1)) * width;
}

/** Abscisse de la barre → instant du média, sur la grille des images, dans le clip. */
export function xToTime(span: Span, x: number, width: number): number {
  const t = span.start + (x / (width || 1)) * (span.end - span.start);
  return clampTime(span, t);
}

/** Dernière image montrée par le clip (la fin est exclue). */
export function lastFrame(span: Span): number {
  const frame = 1 / (span.fps || 30);
  return Math.max(span.start, Math.ceil((span.end - frame) * span.fps - 1e-6) / span.fps);
}

/** Instant ramené sur une image du clip. */
export function clampTime(span: Span, t: number): number {
  const fps = span.fps || 30;
  const first = Math.ceil(span.start * fps - 1e-6) / fps;
  const snapped = Math.round(t * fps) / fps;
  return Math.min(lastFrame(span), Math.max(first, snapped));
}

/** `frames` images plus loin (ou avant), dans le clip. */
export function stepTime(span: Span, t: number, frames: number): number {
  return clampTime(span, t + frames / (span.fps || 30));
}

/**
 * Plages suivies : instants analysés (ni posés ni absents) regroupés, un trou de plus d'une image
 * et demie coupe la plage.
 */
export function trackedRanges(times: number[], fps: number): { from: number; to: number }[] {
  const frame = 1 / (fps || 30);
  const sorted = [...times].sort((a, b) => a - b);
  const out: { from: number; to: number }[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last && t - last.to <= 1.5 * frame) last.to = t;
    else out.push({ from: t, to: t });
  }
  return out;
}

// ── Clavier ─────────────────────────────────────────────────────────────────────────────────
export type KeyAction =
  | { type: "step"; frames: number }
  | { type: "remove" }
  | { type: "fit" }
  | { type: "close" }
  | { type: "mode"; mode: EditMode }
  | { type: "track"; direction: "forward" | "backward"; steps: number | null }
  | { type: "undo" }
  | { type: "redo" };

/** Outils d'édition de la barre du haut : ce que fait un clic sur l'image. */
export type EditMode = "select" | "point" | "surface" | "exclude" | "hand" | "zoom";
export const EDIT_MODES: EditMode[] = ["select", "point", "surface", "exclude", "hand", "zoom"];

/**
 * Raccourcis à une lettre, libres dans Bobine (V y choisit aussi l'outil de sélection) : la lettre
 * est lue sans tenir compte des majuscules ; Maj ne compte que pour T et G.
 */
export const MODE_KEYS: Record<EditMode, string> = {
  select: "v",
  point: "a",
  surface: "s",
  exclude: "c",
  hand: "h",
  zoom: "z",
};

/**
 * Ce que fait une touche dans l'espace. Rien dans un champ de saisie (le curseur y garde ses
 * flèches, Échap n'y ferme rien, Ctrl/Cmd+Z y annule la saisie) ; avec Ctrl ou Cmd, seuls Ctrl/Cmd+Z
 * (annuler), Ctrl/Cmd+Maj+Z et Ctrl+Y (refaire) ; rien avec Alt.
 * T suit en avant (Maj : en arrière), G une seule image (Maj : en arrière).
 */
export function keyAction(e: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  editing: boolean;
}): KeyAction | null {
  if (e.altKey || e.editing) return null;
  if (e.ctrlKey || e.metaKey) {
    const letter = e.key.toLowerCase();
    if (letter === "z") return { type: e.shiftKey ? "redo" : "undo" };
    if (letter === "y" && e.ctrlKey && !e.shiftKey) return { type: "redo" };
    return null;
  }
  if (e.key === "Escape") return { type: "close" };
  if (e.key === "ArrowRight") return { type: "step", frames: e.shiftKey ? 10 : 1 };
  if (e.key === "ArrowLeft") return { type: "step", frames: e.shiftKey ? -10 : -1 };
  if (e.key === "Delete" || e.key === "Backspace") return { type: "remove" };
  if (e.key === "0") return { type: "fit" };
  const letter = e.key.length === 1 ? e.key.toLowerCase() : "";
  const direction = e.shiftKey ? "backward" : "forward";
  if (letter === "t") return { type: "track", direction, steps: null };
  if (letter === "g") return { type: "track", direction, steps: 1 };
  if (e.shiftKey) return null;
  const mode = EDIT_MODES.find((m) => MODE_KEYS[m] === letter);
  return mode ? { type: "mode", mode } : null;
}

/** Facteur d'un clic de l'outil zoom : ×2, ou ÷2 avec Alt. */
export const clickZoom = (alt: boolean): number => (alt ? 0.5 : 2);

/** Rectangle tiré entre deux points (pixels de la source) : ses quatre coins, sens horaire. */
export function rectQuad(a: Vec2, b: Vec2): [Vec2, Vec2, Vec2, Vec2] {
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  return [
    { x: left, y: top },
    { x: right, y: top },
    { x: right, y: bottom },
    { x: left, y: bottom },
  ];
}

/**
 * Pas des numéros de la barre de temps (en images) : le plus petit d'une suite lisible
 * (1, 2, 5, 10, 25, 50…) qui laisse au moins `minPx` pixels entre deux numéros.
 */
export function rulerStep(frames: number, width: number, minPx: number): number {
  const steps = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
  const perFrame = width / Math.max(1, frames);
  return steps.find((s) => s * perFrame >= minPx) ?? 10000;
}
