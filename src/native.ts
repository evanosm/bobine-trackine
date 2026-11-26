// Méthodes du protocole 1 pas encore typées par le SDK 0.1 : `media.frames` (Bobine décode et
// écrit les images dans le dossier de travail du programme natif) et `native.call`.
import type { Bobine, Method } from "@bobine/plugin-sdk";

export type FramesRequest = {
  clip: string;
  /** Secondes depuis le début du clip. */
  from?: number;
  to?: number;
  /** Boîte dans laquelle l'image est réduite, proportions gardées (jamais agrandie). */
  width: number;
  height: number;
  format: "gray";
  fps: number;
};

/** Chemins relatifs au dossier de travail du programme natif. */
export type Frames = { raw: string; header: string; count: number; width: number; height: number };

// `Method` du SDK 0.1 ne connaît pas encore ces deux méthodes ; Bobine les sert bien.
const FRAMES = "media.frames" as string as Method;
const NATIVE = "native.call" as string as Method;

export function mediaFrames(bobine: Bobine, request: FramesRequest): Promise<Frames> {
  return bobine.call(FRAMES, request) as Promise<Frames>;
}

/** Appelle le programme natif. `timeout` en secondes (10 minutes au plus). */
export function nativeCall<T>(
  bobine: Bobine,
  method: string,
  params: unknown,
  timeout: number,
): Promise<T> {
  return bobine.call(NATIVE, { method, params, timeout }) as Promise<T>;
}
