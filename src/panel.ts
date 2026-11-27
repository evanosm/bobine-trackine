// Panneau de Trackine (onglet de la bibliothèque) : le clip SÉLECTIONNÉ, son image (avec la zone
// suivie pour un texte), un préréglage et les réglages de ce qu'on peut en faire. Un clip vidéo
// se stabilise, un texte s'accroche à la vidéo dessous : les réglages de l'autre action n'existent
// pas. « Stabiliser » envoie le calcul à la logique (`bobine.post`), qui le mène même si le
// panneau se ferme ; la carte « En cours » le suit et l'annule, même sans clip sélectionné.
import {
  activeSequence,
  applyTheme,
  bobine,
  type Project,
  type Selection,
} from "@bobine/plugin-sdk";
import { regionUnderText, textSize } from "./follow";
import { formatDuration, formatNumber, LANG, say, type TextKey } from "./i18n";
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
import { panelTarget, type Target } from "./target";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $<HTMLElement>("panel");
document.documentElement.lang = LANG;

// ── Textes fixes ─────────────────────────────────────────────────────────────────────────────
const LABELS: [string, TextKey][] = [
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
];
for (const [id, key] of LABELS) $(id).textContent = say(key);
// L'aide tient dans une infobulle, jamais sous le champ.
const TIPS: [string, TextKey][] = [
  ["camera-label", "tipCamera"],
  ["smoothing-label", "tipSmoothing"],
  ["crop-label", "tipCrop"],
];
for (const [id, key] of TIPS) $(id).title = say(key);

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
  select.replaceChildren(
    ...items.map(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      return option;
    }),
  );
}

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
fillSelect(cameraEl, [
  ["smooth", say("cameraSmooth")],
  ["locked", say("cameraLocked")],
]);
/** Sorties d'un suivi que cette version de Bobine sait faire (l'objet nul dès la 0.5). */
let outputs: Output[] = outputsFor(false);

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
let busy = false;
let job: Job | null = null;

function clipOf(t: Target) {
  return t.action === "stabilize" ? t.video.clip : t.text.clip;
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
    lastThumb = "";
  } else {
    const changed = !target || clipOf(target).id !== clipOf(found).id;
    target = found;
    panel.dataset.state = "clip";
    panel.dataset.action = found.action;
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
    if (changed) window.scrollTo(0, 0);
    scheduleThumb();
  }
  draw();
}

// ── Image du clip ────────────────────────────────────────────────────────────────────────────
let lastThumb = "";
let thumbTimer: ReturnType<typeof setTimeout> | undefined;

/** Image demandée après 200 ms de calme : sous la tête de lecture, ou au début du texte. */
function scheduleThumb(): void {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(() => void loadThumb(), 200);
}

async function loadThumb(): Promise<void> {
  const t = target;
  const sequence = activeSequence(project);
  if (!t || !sequence) return;
  const at = t.action === "stabilize" ? selection.playhead : seconds(t.text.clip.timeline_start);
  // Un dixième de seconde près : le cache de vignettes de Bobine travaille au même pas.
  const time = Math.round(mediaTimeAt(t.video.clip, at) * 10) / 10;
  const key = `${t.media.id}@${time}:${clipOf(t).id}`;
  if (key === lastThumb) return;
  lastThumb = key;
  try {
    const thumb = await bobine.media.thumbnail({ media: t.media.id, time, height: 256 });
    if (key !== lastThumb) return;
    const bytes = Uint8ClampedArray.from(atob(thumb.rgba_base64), (c) => c.charCodeAt(0));
    canvas.width = thumb.width;
    canvas.height = thumb.height;
    const ctx = canvas.getContext("2d");
    ctx?.putImageData(new ImageData(bytes, thumb.width, thumb.height), 0, 0);
    // Texte : la zone qu'il recouvre, celle qui sera suivie.
    if (ctx && t.action === "follow" && t.text.clip.source.type === "text") {
      const { text, style } = t.text.clip.source;
      const source = { width: t.media.info.width, height: t.media.info.height };
      const r = regionUnderText(
        sequence,
        t.text.clip,
        textSize(text, style),
        t.video.clip,
        source,
        {
          width: thumb.width,
          height: thumb.height,
        },
      );
      const accent = getComputedStyle(document.documentElement)
        .getPropertyValue("--color-accent-solid")
        .trim();
      ctx.strokeStyle = accent || "#e5484d";
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
    canvas.classList.add("shown");
  } catch {
    // Pas d'image (média absent, analyse en cours) : le cadre reste vide.
    canvas.classList.remove("shown");
  }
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
  const action = t.action;
  if (presetsOf !== action) {
    presetsOf = action;
    fillSelect(presetEl, [
      ["custom", say("presetCustom")],
      ...PRESETS[action].map((p): [string, string] => [p.id, say(PRESET_TEXT[p.id])]),
    ]);
  }
  const o = options;
  presetEl.value = presetOf(action, o);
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
  runEl.textContent = say(action === "stabilize" ? "runStabilize" : "runFollow");
  runEl.disabled = busy;
}

function change(next: Options): void {
  options = next;
  draw();
}

// ── Champs ───────────────────────────────────────────────────────────────────────────────────
presetEl.addEventListener("change", () => {
  const preset = target ? PRESETS[target.action].find((p) => p.id === presetEl.value) : undefined;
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
  set: (o: Options, value: number) => Options,
): void {
  const tidy = (v: number) => Math.min(max, Math.max(min, Math.round(v)));
  input.addEventListener("input", () => {
    const value = input.valueAsNumber;
    if (Number.isFinite(value) && value >= min && value <= max) change(set(options, value));
  });
  input.addEventListener("change", () => {
    const value = input.valueAsNumber;
    if (Number.isFinite(value)) options = set(options, tidy(value));
    input.blur();
    draw();
  });
}
numeric(smoothingEl, 0, 100, (o, v) => ({ ...o, smoothing: v }));
numeric(maxCropEl, MIN_CROP, MAX_CROP, (o, v) => ({ ...o, maxCrop: v }));
$("form").addEventListener("submit", (e) => e.preventDefault());

runEl.addEventListener("click", () => {
  if (!target || busy) return;
  void bobine.post({ type: "run", clip: clipOf(target).id, options }).catch(() => undefined);
});

// ── Calcul en cours ──────────────────────────────────────────────────────────────────────────
const jobEl = $<HTMLElement>("job");
const jobBar = $<HTMLElement>("job-bar");
const jobCancel = $<HTMLButtonElement>("job-cancel");
let jobTimer: ReturnType<typeof setInterval> | undefined;

/** Carte du calcul en cours, même sans clip sélectionné ; le temps restant suit chaque seconde. */
function drawJob(): void {
  jobEl.hidden = job === null;
  clearInterval(jobTimer);
  if (!job) return;
  jobTimer = setInterval(drawJob, 1000);
  const name = $<HTMLElement>("job-name");
  name.textContent = `${say(job.action === "stabilize" ? "runStabilize" : "runFollow")} · ${job.name}`;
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
bobine.on("theme", (theme) => applyTheme(theme));
bobine.on("selection", (next) => {
  selection = next;
  update();
});
bobine.on("project", () => {
  void bobine.project.get().then((p) => {
    project = p;
    lastThumb = "";
    update();
  });
});
bobine.on("message", (data) => {
  const message = asPanelMessage(data);
  if (message?.type !== "status") return;
  busy = message.busy;
  job = message.job;
  draw();
});

async function init(): Promise<void> {
  applyTheme(await bobine.theme.get());
  options = optionsFrom(await bobine.settings.get());
  setOutputs(outputsFor(await canCreateNull(bobine)));
  if (!outputs.includes(options.output)) options = { ...options, output: "clip" };
  [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  update();
  // La logique répond par son état (un calcul en cours ?).
  await bobine.post({ type: "hello" });
}

void init();
