// Outil « Accrocher le texte » (logique) : suit la zone du clip vidéo sous un texte et lui donne
// (ou donne à un objet nul) la trajectoire trouvée. La commande « Suivre » sur un texte passe
// aussi par là (`registerPoints`).
import { bobine, type Sequence } from "@bobine/plugin-sdk";
import {
  pinTrajectory,
  regionUnderText,
  type TrackResult,
  textSize,
  trackedPath,
  trustedPoses,
} from "../follow";
import { formatNumber, say } from "../i18n";
import { fpsOf, seconds } from "../model";
import { followOf, type Options } from "../options";
import { analysisFps } from "../stabilize";
import type { Target } from "../target";
import { applyToClip, nullRequest } from "../trajectory";
import { computing, native, registerCommand } from "./job";
import { type Proposal, registerProposer, runWithSettings } from "./proposal";

/** Images analysées au plus : 230 Ko de 640 px par image, 512 Mo par lot de Bobine. */
const MAX_FRAMES = 2000;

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
    fps: analysisFps(to - from, fpsOf(sequence.fps), MAX_FRAMES),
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

/** Branche « Accrocher le texte » : son calcul et sa commande. */
export function registerFollow(): void {
  registerProposer("follow", follow);
  registerCommand("follow", (ctx, target) => runWithSettings(target, ctx.sequence));
}
