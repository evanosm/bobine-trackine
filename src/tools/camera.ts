// Outil « Suivre la caméra » (logique) : résout la caméra 3D d'un clip vidéo (`camera_solve`),
// garde la résolution (`track_save`, clé du suivi de points marquée `|camera`), envoie au panneau
// les points vus à une image, ajuste un plan sur les points choisis (`camera_plane`), puis pose
// un nul par point (`camera_project`) ou un clip sur le plan (effet `corner_pin`).
import { BobineError, bobine, LIMITS, type Vec2 } from "@bobine/plugin-sdk";
import {
  asCameraData,
  asCameraMessage,
  type CameraData,
  type CameraMessage,
  type CameraOutput,
  cameraKey,
  cameraPlan,
  cameraView,
  compactSolve,
  emptyCamera,
  frameIndexAt,
  planeOf,
  planeQuads,
  pointsAt,
  rectCorners,
  type Solve,
  type SolveResult,
  solveParams,
} from "../camera";
import { cornerPinSupported, quadPinCommands } from "../cornerPin";
import { formatNumber, say, type TextKey } from "../i18n";
import type { Sample } from "../keyframes";
import { bobineEngines, scriptUrl } from "../manifest";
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
import { fromLot } from "../surface";
import type { Reason } from "../target";
import { nullRequest } from "../trajectory";
import type { SummaryItem } from "../workspaceMessages";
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

const engines = bobineEngines(scriptUrl());

type Session = { key: string; data: CameraData; saving?: ReturnType<typeof setTimeout> };
const sessions = new Map<string, Session>();

async function sessionFor(
  ctx: Context,
  id: string,
): Promise<{ session: Session; video: Found; media: Media } | { reason: Reason }> {
  const found = findClip(ctx.sequence, id);
  if (!found || !isVideoMedia(ctx.sequence, found)) return { reason: "noVideo" };
  const media = mediaOf(ctx.project, found.clip);
  if (!media) return { reason: "notReady" };
  if (media.info.kind !== "video") return { reason: "still" };
  const key = cameraKey(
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
  let data = emptyCamera(found.clip.id, media.id, source);
  try {
    const kept = asCameraData(await native<unknown>("track_load", { key }));
    if (kept && kept.clip === found.clip.id) data = kept;
  } catch (error) {
    console.error(error);
  }
  const session: Session = { key, data };
  sessions.set(found.clip.id, session);
  return { session, video: found, media };
}

function save(session: Session): void {
  clearTimeout(session.saving);
  session.saving = setTimeout(() => {
    const data = session.data;
    if (JSON.stringify(data).length > LIMITS.nativeParamsBytes - 4096) {
      console.warn("Trackine : caméra trop longue pour être gardée");
      return;
    }
    native("track_save", { key: session.key, data }).catch((e: unknown) => console.error(e));
  }, 400);
}

function show(session: Session): void {
  void bobine.post({ type: "camera", view: cameraView(session.data) }).catch(() => undefined);
}

function change(session: Session, data: CameraData): void {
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

/** Plage du média montrée par le clip (secondes). */
function clipRange(video: Found): { start: number; end: number } {
  const rate = speedRate(video.clip);
  const start = seconds(video.clip.source_in);
  return { start, end: start + seconds(video.clip.duration) * Math.abs(rate || 1) };
}

/** Pourquoi une résolution a échoué, en clair. */
const FAILED: Record<string, TextKey> = {
  not_enough_texture: "cameraFailTexture",
  too_few_frames: "cameraFailShort",
  no_reconstruction: "cameraFailRelief",
  no_parallax: "cameraFailParallax",
  lost: "cameraFailLost",
};

/** Le message de fin d'une résolution. */
function solvedMessage(
  solve: Solve,
  source: { width: number },
): { kind: "ok" | "info"; text: string } {
  if (solve.status === "failed") {
    const key = solve.reason ? FAILED[solve.reason] : undefined;
    return {
      kind: "info",
      text: say("cameraFailed", { reason: key ? say(key) : (solve.reason ?? "?") }),
    };
  }
  if (solve.status === "rotation_only") return { kind: "info", text: say("cameraRotationOnly") };
  const error = (solve.error.mean * source.width) / solve.width;
  return {
    kind: "ok",
    text: say("cameraSolved", { points: solve.points.length, error: formatNumber(error, 2) }),
  };
}

/** Résout la caméra du clip sur toute sa durée. */
async function cameraSolve(ctx: Context, clipId: string): Promise<void> {
  if (isBusy()) return bobine.ui.notify("info", say("busy"));
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return bobine.ui.notify("info", say(found.reason));
  const { session, video, media } = found;
  const range = clipRange(video);
  const source = { width: media.info.width, height: media.info.height };
  const { box, fps } = cameraPlan(source, fpsOf(media.info.fps) || 30, range.end - range.start);
  beginJob({
    clip: clipId,
    name: fileName(media.path) || clipId,
    action: "camera",
    progress: null,
    started: Date.now(),
    cancelling: false,
  });
  try {
    const frames = await bobine.media.frames({
      media: media.id,
      from: range.start,
      to: range.end,
      width: box,
      height: box,
      format: "gray",
      fps,
    });
    computing();
    const result = await native<SolveResult>("camera_solve", {
      frames: frames.header,
      ...solveParams(session.data.settings, session.data.source, frames),
      // Première et dernière image où chaque point est vu : assez pour le panneau.
      seen_ends: true,
    });
    setBusy(false);
    const solve = compactSolve(result);
    change(session, { ...session.data, range, solve });
    const message = solvedMessage(solve, session.data.source);
    await bobine.ui.notify(message.kind, message.text);
  } catch (error) {
    if (isCancelled() || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else await explain(error);
  } finally {
    if (isBusy()) setBusy(false);
  }
}

/** Le plus de points envoyés au panneau pour une image (un message fait 64 Ko au plus). */
const FRAME_POINTS = 1200;

function showFrame(session: Session, t: number): void {
  const solve = session.data.solve;
  if (!solve || solve.status === "failed" || solve.frames.length === 0) return;
  const index = frameIndexAt(solve.frames, t);
  const camera = solve.frames[index];
  if (!camera) return;
  let points = pointsAt(solve, session.data.source, index);
  if (points.length > FRAME_POINTS) {
    points = [...points].sort((a, b) => a.e - b.e).slice(0, FRAME_POINTS);
  }
  void bobine
    .post({
      type: "camera-frame",
      view: { clip: session.data.clip, index, t: camera.t, camera, points },
    })
    .catch(() => undefined);
}

/** Paramètres communs de `camera_project` et `camera_plane`. */
function cameras(solve: Solve, reference: number) {
  return {
    width: solve.width,
    height: solve.height,
    cameras: solve.frames,
    reference: Math.min(Math.max(0, Math.round(reference)), solve.frames.length - 1),
  };
}

function positionsOf(solve: Solve, indices: number[]): number[][] {
  return indices.flatMap((i) => {
    const p = solve.points[i];
    return p ? [p.position] : [];
  });
}

type PlaneAnswer = {
  plane: { origin: number[]; normal: number[] };
  rect: { center: number[]; width: number; corners: number[][] };
};

async function fitPlane(solve: Solve, indices: number[], reference: number) {
  const answer = await native<PlaneAnswer>("camera_plane", {
    ...cameras(solve, reference),
    points: positionsOf(solve, indices),
  });
  return planeOf(answer);
}

async function planeRequest(session: Session, indices: number[], reference: number): Promise<void> {
  const solve = session.data.solve;
  if (solve?.status !== "solved") return;
  let plane = null;
  try {
    plane = await fitPlane(solve, indices, reference);
  } catch (error) {
    if (error instanceof BobineError && error.code === "no_plane") {
      await bobine.ui.notify("info", say("cameraNoPlane"));
    } else console.error(error);
  }
  void bobine
    .post({ type: "camera-plane", clip: session.data.clip, points: indices, plane })
    .catch(() => undefined);
}

type Projected = { x: number; y: number; scale: number; rotation: number } | null;

/** Applique la caméra : un nul par point choisi, ou un clip posé sur le plan. */
async function cameraApply(
  ctx: Context,
  clipId: string,
  output: CameraOutput,
  reference: number,
): Promise<void> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return bobine.ui.notify("info", say(found.reason));
  const { session, video } = found;
  const solve = session.data.solve;
  const { sequence, project } = ctx;
  const source = session.data.source;
  if (!solve || solve.status === "failed" || output.points.length === 0) {
    return bobine.ui.notify("info", say("nothingToApply"));
  }
  if (output.kind === "nulls") {
    const { tracks } = await native<{ tracks: Projected[][] }>("camera_project", {
      ...cameras(solve, reference),
      points: positionsOf(solve, output.points),
    });
    const fit = fitOf(sequence, source);
    const k = { x: solve.width / source.width, y: solve.height / source.height };
    let made = 0;
    for (const [n, track] of tracks.entries()) {
      const position: Sample<Vec2>[] = [];
      const scale: Sample<number>[] = [];
      const rotation: Sample<number>[] = [];
      track.forEach((pose, i) => {
        const cam = solve.frames[i];
        if (!pose || !cam) return;
        const time = clipLocal(video.clip, cam.t);
        if (time < 0 || time > video.clip.duration) return;
        const motion = motionAt(video.clip, time);
        const s = fromLot(pose, k);
        position.push({
          time,
          value: placement(motion, fit).toSequence({
            x: s.x - source.width / 2,
            y: s.y - source.height / 2,
          }),
        });
        scale.push({ time, value: motion.scale * pose.scale });
        rotation.push({ time, value: motion.rotation + (pose.rotation * 180) / Math.PI });
      });
      const request = nullRequest(
        say("cameraNull", { point: (output.points[n] ?? 0) + 1 }),
        { position, scale, rotation },
        video.clip.timeline_start,
        video.clip.duration,
        [],
      );
      if (!request) continue;
      const { applied } = await bobine.project.createNull(request);
      if (!applied) return;
      made += 1;
    }
    if (made === 0) return bobine.ui.notify("info", say("nothingToApply"));
    return bobine.ui.notify("ok", say("nullsMade", { count: made }));
  }
  if (solve.status !== "solved") return bobine.ui.notify("info", say("cameraRotationOnly"));
  const target = findClip(sequence, output.target);
  const size = target ? mediaOf(project, target.clip) : null;
  if (!target || !size) return bobine.ui.notify("info", say("noTarget"));
  if (!cornerPinSupported(await engines, project)) {
    return bobine.ui.notify("info", say("cornersNeedUpdate"));
  }
  let plane = null;
  try {
    plane = await fitPlane(solve, output.points, reference);
  } catch (error) {
    if (error instanceof BobineError && error.code === "no_plane") {
      return bobine.ui.notify("info", say("cameraNoPlane"));
    }
    throw error;
  }
  if (!plane) return bobine.ui.notify("info", say("cameraNoPlane"));
  const quads = planeQuads(solve, source, rectCorners(plane, output.rect));
  const pin = quadPinCommands(sequence, video.clip, source, quads, target.clip, {
    width: size.info.width,
    height: size.info.height,
  });
  if (pin.length === 0) return bobine.ui.notify("info", say("nothingToApply"));
  const { applied } = await bobine.project.propose({ label: say("cameraLabel"), commands: pin });
  if (applied) await bobine.ui.notify("ok", say("cameraPlaneDone"));
}

async function onCameraMessage(message: CameraMessage): Promise<void> {
  if (message.type === "camera" || message.type === "camera-frame") return;
  if (message.type === "camera-plane") return;
  const ctx = await context();
  if (!ctx) return;
  if (message.type === "camera-solve") return cameraSolve(ctx, message.clip);
  if (message.type === "camera-apply") {
    return cameraApply(ctx, message.clip, message.output, message.reference).catch(explain);
  }
  const found = await sessionFor(ctx, message.clip);
  if ("reason" in found) return;
  const { session } = found;
  if (message.type === "camera-open") return show(session);
  if (message.type === "camera-settings") {
    return change(session, { ...session.data, settings: message.settings });
  }
  if (message.type === "camera-frame-get") return showFrame(session, message.t);
  return planeRequest(session, message.points, message.reference);
}

/** La caméra du clip, résumée en calque de l'espace (rien tant qu'elle n'est pas analysée). */
export async function cameraSummary(ctx: Context, clipId: string): Promise<SummaryItem[]> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return [];
  const { solve, range } = found.session.data;
  if (!solve) return [];
  const span = range ?? clipRange(found.video);
  return [
    {
      tool: "camera",
      mask: null,
      maskIndex: 0,
      points: 0,
      from: span.start,
      to: span.end,
      analysed: solve.frames.length,
      doubtful: 0,
      status: solve.status,
    },
  ];
}

/** Branche « Suivre la caméra » : les messages du panneau et la commande `camera`. */
export function registerCamera(): void {
  bobine.on("message", (data) => {
    const message = asCameraMessage(data);
    if (message) void onCameraMessage(message).catch((error: unknown) => console.error(error));
  });
  // La commande ouvre l'espace de suivi sur la caméra : l'analyse se lance de là.
  registerCommand("camera", async (_ctx, target) => {
    if (target.action !== "stabilize") return bobine.ui.notify("info", say("noVideo"));
    await openFor(target, "camera");
  });
}

/** Calque « Caméra » supprimé dans l'espace : la résolution s'oublie (réglages gardés). */
export async function cameraClear(ctx: Context, clipId: string): Promise<void> {
  const found = await sessionFor(ctx, clipId);
  if ("reason" in found) return;
  const { data } = found.session;
  change(found.session, {
    ...emptyCamera(data.clip, data.media, data.source),
    settings: data.settings,
  });
}
