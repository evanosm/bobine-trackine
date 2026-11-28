// Rendu d'un plan stabilisé (fonctions pures et boucle de rendu testée avec un faux hôte) :
// images du média en couleur (`media.frames`, RGBA, chaque image) → programme natif
// (`stab_render`) → encodage (`media.encode`) → nouveau média, que le clip lira à la place de
// l'original (`ReplaceClipMedia`, proposé ensuite : annulable, l'original reste dans le projet).
import {
  BobineError,
  type Clip,
  type EncodeAppended,
  type EncodeAppendRequest,
  type EncodeBeginRequest,
  type EncodeFinished,
  type EncodeSession,
  FLICKS_PER_SECOND,
  type FramesRequest,
  type FramesResult,
} from "@bobine/plugin-sdk";
import type { StabSettings } from "./stabOptions";

type Rate = { num: number; den: number };

/** Ce dont le rendu a besoin de Bobine (remplacé par un faux dans les tests). */
export type RenderHost = {
  frames(request: FramesRequest): Promise<FramesResult>;
  call<T>(method: string, params: unknown, timeout: number): Promise<T>;
  encodeBegin(request: EncodeBeginRequest): Promise<EncodeSession>;
  encodeAppend(request: EncodeAppendRequest): Promise<EncodeAppended>;
  encodeFinish(request: EncodeSession): Promise<EncodeFinished>;
  encodeCancel(request: EncodeSession): Promise<void>;
};

export type RenderJob = {
  media: string;
  /** Plage du média rendue (secondes, temps du média). */
  range: { from: number; to: number };
  /** Cadence du média (celle du rendu). */
  fps: Rate;
  /** Taille des images reçues de Bobine (1920 px au plus). */
  frame: { width: number; height: number };
  /** Analyse gardée par le programme natif et réglages. */
  key: string;
  settings: StabSettings;
  /** Instant du média où commence le clip (secondes) et sa vitesse. */
  offset: number;
  rate: number;
  name: string;
};

/** Délai maximal d'un appel au programme natif accepté par Bobine (secondes). */
const MAX_TIMEOUT_S = 600;
/** Volume d'un lot d'images demandé à Bobine (son plafond est 512 Mo). */
const LOT_BYTES = 384 * 1024 * 1024;
/** Volume écrit par un appel (lu puis supprimé par `media.encode.append`). */
const CALL_OUT_BYTES = 256 * 1024 * 1024;
/** Plus grand côté des images que Bobine envoie au programme natif. */
export const MAX_FRAME_SIDE = 1920;

export function fpsOf(rate: Rate): number {
  return rate.den > 0 ? rate.num / rate.den : 0;
}

/** Taille des images reçues : la taille du média, réduite pour tenir dans 1920 × 1920. */
export function frameSize(info: { width: number; height: number }): {
  width: number;
  height: number;
} {
  const k = Math.min(1, MAX_FRAME_SIDE / Math.max(info.width, info.height));
  return { width: Math.round(info.width * k), height: Math.round(info.height * k) };
}

/** Plage du média que le clip montre (vitesse constante), une image de plus de chaque côté. */
export function sourceRange(
  clip: Clip,
  info: { duration: number; fps: Rate },
  rate: number,
): { from: number; to: number } {
  const fps = fpsOf(info.fps) || 30;
  const start = clip.source_in / FLICKS_PER_SECOND;
  const end = start + (clip.duration / FLICKS_PER_SECOND) * rate;
  const length = info.duration / FLICKS_PER_SECOND;
  return {
    from: Math.max(0, start - 1 / fps),
    to: length > 0 ? Math.min(length, end + 1 / fps) : end + 1 / fps,
  };
}

/** Nombre d'images du média dans la plage. */
export function frameCount(range: { from: number; to: number }, fps: number): number {
  return Math.max(1, Math.round((range.to - range.from) * fps));
}

/**
 * Lots à demander : chacun rend les images dont l'instant est dans `[outFrom, outTo)` et lit en
 * plus `margin` images de chaque côté (voisines des bords synthétisés). Les bornes tombent entre
 * deux images (une demi-image avant) : deux lots consécutifs ne rendent jamais la même image.
 */
export function renderLots(
  range: { from: number; to: number },
  fps: number,
  frame: { width: number; height: number },
  margin: number,
): { from: number; to: number; outFrom: number; outTo: number }[] {
  const perFrame = frame.width * frame.height * 4;
  const total = Math.max(margin * 2 + 2, Math.min(240, Math.floor(LOT_BYTES / perFrame)));
  const out = Math.max(1, total - 2 * margin);
  const half = 0.5 / fps;
  const lots: { from: number; to: number; outFrom: number; outTo: number }[] = [];
  for (let start = range.from - half; start < range.to - half; start += out / fps) {
    const outFrom = start;
    const outTo = Math.min(range.to - half, start + out / fps);
    lots.push({
      from: Math.max(range.from, outFrom - margin / fps),
      to: Math.min(range.to, outTo + margin / fps),
      outFrom,
      outTo,
    });
  }
  return lots;
}

/** Images rendues par appel : 256 Mo écrits au plus. */
export function framesPerCall(frame: { width: number; height: number }): number {
  return Math.max(1, Math.floor(CALL_OUT_BYTES / (frame.width * frame.height * 4)));
}

/**
 * Durée estimée du rendu (secondes) : le calcul mesuré par image (`stab_estimate`), plus le
 * décodage et l'encodage par Bobine (repère : 15 ms par image 1080p, non mesuré ici).
 */
export function estimatedSeconds(
  frames: number,
  secondsPerFrame: number,
  frame: { width: number; height: number },
): number {
  const io = (0.015 * frame.width * frame.height) / (1920 * 1080);
  return frames * (secondsPerFrame + io);
}

type Rendered = {
  raw: string;
  count: number;
  width: number;
  height: number;
  first_time: number | null;
  last_time: number | null;
};

/**
 * Rend le clip et importe le résultat : renvoie l'id du nouveau média et l'instant (secondes,
 * temps de l'ancien média) de sa première image. En cas d'erreur, la session d'encodage est
 * annulée. `signal.cancelled` (bouton Annuler) arrête le rendu à l'étape suivante.
 */
export async function renderStabilized(
  host: RenderHost,
  job: RenderJob,
  secondsPerFrame: number,
  signal: { cancelled: boolean },
): Promise<{ media: string; first: number }> {
  const fps = fpsOf(job.fps) || 30;
  const total = frameCount(job.range, fps);
  const margin = job.settings.framing === "synthesize" ? job.settings.synth_range : 0;
  const perCall = framesPerCall(job.frame);
  const timeout = Math.min(MAX_TIMEOUT_S, Math.ceil(perCall * secondsPerFrame * 3 + 60));
  const check = () => {
    if (signal.cancelled) throw new BobineError("cancelled", "the render was cancelled");
  };
  let session: string | null = null;
  try {
    let first: number | null = null;
    let done = 0;
    for (const lot of renderLots(job.range, fps, job.frame, margin)) {
      check();
      const frames = await host.frames({
        media: job.media,
        from: lot.from,
        to: lot.to,
        every_frame: true,
        width: MAX_FRAME_SIDE,
        height: MAX_FRAME_SIDE,
        format: "rgba",
      });
      // Les images du lot à rendre, par appels de `perCall` images au plus.
      const step = perCall / fps;
      for (let from = lot.outFrom; from < lot.outTo - 1e-9; from += step) {
        const to = Math.min(lot.outTo, from + step);
        const base = Math.min(1, done / total);
        check();
        const result: Rendered = await host.call<Rendered>(
          "stab_render",
          {
            key: job.key,
            settings: job.settings,
            frames: frames.header,
            from,
            to,
            offset: job.offset,
            rate: job.rate,
            progress: [base, Math.min(perCall / total, 1 - base)],
          },
          timeout,
        );
        check();
        done += result.count;
        if (result.count === 0) continue;
        if (first === null) first = result.first_time;
        if (session === null) {
          ({ session } = await host.encodeBegin({
            width: result.width,
            height: result.height,
            fps: job.fps,
            name: job.name,
            frames: total,
          }));
        }
        await host.encodeAppend({ session, raw: result.raw });
      }
    }
    check();
    if (first === null || session === null) throw new BobineError("no_frames", "nothing rendered");
    const { media } = await host.encodeFinish({ session });
    return { media, first };
  } catch (error) {
    if (session !== null) await host.encodeCancel({ session }).catch(() => undefined);
    throw error;
  }
}

/** Point d'entrée du clip dans le nouveau média (flicks) : il commence à `first` dans l'ancien. */
export function newSourceIn(clip: Clip, first: number): number {
  return Math.max(0, clip.source_in - Math.round(first * FLICKS_PER_SECOND));
}

/** Nom du rendu : celui du média d'origine (sans dossier ni extension) et un suffixe. */
export function renderName(path: string, suffix: string): string {
  const file = path.split(/[\\/]/).pop() ?? "";
  const base = file.replace(/\.[^.]+$/, "").trim() || "plan";
  return `${base} ${suffix}`.slice(0, 120);
}
