// Outil « Masque » de l'espace de suivi : le tracé du masque choisi dessiné sur l'image, la méthode,
// l'analyse depuis l'image affichée (boutons de la barre de temps, où se lit la confiance), et la
// correction (le tracé entier glissé à une image, l'analyse repart de là). Le suivi vit dans la
// logique (`tools/mask.ts`) : l'espace en montre la vue (message `mask`) et lui envoie ses demandes.
import { activeSequence, type BezierPoint, bobine, type Mask, type Vec2 } from "@bobine/plugin-sdk";
import { formatBytes, formatNumber, say, type TextKey } from "../i18n";
import { layerId } from "../layers";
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
import { AI_POINTS, aiReady, asMaskAiMessage } from "../ml/maskAi";
import type { AiAvailability } from "../ml/resources";
import { fitOf, fpsOf, speedRate } from "../model";
import { toCanvas, type View } from "../panelGeometry";
import { hitRadius } from "../stageGeometry";
import { snapTime } from "../trackPlan";
import {
  $,
  canvas,
  draw,
  drawFrame,
  fillSelect,
  frameTime,
  labels,
  pointerSource,
  runEl,
  state,
  tips,
  touched,
} from "./shell";
import type { PanelTool, Timeline } from "./tool";

const methodEl = $<HTMLSelectElement>("mask-method");
const verticesEl = $<HTMLSelectElement>("m-vertices");

const METHOD_TEXT: Record<MaskMethod, TextKey> = {
  position: "methodPosition",
  rotation: "methodRotation",
  similarity: "methodSimilarity",
  affine: "methodAffine",
  perspective: "methodPerspective",
};

// ── Masque par IA (EdgeTAM, `src/ml/`) ──────────────────────────────────────────────────────
/** Choix de méthode « IA » : à côté des modèles géométriques, mais gardé ici (pas dans le suivi). */
const AI = "ai";
/** Sommets du tracé redessiné, au choix ; 32 par défaut. */
const VERTICES = [16, 32, 64];
/** Masques suivis par l'IA (`clip|masque`) et leurs sommets. */
const aiMasks = new Map<string, number>();
/** Fichiers de l'IA pour le masque (`null` : pas encore demandé à la logique). */
let files: AiAvailability | null = null;
/** Dernier suivi par l'IA, par masque : images analysées, perdues. */
const lastRun = new Map<string, { frames: number; lost: number }>();

const aiKey = (c: { clip: string; mask: Mask | null }) => `${c.clip}|${c.mask?.id ?? ""}`;

/** Le masque montré est suivi par l'IA. */
function isAi(): boolean {
  const c = current();
  return Boolean(c?.mask && aiMasks.has(aiKey(c)));
}

function askFiles(): void {
  void bobine.post({ type: "mask-ai-check" }).catch(() => undefined);
}

function filesText(a: AiAvailability | null): string {
  if (!a) return "";
  if (a.state === "ready") return say("aiFilesReady");
  if (a.state === "unsupported") return say("aiFilesUnsupported");
  if (a.state === "downloading") {
    return say("aiFilesDownloading", { percent: formatNumber(a.value * 100, 0) });
  }
  if (a.state === "failed") return say("aiFilesFailed", { size: formatBytes(a.bytes) });
  return say("aiFilesMissing", { size: formatBytes(a.bytes) });
}

/** Lignes de l'IA (sommets, fichiers, téléchargement, dernier suivi) et option grisée sans l'API. */
function drawAi(c: ReturnType<typeof current>): void {
  const ai = isAi();
  const option = methodEl.querySelector<HTMLOptionElement>(`option[value="${AI}"]`);
  const unsupported = files?.state === "unsupported";
  if (option) {
    option.disabled = unsupported;
    option.title = unsupported ? say("tipMethodAiUnsupported") : say("tipAiRun");
  }
  $("m-vertices-row").hidden = !ai;
  $("m-files-row").hidden = !ai;
  const download = files?.state === "missing" || files?.state === "failed";
  $("m-download-row").hidden = !ai || !download;
  const button = $<HTMLButtonElement>("m-download");
  button.textContent = say(files?.state === "failed" ? "aiDownloadAgain" : "aiDownload");
  button.disabled = state.busy;
  const filesEl = $("m-files");
  filesEl.textContent = filesText(files);
  filesEl.dataset.status = files?.state === "failed" ? "failed" : "";
  const last = c?.mask ? lastRun.get(aiKey(c)) : undefined;
  $("m-last-row").hidden = !ai || !last;
  $("m-last").textContent = last ? say("aiLast", { frames: last.frames, lost: last.lost }) : "";
  if (c?.mask) verticesEl.value = String(aiMasks.get(aiKey(c)) ?? AI_POINTS);
  verticesEl.disabled = state.busy;
}

/** Suit le contour par l'IA de l'image affichée à la fin du clip (la logique propose le résultat). */
function runAi(): void {
  const c = current();
  const t = shownTime();
  if (!c?.mask || t === null || state.busy || files?.state !== "ready") return;
  const points = aiMasks.get(aiKey(c)) ?? AI_POINTS;
  void bobine
    .post({ type: "mask-ai-run", clip: c.clip, mask: c.mask.id, from: t, points })
    .catch(() => undefined);
}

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
  return snapTime(frameTime(), c.fps);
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

function drawMask(ctx: CanvasRenderingContext2D, v: View, color: string, ratio: number): void {
  const shown = shownOutline();
  if (!shown || shown.outline.length < 2) return;
  ctx.save();
  ctx.shadowColor = "rgb(0 0 0 / 0.6)";
  ctx.shadowBlur = ratio;
  // Tracé suivi : plein, à la couleur du calque ; douteux : estompé ; tracé du projet : pointillés.
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.globalAlpha = shown.kind === "low" ? 0.5 : 1;
  ctx.lineWidth = ratio;
  ctx.setLineDash(shown.kind === "project" ? [4 * ratio, 3 * ratio] : []);
  ctx.beginPath();
  shown.outline.forEach((p, i) => {
    const q = toCanvas(v, p);
    if (i === 0) ctx.moveTo(q.x, q.y);
    else ctx.lineTo(q.x, q.y);
  });
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  const s = 3 * ratio;
  for (const p of shown.points) {
    const q = toCanvas(v, p);
    ctx.fillRect(Math.round(q.x - s), Math.round(q.y - s), 2 * s, 2 * s);
  }
  ctx.restore();
}

/** Barre de temps : la confiance du suivi, ses images douteuses et celles corrigées à la main. */
function timeline(): Timeline | null {
  const c = current();
  if (!view || !c?.mask || view.mask !== c.mask.id) return null;
  const analysed = view.samples.filter((s) => s.state !== "set");
  return {
    curves: [{ samples: analysed, strong: true }],
    tracked: analysed.map((s) => s.t),
    doubtful: analysed.filter((s) => s.state === "low").map((s) => s.t),
    keys: view.samples.filter((s) => s.state === "set").map((s) => s.t),
  };
}

function drawTool(): void {
  const c = current();
  const hasMask = Boolean(c?.mask);
  const ours = view && c?.mask && view.mask === c.mask.id ? view : null;
  const ai = isAi();
  methodEl.value = ai ? AI : (ours?.method ?? "similarity");
  methodEl.disabled = !hasMask || state.busy;
  drawAi(c);
  $("mask-out").textContent = say(hasMask ? "maskOutput" : "noMaskShort");
  if (ai) {
    // Par l'IA, le bouton principal lance le suivi ; son résultat est proposé à la fin.
    runEl.textContent = say("aiRun");
    runEl.title = say("tipAiRun");
    runEl.disabled = state.busy || !hasMask || files?.state !== "ready";
    return;
  }
  runEl.textContent = say("runApply");
  runEl.removeAttribute("title");
  runEl.disabled = state.busy || !ours || ours.samples.length < 2;
}

function analyze(direction: "forward" | "backward", steps: number | null): void {
  const c = current();
  const t = shownTime();
  if (!c?.mask || t === null || state.busy) return;
  if (isAi()) {
    if (direction === "forward" && steps === null) runAi();
    return;
  }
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
  touched();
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

  setup() {
    labels([
      ["mask-method-label", "fieldModel"],
      ["mask-out-label", "fieldType"],
    ]);
    tips([["mask-method-label", "tipMaskMethod"]]);
    labels([
      ["m-vertices-label", "fieldVertices"],
      ["m-files-label", "fieldAiFiles"],
      ["m-last-label", "fieldAiLast"],
      ["m-download", "aiDownload"],
    ]);
    tips([
      ["m-vertices-label", "tipVertices"],
      ["m-files-label", "tipAiFiles"],
    ]);
    fillSelect(methodEl, [
      ...MASK_METHODS.map((m): [string, string] => [m, say(METHOD_TEXT[m])]),
      [AI, say("methodAi")],
    ]);
    fillSelect(
      verticesEl,
      VERTICES.map((n) => [String(n), String(n)]),
    );
    verticesEl.addEventListener("change", () => {
      const c = current();
      const n = VERTICES.find((v) => String(v) === verticesEl.value);
      if (c?.mask && n) aiMasks.set(aiKey(c), n);
    });
    $("m-download").addEventListener("click", () => {
      if (files && (files.state === "missing" || files.state === "failed")) {
        files = { state: "downloading", bytes: files.bytes, value: 0 };
        draw();
      }
      void bobine.post({ type: "ai-fetch", feature: "mask" }).catch(() => undefined);
    });
    methodEl.addEventListener("change", () => {
      const c = current();
      if (!c?.mask) return;
      if (methodEl.value === AI) {
        aiMasks.set(aiKey(c), aiMasks.get(aiKey(c)) ?? AI_POINTS);
        askFiles();
        draw();
        return;
      }
      aiMasks.delete(aiKey(c));
      const method = MASK_METHODS.find((m) => m === methodEl.value);
      if (!method) return;
      if (view && view.mask === c.mask.id) view = { ...view, method };
      void bobine
        .post({ type: "mask-method", clip: c.clip, mask: c.mask.id, method })
        .catch(() => undefined);
      draw();
    });

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || state.tool !== "mask" || !current()?.mask || state.busy) return;
      const at = pointerSource(e);
      if (!at || !state.frameView) return;
      if (!hitsMask(at, hitRadius(state.frameView, window.devicePixelRatio || 1))) return;
      drag = { from: at, offset: { x: 0, y: 0 } };
      canvas.setPointerCapture(e.pointerId);
      drawFrame();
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

  focus(f) {
    if (!f.mask) return;
    // Un autre masque : la vue de l'ancien ne vaut plus.
    if (chosen.get(f.clip) !== f.mask) view = null;
    chosen.set(f.clip, f.mask);
  },

  layer() {
    const mask = current()?.mask;
    return mask ? layerId("mask", mask.id) : null;
  },

  chosen() {
    openMask();
    askFiles();
  },
  draw: drawTool,
  drawFrame: drawMask,
  timeline,
  analyze,
  // Par l'IA : un seul suivi, de l'image affichée à la fin du clip, proposé à Bobine.
  wholeClip: isAi,
  canAnalyze: () => Boolean(current()?.mask) && (!isAi() || files?.state === "ready"),
  dragging: () => drag !== null,
  cancel() {
    if (!drag) return false;
    drag = null;
    return true;
  },

  run() {
    const c = current();
    if (!c?.mask) return;
    if (isAi()) return runAi();
    void bobine.post({ type: "mask-apply", clip: c.clip, mask: c.mask.id }).catch(() => undefined);
  },

  onMessage(data) {
    const ai = asMaskAiMessage(data);
    if (ai?.type === "mask-ai-status") {
      files =
        ai.availability?.mask ?? (ai.status && aiReady(ai.status) ? { state: "ready" } : null);
      draw();
      return true;
    }
    if (ai?.type === "mask-ai-done") {
      lastRun.set(`${ai.clip}|${ai.mask}`, { frames: ai.frames, lost: ai.lost });
      draw();
      return true;
    }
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
