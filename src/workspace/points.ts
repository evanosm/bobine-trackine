// Outil « Points » de Trackine : 1 à 4 points posés d'un clic sur l'image et glissés, les
// quatre boutons d'analyse et la courbe de confiance de la barre de temps, réglages du suivi et
// sorties (stabiliser, transformer, un nul par point, coins). Le suivi lui-même vit dans la logique
// (`tools/points.ts`) : l'espace en montre la vue (message `track`) et lui envoie ses changements.
import { activeSequence, bobine, type Vec2 } from "@bobine/plugin-sdk";
import { cornerPinSupported } from "../cornerPin";
import { say, type TextKey } from "../i18n";
import { bobineEngines, scriptUrl } from "../manifest";
import { fpsOf } from "../model";
import {
  type DrawnPoint,
  dragged,
  type Handle,
  hitTest,
  toCanvas,
  toSource,
  type View,
} from "../panelGeometry";
import { AXES, type Axes } from "../pointOutputs";
import {
  BELOW,
  type Below,
  freePointId,
  MAX_POINTS,
  nearestSample,
  newPoint,
  type PointShape,
  PREFILTERS,
  type Prefilter,
  pointsOfView,
  sampleAt,
  DEFAULT_OPTIONS as TRACK_DEFAULTS,
  type TrackOptions,
  type TrackPoint,
} from "../points";
import { hitRadius } from "../stageGeometry";
import { trackTargets } from "../target";
import { asTrackMessage, type OutputKind, outputKinds, type TrackOutput } from "../trackMessages";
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
  setValue,
  state,
  tips,
  touched,
} from "./shell";
import type { PanelTool, Timeline } from "./tool";

/** Plage `engines.bobine` du manifeste : dit si l'effet `corner_pin` existe (lue une fois). */
const engines = bobineEngines(scriptUrl());
let canCornerPin = false;

/** Le suivi du clip montré : ses points (positions relues de la logique) et ses réglages. */
let track: { clip: string; points: TrackPoint[]; options: TrackOptions } | null = null;
let selectedPoint: string | null = null;
/** Glissé en cours : la poignée, où elle a été saisie, et le point tel qu'il est maintenant. */
let drag: { handle: Handle; from: Vec2; point: DrawnPoint } | null = null;

const prefilterEl = $<HTMLSelectElement>("prefilter");
const blurEl = $<HTMLInputElement>("blur");
const subpixelEl = $<HTMLInputElement>("subpixel");
const adaptEl = $<HTMLInputElement>("adapt");
const thresholdEl = $<HTMLInputElement>("threshold");
const belowEl = $<HTMLSelectElement>("below");
const applyEl = $<HTMLSelectElement>("apply-to");
const targetEl = $<HTMLSelectElement>("target");
const axesEl = $<HTMLSelectElement>("axes");
const tScaleEl = $<HTMLInputElement>("t-scale");
const tRotationEl = $<HTMLInputElement>("t-rotation");
const featureEl = $<HTMLInputElement>("p-feature");
const searchEl = $<HTMLInputElement>("p-search");
const xEl = $<HTMLInputElement>("p-x");
const yEl = $<HTMLInputElement>("p-y");

const PREFILTER_TEXT: Record<Prefilter, TextKey> = {
  none: "prefilterNone",
  blur: "prefilterBlur",
  sharpen: "prefilterSharpen",
};
const BELOW_TEXT: Record<Below, TextKey> = {
  stop: "belowStop",
  continue: "belowContinue",
  extrapolate: "belowExtrapolate",
  adapt: "belowAdapt",
};
const OUTPUT_TEXT: Record<OutputKind, TextKey> = {
  stabilize: "outStabilize",
  transform: "outTransform",
  raw: "outRaw",
  corners: "outCorners",
};
const AXES_TEXT: Record<Axes, TextKey> = { xy: "axesXY", x: "axesX", y: "axesY" };

/** Sortie choisie (gardée d'un clip à l'autre). */
let applyTo: OutputKind = "stabilize";
let chosenTarget = "";

/** Le clip vidéo montré, s'il porte des points. */
function trackClip(): {
  id: string;
  source: { width: number; height: number };
  fps: number;
} | null {
  const t = state.target;
  if (t?.action !== "stabilize" || state.tool !== "track") return null;
  return {
    id: t.video.clip.id,
    source: { width: t.media.info.width, height: t.media.info.height },
    fps: fpsOf(t.media.info.fps) || 30,
  };
}

/** Instant du média affiché, sur la grille de ses images. */
function shownTime(): number | null {
  const t = state.target;
  const clip = trackClip();
  if (!t || !clip) return null;
  return snapTime(frameTime(), clip.fps);
}

/** Demande le suivi du clip à la logique (elle répond par `track`). */
function openTrack(): void {
  const clip = trackClip();
  if (!clip) return;
  void bobine.post({ type: "track-open", clip: clip.id }).catch(() => undefined);
}

function shapesOf(points: TrackPoint[]): PointShape[] {
  return points.map((p) => ({ id: p.id, feature: p.feature, search: p.search, attach: p.attach }));
}

function sendShapes(): void {
  if (!track) return;
  void bobine
    .post({
      type: "track-shapes",
      clip: track.clip,
      points: shapesOf(track.points),
      options: track.options,
    })
    .catch(() => undefined);
}

/** Points tels qu'affichés à l'image montrée (la position la plus proche s'il n'y en a pas là). */
function drawnPoints(): { point: DrawnPoint; exact: boolean }[] {
  const t = shownTime();
  const clip = trackClip();
  if (!track || t === null || !clip) return [];
  const tolerance = 0.5 / clip.fps;
  return track.points.flatMap((p) => {
    const exact = sampleAt(p, t, tolerance);
    const s = exact ?? nearestSample(p, t);
    if (!s) return [];
    const point = {
      id: p.id,
      center: { x: s.x, y: s.y },
      feature: p.feature,
      search: p.search,
      attach: p.attach,
    };
    return [{ point: drag?.point.id === p.id ? drag.point : point, exact: exact !== null }];
  });
}

const number = (id: string) => id.replace(/^p/, "");

function drawPoints(ctx: CanvasRenderingContext2D, view: View, color: string, ratio: number): void {
  // Un halo du fond sous chaque trait : lisible sur une image claire comme sur une sombre.
  ctx.save();
  ctx.shadowColor = "rgb(0 0 0 / 0.6)";
  ctx.shadowBlur = ratio;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = ratio;
  for (const { point, exact } of drawnPoints()) {
    const selected = point.id === selectedPoint;
    ctx.globalAlpha = exact ? 1 : 0.45;
    const rect = (h: { w: number; h: number }) => {
      const a = toCanvas(view, { x: point.center.x - h.w, y: point.center.y - h.h });
      ctx.strokeRect(
        Math.round(a.x) + 0.5 * ratio,
        Math.round(a.y) + 0.5 * ratio,
        Math.round(2 * h.w * view.k),
        Math.round(2 * h.h * view.k),
      );
    };
    // Zone de recherche en pointillés, motif en trait plein, poignées carrées au point choisi.
    ctx.setLineDash([3 * ratio, 3 * ratio]);
    rect(point.search);
    ctx.setLineDash([]);
    rect(point.feature);
    if (selected) {
      const s = 3 * ratio;
      for (const h of [point.feature, point.search]) {
        for (const [dx, dy] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ] as const) {
          const c = toCanvas(view, { x: point.center.x + dx * h.w, y: point.center.y + dy * h.h });
          ctx.fillRect(Math.round(c.x - s), Math.round(c.y - s), 2 * s, 2 * s);
        }
      }
    }
    // Point d'attache : une croix, reliée au centre s'il en est décalé.
    const centre = toCanvas(view, point.center);
    const attach = toCanvas(view, {
      x: point.center.x + point.attach.x,
      y: point.center.y + point.attach.y,
    });
    const arm = 5 * ratio;
    ctx.beginPath();
    ctx.moveTo(attach.x - arm, attach.y);
    ctx.lineTo(attach.x + arm, attach.y);
    ctx.moveTo(attach.x, attach.y - arm);
    ctx.lineTo(attach.x, attach.y + arm);
    if (point.attach.x !== 0 || point.attach.y !== 0) {
      ctx.moveTo(centre.x, centre.y);
      ctx.lineTo(attach.x, attach.y);
    }
    ctx.stroke();
    ctx.font = `600 ${11 * ratio}px "Bobine UI", sans-serif`;
    const corner = toCanvas(view, {
      x: point.center.x - point.feature.w,
      y: point.center.y - point.feature.h,
    });
    ctx.fillText(number(point.id), corner.x, corner.y - 4 * ratio);
  }
  ctx.restore();
}

/** Barre de temps : la confiance de chaque point, le seuil, les images douteuses et posées. */
function timeline(): Timeline | null {
  if (!track || !trackClip()) return null;
  const analysed = track.points.flatMap((p) => p.samples.filter((s) => s.state !== "set"));
  return {
    curves: track.points.map((p) => ({
      samples: p.samples.filter((s) => s.state !== "set"),
      strong: p.id === selectedPoint,
    })),
    threshold: track.options.threshold / 100,
    tracked: analysed.map((s) => s.t),
    doubtful: analysed.filter((s) => s.state !== "tracked").map((s) => s.t),
    keys: track.points.flatMap((p) => p.samples.filter((s) => s.state === "set").map((s) => s.t)),
  };
}

/** Réglages et sorties du suivi de points. */
function drawTrack(): void {
  const clip = trackClip();
  const o = track?.options ?? TRACK_DEFAULTS;
  prefilterEl.value = o.prefilter;
  setValue(blurEl, o.blur);
  $("blur-row").hidden = o.prefilter !== "blur";
  subpixelEl.checked = o.subpixel;
  adaptEl.checked = o.adapt;
  setValue(thresholdEl, o.threshold);
  belowEl.value = o.below;
  const points = track?.points ?? [];
  const selected = points.find((p) => p.id === selectedPoint);
  $("point-name").textContent = selected
    ? say("pointLabel", { point: number(selected.id) })
    : say("noPoint");
  const remove = $<HTMLButtonElement>("remove-point");
  remove.hidden = !selected;
  remove.textContent = selected ? say("removePoint", { point: number(selected.id) }) : "";
  $<HTMLButtonElement>("add-point").disabled = !clip || points.length >= MAX_POINTS;
  // Le point choisi : taille du motif et de la zone de recherche, position à l'image montrée.
  const shown = shownTime();
  const at = selected && shown !== null ? nearestSample(selected, shown) : null;
  for (const el of [featureEl, searchEl, xEl, yEl]) el.disabled = !selected;
  if (selected) {
    setValue(featureEl, Math.round(2 * Math.max(selected.feature.w, selected.feature.h)));
    setValue(searchEl, Math.round(2 * Math.max(selected.search.w, selected.search.h)));
  } else {
    for (const el of [featureEl, searchEl]) if (document.activeElement !== el) el.value = "";
  }
  if (at) {
    setValue(xEl, Math.round(at.x * 10) / 10);
    setValue(yEl, Math.round(at.y * 10) / 10);
  } else {
    for (const el of [xEl, yEl]) if (document.activeElement !== el) el.value = "";
  }
  // Sorties : d'après les points analysés et ce que Bobine sait faire.
  const analysed = points.filter((p) => p.samples.length > 1).length;
  const kinds = outputKinds(analysed, { nulls: state.canNull, cornerPin: canCornerPin });
  if (!kinds.includes(applyTo)) applyTo = kinds[0] ?? "stabilize";
  fillSelect(
    applyEl,
    kinds.map((k) => [k, say(OUTPUT_TEXT[k])]),
  );
  applyEl.value = applyTo;
  applyEl.title = applyTo === "corners" ? say("tipCorners") : "";
  $("apply-row").hidden = kinds.length === 0;
  const needsTarget = applyTo === "transform" || applyTo === "corners";
  const sequence = activeSequence(state.project);
  const t = state.target;
  const targets =
    needsTarget && state.project && sequence && t && t.action === "stabilize"
      ? trackTargets(state.project, sequence, t.video, applyTo === "corners")
      : [];
  if (!targets.some((c) => c.id === chosenTarget)) chosenTarget = targets[0]?.id ?? "";
  fillSelect(
    targetEl,
    targets.length > 0 ? targets.map((c) => [c.id, c.name]) : [["", say("noTargets")]],
  );
  targetEl.value = chosenTarget;
  targetEl.disabled = targets.length === 0;
  $("target-row").hidden = !needsTarget || kinds.length === 0;
  $("axes-row").hidden = applyTo !== "transform";
  $("t-rotation-row").hidden = applyTo !== "transform" || analysed < 2;
  $("t-scale-row").hidden = applyTo !== "transform" || analysed < 2;
  runEl.textContent = say("runApply");
  runEl.disabled = state.busy || kinds.length === 0 || (needsTarget && !chosenTarget);
}

function setTrackOptions(next: Partial<TrackOptions>): void {
  if (!track) return;
  track = { ...track, options: { ...track.options, ...next } };
  sendShapes();
  draw();
}

function applyTrack(): void {
  if (!track) return;
  const axes = AXES.find((a) => a === axesEl.value) ?? "xy";
  const output: TrackOutput =
    applyTo === "transform"
      ? {
          kind: "transform",
          target: chosenTarget,
          axes,
          rotation: tRotationEl.checked,
          scale: tScaleEl.checked,
        }
      : applyTo === "corners"
        ? { kind: "corners", target: chosenTarget }
        : { kind: applyTo };
  void bobine.post({ type: "track-apply", clip: track.clip, output }).catch(() => undefined);
}

function analyze(direction: "forward" | "backward", steps: number | null): void {
  const t = shownTime();
  if (!track || t === null || state.busy) return;
  void bobine
    .post({ type: "track-run", clip: track.clip, direction, steps, from: t })
    .catch(() => undefined);
}

/** Pose le point `id` en `center` à l'image montrée (la logique relance l'analyse si besoin). */
function placeAt(id: string, center: Vec2): void {
  const t = shownTime();
  if (!track || t === null) return;
  track = {
    ...track,
    points: track.points.map((p) =>
      p.id === id
        ? {
            ...p,
            samples: [
              ...p.samples.filter((s) => Math.abs(s.t - t) > 0.5 / (trackClip()?.fps ?? 30)),
              { t, x: center.x, y: center.y, c: 1, state: "set" as const },
            ].sort((a, b) => a.t - b.t),
          }
        : p,
    ),
  };
  void bobine
    .post({ type: "track-set", clip: track.clip, point: id, t, x: center.x, y: center.y })
    .catch(() => undefined);
}

/** Change la taille du motif ou de la zone de recherche du point choisi (côté en pixels). */
function resize(which: "feature" | "search", side: number): void {
  if (!track || !selectedPoint) return;
  track = {
    ...track,
    points: track.points.map((p) => {
      if (p.id !== selectedPoint) return p;
      const half = side / 2;
      // La zone de recherche reste plus grande que le motif.
      if (which === "feature") {
        const search = Math.max(half + 2, p.search.w, p.search.h);
        return { ...p, feature: { w: half, h: half }, search: { w: search, h: search } };
      }
      const feature = Math.max(p.feature.w, p.feature.h);
      const search = Math.max(half, feature + 2);
      return { ...p, search: { w: search, h: search } };
    }),
  };
  sendShapes();
  draw();
  drawFrame();
}

function endDrag(): void {
  const d = drag;
  drag = null;
  const t = shownTime();
  if (!d || !track || t === null) return;
  const { point } = d;
  touched();
  if (d.handle.kind === "move") {
    placeAt(point.id, point.center);
  } else {
    track = {
      ...track,
      points: track.points.map((p) =>
        p.id === point.id
          ? { ...p, feature: point.feature, search: point.search, attach: point.attach }
          : p,
      ),
    };
    sendShapes();
  }
  draw();
  drawFrame();
}

/** Pose un point à l'image montrée, en `at` (pixels de la source), et le choisit. */
function addPoint(at: Vec2): DrawnPoint | null {
  const clip = trackClip();
  const t = shownTime();
  if (!clip || t === null) return null;
  const points = track?.points ?? [];
  if (points.length >= MAX_POINTS) return null;
  touched();
  const id = freePointId(points);
  const center = {
    x: Math.min(clip.source.width, Math.max(0, at.x)),
    y: Math.min(clip.source.height, Math.max(0, at.y)),
  };
  const point = newPoint(id, center, t, clip.source);
  track = {
    clip: clip.id,
    points: [...points, point],
    options: track?.options ?? TRACK_DEFAULTS,
  };
  selectedPoint = id;
  sendShapes();
  void bobine
    .post({ type: "track-set", clip: clip.id, point: id, t, x: center.x, y: center.y })
    .catch(() => undefined);
  draw();
  drawFrame();
  return { id, center, feature: point.feature, search: point.search, attach: point.attach };
}

function removeSelected(): void {
  if (!track || !selectedPoint || state.busy) return;
  touched();
  track = { ...track, points: track.points.filter((p) => p.id !== selectedPoint) };
  selectedPoint = track.points[0]?.id ?? null;
  sendShapes();
  draw();
  drawFrame();
}

export const pointsTool: PanelTool = {
  id: "track",

  setup() {
    labels([
      ["add-point", "addPoint"],
      ["prefilter-label", "fieldPrefilter"],
      ["blur-label", "fieldBlur"],
      ["subpixel-label", "fieldSubpixel"],
      ["adapt-label", "fieldAdapt"],
      ["threshold-label", "fieldThreshold"],
      ["below-label", "fieldBelow"],
      ["p-feature-label", "fieldPattern"],
      ["p-search-label", "fieldSearch"],
      ["point-label", "fieldPoint"],
      ["apply-label", "fieldType"],
      ["target-label", "fieldTarget"],
      ["axes-label", "fieldAxes"],
      ["t-scale-label", "fieldScale"],
      ["t-rotation-label", "followRotation"],
    ]);
    tips([
      ["prefilter-label", "tipPrefilter"],
      ["adapt-label", "tipAdapt"],
      ["p-feature-label", "tipPattern"],
      ["p-search-label", "tipSearch"],
      ["add-point", "trackHint"],
    ]);
    numeric(featureEl, 8, 400, (v) => resize("feature", v), 2);
    numeric(searchEl, 12, 1200, (v) => resize("search", v), 2);
    const move = (axis: "x" | "y", v: number) => {
      const p = track?.points.find((x) => x.id === selectedPoint);
      const t = shownTime();
      const s = p && t !== null ? nearestSample(p, t) : null;
      if (p && s) placeAt(p.id, axis === "x" ? { x: v, y: s.y } : { x: s.x, y: v });
      drawFrame();
    };
    for (const [el, axis] of [
      [xEl, "x"],
      [yEl, "y"],
    ] as const) {
      // Une position se pose à la sortie du champ (Entrée), pas à chaque chiffre tapé.
      el.addEventListener("change", () => {
        if (Number.isFinite(el.valueAsNumber)) move(axis, el.valueAsNumber);
        el.blur();
        draw();
      });
    }
    fillSelect(
      prefilterEl,
      PREFILTERS.map((p) => [p, say(PREFILTER_TEXT[p])]),
    );
    fillSelect(
      belowEl,
      BELOW.map((b) => [b, say(BELOW_TEXT[b])]),
    );
    fillSelect(
      axesEl,
      AXES.map((a) => [a, say(AXES_TEXT[a])]),
    );

    prefilterEl.addEventListener("change", () => {
      const prefilter = PREFILTERS.find((p) => p === prefilterEl.value);
      if (prefilter) setTrackOptions({ prefilter });
    });
    belowEl.addEventListener("change", () => {
      const below = BELOW.find((b) => b === belowEl.value);
      if (below) setTrackOptions({ below });
    });
    subpixelEl.addEventListener("change", () => setTrackOptions({ subpixel: subpixelEl.checked }));
    adaptEl.addEventListener("change", () => setTrackOptions({ adapt: adaptEl.checked }));
    numeric(blurEl, 0.5, 20, (v) => setTrackOptions({ blur: v }), 0.5);
    numeric(thresholdEl, 0, 100, (v) => setTrackOptions({ threshold: v }));
    applyEl.addEventListener("change", () => {
      const kind = outputKinds(MAX_POINTS, { nulls: true, cornerPin: true }).find(
        (k) => k === applyEl.value,
      );
      if (kind) applyTo = kind;
      draw();
    });
    targetEl.addEventListener("change", () => {
      chosenTarget = targetEl.value;
      draw();
    });
    axesEl.addEventListener("change", () => draw());
    tScaleEl.addEventListener("change", () => draw());
    tRotationEl.addEventListener("change", () => draw());

    // Le bouton pose un point au milieu de ce qu'on voit de l'image (zoomée ou non).
    $("add-point").addEventListener("click", () => {
      const view = state.frameView;
      if (!view) return;
      const shift = (track?.points.length ?? 0) * 24 * (window.devicePixelRatio || 1);
      addPoint(toSource(view, { x: canvas.width / 2 + shift, y: canvas.height / 2 }));
    });
    $("remove-point").addEventListener("click", removeSelected);

    // Sur l'image : saisir une poignée ; ailleurs, avec l'outil « Ajouter un point », un clic pose
    // un nouveau point, aussitôt glissable.
    canvas.addEventListener("pointerdown", (e) => {
      const at = pointerSource(e);
      if (e.button !== 0 || !at || !state.frameView || !trackClip() || state.busy) return;
      if (state.mode !== "select" && state.mode !== "point") return;
      const radius = hitRadius(state.frameView, window.devicePixelRatio || 1);
      const shown = drawnPoints().map((d) => d.point);
      const handle = hitTest(shown, at, radius, selectedPoint, e.altKey);
      if (handle) {
        selectedPoint = handle.point;
        const point = shown.find((p) => p.id === handle.point);
        if (point) {
          drag = { handle, from: at, point };
          canvas.setPointerCapture(e.pointerId);
        }
      } else if (state.mode === "point") {
        const point = addPoint(at);
        if (point) {
          drag = { handle: { point: point.id, kind: "move" }, from: at, point };
          canvas.setPointerCapture(e.pointerId);
        }
      }
      draw();
      drawFrame();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const at = pointerSource(e);
      if (!at) return;
      // Le glissé part toujours du point tel qu'il était à la saisie.
      const origin = track?.points.find((p) => p.id === drag?.point.id);
      const t = shownTime();
      const s = origin && t !== null ? (nearestSample(origin, t) ?? null) : null;
      const base: DrawnPoint | null =
        origin && s
          ? {
              id: origin.id,
              center: { x: s.x, y: s.y },
              feature: origin.feature,
              search: origin.search,
              attach: origin.attach,
            }
          : null;
      if (!base) return;
      drag = { ...drag, point: dragged(base, drag.handle.kind, drag.from, at) };
      drawFrame();
    });

    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
  },

  projectLoaded: async (project) => {
    canCornerPin = cornerPinSupported(await engines, project);
  },

  clipChanged() {
    track = null;
    selectedPoint = null;
    drag = null;
    openTrack();
  },

  chosen: openTrack,
  draw: drawTrack,
  drawFrame: drawPoints,
  timeline,
  analyze,
  canAnalyze: () => (track?.points.length ?? 0) > 0,
  dragging: () => drag !== null,
  cancel() {
    if (!drag) return false;
    drag = null;
    return true;
  },
  removeSelected,

  run() {
    applyTrack();
  },

  onMessage(data) {
    const message = asTrackMessage(data);
    if (message?.type !== "track") return false;
    const clip = trackClip();
    if (!clip || message.view.clip !== clip.id || drag) return true;
    const points = pointsOfView(message.view);
    const first = track === null;
    track = { clip: clip.id, points, options: message.view.options };
    if (!points.some((p) => p.id === selectedPoint)) selectedPoint = points[0]?.id ?? null;
    // Calque sans point à l'ouverture : l'outil « Ajouter un point » est prêt.
    if (first && points.length === 0 && state.mode === "select") state.mode = "point";
    draw();
    drawFrame();
    return true;
  },
};
