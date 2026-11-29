// Outil « Surface » de l'espace de suivi : quatre coins glissés sur l'image (un coin seul, ou toute
// la surface par l'intérieur), analyse depuis l'image affichée (boutons de la barre de temps, où se
// lit la confiance) et sorties (coins d'un clip, nul au centre, masque du clip). La surface vit dans
// la logique (`tools/surface.ts`) : l'espace en montre la vue (message `surface`) et lui envoie ses
// changements.
import { activeSequence, bobine, type Vec2 } from "@bobine/plugin-sdk";
import { cornerPinSupported } from "../cornerPin";
import { say, type TextKey } from "../i18n";
import { bobineEngines, scriptUrl } from "../manifest";
import { findClip, fpsOf } from "../model";
import { toCanvas, type View } from "../panelGeometry";
import { hitRadius, rectQuad } from "../stageGeometry";
import {
  asSurfaceMessage,
  defaultQuad,
  nearestSurface,
  type Quad,
  quadCenter,
  type SurfaceOutputKind,
  type SurfaceSample,
  samplesOfView,
  surfaceAt,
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
  pointerSource,
  runEl,
  state,
  tips,
  touched,
} from "./shell";
import type { PanelTool, Timeline } from "./tool";

const engines = bobineEngines(scriptUrl());
let canCornerPin = false;

/** La surface du clip montré, relue de la logique. */
let surface: { clip: string; samples: SurfaceSample[] } | null = null;
/** Glissé en cours : un coin, toute la surface, ou un rectangle tiré avec « Dessiner une surface ». */
let drag: { corner: number | "all" | "draw"; from: Vec2; start: Quad; quad: Quad } | null = null;

const applyEl = $<HTMLSelectElement>("s-apply-to");
const targetEl = $<HTMLSelectElement>("s-target");
const maskEl = $<HTMLSelectElement>("s-mask");

const OUTPUT_TEXT: Record<SurfaceOutputKind, TextKey> = {
  corners: "surfaceOutCorners",
  null: "surfaceOutNull",
  mask: "surfaceOutMask",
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

/** La surface dessinée à l'image montrée : exacte, sinon la plus proche (estompée). */
function shownQuad(): { q: Quad; exact: boolean; c: number } | null {
  if (drag) return { q: drag.quad, exact: true, c: 1 };
  const t = shownTime();
  const clip = surfaceClip();
  if (!surface || t === null || !clip) return null;
  const exact = surfaceAt(surface.samples, t, 0.5 / clip.fps);
  const s = exact ?? nearestSurface(surface.samples, t);
  return s ? { q: s.q, exact: exact !== null, c: s.c } : null;
}

function drawSurface(ctx: CanvasRenderingContext2D, view: View, color: string, ratio: number) {
  const shown = shownQuad();
  if (!shown) return;
  const points = shown.q.map((p) => toCanvas(view, p));
  const alpha = shown.exact ? 1 : 0.45;
  ctx.beginPath();
  for (const [i, p] of points.entries()) {
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
  // Une ombre fine sous le trait : lisible sur une image claire comme sur une sombre.
  ctx.save();
  ctx.shadowColor = "rgb(0 0 0 / 0.6)";
  ctx.shadowBlur = ratio;
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = ratio;
  ctx.stroke();
  // Diagonales en pointillés : leur croisement est le centre (où se pose le nul).
  ctx.setLineDash([3 * ratio, 3 * ratio]);
  ctx.lineWidth = ratio;
  ctx.beginPath();
  const [a, b, c, d] = points as [Vec2, Vec2, Vec2, Vec2];
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(c.x, c.y);
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(d.x, d.y);
  ctx.stroke();
  ctx.setLineDash([]);
  const s = 3 * ratio;
  for (const p of points) ctx.fillRect(Math.round(p.x - s), Math.round(p.y - s), 2 * s, 2 * s);
  const center = toCanvas(view, quadCenter(shown.q));
  ctx.beginPath();
  ctx.arc(center.x, center.y, 2 * ratio, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Barre de temps : la confiance du suivi, ses images douteuses et celles posées à la main. */
function timeline(): Timeline | null {
  if (!surface || !surfaceClip()) return null;
  const analysed = surface.samples.filter((s) => s.state !== "set");
  return {
    curves: [{ samples: analysed, strong: true }],
    tracked: analysed.map((s) => s.t),
    doubtful: analysed.filter((s) => s.state === "doubtful").map((s) => s.t),
    keys: surface.samples.filter((s) => s.state === "set").map((s) => s.t),
  };
}

/** Une surface est posée à l'image montrée : l'analyse peut partir de là. */
function placedHere(): boolean {
  const clip = surfaceClip();
  const t = shownTime();
  return Boolean(clip && t !== null && surfaceAt(surface?.samples ?? [], t, 0.5 / clip.fps));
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

function drawTools(): void {
  const samples = surface?.samples ?? [];
  $<HTMLButtonElement>("s-place").textContent = say(
    samples.length === 0 ? "surfacePlace" : "surfaceReset",
  );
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
    state.busy ||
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
    samples: [...others, { t, q, c: 1, state: "set" as const }].sort((a, b) => a.t - b.t),
  };
  void bobine.post({ type: "surface-set", clip: clip.id, t, q }).catch(() => undefined);
  draw();
  drawFrame();
}

function inside(p: Vec2, q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Vec2;
    const b = q[(i + 1) % 4] as Vec2;
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (cross !== 0) {
      if (sign !== 0 && Math.sign(cross) !== sign) return false;
      sign = Math.sign(cross);
    }
  }
  return true;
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

export const surfaceTool: PanelTool = {
  id: "surface",

  setup() {
    labels([
      ["s-model-label", "fieldModel"],
      ["s-model", "modelPerspective"],
      ["s-apply-label", "fieldType"],
      ["s-target-label", "fieldTarget"],
      ["s-mask-label", "fieldMask"],
    ]);
    tips([
      ["s-apply-label", "tipSurfaceOutputs"],
      ["s-place", "surfaceHint"],
    ]);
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

    // Un coin saisi seul (le plus proche dans sa cible), ou toute la surface par l'intérieur ;
    // avec « Dessiner une surface », un glissé ailleurs tire une nouvelle surface à cette image.
    canvas.addEventListener("pointerdown", (e) => {
      const at = pointerSource(e);
      if (e.button !== 0 || !at || !state.frameView || !surfaceClip() || state.busy) return;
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
      if (corner === null && state.mode === "surface") corner = "draw";
      else if (corner === null && shown && inside(at, shown.q)) corner = "all";
      if (corner === null) return;
      const start = corner === "draw" || !shown ? rectQuad(at, at) : shown.q;
      drag = { corner, from: at, start, quad: start };
      canvas.setPointerCapture(e.pointerId);
      drawFrame();
    });
    canvas.addEventListener("pointermove", (e) => {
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
    openSurface();
  },

  chosen: openSurface,
  draw: drawTools,
  drawFrame: drawSurface,
  timeline,
  analyze,
  canAnalyze: placedHere,
  dragging: () => drag !== null,
  cancel() {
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
    surface = { clip: clip.id, samples: samplesOfView(message.view) };
    draw();
    drawFrame();
    return true;
  },
};
