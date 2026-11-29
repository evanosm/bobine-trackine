import { describe, expect, it } from "vitest";
import {
  createHistory,
  EMPTY_STACK,
  MERGE_MS,
  pushStep,
  redoStep,
  type Step,
  UNDO_LIMIT,
  type UndoStack,
  undoStep,
} from "../src/undo";

const step = (id: string, before: string, at = 0, key: string | null = null): Step<string> => ({
  id,
  label: id,
  key,
  at,
  before,
  after: null,
});
const empty = EMPTY_STACK as UndoStack<string>;

describe("pile d'annulation de l'espace", () => {
  it("annuler rend l'état d'avant et garde l'état d'après pour refaire", () => {
    let stack = pushStep(empty, step("s1", "A"));
    const undone = undoStep(stack, "B");
    expect(undone?.step).toMatchObject({ id: "s1", before: "A", after: "B" });
    stack = undone?.stack ?? empty;
    expect(stack.done).toEqual([]);
    const redone = redoStep(stack, "A");
    expect(redone?.step).toMatchObject({ id: "s1", after: "B" });
    expect(redone?.stack.done.map((s) => s.id)).toEqual(["s1"]);
  });

  it("une pile vide n'a rien à annuler ni à refaire (on passe alors la main à Bobine)", () => {
    expect(undoStep(empty, "A")).toBeNull();
    expect(redoStep(empty, "A")).toBeNull();
  });

  it("une nouvelle étape efface ce qui avait été annulé", () => {
    let stack = pushStep(empty, step("s1", "A"));
    stack = undoStep(stack, "B")?.stack ?? empty;
    stack = pushStep(stack, step("s2", "A"));
    expect(stack.undone).toEqual([]);
    expect(redoStep(stack, "C")).toBeNull();
  });

  it("une saisie dans un même champ ne fait qu'une étape, qui garde l'état du début", () => {
    let stack = pushStep(empty, step("s1", "10", 1000, "smoothing"));
    stack = pushStep(stack, step("s2", "15", 1400, "smoothing"));
    stack = pushStep(stack, step("s3", "150", 1900, "smoothing"));
    expect(stack.done).toHaveLength(1);
    expect(stack.done[0]).toMatchObject({ id: "s1", before: "10" });
  });

  it("un autre champ, ou le même champ plus tard, fait une nouvelle étape", () => {
    let stack = pushStep(empty, step("s1", "a", 0, "smoothing"));
    stack = pushStep(stack, step("s2", "b", 100, "threshold"));
    stack = pushStep(stack, step("s3", "c", 100 + MERGE_MS, "threshold"));
    expect(stack.done.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
  });

  it("une étape refaite ne se fond pas dans la saisie qui suit", () => {
    let stack = pushStep(empty, step("s1", "a", Date.now(), "blur"));
    stack = undoStep(stack, "b")?.stack ?? empty;
    stack = redoStep(stack, "a")?.stack ?? empty;
    stack = pushStep(stack, step("s2", "b", Date.now(), "blur"));
    expect(stack.done.map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("la pile garde au plus UNDO_LIMIT étapes, les plus anciennes partent", () => {
    let stack = empty;
    for (let i = 0; i < UNDO_LIMIT + 5; i++) stack = pushStep(stack, step(`s${i}`, String(i)));
    expect(stack.done).toHaveLength(UNDO_LIMIT);
    expect(stack.done[0]?.id).toBe("s5");
  });
});

describe("mémoire des suivis de la logique", () => {
  /** Un suivi factice : ses données et les écritures « chez le programme natif ». */
  const track = (initial: string) => {
    const t = { data: initial, saved: [] as string[] };
    return {
      t,
      change(h: ReturnType<typeof createHistory>, key: string, next: string) {
        h.remember(
          key,
          t.data,
          () => t.data,
          (d) => {
            t.data = d;
            t.saved.push(d);
          },
        );
        t.data = next;
      },
    };
  };

  it("un glissé et la réanalyse qu'il relance s'annulent d'un coup", () => {
    const h = createHistory();
    const p = track("départ");
    h.mark("drag");
    p.change(h, "points", "point déplacé");
    p.change(h, "points", "réanalysé");
    expect(h.undo("drag")).toBe(true);
    expect(p.t.data).toBe("départ");
    // Les données remises sont réécrites (le programme natif garde le suivi annulé).
    expect(p.t.saved).toEqual(["départ"]);
    expect(h.redo("drag")).toBe(true);
    expect(p.t.data).toBe("réanalysé");
  });

  it("deux étapes s'annulent dans l'ordre, chacune vers son propre état d'avant", () => {
    const h = createHistory();
    const p = track("0");
    h.mark("s1");
    p.change(h, "points", "1");
    h.mark("s2");
    p.change(h, "points", "2");
    h.undo("s2");
    expect(p.t.data).toBe("1");
    h.undo("s1");
    expect(p.t.data).toBe("0");
    h.redo("s1");
    h.redo("s2");
    expect(p.t.data).toBe("2");
  });

  it("une étape qui change plusieurs suivis (un calque et sa surface) les remet tous", () => {
    const h = createHistory();
    const a = track("a0");
    const b = track("b0");
    h.mark("s1");
    a.change(h, "points", "a1");
    b.change(h, "surface", "b1");
    h.undo("s1");
    expect([a.t.data, b.t.data]).toEqual(["a0", "b0"]);
  });

  it("sans étape (analyse de tout le clip), rien n'est gardé ni annulable", () => {
    const h = createHistory();
    const p = track("avant");
    h.mark(null);
    p.change(h, "camera", "résolue");
    expect(h.undo("s1")).toBe(false);
    expect(p.t.data).toBe("résolue");
  });

  it("une étape annulée est close : un changement qui arrive ensuite ne s'y mêle pas", () => {
    const h = createHistory();
    const p = track("0");
    h.mark("s1");
    p.change(h, "points", "1");
    h.undo("s1");
    p.change(h, "points", "x");
    h.redo("s1");
    expect(p.t.data).toBe("1");
  });

  it("la mémoire garde au plus `limit` étapes", () => {
    const h = createHistory(2);
    const p = track("0");
    for (const id of ["s1", "s2", "s3"]) {
      h.mark(id);
      p.change(h, "points", id);
    }
    expect(h.undo("s1")).toBe(false);
    expect(h.undo("s3")).toBe(true);
  });
});
