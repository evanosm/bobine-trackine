// Outil « Suivre le masque » (logique). Un masque d'un clip vidéo suit la zone qu'il entoure : le
// programme natif rend, image par image, le modèle de la méthode choisie (de la position à la
// perspective) ; le plugin l'applique aux sommets et aux poignées du tracé et propose les images
// clés du tracé (une étape d'historique). Le suivi d'un masque vit ici (une session par clip et
// par masque), se garde comme le suivi de points (`track_save`) et se montre au panneau (`mask`).
import { BobineError, bobine, LIMITS, type Mask } from "@bobine/plugin-sdk";
import { formatNumber, say } from "../i18n";
import {
  applyH,
  asMaskMessage,
  asMaskTrackData,
  emptyMaskTrack,
  type Frame,
  fitsPath,
  flatten,
  hasSamplesAfter,
  layerModel,
  layerToLot,
  localAt,
  type MaskDirection,
  type MaskMessage,
  type MaskTrackData,
  maskCommands,
  maskKey,
  maskView,
  mergeMaskRun,
  pathAt,
  pathFor,
  shiftMask,
  timingOf,
} from "../maskTrack";
import {
  type Found,
  fileName,
  findClip,
  fitOf,
  isVideoMedia,
  type Media,
  mediaOf,
  speedRate,
} from "../model";
import { trackKey } from "../points";
import type { Reason } from "../target";
import { lotRange, snapTime, trackPlan } from "../trackPlan";
import { type SummaryItem, summarize } from "../workspaceMessages";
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
import { clipRange, mediaRate } from "./points";
import { openWorkspace } from "./workspace";

type Session = { key: string; data: MaskTrackData; saving?: ReturnType<typeof setTimeout> };
const sessions = new Map<string, Session>();
/** Masque choisi en dernier dans le panneau, par clip : celui que suit la commande. */
const chosenMask = new Map<string, string>();

/** Réponse de `track_mask` (programme natif). */
type MaskResult = {
  width: number;
  height: number;
  start: number;
  lost: boolean;
  frames: { t: number; m: number[]; confidence: number; state: "reliable" | "doubtful" }[];
};

type MaskTarget = { session: Session; video: Found; media: Media; mask: Mask };

/** Le clip vidéo `id`, son masque `maskId` et son suivi (relu si besoin), ou pourquoi c'est impossible. */
async function sessionFor(
  ctx: Context,
  id: string,
  maskId: string,
): Promise<MaskTarget | { reason: Reason | "noMask" }> {
  const found = findClip(ctx.sequence, id);
  if (!found || !isVideoMedia(ctx.sequence, found)) return { reason: "noVideo" };
  const media = mediaOf(ctx.project, found.clip);
  if (!media) return { reason: "notReady" };
  if (media.info.kind !== "video") return { reason: "still" };
  const mask = found.clip.props.masks?.find((m) => m.id === maskId);
  if (!mask) return { reason: "noMask" };
  const clipKey = trackKey(found.clip.id, {
    path: media.path,
    fingerprint: media.fingerprint,
    width: media.info.width,
    height: media.info.height,
    duration: media.info.duration,
  });
  const key = maskKey(clipKey, mask.id);
  const points = pathAt(mask.path, 0).length;
  const known = sessions.get(`${found.clip.id}|${mask.id}`);
  if (known?.key === key) {
    // Le tracé a changé de nombre de points depuis l'analyse : elle ne vaut plus.
    if (!fitsPath(known.data, points)) {
      known.data = {
        ...emptyMaskTrack(found.clip.id, media.id, mask.id, known.data.source),
        method: known.data.method,
      };
    }
    return { session: known, video: found, media, mask };
  }
  const source = { width: media.info.width, height: media.info.height };
  let data = emptyMaskTrack(found.clip.id, media.id, mask.id, source);
  try {
    const kept = asMaskTrackData(await native<unknown>("track_load", { key }));
    if (kept && kept.clip === found.clip.id && kept.mask === mask.id) {
      data = fitsPath(kept, points) ? kept : { ...data, method: kept.method };
    }
  } catch (error) {
    console.error(error);
  }
  const session: Session = { key, data };
  sessions.set(`${found.clip.id}|${mask.id}`, session);
  return { session, video: found, media, mask };
}

/** Garde le suivi un peu après le dernier changement. */
function save(session: Session): void {
  clearTimeout(session.saving);
  session.saving = setTimeout(() => {
    const data = maskView(session.data, LIMITS.nativeParamsBytes - 4096);
    if (data.samples.length < session.data.samples.length) {
      console.warn("Trackine : suivi de masque trop long pour être gardé en entier");
    }
    native("track_save", { key: session.key, data }).catch((e: unknown) => console.error(e));
  }, 400);
}

function show(session: Session): void {
  void bobine.post({ type: "mask", view: maskView(session.data) }).catch(() => undefined);
}

function change(session: Session, data: MaskTrackData): void {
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

/** Passage calque ↔ images du lot pour ce clip (`scale` : pixels du lot par pixel de la source). */
function frameOf(ctx: Context, data: MaskTrackData, scale: number): Frame {
  return { source: data.source, fit: fitOf(ctx.sequence, data.source), scale };
}

/** Analyse le masque depuis l'image `from` (instant du média), dans un sens. */
async function maskRun(
  ctx: Context,
  clipId: string,
  maskId: string,
  direction: MaskDirection,
  steps: number | null,
  from: number,
): Promise<boolean> {
  if (isBusy()) {
    await bobine.ui.notify("info", say("busy"));
    return false;
  }
  const found = await sessionFor(ctx, clipId, maskId);
  if ("reason" in found) {
    await bobine.ui.notify("info", say(found.reason));
    return false;
  }
  const { session, video, media, mask } = found;
  const { fps: mediaFps, tolerance } = mediaRate(media);
  const range = clipRange(video);
  const start = snapTime(Math.min(Math.max(from, range.start), range.end), mediaFps);
  const timing = timingOf(video.clip, speedRate(video.clip));
  const base = pathFor(
    session.data,
    start,
    tolerance,
    pathAt(mask.path, localAt(timing, start) ?? 0),
  );
  const length = steps ?? (direction === "forward" ? range.end - start : start - range.start);
  const plan = trackPlan(session.data.source, length, Math.min(mediaFps, 30));
  const lot = lotRange(direction, steps, start, range, plan.fps);
  if (!lot) {
    await bobine.ui.notify("info", say("nothingToTrack"));
    return false;
  }
  beginJob({
    clip: clipId,
    name: fileName(media.path) || clipId,
    action: "mask",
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
    const frame = frameOf(ctx, session.data, frames.width / session.data.source.width);
    const toLot = layerToLot(frame);
    const outline = flatten(base).map((p) => applyH(toLot, p));
    const result = await native<MaskResult>("track_mask", {
      frames: frames.header,
      direction,
      steps,
      outline,
      method: session.data.method,
    });
    setBusy(false);
    const found = result.frames.map((f) => ({
      t: f.t,
      m: layerModel(f.m, frame),
      c: f.confidence,
      state: f.state,
    }));
    const to = direction === "forward" ? lot.to : lot.from;
    change(
      session,
      mergeMaskRun(session.data, base, result.start, found, { from: result.start, to }, tolerance),
    );
    if (result.lost) {
      const last = found[found.length - 1]?.t ?? result.start;
      await bobine.ui.notify(
        "info",
        say("maskLost", { at: formatNumber(Math.max(0, last - range.start)) }),
      );
    } else if (steps === null) {
      await bobine.ui.notify("ok", say("maskTracked"));
    }
    return true;
  } catch (error) {
    if (isCancelled() || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else if (error instanceof BobineError && error.code === "bad_region") {
      await bobine.ui.notify("info", say("maskOutside"));
    } else if (error instanceof BobineError && error.code === "too_uniform") {
      await bobine.ui.notify("info", say("maskUniform"));
    } else await explain(error);
    return false;
  } finally {
    if (isBusy()) setBusy(false);
  }
}

/** Propose les images clés du tracé suivi : une étape d'historique, annulable. */
async function maskApply(ctx: Context, clipId: string, maskId: string): Promise<void> {
  const found = await sessionFor(ctx, clipId, maskId);
  if ("reason" in found) return bobine.ui.notify("info", say(found.reason));
  const { session, video, mask } = found;
  if (session.data.samples.length < 2) return bobine.ui.notify("info", say("nothingToApply"));
  const made = maskCommands(
    video.clip,
    mask,
    session.data,
    timingOf(video.clip, speedRate(video.clip)),
  );
  if (!made) return bobine.ui.notify("info", say("nothingToApply"));
  const { applied } = await bobine.project.propose({
    label: say("maskLabel"),
    commands: made.commands,
  });
  if (!applied) return;
  await bobine.ui.notify(
    "ok",
    made.stride > 1
      ? say("maskAppliedThinned", { count: made.keys, stride: made.stride })
      : say("maskApplied", { count: made.keys }),
  );
}

/** Les masques du clip déjà suivis, résumés en calques de l'espace. */
export async function maskSummary(ctx: Context, clipId: string): Promise<SummaryItem[]> {
  const masks = findClip(ctx.sequence, clipId)?.clip.props.masks ?? [];
  const out: SummaryItem[] = [];
  for (const [i, mask] of masks.entries()) {
    const found = await sessionFor(ctx, clipId, mask.id);
    if ("reason" in found) continue;
    const summary = summarize(found.session.data.samples);
    // Un masque jamais analysé n'est pas un suivi : il n'apparaît pas.
    if (!summary || summary.analysed === 0) continue;
    out.push({
      tool: "mask",
      mask: mask.id,
      maskIndex: i + 1,
      points: 0,
      status: null,
      ...summary,
    });
  }
  return out;
}

async function onMaskMessage(message: MaskMessage): Promise<void> {
  if (message.type === "mask") return;
  const ctx = await context();
  if (!ctx) return;
  chosenMask.set(message.clip, message.mask);
  if (message.type === "mask-run") {
    await maskRun(ctx, message.clip, message.mask, message.direction, message.steps, message.from);
    return;
  }
  if (message.type === "mask-apply") return maskApply(ctx, message.clip, message.mask);
  const found = await sessionFor(ctx, message.clip, message.mask);
  if ("reason" in found) return;
  const { session, media, video, mask } = found;
  if (message.type === "mask-open") return show(session);
  if (message.type === "mask-method") {
    return change(session, { ...session.data, method: message.method });
  }
  // Le tracé déplacé à une image : s'il avait été analysé après, l'analyse repart de là.
  const { fps, tolerance } = mediaRate(media);
  const t = snapTime(message.t, fps);
  const timing = timingOf(video.clip, speedRate(video.clip));
  const shown = pathFor(session.data, t, tolerance, pathAt(mask.path, localAt(timing, t) ?? 0));
  const data = shiftMask(session.data, t, shown, { x: message.dx, y: message.dy }, tolerance);
  change(session, data);
  if (hasSamplesAfter(data, t, tolerance) && !isBusy()) {
    await maskRun(ctx, message.clip, message.mask, "forward", null, t);
  }
}

/** Branche « Suivre le masque » : les messages du panneau et la commande. */
export function registerMask(): void {
  bobine.on("message", (data) => {
    const message = asMaskMessage(data);
    if (message) void onMaskMessage(message).catch((error: unknown) => console.error(error));
  });
  // La commande ouvre l'espace de suivi sur le masque choisi en dernier (sinon le premier).
  registerCommand("mask", async (_ctx, target) => {
    if (target.action !== "stabilize") return bobine.ui.notify("info", say("noVideo"));
    const clip = target.video.clip.id;
    await openWorkspace(clip, "mask", null, chosenMask.get(clip) ?? null);
  });
}

/** Calque d'un masque supprimé dans l'espace : son suivi repart de rien (le masque reste). */
export async function maskClear(ctx: Context, clipId: string, maskId: string): Promise<void> {
  const found = await sessionFor(ctx, clipId, maskId);
  if ("reason" in found) return;
  const { data } = found.session;
  change(found.session, {
    ...emptyMaskTrack(data.clip, data.media, data.mask, data.source),
    method: data.method,
  });
}
