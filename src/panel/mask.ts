// Outil « Suivre le masque » du panneau : le tracé du masque choisi dessiné sur l'image, la méthode,
// quatre boutons d'analyse depuis l'image affichée, la courbe de confiance, et la correction (le
// tracé entier glissé à une image, l'analyse repart de là). Le suivi vit dans la logique
// (`tools/mask.ts`) : le panneau en montre la vue (message `mask`) et lui envoie ses demandes.
import { activeSequence, type BezierPoint, bobine, type Mask, type Vec2 } from "@bobine/plugin-sdk";
import { say, type TextKey } from "../i18n";
import {
  asMaskMessage,
  flatten,
  layerToSource,
  localAt,
  MASK_METHODS,
  type MaskMethod,
  type MaskTrackData,
  pathAt,
  pathOf,
  sampleAt,
  timingOf,
} from "../maskTrack";
import { fitOf, fpsOf, seconds, speedRate } from "../model";
import { toCanvas, type View } from "../panelGeometry";
import { snapTime } from "../trackPlan";
import {
  $,
  canvas,
  cssColor,
  draw,
  drawFrame,
  fillSelect,
  labels,
  pointerSource,
  runEl,
  sized,
  state,
  thumbTime,
  tips,
} from "./shell";
import type { PanelTool } from "./tool";

const pickEl = $<HTMLSelectElement>("mask-pick");
const methodEl = $<HTMLSelectElement>("mask-method");
const curve = $<HTMLCanvasElement>("mask-curve");

const METHOD_TEXT: Record<MaskMethod, TextKey> = {
  position: "methodPosition",
  rotation: "methodRotation",
  similarity: "methodSimilarity",
  affine: "methodAffine",
  perspective: "methodPerspective",
};

/** Masque choisi, par clip (gardé d'un clip à l'autre). */
const chosen = new Map<string, string>();
/** Suivi du masque montré, tel que la logique l'a envoyé. */
let view: MaskTrackData | null = null;
/** Glissé en cours : où il a commencé et le décalage actuel (pixels de la source). */
let drag: { from: Vec2; offset: Vec2 } | null = null;
/** Décalage montré entre la fin d'un glissé et la nouvelle vue de la logique. */
let pendingOffset: Vec2 | null = null;

/** Le clip vidéo montré, ses masques et le passage calque → source. */
function current(): {
  clip: string;
  masks: Mask[];
  mask: Mask | null;
  fps: number;
  fit: number;
  source: { width: number; height: number };
} | null {
  const t = state.target;
  const sequence = activeSequence(state.project);
  if (t?.action !== "stabilize" || state.tool !== "mask" || !sequence) return null;
  const masks = t.video.clip.props.masks ?? [];
  const id = chosen.get(t.video.clip.id);
  const mask = masks.find((m) => m.id === id) ?? masks[0] ?? null;
  const source = { width: t.media.info.width, height: t.media.info.height };
  return {
    clip: t.video.clip.id,
    masks,
    mask,
    fps: fpsOf(t.media.info.fps) || 30,
    fit: fitOf(sequence, source),
    source,
  };
}

/** Instant du média affiché, sur la grille de ses images. */
function shownTime(): number | null {
  const t = state.target;
  const c = current();
  if (!t || !c) return null;
  return snapTime(thumbTime(t), c.fps);
}

function openMask(): void {
  const c = current();
  if (!c?.mask) return;
  void bobine.post({ type: "mask-open", clip: c.clip, mask: c.mask.id }).catch(() => undefined);
}

/** Tracé montré à l'image affichée (repère du calque) et comment il a été obtenu. */
function shownPath(): { path: BezierPoint[]; kind: "set" | "tracked" | "low" | "project" } | null {
  const t = state.target;
  const c = current();
  const at = shownTime();
  if (t?.action !== "stabilize" || !c?.mask || at === null) return null;
  const s = view && view.mask === c.mask.id ? sampleAt(view, at, 0.5 / c.fps) : null;
  if (s && view) return { path: pathOf(view, s), kind: s.state };
  const local = localAt(timingOf(t.video.clip, speedRate(t.video.clip)), at) ?? 0;
  return { path: pathAt(c.mask.path, local), kind: "project" };
}

/** Le tracé, aplati, en pixels de la source (décalé pendant un glissé). */
function shownOutline(): { outline: Vec2[]; points: Vec2[]; kind: string } | null {
  const c = current();
  const shown = shownPath();
  if (!c || !shown) return null;
  const f = { source: c.source, fit: c.fit, scale: 1 };
  const d = drag?.offset ?? pendingOffset ?? { x: 0, y: 0 };
  const move = (p: Vec2) => {
    const s = layerToSource(p, f);
    return { x: s.x + d.x, y: s.y + d.y };
  };
  return {
    outline: flatten(shown.path, 12).map(move),
    points: shown.path.map((p) => move(p.position)),
    kind: shown.kind,
  };
}

function drawMask(ctx: CanvasRenderingContext2D, v: View, accent: string, ratio: number): void {
  const shown = shownOutline();
  if (!shown || shown.outline.length < 2) return;
  const fg = cssColor("--color-fg", "#eee");
  const muted = cssColor("--color-fg-muted", "#999");
  // Tracé suivi : plein, couleur d'accent ; douteux : estompé ; tracé du projet : pointillés.
  ctx.strokeStyle = shown.kind === "project" ? fg : shown.kind === "low" ? muted : accent;
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = (shown.kind === "project" ? 1.5 : 2) * ratio;
  ctx.setLineDash(shown.kind === "project" ? [5 * ratio, 4 * ratio] : []);
  ctx.beginPath();
  shown.outline.forEach((p, i) => {
    const q = toCanvas(v, p);
    if (i === 0) ctx.moveTo(q.x, q.y);
    else ctx.lineTo(q.x, q.y);
  });
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  const s = 2.5 * ratio;
  for (const p of shown.points) {
    const q = toCanvas(v, p);
    ctx.fillRect(q.x - s, q.y - s, 2 * s, 2 * s);
  }
}

/** Courbe de confiance du suivi sur la durée du clip, et l'image affichée. */
function drawCurve(): void {
  const t = state.target;
  const ctx = sized(curve);
  if (!ctx || !t || t.action !== "stabilize") return;
  ctx.clearRect(0, 0, curve.width, curve.height);
  const clip = t.video.clip;
  const start = seconds(clip.source_in);
  const end = start + seconds(clip.duration) * Math.abs(speedRate(clip) || 1);
  const ratio = window.devicePixelRatio || 1;
  const pad = 3 * ratio;
  const x = (time: number) => ((time - start) / (end - start || 1)) * curve.width;
  const y = (c: number) => pad + (1 - c) * (curve.height - 2 * pad);
  const c = current();
  if (view && c?.mask && view.mask === c.mask.id) {
    const samples = view.samples.filter((s) => s.state !== "set");
    ctx.strokeStyle = cssColor("--color-accent-solid", "#e5484d");
    ctx.lineWidth = 1.5 * ratio;
    ctx.beginPath();
    samples.forEach((s, i) => {
      if (i === 0) ctx.moveTo(x(s.t), y(s.c));
      else ctx.lineTo(x(s.t), y(s.c));
    });
    ctx.stroke();
    // Images douteuses : un trait sous la courbe.
    ctx.fillStyle = cssColor("--color-fg-muted", "#999");
    for (const s of samples) {
      if (s.state === "low")
        ctx.fillRect(x(s.t) - ratio / 2, curve.height - 2 * ratio, ratio, 2 * ratio);
    }
  }
  const now = shownTime();
  if (now !== null) {
    ctx.fillStyle = cssColor("--color-fg", "#eee");
    ctx.fillRect(x(now) - ratio / 2, 0, ratio, curve.height);
  }
}

/** Boutons d'analyse : un signe, le texte en infobulle et pour les lecteurs d'écran. */
const ANALYZE: [string, TextKey, "forward" | "backward", number | null][] = [
  ["mask-back-one", "analyzeBackOne", "backward", 1],
  ["mask-back", "analyzeBack", "backward", null],
  ["mask-forward", "analyzeForward", "forward", null],
  ["mask-forward-one", "analyzeForwardOne", "forward", 1],
];

function drawTool(): void {
  const c = current();
  const masks = c?.masks ?? [];
  fillSelect(
    pickEl,
    masks.length > 0
      ? masks.map((m, i): [string, string] => [m.id, say("maskName", { n: i + 1 })])
      : [["", say("noMaskShort")]],
  );
  pickEl.value = c?.mask?.id ?? "";
  pickEl.disabled = masks.length < 2;
  const hasMask = Boolean(c?.mask);
  const ours = view && c?.mask && view.mask === c.mask.id ? view : null;
  methodEl.value = ours?.method ?? "similarity";
  methodEl.disabled = !hasMask || state.busy;
  $("mask-hint").textContent = say(hasMask ? "maskHint" : "noMask");
  for (const [id] of ANALYZE) $<HTMLButtonElement>(id).disabled = state.busy || !hasMask;
  runEl.textContent = say("runApply");
  runEl.disabled = state.busy || !ours || ours.samples.length < 2;
  drawCurve();
}

function analyze(direction: "forward" | "backward", steps: number | null): void {
  const c = current();
  const t = shownTime();
  if (!c?.mask || t === null || state.busy) return;
  void bobine
    .post({ type: "mask-run", clip: c.clip, mask: c.mask.id, direction, steps, from: t })
    .catch(() => undefined);
}

function endDrag(): void {
  const d = drag;
  drag = null;
  const c = current();
  const t = shownTime();
  if (!d || !c?.mask || t === null) return;
  if (Math.hypot(d.offset.x, d.offset.y) < 0.25) {
    drawFrame();
    return;
  }
  // Décalage en pixels de la source → pixels du calque (repère du masque).
  void bobine
    .post({
      type: "mask-set",
      clip: c.clip,
      mask: c.mask.id,
      t,
      dx: d.offset.x * c.fit,
      dy: d.offset.y * c.fit,
    })
    .catch(() => undefined);
  // Montré décalé jusqu'à la réponse de la logique.
  pendingOffset = d.offset;
  drawFrame();
}

/** Le pointeur est sur le tracé (dedans ou à quelques pixels du bord). */
function hitsMask(at: Vec2, radius: number): boolean {
  const shown = shownOutline();
  if (!shown) return false;
  const poly = shown.outline;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (!a || !b) continue;
    if (a.y > at.y !== b.y > at.y && at.x < a.x + ((at.y - a.y) / (b.y - a.y)) * (b.x - a.x)) {
      inside = !inside;
    }
  }
  return inside || poly.some((p) => Math.hypot(p.x - at.x, p.y - at.y) <= radius);
}

export const maskTool: PanelTool = {
  id: "mask",
  choice: "toolMask",
  jobTitle: "runMask",

  setup() {
    labels([
      ["mask-pick-label", "fieldMask"],
      ["mask-method-label", "fieldMethod"],
      ["mask-confidence-label", "fieldConfidence"],
    ]);
    tips([["mask-method-label", "tipMaskMethod"]]);
    for (const [id, key] of ANALYZE) {
      $(id).title = say(key);
      $(id).setAttribute("aria-label", say(key));
    }
    $("mask-analyze").setAttribute("aria-label", say("analyzeGroup"));
    fillSelect(
      methodEl,
      MASK_METHODS.map((m) => [m, say(METHOD_TEXT[m])]),
    );
    pickEl.addEventListener("change", () => {
      const c = current();
      if (!c) return;
      chosen.set(c.clip, pickEl.value);
      view = null;
      openMask();
      draw();
      drawFrame();
    });
    methodEl.addEventListener("change", () => {
      const c = current();
      const method = MASK_METHODS.find((m) => m === methodEl.value);
      if (!c?.mask || !method) return;
      if (view && view.mask === c.mask.id) view = { ...view, method };
      void bobine
        .post({ type: "mask-method", clip: c.clip, mask: c.mask.id, method })
        .catch(() => undefined);
      draw();
    });
    for (const [id, , direction, steps] of ANALYZE) {
      $(id).addEventListener("click", () => analyze(direction, steps));
    }

    canvas.addEventListener("pointerdown", (e) => {
      if (state.tool !== "mask" || !current()?.mask || state.busy || !state.frameView) return;
      const at = pointerSource(e);
      if (!at) return;
      const radius = (8 * (window.devicePixelRatio || 1)) / state.frameView.k;
      if (!hitsMask(at, radius)) return;
      drag = { from: at, offset: { x: 0, y: 0 } };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const at = pointerSource(e);
      if (!at) return;
      drag = { ...drag, offset: { x: at.x - drag.from.x, y: at.y - drag.from.y } };
      drawFrame();
    });
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
  },

  clipChanged() {
    view = null;
    drag = null;
    pendingOffset = null;
    openMask();
  },

  chosen: openMask,
  draw: drawTool,

  drawFrame(ctx, v, accent, ratio) {
    drawMask(ctx, v, accent, ratio);
    drawCurve();
  },

  repaint: drawCurve,

  run() {
    const c = current();
    if (!c?.mask) return;
    void bobine.post({ type: "mask-apply", clip: c.clip, mask: c.mask.id }).catch(() => undefined);
  },

  onMessage(data) {
    const message = asMaskMessage(data);
    if (message?.type !== "mask") return false;
    const c = current();
    if (!c?.mask || message.view.clip !== c.clip || message.view.mask !== c.mask.id) return true;
    view = message.view;
    pendingOffset = null;
    draw();
    drawFrame();
    return true;
  },
};
