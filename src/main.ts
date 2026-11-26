// Logique de Trackine : tourne dans l'iframe isolée du plugin. Bobine décode les images
// (`media.frames`), le programme natif calcule (`native.call`), le plugin propose des images clés
// (`project.propose`) que l'utilisateur applique ou annule.
import { activeSequence, BobineError, bobine, flicks, type Sequence } from "@bobine/plugin-sdk";
import {
  followCommands,
  regionUnderText,
  type TrackResult,
  textSize,
  trustedPoses,
} from "./follow";
import { formatNumber, say } from "./i18n";
import {
  type Found,
  findClip,
  fitOf,
  isVideoMedia,
  mediaSize,
  seconds,
  videoClipAt,
} from "./model";
import { mediaFrames, nativeCall } from "./native";
import { analysisFps, type StabilizeResult, stabilizeCommands } from "./stabilize";

type Settings = { smoothing: number; autocrop: boolean; followScale: boolean };

/** Délai d'un calcul natif : 10 minutes, le plafond de Bobine. */
const NATIVE_TIMEOUT_S = 600;

async function settings(): Promise<Settings> {
  const s = await bobine.settings.get();
  return {
    smoothing: typeof s.smoothing === "number" ? s.smoothing : 50,
    autocrop: typeof s.autocrop === "boolean" ? s.autocrop : true,
    followScale: typeof s["follow-scale"] === "boolean" ? s["follow-scale"] : false,
  };
}

/** Projet, séquence active et sélection, ou `null` sans projet ouvert. */
async function context() {
  const [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  const sequence = activeSequence(project);
  if (!project || !sequence) return null;
  return { project, sequence, selection };
}

/** Le clip vidéo sélectionné, sinon celui sous la tête de lecture. */
function chosenVideo(sequence: Sequence, selected: string[], playhead: number): Found | null {
  for (const id of selected) {
    const found = findClip(sequence, id);
    if (found && isVideoMedia(sequence, found)) return found;
  }
  return videoClipAt(sequence, flicks(playhead));
}

/** Une erreur connue de Bobine ou du programme natif devient un message clair, sinon remonte. */
async function explain(error: unknown, known: Record<string, string>): Promise<void> {
  if (error instanceof BobineError && known[error.code]) {
    await bobine.ui.notify("info", known[error.code] as string);
    return;
  }
  throw error;
}

bobine.command("stabilize", async () => {
  const ctx = await context();
  if (!ctx) return;
  const { project, sequence, selection } = ctx;
  const found = chosenVideo(sequence, selection.clips, selection.playhead);
  if (!found) return bobine.ui.notify("info", say("noVideo"));
  const { clip } = found;
  const source = mediaSize(project, clip);
  if (!source) return bobine.ui.notify("info", say("notReady"));
  const options = await settings();

  try {
    const frames = await mediaFrames(bobine, {
      clip: clip.id,
      width: 480,
      height: 480,
      format: "gray",
      fps: analysisFps(seconds(clip.duration)),
    });
    const result = await nativeCall<StabilizeResult>(
      bobine,
      "stabilize",
      {
        frames: frames.header,
        smoothing: options.smoothing / 100,
        max_zoom: options.autocrop ? 1.5 : 1,
      },
      NATIVE_TIMEOUT_S,
    );
    const commands = stabilizeCommands(clip, result, source, fitOf(sequence, source));
    if (commands.length === 0) return;
    const { applied } = await bobine.project.propose({ label: say("stabilizeLabel"), commands });
    if (!applied) return;
    let text = !options.autocrop
      ? say("noCrop")
      : result.zoom_capped
        ? say("edgesLeft", { needed: Math.round(result.needed_zoom * 100) })
        : say("stabilized", { zoom: Math.round(result.zoom * 100) });
    if (result.unreliable > 0) text += say("unreliable", { count: result.unreliable });
    await bobine.ui.notify("ok", text);
  } catch (error) {
    await explain(error, { not_ready: say("notReady") });
  }
});

bobine.command("follow", async () => {
  const ctx = await context();
  if (!ctx) return;
  const { project, sequence, selection } = ctx;
  const text = selection.clips
    .map((id) => findClip(sequence, id))
    .find((f) => f?.clip.source.type === "text");
  if (text?.clip.source.type !== "text") return bobine.ui.notify("info", say("noText"));
  // La vidéo du dessous : les pistes après celle du texte sont dessinées derrière lui.
  const below = videoClipAt(sequence, text.clip.timeline_start, text.trackIndex + 1);
  if (!below) return bobine.ui.notify("info", say("noVideoBelow"));
  const video = below.clip;
  const source = mediaSize(project, video);
  if (!source) return bobine.ui.notify("info", say("notReady"));
  const options = await settings();

  // Durée suivie : celle du texte, dans les limites du clip vidéo (secondes depuis son début).
  const from = seconds(text.clip.timeline_start - video.timeline_start);
  const to = Math.min(
    seconds(text.clip.timeline_start + text.clip.duration - video.timeline_start),
    seconds(video.duration),
  );
  try {
    const frames = await mediaFrames(bobine, {
      clip: video.id,
      from,
      to,
      width: 640,
      height: 640,
      format: "gray",
      fps: analysisFps(to - from),
    });
    const box = textSize(text.clip.source.text, text.clip.source.style);
    const rect = regionUnderText(sequence, text.clip, box, video, source, frames);
    const result = await nativeCall<TrackResult>(
      bobine,
      "track_region",
      { frames: frames.header, rect, scale: options.followScale },
      NATIVE_TIMEOUT_S,
    );
    const { poses, stopped } = trustedPoses(result);
    if (poses.length < 2) return bobine.ui.notify("info", say("lostAtStart"));
    const commands = followCommands(
      sequence,
      text.clip,
      video,
      source,
      result,
      poses,
      options.followScale,
    );
    if (commands.length === 0) return;
    // Dit tout de suite où le suivi s'arrête : la proposition attend la réponse de l'utilisateur.
    const last = poses[poses.length - 1];
    if (stopped && last) {
      const at = seconds(flicks(last.t) - (text.clip.timeline_start - video.timeline_start));
      await bobine.ui.notify("info", say("followStopped", { at: formatNumber(at) }));
    }
    const { applied } = await bobine.project.propose({ label: say("followLabel"), commands });
    if (applied && !stopped) await bobine.ui.notify("ok", say("followed"));
  } catch (error) {
    await explain(error, {
      not_ready: say("notReady"),
      too_uniform: say("tooUniform"),
      bad_region: say("badRegion"),
    });
  }
});
