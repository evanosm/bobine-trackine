import { describe, expect, it } from "vitest";
import { asWorkspaceMessage, summarize, summarizePoints } from "../src/workspaceMessages";

describe("messages de l'espace de suivi", () => {
  it("une demande d'ouverture garde le clip, l'outil, l'instant et le masque", () => {
    expect(
      asWorkspaceMessage({ type: "open", clip: "c1", tool: "mask", time: 1.5, mask: "m2" }),
    ).toEqual({ type: "open", clip: "c1", tool: "mask", time: 1.5, mask: "m2" });
    expect(asWorkspaceMessage({ type: "open", clip: "c1", tool: "track" })).toEqual({
      type: "open",
      clip: "c1",
      tool: "track",
      time: null,
      mask: null,
    });
  });

  it("un outil inconnu ou un instant négatif ne passent pas", () => {
    expect(asWorkspaceMessage({ type: "open", clip: "c1", tool: "warp" })).toBeNull();
    const focus = asWorkspaceMessage({
      type: "focus",
      focus: { seq: 3, clip: "c1", tool: "surface", time: -2, mask: "" },
    });
    expect(focus).toEqual({
      type: "focus",
      focus: { seq: 3, clip: "c1", tool: "surface", time: null, mask: null },
    });
  });

  it("le résumé d'un clip ne garde que les suivis bien formés", () => {
    const message = asWorkspaceMessage({
      type: "summary",
      clip: "c1",
      items: [
        { tool: "track", from: 0, to: 2, analysed: 40, doubtful: 3, points: 2 },
        { tool: "stabilize", from: 0, to: 2, analysed: 40 },
        { tool: "camera", from: 0, to: 4, analysed: 0, status: "solved" },
      ],
    });
    expect(message?.type === "summary" && message.items.map((i) => i.tool)).toEqual([
      "track",
      "camera",
    ]);
  });
});

describe("résumé d'un suivi pour le lanceur", () => {
  it("plage couverte, images analysées et douteuses ; une image posée n'est pas analysée", () => {
    expect(
      summarize([
        { t: 1, state: "set" },
        { t: 1.04, state: "tracked" },
        { t: 1.08, state: "low" },
        { t: 1.12, state: "tracked" },
      ]),
    ).toEqual({ from: 1, to: 1.12, analysed: 3, doubtful: 1 });
  });

  it("rien de posé : pas de résumé", () => {
    expect(summarize([])).toBeNull();
  });

  it("points : chaque instant compte une fois, douteux s'il l'est pour un point", () => {
    const result = summarizePoints([
      {
        samples: [
          { t: 0, state: "set" },
          { t: 0.5, state: "tracked" },
        ],
      },
      {
        samples: [
          { t: 0, state: "tracked" },
          { t: 0.5, state: "extrapolated" },
          { t: 1, state: "tracked" },
        ],
      },
    ]);
    expect(result).toEqual({ from: 0, to: 1, analysed: 3, doubtful: 1 });
  });
});

describe("suppression d'un calque", () => {
  it("un calque de masque nomme son masque ; les autres n'en gardent pas", () => {
    expect(
      asWorkspaceMessage({ type: "layer-clear", clip: "c1", tool: "mask", mask: "k1" }),
    ).toEqual({ type: "layer-clear", clip: "c1", tool: "mask", mask: "k1" });
    expect(
      asWorkspaceMessage({ type: "layer-clear", clip: "c1", tool: "track", mask: "k1" }),
    ).toEqual({ type: "layer-clear", clip: "c1", tool: "track", mask: null });
  });

  it("un masque sans id ou un type sans suivi gardé ne passent pas", () => {
    expect(asWorkspaceMessage({ type: "layer-clear", clip: "c1", tool: "mask" })).toBeNull();
    expect(asWorkspaceMessage({ type: "layer-clear", clip: "c1", tool: "stabilize" })).toBeNull();
  });
});

describe("annuler et refaire entre l'espace et la logique", () => {
  it("une étape porte un id, ou null quand ce qui suit ne s'annule pas", () => {
    expect(asWorkspaceMessage({ type: "history-step", id: "ab:3" })).toEqual({
      type: "history-step",
      id: "ab:3",
    });
    expect(asWorkspaceMessage({ type: "history-step", id: null })).toEqual({
      type: "history-step",
      id: null,
    });
    expect(asWorkspaceMessage({ type: "history-step", id: "" })).toBeNull();
  });

  it("annuler ou refaire nomme l'étape ; une autre opération ne passe pas", () => {
    expect(asWorkspaceMessage({ type: "history", op: "redo", id: "ab:3" })).toEqual({
      type: "history",
      op: "redo",
      id: "ab:3",
    });
    expect(asWorkspaceMessage({ type: "history", op: "clear", id: "ab:3" })).toBeNull();
    expect(asWorkspaceMessage({ type: "history", op: "undo" })).toBeNull();
  });
});
