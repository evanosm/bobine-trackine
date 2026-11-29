// Outil « Surface » de l'espace de suivi : quatre coins glissés sur l'image (un coin seul, ou toute
// la surface par l'intérieur), zones exclues dessinées dans la surface (calques enfants), réglages du
// suivi (modèle, recherche), analyse depuis l'image affichée, « Retrouver la surface » après une
// perte, et sorties (coins d'un clip, nul au centre, masque du clip). La surface vit dans la logique
// (`tools/surface.ts`) : l'espace en montre la vue (message `surface`) et lui envoie ses changements.
import { activeSequence, bobine, type Vec2 } from "@bobine/plugin-sdk";
import { cornerPinSupported } from "../cornerPin";
import { formatNumber, say, type TextKey } from "../i18n";
import { bobineEngines, scriptUrl } from "../manifest";
import { findClip, fpsOf } from "../model";
import { toCanvas, type View } from "../panelGeometry";
import { hitRadius, rectQuad } from "../stageGeometry";
import {
  asSurfaceMessage,
  defaultQuad,
  type ExcludeZone,
  MAX_EXCLUDE,
  MAX_EXCLUDE_POINTS,
  nearestSurface,
  type Quad,
  quadCenter,
  SURFACE_MOTIONS,
  SURFACE_SEARCH,
  type SurfaceMotion,
  type SurfaceOutputKind,
  type SurfaceSample,
  samplesOfView,
  surfaceAt,
  zoneFromQuad,
  zoneOnQuad,
} from "../surface";
import { trackTargets } from "../target";
import { snapTime } from "../trackPlan";
import {
  $,
  canvas,
  draw,
  drawFrame,
  fillSelect,
  frameTime,
  labels,
  numeric,
  pointerSource,
  runEl,
  setMode,
  setValue,
  state,
  tips,
  touched,
} from "./shell";
import type { PanelTool, SubLayer, Timeline } from "./tool";

const engines = bobineEngines(scriptUrl());
let canCornerPin = false;

/** La surface du clip montré et ses réglages, relus de la logique. */
let surface: {
  clip: string;
  samples: SurfaceSample[];
  motion: SurfaceMotion;
  search: number;
  exclude: ExcludeZone[];
} | null = null;
/** Glissé en cours : un coin, toute la surface, ou un rectangle tiré avec « Dessiner une surface ». */
let drag: { corner: number | "all" | "draw"; from: Vec2; start: Quad; quad: Quad } | null = null;
/** Zone exclue en cours de dessin (pixels de la source) et position du pointeur. */
let drawing: Vec2[] | null = null;
let hover: Vec2 | null = null;
/** Zone exclue choisie (rang dans la liste), pour la retirer. */
let selectedZone: number | null = null;

const applyEl = $<HTMLSelectElement>("s-apply-to");
const targetEl = $<HTMLSelectElement>("s-target");
const maskEl = $<HTMLSelectElement>("s-mask");
const motionEl = $<HTMLSelectElement>("s-motion");
const searchEl = $<HTMLInputElement>("s-search");

const OUTPUT_TEXT: Record<SurfaceOutputKind, TextKey> = {
  corners: "surfaceOutCorners",
  null: "surfaceOutNull",
  mask: "surfaceOutMask",
};
const MOTION_TEXT: Record<SurfaceMotion, TextKey> = {
  translation: "methodPosition",
  similarity: "methodSimilarity",
  affine: "methodAffine",
  perspective: "methodPerspective",
};
let applyTo: SurfaceOutputKind = "corners";
let chosenTarget = "";
let chosenMask = "";

/** Le clip vidéo montré, si l'outil « Suivre une surface » est choisi. */
function surfaceClip(): {
  id: string;
  source: { width: number; height: number };
  fps: number;
} | null {
  const t = state.target;
  if (t?.action !== "stabilize" || state.tool !== "surface") return null;
  return {
    id: t.video.clip.id,
    source: { width: t.media.info.width, height: t.media.info.height },
    fps: fpsOf(t.media.info.fps) || 30,
  };
}

function shownTime(): number | null {
  const t = state.target;
  const clip = surfaceClip();
  if (!t || !clip) return null;
  return snapTime(frameTime(), clip.fps);
}

function openSurface(): void {
  const clip = surfaceClip();
  if (!clip) return;
  void bobine.post({ type: "surface-open", clip: clip.id }).catch(() => undefined);
}

type Shown = { q: Quad; exact: boolean; carried: boolean; sample: SurfaceSample | null };

/**
 * La surface dessinée à l'image montrée : exacte, sinon la plus proche (estompée) ; `carried` quand
 * le suivi l'a portée par la prédiction (cachée, rien de mesuré).
 */
function shownQuad(): Shown | null {
  if (drag) return { q: drag.quad, exact: true, carried: false, sample: null };
  const t = shownTime();
  const clip = surfaceClip();
  if (!surface || t === null || !clip) return null;
  const exact = surfaceAt(surface.samples, t, 0.5 / clip.fps);
  const s = exact ?? nearestSurface(surface.samples, t);
  if (!s) return null;
  return { q: s.q, exact: exact !== null, carried: exact?.state === "doubtful", sample: exact };
}

function path(ctx: CanvasRenderingContext2D, points: Vec2[], close: boolean): void {
  ctx.beginPath();
  for (const [i, p] of points.entries()) {
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  if (close) ctx.closePath();
}

/** Zone exclue : hachures fines et contour en tirets, à la couleur du calque. */
function drawZone(
  ctx: CanvasRenderingContext2D,
  points: Vec2[],
  color: string,
  ratio: number,
  selected: boolean,
): void {
  if (points.length < 3) return;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  ctx.save();
  path(ctx, points, true);
  ctx.clip();
  ctx.globalAlpha = selected ? 0.75 : 0.45;
  ctx.strokeStyle = color;
  ctx.lineWidth = ratio;
  ctx.beginPath();
  const gap = 6 * ratio;
  for (let d = left - (bottom - top); d < right; d += gap) {
    ctx.moveTo(d, bottom);
    ctx.lineTo(d + (bottom - top), top);
  }
  ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = selected ? 2 * ratio : ratio;
  ctx.setLineDash([4 * ratio, 3 * ratio]);
  path(ctx, points, true);
  ctx.stroke();
  ctx.restore();
}

function drawQuad(
  ctx: CanvasRenderingContext2D,
  view: View,
  shown: Shown,
  color: string,
  ratio: number,
) {
  const points = shown.q.map((p) => toCanvas(view, p));
  ctx.save();
  // Une ombre fine sous le trait : lisible sur une image claire comme sur une sombre.
  ctx.shadowColor = "rgb(0 0 0 / 0.6)";
  ctx.shadowBlur = ratio;
  ctx.globalAlpha = shown.exact ? 1 : 0.45;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = ratio;
  // Portée par la prédiction : contour en tirets longs, coins creux (rien n'est mesuré ici).
  if (shown.carried) ctx.setLineDash([8 * ratio, 5 * ratio]);
  path(ctx, points, true);
  ctx.stroke();
  // Diagonales en pointillés : leur croisement est le centre (où se pose le nul).
  ctx.setLineDash([3 * ratio, 3 * ratio]);
  ctx.beginPath();
  const [a, b, c, d] = points as [Vec2, Vec2, Vec2, Vec2];
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(c.x, c.y);
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(d.x, d.y);
  ctx.stroke();
  ctx.setLineDash([]);
  const s = 3 * ratio;
  for (const p of points) {
    const x = Math.round(p.x - s);
    const y = Math.round(p.y - s);
    if (shown.carried)
      ctx.strokeRect(x + 0.5 * ratio, y + 0.5 * ratio, 2 * s - ratio, 2 * s - ratio);
    else ctx.fillRect(x, y, 2 * s, 2 * s);
  }
  const center = toCanvas(view, quadCenter(shown.q));
  ctx.beginPath();
  ctx.arc(center.x, center.y, 2 * ratio, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawSurface(ctx: CanvasRenderingContext2D, view: View, color: string, ratio: number) {
  const shown = shownQuad();
  if (shown) {
    drawQuad(ctx, view, shown, color, ratio);
    // Zones exclues : attachées à la surface, elles la suivent.
    for (const [i, zone] of (surface?.exclude ?? []).entries()) {
      const poly = zoneOnQuad(zone, shown.q).map((p) => toCanvas(view, p));
      drawZone(ctx, poly, color, ratio, i === selectedZone);
    }
  }
  if (!drawing || drawing.length === 0) return;
  const points = drawing.map((p) => toCanvas(view, p));
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = ratio;
  path(ctx, hover ? [...points, toCanvas(view, hover)] : points, false);
  ctx.stroke();
  for (const [i, p] of points.entries()) {
    // Le premier sommet, plus grand : y revenir ferme la zone.
    const r = (i === 0 ? 4 : 3) * ratio;
    ctx.strokeRect(Math.round(p.x - r) + 0.5, Math.round(p.y - r) + 0.5, 2 * r, 2 * r);
  }
  ctx.restore();
}

/** Barre de temps : la confiance du suivi, les images portées par la prédiction et celles posées. */
function timeline(): Timeline | null {
  if (!surface || !surfaceClip()) return null;
  const analysed = surface.samples.filter((s) => s.state !== "set");
  return {
    curves: [{ samples: analysed, strong: true }],
    tracked: analysed.map((s) => s.t),
    doubtful: [],
    carried: analysed.filter((s) => s.state === "doubtful").map((s) => s.t),
    keys: surface.samples.filter((s) => s.state === "set").map((s) => s.t),
  };
}

/** Une surface est posée à l'image montrée : l'analyse peut partir de là. */
function placedHere(): boolean {
  const clip = surfaceClip();
  const t = shownTime();
  return Boolean(clip && t !== null && surfaceAt(surface?.samples ?? [], t, 0.5 / clip.fps));
}

/**
 * « Retrouver la surface » sert quand l'image montrée n'a pas de surface mesurée (perdue, ou portée
 * par la prédiction) et qu'une surface sûre la précède.
 */
function canRecover(): boolean {
  const clip = surfaceClip();
  const t = shownTime();
  if (!surface || !clip || t === null) return false;
  const tol = 0.5 / clip.fps;
  const here = surfaceAt(surface.samples, t, tol);
  if (here && here.state !== "doubtful") return false;
  return surface.samples.some((s) => s.state !== "doubtful" && s.t < t - tol);
}

/** Masques fixes du clip suivi : ceux qu'on sait déformer d'un coup. */
function staticMasks(): { id: string; name: string }[] {
  const t = state.target;
  if (t?.action !== "stabilize") return [];
  const sequence = activeSequence(state.project);
  const clip = sequence ? findClip(sequence, t.video.clip.id)?.clip : null;
  return (clip?.props.masks ?? []).flatMap((m, i) =>
    m.path.type === "static" ? [{ id: m.id, name: say("maskName", { n: i + 1 }) }] : [],
  );
}

function frameText(): string {
  const sample = shownQuad()?.sample;
  if (!sample) return say("frameNone");
  if (sample.state === "set") return say("frameSet");
  if (sample.state === "doubtful") return say("frameCarried");
  return say("frameTracked", { c: formatNumber(sample.c * 100, 0) });
}

function drawTools(): void {
  const samples = surface?.samples ?? [];
  const busy = state.busy;
  $<HTMLButtonElement>("s-place").textContent = say(
    samples.length === 0 ? "surfacePlace" : "surfaceReset",
  );
  motionEl.value = surface?.motion ?? "perspective";
  motionEl.disabled = !surface || busy;
  setValue(searchEl, surface?.search ?? SURFACE_SEARCH);
  searchEl.disabled = !surface || busy;
  const zones = surface?.exclude.length ?? 0;
  $("s-exclude-count").textContent =
    zones === 0 ? say("excludeNone") : say("excludeCount", { count: zones });
  $<HTMLButtonElement>("s-recover").disabled = busy || !canRecover();
  const frame = $("s-frame");
  frame.textContent = frameText();
  frame.dataset.status = shownQuad()?.carried ? "carried" : "";
  $<HTMLButtonElement>("s-exclude-draw").disabled = busy || !placedHere() || zones >= MAX_EXCLUDE;
  $<HTMLButtonElement>("s-exclude-remove").disabled =
    busy || selectedZone === null || selectedZone >= zones;
  const tracked = samples.filter((s) => s.state !== "set").length;
  const masks = staticMasks();
  const kinds = (["corners", "null", "mask"] as SurfaceOutputKind[]).filter(
    (k) =>
      (k !== "corners" || canCornerPin) &&
      (k !== "null" || state.canNull) &&
      (k !== "mask" || masks.length > 0),
  );
  if (!kinds.includes(applyTo)) applyTo = kinds[0] ?? "corners";
  fillSelect(
    applyEl,
    kinds.map((k) => [k, say(OUTPUT_TEXT[k])]),
  );
  applyEl.value = applyTo;
  $("s-apply-row").hidden = kinds.length === 0;
  const sequence = activeSequence(state.project);
  const target = state.target;
  const targets =
    applyTo === "corners" && state.project && sequence && target?.action === "stabilize"
      ? trackTargets(state.project, sequence, target.video, true)
      : [];
  if (!targets.some((c) => c.id === chosenTarget)) chosenTarget = targets[0]?.id ?? "";
  fillSelect(
    targetEl,
    targets.length > 0 ? targets.map((c) => [c.id, c.name]) : [["", say("noTargets")]],
  );
  targetEl.value = chosenTarget;
  targetEl.disabled = targets.length === 0;
  $("s-target-row").hidden = applyTo !== "corners" || kinds.length === 0;
  if (!masks.some((m) => m.id === chosenMask)) chosenMask = masks[0]?.id ?? "";
  fillSelect(
    maskEl,
    masks.map((m) => [m.id, m.name]),
  );
  maskEl.value = chosenMask;
  $("s-mask-row").hidden = applyTo !== "mask";
  runEl.textContent = say("runApply");
  runEl.disabled =
    busy ||
    tracked === 0 ||
    kinds.length === 0 ||
    (applyTo === "corners" && !chosenTarget) ||
    (applyTo === "mask" && !chosenMask);
}

function analyze(direction: "forward" | "backward", steps: number | null): void {
  const t = shownTime();
  if (!surface || t === null || state.busy) return;
  void bobine
    .post({ type: "surface-run", clip: surface.clip, direction, steps, from: t })
    .catch(() => undefined);
}

/** Pose ou corrige la surface à l'image montrée (la logique relance l'analyse si besoin). */
function setQuad(q: Quad): void {
  const clip = surfaceClip();
  const t = shownTime();
  if (!clip || t === null) return;
  touched();
  const others = (surface?.samples ?? []).filter((s) => Math.abs(s.t - t) > 0.5 / clip.fps);
  surface = {
    clip: clip.id,
    motion: surface?.motion ?? "perspective",
    search: surface?.search ?? SURFACE_SEARCH,
    exclude: surface?.exclude ?? [],
    samples: [...others, { t, q, c: 1, state: "set" as const }].sort((a, b) => a.t - b.t),
  };
  void bobine.post({ type: "surface-set", clip: clip.id, t, q }).catch(() => undefined);
  draw();
  drawFrame();
}

/** Change les zones exclues (une étape d'annulation ; la logique garde la liste). */
function setZones(exclude: ExcludeZone[]): void {
  if (!surface) return;
  touched();
  surface = { ...surface, exclude };
  void bobine.post({ type: "surface-exclude", clip: surface.clip, exclude }).catch(() => undefined);
  draw();
  drawFrame();
}

/** Ferme la zone en cours : elle est rangée en coordonnées de la surface montrée. */
function closeZone(): void {
  const poly = drawing;
  drawing = null;
  hover = null;
  const shown = shownQuad();
  if (!poly || !shown || !surface) {
    drawFrame();
    return;
  }
  const zone = zoneFromQuad(poly, shown.q);
  if (!zone) {
    drawFrame();
    return;
  }
  if (surface.exclude.length >= MAX_EXCLUDE) {
    void bobine.ui.notify("info", say("excludeFull", { max: MAX_EXCLUDE })).catch(() => undefined);
    drawFrame();
    return;
  }
  selectedZone = surface.exclude.length;
  setZones([...surface.exclude, zone]);
}

function removeZone(index: number): void {
  if (!surface || index < 0 || index >= surface.exclude.length) return;
  selectedZone = null;
  setZones(surface.exclude.filter((_, i) => i !== index));
}

function inside(p: Vec2, poly: Vec2[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i] as Vec2;
    const b = poly[j] as Vec2;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x)) {
      hit = !hit;
    }
  }
  return hit;
}

function endDrag(): void {
  const d = drag;
  drag = null;
  if (!d) return;
  // Un rectangle tiré trop petit (un simple clic) ne pose rien.
  const [a, , c] = d.quad;
  const tiny =
    d.corner === "draw" && a && c && (Math.abs(c.x - a.x) < 8 || Math.abs(c.y - a.y) < 8);
  const moved = d.quad.some((p, i) => p.x !== d.start[i]?.x || p.y !== d.start[i]?.y);
  if (moved && !tiny) setQuad(d.quad);
  else drawFrame();
}

/** Clic en mode « Exclure une zone » : un sommet de plus, ou la zone fermée sur le premier. */
function excludeClick(at: Vec2): void {
  if (!state.frameView || !placedHere()) return;
  const radius = hitRadius(state.frameView, window.devicePixelRatio || 1);
  const first = drawing?.[0];
  if (drawing && first && drawing.length >= 3) {
    if (Math.hypot(at.x - first.x, at.y - first.y) <= radius) {
      closeZone();
      return;
    }
  }
  drawing = [...(drawing ?? []), at];
  if (drawing.length >= MAX_EXCLUDE_POINTS) closeZone();
  else drawFrame();
}

/** Glisser un coin, toute la surface, tirer un rectangle, ou choisir une zone exclue. */
function pointerDown(e: PointerEvent): void {
  const at = pointerSource(e);
  if (e.button !== 0 || !at || !state.frameView || !surfaceClip() || state.busy) return;
  if (state.mode === "exclude") {
    excludeClick(at);
    return;
  }
  if (state.mode !== "select" && state.mode !== "surface") return;
  const shown = shownQuad();
  let corner: number | "all" | "draw" | null = null;
  let best = hitRadius(state.frameView, window.devicePixelRatio || 1);
  shown?.q.forEach((p, i) => {
    const d = Math.hypot(p.x - at.x, p.y - at.y);
    if (d <= best) {
      best = d;
      corner = i;
    }
  });
  // Un clic dans une zone exclue la choisit (pour la retirer) sans bouger la surface.
  if (corner === null && shown && state.mode === "select") {
    const zone = (surface?.exclude ?? []).findIndex((z) => inside(at, zoneOnQuad(z, shown.q)));
    if (zone !== -1) {
      selectedZone = zone;
      draw();
      drawFrame();
      return;
    }
  }
  if (corner === null && state.mode === "surface") corner = "draw";
  else if (corner === null && shown && inside(at, shown.q)) corner = "all";
  if (corner === null) return;
  const start = corner === "draw" || !shown ? rectQuad(at, at) : shown.q;
  drag = { corner, from: at, start, quad: start };
  canvas.setPointerCapture(e.pointerId);
  drawFrame();
}

function pointerMove(e: PointerEvent): void {
  if (drawing) {
    hover = pointerSource(e);
    drawFrame();
    return;
  }
  if (!drag) return;
  const at = pointerSource(e);
  if (!at) return;
  if (drag.corner === "draw") {
    drag = { ...drag, quad: rectQuad(drag.from, at) };
    drawFrame();
    return;
  }
  const dx = at.x - drag.from.x;
  const dy = at.y - drag.from.y;
  const which = drag.corner;
  drag = {
    ...drag,
    quad: drag.start.map((p, i) =>
      which === "all" || which === i ? { x: p.x + dx, y: p.y + dy } : p,
    ) as Quad,
  };
  drawFrame();
}

export const surfaceTool: PanelTool = {
  id: "surface",

  setup() {
    labels([
      ["s-model-label", "fieldModel"],
      ["s-search-label", "fieldSearch"],
      ["s-exclude-label", "fieldExclude"],
      ["s-recover", "surfaceRecover"],
      ["s-frame-label", "fieldFrame"],
      ["s-exclude-draw", "excludeDraw"],
      ["s-exclude-remove", "excludeRemove"],
      ["s-apply-label", "fieldType"],
      ["s-target-label", "fieldTarget"],
      ["s-mask-label", "fieldMask"],
    ]);
    tips([
      ["s-model-label", "tipSurfaceMotion"],
      ["s-search-label", "tipSurfaceSearch"],
      ["s-exclude-label", "tipExclude"],
      ["s-exclude-draw", "tipExclude"],
      ["s-recover", "tipRecover"],
      ["s-apply-label", "tipSurfaceOutputs"],
      ["s-place", "surfaceHint"],
    ]);
    fillSelect(
      motionEl,
      SURFACE_MOTIONS.map((m) => [m, say(MOTION_TEXT[m])]),
    );
    motionEl.addEventListener("change", () => {
      const motion = SURFACE_MOTIONS.find((m) => m === motionEl.value);
      if (!surface || !motion) return;
      surface = { ...surface, motion };
      void bobine
        .post({ type: "surface-settings", clip: surface.clip, motion })
        .catch(() => undefined);
      draw();
    });
    numeric(searchEl, 1, 40, (search) => {
      if (!surface) return;
      surface = { ...surface, search };
      void bobine
        .post({ type: "surface-settings", clip: surface.clip, search })
        .catch(() => undefined);
    });
    $("s-recover").addEventListener("click", () => {
      const t = shownTime();
      if (!surface || t === null || state.busy) return;
      void bobine
        .post({ type: "surface-recover", clip: surface.clip, from: t })
        .catch(() => undefined);
    });
    $("s-exclude-draw").addEventListener("click", () => setMode("exclude"));
    $("s-exclude-remove").addEventListener("click", () => {
      if (selectedZone !== null) removeZone(selectedZone);
    });
    applyEl.addEventListener("change", () => {
      const kind = (["corners", "null", "mask"] as SurfaceOutputKind[]).find(
        (k) => k === applyEl.value,
      );
      if (kind) applyTo = kind;
      draw();
    });
    targetEl.addEventListener("change", () => {
      chosenTarget = targetEl.value;
      draw();
    });
    maskEl.addEventListener("change", () => {
      chosenMask = maskEl.value;
      draw();
    });
    $("s-place").addEventListener("click", () => {
      const clip = surfaceClip();
      if (clip) setQuad(defaultQuad(clip.source));
    });
    canvas.addEventListener("pointerdown", pointerDown);
    canvas.addEventListener("pointermove", pointerMove);
    canvas.addEventListener("dblclick", () => {
      if (state.mode === "exclude" && drawing && drawing.length >= 3) closeZone();
    });
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
  },

  projectLoaded: async (project) => {
    canCornerPin = cornerPinSupported(await engines, project);
  },

  clipChanged() {
    surface = null;
    drag = null;
    drawing = null;
    selectedZone = null;
    openSurface();
  },

  chosen: openSurface,
  draw: drawTools,
  drawFrame: drawSurface,
  timeline,
  analyze,
  canAnalyze: placedHere,
  dragging: () => drag !== null,
  subLayers(): SubLayer[] {
    return (surface?.exclude ?? []).map((_, i) => ({
      id: `exclude:${i}`,
      name: say("excludeZone", { n: i + 1 }),
      selected: i === selectedZone,
      select: () => {
        selectedZone = i;
        draw();
        drawFrame();
      },
      remove: () => removeZone(i),
    }));
  },
  removeSelected() {
    // Pendant le dessin : retire le dernier sommet ; sinon la zone choisie.
    if (drawing) {
      drawing = drawing.length > 1 ? drawing.slice(0, -1) : null;
      drawFrame();
      return;
    }
    if (selectedZone !== null) removeZone(selectedZone);
  },
  cancel() {
    if (drawing) {
      drawing = null;
      hover = null;
      return true;
    }
    if (selectedZone !== null) {
      selectedZone = null;
      return true;
    }
    if (!drag) return false;
    drag = null;
    return true;
  },

  run() {
    const t = shownTime();
    if (!surface || t === null) return;
    const output =
      applyTo === "corners"
        ? { kind: "corners" as const, target: chosenTarget }
        : applyTo === "mask"
          ? { kind: "mask" as const, mask: chosenMask }
          : { kind: "null" as const };
    void bobine
      .post({ type: "surface-apply", clip: surface.clip, output, at: t })
      .catch(() => undefined);
  },

  onMessage(data) {
    const message = asSurfaceMessage(data);
    if (message?.type !== "surface") return false;
    const clip = surfaceClip();
    if (!clip || message.view.clip !== clip.id || drag) return true;
    const { motion, search, exclude } = message.view;
    surface = { clip: clip.id, samples: samplesOfView(message.view), motion, search, exclude };
    if (selectedZone !== null && selectedZone >= exclude.length) selectedZone = null;
    draw();
    drawFrame();
    return true;
  },
};
