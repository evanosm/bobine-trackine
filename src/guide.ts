// Accueil de l'espace (2.3) : les étapes, ce qu'on en garde dans le navigateur, le clavier et la
// place du texte autour de la zone éclairée. Pur (pas de DOM) : testé ; l'affichage est dans
// `workspace/guide.ts`.
import type { TextKey } from "./i18n";

/** Version de l'accueil : la monter le remontre une fois à tous, après un gros changement. */
export const GUIDE_VERSION = 1;
export const GUIDE_STORE = "trackine.guide";

/** Le temps de la méthode qu'une étape montre (`null` : l'étape d'ouverture). */
export type Phase = "place" | "track" | "check" | null;

export interface GuideStep {
  id: string;
  /** Zone éclairée (sélecteur dans l'espace). */
  target: string;
  title: TextKey;
  text: TextKey;
  phase: Phase;
}

export const GUIDE_STEPS: GuideStep[] = [
  {
    id: "layers",
    target: ".layers",
    title: "guideLayersTitle",
    text: "guideLayersText",
    phase: null,
  },
  {
    id: "stage",
    target: "#stage",
    title: "guideStageTitle",
    text: "guideStageText",
    phase: "place",
  },
  { id: "bar", target: "#bar", title: "guideBarTitle", text: "guideBarText", phase: "track" },
  { id: "time", target: "#time", title: "guideTimeTitle", text: "guideTimeText", phase: "check" },
  { id: "dock", target: ".dock", title: "guideDockTitle", text: "guideDockText", phase: "check" },
];

/** Ce que l'iframe garde (`localStorage`) ; il peut manquer ou refuser. */
export type Store = Pick<Storage, "getItem" | "setItem">;

/** Vu dans cette session quand le navigateur ne garde rien. */
let seenHere = false;

/** L'accueil reste à montrer : jamais vu sur cette machine, ou vu dans une version plus ancienne. */
export function guidePending(store: () => Store): boolean {
  if (seenHere) return false;
  try {
    const seen = Number(store().getItem(GUIDE_STORE) ?? 0);
    return !(seen >= GUIDE_VERSION);
  } catch {
    return true;
  }
}

/** L'accueil est vu (passé ou fini) : il ne revient plus seul. */
export function markGuideSeen(store: () => Store): void {
  seenHere = true;
  try {
    store().setItem(GUIDE_STORE, String(GUIDE_VERSION));
  } catch {
    // Navigateur sans stockage : vu pour cette session seulement.
  }
}

/** Pour les tests : oublie ce qui a été vu dans la session. */
export function resetGuideSession(): void {
  seenHere = false;
}

/** Ce que fait une touche dans l'accueil. */
export type GuideKey = "next" | "prev" | "dismiss" | null;

/**
 * Touches de l'accueil quand il a le clavier : → et Entrée avancent, ← recule, Échap le ferme.
 * Entrée sur un bouton de l'accueil reste au bouton (`onButton`).
 */
export function guideKey(key: string, onButton: boolean): GuideKey {
  if (key === "Escape") return "dismiss";
  if (key === "ArrowRight" || key === "PageDown") return "next";
  if (key === "ArrowLeft" || key === "PageUp") return "prev";
  if (key === "Enter" && !onButton) return "next";
  return null;
}

/** Les étapes dont la zone est à l'écran (une zone cachée ou trop petite est passée). */
export function visibleSteps(
  steps: GuideStep[],
  rectOf: (target: string) => Rect | null,
): GuideStep[] {
  return steps.filter((s) => {
    const r = rectOf(s.target);
    return r !== null && r.width >= 24 && r.height >= 16;
  });
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** La zone éclairée, ramenée dans la vue. */
export function clampRect(r: Rect, view: { width: number; height: number }): Rect {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(view.width, r.x + r.width) - x),
    height: Math.max(0, Math.min(view.height, r.y + r.height) - y),
  };
}

/** Le voile : toute la vue moins la zone (règle pair-impair), pour `clip-path: path()`. */
export function veilPath(r: Rect, view: { width: number; height: number }): string {
  const n = (v: number) => Math.round(v);
  return (
    `M0 0H${n(view.width)}V${n(view.height)}H0Z` +
    `M${n(r.x)} ${n(r.y)}H${n(r.x + r.width)}V${n(r.y + r.height)}H${n(r.x)}Z`
  );
}

/**
 * Où poser le texte de l'étape (taille `box`) : à côté de la zone, du côté qui a la place (droite,
 * dessous, gauche, dessus), sinon dedans, en bas à gauche ; toujours dans la vue, à `gap` du bord.
 */
export function placeBox(
  zone: Rect,
  box: { width: number; height: number },
  view: { width: number; height: number },
  gap = 12,
): { x: number; y: number } {
  const fitsX = (x: number) => x >= gap && x + box.width <= view.width - gap;
  const fitsY = (y: number) => y >= gap && y + box.height <= view.height - gap;
  const clampX = (x: number) => Math.min(Math.max(gap, x), view.width - box.width - gap);
  const clampY = (y: number) => Math.min(Math.max(gap, y), view.height - box.height - gap);
  const right = zone.x + zone.width + gap;
  if (fitsX(right)) return { x: right, y: clampY(zone.y) };
  const below = zone.y + zone.height + gap;
  if (fitsY(below)) return { x: clampX(zone.x), y: below };
  const left = zone.x - gap - box.width;
  if (fitsX(left)) return { x: left, y: clampY(zone.y) };
  const above = zone.y - gap - box.height;
  if (fitsY(above)) return { x: clampX(zone.x), y: above };
  return {
    x: clampX(zone.x + 16),
    y: clampY(zone.y + zone.height - box.height - 16),
  };
}
