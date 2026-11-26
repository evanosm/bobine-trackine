import { describe, expect, it } from "vitest";
import { keyframeCommands, simplifyNumber, simplifyVec } from "../src/keyframes";

describe("images clés", () => {
  it("une ligne droite se résume à ses deux bouts", () => {
    const samples = Array.from({ length: 30 }, (_, i) => ({ time: i * 10, value: 2 * i }));
    expect(simplifyNumber(samples, 0.01)).toEqual([samples[0], samples[29]]);
  });

  it("un virage garde l'image clé du coude", () => {
    const samples = [0, 1, 2, 3, 4, 5, 6].map((i) => ({
      time: i,
      value: { x: Math.min(i, 3), y: Math.max(0, i - 3) },
    }));
    const kept = simplifyVec(samples, 0.1).map((s) => s.time);
    expect(kept).toEqual([0, 3, 6]);
  });

  it("efface l'animation existante puis colle toutes les images clés en une commande", () => {
    const commands = keyframeCommands("c1", [
      {
        prop: "position",
        samples: [
          { time: 100, value: { x: 1.123456, y: 2 } },
          { time: 300, value: { x: 3, y: 4 } },
        ],
      },
      { prop: "scale", samples: [{ time: 200, value: 1.1 }] },
    ]);
    expect(commands).toEqual([
      { type: "ClearAnimation", clip: "c1", prop: "position", at: 100 },
      { type: "ClearAnimation", clip: "c1", prop: "scale", at: 100 },
      {
        type: "PasteKeyframes",
        clip: "c1",
        at: 100,
        keys: [
          { prop: "position", offset: 0, value: { x: 1.1235, y: 2 }, easing: { type: "linear" } },
          { prop: "position", offset: 200, value: { x: 3, y: 4 }, easing: { type: "linear" } },
          { prop: "scale", offset: 100, value: 1.1, easing: { type: "linear" } },
        ],
      },
    ]);
  });

  it("sans image clé, aucune commande", () => {
    expect(keyframeCommands("c1", [{ prop: "scale", samples: [] }])).toEqual([]);
  });
});
