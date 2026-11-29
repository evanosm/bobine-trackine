// Coquille de l'espace de suivi (panneau `workspace`, posé sur toute la scène de Bobine) : la liste
// des outils à gauche, l'image du clip au centre (zoom, déplacement, loupe), les réglages et
// « Appliquer » à droite, la barre de temps dessous (image par image, analyse, confiance), le
// clavier et les événements de Bobine. Ce que chaque outil montre et fait est dans son module
// (`PanelTool`, `tool.ts`) : la coquille ne connaît que cette interface.
import {
  activeSequence,
  applyTheme,
  bobine,
  type Project,
  type Selection,
  type Vec2,
} from "@bobine/plugin-sdk";
import { formatNumber, LANG, say, type TextKey } from "../i18n";
import { jobCard } from "../jobCard";
import { fileName, fpsOf, mediaTimeAt, seconds, speedRate } from "../model";
import { canCreateNull } from "../nullObject";
import {
  type Action,
  asPanelMessage,
  type Job,
  type Options,
  optionsFrom,
  PRESETS,
  type PresetId,
  presetOf,
} from "../options";
import { toSource, type View } from "../panelGeometry";
import {
  type Camera,
  clampTime,
  fitCamera,
  keyAction,
  LOUPE,
  lastFrame,
  loupeCenter,
  loupeView,
  panBy,
  type Span,
  stepTime,
  thumbHeight,
  timeToX,
  trackedRanges,
  viewOf,
  wheelFactor,
  xToTime,
  zoomAt,
} from "../stageGeometry";
import { panelTarget, type Target } from "../target";
import type { Direction } from "../trackMessages";
import { asWorkspaceMessage, WORKSPACE } from "../workspaceMessages";
import type { PanelTool } from "./tool";

// ── Outils ───────────────────────────────────────────────────────────────────────────────────
let tools: PanelTool[] = [];

/** L'outil du clip montré : le choix de l'utilisateur pour une vidéo, « Accrocher » pour un texte. */
export function activeTool(): PanelTool | undefined {
  const t = state.target;
  if (!t) return undefined;
  return tools.find((tool) => tool.id === actionOf(t));
}

// ── Aides ────────────────────────────────────────────────────────────────────────────────────
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const root = $<HTMLElement>("workspace");

export function fillSelect(select: HTMLSelectElement, items: [string, string][]): void {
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

/** Pose la valeur d'un champ, sauf s'il est en cours de saisie (le curseur ne saute pas). */
export function setValue(input: HTMLInputElement, value: number): void {
  if (document.activeElement !== input) input.value = String(value);
}

/** Champ numérique borné : la valeur est rangée (bornes, pas) à la sortie du champ. */
export function numeric(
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

/** Libellés (`id` → texte), à poser une fois. */
export function labels(items: [string, TextKey][]): void {
  for (const [id, key] of items) $(id).textContent = say(key);
}

/** Infobulles : l'aide tient dans une infobulle, jamais sous le champ. */
export function tips(items: [string, TextKey][]): void {
  for (const [id, key] of items) $(id).title = say(key);
}

/** Couleur d'une variable du thème de Bobine (la valeur de repli ne sert qu'hors de Bobine). */
export function cssColor(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Canvas à la taille où il est affiché (pixels de l'écran) ; `null` s'il est caché. */
export function sized(c: HTMLCanvasElement): CanvasRenderingContext2D | null {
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

// ── État ─────────────────────────────────────────────────────────────────────────────────────
/** Ce que les outils lisent (et, pour `options` et `tool`, changent par `change` et les champs). */
export const state: {
  project: Project | null;
  selection: Selection;
  /** Le clip montré et ce qu'on peut en faire (`null` : rien de sélectionné qui convienne). */
  target: Target | null;
  /** Réglages des réglages communs (stabiliser, accrocher). */
  options: Options;
  /** Outil choisi pour un clip vidéo. */
  tool: Action;
  /** Un calcul est en cours (la logique le dit). */
  busy: boolean;
  job: Job | null;
  /** Bobine sait créer un objet nul (dès la 0.5). */
  canNull: boolean;
  /** Placement de l'image de la source dans le canvas de l'image. */
  frameView: View | null;
  /** Instant du média affiché (secondes, sur la grille de ses images). */
  time: number;
} = {
  project: null,
  selection: { clips: [], playhead: 0 },
  target: null,
  options: optionsFrom({}),
  tool: "track",
  busy: false,
  job: null,
  canNull: false,
  frameView: null,
  time: 0,
};

/** Clip tenu par l'espace : il change quand on en choisit un autre, pas quand on désélectionne. */
let clipId: string | null = null;
let lastFocus = 0;

export function clipOf(t: Target) {
  return t.action === "stabilize" ? t.video.clip : t.text.clip;
}

/** Ce que fait l'espace pour ce clip. */
export function actionOf(t: Target): Action {
  return t.action === "follow" ? "follow" : state.tool;
}

export function change(next: Options): void {
  state.options = next;
  draw();
}

/** Instant du média affiché (secondes, sur la grille des images du média). */
export const frameTime = (): number => state.time;

/** Plage du média montrée par le clip vidéo de la cible, et sa cadence. */
function spanOf(t: Target | null): Span | null {
  if (!t) return null;
  const clip = t.video.clip;
  const start = seconds(clip.source_in);
  const end = start + seconds(clip.duration) * Math.abs(speedRate(clip) || 1);
  return { start, end, fps: fpsOf(t.media.info.fps) || 30 };
}

/** Instant de départ : début du texte, sinon sous la tête de lecture si elle est sur le clip. */
function startTime(t: Target, span: Span): number {
  if (t.action === "follow") {
    return clampTime(span, mediaTimeAt(t.video.clip, seconds(t.text.clip.timeline_start)));
  }
  const clip = t.video.clip;
  const from = seconds(clip.timeline_start);
  const at = state.selection.playhead;
  const inside = at >= from && at < from + seconds(clip.duration);
  return clampTime(span, inside ? mediaTimeAt(clip, at) : span.start);
}

// ── Éléments ─────────────────────────────────────────────────────────────────────────────────
export const runEl = $<HTMLButtonElement>("run");
export const canvas = $<HTMLCanvasElement>("frame");
const stage = $<HTMLElement>("stage");
const timebar = $<HTMLCanvasElement>("timebar");
const toolList = $<HTMLElement>("tool-list");
const presetEl = $<HTMLSelectElement>("preset");
const drawJob = jobCard($<HTMLElement>("ws-job"));

const PRESET_TEXT: Record<PresetId | "custom", TextKey> = {
  light: "presetLight",
  medium: "presetMedium",
  strong: "presetStrong",
  tripod: "presetTripod",
  position: "presetPosition",
  full: "presetFull",
  custom: "presetCustom",
};
let presetsOf: Action | null = null;

/** Boutons d'analyse, rangés comme une barre de lecture ; leur texte est en infobulle. */
const ANALYZE: [string, TextKey, Direction, number | null][] = [
  ["back", "analyzeBack", "backward", null],
  ["back-one", "analyzeBackOne", "backward", 1],
  ["forward-one", "analyzeForwardOne", "forward", 1],
  ["forward", "analyzeForward", "forward", null],
];

function setupCommon(): void {
  document.documentElement.lang = LANG;
  labels([
    ["tools-title", "toolsTitle"],
    ["preset-label", "fieldPreset"],
    ["fit", "zoomFit"],
    ["analyze-label", "analyzeGroup"],
    ["note-hint", "emptyHint"],
  ]);
  tips([
    ["zoom-out", "zoomOut"],
    ["zoom-in", "zoomIn"],
    ["fit", "tipFit"],
    ["time-prev", "framePrev"],
    ["time-next", "frameNext"],
  ]);
  for (const id of ["zoom-out", "zoom-in", "time-prev", "time-next"]) {
    $(id).setAttribute("aria-label", $(id).title);
  }
  for (const [id, key, direction, steps] of ANALYZE) {
    $(id).title = say(key);
    $(id).setAttribute("aria-label", say(key));
    $(id).addEventListener("click", () => {
      if (!state.busy) activeTool()?.analyze?.(direction, steps);
    });
  }
  $("analyze").setAttribute("aria-label", say("analyzeGroup"));
  presetEl.addEventListener("change", () => {
    const preset = state.target
      ? PRESETS[actionOf(state.target)].find((p) => p.id === presetEl.value)
      : undefined;
    if (preset) change(preset.apply(state.options));
  });
  $("form").addEventListener("submit", (e) => e.preventDefault());
  runEl.addEventListener("click", () => {
    if (!state.target || state.busy) return;
    activeTool()?.run();
  });
  $("time-prev").addEventListener("click", () => step(-1));
  $("time-next").addEventListener("click", () => step(1));
  $("fit").addEventListener("click", () => setCamera(null));
  $("zoom-in").addEventListener("click", () => zoomCenter(1.5));
  $("zoom-out").addEventListener("click", () => zoomCenter(1 / 1.5));
  // La taille affichée change (scène redimensionnée) : on redessine à la bonne résolution.
  const resize = new ResizeObserver(() => drawFrame());
  resize.observe(stage);
  resize.observe(timebar);
  setupStage();
  setupTimebar();
  setupKeys();
}

/** Liste des outils : ceux d'un clip vidéo, ou « Accrocher le texte » seul pour un texte. */
function drawTools(): void {
  const t = state.target;
  const listed =
    t?.action === "follow" ? tools.filter((x) => x.id === "follow") : tools.filter((x) => x.choice);
  const active = activeTool()?.id;
  const key = listed.map((x) => x.id).join(",");
  if (toolList.dataset.tools !== key) {
    toolList.dataset.tools = key;
    toolList.replaceChildren(
      ...listed.map((tool) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "tool";
        button.dataset.tool = tool.id;
        const name = document.createElement("span");
        name.className = "tool-name";
        name.textContent = say(tool.short);
        const line = document.createElement("span");
        line.className = "tool-line";
        line.textContent = say(tool.line);
        button.append(name, line);
        button.addEventListener("click", () => chooseTool(tool));
        item.append(button);
        return item;
      }),
    );
  }
  for (const button of toolList.querySelectorAll<HTMLButtonElement>(".tool")) {
    button.setAttribute("aria-pressed", String(button.dataset.tool === active));
    button.disabled = !t;
  }
}

function chooseTool(tool: PanelTool): void {
  if (!tool.choice || state.tool === tool.id) return;
  state.tool = tool.id;
  tool.chosen?.();
  draw();
  drawFrame();
}

// ── Clip montré ──────────────────────────────────────────────────────────────────────────────
/** La cible de la sélection de Bobine, si elle convient. */
function selectionTarget(): Target | null {
  const sequence = activeSequence(state.project);
  if (!state.project || !sequence) return null;
  const found = panelTarget(state.project, sequence, state.selection.clips);
  return "reason" in found ? null : found;
}

function update(): void {
  const { project } = state;
  const sequence = activeSequence(project);
  const held = project && sequence && clipId ? panelTarget(project, sequence, [clipId]) : null;
  const found =
    held && !("reason" in held)
      ? held
      : project && sequence
        ? panelTarget(project, sequence, state.selection.clips)
        : null;
  const note = $<HTMLElement>("note");
  if (!found || "reason" in found) {
    state.target = null;
    root.dataset.state = "empty";
    note.textContent = say(found?.reason ?? "panelEmpty");
    shown = null;
  } else {
    const previous = state.target;
    const changed = !previous || clipOf(previous).id !== clipOf(found).id;
    const span = spanOf(found) as Span;
    state.target = found;
    clipId = clipOf(found).id;
    root.dataset.state = "clip";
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
    if (changed) {
      shown = null;
      camera = null;
      state.time = startTime(found, span);
      for (const t of tools) t.clipChanged?.();
    } else {
      // Le clip a pu être rogné : l'instant reste dans sa plage.
      state.time = clampTime(span, state.time);
    }
  }
  draw();
  drawFrame();
}

export function draw(): void {
  drawJob(state.job);
  drawTools();
  const t = state.target;
  const tool = activeTool();
  if (!t || !tool) return;
  root.dataset.action = tool.id;
  $("preset-row").hidden = !tool.presets;
  if (tool.presets) {
    const action = tool.id;
    if (presetsOf !== action) {
      presetsOf = action;
      fillSelect(presetEl, [
        ["custom", say("presetCustom")],
        ...PRESETS[action].map((p): [string, string] => [p.id, say(PRESET_TEXT[p.id])]),
      ]);
    }
    presetEl.value = presetOf(action, state.options);
  }
  // Barre de temps : un texte reste à son début ; analyser n'existe que pour les outils qui suivent.
  $("time").hidden = t.action === "follow";
  const analyzing = Boolean(tool.analyze);
  $("analyze").hidden = !analyzing;
  const can = analyzing && !state.busy && (tool.canAnalyze?.() ?? true);
  for (const [id] of ANALYZE) $<HTMLButtonElement>(id).disabled = !can;
  tool.draw();
  drawReadout();
}

// ── Temps ────────────────────────────────────────────────────────────────────────────────────
/** Change l'image affichée (un instant du média, ramené sur une image du clip). */
function setTime(time: number): void {
  const span = spanOf(state.target);
  if (!span) return;
  const next = clampTime(span, time);
  if (next === state.time) return;
  state.time = next;
  draw();
  drawFrame();
}

function step(frames: number): void {
  const span = spanOf(state.target);
  if (span && state.target?.action !== "follow") setTime(stepTime(span, state.time, frames));
}

function drawReadout(): void {
  const span = spanOf(state.target);
  const now = $<HTMLElement>("time-now");
  if (!span) {
    now.textContent = "";
    return;
  }
  const n = Math.round((state.time - span.start) * span.fps) + 1;
  const total = Math.round((lastFrame(span) - span.start) * span.fps) + 1;
  now.textContent = say("frameOf", { n, total });
}

// ── Image du clip : zoom, déplacement, vignettes ─────────────────────────────────────────────
/** `null` : l'image ajustée à la zone (elle le reste quand la zone change de taille). */
let camera: Camera | null = null;

function sourceSize(): { width: number; height: number } | null {
  const t = state.target;
  return t ? { width: t.media.info.width, height: t.media.info.height } : null;
}

function setCamera(next: Camera | null): void {
  camera = next;
  drawFrame();
}

function zoomCenter(factor: number): void {
  const source = sourceSize();
  if (!source) return;
  const size = { width: canvas.width, height: canvas.height };
  const middle = { x: size.width / 2, y: size.height / 2 };
  setCamera(zoomAt(camera ?? fitCamera(source), size, source, middle, factor));
}

/** Image reçue de Bobine (dans un canvas hors écran), l'instant qu'elle montre et sa hauteur. */
type Picture = { image: HTMLCanvasElement; time: number; height: number };
/** Image dessinée : l'ancienne reste jusqu'à l'arrivée de la suivante (pas de trou ni de saut). */
let shown: Picture | null = null;
/** Images gardées, par instant (la plus grande reçue) : 48 au plus, les plus anciennes partent. */
const cache = new Map<string, Picture>();
const CACHE_SIZE = 48;
/** Une demande à la fois ; seule la dernière voulue attend (un glissé ne fait pas la queue). */
let loading = false;
let wanted: { media: string; time: number; height: number } | null = null;
/** Demandes déjà faites (Bobine peut rendre moins grand que demandé : on ne redemande pas). */
const asked = new Set<string>();

const cacheKey = (media: string, time: number) => `${media}@${time.toFixed(4)}`;

function remember(media: string, picture: Picture): void {
  const key = cacheKey(media, picture.time);
  cache.delete(key);
  cache.set(key, picture);
  while (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Ce qu'il faut voir : l'image de l'instant affiché, assez grande pour le zoom. */
function want(view: View): void {
  const t = state.target;
  if (!t) return;
  const height = thumbHeight(t.media.info.height * view.k, t.media.info.height);
  const time = state.time;
  const key = cacheKey(t.media.id, time);
  const known = cache.get(key);
  if (known && (!shown || shown.time !== time || shown.height < known.height)) {
    shown = known;
    drawFrame();
  }
  if ((known && known.height >= height) || asked.has(`${key}:${height}`)) return;
  wanted = { media: t.media.id, time, height };
  void pump();
}

async function pump(): Promise<void> {
  if (loading || !wanted) return;
  const job = wanted;
  wanted = null;
  loading = true;
  asked.add(`${cacheKey(job.media, job.time)}:${job.height}`);
  try {
    const got = await bobine.media.thumbnail({
      media: job.media,
      time: job.time,
      height: job.height,
    });
    const bytes = Uint8ClampedArray.from(atob(got.rgba_base64), (c) => c.charCodeAt(0));
    const image = document.createElement("canvas");
    image.width = got.width;
    image.height = got.height;
    image.getContext("2d")?.putImageData(new ImageData(bytes, got.width, got.height), 0, 0);
    const known = cache.get(cacheKey(job.media, job.time));
    const picture = { image, time: job.time, height: got.height };
    if (!known || known.height < got.height) remember(job.media, picture);
    const t = state.target;
    if (t && t.media.id === job.media && state.time === job.time) {
      if (!shown || shown.time !== job.time || shown.height < got.height) shown = picture;
      drawFrame();
    }
  } catch {
    // Pas d'image (média absent, analyse en cours) : l'image d'avant reste.
  } finally {
    loading = false;
    void pump();
  }
}

// ── Dessin ───────────────────────────────────────────────────────────────────────────────────
let frameRequest = 0;
/** Pointeur au-dessus de l'image (pixels du canvas), pour la loupe. */
let pointer: Vec2 | null = null;

/** Redessine l'image et la barre de temps à la prochaine image de l'écran. */
export function drawFrame(): void {
  if (frameRequest) return;
  frameRequest = requestAnimationFrame(() => {
    frameRequest = 0;
    renderFrame();
    renderTimebar();
  });
}

function renderFrame(): void {
  const ctx = sized(canvas);
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const source = sourceSize();
  if (!state.target || !source) {
    state.frameView = null;
    return;
  }
  const ratio = window.devicePixelRatio || 1;
  const size = { width: canvas.width, height: canvas.height };
  const view = viewOf(size, source, camera ?? fitCamera(source));
  state.frameView = view;
  $("zoom-level").textContent = `${Math.round((view.k / ratio) * 100)} %`;
  want(view);
  canvas.classList.toggle("shown", shown !== null);
  if (shown) drawPicture(ctx, shown, view, source);
  const accent = cssColor("--color-accent-solid", "#e5484d");
  const tool = activeTool();
  tool?.drawFrame?.(ctx, view, accent, ratio);
  if (shown && pointer && tool?.dragging?.()) drawLoupe(ctx, view, source, pointer, accent, ratio);
}

/** L'image du clip ; grossie au point de voir ses pixels, elle n'est plus lissée (précision). */
function drawPicture(
  ctx: CanvasRenderingContext2D,
  picture: Picture,
  view: View,
  source: { width: number; height: number },
): void {
  const pixel = (view.k * source.height) / picture.image.height;
  ctx.imageSmoothingEnabled = pixel < 3;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(picture.image, view.ox, view.oy, source.width * view.k, source.height * view.k);
  ctx.imageSmoothingEnabled = true;
}

/** Loupe près du pointeur pendant un glissé : l'image grossie, ce que l'outil dessine, une croix. */
function drawLoupe(
  ctx: CanvasRenderingContext2D,
  view: View,
  source: { width: number; height: number },
  at: Vec2,
  accent: string,
  ratio: number,
): void {
  if (!shown) return;
  const size = { width: canvas.width, height: canvas.height };
  const center = loupeCenter(at, size, ratio);
  const lens = loupeView(view, toSource(view, at), center);
  const r = LOUPE.radius * ratio;
  ctx.save();
  ctx.beginPath();
  ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = cssColor("--color-viewer", "#0b0b0b");
  ctx.fillRect(center.x - r, center.y - r, 2 * r, 2 * r);
  drawPicture(ctx, shown, lens, source);
  activeTool()?.drawFrame?.(ctx, lens, accent, ratio);
  // Croix fine au centre : le pixel visé, sur un liseré pour se lire sur toute image.
  const arm = 9 * ratio;
  ctx.beginPath();
  ctx.moveTo(center.x - arm, center.y);
  ctx.lineTo(center.x + arm, center.y);
  ctx.moveTo(center.x, center.y - arm);
  ctx.lineTo(center.x, center.y + arm);
  ctx.strokeStyle = cssColor("--color-bg", "#141414");
  ctx.lineWidth = 3 * ratio;
  ctx.stroke();
  ctx.strokeStyle = cssColor("--color-fg", "#eee");
  ctx.lineWidth = ratio;
  ctx.stroke();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
  ctx.strokeStyle = cssColor("--color-border-strong", "#555");
  ctx.lineWidth = 2 * ratio;
  ctx.stroke();
}

function canvasPoint(e: { clientX: number; clientY: number }): Vec2 {
  const rect = canvas.getBoundingClientRect();
  const ratio = canvas.width / (rect.width || 1);
  return { x: (e.clientX - rect.left) * ratio, y: (e.clientY - rect.top) * ratio };
}

/** Pointeur → pixels de la source (`null` tant que l'image n'est pas dessinée). */
export function pointerSource(e: PointerEvent): Vec2 | null {
  if (!state.frameView) return null;
  return toSource(state.frameView, canvasPoint(e));
}

// ── Pointeur sur l'image : déplacer (Espace ou bouton du milieu), zoomer (molette, pincement) ──
let spaceDown = false;
let pan: { id: number; last: Vec2 } | null = null;
let gesture: { scale: number } | null = null;

type GestureEvent = Event & { scale: number; clientX: number; clientY: number };
const isGesture = (e: Event): e is GestureEvent =>
  typeof (e as Partial<GestureEvent>).scale === "number";

function setupStage(): void {
  // Phase de capture : la coquille passe avant les outils (qui écoutent le canvas).
  stage.addEventListener(
    "pointerdown",
    (e) => {
      pointer = canvasPoint(e);
      if (!state.target || (e.button !== 1 && !(spaceDown && e.button === 0))) return;
      e.preventDefault();
      e.stopPropagation();
      pan = { id: e.pointerId, last: canvasPoint(e) };
      stage.setPointerCapture(e.pointerId);
      stage.dataset.pan = "active";
    },
    { capture: true },
  );
  stage.addEventListener(
    "pointermove",
    (e) => {
      pointer = canvasPoint(e);
      if (!pan || e.pointerId !== pan.id) return;
      e.stopPropagation();
      const source = sourceSize();
      const at = canvasPoint(e);
      if (source) {
        const size = { width: canvas.width, height: canvas.height };
        camera = panBy(camera ?? fitCamera(source), size, source, {
          x: at.x - pan.last.x,
          y: at.y - pan.last.y,
        });
      }
      pan = { ...pan, last: at };
      drawFrame();
    },
    { capture: true },
  );
  const endPan = (e: PointerEvent) => {
    if (!pan || e.pointerId !== pan.id) return;
    e.stopPropagation();
    pan = null;
    stage.dataset.pan = spaceDown ? "ready" : "";
  };
  stage.addEventListener("pointerup", endPan, { capture: true });
  stage.addEventListener("pointercancel", endPan, { capture: true });
  stage.addEventListener("pointerleave", () => {
    pointer = null;
  });
  // Le bouton du milieu ne lance pas le défilement automatique du navigateur.
  stage.addEventListener("mousedown", (e) => {
    if (e.button === 1) e.preventDefault();
  });

  stage.addEventListener(
    "wheel",
    (e) => {
      const source = sourceSize();
      if (!source) return;
      e.preventDefault();
      // Pincement de WebKit : déjà traité par les événements de geste.
      if (gesture && e.ctrlKey) return;
      const size = { width: canvas.width, height: canvas.height };
      setCamera(zoomAt(camera ?? fitCamera(source), size, source, canvasPoint(e), wheelFactor(e)));
    },
    { passive: false },
  );
  // WebKit (Bobine sous macOS) : le pincement du pavé tactile arrive en événements de geste.
  stage.addEventListener("gesturestart", (e) => {
    e.preventDefault();
    gesture = { scale: 1 };
  });
  stage.addEventListener("gesturechange", (e) => {
    const source = sourceSize();
    if (!isGesture(e) || !gesture || !source) return;
    e.preventDefault();
    const size = { width: canvas.width, height: canvas.height };
    const factor = e.scale / (gesture.scale || 1);
    gesture = { scale: e.scale };
    setCamera(zoomAt(camera ?? fitCamera(source), size, source, canvasPoint(e), factor));
  });
  stage.addEventListener("gestureend", (e) => {
    e.preventDefault();
    gesture = null;
  });
}

// ── Barre de temps ───────────────────────────────────────────────────────────────────────────
function setupTimebar(): void {
  let scrubbing = false;
  const at = (e: PointerEvent) => {
    const span = spanOf(state.target);
    if (!span) return;
    const rect = timebar.getBoundingClientRect();
    setTime(xToTime(span, e.clientX - rect.left, rect.width));
  };
  timebar.addEventListener("pointerdown", (e) => {
    if (!state.target || e.button !== 0) return;
    scrubbing = true;
    timebar.setPointerCapture(e.pointerId);
    at(e);
  });
  timebar.addEventListener("pointermove", (e) => {
    if (scrubbing) at(e);
  });
  const end = () => {
    scrubbing = false;
  };
  timebar.addEventListener("pointerup", end);
  timebar.addEventListener("pointercancel", end);
}

function renderTimebar(): void {
  const ctx = sized(timebar);
  if (!ctx) return;
  const W = timebar.width;
  const H = timebar.height;
  ctx.clearRect(0, 0, W, H);
  const span = spanOf(state.target);
  if (!span) return;
  const ratio = window.devicePixelRatio || 1;
  const accent = cssColor("--color-accent-solid", "#e5484d");
  const muted = cssColor("--color-fg-muted", "#999");
  const fg = cssColor("--color-fg", "#eee");
  const x = (t: number) => timeToX(span, t, W);
  const top = 8 * ratio;
  const bottom = H - 8 * ratio;
  const y = (c: number) => top + (1 - c) * (bottom - top);
  const line = activeTool()?.timeline?.() ?? null;
  if (line) {
    // Plages déjà suivies : la piste teintée d'accent, un trait plein en bas.
    const ranges = trackedRanges(line.tracked, span.fps);
    const frame = timeToX(span, span.start + 1 / span.fps, W);
    ctx.fillStyle = accent;
    for (const r of ranges) {
      const w = Math.max(frame, x(r.to) - x(r.from) + frame);
      ctx.globalAlpha = 0.14;
      ctx.fillRect(x(r.from), 0, w, H);
      ctx.globalAlpha = 1;
      ctx.fillRect(x(r.from), H - 3 * ratio, w, 3 * ratio);
    }
    if (line.threshold !== undefined) {
      ctx.strokeStyle = muted;
      ctx.lineWidth = ratio;
      ctx.setLineDash([3 * ratio, 3 * ratio]);
      ctx.beginPath();
      ctx.moveTo(0, y(line.threshold));
      ctx.lineTo(W, y(line.threshold));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Courbes de confiance : les autres d'abord, celle du point choisi par-dessus.
    const curves = [...line.curves].sort((a, b) => Number(a.strong) - Number(b.strong));
    for (const curve of curves) {
      ctx.strokeStyle = curve.strong ? accent : muted;
      ctx.lineWidth = (curve.strong ? 1.75 : 1) * ratio;
      ctx.beginPath();
      let last = Number.NEGATIVE_INFINITY;
      for (const s of curve.samples) {
        // Un trou de plus d'une image et demie coupe la courbe.
        if (s.t - last <= 1.5 / span.fps) ctx.lineTo(x(s.t), y(s.c));
        else ctx.moveTo(x(s.t), y(s.c));
        last = s.t;
      }
      ctx.stroke();
    }
    ctx.fillStyle = cssColor("--color-warning", "#ffc53d");
    for (const t of line.doubtful) ctx.fillRect(x(t) - ratio, H - 7 * ratio, 2 * ratio, 4 * ratio);
    // Images posées ou corrigées à la main : un losange en haut.
    ctx.fillStyle = fg;
    for (const t of line.keys) {
      const cx = x(t);
      const s = 3.5 * ratio;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx + s, s);
      ctx.lineTo(cx, 2 * s);
      ctx.lineTo(cx - s, s);
      ctx.closePath();
      ctx.fill();
    }
  }
  // Image affichée : un trait plein sur toute la hauteur.
  ctx.fillStyle = fg;
  ctx.fillRect(Math.round(x(state.time) - ratio), 0, 2 * ratio, H);
}

// ── Clavier ──────────────────────────────────────────────────────────────────────────────────
function editing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement
  );
}

/**
 * ←/→ une image, Maj+←/→ dix, Suppr retire ce qui est choisi, 0 ajuste l'image, Échap ferme
 * l'espace, Espace tenu déplace l'image. Ctrl/Cmd+Z et les autres raccourcis ne sont jamais
 * retenus ici (pas de `preventDefault`) : voir le README pour ce que l'iframe laisse passer.
 */
function setupKeys(): void {
  window.addEventListener("keydown", (e) => {
    if (e.key === " " && !editing(e.target) && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (!spaceDown) {
        spaceDown = true;
        if (!pan) stage.dataset.pan = "ready";
      }
      return;
    }
    const action = keyAction({
      key: e.key,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      editing: editing(e.target),
    });
    if (!action) return;
    e.preventDefault();
    if (action.type === "step") step(action.frames);
    else if (action.type === "remove") activeTool()?.removeSelected?.();
    else if (action.type === "fit") setCamera(null);
    else if (pan) {
      pan = null;
      stage.dataset.pan = spaceDown ? "ready" : "";
    } else if (activeTool()?.cancel?.()) {
      draw();
      drawFrame();
    } else {
      // Une touche frappée dans l'iframe ne remonte jamais à Bobine : l'espace se ferme lui-même.
      void bobine.ui.closePanel(WORKSPACE).catch(() => undefined);
    }
  });
  const release = () => {
    spaceDown = false;
    if (!pan) stage.dataset.pan = "";
  };
  window.addEventListener("keyup", (e) => {
    if (e.key === " ") release();
  });
  window.addEventListener("blur", release);
}

// ── Événements de Bobine ─────────────────────────────────────────────────────────────────────
async function loadProject(project: Project | null): Promise<void> {
  state.project = project;
  await Promise.all(tools.map((t) => t.projectLoaded?.(project)));
}

/** Suit la tête de lecture de Bobine quand elle bouge sur le clip montré. */
function followPlayhead(): void {
  const t = state.target;
  if (!t || t.action === "follow") return;
  const clip = t.video.clip;
  const from = seconds(clip.timeline_start);
  const at = state.selection.playhead;
  if (at >= from && at < from + seconds(clip.duration)) setTime(mediaTimeAt(clip, at));
}

/** Branche l'espace sur ces outils (dans l'ordre) et sur Bobine. */
export async function start(list: PanelTool[]): Promise<void> {
  tools = list;
  root.hidden = false;
  setupCommon();
  for (const t of tools) t.setup();

  bobine.on("theme", (theme) => {
    applyTheme(theme);
    drawFrame();
  });
  bobine.on("selection", (next) => {
    const moved = next.playhead !== state.selection.playhead;
    const picked = next.clips.join("|") !== state.selection.clips.join("|");
    state.selection = next;
    // Un autre clip choisi dans la timeline : l'espace le prend ; désélectionner ne change rien.
    const chosen = picked ? selectionTarget() : null;
    if (chosen) clipId = clipOf(chosen).id;
    update();
    if (moved) followPlayhead();
  });
  bobine.on("project", () => {
    void bobine.project.get().then(async (p) => {
      await loadProject(p);
      update();
    });
  });
  bobine.on("message", (data) => {
    const message = asWorkspaceMessage(data);
    if (message?.type === "focus") {
      const f = message.focus;
      if (f.seq <= lastFocus) return;
      lastFocus = f.seq;
      clipId = f.clip;
      if (f.tool !== "follow") state.tool = f.tool;
      const tool = tools.find((t) => t.id === f.tool);
      tool?.focus?.(f);
      update();
      if (f.time !== null) setTime(f.time);
      tool?.chosen?.();
      draw();
      return;
    }
    if (tools.some((t) => t.onMessage?.(data))) return;
    const status = asPanelMessage(data);
    if (status?.type !== "status") return;
    state.busy = status.busy;
    state.job = status.job;
    draw();
  });

  applyTheme(await bobine.theme.get());
  state.options = optionsFrom(await bobine.settings.get());
  state.canNull = await canCreateNull(bobine);
  for (const t of tools) t.ready?.();
  const [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  state.selection = selection;
  await loadProject(project);
  update();
  // La logique répond par son état (un calcul en cours ?) et ce que l'espace doit montrer.
  await bobine.post({ type: "hello" });
}
