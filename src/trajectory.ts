// Trajectoire (fonctions pures, testées) : ce que produit un calcul de Trackine, des valeurs de
// position, rotation et échelle au fil du temps, séparé de la façon de l'appliquer : les images
// clés du clip lui-même (`applyToClip`) ou un objet nul animé auquel on lie des clips
// (`nullRequest`, Bobine 0.5).
import type { CopiedKeyframe, PluginCommand, Vec2 } from "@bobine/plugin-sdk";
import {
  copiedKeys,
  keyframeCommands,
  type Sample,
  simplifyNumber,
  simplifyVec,
  TOLERANCE,
  type Track,
} from "./keyframes";

/**
 * Valeurs de transformation d'un calque, instants en flicks depuis le début du clip qui les
 * reçoit. Une propriété absente n'est pas touchée.
 */
export type Trajectory = {
  position: Sample<Vec2>[];
  /** Degrés, sens horaire. */
  rotation?: Sample<number>[];
  scale?: Sample<number>[];
};

/** Une seule valeur par instant (deux images trop proches tombent sur le même instant). */
export function dedupe<T>(samples: Sample<T>[]): Sample<T>[] {
  const out: Sample<T>[] = [];
  for (const s of samples) {
    if (out.length > 0 && out[out.length - 1]?.time === s.time) continue;
    out.push(s);
  }
  return out;
}

/** Trajectoire allégée : seules les images clés que l'interpolation linéaire ne retrouve pas. */
export function simplified(t: Trajectory): Trajectory {
  return {
    position: simplifyVec(dedupe(t.position), TOLERANCE.position),
    ...(t.rotation ? { rotation: simplifyNumber(dedupe(t.rotation), TOLERANCE.rotation) } : {}),
    ...(t.scale ? { scale: simplifyNumber(dedupe(t.scale), TOLERANCE.scale) } : {}),
  };
}

/**
 * Commandes qui posent la trajectoire sur le clip `clip` : son animation de position (et de
 * rotation, d'échelle si présentes) est remplacée par des images clés ordinaires.
 */
export function applyToClip(clip: string, t: Trajectory): PluginCommand[] {
  return keyframeCommands(clip, tracksOf(t));
}

function tracksOf(t: Trajectory): Track[] {
  const s = simplified(t);
  return [
    { prop: "position", samples: s.position },
    ...(s.rotation ? [{ prop: "rotation" as const, samples: s.rotation }] : []),
    ...(s.scale ? [{ prop: "scale" as const, samples: s.scale }] : []),
  ];
}

/**
 * Paramètres de `project.null.create` (Bobine 0.5) : un objet nul animé, auquel les clips
 * `children` sont liés (ils gardent leur image à leur début puis suivent le nul). Temps en
 * flicks ; `keys` relatifs au début du nul, comme `PasteKeyframes`.
 */
export type NullRequest = {
  label: string;
  at: number;
  duration?: number;
  keys: CopiedKeyframe[];
  children: string[];
  /** Instant de la séquence où les enfants gardent leur image (début de chaque clip sinon). */
  parentAt?: number;
};

/**
 * Objet nul qui porte la trajectoire `t` (instants relatifs à `clipStart`, début sur la timeline
 * du clip suivi), de sa première image clé jusqu'à `clipStart + duration`, avec `children` liés.
 * `null` si la trajectoire est vide.
 */
export function nullRequest(
  label: string,
  t: Trajectory,
  clipStart: number,
  duration: number,
  children: string[],
): NullRequest | null {
  const copied = copiedKeys(tracksOf(t));
  if (!copied) return null;
  return {
    label,
    at: clipStart + copied.start,
    duration: Math.max(1, duration - copied.start),
    keys: copied.keys,
    children,
  };
}
