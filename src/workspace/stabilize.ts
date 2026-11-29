// Outil « Stabiliser » de l'espace de suivi : méthode, caméra, lissage, cadrage et options avancées (les
// réglages de `state.options`, partagés avec « Accrocher le texte »), points suivis dessinés sur
// l'image, choisis au lasso et retirés. Changer un réglage ne relance pas l'analyse : la logique
// ne refait que le lissage et renvoie le résumé (`stab-state`).
import { bobine } from "@bobine/plugin-sdk";
import { formatNumber, say, type TextKey } from "../i18n";
import { MAX_CROP, MIN_CROP } from "../options";
import type { View } from "../panelGeometry";
import { asStabMessage, pointsInLasso, type StabState } from "../stabMessages";
import {
  type Framing,
  MAX_EXTRA_ZOOM,
  MAX_FEATHER,
  MAX_SYNTH_RANGE,
  type StabMethod,
} from "../stabOptions";
import {
  $,
  canvas,
  change,
  clipOf,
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
import type { PanelTool } from "./tool";

const methodEl = $<HTMLSelectElement>("method");
const cameraEl = $<HTMLSelectElement>("camera");
const smoothingEl = $<HTMLInputElement>("smoothing");
const keepScaleEl = $<HTMLInputElement>("keep-scale");
const framingEl = $<HTMLSelectElement>("framing");
const maxCropEl = $<HTMLInputElement>("max-crop");
const synthRangeEl = $<HTMLInputElement>("synth-range");
const featherEl = $<HTMLInputElement>("feather");
const extraZoomEl = $<HTMLInputElement>("extra-zoom");
const rollingEl = $<HTMLInputElement>("rolling");
const detailedEl = $<HTMLInputElement>("detailed");
const analyzeEl = $<HTMLButtonElement>("stab-analyze");
const removeEl = $<HTMLButtonElement>("stab-remove");
const restoreEl = $<HTMLButtonElement>("stab-restore");

const METHOD_TEXT: [StabMethod, TextKey][] = [
  ["position", "methodPosition"],
  ["similarity", "methodSimilarity"],
  ["perspective", "methodPerspective"],
  ["mesh", "methodMesh"],
];
const FRAMING_TEXT: [Framing, TextKey][] = [
  ["none", "framingNone"],
  ["crop", "framingCrop"],
  ["auto", "framingAuto"],
  ["synthesize", "framingSynth"],
];

// ── État propre au clip montré ───────────────────────────────────────────────────────────────
/** Dernier état reçu de la logique pour ce clip (points à l'image affichée, résumé). */
let view: StabState | null = null;
/** Points choisis au lasso (ids des pistes). */
let selected = new Set<number>();
/** Lasso en cours, en coordonnées 0 à 1 de l'image. */
let lasso: { x: number; y: number }[] | null = null;
/** Dernière demande envoyée (clip, instant, réglages) : pas deux fois la même. */
let lastLook = "";
let lookTimer: ReturnType<typeof setTimeout> | undefined;
/** Un calcul tournait au dernier dessin : à sa fin, l'analyse est peut-être là. */
let wasBusy = false;

function target() {
  const t = state.target;
  return t?.action === "stabilize" && state.tool === "stabilize" ? t : null;
}

/** Demande les points et le résumé (après 250 ms de calme : un réglage tapé, un glissé). */
function look(force: boolean): void {
  const t = target();
  if (!t) return;
  const time = frameTime();
  const key = `${t.video.clip.id}@${time}:${JSON.stringify(state.options)}`;
  if (!force && key === lastLook) return;
  lastLook = key;
  clearTimeout(lookTimer);
  lookTimer = setTimeout(() => {
    void bobine
      .post({ type: "stab-look", clip: t.video.clip.id, time, options: state.options })
      .catch(() => undefined);
  }, 250);
}

function send(type: "stab-analyze" | "stab-restore" | "stab-remove", ids: number[] = []): void {
  const t = target();
  if (!t) return;
  const message = { type, clip: t.video.clip.id, time: frameTime(), options: state.options };
  void bobine.post(type === "stab-remove" ? { ...message, ids } : message).catch(() => undefined);
}

/** Pointeur → coordonnées 0 à 1 de l'image (`null` tant que l'image n'est pas dessinée). */
function pointerUnit(e: PointerEvent): { x: number; y: number } | null {
  const t = target();
  const at = pointerSource(e);
  if (!t || !at) return null;
  return { x: at.x / t.media.info.width, y: at.y / t.media.info.height };
}

function summaryText(): string {
  const s = view?.summary;
  if (!s) return "";
  const parts = [say(s.keyframes ? "summaryKeyframes" : "summaryRender")];
  if (s.zoom > 1.0005) parts.push(say("summaryZoom", { zoom: Math.round(s.zoom * 100) }));
  if (s.cropped > 0.0005) {
    parts.push(say("summaryLost", { lost: formatNumber(s.cropped * 100, 0) }));
  }
  if (s.uncovered > 0.0005) {
    parts.push(say("summaryEmpty", { empty: formatNumber(s.uncovered * 100, 1) }));
  }
  if (state.options.rollingShutter && s.readout > 0) {
    parts.push(say("summaryReadout", { readout: Math.round(s.readout * 100) }));
  }
  return parts.join(" · ");
}

function setupFields(): void {
  fillSelect(
    methodEl,
    METHOD_TEXT.map(([v, k]) => [v, say(k)]),
  );
  fillSelect(cameraEl, [
    ["smooth", say("cameraSmooth")],
    ["locked", say("cameraLocked")],
  ]);
  fillSelect(
    framingEl,
    FRAMING_TEXT.map(([v, k]) => [v, say(k)]),
  );
  methodEl.addEventListener("change", () => {
    const method = METHOD_TEXT.find(([v]) => v === methodEl.value)?.[0];
    if (method) change({ ...state.options, method });
  });
  cameraEl.addEventListener("change", () => {
    change({ ...state.options, camera: cameraEl.value === "locked" ? "locked" : "smooth" });
  });
  framingEl.addEventListener("change", () => {
    const framing = FRAMING_TEXT.find(([v]) => v === framingEl.value)?.[0];
    if (framing) change({ ...state.options, framing });
  });
  const toggle = (el: HTMLInputElement, set: (on: boolean) => void) =>
    el.addEventListener("change", () => set(el.checked));
  toggle(keepScaleEl, (keepScale) => change({ ...state.options, keepScale }));
  toggle(rollingEl, (rollingShutter) => change({ ...state.options, rollingShutter }));
  toggle(detailedEl, (detailed) => change({ ...state.options, detailed }));
  numeric(smoothingEl, 0, 100, (v) => change({ ...state.options, smoothing: v }));
  numeric(maxCropEl, MIN_CROP, MAX_CROP, (v) => change({ ...state.options, maxCrop: v }));
  numeric(synthRangeEl, 1, MAX_SYNTH_RANGE, (v) => change({ ...state.options, synthRange: v }));
  numeric(featherEl, 0, MAX_FEATHER, (v) => change({ ...state.options, feather: v }));
  numeric(extraZoomEl, 0, MAX_EXTRA_ZOOM, (v) => change({ ...state.options, extraZoom: v }));
}

/** Points : analyser, retirer les points choisis, tout remettre ; lasso sur l'image. */
function setupPoints(): void {
  analyzeEl.addEventListener("click", () => send("stab-analyze"));
  removeEl.addEventListener("click", () => {
    send("stab-remove", [...selected]);
    selected = new Set();
  });
  restoreEl.addEventListener("click", () => {
    send("stab-restore");
    selected = new Set();
  });
  // Lasso : on entoure des points ; Maj ajoute au choix ; un clic sans tracé le vide.
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !target() || !view?.analyzed || state.busy) return;
    const at = pointerUnit(e);
    if (!at) return;
    lasso = [at];
    if (!e.shiftKey) selected = new Set();
    canvas.setPointerCapture(e.pointerId);
    drawFrame();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!lasso) return;
    const at = pointerUnit(e);
    if (at) lasso.push(at);
    drawFrame();
  });
  const end = () => {
    if (!lasso || !view) return;
    for (const id of pointsInLasso(view.points, lasso)) selected.add(id);
    lasso = null;
    draw();
    drawFrame();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
}

function drawPoints(): void {
  const analyzed = view?.analyzed === true;
  const panel = $("workspace");
  if (analyzed) panel.dataset.analyzed = "";
  else delete panel.dataset.analyzed;
  const count = view?.points.length ?? 0;
  const removed = view?.removed.length ?? 0;
  $("stab-count-label").title = say(analyzed ? "stabHintPoints" : "stabHintIdle");
  $("stab-count").textContent = !analyzed
    ? say("stabNone")
    : selected.size > 0
      ? say("stabSelected", { selected: selected.size, count })
      : say("stabCount", { count, removed });
  analyzeEl.hidden = analyzed;
  analyzeEl.disabled = state.busy;
  removeEl.hidden = !analyzed;
  removeEl.disabled = state.busy || selected.size === 0;
  restoreEl.hidden = !analyzed || removed === 0;
  restoreEl.disabled = state.busy;
}

export const stabilizeTool: PanelTool = {
  id: "stabilize",
  presets: true,
  wholeClip: true,
  // « Suivre en avant » (T) analyse tout le plan (les points du stabilisateur).
  analyze() {
    if (!state.busy) send("stab-analyze");
  },
  canAnalyze: () => view?.analyzed !== true,

  setup() {
    labels([
      ["method-label", "fieldMethod"],
      ["camera-label", "fieldCamera"],
      ["smoothing-label", "fieldSmoothing"],
      ["keep-scale-label", "fieldKeepScale"],
      ["framing-label", "fieldFraming"],
      ["max-crop-label", "fieldMaxCrop"],
      ["synth-range-label", "fieldSynthRange"],
      ["feather-label", "fieldFeather"],
      ["extra-zoom-label", "fieldExtraZoom"],
      ["rolling-label", "fieldRolling"],
      ["detailed-label", "fieldDetailed"],
      ["stab-analyze", "stabAnalyze"],
      ["stab-remove", "stabRemove"],
      ["stab-restore", "stabRestore"],
      ["stab-count-label", "fieldPoints"],
      ["stab-summary-label", "fieldResult"],
    ]);
    tips([
      ["method-label", "tipMethod"],
      ["camera-label", "tipCamera"],
      ["smoothing-label", "tipSmoothing"],
      ["keep-scale-label", "tipKeepScale"],
      ["framing-label", "tipFraming"],
      ["synth-range-label", "tipSynthRange"],
      ["rolling-label", "tipRolling"],
      ["detailed-label", "tipDetailed"],
    ]);
    setupFields();
    setupPoints();
  },

  clipChanged() {
    view = null;
    selected = new Set();
    lasso = null;
    lastLook = "";
  },

  chosen() {
    lastLook = "";
  },

  draw() {
    const o = state.options;
    methodEl.value = o.method;
    cameraEl.value = o.camera;
    framingEl.value = o.framing;
    setValue(smoothingEl, o.smoothing);
    setValue(maxCropEl, o.maxCrop);
    setValue(synthRangeEl, o.synthRange);
    setValue(featherEl, o.feather);
    setValue(extraZoomEl, o.extraZoom);
    keepScaleEl.checked = o.keepScale;
    rollingEl.checked = o.rollingShutter;
    detailedEl.checked = o.detailed;
    // Un réglage sans effet disparaît : le lissage d'une caméra fixe, l'échelle de la position
    // seule, le recadrage max sans recadrage, les voisines sans bords synthétisés.
    $("smoothing-row").hidden = o.camera === "locked";
    $("keep-scale-row").hidden = o.method === "position";
    $("max-crop-row").hidden = o.framing !== "auto" && o.framing !== "crop";
    $("synth-range-row").hidden = o.framing !== "synthesize";
    $("feather-row").hidden = o.framing !== "synthesize";
    drawPoints();
    $("stab-summary").textContent = summaryText();
    runEl.textContent = say("runStabilize");
    runEl.disabled = state.busy;
    if (!state.busy) look(wasBusy);
    wasBusy = state.busy;
  },

  drawFrame(ctx: CanvasRenderingContext2D, frame: View, accent: string, ratio: number) {
    const t = target();
    if (!t || !view?.analyzed) return;
    const { width, height } = t.media.info;
    const at = (x: number, y: number) => ({
      x: frame.ox + x * width * frame.k,
      y: frame.oy + y * height * frame.k,
    });
    const removed = new Set(view.removed);
    // Points clairs cernés de noir : lisibles sur toute image (elle ne change pas avec le thème).
    const light = "#ffffff";
    const edge = "#000000";
    const r = 2.5 * ratio;
    for (const p of view.points) {
      const c = at(p.x, p.y);
      ctx.beginPath();
      ctx.arc(c.x, c.y, selected.has(p.id) ? r * 1.6 : r, 0, Math.PI * 2);
      ctx.lineWidth = ratio;
      if (removed.has(p.id)) {
        // Retiré : un cercle vide, estompé.
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = light;
        ctx.stroke();
        ctx.globalAlpha = 1;
        continue;
      }
      if (selected.has(p.id)) {
        // Choisi : plein, couleur d'accent.
        ctx.fillStyle = accent;
        ctx.strokeStyle = edge;
        ctx.fill();
        ctx.stroke();
      } else if (!p.agrees) {
        // Bouge autrement que le décor (un objet qui passe) : anneau d'accent, à retirer sans doute.
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5 * ratio;
        ctx.stroke();
      } else {
        ctx.fillStyle = light;
        ctx.strokeStyle = edge;
        ctx.fill();
        ctx.stroke();
      }
    }
    if (lasso && lasso.length > 1) {
      ctx.beginPath();
      lasso.forEach((p, i) => {
        const c = at(p.x, p.y);
        if (i === 0) ctx.moveTo(c.x, c.y);
        else ctx.lineTo(c.x, c.y);
      });
      ctx.closePath();
      ctx.setLineDash([4 * ratio, 3 * ratio]);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5 * ratio;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  },

  run() {
    if (!state.target) return;
    void bobine
      .post({ type: "run", clip: clipOf(state.target).id, options: state.options })
      .catch(() => undefined);
  },

  cancel() {
    if (!lasso && selected.size === 0) return false;
    lasso = null;
    selected = new Set();
    return true;
  },

  removeSelected() {
    if (selected.size === 0 || state.busy) return;
    touched();
    send("stab-remove", [...selected]);
    selected = new Set();
  },

  onMessage(data: unknown): boolean {
    const message = asStabMessage(data, () => null);
    if (message?.type !== "stab-state") return false;
    const t = target();
    if (!t || message.clip !== t.video.clip.id) return true;
    view = message;
    const shown = new Set(message.points.map((p) => p.id));
    selected = new Set([...selected].filter((id) => shown.has(id)));
    draw();
    drawFrame();
    return true;
  },
};
