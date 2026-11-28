// Outil « Suivre une surface » du panneau : quatre coins glissés sur l'image (un coin seul, ou
// toute la surface par l'intérieur), quatre boutons d'analyse, courbe de confiance et sorties
// (coins d'un clip, nul au centre, masque du clip). La surface elle-même vit dans la logique
// (`tools/surface.ts`) : le panneau en montre la vue (message `surface`) et lui envoie ses
// changements.
import { activeSequence, bobine, type Vec2 } from "@bobine/plugin-sdk";
import { cornerPinSupported } from "../cornerPin";
import { say, type TextKey } from "../i18n";
import { bobineEngines, scriptUrl } from "../manifest";
import { findClip, fpsOf, seconds, speedRate } from "../model";
import { toCanvas, type View } from "../panelGeometry";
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

const engines = bobineEngines(scriptUrl());
let canCornerPin = false;

/** La surface du clip montré, relue de la logique. */
let surface: { clip: string; samples: SurfaceSample[] } | null = null;
/** Glissé en cours : un coin (0 à 3) ou toute la surface, d'où il est parti, la surface en cours. */
let drag: { corner: number | "all"; from: Vec2; start: Quad; quad: Quad } | null = null;

const curve = $<HTMLCanvasElement>("s-curve");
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
  return snapTime(thumbTime(t), clip.fps);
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

function drawSurface(ctx: CanvasRenderingContext2D, view: View, accent: string, ratio: number) {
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
  // Un liseré sombre sous le trait : lisible sur une image claire comme sur une sombre.
  ctx.globalAlpha = 0.6 * alpha;
  ctx.strokeStyle = cssColor("--color-bg", "#141414");
  ctx.lineWidth = 4 * ratio;
  ctx.stroke();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = accent;
  ctx.fillStyle = accent;
  ctx.lineWidth = 1.5 * ratio;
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
  const s = 4 * ratio;
  for (const p of points) ctx.fillRect(p.x - s, p.y - s, 2 * s, 2 * s);
  const center = toCanvas(view, quadCenter(shown.q));
  ctx.beginPath();
  ctx.arc(center.x, center.y, 3 * ratio, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** Courbe de confiance sur la durée du clip, et l'image affichée. */
function drawCurve(): void {
  const t = state.target;
  const ctx = sized(curve);
  if (!ctx || !t || t.action !== "stabilize" || !surface) return;
  ctx.clearRect(0, 0, curve.width, curve.height);
  const clip = t.video.clip;
  const start = seconds(clip.source_in);
  const end = start + seconds(clip.duration) * Math.abs(speedRate(clip) || 1);
  const ratio = window.devicePixelRatio || 1;
  const pad = 3 * ratio;
  const x = (time: number) => ((time - start) / (end - start || 1)) * curve.width;
  const y = (c: number) => pad + (1 - c) * (curve.height - 2 * pad);
  ctx.strokeStyle = cssColor("--color-accent-solid", "#e5484d");
  ctx.lineWidth = 1.5 * ratio;
  ctx.beginPath();
  let open = false;
  for (const s of surface.samples) {
    if (s.state === "set") {
      open = false;
      continue;
    }
    if (open) ctx.lineTo(x(s.t), y(s.c));
    else ctx.moveTo(x(s.t), y(s.c));
    open = true;
  }
  ctx.stroke();
  const now = shownTime();
  if (now !== null) {
    ctx.fillStyle = cssColor("--color-fg", "#eee");
    ctx.fillRect(x(now) - ratio / 2, 0, ratio, curve.height);
  }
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
  const clip = surfaceClip();
  const samples = surface?.samples ?? [];
  const t = shownTime();
  const here = t !== null && clip ? surfaceAt(samples, t, 0.5 / clip.fps) : null;
  $<HTMLButtonElement>("s-place").textContent = say(
    samples.length === 0 ? "surfacePlace" : "surfaceReset",
  );
  for (const id of ANALYZE) $<HTMLButtonElement>(id).disabled = state.busy || !here;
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
  drawCurve();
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
  const others = (surface?.samples ?? []).filter((s) => Math.abs(s.t - t) > 0.5 / clip.fps);
  surface = {
    clip: clip.id,
    samples: [...others, { t, q, c: 1, state: "set" as const }].sort((a, b) => a.t - b.t),
  };
  void bobine.post({ type: "surface-set", clip: clip.id, t, q }).catch(() => undefined);
  draw();
  drawFrame();
}

const ANALYZE = ["s-back-one", "s-back", "s-forward", "s-forward-one"];
const ANALYZE_TEXT: TextKey[] = [
  "analyzeBackOne",
  "analyzeBack",
  "analyzeForward",
  "analyzeForwardOne",
];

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
  const moved = d.quad.some((p, i) => p.x !== d.start[i]?.x || p.y !== d.start[i]?.y);
  if (moved) setQuad(d.quad);
  else drawFrame();
}

export const surfaceTool: PanelTool = {
  id: "surface",
  choice: "toolSurface",
  jobTitle: "runSurface",

  setup() {
    labels([
      ["s-hint", "surfaceHint"],
      ["s-confidence-label", "fieldConfidence"],
      ["s-apply-label", "fieldApplyTo"],
      ["s-target-label", "fieldTarget"],
      ["s-mask-label", "fieldMask"],
    ]);
    tips([["s-apply-label", "tipSurfaceOutputs"]]);
    ANALYZE.forEach((id, i) => {
      const key = ANALYZE_TEXT[i] as TextKey;
      $(id).title = say(key);
      $(id).setAttribute("aria-label", say(key));
    });
    $("s-analyze").setAttribute("aria-label", say("analyzeGroup"));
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
    $("s-back-one").addEventListener("click", () => analyze("backward", 1));
    $("s-back").addEventListener("click", () => analyze("backward", null));
    $("s-forward").addEventListener("click", () => analyze("forward", null));
    $("s-forward-one").addEventListener("click", () => analyze("forward", 1));

    canvas.addEventListener("pointerdown", (e) => {
      const at = pointerSource(e);
      if (!at || !state.frameView || !surfaceClip() || state.busy) return;
      const shown = shownQuad();
      if (!shown) return;
      const radius = (10 * (window.devicePixelRatio || 1)) / state.frameView.k;
      let corner: number | "all" | null = null;
      let best = radius;
      shown.q.forEach((p, i) => {
        const d = Math.hypot(p.x - at.x, p.y - at.y);
        if (d <= best) {
          best = d;
          corner = i;
        }
      });
      if (corner === null && inside(at, shown.q)) corner = "all";
      if (corner === null) return;
      drag = { corner, from: at, start: shown.q, quad: shown.q };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const at = pointerSource(e);
      if (!at) return;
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
  repaint: drawCurve,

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
