// Messages de l'espace de suivi (fonctions pures, testées) : la logique dit à l'espace quel clip et
// quel outil montrer (`focus`), lui résume les suivis d'un clip (`summary`, ses calques) et oublie
// le suivi d'un calque supprimé (`layer-clear`).
import { ACTIONS, type Action } from "./options";

/** Id du panneau de l'espace de suivi dans le manifeste (`where: "stage"`). */
export const WORKSPACE = "workspace";

/** Ce que l'espace doit montrer en s'ouvrant : `seq` croît à chaque demande (une seule fois prise). */
export type Focus = {
  seq: number;
  clip: string;
  tool: Action;
  /** Instant du média où se placer (secondes) ; `null` : sous la tête de lecture, sinon au début. */
  time: number | null;
  /** Masque à suivre (outil « Masque »). */
  mask: string | null;
};

/** Outils dont un suivi se garde sur un clip. */
export type KeptTool = "track" | "mask" | "surface" | "camera";
const KEPT: KeptTool[] = ["track", "mask", "surface", "camera"];

/** Un suivi déjà fait sur un clip : un calque de l'espace. */
export type SummaryItem = {
  tool: KeptTool;
  /** Masque suivi (outil « Masque ») et son rang sur le clip (à partir de 1). */
  mask: string | null;
  maskIndex: number;
  /** Nombre de points (outil « Points »). */
  points: number;
  /** Plage couverte (instants du média, secondes) ; `from` = image de départ si rien n'est analysé. */
  from: number;
  to: number;
  /** Images analysées, dont douteuses. */
  analysed: number;
  doubtful: number;
  /** Caméra : résultat de la résolution. */
  status: "solved" | "rotation_only" | "failed" | null;
};

export type WorkspaceMessage =
  | { type: "open"; clip: string; tool: Action; time: number | null; mask: string | null }
  | { type: "focus"; focus: Focus }
  | { type: "summary-get"; clip: string }
  | { type: "summary"; clip: string; items: SummaryItem[] }
  | { type: "layer-clear"; clip: string; tool: KeptTool; mask: string | null }
  /** Une étape d'annulation commence (`null` : ce qui suit ne s'annule pas). */
  | { type: "history-step"; id: string | null }
  /** Annuler ou refaire l'étape `id` dans les suivis gardés par la logique. */
  | { type: "history"; op: "undo" | "redo"; id: string };

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isAction = (v: unknown): v is Action => ACTIONS.includes(v as Action);
const timeOf = (v: unknown): number | null => (isNumber(v) && v >= 0 ? v : null);
const textOf = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

function asFocus(value: unknown): Focus | null {
  if (typeof value !== "object" || value === null) return null;
  const f = value as Record<string, unknown>;
  if (!isNumber(f.seq) || typeof f.clip !== "string" || !isAction(f.tool)) return null;
  return { seq: f.seq, clip: f.clip, tool: f.tool, time: timeOf(f.time), mask: textOf(f.mask) };
}

function asItem(value: unknown): SummaryItem | null {
  if (typeof value !== "object" || value === null) return null;
  const i = value as Record<string, unknown>;
  const tool = KEPT.find((k) => k === i.tool);
  const status = (["solved", "rotation_only", "failed"] as const).find((s) => s === i.status);
  if (!tool || !isNumber(i.from) || !isNumber(i.to) || !isNumber(i.analysed)) return null;
  return {
    tool,
    mask: textOf(i.mask),
    maskIndex: isNumber(i.maskIndex) ? i.maskIndex : 0,
    points: isNumber(i.points) ? i.points : 0,
    from: i.from,
    to: i.to,
    analysed: i.analysed,
    doubtful: isNumber(i.doubtful) ? i.doubtful : 0,
    status: status ?? null,
  };
}

export function asWorkspaceMessage(data: unknown): WorkspaceMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "open" && typeof m.clip === "string" && isAction(m.tool)) {
    return { type: "open", clip: m.clip, tool: m.tool, time: timeOf(m.time), mask: textOf(m.mask) };
  }
  if (m.type === "focus") {
    const focus = asFocus(m.focus);
    return focus ? { type: "focus", focus } : null;
  }
  if (m.type === "summary-get" && typeof m.clip === "string") {
    return { type: "summary-get", clip: m.clip };
  }
  if (m.type === "summary" && typeof m.clip === "string" && Array.isArray(m.items)) {
    const items = m.items.map(asItem).filter((i) => i !== null);
    return { type: "summary", clip: m.clip, items };
  }
  if (m.type === "history-step" && (m.id === null || (typeof m.id === "string" && m.id))) {
    return { type: "history-step", id: m.id };
  }
  if (
    m.type === "history" &&
    (m.op === "undo" || m.op === "redo") &&
    typeof m.id === "string" &&
    m.id
  ) {
    return { type: "history", op: m.op, id: m.id };
  }
  if (m.type === "layer-clear" && typeof m.clip === "string") {
    const tool = KEPT.find((k) => k === m.tool);
    const mask = textOf(m.mask);
    // Un calque de masque nomme toujours son masque.
    if (!tool || (tool === "mask" && !mask)) return null;
    return { type: "layer-clear", clip: m.clip, tool, mask: tool === "mask" ? mask : null };
  }
  return null;
}

/** États d'une image qui ne comptent pas comme analysées (posées à la main) ou qui sont douteuses. */
const SET = new Set(["set"]);
const DOUBTFUL = new Set(["low", "extrapolated", "doubtful"]);

/**
 * Résume des échantillons d'un suivi : plage couverte, images analysées, douteuses. `null` sans
 * aucun échantillon (rien de posé).
 */
export function summarize(
  samples: { t: number; state: string }[],
): Pick<SummaryItem, "from" | "to" | "analysed" | "doubtful"> | null {
  if (samples.length === 0) return null;
  const times = samples.map((s) => s.t);
  const analysed = samples.filter((s) => !SET.has(s.state));
  return {
    from: Math.min(...times),
    to: Math.max(...times),
    analysed: analysed.length,
    doubtful: analysed.filter((s) => DOUBTFUL.has(s.state)).length,
  };
}

/** Points : les échantillons de tous les points comptent, chaque instant une fois. */
export function summarizePoints(
  points: { samples: { t: number; state: string }[] }[],
): Pick<SummaryItem, "from" | "to" | "analysed" | "doubtful"> | null {
  const byTime = new Map<number, string>();
  for (const p of points) {
    for (const s of p.samples) {
      const key = Math.round(s.t * 1000);
      const known = byTime.get(key);
      // Une image douteuse pour un point l'est pour le suivi ; une image analysée passe avant posée.
      if (!known || DOUBTFUL.has(s.state) || (SET.has(known) && !SET.has(s.state))) {
        byTime.set(key, s.state);
      }
    }
  }
  return summarize([...byTime].map(([t, state]) => ({ t: t / 1000, state })));
}
