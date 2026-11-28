import { describe, expect, it } from "vitest";
import {
  type DrawnPoint,
  dragged,
  fitView,
  hitTest,
  toCanvas,
  toSource,
} from "../src/panelGeometry";

const point = (id: string, x: number, y: number): DrawnPoint => ({
  id,
  center: { x, y },
  feature: { w: 20, h: 20 },
  search: { w: 60, h: 60 },
  attach: { x: 0, y: 30 },
});

describe("poignées des points dans le panneau", () => {
  it("l'image tient dans le canvas, centrée, et les repères vont dans les deux sens", () => {
    const view = fitView({ width: 400, height: 400 }, { width: 1920, height: 1080 });
    expect(view.k).toBeCloseTo(400 / 1920, 9);
    expect(view.ox).toBe(0);
    expect(view.oy).toBeCloseTo((400 - 1080 * view.k) / 2, 9);
    const back = toSource(view, toCanvas(view, { x: 300, y: 700 }));
    expect(back.x).toBeCloseTo(300, 9);
    expect(back.y).toBeCloseTo(700, 9);
  });

  it("trouve les coins du point choisi, l'attache décalée, puis l'intérieur", () => {
    const points = [point("p1", 500, 500)];
    expect(hitTest(points, { x: 500, y: 530 }, 5, "p1")).toEqual({ point: "p1", kind: "attach" });
    expect(hitTest(points, { x: 521, y: 479 }, 5, "p1")).toEqual({ point: "p1", kind: "feature" });
    expect(hitTest(points, { x: 440, y: 560 }, 5, "p1")).toEqual({ point: "p1", kind: "search" });
    expect(hitTest(points, { x: 505, y: 495 }, 5, "p1")).toEqual({ point: "p1", kind: "move" });
    expect(hitTest(points, { x: 700, y: 700 }, 5, "p1")).toBeNull();
    // Un point qui n'est pas choisi n'a pas de coins : on le saisit par son motif.
    expect(hitTest(points, { x: 519, y: 481 }, 5, null)).toEqual({ point: "p1", kind: "move" });
  });

  it("un petit motif reste saisissable au milieu, Alt saisit l'attache", () => {
    const small = { ...point("p1", 500, 500), feature: { w: 6, h: 6 }, attach: { x: 0, y: 0 } };
    expect(hitTest([small], { x: 500, y: 500 }, 20, "p1")).toEqual({ point: "p1", kind: "move" });
    expect(hitTest([small], { x: 500, y: 500 }, 20, "p1", true)).toEqual({
      point: "p1",
      kind: "attach",
    });
  });

  it("le point choisi passe devant un point qu'il recouvre", () => {
    const points = [point("p1", 500, 500), point("p2", 510, 500)];
    expect(hitTest(points, { x: 505, y: 495 }, 2, "p1")?.point).toBe("p1");
    expect(hitTest(points, { x: 505, y: 495 }, 2, null)?.point).toBe("p2");
  });

  it("glisser déplace, redimensionne ou décale l'attache, la zone contient toujours le motif", () => {
    const p = point("p1", 500, 500);
    expect(dragged(p, "move", { x: 500, y: 500 }, { x: 510, y: 490 }).center).toEqual({
      x: 510,
      y: 490,
    });
    const bigger = dragged(p, "feature", { x: 520, y: 520 }, { x: 590, y: 540 });
    expect(bigger.feature).toEqual({ w: 90, h: 40 });
    expect(bigger.search.w).toBeGreaterThanOrEqual(92);
    expect(dragged(p, "feature", { x: 520, y: 520 }, { x: 500, y: 500 }).feature).toEqual({
      w: 4,
      h: 4,
    });
    expect(dragged(p, "search", { x: 560, y: 560 }, { x: 505, y: 505 }).search).toEqual({
      w: 22,
      h: 22,
    });
    expect(dragged(p, "attach", { x: 500, y: 530 }, { x: 480, y: 470 }).attach).toEqual({
      x: -20,
      y: -30,
    });
  });
});
