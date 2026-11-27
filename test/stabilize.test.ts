import type { Clip, CopiedKeyframe, PluginCommand, Vec2 } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import { placement } from "../src/model";
import { analysisFps, type StabilizeResult, stabilizeCommands } from "../src/stabilize";
import { SECOND, videoClip } from "./fixtures";

const SOURCE = { width: 1920, height: 1080 };

function result(corrections: StabilizeResult["corrections"]): StabilizeResult {
  return {
    width: 480,
    height: 270,
    zoom: 1.08,
    needed_zoom: 1.08,
    zoom_capped: false,
    unreliable: 0,
    corrections,
  };
}

function keysOf(commands: PluginCommand[]): CopiedKeyframe[] {
  const paste = commands.find((c) => c.type === "PasteKeyframes");
  return paste && paste.type === "PasteKeyframes" ? paste.keys : [];
}

function valueAt(keys: CopiedKeyframe[], prop: string, offset: number) {
  return keys.find((k) => k.prop === prop && k.offset === offset)?.value;
}

describe("stabiliser le plan", () => {
  it("analyse chaque image de la séquence (30 par seconde au plus), moins pour un long clip", () => {
    expect(analysisFps(4, 25, 3000)).toBe(25);
    expect(analysisFps(4, 29.97, 3000)).toBe(30);
    expect(analysisFps(4, 60, 3000)).toBe(30);
    expect(analysisFps(600, 30, 3000)).toBe(5);
    expect(analysisFps(100_000, 30, 3000)).toBe(1);
  });

  it("efface position, rotation et échelle puis colle les images clés en une proposition", () => {
    const commands = stabilizeCommands(
      videoClip("v1"),
      result([
        { t: 0, dx: 0, dy: 0, rotation: 0, scale: 1.08 },
        { t: 0.5, dx: 2, dy: -1, rotation: 0.01, scale: 1.08 },
        { t: 1, dx: -1, dy: 3, rotation: -0.02, scale: 1.08 },
      ]),
      SOURCE,
      1,
    );
    expect(commands.map((c) => c.type)).toEqual([
      "ClearAnimation",
      "ClearAnimation",
      "ClearAnimation",
      "PasteKeyframes",
    ]);
    const keys = keysOf(commands);
    // 2 px d'analyse = 8 px de source = 8 px de séquence (ajustement 1).
    expect(valueAt(keys, "position", SECOND / 2)).toEqual({ x: 8, y: -4 });
    // Échelle constante : seules la première et la dernière image clé restent.
    expect(keys.filter((k) => k.prop === "scale").map((k) => k.value)).toEqual([1.08, 1.08]);
    expect(valueAt(keys, "rotation", SECOND / 2)).toBeCloseTo((0.01 * 180) / Math.PI, 3);
  });

  it("compose la correction avec la transformation du clip (position, échelle, rotation, ancre)", () => {
    const clip = videoClip("v1") as Clip;
    clip.props.transform = {
      position: { type: "static", value: { x: 100, y: -50 } },
      scale: { type: "static", value: 1.2 },
      rotation: { type: "static", value: 10 },
      anchor: { x: 40, y: -20 },
    };
    const fit = 0.5;
    const c = { t: 0.5, dx: 3, dy: -2, rotation: 0.05, scale: 1.1 };
    const commands = stabilizeCommands(
      clip,
      result([{ t: 0, dx: 0, dy: 0, rotation: 0, scale: 1 }, c]),
      SOURCE,
      fit,
    );
    const keys = keysOf(commands);
    const t = SECOND / 2;
    const after = placement(
      {
        position: valueAt(keys, "position", t) as Vec2,
        scale: valueAt(keys, "scale", t) as number,
        scaleXy: { x: 1, y: 1 },
        rotation: valueAt(keys, "rotation", t) as number,
        anchor: { x: 40, y: -20 },
      },
      fit,
    );
    const before = placement(
      {
        position: { x: 100, y: -50 },
        scale: 1.2,
        scaleXy: { x: 1, y: 1 },
        rotation: 10,
        anchor: { x: 40, y: -20 },
      },
      fit,
    );
    // Un point de la source corrigé (pixels d'analyse × 4) puis placé = le même point placé
    // directement avec les nouvelles valeurs.
    const k = SOURCE.width / 480;
    for (const p of [
      { x: 0, y: 0 },
      { x: 500, y: -300 },
      { x: -800, y: 420 },
    ]) {
      const cos = Math.cos(c.rotation);
      const sin = Math.sin(c.rotation);
      const corrected = {
        x: c.scale * (cos * p.x - sin * p.y) + c.dx * k,
        y: c.scale * (sin * p.x + cos * p.y) + c.dy * k,
      };
      const expected = before.toSequence(corrected);
      const got = after.toSequence(p);
      expect(got.x).toBeCloseTo(expected.x, 2);
      expect(got.y).toBeCloseTo(expected.y, 2);
    }
  });

  it("ne pose jamais d'image clé après la fin du clip", () => {
    const clip = videoClip("v1", 0, SECOND);
    const keys = keysOf(
      stabilizeCommands(
        clip,
        result([
          { t: 0, dx: 0, dy: 0, rotation: 0, scale: 1 },
          { t: 0.5, dx: 1, dy: 0, rotation: 0, scale: 1 },
          { t: 1.2, dx: -1, dy: 0, rotation: 0, scale: 1 },
        ]),
        SOURCE,
        1,
      ),
    );
    expect(Math.max(...keys.map((k) => k.offset))).toBeLessThanOrEqual(SECOND);
  });
});
