// Lanceur de Trackine (onglet de la bibliothèque) : il ne suit rien lui-même. Il montre le clip
// sélectionné, dit que le suivi se fait dans l'espace de suivi et l'ouvre, liste les suivis déjà
// faits sur ce clip (chacun rouvre l'espace sur lui) et garde la carte « En cours » visible même
// quand l'espace est fermé.
import {
  activeSequence,
  applyTheme,
  bobine,
  type Project,
  type Selection,
} from "@bobine/plugin-sdk";
import { formatNumber, LANG, say, type TextKey } from "./i18n";
import { jobCard } from "./jobCard";
import { fileName, fpsOf, seconds, speedRate } from "./model";
import { asPanelMessage, type Job } from "./options";
import { panelTarget, type Target } from "./target";
import {
  asWorkspaceMessage,
  type KeptTool,
  type SummaryItem,
  WORKSPACE,
} from "./workspaceMessages";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const root = $<HTMLElement>("launcher");
const openEl = $<HTMLButtonElement>("lc-open");
const listEl = $<HTMLElement>("lc-list");
const drawJob = jobCard($<HTMLElement>("lc-job"));

const state: {
  project: Project | null;
  selection: Selection;
  target: Target | null;
  job: Job | null;
  /** Suivis du clip montré, tels que la logique les a résumés (`null` : pas encore reçus). */
  items: SummaryItem[] | null;
  /** L'espace de suivi est ouvert sur la scène. */
  open: boolean;
} = {
  project: null,
  selection: { clips: [], playhead: 0 },
  target: null,
  job: null,
  items: null,
  open: false,
};

const TOOL_NAME: Record<KeptTool, TextKey> = {
  track: "shortTrack",
  mask: "shortMask",
  surface: "shortSurface",
  camera: "shortCamera",
};

const clipOf = (t: Target) => (t.action === "stabilize" ? t.video.clip : t.text.clip);

/** Demande à la logique les suivis du clip montré (elle répond par `summary`). */
function askSummary(): void {
  const t = state.target;
  if (t?.action !== "stabilize") return;
  void bobine.post({ type: "summary-get", clip: t.video.clip.id }).catch(() => undefined);
}

function update(): void {
  const sequence = activeSequence(state.project);
  const found =
    state.project && sequence ? panelTarget(state.project, sequence, state.selection.clips) : null;
  const previous = state.target ? clipOf(state.target).id : null;
  if (!found || "reason" in found) {
    state.target = null;
    root.dataset.state = "empty";
    $("lc-note").textContent = say(found?.reason ?? "panelEmpty");
  } else {
    state.target = found;
    root.dataset.state = found.action === "follow" ? "text" : "clip";
    $("lc-note").textContent = "";
    const file = fileName(found.media.path) || found.video.clip.id;
    if (found.action === "stabilize") {
      $("lc-name").textContent = file;
      $("lc-meta").textContent = say("clipMeta", {
        size: `${found.media.info.width} × ${found.media.info.height}`,
        fps: formatNumber(fpsOf(found.media.info.fps), 2),
        duration: formatNumber(seconds(found.video.clip.duration)),
      });
    } else {
      const source = found.text.clip.source;
      $("lc-name").textContent = source.type === "text" ? (source.text.split("\n")[0] ?? "") : "";
      $("lc-meta").textContent = say("textMeta", { name: file });
    }
    $("lc-name").title = $("lc-name").textContent ?? "";
  }
  const now = state.target ? clipOf(state.target).id : null;
  if (now !== previous) {
    state.items = null;
    askSummary();
  }
  draw();
}

/** Secondes du clip (depuis son début) pour un instant du média. */
function clipSeconds(t: number): string {
  const clip = state.target?.video.clip;
  if (!clip) return "";
  const rate = Math.abs(speedRate(clip) || 1);
  return formatNumber(Math.max(0, (t - seconds(clip.source_in)) / rate));
}

/** Où en est un suivi, en mots, et sa couleur (`ok`, `warn`, `bad`, `idle`). */
function stateOf(item: SummaryItem): { text: string; tone: string } {
  if (item.tool === "camera") {
    if (item.status === "solved") return { text: say("stateSolved"), tone: "ok" };
    if (item.status === "rotation_only") return { text: say("stateRotation"), tone: "warn" };
    return { text: say("stateFailed"), tone: "bad" };
  }
  if (item.analysed === 0) return { text: say("stateToAnalyse"), tone: "idle" };
  if (item.doubtful > 0) {
    return { text: say("stateDoubtful", { count: item.doubtful }), tone: "warn" };
  }
  return { text: say("stateTracked"), tone: "ok" };
}

function titleOf(item: SummaryItem): string {
  if (item.tool === "mask") return say("maskName", { n: item.maskIndex });
  if (item.tool === "track") {
    const count = item.points === 1 ? say("pointsOne") : say("pointsCount", { count: item.points });
    return `${say("shortTrack")} · ${count}`;
  }
  return say(TOOL_NAME[item.tool]);
}

function drawList(): void {
  const items = state.items ?? [];
  $("lc-tracks").hidden = state.target?.action !== "stabilize";
  $("lc-none").hidden = state.items === null || items.length > 0;
  listEl.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "track";
      const status = stateOf(item);
      button.dataset.tone = status.tone;
      const name = document.createElement("span");
      name.className = "track-name";
      name.textContent = titleOf(item);
      const range = document.createElement("span");
      range.className = "track-range";
      range.textContent =
        item.analysed > 0 || item.tool === "camera"
          ? say("rangeOf", { from: clipSeconds(item.from), to: clipSeconds(item.to) })
          : say("rangeAt", { at: clipSeconds(item.from) });
      const tone = document.createElement("span");
      tone.className = "track-state";
      tone.textContent = status.text;
      button.append(name, tone, range);
      button.title = say("openOn", { name: titleOf(item) });
      button.addEventListener("click", () => {
        const t = state.target;
        if (t?.action !== "stabilize") return;
        void bobine
          .post({
            type: "open",
            clip: t.video.clip.id,
            tool: item.tool,
            time: item.from,
            mask: item.mask,
          })
          .catch(() => undefined);
      });
      li.append(button);
      return li;
    }),
  );
}

function draw(): void {
  drawJob(state.job);
  $("lc-lead").textContent = say(
    state.open
      ? "launcherLeadOpen"
      : state.target?.action === "follow"
        ? "launcherLeadText"
        : "launcherLead",
  );
  drawList();
}

function open(): void {
  const t = state.target;
  if (!t) {
    void bobine.ui.openPanel(WORKSPACE).catch(() => undefined);
    return;
  }
  // Sur le dernier outil utilisé pour ce clip s'il y en a un, sinon les points.
  const tool = t.action === "follow" ? "follow" : (state.items?.[0]?.tool ?? "track");
  void bobine
    .post({ type: "open", clip: clipOf(t).id, tool, time: null, mask: null })
    .catch(() => undefined);
}

/** Branche le lanceur sur Bobine. */
export async function startLauncher(): Promise<void> {
  document.documentElement.lang = LANG;
  root.hidden = false;
  openEl.textContent = say("openWorkspace");
  $("lc-tracks-title").textContent = say("tracksTitle");
  $("lc-none").textContent = say("tracksNone");
  openEl.addEventListener("click", open);

  bobine.on("theme", (theme) => applyTheme(theme));
  bobine.on("selection", (next) => {
    state.selection = next;
    update();
  });
  bobine.on("project", () => {
    void bobine.project.get().then((p) => {
      state.project = p;
      update();
      askSummary();
    });
  });
  bobine.on("panel", ({ id, open: shown }) => {
    if (id !== WORKSPACE) return;
    state.open = shown;
    // L'espace se ferme : ce qu'on y a fait apparaît dans la liste.
    if (!shown) askSummary();
    draw();
  });
  bobine.on("message", (data) => {
    const summary = asWorkspaceMessage(data);
    if (summary?.type === "summary") {
      const t = state.target;
      if (t?.action === "stabilize" && summary.clip === t.video.clip.id) {
        state.items = summary.items;
        drawList();
      }
      return;
    }
    const message = asPanelMessage(data);
    if (message?.type !== "status") return;
    const ended = state.job !== null && message.job === null;
    state.job = message.job;
    if (ended) askSummary();
    draw();
  });

  applyTheme(await bobine.theme.get());
  const [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  state.project = project;
  state.selection = selection;
  update();
  await bobine.post({ type: "hello" });
}
