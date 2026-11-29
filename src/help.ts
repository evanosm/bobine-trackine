// Aide de l'espace : la fiche des raccourcis, tirée de la table du clavier (`KEY_BINDINGS`), et le
// nom affiché d'une touche. Pur (pas de DOM) : testé.
import { say, type TextKey } from "./i18n";
import {
  type EditMode,
  KEY_BINDINGS,
  type KeyAction,
  type KeyBinding,
  MODE_KEYS,
} from "./stageGeometry";

/** Le système est un Mac (Cmd plutôt que Ctrl). */
export const MAC = typeof navigator !== "undefined" && /mac/i.test(navigator.platform ?? "");

const MODE_TEXT: Record<EditMode, TextKey> = {
  select: "modeSelect",
  point: "modePoint",
  surface: "modeSurface",
  exclude: "modeExclude",
  hand: "modeHand",
  zoom: "modeZoom",
};

const NAMED: Record<string, () => string> = {
  ArrowLeft: () => "←",
  ArrowRight: () => "→",
  Escape: () => say("keyEscape"),
  Delete: () => say("keyDelete"),
  Backspace: () => "⌫",
};

/** Nom d'une touche de la table : « Maj+T », « Cmd+Z » (Ctrl hors Mac), « ← ». */
export function keyLabel(b: KeyBinding, mac = MAC): string {
  const base = NAMED[b.key]?.() ?? (b.key.length === 1 ? b.key.toUpperCase() : b.key);
  const parts: string[] = [];
  if (b.mod === "mod") parts.push(mac ? "Cmd" : "Ctrl");
  if (b.mod === "ctrl") parts.push("Ctrl");
  if (b.shift === true) parts.push(say("keyShift"));
  parts.push(base);
  return parts.join("+");
}

/** Ce que fait une action, en une ligne de la fiche. */
export function actionText(a: KeyAction): TextKey {
  switch (a.type) {
    case "mode":
      return MODE_TEXT[a.mode];
    case "track":
      if (a.steps === null) return a.direction === "forward" ? "analyzeForward" : "analyzeBack";
      return a.direction === "forward" ? "analyzeForwardOne" : "analyzeBackOne";
    case "step":
      return Math.abs(a.frames) === 1 ? "keyFrames" : "keyStepTen";
    case "fit":
      return "keyFit";
    case "remove":
      return "keyRemove";
    case "undo":
      return "keyUndo";
    case "redo":
      return "keyRedo";
    case "help":
      return "keyHelp";
    case "close":
      return "keyClose";
  }
}

export interface SheetRow {
  keys: string[];
  text: TextKey;
}

/** La fiche des raccourcis : une ligne par effet, ses touches dans l'ordre de la table. */
export function shortcutSheet(mac = MAC): SheetRow[] {
  const rows: SheetRow[] = [];
  for (const b of KEY_BINDINGS) {
    const text = actionText(b.action);
    const row = rows.find((r) => r.text === text);
    if (row) row.keys.push(keyLabel(b, mac));
    else rows.push({ keys: [keyLabel(b, mac)], text });
  }
  return rows;
}

const same = (a: KeyAction, b: KeyAction) => JSON.stringify(a) === JSON.stringify(b);

/** La touche (lue dans la table) d'une action, pour la citer dans un texte : « T », « Maj+G ». */
export function keyOf(action: KeyAction, mac = MAC): string {
  const b = KEY_BINDINGS.find((k) => same(k.action, action));
  return b ? keyLabel(b, mac) : "";
}

/** Les touches que citent les textes de l'accueil et de l'aide. */
export function keyWords(mac = MAC): Record<string, string> {
  return {
    point: MODE_KEYS.point.toUpperCase(),
    surface: MODE_KEYS.surface.toUpperCase(),
    exclude: MODE_KEYS.exclude.toUpperCase(),
    track: keyOf({ type: "track", direction: "forward", steps: null }, mac),
    back: keyOf({ type: "track", direction: "backward", steps: null }, mac),
    one: keyOf({ type: "track", direction: "forward", steps: 1 }, mac),
    undo: keyOf({ type: "undo" }, mac),
  };
}
