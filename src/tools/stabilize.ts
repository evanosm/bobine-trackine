// Outil « Stabiliser » (logique) : calcul d'une trajectoire de correction sur tout le clip,
// proposée en images clés.
import { bobine, type Sequence } from "@bobine/plugin-sdk";
import { say } from "../i18n";
import { fitOf, fpsOf, seconds } from "../model";
import { type Options, stabilizeParams } from "../options";
import { analysisFps, type StabilizeResult, stabilizeTrajectory } from "../stabilize";
import type { Target } from "../target";
import { applyToClip } from "../trajectory";
import { computing, native, registerCommand } from "./job";
import { type Proposal, registerProposer, runWithSettings } from "./proposal";

/**
 * Images analysées au plus : un lot de Bobine pèse 512 Mo au plus (130 Ko par image de 480 px).
 * Au-delà, la cadence d'analyse baisse.
 */
const MAX_FRAMES = 3000;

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
    fps: analysisFps(seconds(clip.duration), fpsOf(sequence.fps), MAX_FRAMES),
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

/** Branche « Stabiliser » : son calcul et sa commande. */
export function registerStabilize(): void {
  registerProposer("stabilize", stabilize);
  registerCommand("stabilize", (ctx, target) => runWithSettings(target, ctx.sequence));
}
