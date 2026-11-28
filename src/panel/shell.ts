// Coquille du panneau de Trackine (onglet de la bibliothèque) : le clip SÉLECTIONNÉ, son image, le
// choix de l'outil, le préréglage, le bouton principal, la carte « En cours » (progression et
// Annuler, même sans clip sélectionné) et les événements de Bobine. Ce que chaque outil montre et
// fait est dans son module (`PanelTool`, `tool.ts`) : la coquille ne connaît que cette interface.
import {
  activeSequence,
  applyTheme,
  bobine,
  type Project,
  type Selection,
  type Vec2,
} from "@bobine/plugin-sdk";
import { formatDuration, formatNumber, LANG, say, type TextKey } from "../i18n";
import { fileName, fpsOf, mediaTimeAt, seconds } from "../model";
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
  remaining,
} from "../options";
import { fitView, toSource, type View } from "../panelGeometry";
import { panelTarget, type Target } from "../target";
import type { PanelTool } from "./tool";

// ── Outils ───────────────────────────────────────────────────────────────────────────────────
let tools: PanelTool[] = [];

/** Les outils inscrits (dans l'ordre de `src/panel.ts`). */
export const allTools = (): readonly PanelTool[] => tools;

/** L'outil du clip montré : le choix de l'utilisateur pour une vidéo, « Accrocher » pour un texte. */
export function activeTool(): PanelTool | undefined {
  const t = state.target;
  if (!t) return undefined;
  return tools.find((tool) => tool.id === actionOf(t));
}

// ── Aides ────────────────────────────────────────────────────────────────────────────────────
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $<HTMLElement>("panel");
document.documentElement.lang = LANG;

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
} = {
  project: null,
  selection: { clips: [], playhead: 0 },
  target: null,
  options: optionsFrom({}),
  tool: "stabilize",
  busy: false,
  job: null,
  canNull: false,
  frameView: null,
};

export function clipOf(t: Target) {
  return t.action === "stabilize" ? t.video.clip : t.text.clip;
}

/** Ce que fait le panneau pour ce clip. */
export function actionOf(t: Target): Action {
  return t.action === "follow" ? "follow" : state.tool;
}

export function change(next: Options): void {
  state.options = next;
  draw();
}

// ── Textes fixes et champs communs ───────────────────────────────────────────────────────────
const toolEl = $<HTMLSelectElement>("tool");
const presetEl = $<HTMLSelectElement>("preset");
export const runEl = $<HTMLButtonElement>("run");
export const canvas = $<HTMLCanvasElement>("thumb");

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

function setupCommon(): void {
  labels([
    ["tool-label", "fieldTool"],
    ["preset-label", "fieldPreset"],
    ["job-title", "jobTitle"],
    ["job-cancel", "jobCancel"],
  ]);
  fillSelect(
    toolEl,
    tools.flatMap((t): [string, string][] => (t.choice ? [[t.id, say(t.choice)]] : [])),
  );
  toolEl.addEventListener("change", () => {
    const chosen = tools.find((t) => t.choice && t.id === toolEl.value);
    state.tool = chosen?.id ?? state.tool;
    chosen?.chosen?.();
    draw();
    drawFrame();
  });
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
  jobCancel.addEventListener("click", () => {
    if (!state.job || state.job.cancelling) return;
    state.job = { ...state.job, cancelling: true };
    drawJob();
    void bobine.post({ type: "cancel" }).catch(() => undefined);
  });
  // La taille affichée change (panneau redimensionné) : on redessine à la bonne résolution.
  new ResizeObserver(repaint).observe(canvas);
}

function repaint(): void {
  drawFrame();
  for (const t of tools) t.repaint?.();
}

// ── Clip montré ──────────────────────────────────────────────────────────────────────────────
function update(): void {
  const { project, selection } = state;
  const sequence = activeSequence(project);
  const found = project && sequence ? panelTarget(project, sequence, selection.clips) : null;
  const note = $<HTMLElement>("note");
  if (!found || "reason" in found) {
    state.target = null;
    panel.dataset.state = "empty";
    note.textContent = say(found?.reason ?? "panelEmpty");
    canvas.classList.remove("shown");
    thumb = null;
    lastThumb = "";
  } else {
    const previous = state.target;
    const changed = !previous || clipOf(previous).id !== clipOf(found).id;
    state.target = found;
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
      for (const t of tools) t.clipChanged?.();
    }
    scheduleThumb();
  }
  draw();
}

export function draw(): void {
  drawJob();
  const t = state.target;
  if (!t) return;
  const tool = activeTool();
  if (!tool) return;
  panel.dataset.action = tool.id;
  $("tool-row").hidden = t.action === "follow";
  toolEl.value = state.tool;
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
  tool.draw();
}

// ── Image du clip ────────────────────────────────────────────────────────────────────────────
let lastThumb = "";
let thumbTimer: ReturnType<typeof setTimeout> | undefined;
/** Vignette reçue (dans un canvas hors écran) et l'instant du média qu'elle montre. */
let thumb: { image: HTMLCanvasElement; time: number } | null = null;

/** Instant du média affiché : sous la tête de lecture, ou au début du texte (au dixième). */
export function thumbTime(t: Target): number {
  const at =
    t.action === "stabilize" ? state.selection.playhead : seconds(t.text.clip.timeline_start);
  // Un dixième de seconde près : le cache de vignettes de Bobine travaille au même pas.
  return Math.round(mediaTimeAt(t.video.clip, at) * 10) / 10;
}

/** Image demandée après 200 ms de calme : sous la tête de lecture, ou au début du texte. */
function scheduleThumb(): void {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(() => void loadThumb(), 200);
}

async function loadThumb(): Promise<void> {
  const t = state.target;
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

/** Dessine la vignette, puis ce que l'outil actif y ajoute (zone d'un texte, points de suivi…). */
export function drawFrame(): void {
  const t = state.target;
  const ctx = sized(canvas);
  if (!ctx || !t) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!thumb) return;
  const source = { width: t.media.info.width, height: t.media.info.height };
  const view = fitView(canvas, source);
  state.frameView = view;
  ctx.drawImage(thumb.image, view.ox, view.oy, source.width * view.k, source.height * view.k);
  const accent = cssColor("--color-accent-solid", "#e5484d");
  activeTool()?.drawFrame?.(ctx, view, accent, window.devicePixelRatio || 1);
}

/** Pointeur → pixels de la source (`null` tant que l'image n'est pas dessinée). */
export function pointerSource(e: PointerEvent): Vec2 | null {
  if (!state.frameView) return null;
  const rect = canvas.getBoundingClientRect();
  const ratio = canvas.width / (rect.width || 1);
  return toSource(state.frameView, {
    x: (e.clientX - rect.left) * ratio,
    y: (e.clientY - rect.top) * ratio,
  });
}

// ── Calcul en cours ──────────────────────────────────────────────────────────────────────────
const jobEl = $<HTMLElement>("job");
const jobBar = $<HTMLElement>("job-bar");
const jobCancel = $<HTMLButtonElement>("job-cancel");
let jobTimer: ReturnType<typeof setInterval> | undefined;

/** Carte du calcul en cours, même sans clip sélectionné ; le temps restant suit chaque seconde. */
function drawJob(): void {
  const job = state.job;
  jobEl.hidden = job === null;
  clearInterval(jobTimer);
  if (!job) return;
  jobTimer = setInterval(drawJob, 1000);
  const title = tools.find((t) => t.id === job.action)?.jobTitle;
  const name = $<HTMLElement>("job-name");
  name.textContent = `${title ? say(title) : ""} · ${job.name}`;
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

// ── Événements de Bobine ─────────────────────────────────────────────────────────────────────
async function loadProject(project: Project | null): Promise<void> {
  state.project = project;
  await Promise.all(tools.map((t) => t.projectLoaded?.(project)));
}

/** Branche le panneau sur ces outils (dans l'ordre) et sur Bobine. */
export async function start(list: PanelTool[]): Promise<void> {
  tools = list;
  setupCommon();
  for (const t of tools) t.setup();

  bobine.on("theme", (theme) => {
    applyTheme(theme);
    repaint();
  });
  bobine.on("selection", (next) => {
    state.selection = next;
    update();
    drawFrame();
  });
  bobine.on("project", () => {
    void bobine.project.get().then(async (p) => {
      await loadProject(p);
      lastThumb = "";
      update();
    });
  });
  bobine.on("message", (data) => {
    if (tools.some((t) => t.onMessage?.(data))) return;
    const message = asPanelMessage(data);
    if (message?.type !== "status") return;
    state.busy = message.busy;
    state.job = message.job;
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
  // La logique répond par son état (un calcul en cours ?).
  await bobine.post({ type: "hello" });
}
