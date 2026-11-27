import { describe, expect, it } from "vitest";
import { nullRequest } from "../src/trajectory";
import { SECOND } from "./fixtures";

describe("objet nul", () => {
  const path = {
    position: [
      { time: 0, value: { x: 0, y: 0 } },
      { time: SECOND / 2, value: { x: 5, y: 0 } },
      { time: SECOND, value: { x: 30, y: 0 } },
    ],
    rotation: [
      { time: 0, value: 0 },
      { time: SECOND, value: 0 },
    ],
  };

  it("porte la trajectoire en images clés relatives à son début et lie le texte", () => {
    const req = nullRequest("Accrocher le texte", path, 3 * SECOND, 2 * SECOND, ["titre"]);
    expect(req).not.toBeNull();
    expect(req?.at).toBe(3 * SECOND);
    expect(req?.duration).toBe(2 * SECOND);
    expect(req?.children).toEqual(["titre"]);
    const position = req?.keys.filter((k) => k.prop === "position") ?? [];
    expect(position.map((k) => k.offset)).toEqual([0, SECOND / 2, SECOND]);
    expect(position[2]?.value).toEqual({ x: 30, y: 0 });
    // Rotation constante : ses deux bouts seulement.
    expect(req?.keys.filter((k) => k.prop === "rotation").map((k) => k.value)).toEqual([0, 0]);
    expect(req?.keys.every((k) => k.easing.type === "linear")).toBe(true);
  });

  it("commence à la première pose suivie, pas au début du texte", () => {
    const late = { position: path.position.slice(1) };
    const req = nullRequest("Accrocher", late, 3 * SECOND, 2 * SECOND, ["titre"]);
    expect(req?.at).toBe(3 * SECOND + SECOND / 2);
    expect(req?.duration).toBe(2 * SECOND - SECOND / 2);
    expect(req?.keys[0]?.offset).toBe(0);
  });

  it("ne crée rien sans trajectoire", () => {
    expect(nullRequest("Accrocher", { position: [] }, 0, SECOND, ["titre"])).toBeNull();
  });
});
