// Coquille de Trackine (panneau `workspace`, posé sur toute la scène de Bobine) : la barre d'outils
// en haut (outils d'édition, suivi comme une barre de lecture, zoom, calcul en cours), les calques
// à gauche, l'image du clip au centre (zoom, déplacement, loupe), la barre de temps dessous
// (numéros d'image, plages des calques, images posées, confiance) et les onglets de paramètres
// en bas (Suivi, Ajuster, Sortie, puis « Appliquer »), le clavier et les événements de Bobine.
// Ce que chaque outil montre et fait est dans son module (`PanelTool`, `tool.ts`) : la coquille ne
// connaît que cette interface. Un calque = le suivi d'un outil sur le clip (`layers.ts`).
import {
  activeSequence,
  applyTheme,
  BobineError,
  bobine,
  type Project,
  type Selection,
  type Theme,
  type Vec2,
} from "@bobine/plugin-sdk";
import { keyOf, keyWords } from "../help";
import { formatNumber, LANG, say, type TextKey } from "../i18n";
import { jobCard } from "../jobCard";
import {
  addableLayers,
  addLayer,
  asSavedLayers,
  LAYER_COLORS,
  type Layer,
  type LayerKind,
  layerId,
  listLayers,
  NO_LAYERS,
  neighbourOf,
  parseLayerId,
  removeLayer,
  type SavedLayers,
  setLayerPrefs,
} from "../layers";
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
  clickZoom,
  EDIT_MODES,
  type EditMode,
  fitCamera,
  keyAction,
  LOUPE,
  lastFrame,
  loupeCenter,
  loupeView,
  MODE_KEYS,
  panBy,
  rulerStep,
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
import {
  EMPTY_STACK,
  merges,
  pushStep,
  redoStep,
  type Step,
  type UndoStack,
  undoStep,
} from "../undo";
import { asWorkspaceMessage, type SummaryItem, WORKSPACE } from "../workspaceMessages";
import { closeHelp, guideOnClip, helpOpen, openHelp, overlayKeydown, setupGuide } from "./guide";
import type { PanelTool, SubLayer } from "./tool";

// ── Outils ───────────────────────────────────────────────────────────────────────────────────
let tools: PanelTool[] = [];

/** L'outil du clip montré : celui du calque choisi pour une vidéo, « Accrocher » pour un texte. */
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

/** Élément témoin : une variable qui en mélange d'autres n'est résolue que posée sur une couleur. */
const probe = document.createElement("i");
probe.hidden = true;
document.body.append(probe);

/** Couleur d'une variable du thème, résolue pour le canvas (le repli ne sert qu'hors de Bobine). */
export function cssColor(name: string, fallback: string): string {
  probe.style.color = `var(${name}, ${fallback})`;
  return getComputedStyle(probe).color || fallback;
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

/** Bouton d'icône : son nom en infobulle et pour les lecteurs d'écran, avec son raccourci. */
function name(el: HTMLElement, text: string, key?: string): void {
  const full = key ? `${text} (${key})` : text;
  el.title = full;
  el.setAttribute("aria-label", text);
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
  /** Outil du calque choisi, pour un clip vidéo. */
  tool: Action;
  /** Outil d'édition de la barre du haut : ce que fait un clic sur l'image. */
  mode: EditMode;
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
  mode: "select",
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

/** Numéro d'image (à partir de 1) d'un instant du média dans la plage du clip. */
function frameNumber(span: Span, t: number): number {
  return Math.round((t - span.start) * span.fps) + 1;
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
const layerList = $<HTMLElement>("layer-list");
const addEl = $<HTMLSelectElement>("add-layer");
const removeEl = $<HTMLButtonElement>("remove-layer");
/** Préréglages : celui du stabilisateur et celui du texte accroché (un par onglet d'outil). */
const PRESET_FIELDS: Partial<Record<Action, HTMLSelectElement>> = {
  stabilize: $<HTMLSelectElement>("preset"),
  follow: $<HTMLSelectElement>("follow-preset"),
};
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

/** Boutons de suivi, rangés comme une barre de lecture ; leur nom est en infobulle. */
const ANALYZE: [string, TextKey, Direction, number | null][] = [
  ["back", "analyzeBack", "backward", null],
  ["back-one", "analyzeBackOne", "backward", 1],
  ["forward-one", "analyzeForwardOne", "forward", 1],
  ["forward", "analyzeForward", "forward", null],
];

const MODE_TEXT: Record<EditMode, TextKey> = {
  select: "modeSelect",
  point: "modePoint",
  surface: "modeSurface",
  exclude: "modeExclude",
  hand: "modeHand",
  zoom: "modeZoom",
};

type Tab = "track" | "adjust" | "output";
const TABS: Tab[] = ["track", "adjust", "output"];
let tab: Tab = "track";

function setupCommon(): void {
  document.documentElement.lang = LANG;
  labels([
    ["fit", "zoomFit"],
    ["layers-title", "layersTitle"],
    ["add-label", "layerAdd"],
    ["tab-track", "tabTrack"],
    ["tab-adjust", "tabAdjust"],
    ["tab-output", "tabOutput"],
    ["preset-label", "fieldPreset"],
    ["follow-preset-label", "fieldPreset"],
  ]);
  $("bar").setAttribute("aria-label", say("toolbar"));
  for (const button of root.querySelectorAll<HTMLButtonElement>("#modes [data-mode]")) {
    const mode = EDIT_MODES.find((m) => m === button.dataset.mode);
    if (!mode) continue;
    name(button, say(MODE_TEXT[mode]), MODE_KEYS[mode].toUpperCase());
    button.addEventListener("click", () => setMode(mode));
  }
  name($("zoom-out"), say("zoomOut"));
  name($("zoom-in"), say("zoomIn"));
  $("fit").title = say("tipFit");
  name($("time-prev"), say("framePrev"), "←");
  name($("time-next"), say("frameNext"), "→");
  name(removeEl, say("layerRemove"));
  name($("stop"), say("analyzeStop"));
  for (const [id, key, direction, steps] of ANALYZE) {
    name($(id), say(key), keyOf({ type: "track", direction, steps }));
    $(id).addEventListener("click", () => analyze(direction, steps));
  }
  $("stop").addEventListener("click", () => {
    if (state.busy) void bobine.post({ type: "cancel" }).catch(() => undefined);
  });
  for (const [action, select] of Object.entries(PRESET_FIELDS)) {
    select?.addEventListener("change", () => {
      const preset = PRESETS[action as Action].find((p) => p.id === select.value);
      if (preset) change(preset.apply(state.options));
    });
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>(".tab")) {
    button.addEventListener("click", () => {
      const next = TABS.find((t) => t === button.dataset.tab);
      if (next) setTab(next);
    });
  }
  $("form").addEventListener("submit", (e) => e.preventDefault());
  setupFormSteps();
  runEl.addEventListener("click", () => {
    if (!state.target || state.busy) return;
    // Une proposition va dans l'historique de Bobine, pas dans celui de l'espace.
    noStep();
    activeTool()?.run();
  });
  $("time-prev").addEventListener("click", () => step(-1));
  $("time-next").addEventListener("click", () => step(1));
  $("fit").addEventListener("click", () => setCamera(null));
  $("zoom-in").addEventListener("click", () => zoomCenter(1.5));
  $("zoom-out").addEventListener("click", () => zoomCenter(1 / 1.5));
  addEl.addEventListener("change", () => {
    const id = addEl.value;
    addEl.value = "";
    if (!id) return;
    recordStep(say("layerAdd"));
    chooseLayer(id);
  });
  removeEl.addEventListener("click", removeLayerAsked);
  // La taille affichée change (scène redimensionnée) : on redessine à la bonne résolution.
  const resize = new ResizeObserver(() => drawFrame());
  resize.observe(stage);
  resize.observe(timebar);
  setupStage();
  setupTimebar();
  setupKeys();
  setupGuide();
}

/** L'outil ne suit que d'un coup jusqu'au bout du clip (`PanelTool.wholeClip`). */
function isWhole(tool: PanelTool): boolean {
  return typeof tool.wholeClip === "function" ? tool.wholeClip() : tool.wholeClip === true;
}

function analyze(direction: Direction, steps: number | null): void {
  const tool = activeTool();
  if (!tool?.analyze || state.busy || layerLocked()) return;
  if (isWhole(tool) && (direction !== "forward" || steps !== null)) return;
  if (tool.canAnalyze && !tool.canAnalyze()) return;
  // Le résultat d'une analyse s'annule d'un bloc ; celle de tout le clip (caméra, plan), pas du tout.
  if (isWhole(tool)) noStep();
  else recordStep(say("stepAnalyze"));
  tool.analyze(direction, steps);
}

/**
 * Les champs des onglets : chaque changement est une étape (une saisie dans un même champ n'en fait
 * qu'une), notée AVANT que l'outil ne le traite (écoute en capture). Un champ `data-local` (choix
 * de sortie, gardé par l'outil seulement) n'en fait pas ; un bouton `data-nostep` lance ce qui ne
 * s'annule pas.
 */
function setupFormSteps(): void {
  const form = $("form");
  const onField = (e: Event) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
    if (el.closest("[data-local]")) return;
    const label = el.closest(".row")?.querySelector(".label")?.textContent ?? say("stepSetting");
    recordStep(label, el.id);
  };
  form.addEventListener("input", onField, { capture: true });
  form.addEventListener("change", onField, { capture: true });
  form.addEventListener(
    "click",
    (e) => {
      const button = e.target instanceof Element ? e.target.closest("button") : null;
      if (!button || button.disabled || button.closest("[data-local]")) return;
      if (button.hasAttribute("data-nostep")) noStep();
      else recordStep(button.textContent ?? say("stepSetting"));
    },
    { capture: true },
  );
}

// ── Outils d'édition ─────────────────────────────────────────────────────────────────────────
/** Outil d'édition : poser un point ou dessiner une surface amène sur le calque qui va avec. */
export function setMode(mode: EditMode): void {
  const t = state.target;
  const onVideo = mode === "point" || mode === "surface" || mode === "exclude";
  if (onVideo && t?.action !== "stabilize") return;
  if (mode === "point" && state.tool !== "track") chooseLayer(layerId("track"));
  if ((mode === "surface" || mode === "exclude") && state.tool !== "surface") {
    chooseLayer(layerId("surface"));
  }
  state.mode = mode;
  draw();
}

function drawModes(): void {
  root.dataset.mode = state.mode;
  const video = state.target?.action === "stabilize";
  for (const button of root.querySelectorAll<HTMLButtonElement>("#modes [data-mode]")) {
    const mode = button.dataset.mode;
    button.setAttribute("aria-pressed", String(mode === state.mode));
    const onVideo = mode === "point" || mode === "surface" || mode === "exclude";
    button.disabled = !state.target || (onVideo && !video);
  }
}

// ── Onglets ──────────────────────────────────────────────────────────────────────────────────
/** Un onglet sert à l'outil s'il y range des champs (« Sortie » sert toujours : « Appliquer »). */
function tabUsable(which: Tab, tool: PanelTool | undefined): boolean {
  if (which === "output" || !tool) return true;
  return root.querySelector(`#pane-${which} .fields[data-action="${tool.id}"]`) !== null;
}

function setTab(next: Tab): void {
  tab = next;
  drawTabs();
}

function drawTabs(): void {
  const tool = activeTool();
  if (!tabUsable(tab, tool)) tab = "track";
  for (const which of TABS) {
    const button = $<HTMLButtonElement>(`tab-${which}`);
    button.setAttribute("aria-selected", String(which === tab));
    button.tabIndex = which === tab ? 0 : -1;
    button.disabled = !tabUsable(which, tool);
    $(`pane-${which}`).hidden = which !== tab;
  }
}

// ── Calques ──────────────────────────────────────────────────────────────────────────────────
/** Suivis du clip tels que la logique les a résumés (`null` : pas encore reçus). */
let summary: SummaryItem[] | null = null;
let saved: SavedLayers = NO_LAYERS;
let layers: Layer[] = [];
/** Calque dont on édite le nom. */
let renaming: string | null = null;
let summaryTimer: ReturnType<typeof setTimeout> | undefined;

const KIND_TOOL: Record<LayerKind, Action> = {
  track: "track",
  surface: "surface",
  mask: "mask",
  camera: "camera",
  stabilize: "stabilize",
};

const storeKey = (clip: string) => `trackine.layers.${state.project?.id ?? ""}.${clip}`;

/** Réglages d'affichage des calques du clip, gardés dans le navigateur (vide s'il refuse). */
function loadSaved(clip: string): SavedLayers {
  try {
    const raw = localStorage.getItem(storeKey(clip));
    return raw ? asSavedLayers(JSON.parse(raw)) : NO_LAYERS;
  } catch {
    return NO_LAYERS;
  }
}

function storeSaved(next: SavedLayers): void {
  saved = next;
  const t = state.target;
  if (t?.action !== "stabilize") return;
  try {
    localStorage.setItem(storeKey(t.video.clip.id), JSON.stringify(next));
  } catch {
    // Stockage refusé (navigation privée) : les réglages valent pour la séance.
  }
}

/** Masques du clip vidéo montré, dans leur ordre. */
function clipMasks(): string[] {
  const t = state.target;
  return t?.action === "stabilize" ? (t.video.clip.props.masks ?? []).map((m) => m.id) : [];
}

/** Calque de l'outil choisi (le masque précis pour l'outil « Masque »). */
function activeLayerId(): string | null {
  const t = state.target;
  if (t?.action !== "stabilize") return null;
  const tool = activeTool();
  if (!tool) return null;
  return tool.layer ? tool.layer() : layerId(state.tool as LayerKind);
}

function activeLayer(): Layer | null {
  const id = activeLayerId();
  return layers.find((l) => l.id === id) ?? null;
}

function layerLocked(): boolean {
  return activeLayer()?.locked === true;
}

/** Couleur d'un calque sur l'image (toujours la variante claire : le lecteur est sombre). */
function viewerColor(color: number): string {
  const name = LAYER_COLORS[color] ?? "blue";
  return cssColor(`--on-viewer-${name}`, "#6ea8fe");
}

/** Couleur d'un calque sur le fond du thème (barre de temps, pastille). */
function themeColor(color: number): string {
  return cssColor(`--layer-${LAYER_COLORS[color] ?? "blue"}`, "#6ea8fe");
}

function layerName(layer: Layer): string {
  if (layer.name) return layer.name;
  if (layer.kind === "mask") return say("maskName", { n: layer.maskIndex });
  return say(LAYER_TEXT[layer.kind]);
}

const LAYER_TEXT: Record<Exclude<LayerKind, "mask">, TextKey> = {
  track: "shortTrack",
  surface: "shortSurface",
  camera: "shortCamera",
  stabilize: "layerStabilize",
};

/** Recalcule la liste (le calque choisi y est toujours, même avant tout suivi). */
function refreshLayers(): void {
  const masks = clipMasks();
  const current = activeLayerId();
  let list = listLayers(saved, summary ?? [], masks);
  if (current && !list.some((l) => l.id === current)) {
    storeSaved(addLayer(saved, current, list));
    list = listLayers(saved, summary ?? [], masks);
  }
  layers = list;
}

/** Demande les suivis du clip à la logique (elle répond par `summary`). */
function askSummary(delay = 0): void {
  clearTimeout(summaryTimer);
  summaryTimer = setTimeout(() => {
    const t = state.target;
    if (t?.action !== "stabilize") return;
    void bobine.post({ type: "summary-get", clip: t.video.clip.id }).catch(() => undefined);
  }, delay);
}

/** Choisit un calque : son outil, et son masque pour un calque de masque. */
function chooseLayer(id: string): void {
  const parsed = parseLayerId(id);
  const t = state.target;
  if (!parsed || t?.action !== "stabilize") return;
  const tool = tools.find((x) => x.id === KIND_TOOL[parsed.kind]);
  if (!tool) return;
  if (parsed.mask) {
    tool.focus?.({ seq: 0, clip: t.video.clip.id, tool: "mask", time: null, mask: parsed.mask });
  }
  storeSaved(addLayer(saved, id, layers));
  const changed = state.tool !== tool.id || parsed.mask !== null;
  state.tool = tool.id;
  // Poser un point ou dessiner une surface n'a de sens que sur leur calque.
  if (
    (state.mode === "point" && tool.id !== "track") ||
    ((state.mode === "surface" || state.mode === "exclude") && tool.id !== "surface")
  ) {
    state.mode = "select";
  }
  if (changed) tool.chosen?.();
  draw();
  drawFrame();
}

function setPrefs(id: string, patch: Parameters<typeof setLayerPrefs>[2]): void {
  recordStep(say("stepLayer"));
  storeSaved(setLayerPrefs(saved, id, patch));
  draw();
  drawFrame();
}

// ── Annuler, refaire ─────────────────────────────────────────────────────────────────────────
/**
 * État local d'une étape : calques, réglages communs, calque choisi. Les suivis eux-mêmes sont
 * gardés par la logique (`src/undo.ts`) : l'espace lui dit seulement quelle étape annuler.
 */
type Local = { saved: SavedLayers; options: Options; layer: string | null };

let undoStack: UndoStack<Local> = EMPTY_STACK;
/** Étape commencée (un glissé sur l'image) : ajoutée à la fin si quelque chose a changé. */
let pending: { step: Step<Local>; touched: boolean } | null = null;
/** Ids d'étape uniques d'un chargement à l'autre de l'espace (la logique, elle, reste). */
const stepPrefix = Math.random().toString(36).slice(2, 8);
let stepCount = 0;
/** Bobine ne sait pas encore annuler pour un panneau (avant la 0.6.6) : dit une fois. */
let bobineHistory = true;

function localState(): Local {
  return { saved, options: state.options, layer: activeLayerId() };
}

function newStep(label: string, key: string | null = null): Step<Local> {
  stepCount += 1;
  return {
    id: `${stepPrefix}:${stepCount}`,
    label,
    key,
    at: Date.now(),
    before: localState(),
    after: null,
  };
}

function markStep(id: string | null): void {
  void bobine.post({ type: "history-step", id }).catch(() => undefined);
}

/** Commence une étape ; elle n'est gardée que si un outil dit avoir changé quelque chose. */
function beginStep(label: string): void {
  pending = { step: newStep(label), touched: false };
  markStep(pending.step.id);
}

/** Un outil vient de changer l'état de l'espace pendant l'étape en cours. */
export function touched(): void {
  if (pending) pending.touched = true;
}

function endStep(): void {
  const p = pending;
  pending = null;
  if (p?.touched) undoStack = pushStep(undoStack, p.step);
}

/**
 * Une étape, juste avant le changement qu'elle couvre. `key` : les changements rapprochés d'un
 * même champ (une saisie) n'en font qu'une.
 */
function recordStep(label: string, key: string | null = null): void {
  if (pending) {
    pending.touched = true;
    return;
  }
  const at = Date.now();
  if (merges(undoStack, key, at)) {
    const top = undoStack.done[undoStack.done.length - 1];
    if (top) markStep(top.id);
    undoStack = pushStep(undoStack, { ...newStep(label, key), at });
    return;
  }
  const step = newStep(label, key);
  markStep(step.id);
  undoStack = pushStep(undoStack, step);
}

/** Ce qui suit ne s'annule pas (analyse de toute la caméra, proposition à Bobine). */
function noStep(): void {
  markStep(null);
}

function restoreLocal(local: Local): void {
  storeSaved(local.saved);
  state.options = local.options;
  if (local.layer && local.layer !== activeLayerId()) chooseLayer(local.layer);
  draw();
  drawFrame();
}

function undo(): void {
  if (state.busy) return;
  endStep();
  const result = undoStep(undoStack, localState());
  if (!result) return void relayHistory("undo");
  undoStack = result.stack;
  void bobine.post({ type: "history", op: "undo", id: result.step.id }).catch(() => undefined);
  restoreLocal(result.step.before);
}

function redo(): void {
  if (state.busy) return;
  endStep();
  const result = redoStep(undoStack, localState());
  if (!result) return void relayHistory("redo");
  undoStack = result.stack;
  void bobine.post({ type: "history", op: "redo", id: result.step.id }).catch(() => undefined);
  if (result.step.after) restoreLocal(result.step.after);
}

/** Rien à annuler ici : l'historique de Bobine (le montage), si cette version le permet. */
async function relayHistory(op: "undo" | "redo"): Promise<void> {
  if (!bobineHistory) return;
  try {
    await (op === "undo" ? bobine.history.undo() : bobine.history.redo());
  } catch (error) {
    if (error instanceof BobineError && error.code === "unknown_method") {
      bobineHistory = false;
      await bobine.ui.notify("info", say("historyNeedsUpdate")).catch(() => undefined);
    } else console.error(error);
  }
}
let confirmTimer: ReturnType<typeof setTimeout> | undefined;

/** « − » : un premier appui demande confirmation, le second supprime le calque et son suivi. */
function removeLayerAsked(): void {
  const layer = activeLayer();
  const t = state.target;
  if (!layer || t?.action !== "stabilize" || state.busy) return;
  if (!removeEl.hasAttribute("data-confirm")) {
    removeEl.setAttribute("data-confirm", "");
    name(removeEl, say("layerRemoveConfirm", { name: layerName(layer) }));
    clearTimeout(confirmTimer);
    confirmTimer = setTimeout(resetRemove, 2500);
    return;
  }
  resetRemove();
  // Annuler remet le calque et son suivi (la logique garde ses données d'avant l'étape).
  recordStep(say("layerRemove"));
  if (layer.kind !== "stabilize") {
    void bobine
      .post({ type: "layer-clear", clip: t.video.clip.id, tool: layer.kind, mask: layer.mask })
      .catch(() => undefined);
  }
  const next = neighbourOf(layers, layer.id);
  storeSaved(removeLayer(saved, layer.id));
  summary = (summary ?? []).filter((i) => layerId(i.tool, i.mask) !== layer.id);
  if (next) chooseLayer(next.id);
  else draw();
}

function resetRemove(): void {
  clearTimeout(confirmTimer);
  removeEl.removeAttribute("data-confirm");
  name(removeEl, say("layerRemove"));
}

/** Plage d'un calque en numéros d'image du clip (« 1–75 »). */
function rangeText(layer: Layer, span: Span): string {
  if (layer.kind === "camera" && layer.status && layer.status !== "solved") {
    return say(layer.status === "failed" ? "stateFailed" : "stateRotation");
  }
  if (!layer.range) return "";
  const from = frameNumber(span, layer.range.from);
  const to = frameNumber(span, layer.range.to);
  return from === to ? String(from) : `${from}–${to}`;
}

function iconButton(paths: string, label: string, pressed: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tb lb";
  button.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${paths}</svg>`;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(pressed));
  button.tabIndex = -1;
  return button;
}

const EYE =
  '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><path d="M8 6.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6z"/>';
const EYE_OFF =
  '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8zM2.5 13.5l11-11"/>';
const LOCK = '<path d="M4 7.5h8v6H4zM5.75 7.5V5.25a2.25 2.25 0 0 1 4.5 0V7.5"/>';
const UNLOCK = '<path d="M4 7.5h8v6H4zM5.75 7.5V5.25a2.25 2.25 0 0 1 4.4-.7"/>';

/** Champ du nom en cours d'édition : gardé d'un dessin à l'autre (la saisie ne se perd pas). */
let renameInput: HTMLInputElement | null = null;

function renameField(layer: Layer, label: string): HTMLInputElement {
  if (renameInput?.dataset.layer === layer.id) return renameInput;
  const input = document.createElement("input");
  input.className = "layer-name-input";
  input.dataset.layer = layer.id;
  input.value = label;
  input.setAttribute("aria-label", say("layerRename"));
  const commit = (keep: boolean) => {
    if (renameInput !== input) return;
    renameInput = null;
    renaming = null;
    const fallback = layerName({ ...layer, name: null });
    if (keep) setPrefs(layer.id, { name: input.value === fallback ? "" : input.value });
    else draw();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    // La ligne du calque ne doit pas voir cette touche (Entrée y rouvrirait le champ).
    e.preventDefault();
    e.stopPropagation();
    commit(e.key === "Enter");
  });
  input.addEventListener("blur", () => {
    // Retiré du document par un nouveau dessin : ce n'est pas une fin de saisie.
    if (input.isConnected) commit(true);
  });
  input.dataset.fresh = "1";
  renameInput = input;
  return input;
}

function layerRow(layer: Layer, active: boolean, span: Span): HTMLDivElement {
  const li = document.createElement("div");
  li.className = "layer";
  li.role = "option";
  li.tabIndex = active ? 0 : -1;
  li.setAttribute("aria-selected", String(active));
  li.style.setProperty("--swatch", `var(--layer-${LAYER_COLORS[layer.color] ?? "blue"})`);
  if (!layer.visible) li.dataset.hidden = "";
  const swatch = document.createElement("button");
  swatch.type = "button";
  swatch.className = "swatch";
  swatch.tabIndex = -1;
  name(swatch, say("layerColor"));
  swatch.addEventListener("click", (e) => {
    e.stopPropagation();
    setPrefs(layer.id, { color: (layer.color + 1) % LAYER_COLORS.length });
  });
  const label = layerName(layer);
  let nameEl: HTMLElement;
  if (renaming === layer.id) {
    nameEl = renameField(layer, label);
  } else {
    nameEl = document.createElement("span");
    nameEl.className = "layer-name";
    nameEl.textContent = label;
    nameEl.title = say("layerRenameTip");
    nameEl.addEventListener("dblclick", () => {
      renaming = layer.id;
      draw();
    });
  }
  const range = document.createElement("span");
  range.className = "layer-range";
  range.textContent = rangeText(layer, span);
  // Une surface « douteuse » est portée par la prédiction (cachée), pas mal mesurée : dit à part.
  if (layer.kind === "surface" && layer.doubtful > 0) {
    range.title = say("stateCarried", { count: layer.doubtful });
  } else if (layer.doubtful > 0 || layer.status === "failed" || layer.status === "rotation_only") {
    range.dataset.tone = "warn";
    if (layer.doubtful > 0) range.title = say("stateDoubtful", { count: layer.doubtful });
  }
  const eye = iconButton(
    layer.visible ? EYE : EYE_OFF,
    say(layer.visible ? "layerHide" : "layerShow"),
    layer.visible,
  );
  eye.addEventListener("click", (e) => {
    e.stopPropagation();
    setPrefs(layer.id, { hidden: layer.visible });
  });
  const lock = iconButton(
    layer.locked ? LOCK : UNLOCK,
    say(layer.locked ? "layerUnlock" : "layerLock"),
    layer.locked,
  );
  lock.addEventListener("click", (e) => {
    e.stopPropagation();
    setPrefs(layer.id, { locked: !layer.locked });
  });
  li.append(swatch, nameEl, range, eye, lock);
  li.addEventListener("click", () => {
    if (!active) chooseLayer(layer.id);
  });
  li.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !renaming) {
      e.preventDefault();
      renaming = layer.id;
      draw();
    }
  });
  return li;
}

const REMOVE = '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>';

/** Ligne d'un calque enfant (zone exclue) : en retrait, sa couleur en creux, « Retirer ». */
function subRow(sub: SubLayer, parent: Layer): HTMLDivElement {
  const li = document.createElement("div");
  li.className = "layer sub";
  li.role = "option";
  li.tabIndex = -1;
  li.setAttribute("aria-selected", String(sub.selected));
  li.style.setProperty("--swatch", `var(--layer-${LAYER_COLORS[parent.color] ?? "blue"})`);
  if (!parent.visible) li.dataset.hidden = "";
  const swatch = document.createElement("span");
  swatch.className = "swatch";
  const label = document.createElement("span");
  label.className = "layer-name";
  label.textContent = sub.name;
  const remove = iconButton(REMOVE, say("excludeRemove"), false);
  remove.disabled = parent.locked || state.busy;
  remove.addEventListener("click", (e) => {
    e.stopPropagation();
    recordStep(say("excludeRemove"));
    sub.remove();
  });
  li.append(swatch, label, document.createElement("span"), document.createElement("span"), remove);
  li.addEventListener("click", () => sub.select());
  return li;
}

/** Ligne unique d'un texte posé sur la vidéo : « Accrocher le texte ». */
function textRow(): HTMLDivElement {
  const li = document.createElement("div");
  li.className = "layer";
  li.role = "option";
  li.setAttribute("aria-selected", "true");
  li.style.setProperty("--swatch", "var(--layer-blue)");
  const swatch = document.createElement("span");
  swatch.className = "swatch";
  const label = document.createElement("span");
  label.className = "layer-name";
  label.textContent = say("shortFollow");
  li.append(swatch, label);
  return li;
}

function drawLayers(): void {
  const t = state.target;
  const span = spanOf(t);
  const video = t?.action === "stabilize";
  refreshLayers();
  const current = activeLayerId();
  if (!t || !span) layerList.replaceChildren();
  else if (!video) layerList.replaceChildren(textRow());
  else {
    const subs = activeTool()?.subLayers?.() ?? [];
    layerList.replaceChildren(
      ...layers.flatMap((l) => {
        const row = layerRow(l, l.id === current, span);
        return l.id === current ? [row, ...subs.map((s) => subRow(s, l))] : [row];
      }),
    );
  }
  // Rien de posé ni de suivi sur ce clip : une ligne dit par où commencer (touches de la table).
  const hint = $<HTMLElement>("layers-empty");
  const blank =
    video && summary !== null && layers.every((l) => !l.range && l.points === 0 && !l.analysed);
  hint.hidden = !blank;
  if (blank) hint.textContent = say("layersEmpty", keyWords());
  const addable = video ? addableLayers(layers, clipMasks()) : [];
  const masks = clipMasks();
  fillSelect(addEl, [
    ["", say("layerAdd")],
    ...addable.map((id): [string, string] => {
      const parsed = parseLayerId(id);
      if (parsed?.kind === "mask") {
        return [id, say("maskName", { n: masks.indexOf(parsed.mask ?? "") + 1 })];
      }
      return [id, say(LAYER_TEXT[(parsed?.kind ?? "track") as Exclude<LayerKind, "mask">])];
    }),
  ]);
  const first = addEl.options[0];
  if (first) {
    first.disabled = true;
    first.hidden = true;
  }
  addEl.value = "";
  addEl.disabled = addable.length === 0 || state.busy;
  addEl.closest(".add")?.toggleAttribute("hidden", !video);
  removeEl.hidden = !video;
  removeEl.disabled = !activeLayer() || state.busy;
  // Un nouveau dessin a déplacé le champ du nom : il garde le clavier.
  if (renameInput?.isConnected && document.activeElement !== renameInput) {
    renameInput.focus();
    // Tout juste ouvert : le nom est sélectionné, prêt à être remplacé.
    if (renameInput.dataset.fresh) renameInput.select();
    delete renameInput.dataset.fresh;
  }
  if (current && layerLocked()) root.dataset.locked = "";
  else delete root.dataset.locked;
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
      renaming = null;
      renameInput = null;
      // Les étapes valent pour un clip : un autre clip repart d'une pile vide.
      undoStack = EMPTY_STACK;
      pending = null;
      summary = null;
      saved = found.action === "stabilize" ? loadSaved(found.video.clip.id) : NO_LAYERS;
      state.time = startTime(found, span);
      if (found.action !== "stabilize" && state.mode !== "hand" && state.mode !== "zoom") {
        state.mode = "select";
      }
      for (const t of tools) t.clipChanged?.();
      askSummary();
    } else {
      // Le clip a pu être rogné : l'instant reste dans sa plage.
      state.time = clampTime(span, state.time);
    }
  }
  draw();
  drawFrame();
  // La première fois, l'accueil se pose sur un vrai clip vidéo (pas sur un espace vide).
  if (state.target?.action === "stabilize") guideOnClip();
}

export function draw(): void {
  drawJob(state.job);
  drawModes();
  drawLayers();
  drawTabs();
  const t = state.target;
  const tool = activeTool();
  const can =
    Boolean(t && tool?.analyze) && !state.busy && !layerLocked() && (tool?.canAnalyze?.() ?? true);
  for (const [id, , direction, steps] of ANALYZE) {
    const whole = direction === "forward" && steps === null;
    $<HTMLButtonElement>(id).disabled = !can || (tool !== undefined && isWhole(tool) && !whole);
  }
  $<HTMLButtonElement>("stop").disabled = !state.busy;
  for (const id of ["zoom-out", "zoom-in", "fit"]) $<HTMLButtonElement>(id).disabled = !t;
  $("zoom-level").hidden = !t;
  if (!t || !tool) return;
  root.dataset.action = tool.id;
  const presets = PRESET_FIELDS[tool.id];
  if (tool.presets && presets) {
    fillSelect(presets, [
      ["custom", say("presetCustom")],
      ...PRESETS[tool.id].map((p): [string, string] => [p.id, say(PRESET_TEXT[p.id])]),
    ]);
    presets.value = presetOf(tool.id, state.options);
  }
  // Barre de temps : un texte reste à son début.
  $("time").hidden = t.action === "follow";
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
  const n = frameNumber(span, state.time);
  const total = frameNumber(span, lastFrame(span));
  now.textContent = String(n);
  now.title = say("frameOf", { n, total });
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
  if (shown) drawPicture(ctx, shown, view, source);
  // Ce que montre le calque choisi, à sa couleur ; rien s'il est caché.
  const layer = activeLayer();
  if (layer && !layer.visible) return;
  const color = viewerColor(layer?.color ?? 0);
  const tool = activeTool();
  tool?.drawFrame?.(ctx, view, color, ratio);
  if (shown && pointer && tool?.dragging?.()) drawLoupe(ctx, view, source, pointer, color, ratio);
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

// ── Pointeur sur l'image : déplacer (main, Espace ou bouton du milieu), zoomer (outil, molette) ──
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
      if (!state.target) return;
      const left = e.button === 0;
      if (left && state.mode === "zoom") {
        e.preventDefault();
        e.stopPropagation();
        const source = sourceSize();
        if (!source) return;
        const size = { width: canvas.width, height: canvas.height };
        const factor = clickZoom(e.altKey);
        setCamera(zoomAt(camera ?? fitCamera(source), size, source, canvasPoint(e), factor));
        return;
      }
      const panning = e.button === 1 || (left && (spaceDown || state.mode === "hand"));
      if (!panning) {
        // Calque verrouillé ou caché : l'image ne se modifie pas.
        const layer = activeLayer();
        if (left && layer && (layer.locked || !layer.visible)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        // Un geste sur l'image (poser, glisser) est une étape, gardée s'il a changé quelque chose.
        if (left) beginStep(say("stepImage"));
        return;
      }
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
  // Fin du geste, après les outils (ils ont dit s'ils ont changé quelque chose).
  window.addEventListener("pointerup", () => endStep());
  window.addEventListener("pointercancel", () => endStep());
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
/** Mesures de la barre de temps (pixels CSS) : numéros, une ligne par calque, confiance. */
const RULER = 18;
const LANE = 10;
const CURVE = 40;
/** Marge de chaque côté : la première et la dernière image restent saisissables et visibles. */
const PAD = 8;

function setupTimebar(): void {
  let scrubbing = false;
  const at = (e: PointerEvent) => {
    const span = spanOf(state.target);
    if (!span) return;
    const rect = timebar.getBoundingClientRect();
    setTime(xToTime(span, e.clientX - rect.left - PAD, rect.width - 2 * PAD));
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
  const span = spanOf(state.target);
  const lanes = state.target?.action === "stabilize" ? layers.filter((l) => l.visible) : [];
  // Hauteur d'après le nombre de calques : la barre grandit d'une ligne par calque visible.
  const height = RULER + Math.max(1, lanes.length) * LANE + 6 + CURVE + 4;
  if (timebar.style.height !== `${height}px`) timebar.style.height = `${height}px`;
  const ctx = sized(timebar);
  if (!ctx) return;
  const W = timebar.width;
  const H = timebar.height;
  ctx.clearRect(0, 0, W, H);
  if (!span) return;
  const r = window.devicePixelRatio || 1;
  const fg = cssColor("--color-fg", "#eee");
  const muted = cssColor("--color-fg-muted", "#999");
  const line = cssColor("--line", "#333");
  const pad = PAD * r;
  const x = (t: number) => pad + timeToX(span, t, W - 2 * pad);
  const frames = frameNumber(span, lastFrame(span));
  const frameW = timeToX(span, span.start + 1 / span.fps, W - 2 * pad);

  // Numéros d'image : un trait par image quand elles sont assez larges, un numéro tous les `step`.
  const stepN = rulerStep(frames, W / r, 44);
  ctx.fillStyle = line;
  ctx.fillRect(0, RULER * r - r, W, r);
  ctx.font = `${10 * r}px "Bobine UI", sans-serif`;
  ctx.textBaseline = "top";
  for (let n = 1; n <= frames; n++) {
    const t = span.start + (n - 1) / span.fps;
    const px = Math.round(x(t));
    const major = n === 1 || n % stepN === 0;
    if (!major && frameW < 4 * r) continue;
    ctx.fillStyle = major ? muted : line;
    ctx.fillRect(px, (major ? RULER - 7 : RULER - 4) * r, r, (major ? 6 : 3) * r);
    const label = String(n);
    if (major && px + 3 * r + ctx.measureText(label).width < W)
      ctx.fillText(label, px + 3 * r, 2 * r);
  }

  // Une ligne par calque visible : sa plage suivie, à sa couleur ; le calque choisi en plein.
  const current = activeLayerId();
  const tool = activeTool();
  const timeline = tool?.timeline?.() ?? null;
  lanes.forEach((layer, i) => {
    const top = (RULER + 3 + i * LANE) * r;
    const color = themeColor(layer.color);
    const active = layer.id === current;
    // Images portées par la prédiction : à part, en trait creux (rien n'y a été mesuré).
    const carried = active && timeline ? (timeline.carried ?? []) : [];
    const measured = (timeline?.tracked ?? []).filter(
      (t) => !carried.some((c) => Math.abs(c - t) < 1e-6),
    );
    const ranges =
      active && timeline ? trackedRanges(measured, span.fps) : layer.range ? [layer.range] : [];
    // Calque choisi : un trait plein de 4 px ; les autres, 2 px.
    const thick = (active ? 4 : 2) * r;
    ctx.fillStyle = color;
    for (const range of ranges) {
      const w = Math.max(frameW, x(range.to) - x(range.from) + frameW);
      ctx.fillRect(x(range.from), top + 4 * r - thick / 2, w, thick);
    }
    if (carried.length > 0) {
      ctx.strokeStyle = color;
      ctx.lineWidth = r;
      for (const range of trackedRanges(carried, span.fps)) {
        const w = Math.max(frameW, x(range.to) - x(range.from) + frameW);
        ctx.strokeRect(
          Math.round(x(range.from)) + 0.5 * r,
          Math.round(top + 4 * r - thick / 2) + 0.5 * r,
          Math.max(r, Math.round(w) - r),
          thick - r,
        );
      }
    }
    ctx.globalAlpha = 1;
    if (active && timeline) {
      // Images posées ou corrigées à la main : un losange sur la ligne du calque.
      ctx.fillStyle = fg;
      for (const t of timeline.keys) {
        const cx = x(t);
        const s = 3.5 * r;
        const cy = top + 4 * r;
        ctx.beginPath();
        ctx.moveTo(cx, cy - s);
        ctx.lineTo(cx + s, cy);
        ctx.lineTo(cx, cy + s);
        ctx.lineTo(cx - s, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  });

  // Confiance du calque choisi : sa courbe à sa couleur, les autres points en discret, le seuil.
  const curveTop = (RULER + Math.max(1, lanes.length) * LANE + 6) * r;
  const curveBottom = curveTop + CURVE * r;
  ctx.fillStyle = line;
  ctx.fillRect(0, curveTop - 3 * r, W, r);
  const layer = activeLayer();
  if (timeline && layer?.visible !== false) {
    const color = layer ? themeColor(layer.color) : fg;
    const y = (c: number) => curveTop + 2 * r + (1 - c) * (CURVE - 4) * r;
    if (timeline.threshold !== undefined) {
      ctx.strokeStyle = muted;
      ctx.lineWidth = r;
      ctx.setLineDash([3 * r, 3 * r]);
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y(timeline.threshold)) + 0.5 * r);
      ctx.lineTo(W, Math.round(y(timeline.threshold)) + 0.5 * r);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const curves = [...timeline.curves].sort((a, b) => Number(a.strong) - Number(b.strong));
    for (const curve of curves) {
      ctx.strokeStyle = curve.strong ? color : muted;
      ctx.globalAlpha = curve.strong ? 1 : 0.6;
      ctx.lineWidth = r;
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
    ctx.globalAlpha = 1;
    ctx.fillStyle = cssColor("--warn", "#e5b53d");
    for (const t of timeline.doubtful) {
      ctx.fillRect(x(t), curveBottom - 3 * r, Math.max(r, frameW), 3 * r);
    }
    // Portées par la prédiction : un trait discret, ce n'est pas une mesure douteuse.
    ctx.fillStyle = muted;
    for (const t of timeline.carried ?? []) {
      ctx.fillRect(x(t), curveBottom - r, Math.max(r, frameW), r);
    }
  }

  // Image affichée : un trait sur toute la hauteur, une tête sur les numéros.
  const px = Math.round(x(state.time));
  ctx.fillStyle = fg;
  ctx.fillRect(px, 0, r, H);
  ctx.beginPath();
  ctx.moveTo(px - 4 * r, 0);
  ctx.lineTo(px + 5 * r, 0);
  ctx.lineTo(px + 0.5 * r, 5 * r);
  ctx.closePath();
  ctx.fill();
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
 * ←/→ une image, Maj+←/→ dix, Suppr retire ce qui est choisi, 0 ajuste l'image, Échap abandonne
 * puis ferme l'espace, Espace tenu déplace l'image, V A S H Z choisissent l'outil d'édition,
 * T et G suivent (voir `keyAction`). Ctrl/Cmd+Z et les autres raccourcis ne sont jamais retenus
 * ici (pas de `preventDefault`) : voir le README pour ce que l'iframe laisse passer.
 */
function setupKeys(): void {
  window.addEventListener("keydown", (e) => {
    // L'accueil et l'aide d'abord : Échap y ferme l'accueil ou l'aide, jamais l'espace.
    if (overlayKeydown(e)) return;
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
      editing: editing(e.target) || renaming !== null,
    });
    if (!action) return;
    e.preventDefault();
    if (action.type === "step") step(action.frames);
    else if (action.type === "mode") setMode(action.mode);
    else if (action.type === "track") analyze(action.direction, action.steps);
    else if (action.type === "undo") undo();
    else if (action.type === "redo") redo();
    else if (action.type === "help") {
      if (helpOpen()) closeHelp();
      else openHelp();
    } else if (action.type === "remove") {
      if (layerLocked()) return;
      beginStep(say("stepRemove"));
      activeTool()?.removeSelected?.();
      endStep();
    } else if (action.type === "fit") setCamera(null);
    else if (pan) {
      pan = null;
      stage.dataset.pan = spaceDown ? "ready" : "";
    } else if (removeEl.hasAttribute("data-confirm")) {
      resetRemove();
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

function setTheme(theme: Theme): void {
  applyTheme(theme);
  document.documentElement.dataset.mode = theme.mode;
  drawFrame();
}

/** Branche l'espace sur ces outils (dans l'ordre) et sur Bobine. */
export async function start(list: PanelTool[]): Promise<void> {
  tools = list;
  root.hidden = false;
  setupCommon();
  for (const t of tools) t.setup();

  bobine.on("theme", setTheme);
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
      askSummary(200);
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
    if (message?.type === "summary") {
      const t = state.target;
      if (t?.action === "stabilize" && message.clip === t.video.clip.id) {
        summary = message.items;
        draw();
        drawFrame();
      }
      return;
    }
    // Un suivi a changé (vue renvoyée par la logique) : les plages des calques suivent.
    if (tools.some((t) => t.onMessage?.(data))) {
      askSummary(500);
      return;
    }
    const status = asPanelMessage(data);
    if (status?.type !== "status") return;
    const ended = state.busy && !status.busy;
    state.busy = status.busy;
    state.job = status.job;
    if (ended) askSummary();
    draw();
  });

  setTheme(await bobine.theme.get());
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
