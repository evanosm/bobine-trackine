// Images clés posées par Trackine (fonctions pures, testées). Une image clé par image analysée
// serait illisible dans la timeline : on ne garde que celles dont l'interpolation linéaire
// s'écarte de plus d'une tolérance (comme le suivi de Bobine avant le refresh).
import type { CopiedKeyframe, PluginCommand, PropPath, Vec2 } from "@bobine/plugin-sdk";

export type Sample<T> = { time: number; value: T };

/**
 * Garde une image clé dès que l'interpolation linéaire depuis la dernière gardée s'écarte de plus
 * de `tolerance` d'une valeur sautée. La première et la dernière restent toujours.
 */
export function simplify<T>(
  samples: Sample<T>[],
  distance: (a: T, b: T) => number,
  lerp: (a: T, b: T, k: number) => T,
  tolerance: number,
): Sample<T>[] {
  if (samples.length <= 2) return samples.slice();
  const first = samples[0] as Sample<T>;
  const kept: Sample<T>[] = [first];
  let anchor = 0;
  for (let i = 2; i < samples.length; i++) {
    const from = samples[anchor] as Sample<T>;
    const to = samples[i] as Sample<T>;
    const span = Math.max(1, to.time - from.time);
    let fits = true;
    for (let j = anchor + 1; j < i; j++) {
      const s = samples[j] as Sample<T>;
      if (distance(lerp(from.value, to.value, (s.time - from.time) / span), s.value) > tolerance) {
        fits = false;
        break;
      }
    }
    if (!fits) {
      anchor = i - 1;
      kept.push(samples[anchor] as Sample<T>);
    }
  }
  kept.push(samples[samples.length - 1] as Sample<T>);
  return kept;
}

export function simplifyVec(samples: Sample<Vec2>[], tolerance: number): Sample<Vec2>[] {
  return simplify(
    samples,
    (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
    (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }),
    tolerance,
  );
}

export function simplifyNumber(samples: Sample<number>[], tolerance: number): Sample<number>[] {
  return simplify(
    samples,
    (a, b) => Math.abs(a - b),
    (a, b, k) => a + (b - a) * k,
    tolerance,
  );
}

/** Tolérances : 0,25 px de séquence, 0,05 % d'échelle, 0,02°. */
export const TOLERANCE = { position: 0.25, scale: 0.0005, rotation: 0.02 } as const;

export type Track = {
  prop: PropPath;
  samples: Sample<number>[] | Sample<Vec2>[];
};

/**
 * Images clés linéaires des pistes non vides, aux instants relatifs à la première (`start`) :
 * la forme de `PasteKeyframes` et de `project.null.create`. `null` si toutes sont vides.
 */
export function copiedKeys(tracks: Track[]): { start: number; keys: CopiedKeyframe[] } | null {
  const used = tracks.filter((t) => t.samples.length > 0);
  if (used.length === 0) return null;
  const start = Math.min(...used.map((t) => t.samples[0]?.time ?? 0));
  const keys: CopiedKeyframe[] = [];
  for (const track of used) {
    for (const s of track.samples) {
      keys.push({
        prop: track.prop,
        offset: s.time - start,
        value: roundValue(s.value),
        easing: { type: "linear" },
      });
    }
  }
  return { start, keys };
}

/**
 * Une transaction lisible : l'animation existante de chaque propriété touchée est effacée
 * (`ClearAnimation`), puis toutes les images clés sont collées en une seule commande
 * (`PasteKeyframes`), en interpolation linéaire. Tout reste visible et modifiable ensuite.
 */
export function keyframeCommands(clip: string, tracks: Track[]): PluginCommand[] {
  const used = tracks.filter((t) => t.samples.length > 0);
  const copied = copiedKeys(used);
  if (!copied) return [];
  const { start, keys } = copied;
  return [
    ...used.map((t): PluginCommand => ({ type: "ClearAnimation", clip, prop: t.prop, at: start })),
    { type: "PasteKeyframes", clip, at: start, keys },
  ];
}

/** Quatre décimales suffisent (pixels, degrés, échelle) et allègent la transaction. */
function roundValue(v: number | Vec2): number | Vec2 {
  const r = (n: number) => Math.round(n * 10_000) / 10_000;
  return typeof v === "number" ? r(v) : { x: r(v.x), y: r(v.y) };
}
