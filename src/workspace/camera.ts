// Outil « Caméra » de l'espace de suivi : réglages de la résolution (focale, détail), points du
// décor dessinés sur l'image (couleur selon leur erreur), choix d'un ou plusieurs points (clic,
// Maj+clic, lasso), plan en grille sur 3 points ou plus (glissé pour le déplacer, taille et angle
// réglables), sorties : un nul par point ou un clip posé sur le plan. La résolution vit dans la
// logique (`tools/camera.ts`) : l'espace lui demande ce qu'il dessine.
import { activeSequence, bobine, type Vec2 } from "@bobine/plugin-sdk";
import {
  asCameraMessage,
  type CameraFrameView,
  type CameraSettings,
  type CameraView,
  DEFAULT_CAMERA,
  DETAILS,
  type Detail,
  errorLevel,
  FOCAL_MODES,
  type FocalMode,
  gridLines,
  hitPlane,
  lassoPoints,
  nextSelection,
  ontoPlane,
  type Plane,
  type PlaneRect,
  pickPoint,
  project,
  rayThrough,
  rectCorners,
  type Vec3,
} from "../camera";
import { cornerPinSupported } from "../cornerPin";
import { formatNumber, say, type TextKey } from "../i18n";
import { bobineEngines, scriptUrl } from "../manifest";
import { findClip, fpsOf, mediaOf } from "../model";
import { toCanvas, type View } from "../panelGeometry";
import { hitRadius } from "../stageGeometry";
import { fromLot, toLot } from "../surface";
import { trackTargets } from "../target";
import { snapTime } from "../trackPlan";
import {
  $,
  canvas,
  cssColor,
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
} from "./shell";
import type { PanelTool } from "./tool";

const engines = bobineEngines(scriptUrl());
let canCornerPin = false;

/** La caméra du clip montré (réglages et état de la résolution), et ses points à l'image montrée. */
let view: CameraView | null = null;
let frame: CameraFrameView | null = null;
let requested: string | null = null;
let selected: number[] = [];
/** Plan des points choisis (`key` = leurs numéros) et le rectangle réglé dessus. */
let plane: { key: string; plane: Plane | null } | null = null;
let rect: PlaneRect | null = null;
/** Glissé en cours : un lasso (points du pointeur), ou le centre du rectangle. */
let gesture: { kind: "lasso"; path: Vec2[]; add: boolean } | { kind: "center" } | null = null;

type Output = "nulls" | "plane";
let applyTo: Output = "nulls";
let chosenTarget = "";

const focalEl = $<HTMLSelectElement>("c-focal");
const lengthEl = $<HTMLInputElement>("c-length");
const unitEl = $<HTMLSelectElement>("c-unit");
const sensorEl = $<HTMLInputElement>("c-sensor");
const detailEl = $<HTMLSelectElement>("c-detail");
const applyEl = $<HTMLSelectElement>("c-apply-to");
const targetEl = $<HTMLSelectElement>("c-target");
const sizeEl = $<HTMLInputElement>("c-size");
const angleEl = $<HTMLInputElement>("c-angle");

const FOCAL_TEXT: Record<FocalMode, TextKey> = {
  unknown: "focalUnknown",
  known: "focalKnown",
  varying: "focalVarying",
};
const DETAIL_TEXT: Record<Detail, TextKey> = {
  light: "detailLight",
  normal: "detailNormal",
  fine: "detailFine",
};

function cameraClip(): {
  id: string;
  source: { width: number; height: number };
  fps: number;
} | null {
  const t = state.target;
  if (t?.action !== "stabilize" || state.tool !== "camera") return null;
  return {
    id: t.video.clip.id,
    source: { width: t.media.info.width, height: t.media.info.height },
    fps: fpsOf(t.media.info.fps) || 30,
  };
}

const settings = (): CameraSettings => view?.settings ?? DEFAULT_CAMERA;
const solved = () => view?.status === "solved" || view?.status === "rotation_only";

function post(message: Record<string, unknown>): void {
  void bobine.post(message).catch(() => undefined);
}

/** Demande les points de l'image montrée (une fois par image). */
function requestFrame(): void {
  const clip = cameraClip();
  const t = state.target;
  if (!clip || !t || !solved()) return;
  const time = snapTime(frameTime(), clip.fps);
  const key = `${clip.id}@${time}`;
  if (key === requested) return;
  requested = key;
  post({ type: "camera-frame-get", clip: clip.id, t: time });
}

function changeSettings(next: Partial<CameraSettings>): void {
  const clip = cameraClip();
  if (!clip || !view) return;
  view = { ...view, settings: { ...settings(), ...next } };
  post({ type: "camera-settings", clip: clip.id, settings: view.settings });
  draw();
}

/** Proportions du clip choisi pour le plan (largeur / hauteur), 16:9 sans lui. */
function targetRatio(): number {
  const sequence = activeSequence(state.project);
  const found = sequence ? findClip(sequence, chosenTarget) : null;
  const media = found && state.project ? mediaOf(state.project, found.clip) : null;
  return media ? media.info.width / media.info.height : 16 / 9;
}

/** Demande le plan des points choisis, quand il en faut un. */
function requestPlane(): void {
  const clip = cameraClip();
  if (!clip || !frame || applyTo !== "plane" || selected.length < 3) return;
  const key = [...selected].sort((a, b) => a - b).join(",");
  if (plane?.key === key) return;
  plane = { key, plane: null };
  post({ type: "camera-plane-get", clip: clip.id, points: selected, reference: frame.index });
}

/** Pixels de la source d'un point du monde vu à l'image montrée. */
function seen(x: Vec3): Vec2 | null {
  const clip = cameraClip();
  if (!frame || !view?.lot || !clip) return null;
  const p = project(frame.camera, view.lot, x);
  if (!p) return null;
  const k = { x: view.lot.width / clip.source.width, y: view.lot.height / clip.source.height };
  return fromLot(p, k);
}

/** Trace le chemin en cours deux fois : un liseré sombre, puis la couleur (lisible sur toute image). */
function stroke(ctx: CanvasRenderingContext2D, halo: string, color: string, width: number): void {
  ctx.globalAlpha = 0.6;
  ctx.strokeStyle = halo;
  ctx.lineWidth = width * 2.5;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function drawCamera(ctx: CanvasRenderingContext2D, v: View, accent: string, ratio: number): void {
  requestFrame();
  if (!frame || !cameraClip()) return;
  const colors = {
    good: cssColor("--color-ok", "#3dd68c"),
    fair: cssColor("--color-warning", "#ffc53d"),
    poor: cssColor("--color-danger", "#ff6369"),
  };
  const halo = cssColor("--color-bg", "#141414");
  // Grille du plan d'abord : les points restent lisibles par-dessus.
  const p = plane?.plane;
  if (applyTo === "plane" && p && rect) {
    ctx.beginPath();
    for (const [a, b] of gridLines(rectCorners(p, rect), 4)) {
      const sa = seen(a);
      const sb = seen(b);
      if (!sa || !sb) continue;
      const ca = toCanvas(v, sa);
      const cb = toCanvas(v, sb);
      ctx.moveTo(ca.x, ca.y);
      ctx.lineTo(cb.x, cb.y);
    }
    stroke(ctx, halo, accent, 1.5 * ratio);
  }
  const chosen = new Set(selected);
  const fg = cssColor("--color-fg", "#eee");
  for (const point of frame.points) {
    const c = toCanvas(v, point);
    ctx.fillStyle = colors[errorLevel(point.e)];
    ctx.beginPath();
    ctx.arc(c.x, c.y, (chosen.has(point.i) ? 3 : 2.5) * ratio, 0, Math.PI * 2);
    ctx.fill();
    if (chosen.has(point.i)) {
      ctx.beginPath();
      ctx.arc(c.x, c.y, 5 * ratio, 0, Math.PI * 2);
      stroke(ctx, halo, fg, 1.25 * ratio);
    }
  }
  if (gesture?.kind === "lasso" && gesture.path.length > 1) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = ratio;
    ctx.setLineDash([4 * ratio, 3 * ratio]);
    ctx.beginPath();
    gesture.path.forEach((q, i) => {
      const c = toCanvas(v, q);
      if (i === 0) ctx.moveTo(c.x, c.y);
      else ctx.lineTo(c.x, c.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function statusText(): string {
  if (!view?.status) return say("cameraNotSolved");
  if (view.status === "failed") return say("cameraStatusFailed");
  if (view.status === "rotation_only") return say("cameraStatusRotation");
  return say("cameraStatus", {
    points: view.points,
    error: formatNumber(
      ((view.error ?? 0) * (cameraClip()?.source.width ?? 1)) / (view.lot?.width ?? 1),
      2,
    ),
  });
}

function drawTools(): void {
  const s = settings();
  focalEl.value = s.focal;
  setValue(lengthEl, s.length);
  unitEl.value = s.unit;
  setValue(sensorEl, s.sensor);
  detailEl.value = s.detail;
  $("c-length-row").hidden = s.focal !== "known";
  $("c-sensor-row").hidden = s.focal !== "known" || s.unit !== "mm";
  $("c-status").textContent = statusText();
  $("c-status").dataset.status = view?.status ?? "none";
  const ready = solved();
  // Comment choisir des points : en infobulle sur la ligne « Choix ».
  $("c-selection-label").title = say(
    view?.status === "rotation_only" || !canCornerPin ? "cameraHintNulls" : "cameraHint",
  );
  $("c-selection").textContent = !ready
    ? say("cameraNotSolved")
    : selected.length === 0
      ? say("noPointChosen")
      : say("pointsChosen", { count: selected.length });
  $<HTMLButtonElement>("c-clear").disabled = selected.length === 0;
  $<HTMLButtonElement>("c-solve").hidden = !view?.status;
  $<HTMLButtonElement>("c-solve").disabled = state.busy;
  // Sorties : un plan demande une vraie profondeur (pas une rotation seule) et l'effet de coins.
  const kinds: Output[] =
    view?.status === "rotation_only" || !canCornerPin ? ["nulls"] : ["nulls", "plane"];
  if (!state.canNull) kinds.splice(kinds.indexOf("nulls"), 1);
  if (!kinds.includes(applyTo)) applyTo = kinds[0] ?? "nulls";
  fillSelect(
    applyEl,
    kinds.map((k) => [k, say(k === "nulls" ? "cameraOutNulls" : "cameraOutPlane")]),
  );
  applyEl.value = applyTo;
  $("c-apply-row").hidden = !ready || kinds.length === 0;
  const plan = ready && applyTo === "plane";
  const sequence = activeSequence(state.project);
  const t = state.target;
  const targets =
    plan && state.project && sequence && t?.action === "stabilize"
      ? trackTargets(state.project, sequence, t.video, true)
      : [];
  if (!targets.some((c) => c.id === chosenTarget)) chosenTarget = targets[0]?.id ?? "";
  fillSelect(
    targetEl,
    targets.length > 0 ? targets.map((c) => [c.id, c.name]) : [["", say("noTargets")]],
  );
  targetEl.value = chosenTarget;
  targetEl.disabled = targets.length === 0;
  for (const id of ["c-target-row", "c-size-row", "c-angle-row"]) $(id).hidden = !plan;
  if (rect) {
    setValue(sizeEl, rect.size);
    setValue(angleEl, rect.angle);
    rect = { ...rect, ratio: targetRatio() };
  }
  requestPlane();
  if (!ready) {
    runEl.textContent = say("cameraSolve");
    runEl.disabled = state.busy;
  } else {
    runEl.textContent = say("runApply");
    runEl.disabled =
      state.busy ||
      kinds.length === 0 ||
      selected.length === 0 ||
      (applyTo === "plane" && (selected.length < 3 || !chosenTarget || !plane?.plane || !rect));
  }
}

function endGesture(e: PointerEvent): void {
  const g = gesture;
  gesture = null;
  if (!g || g.kind === "center" || !frame || !state.frameView) {
    drawFrame();
    return;
  }
  const at = pointerSource(e);
  let picked: number[] = [];
  const [first] = g.path;
  const spread = first
    ? Math.max(...g.path.map((p) => Math.hypot(p.x - first.x, p.y - first.y)))
    : 0;
  const radius = hitRadius(state.frameView, window.devicePixelRatio || 1);
  if (g.path.length >= 3 && spread > radius) picked = lassoPoints(frame.points, g.path);
  else if (at) {
    const one = pickPoint(frame.points, at, radius);
    picked = one === null ? [] : [one];
  }
  selected = nextSelection(selected, picked, g.add);
  draw();
  drawFrame();
}

/** Le pointeur `at` (source) tombe dans le rectangle posé sur le plan, à l'image montrée. */
function onRect(at: Vec2): boolean {
  const p = plane?.plane;
  if (applyTo !== "plane" || !p || !rect) return false;
  const q = rectCorners(p, rect).map(seen);
  if (q.some((x) => x === null)) return false;
  const quad = q as Vec2[];
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i] as Vec2;
    const b = quad[(i + 1) % 4] as Vec2;
    const cross = Math.sign((b.x - a.x) * (at.y - a.y) - (b.y - a.y) * (at.x - a.x));
    if (cross !== 0 && sign !== 0 && cross !== sign) return false;
    if (cross !== 0) sign = cross;
  }
  return true;
}

export const cameraTool: PanelTool = {
  id: "camera",

  setup() {
    labels([
      ["c-focal-label", "fieldFocal"],
      ["c-length-label", "fieldFocalLength"],
      ["c-sensor-label", "fieldSensor"],
      ["c-detail-label", "fieldDetail"],
      ["c-apply-label", "fieldType"],
      ["c-status-label", "fieldState"],
      ["c-selection-label", "fieldChoice"],
      ["c-target-label", "fieldTarget"],
      ["c-size-label", "fieldSize"],
      ["c-angle-label", "fieldAngle"],
      ["c-clear", "clearChoice"],
      ["c-solve", "cameraSolveAgain"],
    ]);
    tips([
      ["c-focal-label", "tipFocal"],
      ["c-detail-label", "tipDetail"],
      ["c-sensor-label", "tipSensor"],
    ]);
    fillSelect(
      focalEl,
      FOCAL_MODES.map((m) => [m, say(FOCAL_TEXT[m])]),
    );
    fillSelect(unitEl, [
      ["mm", "mm"],
      ["px", "px"],
    ]);
    fillSelect(
      detailEl,
      DETAILS.map((d) => [d, say(DETAIL_TEXT[d])]),
    );
    focalEl.addEventListener("change", () => {
      const focal = FOCAL_MODES.find((m) => m === focalEl.value);
      if (focal) changeSettings({ focal });
    });
    unitEl.addEventListener("change", () => {
      const unit = unitEl.value === "px" ? "px" : "mm";
      // En pixels, une focale de 35 n'a pas de sens : on repart de la largeur de l'image.
      const length = unit === "px" ? (cameraClip()?.source.width ?? 1920) : 35;
      changeSettings({ unit, length });
    });
    detailEl.addEventListener("change", () => {
      const detail = DETAILS.find((d) => d === detailEl.value);
      if (detail) changeSettings({ detail });
    });
    numeric(lengthEl, 1, 100_000, (length) => changeSettings({ length }), 0.1);
    numeric(sensorEl, 1, 100, (sensor) => changeSettings({ sensor }), 0.1);
    applyEl.addEventListener("change", () => {
      applyTo = applyEl.value === "plane" ? "plane" : "nulls";
      draw();
      drawFrame();
    });
    targetEl.addEventListener("change", () => {
      chosenTarget = targetEl.value;
      draw();
      drawFrame();
    });
    numeric(
      sizeEl,
      5,
      2000,
      (size) => {
        if (rect) rect = { ...rect, size };
        drawFrame();
      },
      1,
    );
    numeric(
      angleEl,
      -180,
      180,
      (angle) => {
        if (rect) rect = { ...rect, angle };
        drawFrame();
      },
      1,
    );
    $("c-clear").addEventListener("click", () => {
      selected = [];
      draw();
      drawFrame();
    });
    $("c-solve").addEventListener("click", () => {
      const clip = cameraClip();
      if (clip && !state.busy) post({ type: "camera-solve", clip: clip.id });
    });

    canvas.addEventListener("pointerdown", (e) => {
      const at = pointerSource(e);
      if (e.button !== 0 || !at || !cameraClip() || !frame || state.busy) return;
      gesture =
        !e.shiftKey && onRect(at)
          ? { kind: "center" }
          : { kind: "lasso", path: [at], add: e.shiftKey };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!gesture) return;
      const at = pointerSource(e);
      const clip = cameraClip();
      if (!at || !clip) return;
      if (gesture.kind === "lasso") {
        gesture.path.push(at);
      } else if (frame && view?.lot && plane?.plane && rect) {
        // Le centre suit le pointeur sur le plan : rayon de la caméra de l'image montrée.
        const k = {
          x: view.lot.width / clip.source.width,
          y: view.lot.height / clip.source.height,
        };
        const hit = hitPlane(rayThrough(frame.camera, view.lot, toLot(at, k)), plane.plane);
        if (hit) rect = { ...rect, center: ontoPlane(plane.plane, hit) };
      }
      drawFrame();
    });
    canvas.addEventListener("pointerup", endGesture);
    canvas.addEventListener("pointercancel", endGesture);
  },

  projectLoaded: async (project) => {
    canCornerPin = cornerPinSupported(await engines, project);
  },

  clipChanged() {
    view = null;
    frame = null;
    requested = null;
    selected = [];
    plane = null;
    rect = null;
    const clip = cameraClip();
    if (clip) post({ type: "camera-open", clip: clip.id });
  },

  chosen() {
    requested = null;
    const clip = cameraClip();
    if (clip) post({ type: "camera-open", clip: clip.id });
  },

  draw: drawTools,
  wholeClip: true,
  // « Suivre en avant » (T) analyse la caméra de tout le clip.
  analyze() {
    const clip = cameraClip();
    if (clip && !state.busy) post({ type: "camera-solve", clip: clip.id });
  },
  cancel() {
    if (!gesture && selected.length === 0) return false;
    gesture = null;
    selected = [];
    return true;
  },
  drawFrame: drawCamera,

  run() {
    const clip = cameraClip();
    if (!clip) return;
    if (!solved()) {
      post({ type: "camera-solve", clip: clip.id });
      return;
    }
    const reference = frame?.index ?? 0;
    const output =
      applyTo === "plane" && rect
        ? { kind: "plane", target: chosenTarget, points: selected, rect }
        : { kind: "nulls", points: selected };
    post({ type: "camera-apply", clip: clip.id, output, reference });
  },

  onMessage(data) {
    const message = asCameraMessage(data);
    if (!message) return false;
    const clip = cameraClip();
    if (!clip) return true;
    if (message.type === "camera" && message.view.clip === clip.id) {
      const fresh = view?.status !== message.view.status || view?.points !== message.view.points;
      view = message.view;
      // Nouvelle résolution : les points d'avant n'existent plus.
      if (fresh) {
        frame = null;
        requested = null;
        selected = [];
        plane = null;
        rect = null;
      }
      draw();
      drawFrame();
    } else if (message.type === "camera-frame" && message.view.clip === clip.id) {
      frame = message.view;
      draw();
      drawFrame();
    } else if (message.type === "camera-plane" && message.clip === clip.id) {
      const key = [...message.points].sort((a, b) => a - b).join(",");
      if (plane?.key !== key) return true;
      plane = { key, plane: message.plane };
      const p = message.plane;
      if (p) {
        rect = {
          center: p.center,
          size: rect?.size ?? 100,
          ratio: targetRatio(),
          angle: rect?.angle ?? 0,
        };
      }
      draw();
      drawFrame();
    }
    return true;
  },
};
