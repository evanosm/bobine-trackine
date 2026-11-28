// Géométrie du panneau pour les points de suivi (fonctions pures, testées) : où l'image tient dans
// le canvas, quelle poignée est sous le pointeur, et ce qu'un glissé change.
import type { Vec2 } from "@bobine/plugin-sdk";
import { fitSearch, type HalfSize } from "./points";

/** Placement de l'image dans le canvas : `canvas = o + k · source` (pixels). */
export type View = { ox: number; oy: number; k: number };

/** L'image de la source tient dans le canvas, centrée, proportions gardées. */
export function fitView(
  canvas: { width: number; height: number },
  source: { width: number; height: number },
): View {
  const k = Math.min(canvas.width / source.width, canvas.height / source.height);
  return {
    ox: (canvas.width - source.width * k) / 2,
    oy: (canvas.height - source.height * k) / 2,
    k,
  };
}

export const toCanvas = (v: View, p: Vec2): Vec2 => ({ x: v.ox + v.k * p.x, y: v.oy + v.k * p.y });
export const toSource = (v: View, p: Vec2): Vec2 => ({
  x: (p.x - v.ox) / v.k,
  y: (p.y - v.oy) / v.k,
});

/** Un point tel que le panneau le dessine à l'image affichée (`center` = centre du motif). */
export type DrawnPoint = {
  id: string;
  center: Vec2;
  feature: HalfSize;
  search: HalfSize;
  attach: Vec2;
};

export type HandleKind = "move" | "feature" | "search" | "attach";
export type Handle = { point: string; kind: HandleKind };

function corners(c: Vec2, h: HalfSize): Vec2[] {
  return [
    { x: c.x - h.w, y: c.y - h.h },
    { x: c.x + h.w, y: c.y - h.h },
    { x: c.x + h.w, y: c.y + h.h },
    { x: c.x - h.w, y: c.y + h.h },
  ];
}

const near = (a: Vec2, b: Vec2, r: number) => Math.hypot(a.x - b.x, a.y - b.y) <= r;

/**
 * Poignée sous `p` (pixels de la source), `radius` = tolérance du pointeur (pixels de la source).
 * Le point choisi passe d'abord ; puis les coins du motif et de la zone de recherche (dessinés
 * seulement pour le point choisi), l'attache quand elle est décalée du centre, l'intérieur du
 * motif. `attachKey` (Alt enfoncée) : l'intérieur du motif saisit l'attache, pour la décaler.
 */
export function hitTest(
  points: DrawnPoint[],
  p: Vec2,
  radius: number,
  selected: string | null,
  attachKey = false,
): Handle | null {
  const ordered = [
    ...points.filter((q) => q.id === selected),
    ...points.filter((q) => q.id !== selected).reverse(),
  ];
  for (const q of ordered) {
    if (q.id === selected) {
      // Un petit motif à l'écran : ses coins ne mangent pas son milieu (le glisser reste possible).
      const corner = Math.min(radius, 0.5 * Math.min(q.feature.w, q.feature.h));
      if (corners(q.center, q.feature).some((c) => near(c, p, corner))) {
        return { point: q.id, kind: "feature" };
      }
      if (corners(q.center, q.search).some((c) => near(c, p, radius))) {
        return { point: q.id, kind: "search" };
      }
    }
    const attach = { x: q.center.x + q.attach.x, y: q.center.y + q.attach.y };
    const offset = Math.hypot(q.attach.x, q.attach.y);
    if (offset > radius && near(attach, p, radius)) return { point: q.id, kind: "attach" };
    if (Math.abs(p.x - q.center.x) <= q.feature.w && Math.abs(p.y - q.center.y) <= q.feature.h) {
      return { point: q.id, kind: attachKey ? "attach" : "move" };
    }
  }
  return null;
}

/** Plus petit demi-côté d'un motif (pixels de la source). */
export const MIN_FEATURE = 4;

/**
 * Ce que devient le point quand la poignée `kind`, saisie en `from`, est glissée en `to`
 * (pixels de la source). Le motif garde un minimum, la zone de recherche le contient toujours.
 */
export function dragged(point: DrawnPoint, kind: HandleKind, from: Vec2, to: Vec2): DrawnPoint {
  switch (kind) {
    case "move":
      return {
        ...point,
        center: { x: point.center.x + to.x - from.x, y: point.center.y + to.y - from.y },
      };
    case "attach":
      return { ...point, attach: { x: to.x - point.center.x, y: to.y - point.center.y } };
    case "feature": {
      const feature = {
        w: Math.max(MIN_FEATURE, Math.abs(to.x - point.center.x)),
        h: Math.max(MIN_FEATURE, Math.abs(to.y - point.center.y)),
      };
      return { ...point, feature, search: fitSearch(feature, point.search) };
    }
    case "search": {
      const search = { w: Math.abs(to.x - point.center.x), h: Math.abs(to.y - point.center.y) };
      return { ...point, search: fitSearch(point.feature, search) };
    }
  }
}
