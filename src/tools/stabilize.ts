// Outil « Stabiliser » (logique). L'analyse (pistes sur tout le clip) est faite une fois et
// gardée par le programme natif ; changer un réglage ou retirer des points ne refait que le
// lissage (`stab_solve`). Position et similitude sortent en images clés ; perspective, maillage,
// obturateur roulant, recadrage masqué et bords synthétisés sortent en rendu (`media.encode`),
// que le clip lit à la place de l'original (proposé, annulable).
import { BobineError, bobine, type Sequence } from "@bobine/plugin-sdk";
import { formatDuration, say } from "../i18n";
import { type Found, fileName, fitOf, fpsOf, type Media, seconds, speedRate } from "../model";
import { asOptions, type Options } from "../options";
import { trackKey } from "../points";
import { analysisFps, type StabilizeResult, stabilizeTrajectory } from "../stabilize";
import { asStabMessage, type StabState, type StabSummary } from "../stabMessages";
import {
  analysisSide,
  detailedFits,
  maxAnalysisFrames,
  type StabSettings,
  stabSettings,
} from "../stabOptions";
import {
  estimatedSeconds,
  frameCount,
  frameSize,
  newSourceIn,
  type RenderHost,
  renderName,
  renderStabilized,
  sourceRange,
} from "../stabRender";
import { panelTarget, type Target } from "../target";
import { applyToClip } from "../trajectory";
import { history } from "./history";
import {
  beginJob,
  Cancelled,
  computing,
  context,
  explain,
  isBusy,
  isCancelled,
  native,
  registerCommand,
  setBusy,
} from "./job";
import { type Proposal, registerProposer, runWithSettings } from "./proposal";

type Video = { video: Found; media: Media };

/** Pistes retirées, par analyse (la clé change avec le clip, le média et l'analyse détaillée). */
const removedByKey = new Map<string, number[]>();

/** Analyse détaillée seulement si tout le clip tient dans un lot à 960 px (`detailedFits`). */
function fitted(t: Video, options: Options, sequence: Sequence): Options {
  if (!options.detailed) return options;
  const source = { width: t.media.info.width, height: t.media.info.height };
  const duration = seconds(t.video.clip.duration);
  if (detailedFits(source, duration, fpsOf(sequence.fps))) return options;
  return { ...options, detailed: false };
}

/** Cadence d'analyse : celle de la séquence, moins pour un long clip. */
function fpsFor(t: Video, options: Options, sequence: Sequence): number {
  const duration = seconds(t.video.clip.duration);
  const o = fitted(t, options, sequence);
  return analysisFps(duration, fpsOf(sequence.fps), maxAnalysisFrames(o));
}

/** Clé de l'analyse : clip, média, plage lue, taille et cadence d'analyse. */
function analysisKey(t: Video, options: Options, sequence: Sequence): string {
  const { clip } = t.video;
  const media = trackKey(clip.id, {
    path: t.media.path,
    fingerprint: t.media.fingerprint,
    width: t.media.info.width,
    height: t.media.info.height,
    duration: t.media.info.duration,
  });
  const fps = fpsFor(t, options, sequence);
  const side = analysisSide(fitted(t, options, sequence));
  return `${media}|stab|${side}|${fps}|${clip.source_in}|${clip.duration}`;
}

function settingsOf(key: string, options: Options): StabSettings {
  return stabSettings(options, removedByKey.get(key) ?? []);
}

type Solved = StabilizeResult & {
  keyframes: boolean;
  cropped: number;
  uncovered: number;
  readout: number;
};

const isMissing = (error: unknown) => error instanceof BobineError && error.code === "no_analysis";

/** Analyse le clip (images en gris) et la garde sous `key`. */
async function analyze(t: Video, options: Options, sequence: Sequence, key: string): Promise<void> {
  const { detailed } = fitted(t, options, sequence);
  const side = analysisSide({ detailed });
  const frames = await bobine.media.frames({
    clip: t.video.clip.id,
    width: side,
    height: side,
    format: "gray",
    fps: fpsFor(t, options, sequence),
  });
  computing();
  await native("stab_analyze", { frames: frames.header, key, detailed });
  removedByKey.set(key, []);
}

/** Lissage et cadrage pour ces réglages ; analyse d'abord si le programme natif ne l'a plus. */
async function solve(t: Video, options: Options, sequence: Sequence): Promise<Solved> {
  const key = analysisKey(t, options, sequence);
  try {
    return await native<Solved>("stab_solve", { key, settings: settingsOf(key, options) });
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  await analyze(t, options, sequence, key);
  return native<Solved>("stab_solve", { key, settings: settingsOf(key, options) });
}

/** Bobine, vu par le rendu (`stabRender.ts`). */
const host: RenderHost = {
  frames: (request) => bobine.media.frames(request),
  call: <T>(method: string, params: unknown) => native<T>(method, params),
  encodeBegin: (request) => bobine.media.encode.begin(request),
  encodeAppend: (request) => bobine.media.encode.append(request),
  encodeFinish: (request) => bobine.media.encode.finish(request),
  encodeCancel: (request) => bobine.media.encode.cancel(request),
};

/** Les mots de fin : recadrage, bords, images floues. */
function doneText(options: Options, solved: Solved): string {
  let done =
    options.framing === "none"
      ? say("noCrop")
      : options.framing === "synthesize"
        ? say("stabilizedSynth")
        : solved.zoom_capped
          ? say("edgesLeft")
          : options.framing === "crop"
            ? say("stabilizedCrop", { lost: Math.round(solved.cropped * 100) })
            : say("stabilized", { zoom: Math.round(solved.zoom * 100) });
  if (solved.unreliable > 0) done += say("unreliable", { count: solved.unreliable });
  return done;
}

async function stabilize(
  target: Extract<Target, { action: "stabilize" }>,
  options: Options,
  sequence: Sequence,
): Promise<Proposal> {
  const { clip } = target.video;
  const solved = await solve(target, options, sequence);
  if (solved.keyframes) {
    const source = { width: target.media.info.width, height: target.media.info.height };
    const path = stabilizeTrajectory(clip, solved, source, fitOf(sequence, source));
    return {
      label: say("stabilizeLabel"),
      commands: applyToClip(clip.id, path),
      done: doneText(options, solved),
    };
  }
  // Rendu : durée annoncée, puis lots d'images en couleur.
  const key = analysisKey(target, options, sequence);
  const settings = settingsOf(key, options);
  const { info } = target.media;
  const rate = speedRate(clip);
  const frame = frameSize(info);
  const range = sourceRange(clip, info, rate);
  const frames = frameCount(range, fpsOf(info.fps) || 30);
  const measure = await native<{ seconds_per_frame: number }>("stab_estimate", {
    key,
    settings,
    width: frame.width,
    height: frame.height,
  });
  await bobine.ui.notify(
    "info",
    say("renderAnnounce", {
      time: formatDuration(estimatedSeconds(frames, measure.seconds_per_frame, frame)),
      frames,
    }),
  );
  computing();
  // Le bouton Annuler se lit à chaque étape du rendu.
  const signal = {
    get cancelled() {
      return isCancelled();
    },
  };
  const { media, first } = await renderStabilized(
    host,
    {
      media: target.media.id,
      range,
      fps: info.fps,
      frame,
      key,
      settings,
      offset: seconds(clip.source_in),
      rate,
      name: renderName(target.media.path, say("renderSuffix")),
    },
    measure.seconds_per_frame,
    signal,
  );
  return {
    label: say("stabilizeLabel"),
    commands: [
      { type: "ReplaceClipMedia", clip: clip.id, media, source_in: newSourceIn(clip, first) },
    ],
    done: doneText(options, solved) + say("renderDone"),
  };
}

// ── Panneau : points suivis, points retirés, résumé du réglage ───────────────────────────────
function summaryOf(solved: Solved): StabSummary {
  return {
    keyframes: solved.keyframes,
    zoom: solved.zoom,
    zoom_capped: solved.zoom_capped,
    cropped: solved.cropped,
    uncovered: solved.uncovered,
    readout: solved.readout,
  };
}

type PointsReply =
  | { analyzed: false }
  | { analyzed: true; points: { id: number; x: number; y: number; agrees: boolean }[] };

/** Envoie au panneau l'état du stabilisateur pour ce clip, ces réglages et cet instant (média). */
async function look(t: Video, options: Options, sequence: Sequence, time: number): Promise<void> {
  const key = analysisKey(t, options, sequence);
  const { clip } = t.video;
  const local = (time - seconds(clip.source_in)) / speedRate(clip);
  const reply = await native<PointsReply>("stab_points", { key, t: local });
  const solved = reply.analyzed
    ? await native<Solved>("stab_solve", { key, settings: settingsOf(key, options) })
    : null;
  const state: StabState = {
    type: "stab-state",
    clip: clip.id,
    analyzed: reply.analyzed,
    points: reply.analyzed ? reply.points : [],
    removed: removedByKey.get(key) ?? [],
    summary: solved ? summaryOf(solved) : null,
  };
  await bobine.post(state);
}

/** Analyse seule, demandée par le panneau (pour choisir les points avant de stabiliser). */
async function analyzeOnly(t: Video, options: Options, sequence: Sequence): Promise<void> {
  if (isBusy()) return bobine.ui.notify("info", say("busy"));
  beginJob({
    clip: t.video.clip.id,
    name: fileName(t.media.path) || t.video.clip.id,
    action: "stabilize",
    progress: null,
    started: Date.now(),
    cancelling: false,
  });
  try {
    await analyze(t, options, sequence, analysisKey(t, options, sequence));
    setBusy(false);
    await bobine.ui.notify("ok", say("stabAnalyzed"));
  } catch (error) {
    if (isCancelled() || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else await explain(error);
  } finally {
    if (isBusy()) setBusy(false);
  }
}

function registerPanelMessages(): void {
  bobine.on("message", (data) => {
    const message = asStabMessage(data, asOptions);
    if (!message || message.type === "stab-state") return;
    void (async () => {
      const ctx = await context();
      if (!ctx) return;
      const target = panelTarget(ctx.project, ctx.sequence, [message.clip]);
      if ("reason" in target || target.action !== "stabilize") return;
      const { options } = message;
      const key = analysisKey(target, options, ctx.sequence);
      if (message.type === "stab-remove" || message.type === "stab-restore") {
        // Annuler dans l'espace : la liste des points retirés d'avant, puis l'aperçu redemandé.
        const { sequence } = ctx;
        history.remember(
          `stab|${key}`,
          removedByKey.get(key) ?? [],
          () => removedByKey.get(key) ?? [],
          (ids) => {
            removedByKey.set(key, ids);
            if (!isBusy())
              void look(target, options, sequence, message.time).catch(() => undefined);
          },
        );
      }
      if (message.type === "stab-analyze") {
        await analyzeOnly(target, options, ctx.sequence);
      } else if (message.type === "stab-remove") {
        const removed = new Set([...(removedByKey.get(key) ?? []), ...message.ids]);
        removedByKey.set(key, [...removed]);
      } else if (message.type === "stab-restore") {
        removedByKey.set(key, []);
      }
      // Un calcul en cours occupe le programme natif : le panneau redemandera.
      if (!isBusy()) await look(target, options, ctx.sequence, message.time);
    })().catch((error: unknown) => {
      if (!isMissing(error)) console.error(error);
    });
  });
}

/** Branche « Stabiliser » : son calcul, sa commande et les messages de son panneau. */
export function registerStabilize(): void {
  registerProposer("stabilize", stabilize);
  registerCommand("stabilize", (ctx, target) => runWithSettings(target, ctx.sequence));
  registerPanelMessages();
}
