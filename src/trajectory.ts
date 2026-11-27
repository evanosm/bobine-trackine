// Trajectoire (fonctions pures, testées) : ce que produit un calcul de Trackine, des valeurs de
// position, rotation et échelle au fil du temps, séparé de la façon de l'appliquer. Aujourd'hui
// elle devient les images clés du clip lui-même (`applyToClip`) ; elle pourra aussi animer un
// objet nul auquel on lie d'autres clips, sans rien recalculer.
import type { PluginCommand, Vec2 } from "@bobine/plugin-sdk";
import { keyframeCommands, type Sample, simplifyNumber, simplifyVec, TOLERANCE } from "./keyframes";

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
  const s = simplified(t);
  return keyframeCommands(clip, [
    { prop: "position", samples: s.position },
    ...(s.rotation ? [{ prop: "rotation" as const, samples: s.rotation }] : []),
    ...(s.scale ? [{ prop: "scale" as const, samples: s.scale }] : []),
  ]);
}
