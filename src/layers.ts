// Calques de suivi de l'espace (fonctions pures, testées). Chaque suivi d'un clip est un calque :
// les points, la surface, la caméra, la stabilisation, et un calque par masque du clip. Les suivis
// eux-mêmes vivent dans la logique (résumés par `summary`) ; ici on ne tient que leur liste, leur
// ordre et leur affichage (nom, couleur, œil, cadenas), gardés par clip dans le navigateur.
import type { KeptTool, SummaryItem } from "./workspaceMessages";

export type LayerKind = KeptTool | "stabilize";
export const LAYER_KINDS: LayerKind[] = ["track", "surface", "mask", "camera", "stabilize"];

/** Couleurs des calques, dans l'ordre où on les donne (le rouge de l'accent vient en dernier). */
export const LAYER_COLORS = ["blue", "orange", "green", "purple", "yellow", "red"] as const;
export type LayerColor = (typeof LAYER_COLORS)[number];

/** Ce que l'utilisateur a changé sur un calque ; absent = la valeur par défaut. */
export type LayerPrefs = { name?: string; color?: number; hidden?: boolean; locked?: boolean };

/** Ce qu'on garde des calques d'un clip : leur ordre et leurs réglages d'affichage. */
export type SavedLayers = { order: string[]; prefs: Record<string, LayerPrefs> };
export const NO_LAYERS: SavedLayers = { order: [], prefs: {} };

export type Layer = {
  id: string;
  kind: LayerKind;
  /** Masque suivi (calque de masque) et son rang sur le clip, à partir de 1. */
  mask: string | null;
  maskIndex: number;
  /** Nom donné par l'utilisateur (`null` : le nom par défaut, tiré du type). */
  name: string | null;
  /** Rang dans `LAYER_COLORS`. */
  color: number;
  visible: boolean;
  locked: boolean;
  /** Plage suivie (instants du média, secondes) ; `null` tant que rien n'est posé. */
  range: { from: number; to: number } | null;
  analysed: number;
  doubtful: number;
  points: number;
  status: SummaryItem["status"];
};

/** Id d'un calque : le type, ou `mask:<id du masque>`. */
export function layerId(kind: LayerKind, mask: string | null = null): string {
  return kind === "mask" ? `mask:${mask ?? ""}` : kind;
}

export function parseLayerId(id: string): { kind: LayerKind; mask: string | null } | null {
  if (id.startsWith("mask:")) {
    const mask = id.slice(5);
    return mask ? { kind: "mask", mask } : null;
  }
  const kind = LAYER_KINDS.find((k) => k === id && k !== "mask");
  return kind ? { kind, mask: null } : null;
}

/** Première couleur que n'a aucun de ces calques (on recommence au début quand toutes servent). */
function freeColor(used: number[]): number {
  const free = LAYER_COLORS.findIndex((_, i) => !used.includes(i));
  return free === -1 ? used.length % LAYER_COLORS.length : free;
}

/**
 * Calques d'un clip : ceux gardés, dans leur ordre, puis les suivis que la logique connaît et
 * qu'on n'a pas encore listés. Un calque de masque dont le masque a disparu n'apparaît plus.
 */
export function listLayers(saved: SavedLayers, items: SummaryItem[], masks: string[]): Layer[] {
  const ids = [...saved.order];
  for (const item of items) {
    const id = layerId(item.tool, item.mask);
    if (!ids.includes(id)) ids.push(id);
  }
  const layers: Layer[] = [];
  for (const id of ids) {
    const parsed = parseLayerId(id);
    if (!parsed || layers.some((l) => l.id === id)) continue;
    const maskIndex = parsed.mask ? masks.indexOf(parsed.mask) + 1 : 0;
    if (parsed.kind === "mask" && maskIndex === 0) continue;
    const prefs = saved.prefs[id] ?? {};
    const item = items.find((i) => layerId(i.tool, i.mask) === id);
    const color =
      prefs.color !== undefined && prefs.color >= 0 && prefs.color < LAYER_COLORS.length
        ? prefs.color
        : freeColor(layers.map((l) => l.color));
    layers.push({
      id,
      kind: parsed.kind,
      mask: parsed.mask,
      maskIndex,
      name: prefs.name?.trim() || null,
      color,
      visible: !prefs.hidden,
      locked: prefs.locked === true,
      range: item ? { from: item.from, to: item.to } : null,
      analysed: item?.analysed ?? 0,
      doubtful: item?.doubtful ?? 0,
      points: item?.points ?? 0,
      status: item?.status ?? null,
    });
  }
  return layers;
}

/** Ajoute un calque (rien s'il y est déjà) ; il prend une couleur que les autres n'ont pas. */
export function addLayer(saved: SavedLayers, id: string, layers: Layer[]): SavedLayers {
  if (!parseLayerId(id)) return saved;
  const known = layers.find((l) => l.id === id);
  const order = saved.order.includes(id) ? saved.order : [...saved.order, id];
  const color = known?.color ?? freeColor(layers.map((l) => l.color));
  return { order, prefs: { ...saved.prefs, [id]: { color, ...saved.prefs[id] } } };
}

/** Retire un calque de la liste et oublie ses réglages. */
export function removeLayer(saved: SavedLayers, id: string): SavedLayers {
  const prefs = { ...saved.prefs };
  delete prefs[id];
  return { order: saved.order.filter((x) => x !== id), prefs };
}

/** Change l'affichage d'un calque ; un nom vide rend le nom par défaut. */
export function setLayerPrefs(saved: SavedLayers, id: string, patch: LayerPrefs): SavedLayers {
  const next: LayerPrefs = { ...saved.prefs[id], ...patch };
  if (patch.name !== undefined && !patch.name.trim()) delete next.name;
  else if (next.name !== undefined) next.name = next.name.trim().slice(0, 60);
  const order = saved.order.includes(id) ? saved.order : [...saved.order, id];
  return { order, prefs: { ...saved.prefs, [id]: next } };
}

/** Calques qu'on peut encore ajouter : un de chaque type, un par masque du clip. */
export function addableLayers(layers: Layer[], masks: string[]): string[] {
  const ids = LAYER_KINDS.flatMap((kind) =>
    kind === "mask" ? masks.map((m) => layerId("mask", m)) : [layerId(kind)],
  );
  return ids.filter((id) => !layers.some((l) => l.id === id));
}

/** Le calque à choisir quand celui-ci part : le suivant, sinon le précédent. */
export function neighbourOf(layers: Layer[], id: string): Layer | null {
  const i = layers.findIndex((l) => l.id === id);
  if (i === -1) return layers[0] ?? null;
  return layers[i + 1] ?? layers[i - 1] ?? null;
}

/** Réglages gardés, s'ils ont la forme attendue (ce qu'on a écrit nous-mêmes, mais relu). */
export function asSavedLayers(value: unknown): SavedLayers {
  if (typeof value !== "object" || value === null) return NO_LAYERS;
  const v = value as Record<string, unknown>;
  const order = Array.isArray(v.order)
    ? v.order.filter((id): id is string => typeof id === "string" && parseLayerId(id) !== null)
    : [];
  const prefs: Record<string, LayerPrefs> = {};
  if (typeof v.prefs === "object" && v.prefs !== null) {
    for (const [id, raw] of Object.entries(v.prefs as Record<string, unknown>)) {
      if (!parseLayerId(id) || typeof raw !== "object" || raw === null) continue;
      const p = raw as Record<string, unknown>;
      const one: LayerPrefs = {};
      if (typeof p.name === "string" && p.name.trim()) one.name = p.name.trim().slice(0, 60);
      if (typeof p.color === "number" && Number.isInteger(p.color)) one.color = p.color;
      if (p.hidden === true) one.hidden = true;
      if (p.locked === true) one.locked = true;
      prefs[id] = one;
    }
  }
  return { order: [...new Set(order)], prefs };
}
