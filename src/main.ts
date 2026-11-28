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
  type NullRequest,
  type PluginCommand,
  type Sequence,
} from "@bobine/plugin-sdk";
import { cornerPinCommands, cornerPinSupported } from "./cornerPin";
import {
  pinTrajectory,
  regionUnderText,
  type TrackResult,
  textSize,
  trackedPath,
  trustedPoses,
} from "./follow";
import { formatNumber, say, type TextKey } from "./i18n";
import { bobineEngines, scriptUrl } from "./manifest";
import {
  type Found,
  fileName,
  findClip,
  fitOf,
  fpsOf,
  isVideoMedia,
  type Media,
  mediaOf,
  mediaTimeAt,
  seconds,
} from "./model";
import {
  type Action,
  asPanelMessage,
  followOf,
  type Job,
  type Options,
  optionsFrom,
  stabilizeParams,
} from "./options";
import { nullRequests, stabilizeByPoints, transformCommands } from "./pointOutputs";
import {
  asTrackData,
  emptyTrack,
  hasSamplesAfter,
  mergeAnalysis,
  newPoint,
  type PointsResult,
  setPosition,
  startingPoints,
  stoppedPoints,
  type TrackData,
  trackKey,
  viewOf,
  withShapes,
  workerOptions,
} from "./points";
import { analysisFps, type StabilizeResult, stabilizeTrajectory } from "./stabilize";
import { commandTarget, panelTarget, type Reason, type Target } from "./target";
import {
  asTrackMessage,
  type Direction,
  type TrackMessage,
  type TrackOutput,
} from "./trackMessages";
import { lotRange, snapTime, trackPlan } from "./trackPlan";
import { applyToClip, nullRequest } from "./trajectory";

/** Délai d'un calcul natif : 10 minutes, le plafond de Bobine. */
const NATIVE = { timeout: LIMITS.nativeMaxTimeout };

/**
 * Appels au programme natif, un après l'autre : Bobine n'en mène qu'un à la fois par plugin
 * (`busy`), et un suivi se garde pendant qu'un autre s'ouvre.
 */
let nativeChain: Promise<unknown> = Promise.resolve();
function native<T>(method: string, params: unknown): Promise<T> {
  const next = nativeChain.then(() => bobine.native.call<T>(method, params, NATIVE));
  nativeChain = next.catch(() => undefined);
  return next;
}

/** Plage `engines.bobine` du manifeste (lue une fois) : dit si l'effet `corner_pin` existe. */
const engines = bobineEngines(scriptUrl());
/**
 * Images analysées au plus : un lot de Bobine pèse 512 Mo au plus (130 Ko par image de 480 px
 * pour stabiliser, 230 Ko de 640 px pour suivre). Au-delà, la cadence d'analyse baisse.
 */
const MAX_FRAMES: Record<Exclude<Action, "track">, number> = { stabilize: 3000, follow: 2000 };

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
  const result = await native<StabilizeResult>("stabilize", {
    frames: frames.header,
    ...stabilizeParams(options),
  });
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
  const result = await native<TrackResult>("track_region", {
    frames: frames.header,
    rect,
    scale: options.scale || options.rotation,
  });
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
      ? await bobine.project.createNull(proposal.nullRequest)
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

type Context = NonNullable<Awaited<ReturnType<typeof context>>>;

// ── Suivre (points) ──────────────────────────────────────────────────────────────────────────
// Le suivi d'un clip vit ici (une session par clip) et se garde dans le dossier de travail du
// programme natif (`track_save`) ; le panneau le montre (message `track`) et le change.

type Session = { key: string; data: TrackData; saving?: ReturnType<typeof setTimeout> };
const sessions = new Map<string, Session>();

/** Le clip vidéo `id`, son média et son suivi (relu si besoin), ou pourquoi c'est impossible. */
async function sessionFor(
  ctx: Context,
  id: string,
): Promise<{ session: Session; video: Found; media: Media } | { reason: Reason }> {
  const found = findClip(ctx.sequence, id);
  if (!found || !isVideoMedia(ctx.sequence, found)) return { reason: "noVideo" };
  const media = mediaOf(ctx.project, found.clip);
  if (!media) return { reason: "notReady" };
  if (media.info.kind !== "video") return { reason: "still" };
  const key = trackKey(found.clip.id, {
    path: media.path,
    fingerprint: media.fingerprint,
    width: media.info.width,
    height: media.info.height,
    duration: media.info.duration,
  });
  const known = sessions.get(found.clip.id);
  if (known?.key === key) return { session: known, video: found, media };
  const source = { width: media.info.width, height: media.info.height };
  let data = emptyTrack(found.clip.id, media.id, source);
  try {
    const kept = asTrackData(await native<unknown>("track_load", { key }));
    if (kept && kept.clip === found.clip.id) data = kept;
  } catch (error) {
    console.error(error);
  }
  const session: Session = { key, data };
  sessions.set(found.clip.id, session);
  return { session, video: found, media };
}

/** Suivi gardé tel quel, nombres arrondis (un message natif pèse 1 Mo au plus). */
function compact(data: TrackData): TrackData {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return {
    ...data,
    points: data.points.map((p) => ({
      ...p,
      samples: p.samples.map((s) => ({ ...s, x: r(s.x), y: r(s.y), c: r(s.c) })),
    })),
  };
}

/** Garde le suivi un peu après le dernier changement (un glissé en envoie plusieurs). */
function save(session: Session): void {
  clearTimeout(session.saving);
  session.saving = setTimeout(() => {
    const data = compact(session.data);
    if (JSON.stringify(data).length > LIMITS.nativeParamsBytes - 4096) {
      console.warn("Trackine : suivi trop long pour être gardé");
      return;
    }
    native("track_save", { key: session.key, data }).catch((e: unknown) => console.error(e));
  }, 400);
}

function show(session: Session): void {
  void bobine.post({ type: "track", view: viewOf(session.data) }).catch(() => undefined);
}

function change(session: Session, data: TrackData): void {
  session.data = data;
  save(session);
  show(session);
}

/** Images du média par seconde (30 si inconnu) et la tolérance d'un instant : une demi-image. */
function mediaRate(media: Media): { fps: number; tolerance: number } {
  const fps = fpsOf(media.info.fps) || 30;
  return { fps, tolerance: 0.5 / fps };
}

/** Plage du média montrée par le clip (secondes). */
function clipRange(video: Found): { start: number; end: number } {
  const rate = video.clip.props.speed?.rate ?? 1;
  const start = seconds(video.clip.source_in);
  return { start, end: start + seconds(video.clip.duration) * Math.abs(rate || 1) };
}

/** Le point à afficher dans les messages : son numéro (« 2 » pour `p2`). */
const pointNumber = (id: string) => id.replace(/^p/, "");

/** Analyse les points depuis l'image `from` (instant du média), dans un sens. */
async function trackRun(
  ctx: Context,
  clipId: string,
  direction: Direction,
  steps: number | null,
  from: number,
): Promise<void> {
  if (busy) return bobine.ui.notify("info", say("busy"));
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return bobine.ui.notify("info", say(found.reason));
  const { session, video, media } = found;
  const { fps: mediaFps, tolerance } = mediaRate(media);
  const range = clipRange(video);
  const start = snapTime(Math.min(Math.max(from, range.start), range.end), mediaFps);
  if (startingPoints(session.data.points, start, 1, tolerance).length === 0) {
    return bobine.ui.notify("info", say("noPointHere"));
  }
  const length = steps ?? (direction === "forward" ? range.end - start : start - range.start);
  const plan = trackPlan(session.data.source, length, Math.min(mediaFps, 30));
  const lot = lotRange(direction, steps, start, range, plan.fps);
  if (!lot) return bobine.ui.notify("info", say("nothingToTrack"));
  signal = { cancelled: false };
  setBusy(true, {
    clip: clipId,
    name: fileName(media.path) || clipId,
    action: "track",
    progress: null,
    started: Date.now(),
    cancelling: false,
  });
  try {
    const frames = await bobine.media.frames({
      media: media.id,
      from: Math.max(0, lot.from),
      to: lot.to,
      width: plan.box,
      height: plan.box,
      format: "gray",
      fps: plan.fps,
    });
    computing();
    const scale = frames.width / session.data.source.width;
    const points = startingPoints(session.data.points, start, scale, tolerance);
    const result = await native<PointsResult>("track_points", {
      frames: frames.header,
      direction,
      points,
      options: workerOptions(session.data.options),
    });
    setBusy(false);
    const ids = points.map((p) => p.id);
    const merged = mergeAnalysis(
      session.data.points,
      ids,
      result,
      { from: result.start, to: direction === "forward" ? lot.to : lot.from },
      scale,
      tolerance,
    );
    change(session, { ...session.data, points: merged });
    const stopped = stoppedPoints(ids, result);
    const first = stopped[0];
    if (first) {
      const at = Math.max(0, first.at - range.start);
      await bobine.ui.notify(
        "info",
        say("pointStopped", { point: pointNumber(first.id), at: formatNumber(at) }),
      );
    } else if (steps === null) {
      await bobine.ui.notify("ok", say("tracked"));
    }
  } catch (error) {
    if (signal.cancelled || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else if (error instanceof BobineError && error.code === "bad_region") {
      await bobine.ui.notify("info", say("pointOutside"));
    } else if (error instanceof BobineError && error.code === "too_uniform") {
      await bobine.ui.notify("info", say("pointUniform"));
    } else await explain(error);
  } finally {
    if (busy) setBusy(false);
  }
}

/** Commande « Suivre » sur un clip vidéo : reprend l'analyse, ou pose un premier point. */
async function trackCommand(ctx: Context, video: Found): Promise<void> {
  const found = await sessionFor(ctx, video.clip.id);
  if ("reason" in found) return bobine.ui.notify("info", say(found.reason));
  const { session, media } = found;
  const { fps } = mediaRate(media);
  const at = snapTime(mediaTimeAt(video.clip, ctx.selection.playhead), fps);
  if (session.data.points.length === 0) {
    const { width, height } = session.data.source;
    const first = newPoint("p1", { x: width / 2, y: height / 2 }, at, session.data.source);
    change(session, { ...session.data, points: [first] });
    return bobine.ui.notify("info", say("pointPlaced"));
  }
  await trackRun(ctx, video.clip.id, "forward", null, at);
}

/** Applique un suivi : une proposition (ou des objets nuls), annulable. */
async function trackApply(ctx: Context, clipId: string, output: TrackOutput): Promise<void> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return bobine.ui.notify("info", say(found.reason));
  const { session, video, media } = found;
  const { tolerance } = mediaRate(media);
  const { sequence, project } = ctx;
  const source = session.data.source;
  const points = session.data.points.filter((p) => p.samples.length > 1);
  if (points.length === 0) return bobine.ui.notify("info", say("nothingToApply"));
  const label = say("trackLabel");
  const targetOf = (id: string) => findClip(sequence, id)?.clip ?? null;
  let commands: PluginCommand[] = [];
  if (output.kind === "stabilize") {
    commands = stabilizeByPoints(sequence, video.clip, source, points, tolerance);
  } else if (output.kind === "transform") {
    const target = targetOf(output.target);
    if (!target) return bobine.ui.notify("info", say("noTarget"));
    commands = transformCommands(sequence, video.clip, source, points, target, output, tolerance);
  } else if (output.kind === "raw") {
    const requests = nullRequests(
      (id) => say("pointNull", { point: pointNumber(id) }),
      sequence,
      video.clip,
      source,
      points,
      tolerance,
    );
    if (requests.length === 0) return bobine.ui.notify("info", say("nothingToApply"));
    for (const request of requests) {
      const { applied } = await bobine.project.createNull(request);
      if (!applied) return;
    }
    return bobine.ui.notify("ok", say("nullsMade", { count: requests.length }));
  } else {
    const target = findClip(sequence, output.target);
    const size = target ? mediaOf(project, target.clip) : null;
    if (!target || !size) return bobine.ui.notify("info", say("noTarget"));
    if (!cornerPinSupported(await engines, project)) {
      return bobine.ui.notify("info", say("cornersNeedUpdate"));
    }
    const pin = cornerPinCommands(
      sequence,
      video.clip,
      source,
      points,
      target.clip,
      { width: size.info.width, height: size.info.height },
      tolerance,
    );
    if (pin.length === 0) return bobine.ui.notify("info", say("nothingToApply"));
    // Commandes de Bobine 0.6.4 que le SDK 0.4.0 ne type pas : envoyées par l'appel brut.
    const { applied } = (await bobine.call("project.propose", { label, commands: pin })) as {
      applied: boolean;
    };
    if (applied) await bobine.ui.notify("ok", say("cornersDone"));
    return;
  }
  if (commands.length === 0) return bobine.ui.notify("info", say("nothingToApply"));
  const { applied } = await bobine.project.propose({ label, commands });
  if (applied) await bobine.ui.notify("ok", say("trackApplied"));
}

/** Messages du panneau pour le suivi de points. */
async function onTrackMessage(message: TrackMessage): Promise<void> {
  if (message.type === "track") return;
  const ctx = await context();
  if (!ctx) return;
  if (message.type === "track-run") {
    return trackRun(ctx, message.clip, message.direction, message.steps, message.from);
  }
  if (message.type === "track-apply") return trackApply(ctx, message.clip, message.output);
  const found = await sessionFor(ctx, message.clip);
  if ("reason" in found) return;
  const { session, media } = found;
  if (message.type === "track-open") return show(session);
  if (message.type === "track-shapes") {
    const points = withShapes(session.data.points, message.points);
    return change(session, { ...session.data, points, options: message.options });
  }
  // Un point posé ou corrigé à une image : s'il avait été analysé après, l'analyse repart de là.
  const { fps, tolerance } = mediaRate(media);
  const t = snapTime(message.t, fps);
  const points = session.data.points.map((p) =>
    p.id === message.point ? setPosition(p, t, { x: message.x, y: message.y }, tolerance) : p,
  );
  change(session, { ...session.data, points });
  const moved = points.find((p) => p.id === message.point);
  if (moved && hasSamplesAfter(moved, t, tolerance) && !busy) {
    await trackRun(ctx, message.clip, "forward", null, t);
  }
}

for (const action of ["stabilize", "follow", "track"] as const) {
  bobine.command(action, async () => {
    const ctx = await context();
    if (!ctx) return;
    const { project, sequence, selection } = ctx;
    const playhead = flicks(selection.playhead);
    const target = commandTarget(action, project, sequence, selection.clips, playhead);
    if ("reason" in target) return bobine.ui.notify("info", say(target.reason));
    // « Suivre » sur un clip vidéo : le suivi de points ; sur un texte : son préréglage
    // « Accrocher le texte » (le même calcul que la commande `follow`).
    if (action === "track" && target.action === "stabilize") {
      return trackCommand(ctx, target.video);
    }
    await run(target, optionsFrom(await bobine.settings.get()), sequence);
  });
}

bobine.on("message", (data) => {
  const track = asTrackMessage(data);
  if (track) {
    void onTrackMessage(track).catch((error: unknown) => console.error(error));
    return;
  }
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
