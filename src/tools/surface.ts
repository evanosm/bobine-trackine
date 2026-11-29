// Outil « Suivre une surface » (logique). La surface d'un clip vit ici (une session par clip) et
// se garde dans le dossier de travail du programme natif (`track_save`, clé du suivi de points
// marquée `|surface`) ; le panneau la montre (message `surface`) et la change.
import {
  type BezierPath,
  BobineError,
  bobine,
  LIMITS,
  type PluginCommand,
} from "@bobine/plugin-sdk";
import { cornerPinSupported, quadPinCommands } from "../cornerPin";
import { formatNumber, say } from "../i18n";
import type { Sample } from "../keyframes";
import { bobineEngines, scriptUrl } from "../manifest";
import { aiMatch } from "../ml/match";
import { aiAvailability, fetchAi } from "../ml/run";
import {
  type Found,
  fileName,
  findClip,
  fitOf,
  fpsOf,
  isVideoMedia,
  type Media,
  mediaOf,
  motionAt,
  placement,
  seconds,
  speedRate,
} from "../model";
import { clipLocal } from "../pointOutputs";
import { trackKey } from "../points";
import {
  asSurfaceData,
  asSurfaceMessage,
  emptySurface,
  firstRecovery,
  fromLot,
  hasSurfaceAfter,
  homographyOf,
  lotScale,
  mergeSurface,
  nearestSurface,
  type Quad,
  quadCenter,
  quadMotion,
  recoverAnchor,
  type SurfaceData,
  type SurfaceMessage,
  type SurfaceOutput,
  type SurfaceResult,
  setSurface,
  simplifyPaths,
  surfaceAt,
  surfaceKey,
  surfaceParams,
  surfaceView,
  toLot,
  warpPath,
} from "../surface";
import type { Reason } from "../target";
import type { Direction } from "../trackMessages";
import { lotRange, snapTime, trackPlan } from "../trackPlan";
import { nullRequest } from "../trajectory";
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
  setBusy,
} from "./job";

/** Plage `engines.bobine` du manifeste (lue une fois) : dit si l'effet `corner_pin` existe. */
const engines = bobineEngines(scriptUrl());

type Session = { key: string; data: SurfaceData; saving?: ReturnType<typeof setTimeout> };
const sessions = new Map<string, Session>();

/** Le clip vidéo `id`, son média et sa surface (relue si besoin), ou pourquoi c'est impossible. */
async function sessionFor(
  ctx: Context,
  id: string,
): Promise<{ session: Session; video: Found; media: Media } | { reason: Reason }> {
  const found = findClip(ctx.sequence, id);
  if (!found || !isVideoMedia(ctx.sequence, found)) return { reason: "noVideo" };
  const media = mediaOf(ctx.project, found.clip);
  if (!media) return { reason: "notReady" };
  if (media.info.kind !== "video") return { reason: "still" };
  const key = surfaceKey(
    trackKey(found.clip.id, {
      path: media.path,
      fingerprint: media.fingerprint,
      width: media.info.width,
      height: media.info.height,
      duration: media.info.duration,
    }),
  );
  const known = sessions.get(found.clip.id);
  if (known?.key === key) return { session: known, video: found, media };
  const source = { width: media.info.width, height: media.info.height };
  let data = emptySurface(found.clip.id, media.id, source);
  try {
    const kept = asSurfaceData(await native<unknown>("track_load", { key }));
    if (kept && kept.clip === found.clip.id) data = kept;
  } catch (error) {
    console.error(error);
  }
  const session: Session = { key, data };
  sessions.set(found.clip.id, session);
  return { session, video: found, media };
}

/** Surface gardée telle quelle, nombres arrondis (un message natif pèse 1 Mo au plus). */
function compact(data: SurfaceData): SurfaceData {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return {
    ...data,
    samples: data.samples.map((s) => ({
      ...s,
      t: r(s.t),
      c: r(s.c),
      q: s.q.map((p) => ({ x: r(p.x), y: r(p.y) })) as typeof s.q,
    })),
  };
}

function save(session: Session): void {
  clearTimeout(session.saving);
  session.saving = setTimeout(() => {
    const data = compact(session.data);
    if (JSON.stringify(data).length > LIMITS.nativeParamsBytes - 4096) {
      console.warn("Trackine : surface trop longue pour être gardée");
      return;
    }
    native("track_save", { key: session.key, data }).catch((e: unknown) => console.error(e));
  }, 400);
}

function show(session: Session): void {
  void bobine.post({ type: "surface", view: surfaceView(session.data) }).catch(() => undefined);
}

function change(session: Session, data: SurfaceData): void {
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

function mediaRate(media: Media): { fps: number; tolerance: number } {
  const fps = fpsOf(media.info.fps) || 30;
  return { fps, tolerance: 0.5 / fps };
}

function clipRange(video: Found): { start: number; end: number } {
  const rate = speedRate(video.clip);
  const start = seconds(video.clip.source_in);
  return { start, end: start + seconds(video.clip.duration) * Math.abs(rate || 1) };
}

/** Suit la surface depuis l'image `from` (instant du média), dans un sens. */
async function surfaceRun(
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
  const here = surfaceAt(session.data.samples, start, tolerance);
  if (!here) return bobine.ui.notify("info", say("noSurfaceHere"));
  const length = steps ?? (direction === "forward" ? range.end - start : start - range.start);
  const plan = trackPlan(session.data.source, length, Math.min(mediaFps, 30));
  const lot = lotRange(direction, steps, start, range, plan.fps);
  if (!lot) return bobine.ui.notify("info", say("nothingToTrack"));
  beginJob({
    clip: clipId,
    name: fileName(media.path) || clipId,
    action: "surface",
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
    const k = lotScale(session.data.source, frames);
    const result = await native<SurfaceResult>("track_surface", {
      frames: frames.header,
      direction,
      corners: here.q.map((p) => {
        const l = toLot(p, k);
        return [l.x, l.y];
      }),
      ...surfaceParams(session.data, here.q, k, frames),
    });
    setBusy(false);
    const samples = mergeSurface(
      session.data.samples,
      result,
      { from: result.start, to: direction === "forward" ? lot.to : lot.from },
      k,
      tolerance,
    );
    change(session, { ...session.data, samples });
    const last = result.frames[result.frames.length - 1];
    if (result.lost) {
      const at = Math.max(0, (last?.t ?? result.start) - range.start);
      await bobine.ui.notify("info", say("surfaceStopped", { at: formatNumber(at) }));
    } else if (steps === null) {
      await bobine.ui.notify("ok", say("surfaceTracked"));
    }
  } catch (error) {
    if (isCancelled() || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else if (error instanceof BobineError && error.code === "bad_region") {
      await bobine.ui.notify("info", say("surfaceOutside"));
    } else if (error instanceof BobineError && error.code === "too_uniform") {
      await bobine.ui.notify("info", say("surfaceUniform"));
    } else await explain(error);
  } finally {
    if (isBusy()) setBusy(false);
  }
}

/** Surfaces suivies (pas celles seulement posées), dans l'ordre du temps. */
function trackedQuads(data: SurfaceData) {
  return data.samples.map((s) => ({ t: s.t, q: s.q }));
}

/** Masque suivi : le tracé fixe du masque, déformé à chaque image comme la surface. */
function maskCommands(
  ctx: Context,
  video: Found,
  data: SurfaceData,
  maskId: string,
  at: number,
  tolerance: number,
): PluginCommand[] | "missing" | "animated" | "empty" {
  const mask = video.clip.props.masks?.find((m) => m.id === maskId);
  if (!mask) return "missing";
  if (mask.path.type !== "static") return "animated";
  const path: BezierPath = mask.path.value;
  // La surface de référence : celle de l'image affichée (le masque y est à sa place).
  const reference = surfaceAt(data.samples, at, tolerance) ?? nearestSurface(data.samples, at);
  if (!reference) return "empty";
  const fit = fitOf(ctx.sequence, data.source);
  const samples: Sample<BezierPath>[] = [];
  for (const s of data.samples) {
    const time = clipLocal(video.clip, s.t);
    if (time < 0 || time > video.clip.duration) continue;
    const h = homographyOf(reference.q, s.q);
    if (!h) continue;
    samples.push({ time, value: warpPath(path, h, fit, data.source) });
  }
  if (samples.length < 2) return "empty";
  // Une commande par image clé : 500 au plus par étape d'historique.
  const kept = simplifyPaths(samples, LIMITS.commandsPerTransaction - 10);
  return kept.map((s) => ({
    type: "SetMaskPath",
    clip: video.clip.id,
    mask: maskId,
    path: s.value,
    time: s.time,
    easing: { type: "linear" },
  }));
}

/** Applique la surface : une proposition (ou un objet nul), annulable. */
async function surfaceApply(
  ctx: Context,
  clipId: string,
  output: SurfaceOutput,
  at: number,
): Promise<void> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return bobine.ui.notify("info", say(found.reason));
  const { session, video, media } = found;
  const { tolerance } = mediaRate(media);
  const { sequence, project } = ctx;
  const data = session.data;
  if (data.samples.length < 2) return bobine.ui.notify("info", say("nothingToApply"));
  const label = say("surfaceLabel");
  if (output.kind === "null") {
    const fit = fitOf(sequence, data.source);
    const first = data.samples[0];
    if (!first) return;
    const position: Sample<{ x: number; y: number }>[] = [];
    const rotation: Sample<number>[] = [];
    const scale: Sample<number>[] = [];
    for (const s of data.samples) {
      const time = clipLocal(video.clip, s.t);
      if (time < 0 || time > video.clip.duration) continue;
      const motion = motionAt(video.clip, time);
      const c = quadCenter(s.q);
      const place = placement(motion, fit);
      position.push({
        time,
        value: place.toSequence({
          x: c.x - data.source.width / 2,
          y: c.y - data.source.height / 2,
        }),
      });
      const m = quadMotion(s.q, first.q);
      rotation.push({ time, value: motion.rotation + m.rotation });
      scale.push({ time, value: motion.scale * m.scale });
    }
    const request = nullRequest(
      say("surfaceNull"),
      { position, rotation, scale },
      video.clip.timeline_start,
      video.clip.duration,
      [],
    );
    if (!request) return bobine.ui.notify("info", say("nothingToApply"));
    const { applied } = await bobine.project.createNull(request);
    if (applied) await bobine.ui.notify("ok", say("surfaceNullDone"));
    return;
  }
  if (output.kind === "mask") {
    const commands = maskCommands(ctx, video, data, output.mask, at, tolerance);
    if (commands === "missing") return bobine.ui.notify("info", say("noTarget"));
    if (commands === "animated") return bobine.ui.notify("info", say("maskAnimated"));
    if (commands === "empty") return bobine.ui.notify("info", say("nothingToApply"));
    const { applied } = await bobine.project.propose({ label, commands });
    if (applied) await bobine.ui.notify("ok", say("maskDone"));
    return;
  }
  const target = findClip(sequence, output.target);
  const size = target ? mediaOf(project, target.clip) : null;
  if (!target || !size) return bobine.ui.notify("info", say("noTarget"));
  if (!cornerPinSupported(await engines, project)) {
    return bobine.ui.notify("info", say("cornersNeedUpdate"));
  }
  const pin = quadPinCommands(sequence, video.clip, data.source, trackedQuads(data), target.clip, {
    width: size.info.width,
    height: size.info.height,
  });
  if (pin.length === 0) return bobine.ui.notify("info", say("nothingToApply"));
  const { applied } = await bobine.project.propose({ label, commands: pin });
  if (applied) await bobine.ui.notify("ok", say("cornersDone"));
}

/** Fenêtre où l'on cherche la surface perdue, après la dernière image sûre (secondes). */
const RECOVER_SECONDS = 4;

/** Fichiers de XFeat prêts, téléchargés au besoin (le clic sur « Retrouver » vaut geste). */
async function matchReady(): Promise<boolean> {
  const { match } = await aiAvailability();
  if (match.state === "ready") return true;
  if (match.state === "unsupported") {
    await bobine.ui.notify("info", say("recoverUnsupported"));
    return false;
  }
  if (!(await fetchAi("match"))) return false;
  return (await aiAvailability()).match.state === "ready";
}

/**
 * Retrouve la surface après une perte : la dernière surface sûre jusqu'à `from` est cherchée dans
 * les images qui suivent (correspondances XFeat dans la surface, homographie par RANSAC), la
 * première image où elle se retrouve est posée, puis le suivi classique repart de là.
 */
async function surfaceRecover(ctx: Context, clipId: string, from: number): Promise<void> {
  if (isBusy()) return bobine.ui.notify("info", say("busy"));
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return bobine.ui.notify("info", say(found.reason));
  const { session, video, media } = found;
  const { fps: mediaFps, tolerance } = mediaRate(media);
  const range = clipRange(video);
  const anchor = recoverAnchor(session.data.samples, from, tolerance);
  if (!anchor) return bobine.ui.notify("info", say("noSurfaceHere"));
  const end = Math.min(range.end, anchor.t + RECOVER_SECONDS);
  if (end - anchor.t < 1.5 / mediaFps) return bobine.ui.notify("info", say("nothingToTrack"));
  if (!(await matchReady())) return;
  const plan = trackPlan(session.data.source, end - anchor.t, Math.min(mediaFps, 30));
  // 64 paires au plus par appel : la cadence baisse sur la fenêtre si besoin.
  const fps = Math.min(plan.fps, Math.floor(64 / (end - anchor.t)));
  beginJob({
    clip: clipId,
    name: fileName(media.path) || clipId,
    action: "surface",
    progress: null,
    started: Date.now(),
    cancelling: false,
  });
  let at: number | null = null;
  try {
    const frames = await bobine.media.frames({
      media: media.id,
      from: anchor.t,
      to: end,
      width: plan.box,
      height: plan.box,
      format: "gray",
      fps,
    });
    computing();
    const k = lotScale(session.data.source, frames);
    const quad = anchor.q.map((p) => toLot(p, k)) as Quad;
    const pairs: [number, number][] = [];
    for (let i = 1; i < Math.min(frames.count, 65); i++) pairs.push([0, i]);
    const matched = await aiMatch({ frames: frames.header, pairs, within: quad });
    setBusy(false);
    const hit = firstRecovery(matched, quad);
    if (!hit) {
      await bobine.ui.notify("info", say("recoverNotFound", { seconds: RECOVER_SECONDS }));
      return;
    }
    at = snapTime(hit.pair.tb, mediaFps);
    const q = hit.quad.map((p) => fromLot(p, k)) as Quad;
    const c = Math.min(1, (hit.pair.inliers ?? 0) / Math.max(1, hit.pair.matches.length));
    const kept = session.data.samples.filter((s) => Math.abs(s.t - (at ?? 0)) > tolerance);
    const samples = [...kept, { t: at, q, c, state: "reliable" as const }].sort(
      (a, b) => a.t - b.t,
    );
    change(session, { ...session.data, samples });
  } catch (error) {
    if (isCancelled() || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else if (error instanceof BobineError && error.code === "ml_missing") {
      await bobine.ui.notify("info", say("recoverUnsupported"));
    } else await explain(error);
  } finally {
    if (isBusy()) setBusy(false);
  }
  // Retrouvée : le suivi classique reprend de cette image, affiné au sous-pixel.
  if (at !== null) await surfaceRun(ctx, clipId, "forward", null, at);
}

async function onSurfaceMessage(message: SurfaceMessage): Promise<void> {
  if (message.type === "surface") return;
  const ctx = await context();
  if (!ctx) return;
  if (message.type === "surface-run") {
    return surfaceRun(ctx, message.clip, message.direction, message.steps, message.from);
  }
  if (message.type === "surface-apply") {
    return surfaceApply(ctx, message.clip, message.output, message.at);
  }
  if (message.type === "surface-recover") return surfaceRecover(ctx, message.clip, message.from);
  const found = await sessionFor(ctx, message.clip);
  if ("reason" in found) return;
  const { session, media } = found;
  if (message.type === "surface-open") return show(session);
  if (message.type === "surface-settings") {
    const { motion = session.data.motion, search = session.data.search } = message;
    return change(session, { ...session.data, motion, search });
  }
  if (message.type === "surface-exclude") {
    return change(session, { ...session.data, exclude: message.exclude });
  }
  // Surface posée ou corrigée à une image : si elle avait été suivie après, le suivi repart de là.
  const { fps, tolerance } = mediaRate(media);
  const t = snapTime(message.t, fps);
  const samples = setSurface(session.data.samples, t, message.q, tolerance);
  const after = hasSurfaceAfter(session.data.samples, t, tolerance);
  change(session, { ...session.data, samples });
  if (after && !isBusy()) await surfaceRun(ctx, message.clip, "forward", null, t);
}

/** La surface du clip, résumée en calque de l'espace (rien tant qu'elle n'est pas posée). */
export async function surfaceSummary(ctx: Context, clipId: string): Promise<SummaryItem[]> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return [];
  const summary = summarize(found.session.data.samples);
  if (!summary) return [];
  return [{ tool: "surface", mask: null, maskIndex: 0, points: 0, status: null, ...summary }];
}

/** Branche « Suivre une surface » : les messages du panneau. */
export function registerSurface(): void {
  bobine.on("message", (data) => {
    const message = asSurfaceMessage(data);
    if (message) void onSurfaceMessage(message).catch((error: unknown) => console.error(error));
  });
}

/** Calque « Surface » supprimé dans l'espace : la surface du clip repart de rien. */
export async function surfaceClear(ctx: Context, clipId: string): Promise<void> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return;
  const { data } = found.session;
  change(found.session, emptySurface(data.clip, data.media, data.source));
}
