// Annuler et refaire dans l'espace (fonctions pures, testées). Deux moitiés :
// - côté espace, la pile des étapes (`UndoStack`) : chaque étape garde l'état local d'avant (calques,
//   réglages, calque choisi) et, une fois annulée, celui d'après ;
// - côté logique, la mémoire des suivis (`createHistory`) : avant le premier changement d'un suivi
//   pendant une étape, la logique garde ses données complètes. Annuler l'étape les remet (et les
//   réécrit dans le dossier du programme natif) ; refaire remet celles d'après.
// L'espace dit à la logique quelle étape commence (`history-step`) avant d'envoyer ses changements :
// tout ce qui change ensuite un suivi, jusqu'à l'étape suivante, en fait partie (un glissé, la
// réanalyse qu'il relance, le résultat d'une analyse). Une étape `null` : rien n'est gardé.

/** Une étape de l'espace. `key` : des changements du même champ, rapprochés, ne font qu'une étape. */
export type Step<S> = {
  id: string;
  label: string;
  key: string | null;
  at: number;
  before: S;
  after: S | null;
};

export type UndoStack<S> = { done: Step<S>[]; undone: Step<S>[] };

export const EMPTY_STACK: UndoStack<never> = { done: [], undone: [] };

/** Étapes gardées au plus ; la plus ancienne part. */
export const UNDO_LIMIT = 100;
/** Délai (ms) sous lequel deux changements du même champ font une seule étape (une saisie). */
export const MERGE_MS = 1500;

/** L'étape `step` prolonge-t-elle la dernière (même champ, peu après) ? */
export function merges<S>(stack: UndoStack<S>, key: string | null, at: number): boolean {
  const top = stack.done[stack.done.length - 1];
  return Boolean(key && top && top.key === key && at - top.at < MERGE_MS);
}

/**
 * Ajoute une étape : ce qui avait été annulé ne se refait plus. Une étape qui prolonge la
 * dernière (`merges`) ne s'ajoute pas : la dernière garde son état d'avant, avance son instant.
 */
export function pushStep<S>(stack: UndoStack<S>, step: Step<S>): UndoStack<S> {
  if (merges(stack, step.key, step.at)) {
    const done = stack.done.slice();
    const top = done[done.length - 1] as Step<S>;
    done[done.length - 1] = { ...top, at: step.at };
    return { done, undone: [] };
  }
  const done = [...stack.done, step].slice(-UNDO_LIMIT);
  return { done, undone: [] };
}

/** Annule la dernière étape (`now` : l'état local actuel, pour la refaire) ; `null` : rien à annuler. */
export function undoStep<S>(
  stack: UndoStack<S>,
  now: S,
): { stack: UndoStack<S>; step: Step<S> } | null {
  const step = stack.done[stack.done.length - 1];
  if (!step) return null;
  const undone = { ...step, after: now };
  return {
    stack: { done: stack.done.slice(0, -1), undone: [...stack.undone, undone] },
    step: undone,
  };
}

/** Refait la dernière étape annulée (`now` : l'état local actuel) ; `null` : rien à refaire. */
export function redoStep<S>(
  stack: UndoStack<S>,
  now: S,
): { stack: UndoStack<S>; step: Step<S> } | null {
  const step = stack.undone[stack.undone.length - 1];
  if (!step) return null;
  const redone = { ...step, before: now, at: 0 };
  return {
    stack: { done: [...stack.done, redone], undone: stack.undone.slice(0, -1) },
    step: redone,
  };
}

// ── Côté logique ─────────────────────────────────────────────────────────────────────────────
type Saved = {
  before: unknown;
  after: unknown;
  read: () => unknown;
  apply: (data: unknown) => void;
};

export type History = {
  /** L'étape qui commence (`null` : ce qui suit ne s'annule pas). */
  mark(id: string | null): void;
  /**
   * Un suivi (`key`) va changer : la première fois pendant l'étape, garde `before` ; `read` lit
   * ses données actuelles, `apply` les remplace (et les garde chez le programme natif).
   */
  remember<T>(key: string, before: T, read: () => T, apply: (data: T) => void): void;
  /** Remet les suivis d'avant l'étape `id` ; vrai s'il y en avait. */
  undo(id: string): boolean;
  /** Remet les suivis d'après l'étape `id` (annulée avant) ; vrai s'il y en avait. */
  redo(id: string): boolean;
};

/** Mémoire des suivis de la logique, `limit` étapes au plus (les plus anciennes partent). */
export function createHistory(limit = UNDO_LIMIT): History {
  let current: string | null = null;
  const steps = new Map<string, Map<string, Saved>>();
  return {
    mark(id) {
      current = id;
    },
    remember(key, before, read, apply) {
      if (current === null) return;
      let saved = steps.get(current);
      if (!saved) {
        saved = new Map();
        steps.set(current, saved);
        while (steps.size > limit) {
          const oldest = steps.keys().next().value;
          if (oldest === undefined) break;
          steps.delete(oldest);
        }
      }
      if (saved.has(key)) return;
      saved.set(key, {
        before,
        after: undefined,
        read: read as () => unknown,
        apply: apply as (data: unknown) => void,
      });
    },
    undo(id) {
      const saved = steps.get(id);
      if (!saved || saved.size === 0) return false;
      // Une étape annulée est close : ce qui suivrait ne s'y ajoute plus.
      if (current === id) current = null;
      for (const s of saved.values()) {
        s.after = s.read();
        s.apply(s.before);
      }
      return true;
    },
    redo(id) {
      const saved = steps.get(id);
      if (!saved || saved.size === 0) return false;
      for (const s of saved.values()) {
        if (s.after === undefined) continue;
        s.before = s.read();
        s.apply(s.after);
      }
      return true;
    },
  };
}
