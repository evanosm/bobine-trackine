// Logique de Trackine : tourne dans l'iframe isolée du plugin. Bobine décode les images
// (`media.frames`), le programme natif calcule (`native.call`), le plugin propose des images clés
// (`project.propose`) que l'utilisateur applique ou annule.
// Les calculs partent des commandes (réglages de « Mes extensions ») ou du panneau (message `run`
// pour le clip qu'il montre) : c'est toujours la logique qui calcule, le panneau peut se fermer.
import {
  activeSequence,
  BobineError,
  bobine,
  flicks,
  LIMITS,
  type PluginCommand,
  type Sequence,
} from "@bobine/plugin-sdk";
import {
  pinTrajectory,
  regionUnderText,
  type TrackResult,
  textSize,
  trackedPath,
  trustedPoses,
} from "./follow";
import { formatNumber, say, type TextKey } from "./i18n";
import { fileName, fitOf, fpsOf, seconds } from "./model";
import { createNull } from "./nullObject";
import {
  type Action,
  asPanelMessage,
  followOf,
  type Job,
  type Options,
  optionsFrom,
  stabilizeParams,
} from "./options";
import { analysisFps, type StabilizeResult, stabilizeTrajectory } from "./stabilize";
import { commandTarget, panelTarget, type Target } from "./target";
import { applyToClip, type NullRequest, nullRequest } from "./trajectory";

/** Délai d'un calcul natif : 10 minutes, le plafond de Bobine. */
const NATIVE = { timeout: LIMITS.nativeMaxTimeout };
/**
 * Images analysées au plus : un lot de Bobine pèse 512 Mo au plus (130 Ko par image de 480 px
 * pour stabiliser, 230 Ko de 640 px pour suivre). Au-delà, la cadence d'analyse baisse.
 */
const MAX_FRAMES: Record<Action, number> = { stabilize: 3000, follow: 2000 };

/** Ce qu'un calcul propose : une étape d'historique, et les messages avant et après. */
type Proposal = {
  label: string;
  commands: PluginCommand[];
  /** Sortie « Objet nul » : créée par Bobine à la place des commandes. */
  nullRequest?: NullRequest;
  done: string;
  before?: string;
};

/** Le calcul a été annulé entre deux étapes (pas d'erreur à montrer). */
class Cancelled extends Error {}

// ── Un calcul à la fois ; les panneaux le montrent (carte « En cours ») et peuvent l'annuler ──
let busy = false;
let current: Job | null = null;
let signal = { cancelled: false };
let lastPost = 0;

/** Envoie l'état aux panneaux ; la progression au plus 4 fois par seconde. */
function publish(force = true): void {
  const now = Date.now();
  if (!force && now - lastPost < 250) return;
  lastPost = now;
  void bobine.post({ type: "status", busy, job: current }).catch(() => undefined);
}

function setBusy(value: boolean, job: Job | null = null): void {
  busy = value;
  current = job;
  publish();
}

bobine.on("progress", ({ value }) => {
  if (!current || value === null) return;
  current = { ...current, progress: value };
  publish(false);
});

/** Le calcul natif commence : la progression part de 0 (la lecture des images ne compte pas). */
function computing(): void {
  if (signal.cancelled) throw new Cancelled();
  if (current) current = { ...current, progress: 0, started: Date.now() };
  publish();
}

/** Bouton Annuler d'un panneau : le calcul natif s'arrête tout de suite, le reste à l'étape suivante. */
async function cancel(): Promise<void> {
  if (!busy || !current || signal.cancelled) return;
  signal.cancelled = true;
  current = { ...current, cancelling: true };
  publish();
  await bobine.native.stop().catch(() => undefined);
}

/** Codes d'erreur connus (Bobine ou programme natif) → message clair ; les autres sont nommés. */
const KNOWN: Record<string, TextKey> = {
  not_ready: "notReady",
  unknown_method: "nullNeedsUpdate",
  busy: "busy",
  decode_failed: "decodeFailed",
  too_uniform: "tooUniform",
  bad_region: "badRegion",
};

async function explain(error: unknown): Promise<void> {
  const code = error instanceof BobineError ? error.code : null;
  const known = code ? KNOWN[code] : undefined;
  if (known) return bobine.ui.notify("info", say(known));
  console.error(error);
  await bobine.ui.notify("error", say("failed", { code: code ?? String(error).slice(0, 80) }));
}

// ── Stabiliser ───────────────────────────────────────────────────────────────────────────────
async function stabilize(
  target: Extract<Target, { action: "stabilize" }>,
  options: Options,
  sequence: Sequence,
): Promise<Proposal> {
  const { clip } = target.video;
  const source = { width: target.media.info.width, height: target.media.info.height };
  const frames = await bobine.media.frames({
    clip: clip.id,
    width: 480,
    height: 480,
    format: "gray",
    fps: analysisFps(seconds(clip.duration), fpsOf(sequence.fps), MAX_FRAMES.stabilize),
  });
  computing();
  const result = await bobine.native.call<StabilizeResult>(
    "stabilize",
    { frames: frames.header, ...stabilizeParams(options) },
    NATIVE,
  );
  const path = stabilizeTrajectory(clip, result, source, fitOf(sequence, source));
  let done = !options.crop
    ? say("noCrop")
    : result.zoom_capped
      ? say("edgesLeft")
      : say("stabilized", { zoom: Math.round(result.zoom * 100) });
  if (result.unreliable > 0) done += say("unreliable", { count: result.unreliable });
  return { label: say("stabilizeLabel"), commands: applyToClip(clip.id, path), done };
}

// ── Accrocher ────────────────────────────────────────────────────────────────────────────────
async function follow(
  target: Extract<Target, { action: "follow" }>,
  options: Options,
  sequence: Sequence,
): Promise<Proposal | null> {
  const text = target.text.clip;
  const video = target.video.clip;
  if (text.source.type !== "text") return null;
  const source = { width: target.media.info.width, height: target.media.info.height };
  // Durée suivie : celle du texte, dans les limites du clip vidéo (secondes depuis son début).
  const from = seconds(text.timeline_start - video.timeline_start);
  const to = Math.min(
    seconds(text.timeline_start + text.duration - video.timeline_start),
    seconds(video.duration),
  );
  const frames = await bobine.media.frames({
    clip: video.id,
    from,
    to,
    width: 640,
    height: 640,
    format: "gray",
    fps: analysisFps(to - from, fpsOf(sequence.fps), MAX_FRAMES.follow),
  });
  computing();
  const box = textSize(text.source.text, text.source.style);
  const rect = regionUnderText(sequence, text, box, video, source, frames);
  const result = await bobine.native.call<TrackResult>(
    "track_region",
    { frames: frames.header, rect, scale: options.scale || options.rotation },
    NATIVE,
  );
  const { poses, stopped } = trustedPoses(result);
  if (poses.length < 2) {
    await bobine.ui.notify("info", say("lostAtStart"));
    return null;
  }
  const path = trackedPath(sequence, text, video, source, result, poses);
  const last = poses[poses.length - 1];
  const before =
    stopped && last ? say("followStopped", { at: formatNumber(last.t - from) }) : undefined;
  const hidden = (result.gaps ?? []).length > 0;
  const done = stopped ? "" : hidden ? say("followedHidden") : say("followed");
  const label = say("followLabel");
  if (options.output === "null") {
    // Sortie « Objet nul » : le nul porte la trajectoire du point suivi (rotation et taille si
    // on les suit), le texte lui est lié et garde son image à son début.
    const follow = followOf(options);
    const carried = {
      position: path.position,
      ...(follow.rotation ? { rotation: path.rotation } : {}),
      ...(follow.scale ? { scale: path.scale } : {}),
    };
    const request = nullRequest(label, carried, text.timeline_start, text.duration, [text.id]);
    if (!request) return null;
    return { label, commands: [], nullRequest: request, done: done && say("nulled"), before };
  }
  // Sortie « Le texte » : il reçoit lui-même la trajectoire.
  const commands = applyToClip(text.id, pinTrajectory(text, path, followOf(options)));
  return { label, commands, done, before };
}

// ── Lancer ───────────────────────────────────────────────────────────────────────────────────
function nameOf(target: Target): string {
  if (target.action === "stabilize") {
    return fileName(target.media.path) || target.video.clip.id;
  }
  const source = target.text.clip.source;
  const line = source.type === "text" ? (source.text.split("\n")[0] ?? "") : "";
  return line.trim().slice(0, 60) || target.text.clip.id;
}

async function run(target: Target, options: Options, sequence: Sequence): Promise<void> {
  if (busy) return bobine.ui.notify("info", say("busy"));
  signal = { cancelled: false };
  const clip = target.action === "stabilize" ? target.video.clip : target.text.clip;
  setBusy(true, {
    clip: clip.id,
    name: nameOf(target),
    action: target.action,
    progress: null,
    started: Date.now(),
    cancelling: false,
  });
  try {
    const proposal =
      target.action === "stabilize"
        ? await stabilize(target, options, sequence)
        : await follow(target, options, sequence);
    // Le calcul est fini : un autre peut partir pendant que la proposition attend une réponse.
    setBusy(false);
    if (!proposal || (proposal.commands.length === 0 && !proposal.nullRequest)) return;
    // Dit tout de suite où le suivi s'arrête : la proposition attend la réponse de l'utilisateur.
    if (proposal.before) await bobine.ui.notify("info", proposal.before);
    const { applied } = proposal.nullRequest
      ? await createNull(bobine, proposal.nullRequest)
      : await bobine.project.propose({ label: proposal.label, commands: proposal.commands });
    if (applied && proposal.done) await bobine.ui.notify("ok", proposal.done);
  } catch (error) {
    // Annulé : le programme natif a été arrêté (`stopped`) ou le calcul s'est arrêté à une étape.
    if (signal.cancelled || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else await explain(error);
  } finally {
    if (busy) setBusy(false);
  }
}

/** Projet, séquence active et sélection, ou `null` sans projet ouvert. */
async function context() {
  const [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  const sequence = activeSequence(project);
  if (!project || !sequence) return null;
  return { project, sequence, selection };
}

for (const action of ["stabilize", "follow"] as const) {
  bobine.command(action, async () => {
    const ctx = await context();
    if (!ctx) return;
    const { project, sequence, selection } = ctx;
    const playhead = flicks(selection.playhead);
    const target = commandTarget(action, project, sequence, selection.clips, playhead);
    if ("reason" in target) return bobine.ui.notify("info", say(target.reason));
    await run(target, optionsFrom(await bobine.settings.get()), sequence);
  });
}

bobine.on("message", (data) => {
  const message = asPanelMessage(data);
  if (message?.type === "hello") publish();
  if (message?.type === "cancel") void cancel();
  if (message?.type !== "run") return;
  void (async () => {
    const ctx = await context();
    if (!ctx) return;
    const target = panelTarget(ctx.project, ctx.sequence, [message.clip]);
    if ("reason" in target) return bobine.ui.notify("info", say(target.reason));
    await run(target, message.options, ctx.sequence);
  })().catch((error: unknown) => console.error(error));
});
