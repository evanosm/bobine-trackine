// Ce sur quoi Trackine travaille (fonctions pures, testées) : un clip vidéo à stabiliser, ou un
// texte à accrocher à la vidéo posée dessous. Le panneau suit la sélection ; une commande prend
// aussi le clip vidéo sous la tête de lecture.
import type { Project, Sequence } from "@bobine/plugin-sdk";
import { type Found, findClip, isVideoMedia, type Media, mediaOf, videoClipAt } from "./model";
import type { Action } from "./options";

export type Target =
  | { action: "stabilize"; video: Found; media: Media }
  | { action: "follow"; text: Found; video: Found; media: Media };

/** Pourquoi rien n'est possible : clé de texte (`i18n.ts`). */
export type Reason = "panelEmpty" | "noVideo" | "noText" | "notReady" | "still" | "noVideoBelow";

/** Le clip vidéo `found` et son média, s'il est prêt et animé. */
function videoTarget(project: Project, found: Found): Target | { reason: Reason } {
  const media = mediaOf(project, found.clip);
  if (!media) return { reason: "notReady" };
  if (media.info.kind !== "video") return { reason: "still" };
  return { action: "stabilize", video: found, media };
}

/** Le texte `text` et la vidéo dessous au début du texte (les pistes plus bas sont derrière). */
function textTarget(
  project: Project,
  sequence: Sequence,
  text: Found,
): Target | { reason: Reason } {
  const below = videoClipAt(sequence, text.clip.timeline_start, text.trackIndex + 1);
  if (!below) return { reason: "noVideoBelow" };
  const video = videoTarget(project, below);
  if ("reason" in video) return video;
  return { action: "follow", text, video: below, media: video.media };
}

/** Panneau : un texte sélectionné s'accroche, sinon un clip vidéo sélectionné se stabilise. */
export function panelTarget(
  project: Project,
  sequence: Sequence,
  selected: string[],
): Target | { reason: Reason } {
  const found = selected.map((id) => findClip(sequence, id)).filter((f) => f !== null);
  const text = found.find((f) => f.clip.source.type === "text");
  if (text) return textTarget(project, sequence, text);
  const video = found.find((f) => isVideoMedia(sequence, f));
  return video ? videoTarget(project, video) : { reason: "panelEmpty" };
}

/**
 * Commande : `follow` prend le texte sélectionné ; `stabilize` le clip vidéo sélectionné, sinon
 * celui sous la tête de lecture (`playhead` en flicks).
 */
export function commandTarget(
  action: Action,
  project: Project,
  sequence: Sequence,
  selected: string[],
  playhead: number,
): Target | { reason: Reason } {
  if (action === "follow") {
    const text = selected
      .map((id) => findClip(sequence, id))
      .find((f) => f?.clip.source.type === "text");
    return text ? textTarget(project, sequence, text) : { reason: "noText" };
  }
  const chosen =
    selected.map((id) => findClip(sequence, id)).find((f) => f && isVideoMedia(sequence, f)) ??
    videoClipAt(sequence, playhead);
  return chosen ? videoTarget(project, chosen) : { reason: "noVideo" };
}
