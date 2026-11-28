// Panneau de Trackine (onglet de la bibliothèque) : le clip SÉLECTIONNÉ, son image (avec la zone
// suivie pour un texte, les points de suivi pour « Suivre des points »), un préréglage et les
// réglages de ce qu'on peut en faire. Un clip vidéo se stabilise ou porte des points de suivi, un
// texte s'accroche à la vidéo dessous : les réglages des autres actions n'existent pas. Les calculs
// partent vers la logique (`bobine.post`), qui les mène même si le panneau se ferme ; la carte
// « En cours » les suit et les annule, même sans clip sélectionné.
import {
  activeSequence,
  applyTheme,
  bobine,
  type Project,
  type Selection,
  type Vec2,
} from "@bobine/plugin-sdk";
import { cornerPinSupported } from "./cornerPin";
import { regionUnderText, textSize } from "./follow";
import { formatDuration, formatNumber, LANG, say, type TextKey } from "./i18n";
import { bobineEngines, scriptUrl } from "./manifest";
import { fileName, fpsOf, mediaTimeAt, seconds } from "./model";
import { canCreateNull } from "./nullObject";
import {
  type Action,
  asPanelMessage,
  type Job,
  MAX_CROP,
  MIN_CROP,
  type Options,
  type Output,
  optionsFrom,
  outputsFor,
  PRESETS,
  type PresetId,
  presetOf,
  remaining,
} from "./options";
import {
  type DrawnPoint,
  dragged,
  fitView,
  type Handle,
  hitTest,
  toCanvas,
  toSource,
  type View,
} from "./panelGeometry";
import { AXES, type Axes } from "./pointOutputs";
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
} from "./points";
import { panelTarget, type Target, trackTargets } from "./target";
import { asTrackMessage, type OutputKind, outputKinds, type TrackOutput } from "./trackMessages";
import { snapTime } from "./trackPlan";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $<HTMLElement>("panel");
document.documentElement.lang = LANG;
/** Plage `engines.bobine` du manifeste : dit si l'effet `corner_pin` existe (lue une fois). */
const engines = bobineEngines(scriptUrl());

// ── Textes fixes ─────────────────────────────────────────────────────────────────────────────
const LABELS: [string, TextKey][] = [
  ["tool-label", "fieldTool"],
  ["preset-label", "fieldPreset"],
  ["camera-label", "fieldCamera"],
  ["smoothing-label", "fieldSmoothing"],
  ["crop-label", "fieldCrop"],
  ["max-crop-label", "fieldMaxCrop"],
  ["follow-label", "fieldFollow"],
  ["scale-label", "followScale"],
  ["rotation-label", "followRotation"],
  ["output-label", "fieldOutput"],
  ["job-title", "jobTitle"],
  ["job-cancel", "jobCancel"],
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
];
for (const [id, key] of LABELS) $(id).textContent = say(key);
// L'aide tient dans une infobulle, jamais sous le champ.
const TIPS: [string, TextKey][] = [
  ["camera-label", "tipCamera"],
  ["smoothing-label", "tipSmoothing"],
  ["crop-label", "tipCrop"],
  ["prefilter-label", "tipPrefilter"],
  ["adapt-label", "tipAdapt"],
];
for (const [id, key] of TIPS) $(id).title = say(key);
// Boutons d'analyse : un signe, le texte en infobulle et pour les lecteurs d'écran.
const ANALYZE: [string, TextKey][] = [
  ["back-one", "analyzeBackOne"],
  ["back", "analyzeBack"],
  ["forward", "analyzeForward"],
  ["forward-one", "analyzeForwardOne"],
];
for (const [id, key] of ANALYZE) {
  $(id).title = say(key);
  $(id).setAttribute("aria-label", say(key));
}
$("analyze").setAttribute("aria-label", say("analyzeGroup"));

const PRESET_TEXT: Record<PresetId | "custom", TextKey> = {
  light: "presetLight",
  medium: "presetMedium",
  strong: "presetStrong",
  tripod: "presetTripod",
  position: "presetPosition",
  full: "presetFull",
  custom: "presetCustom",
};

function fillSelect(select: HTMLSelectElement, items: [string, string][]): void {
  // Mêmes choix : rien à refaire (la sélection ne saute pas pendant un glissé).
  const same =
    select.options.length === items.length &&
    items.every(([value, label], i) => {
      const o = select.options[i];
      return o?.value === value && o.textContent === label;
    });
  if (same) return;
  select.replaceChildren(
    ...items.map(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      return option;
    }),
  );
}

const toolEl = $<HTMLSelectElement>("tool");
const presetEl = $<HTMLSelectElement>("preset");
const cameraEl = $<HTMLSelectElement>("camera");
const outputEl = $<HTMLSelectElement>("output");
const smoothingEl = $<HTMLInputElement>("smoothing");
const maxCropEl = $<HTMLInputElement>("max-crop");
const cropEl = $<HTMLInputElement>("crop");
const scaleEl = $<HTMLInputElement>("scale");
const rotationEl = $<HTMLInputElement>("rotation");
const runEl = $<HTMLButtonElement>("run");
const canvas = $<HTMLCanvasElement>("thumb");
fillSelect(toolEl, [
  ["stabilize", say("toolStabilize")],
  ["track", say("toolTrack")],
]);
fillSelect(cameraEl, [
  ["smooth", say("cameraSmooth")],
  ["locked", say("cameraLocked")],
]);
/** Sorties d'un suivi que cette version de Bobine sait faire (l'objet nul dès la 0.5). */
let outputs: Output[] = outputsFor(false);
let canNull = false;
let canCornerPin = false;

function setOutputs(next: Output[]): void {
  outputs = next;
  fillSelect(
    outputEl,
    outputs.map((o) => [o, say(o === "clip" ? "outputClip" : "outputNull")]),
  );
}
setOutputs(outputs);

// ── État ─────────────────────────────────────────────────────────────────────────────────────
let project: Project | null = null;
let selection: Selection = { clips: [], playhead: 0 };
let target: Target | null = null;
let options: Options = optionsFrom({});
let presetsOf: Action | null = null;
/** Outil choisi pour un clip vidéo : le stabiliser, ou y suivre des points. */
let tool: "stabilize" | "track" = "stabilize";
let busy = false;
let job: Job | null = null;

function clipOf(t: Target) {
  return t.action === "stabilize" ? t.video.clip : t.text.clip;
}

/** Ce que fait le panneau pour ce clip. */
function actionOf(t: Target): Action {
  return t.action === "follow" ? "follow" : tool;
}

function update(): void {
  const sequence = activeSequence(project);
  const found = project && sequence ? panelTarget(project, sequence, selection.clips) : null;
  const note = $<HTMLElement>("note");
  if (!found || "reason" in found) {
    target = null;
    panel.dataset.state = "empty";
    note.textContent = say(found?.reason ?? "panelEmpty");
    canvas.classList.remove("shown");
    thumb = null;
    lastThumb = "";
  } else {
    const changed = !target || clipOf(target).id !== clipOf(found).id;
    target = found;
    panel.dataset.state = "clip";
    panel.dataset.action = actionOf(found);
    note.textContent = "";
    const nameEl = $<HTMLElement>("name");
    const file = fileName(found.media.path) || found.video.clip.id;
    if (found.action === "stabilize") {
      nameEl.textContent = file;
      $("meta").textContent = say("clipMeta", {
        size: `${found.media.info.width} × ${found.media.info.height}`,
        fps: formatNumber(fpsOf(found.media.info.fps), 2),
        duration: formatNumber(seconds(found.video.clip.duration)),
      });
    } else {
      const source = found.text.clip.source;
      nameEl.textContent = source.type === "text" ? (source.text.split("\n")[0] ?? "") : "";
      $("meta").textContent = say("textMeta", { name: file });
    }
    nameEl.title = nameEl.textContent ?? "";
    // Autre clip : on le montre depuis le haut (son image, puis ses réglages).
    if (changed) {
      window.scrollTo(0, 0);
      track = null;
      selectedPoint = null;
      openTrack();
    }
    scheduleThumb();
  }
  draw();
}

// ── Image du clip ────────────────────────────────────────────────────────────────────────────
let lastThumb = "";
let thumbTimer: ReturnType<typeof setTimeout> | undefined;
/** Vignette reçue (dans un canvas hors écran) et l'instant du média qu'elle montre. */
let thumb: { image: HTMLCanvasElement; time: number } | null = null;

/** Instant du média affiché : sous la tête de lecture, ou au début du texte (au dixième). */
function thumbTime(t: Target): number {
  const at = t.action === "stabilize" ? selection.playhead : seconds(t.text.clip.timeline_start);
  // Un dixième de seconde près : le cache de vignettes de Bobine travaille au même pas.
  return Math.round(mediaTimeAt(t.video.clip, at) * 10) / 10;
}

/** Image demandée après 200 ms de calme : sous la tête de lecture, ou au début du texte. */
function scheduleThumb(): void {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(() => void loadThumb(), 200);
}

async function loadThumb(): Promise<void> {
  const t = target;
  if (!t) return;
  const time = thumbTime(t);
  const key = `${t.media.id}@${time}:${clipOf(t).id}`;
  if (key === lastThumb) return;
  lastThumb = key;
  try {
    const got = await bobine.media.thumbnail({ media: t.media.id, time, height: 256 });
    if (key !== lastThumb) return;
    const bytes = Uint8ClampedArray.from(atob(got.rgba_base64), (c) => c.charCodeAt(0));
    const image = document.createElement("canvas");
    image.width = got.width;
    image.height = got.height;
    image.getContext("2d")?.putImageData(new ImageData(bytes, got.width, got.height), 0, 0);
    thumb = { image, time };
    canvas.classList.add("shown");
    drawFrame();
  } catch {
    // Pas d'image (média absent, analyse en cours) : le cadre reste vide.
    thumb = null;
    canvas.classList.remove("shown");
  }
}

function cssColor(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Canvas à la taille où il est affiché (pixels de l'écran) ; `null` s'il est caché. */
function sized(c: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const rect = c.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const ratio = window.devicePixelRatio || 1;
  const w = Math.round(rect.width * ratio);
  const h = Math.round(rect.height * ratio);
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c.getContext("2d");
}

/** Placement de l'image de la source dans le canvas de l'image. */
let frameView: View | null = null;

/** Dessine la vignette, puis la zone d'un texte ou les points de suivi. */
function drawFrame(): void {
  const t = target;
  const ctx = sized(canvas);
  if (!ctx || !t) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!thumb) return;
  const source = { width: t.media.info.width, height: t.media.info.height };
  const view = fitView(canvas, source);
  frameView = view;
  ctx.drawImage(thumb.image, view.ox, view.oy, source.width * view.k, source.height * view.k);
  const accent = cssColor("--color-accent-solid", "#e5484d");
  const ratio = window.devicePixelRatio || 1;
  if (t.action === "follow" && t.text.clip.source.type === "text") {
    // Texte : la zone qu'il recouvre, celle qui sera suivie.
    const sequence = activeSequence(project);
    if (!sequence) return;
    const { text, style } = t.text.clip.source;
    const r = regionUnderText(
      sequence,
      t.text.clip,
      textSize(text, style),
      t.video.clip,
      source,
      source,
    );
    const a = toCanvas(view, { x: r.x, y: r.y });
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2 * ratio;
    ctx.strokeRect(a.x, a.y, r.w * view.k, r.h * view.k);
    return;
  }
  if (actionOf(t) === "track") drawPoints(ctx, view, accent, ratio);
}

// ── Dessin ───────────────────────────────────────────────────────────────────────────────────
/** Pose la valeur d'un champ, sauf s'il est en cours de saisie (le curseur ne saute pas). */
function setValue(input: HTMLInputElement, value: number): void {
  if (document.activeElement !== input) input.value = String(value);
}

function draw(): void {
  drawJob();
  const t = target;
  if (!t) return;
  const action = actionOf(t);
  panel.dataset.action = action;
  $("tool-row").hidden = t.action === "follow";
  toolEl.value = tool;
  $("preset-row").hidden = action === "track";
  if (action !== "track" && presetsOf !== action) {
    presetsOf = action;
    fillSelect(presetEl, [
      ["custom", say("presetCustom")],
      ...PRESETS[action].map((p): [string, string] => [p.id, say(PRESET_TEXT[p.id])]),
    ]);
  }
  const o = options;
  if (action !== "track") presetEl.value = presetOf(action, o);
  cameraEl.value = o.camera;
  setValue(smoothingEl, o.smoothing);
  setValue(maxCropEl, o.maxCrop);
  cropEl.checked = o.crop;
  scaleEl.checked = o.scale;
  rotationEl.checked = o.rotation;
  outputEl.value = o.output;
  // Un réglage sans effet disparaît : le lissage d'une caméra fixe, le recadrage max sans
  // recadrage, la sortie tant qu'il n'y en a qu'une.
  $("smoothing-row").hidden = o.camera === "locked";
  $("max-crop-row").hidden = !o.crop;
  $("output-row").hidden = outputs.length < 2;
  if (action === "track") {
    drawTrack();
    return;
  }
  runEl.textContent = say(action === "stabilize" ? "runStabilize" : "runFollow");
  runEl.disabled = busy;
}

function change(next: Options): void {
  options = next;
  draw();
}

// ── Champs ───────────────────────────────────────────────────────────────────────────────────
toolEl.addEventListener("change", () => {
  tool = toolEl.value === "track" ? "track" : "stabilize";
  if (tool === "track") openTrack();
  draw();
  drawFrame();
});
presetEl.addEventListener("change", () => {
  const preset = target
    ? PRESETS[actionOf(target)].find((p) => p.id === presetEl.value)
    : undefined;
  if (preset) change(preset.apply(options));
});
cameraEl.addEventListener("change", () => {
  change({ ...options, camera: cameraEl.value === "locked" ? "locked" : "smooth" });
});
outputEl.addEventListener("change", () => {
  const output = outputs.find((o) => o === outputEl.value);
  if (output) change({ ...options, output });
});
cropEl.addEventListener("change", () => change({ ...options, crop: cropEl.checked }));
scaleEl.addEventListener("change", () => change({ ...options, scale: scaleEl.checked }));
rotationEl.addEventListener("change", () => change({ ...options, rotation: rotationEl.checked }));

/** Champ numérique borné : la valeur est rangée (bornes, pas) à la sortie du champ. */
function numeric(
  input: HTMLInputElement,
  min: number,
  max: number,
  set: (value: number) => void,
  step = 1,
): void {
  const tidy = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  input.addEventListener("input", () => {
    const value = input.valueAsNumber;
    if (Number.isFinite(value) && value >= min && value <= max) set(value);
  });
  input.addEventListener("change", () => {
    const value = input.valueAsNumber;
    if (Number.isFinite(value)) set(tidy(value));
    input.blur();
    draw();
  });
}
numeric(smoothingEl, 0, 100, (v) => change({ ...options, smoothing: v }));
numeric(maxCropEl, MIN_CROP, MAX_CROP, (v) => change({ ...options, maxCrop: v }));
$("form").addEventListener("submit", (e) => e.preventDefault());

runEl.addEventListener("click", () => {
  if (!target || busy) return;
  if (actionOf(target) === "track") return applyTrack();
  void bobine.post({ type: "run", clip: clipOf(target).id, options }).catch(() => undefined);
});

// ── Suivre des points ────────────────────────────────────────────────────────────────────────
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

/** Sortie choisie (gardée d'un clip à l'autre). */
let applyTo: OutputKind = "stabilize";
let chosenTarget = "";

/** Le clip vidéo montré, s'il porte des points. */
function trackClip(): {
  id: string;
  source: { width: number; height: number };
  fps: number;
} | null {
  const t = target;
  if (t?.action !== "stabilize" || tool !== "track") return null;
  return {
    id: t.video.clip.id,
    source: { width: t.media.info.width, height: t.media.info.height },
    fps: fpsOf(t.media.info.fps) || 30,
  };
}

/** Instant du média affiché, sur la grille de ses images. */
function shownTime(): number | null {
  const t = target;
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
  const t = target;
  const ctx = sized(curve);
  if (!ctx || !t || t.action !== "stabilize" || !track) return;
  ctx.clearRect(0, 0, curve.width, curve.height);
  const clip = t.video.clip;
  const rate = clip.props.speed?.rate ?? 1;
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
  for (const [id] of ANALYZE) $<HTMLButtonElement>(id).disabled = busy || points.length === 0;
  // Sorties : d'après les points analysés et ce que Bobine sait faire.
  const analysed = points.filter((p) => p.samples.length > 1).length;
  const kinds = outputKinds(analysed, { nulls: canNull, cornerPin: canCornerPin });
  if (!kinds.includes(applyTo)) applyTo = kinds[0] ?? "stabilize";
  fillSelect(
    applyEl,
    kinds.map((k) => [k, say(OUTPUT_TEXT[k])]),
  );
  applyEl.value = applyTo;
  applyEl.title = applyTo === "corners" ? say("tipCorners") : "";
  $("apply-row").hidden = kinds.length === 0;
  const needsTarget = applyTo === "transform" || applyTo === "corners";
  const sequence = activeSequence(project);
  const t = target;
  const targets =
    needsTarget && project && sequence && t && t.action === "stabilize"
      ? trackTargets(project, sequence, t.video, applyTo === "corners")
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
  runEl.disabled = busy || kinds.length === 0 || (needsTarget && !chosenTarget);
  drawCurve();
}

function setTrackOptions(next: Partial<TrackOptions>): void {
  if (!track) return;
  track = { ...track, options: { ...track.options, ...next } };
  sendShapes();
  draw();
}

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

function analyze(direction: "forward" | "backward", steps: number | null): void {
  const t = shownTime();
  if (!track || t === null || busy) return;
  void bobine
    .post({ type: "track-run", clip: track.clip, direction, steps, from: t })
    .catch(() => undefined);
}
$("back-one").addEventListener("click", () => analyze("backward", 1));
$("back").addEventListener("click", () => analyze("backward", null));
$("forward").addEventListener("click", () => analyze("forward", null));
$("forward-one").addEventListener("click", () => analyze("forward", 1));

/** Pointeur → pixels de la source. */
function pointerSource(e: PointerEvent): Vec2 | null {
  if (!frameView) return null;
  const rect = canvas.getBoundingClientRect();
  const ratio = canvas.width / (rect.width || 1);
  return toSource(frameView, {
    x: (e.clientX - rect.left) * ratio,
    y: (e.clientY - rect.top) * ratio,
  });
}

canvas.addEventListener("pointerdown", (e) => {
  const at = pointerSource(e);
  if (!at || !frameView || !trackClip() || busy) return;
  const radius = (8 * (window.devicePixelRatio || 1)) / frameView.k;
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
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

// La taille affichée change (panneau redimensionné) : on redessine à la bonne résolution.
new ResizeObserver(() => {
  drawFrame();
  drawCurve();
}).observe(canvas);

// ── Calcul en cours ──────────────────────────────────────────────────────────────────────────
const jobEl = $<HTMLElement>("job");
const jobBar = $<HTMLElement>("job-bar");
const jobCancel = $<HTMLButtonElement>("job-cancel");
let jobTimer: ReturnType<typeof setInterval> | undefined;

const JOB_TEXT: Record<Action, TextKey> = {
  stabilize: "runStabilize",
  follow: "runFollow",
  track: "runTrack",
};

/** Carte du calcul en cours, même sans clip sélectionné ; le temps restant suit chaque seconde. */
function drawJob(): void {
  jobEl.hidden = job === null;
  clearInterval(jobTimer);
  if (!job) return;
  jobTimer = setInterval(drawJob, 1000);
  const name = $<HTMLElement>("job-name");
  name.textContent = `${say(JOB_TEXT[job.action])} · ${job.name}`;
  name.title = job.name;
  const known = job.progress !== null;
  jobBar.toggleAttribute("data-indeterminate", !known);
  const percent = Math.round((job.progress ?? 0) * 100);
  $("job-fill").style.transform = known ? `scaleX(${job.progress})` : "";
  if (known) jobBar.setAttribute("aria-valuenow", String(percent));
  else jobBar.removeAttribute("aria-valuenow");
  const left = remaining(job, Date.now());
  $("job-status").textContent = job.cancelling
    ? say("jobCancelling")
    : !known
      ? say("jobPreparing")
      : left === null
        ? say("jobPercent", { percent })
        : say("jobLeft", { percent, time: formatDuration(left) });
  jobCancel.disabled = job.cancelling;
}

jobCancel.addEventListener("click", () => {
  if (!job || job.cancelling) return;
  job = { ...job, cancelling: true };
  drawJob();
  void bobine.post({ type: "cancel" }).catch(() => undefined);
});

// ── Événements de Bobine ─────────────────────────────────────────────────────────────────────
bobine.on("theme", (theme) => {
  applyTheme(theme);
  drawFrame();
  drawCurve();
});
bobine.on("selection", (next) => {
  selection = next;
  update();
  drawFrame();
});
bobine.on("project", () => {
  void bobine.project.get().then(async (p) => {
    project = p;
    canCornerPin = cornerPinSupported(await engines, p);
    lastThumb = "";
    update();
  });
});
bobine.on("message", (data) => {
  const trackMessage = asTrackMessage(data);
  if (trackMessage?.type === "track") {
    const clip = trackClip();
    if (!clip || trackMessage.view.clip !== clip.id || drag) return;
    const points = pointsOfView(trackMessage.view);
    track = { clip: clip.id, points, options: trackMessage.view.options };
    if (!points.some((p) => p.id === selectedPoint)) selectedPoint = points[0]?.id ?? null;
    draw();
    drawFrame();
    return;
  }
  const message = asPanelMessage(data);
  if (message?.type !== "status") return;
  busy = message.busy;
  job = message.job;
  draw();
});

async function init(): Promise<void> {
  applyTheme(await bobine.theme.get());
  options = optionsFrom(await bobine.settings.get());
  canNull = await canCreateNull(bobine);
  setOutputs(outputsFor(canNull));
  if (!outputs.includes(options.output)) options = { ...options, output: "clip" };
  [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  canCornerPin = cornerPinSupported(await engines, project);
  update();
  // La logique répond par son état (un calcul en cours ?).
  await bobine.post({ type: "hello" });
}

void init();
