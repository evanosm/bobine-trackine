// Outil « Suivre des points » du panneau : 1 à 4 points dessinés sur l'image et glissés, quatre
// boutons d'analyse, courbe de confiance, réglages du suivi et sorties (stabiliser, transformer,
// un nul par point, coins). Le suivi lui-même vit dans la logique (`tools/points.ts`) : le panneau
// en montre la vue (message `track`) et lui envoie ses changements.
import { activeSequence, bobine, type Vec2 } from "@bobine/plugin-sdk";
import { cornerPinSupported } from "../cornerPin";
import { say, type TextKey } from "../i18n";
import { bobineEngines, scriptUrl } from "../manifest";
import { fpsOf, seconds, speedRate } from "../model";
import {
  type DrawnPoint,
  dragged,
  type Handle,
  hitTest,
  toCanvas,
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
import { trackTargets } from "../target";
import { asTrackMessage, type OutputKind, outputKinds, type TrackOutput } from "../trackMessages";
import { snapTime } from "../trackPlan";
import {
  $,
  canvas,
  cssColor,
  draw,
  drawFrame,
  fillSelect,
  labels,
  numeric,
  pointerSource,
  runEl,
  setValue,
  sized,
  state,
  thumbTime,
  tips,
} from "./shell";
import type { PanelTool } from "./tool";

/** Plage `engines.bobine` du manifeste : dit si l'effet `corner_pin` existe (lue une fois). */
const engines = bobineEngines(scriptUrl());
let canCornerPin = false;

/** Le suivi du clip montré : ses points (positions relues de la logique) et ses réglages. */
let track: { clip: string; points: TrackPoint[]; options: TrackOptions } | null = null;
let selectedPoint: string | null = null;
/** Glissé en cours : la poignée, où elle a été saisie, et le point tel qu'il est maintenant. */
let drag: { handle: Handle; from: Vec2; point: DrawnPoint } | null = null;

const curve = $<HTMLCanvasElement>("curve");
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
  return snapTime(thumbTime(t), clip.fps);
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

function drawPoints(
  ctx: CanvasRenderingContext2D,
  view: View,
  accent: string,
  ratio: number,
): void {
  const fg = cssColor("--color-fg", "#eee");
  for (const { point, exact } of drawnPoints()) {
    const selected = point.id === selectedPoint;
    const color = selected ? accent : fg;
    ctx.globalAlpha = exact ? 1 : 0.45;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    const rect = (h: { w: number; h: number }) => {
      const a = toCanvas(view, { x: point.center.x - h.w, y: point.center.y - h.h });
      ctx.strokeRect(a.x, a.y, 2 * h.w * view.k, 2 * h.h * view.k);
    };
    // Zone de recherche en pointillés, motif en trait plein, coins en petits carrés.
    ctx.lineWidth = ratio;
    ctx.setLineDash([4 * ratio, 3 * ratio]);
    rect(point.search);
    ctx.setLineDash([]);
    ctx.lineWidth = (selected ? 2 : 1.5) * ratio;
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
          ctx.fillRect(c.x - s, c.y - s, 2 * s, 2 * s);
        }
      }
    }
    // Point d'attache : une croix, reliée au centre s'il en est décalé.
    const centre = toCanvas(view, point.center);
    const attach = toCanvas(view, {
      x: point.center.x + point.attach.x,
      y: point.center.y + point.attach.y,
    });
    const arm = 6 * ratio;
    ctx.lineWidth = 1.5 * ratio;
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
    ctx.font = `600 ${11 * ratio}px sans-serif`;
    const corner = toCanvas(view, {
      x: point.center.x - point.feature.w,
      y: point.center.y - point.feature.h,
    });
    ctx.fillText(number(point.id), corner.x, corner.y - 3 * ratio);
  }
  ctx.globalAlpha = 1;
}

/** Courbe de confiance de chaque point sur la durée du clip, seuil et image affichée. */
function drawCurve(): void {
  const t = state.target;
  const ctx = sized(curve);
  if (!ctx || !t || t.action !== "stabilize" || !track) return;
  ctx.clearRect(0, 0, curve.width, curve.height);
  const clip = t.video.clip;
  const rate = speedRate(clip);
  const start = seconds(clip.source_in);
  const end = start + seconds(clip.duration) * Math.abs(rate || 1);
  const ratio = window.devicePixelRatio || 1;
  const pad = 3 * ratio;
  const x = (time: number) => ((time - start) / (end - start || 1)) * curve.width;
  const y = (c: number) => pad + (1 - c) * (curve.height - 2 * pad);
  const accent = cssColor("--color-accent-solid", "#e5484d");
  const muted = cssColor("--color-fg-muted", "#999");
  ctx.lineWidth = ratio;
  ctx.strokeStyle = muted;
  ctx.setLineDash([3 * ratio, 3 * ratio]);
  ctx.beginPath();
  ctx.moveTo(0, y(track.options.threshold / 100));
  ctx.lineTo(curve.width, y(track.options.threshold / 100));
  ctx.stroke();
  ctx.setLineDash([]);
  for (const p of track.points) {
    const samples = p.samples.filter((s) => s.state !== "set");
    if (samples.length === 0) continue;
    ctx.strokeStyle = p.id === selectedPoint ? accent : muted;
    ctx.lineWidth = (p.id === selectedPoint ? 1.5 : 1) * ratio;
    ctx.beginPath();
    samples.forEach((s, i) => {
      if (i === 0) ctx.moveTo(x(s.t), y(s.c));
      else ctx.lineTo(x(s.t), y(s.c));
    });
    ctx.stroke();
  }
  const now = shownTime();
  if (now !== null) {
    ctx.fillStyle = cssColor("--color-fg", "#eee");
    ctx.fillRect(x(now) - ratio / 2, 0, ratio, curve.height);
  }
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
  $("point-name").textContent = selected ? say("pointLabel", { point: number(selected.id) }) : "";
  const remove = $<HTMLButtonElement>("remove-point");
  remove.hidden = !selected;
  remove.textContent = selected ? say("removePoint", { point: number(selected.id) }) : "";
  $<HTMLButtonElement>("add-point").disabled = !clip || points.length >= MAX_POINTS;
  for (const [id] of ANALYZE) $<HTMLButtonElement>(id).disabled = state.busy || points.length === 0;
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
  $("transform-row").hidden = applyTo !== "transform" || analysed < 2;
  runEl.textContent = say("runApply");
  runEl.disabled = state.busy || kinds.length === 0 || (needsTarget && !chosenTarget);
  drawCurve();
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

function endDrag(): void {
  const d = drag;
  drag = null;
  const t = shownTime();
  if (!d || !track || t === null) return;
  const { point } = d;
  if (d.handle.kind === "move") {
    track = {
      ...track,
      points: track.points.map((p) =>
        p.id === point.id
          ? {
              ...p,
              samples: [
                ...p.samples.filter((s) => Math.abs(s.t - t) > 0.5 / (trackClip()?.fps ?? 30)),
                { t, x: point.center.x, y: point.center.y, c: 1, state: "set" as const },
              ].sort((a, b) => a.t - b.t),
            }
          : p,
      ),
    };
    void bobine
      .post({
        type: "track-set",
        clip: track.clip,
        point: point.id,
        t,
        x: point.center.x,
        y: point.center.y,
      })
      .catch(() => undefined);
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

/** Boutons d'analyse : un signe, le texte en infobulle et pour les lecteurs d'écran. */
const ANALYZE: [string, TextKey][] = [
  ["back-one", "analyzeBackOne"],
  ["back", "analyzeBack"],
  ["forward", "analyzeForward"],
  ["forward-one", "analyzeForwardOne"],
];

export const pointsTool: PanelTool = {
  id: "track",
  choice: "toolTrack",
  jobTitle: "runTrack",

  setup() {
    labels([
      ["track-hint", "trackHint"],
      ["add-point", "addPoint"],
      ["confidence-label", "fieldConfidence"],
      ["prefilter-label", "fieldPrefilter"],
      ["blur-label", "fieldBlur"],
      ["subpixel-label", "fieldSubpixel"],
      ["adapt-label", "fieldAdapt"],
      ["threshold-label", "fieldThreshold"],
      ["below-label", "fieldBelow"],
      ["apply-label", "fieldApplyTo"],
      ["target-label", "fieldTarget"],
      ["axes-label", "fieldAxes"],
      ["transform-label", "fieldFollow"],
      ["t-scale-label", "followScale"],
      ["t-rotation-label", "followRotation"],
    ]);
    tips([
      ["prefilter-label", "tipPrefilter"],
      ["adapt-label", "tipAdapt"],
    ]);
    for (const [id, key] of ANALYZE) {
      $(id).title = say(key);
      $(id).setAttribute("aria-label", say(key));
    }
    $("analyze").setAttribute("aria-label", say("analyzeGroup"));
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

    $("add-point").addEventListener("click", () => {
      const clip = trackClip();
      const t = shownTime();
      if (!clip || t === null) return;
      const points = track?.points ?? [];
      if (points.length >= MAX_POINTS) return;
      const id = freePointId(points);
      // Un nouveau point se pose un peu à côté des autres, pour ne pas les recouvrir.
      const shift = points.length * clip.source.width * 0.08;
      const center = { x: clip.source.width / 2 + shift, y: clip.source.height / 2 };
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
    });

    $("remove-point").addEventListener("click", () => {
      if (!track || !selectedPoint) return;
      track = { ...track, points: track.points.filter((p) => p.id !== selectedPoint) };
      selectedPoint = track.points[0]?.id ?? null;
      sendShapes();
      draw();
      drawFrame();
    });

    $("back-one").addEventListener("click", () => analyze("backward", 1));
    $("back").addEventListener("click", () => analyze("backward", null));
    $("forward").addEventListener("click", () => analyze("forward", null));
    $("forward-one").addEventListener("click", () => analyze("forward", 1));

    canvas.addEventListener("pointerdown", (e) => {
      const at = pointerSource(e);
      if (!at || !state.frameView || !trackClip() || state.busy) return;
      const radius = (8 * (window.devicePixelRatio || 1)) / state.frameView.k;
      const shown = drawnPoints().map((d) => d.point);
      const handle = hitTest(shown, at, radius, selectedPoint, e.altKey);
      selectedPoint = handle?.point ?? selectedPoint;
      const point = shown.find((p) => p.id === handle?.point);
      if (handle && point) {
        drag = { handle, from: at, point };
        canvas.setPointerCapture(e.pointerId);
      }
      draw();
      drawFrame();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const at = pointerSource(e);
      if (!at) return;
      const start = drawnPoints().find((d) => d.point.id === drag?.point.id);
      if (!start) return;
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
    openTrack();
  },

  chosen: openTrack,
  draw: drawTrack,
  drawFrame: drawPoints,
  repaint: drawCurve,

  run() {
    applyTrack();
  },

  onMessage(data) {
    const message = asTrackMessage(data);
    if (message?.type !== "track") return false;
    const clip = trackClip();
    if (!clip || message.view.clip !== clip.id || drag) return true;
    const points = pointsOfView(message.view);
    track = { clip: clip.id, points, options: message.view.options };
    if (!points.some((p) => p.id === selectedPoint)) selectedPoint = points[0]?.id ?? null;
    draw();
    drawFrame();
    return true;
  },
};
