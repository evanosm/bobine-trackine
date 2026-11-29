// Outil « Suivre des points » (logique). Le suivi d'un clip vit ici (une session par clip) et se
// garde dans le dossier de travail du programme natif (`track_save`) ; le panneau le montre
// (message `track`) et le change. « Suivre » sur un texte reste son préréglage « Accrocher le
// texte » (`tools/follow.ts`).
import { BobineError, bobine, LIMITS, type PluginCommand } from "@bobine/plugin-sdk";
import { cornerPinCommands, cornerPinSupported } from "../cornerPin";
import { formatNumber, say } from "../i18n";
import { bobineEngines, scriptUrl } from "../manifest";
import {
  type Found,
  fileName,
  findClip,
  fpsOf,
  isVideoMedia,
  type Media,
  mediaOf,
  seconds,
  speedRate,
} from "../model";
import { nullRequests, stabilizeByPoints, transformCommands } from "../pointOutputs";
import {
  asTrackData,
  emptyTrack,
  hasSamplesAfter,
  mergeAnalysis,
  type PointsResult,
  setPosition,
  startingPoints,
  stoppedPoints,
  type TrackData,
  trackKey,
  viewOf,
  withShapes,
  workerOptions,
} from "../points";
import type { Reason } from "../target";
import {
  asTrackMessage,
  type Direction,
  type TrackMessage,
  type TrackOutput,
} from "../trackMessages";
import { lotRange, snapTime, trackPlan } from "../trackPlan";
import { type SummaryItem, summarizePoints } from "../workspaceMessages";
import { history } from "./history";
import {
  beginJob,
  Cancelled,
  type Context,
  computing,
  context,
  explain,
  isBusy,
  isCancelled,
  native,
  registerCommand,
  setBusy,
} from "./job";
import { openFor } from "./workspace";

/** Plage `engines.bobine` du manifeste (lue une fois) : dit si l'effet `corner_pin` existe. */
const engines = bobineEngines(scriptUrl());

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
  // Annuler dans l'espace : les données d'avant, gardées une fois par étape.
  history.remember(
    session.key,
    session.data,
    () => session.data,
    (before) => {
      session.data = before;
      save(session);
      show(session);
    },
  );
  session.data = data;
  save(session);
  show(session);
}

/** Images du média par seconde (30 si inconnu) et la tolérance d'un instant : une demi-image. */
export function mediaRate(media: Media): { fps: number; tolerance: number } {
  const fps = fpsOf(media.info.fps) || 30;
  return { fps, tolerance: 0.5 / fps };
}

/** Plage du média montrée par le clip (secondes). */
export function clipRange(video: Found): { start: number; end: number } {
  const rate = speedRate(video.clip);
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
  if (isBusy()) return bobine.ui.notify("info", say("busy"));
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
  beginJob({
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
    if (isCancelled() || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else if (error instanceof BobineError && error.code === "bad_region") {
      await bobine.ui.notify("info", say("pointOutside"));
    } else if (error instanceof BobineError && error.code === "too_uniform") {
      await bobine.ui.notify("info", say("pointUniform"));
    } else await explain(error);
  } finally {
    if (isBusy()) setBusy(false);
  }
}

/** Les points du clip, résumés en calques de l'espace (rien tant qu'aucun point n'est posé). */
export async function pointsSummary(ctx: Context, clipId: string): Promise<SummaryItem[]> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return [];
  const { points } = found.session.data;
  const summary = summarizePoints(points);
  if (!summary) return [];
  return [
    { tool: "track", mask: null, maskIndex: 0, points: points.length, status: null, ...summary },
  ];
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
    const { applied } = await bobine.project.propose({ label, commands: pin });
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
  if (moved && hasSamplesAfter(moved, t, tolerance) && !isBusy()) {
    await trackRun(ctx, message.clip, "forward", null, t);
  }
}

/** Branche « Suivre des points » : les messages du panneau et la commande « Suivre ». */
export function registerPoints(): void {
  bobine.on("message", (data) => {
    const message = asTrackMessage(data);
    if (message) void onTrackMessage(message).catch((error: unknown) => console.error(error));
  });
  // « Suivre » ouvre l'espace de suivi sur le clip (outil « Points ») ; sur un texte, l'espace
  // s'ouvre sur « Accrocher le texte ».
  registerCommand("track", (_ctx, target) => openFor(target, "track"));
}

/** Calque « Points » supprimé dans l'espace : le suivi du clip repart de rien (réglages gardés). */
export async function pointsClear(ctx: Context, clipId: string): Promise<void> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return;
  const { data } = found.session;
  change(found.session, {
    ...emptyTrack(data.clip, data.media, data.source),
    options: data.options,
  });
}
