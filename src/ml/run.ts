// « Masque (IA) » (logique) : lit les images du clip en couleur par lots, les fait suivre par
// EdgeTAM dans le programme natif (`ml_mask_track`, une mémoire gardée d'un lot à l'autre), puis
// propose les images clés du tracé (une étape d'historique). Branché par `registerMaskAi()` ;
// l'interface l'appelle par messages (`MaskAiMessage`, docs/ia.md « API pour l'interface »).
import { BobineError, bobine } from "@bobine/plugin-sdk";
import { formatNumber } from "../i18n";
import { type Frame, localAt, pathAt, timingOf } from "../maskTrack";
import { fileName, findClip, fitOf, isVideoMedia, mediaOf, speedRate } from "../model";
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
} from "../tools/job";
import { clipRange, mediaRate } from "../tools/points";
import { snapTime } from "../trackPlan";
import {
  AI_FPS,
  AI_LOT,
  AI_POINTS,
  type AiMaskFrame,
  type AiMaskResult,
  type AiStatus,
  aiKeys,
  aiMaskCommands,
  aiOutline,
  aiPathToLayer,
  aiReady,
  asMaskAiMessage,
  isAiStatus,
  mergeAiFrames,
} from "./maskAi";
import {
  type AiAvailability,
  type AiFeature,
  availabilityOf,
  fetchFeature,
  onResourceProgress,
  resourceStates,
} from "./resources";
import { type AiTextKey, sayAi } from "./text";

/** Côté des images envoyées : EdgeTAM travaille en 1024 × 1024. */
const BOX = 1024;

/** Ressources présentes (ONNX Runtime, poids) ; `null` si le programme natif ne répond pas. */
export async function aiStatus(): Promise<AiStatus | null> {
  try {
    const status = await native<unknown>("ml_status", {});
    return isAiStatus(status) ? status : null;
  } catch (error) {
    console.error(error);
    return null;
  }
}

/** Suit le masque `maskId` du clip `clipId` par l'IA, de `from` à `to` (secondes du média). */
export async function runMaskAi(
  ctx: Context,
  request: {
    clip: string;
    mask: string;
    from: number;
    to?: number | null;
    points?: number;
    fps?: number;
  },
): Promise<void> {
  if (isBusy()) return;
  const found = findClip(ctx.sequence, request.clip);
  if (!found || !isVideoMedia(ctx.sequence, found)) return;
  const media = mediaOf(ctx.project, found.clip);
  if (media?.info.kind !== "video") return;
  const mask = found.clip.props.masks?.find((m) => m.id === request.mask);
  if (!mask) return bobine.ui.notify("info", sayAi("aiNoMask"));

  const status = await aiStatus();
  if (status && !aiReady(status)) {
    const what = !status.runtime ? "ONNX Runtime" : "EdgeTAM";
    return bobine.ui.notify("info", sayAi("aiMissing", { what }));
  }
  const { fps: mediaFps, tolerance } = mediaRate(media);
  const range = clipRange(found);
  const fps = Math.min(request.fps ?? AI_FPS, mediaFps, 30);
  const start = snapTime(Math.min(Math.max(request.from, range.start), range.end), mediaFps);
  const end = Math.min(request.to ?? range.end, range.end);
  const timing = timingOf(found.clip, speedRate(found.clip));
  const source = { width: media.info.width, height: media.info.height };
  const base = pathAt(mask.path, localAt(timing, start) ?? 0);
  const session = `${found.clip.id}|${mask.id}|${start}`;

  beginJob({
    clip: found.clip.id,
    name: fileName(media.path) || found.clip.id,
    action: "mask",
    progress: null,
    started: Date.now(),
    cancelling: false,
  });
  let frames: AiMaskFrame[] = [];
  let frame: Frame | null = null;
  try {
    // Lots qui se recouvrent d'une image : la dernière suivie porte le tracé de repli si le
    // programme natif a perdu sa mémoire entre deux appels (arrêt après 60 s sans appel).
    let from = start;
    while (from < end - tolerance) {
      const to = Math.min(end, from + AI_LOT / fps);
      const lot = await bobine.media.frames({
        media: media.id,
        from,
        to,
        width: BOX,
        height: BOX,
        format: "rgba",
        fps,
      });
      computing();
      frame = { source, fit: fitOf(ctx.sequence, source), scale: lot.width / source.width };
      const last = frames[frames.length - 1];
      const outline = last?.path
        ? aiOutline(aiPathToLayer(last.path, frame), frame)
        : aiOutline(base, frame);
      const result = await native<AiMaskResult>("ml_mask_track", {
        frames: lot.header,
        outline,
        session,
        points: request.points ?? AI_POINTS,
        overlap: frames.length > 0,
      });
      frames = mergeAiFrames(frames, result.frames, tolerance);
      const reached = result.frames[result.frames.length - 1]?.t ?? to;
      if (reached <= from + tolerance) break;
      from = reached;
    }
    setBusy(false);
    if (!frame) return;
    const keys = aiKeys(frames, frame, timing);
    const made = aiMaskCommands(found.clip.id, mask, keys);
    if (!made) return bobine.ui.notify("info", sayAi("aiNothing"));
    const lost = frames.filter((f) => f.state === "lost").length;
    const { applied } = await bobine.project.propose({
      label: sayAi("aiLabel"),
      commands: made.commands,
    });
    void bobine
      .post({
        type: "mask-ai-done",
        clip: found.clip.id,
        mask: mask.id,
        frames: frames.length,
        lost,
        applied,
      })
      .catch(() => undefined);
    if (!applied) return;
    if (lost > 0) await bobine.ui.notify("info", sayAi("aiLost", { count: lost }));
    else if (made.stride > 1) {
      await bobine.ui.notify("ok", sayAi("aiThinned", { count: made.keys, stride: made.stride }));
    } else await bobine.ui.notify("ok", sayAi("aiDone", { count: formatNumber(made.keys, 0) }));
  } catch (error) {
    if (isCancelled() || error instanceof Cancelled) return;
    if (error instanceof BobineError && error.code === "ml_missing") {
      await bobine.ui.notify("info", sayAi("aiMissing", { what: error.message }));
    } else if (error instanceof BobineError && error.code === "bad_region") {
      await bobine.ui.notify("info", sayAi("aiEmpty"));
    } else await explain(error);
  } finally {
    if (isBusy()) setBusy(false);
  }
}

/** Ce que l'espace peut dire de chaque usage de l'IA (fichiers prêts, à télécharger…). */
export async function aiAvailability(): Promise<Record<AiFeature, AiAvailability>> {
  const [status, states] = await Promise.all([aiStatus(), resourceStates()]);
  return {
    mask: availabilityOf("mask", states, status),
    match: availabilityOf("match", states, status),
  };
}

async function postStatus(): Promise<void> {
  const [status, availability] = await Promise.all([aiStatus(), aiAvailability()]);
  await bobine.post({ type: "mask-ai-status", status, availability }).catch(() => undefined);
}

const FETCH_ERRORS: Record<string, AiTextKey> = {
  refused: "aiRefused",
  wait: "aiRefused",
  network: "aiNetwork",
  cancelled: "aiCancelled",
  disk_full: "aiDiskFull",
  unknown_method: "aiNeedsUpdate",
};

/** Télécharge par Bobine les fichiers d'un usage (geste de l'utilisateur), puis redit l'état. */
export async function fetchAi(feature: AiFeature): Promise<boolean> {
  // L'avancement passe à l'espace, au plus quatre fois par seconde.
  let last = 0;
  const stop = onResourceProgress(() => {
    if (Date.now() - last < 250) return;
    last = Date.now();
    void postStatus();
  });
  const error = await fetchFeature(feature);
  stop();
  await postStatus();
  if (error === null) return true;
  await bobine.ui
    .notify("info", sayAi(FETCH_ERRORS[error] ?? "aiFetchFailed", { code: error }))
    .catch(() => undefined);
  return false;
}

/** Branche « Masque (IA) » : messages du panneau (`mask-ai-check`, `ai-fetch`, `mask-ai-run`). */
export function registerMaskAi(): void {
  bobine.on("message", (data) => {
    const message = asMaskAiMessage(data);
    if (!message) return;
    if (message.type === "mask-ai-check") void postStatus();
    if (message.type === "ai-fetch") void fetchAi(message.feature);
    if (message.type === "mask-ai-run") {
      void context()
        .then((ctx) => (ctx ? runMaskAi(ctx, message) : undefined))
        .catch((error: unknown) => console.error(error));
    }
  });
}
