import type { BezierPoint, Mask } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import {
  applyH,
  asMaskMessage,
  asMaskTrackData,
  emptyMaskTrack,
  flatten,
  hasSamplesAfter,
  IDENTITY,
  layerModel,
  layerToLot,
  layerToSource,
  localAt,
  type MaskFrame,
  type MaskSample,
  type MaskTrackData,
  maskCommands,
  maskView,
  mergeMaskRun,
  pathAt,
  pathOf,
  sampleAt,
  shiftMask,
  timingOf,
  transformPath,
  translation,
} from "../src/maskTrack";
import { SECOND, videoClip } from "./fixtures";

const SOURCE = { width: 1920, height: 1080 };
const TOL = 1 / 60;

const corner = (x: number, y: number): BezierPoint => ({
  position: { x, y },
  in_handle: { x: 0, y: 0 },
  out_handle: { x: 0, y: 0 },
});

/** Un carré de 200 px centré sur le calque, sommets nets. */
const SQUARE: BezierPoint[] = [
  corner(-100, -100),
  corner(100, -100),
  corner(100, 100),
  corner(-100, 100),
];

function mask(path: Mask["path"]): Mask {
  return { id: "k1", path } as Mask;
}

/** Une analyse de `n` images à 30 im./s depuis `start`, qui glisse de 2 px par image. */
function slide(start: number, n: number): MaskFrame[] {
  return Array.from({ length: n }, (_, i) => ({
    t: start + (i + 1) / 30,
    m: translation(2 * (i + 1), 0),
    c: 0.95,
    state: "reliable" as const,
  }));
}

function tracked(n = 10): MaskTrackData {
  const empty = emptyMaskTrack("c1", "m1", "k1", SOURCE);
  return mergeMaskRun(empty, SQUARE, 0, slide(0, n), { from: 0, to: n / 30 }, TOL);
}

/** L'image du suivi à `t` (le test échoue s'il n'y en a pas). */
function sampleOf(data: MaskTrackData, t: number): MaskSample {
  const s = sampleAt(data, t, TOL);
  if (!s) throw new Error(`pas d'image à ${t}`);
  return s;
}

describe("tracé transformé", () => {
  it("déplace les sommets et fait tourner les poignées avec le modèle", () => {
    const point: BezierPoint = {
      position: { x: 10, y: 0 },
      in_handle: { x: 0, y: 0 },
      out_handle: { x: 5, y: 0 },
    };
    // Quart de tour autour de l'origine.
    const [moved] = transformPath([point], [0, -1, 0, 1, 0, 0, 0, 0, 1]);
    expect(moved?.position.x).toBeCloseTo(0);
    expect(moved?.position.y).toBeCloseTo(10);
    expect(moved?.out_handle?.x).toBeCloseTo(0);
    expect(moved?.out_handle?.y).toBeCloseTo(5);
    // Un coin net reste net.
    expect(moved?.in_handle).toEqual({ x: 0, y: 0 });
  });

  it("applique une perspective à chaque sommet (pas une moyenne)", () => {
    const h = [1, 0, 0, 0, 1, 0, 0.001, 0, 1];
    const out = transformPath(SQUARE, h);
    expect(out[1]?.position.x).toBeCloseTo(100 / 1.1);
    expect(out[0]?.position.x).toBeCloseTo(-100 / 0.9);
  });
});

describe("repères du calque et du lot", () => {
  const frame = { source: SOURCE, fit: 1, scale: 0.5 };

  it("place le centre du calque au centre de l'image analysée", () => {
    const p = applyH(layerToLot(frame), { x: 0, y: 0 });
    expect(p).toEqual({ x: 480, y: 270 });
  });

  it("ramène un déplacement mesuré sur le lot réduit en pixels du calque", () => {
    const model = layerModel(translation(2, -1), frame);
    const p = applyH(model, { x: 30, y: 40 });
    expect(p.x).toBeCloseTo(34);
    expect(p.y).toBeCloseTo(38);
  });

  it("compte l'ajustement d'une source plus petite que la séquence", () => {
    // Une source 960 × 540 ajustée au cadre 1920 × 1080 : 1 px de source = 2 px de calque.
    const small = { source: { width: 960, height: 540 }, fit: 2, scale: 1 };
    expect(layerToSource({ x: 100, y: 0 }, small)).toEqual({ x: 530, y: 270 });
    const p = applyH(layerModel(translation(3, 0), small), { x: 0, y: 0 });
    expect(p.x).toBeCloseTo(6);
  });
});

describe("tracé aplati", () => {
  it("garde un sommet par segment droit", () => {
    expect(flatten(SQUARE)).toEqual(SQUARE.map((p) => p.position));
  });

  it("découpe un segment courbe en plusieurs points", () => {
    const round = SQUARE.map((p) => ({ ...p, out_handle: { x: 0, y: 30 } }));
    expect(flatten(round, 8)).toHaveLength(32);
  });
});

describe("tracé du projet à un instant", () => {
  const moved = SQUARE.map((p) => corner(p.position.x + 100, p.position.y));

  it("rend le tracé fixe tel quel", () => {
    expect(pathAt({ type: "static", value: { closed: true, points: SQUARE } }, 5)).toBe(SQUARE);
  });

  it("interpole point à point entre deux images clés", () => {
    const anim = {
      type: "keyframed" as const,
      value: [
        { time: 0, easing: { type: "linear" as const }, value: { closed: true, points: SQUARE } },
        {
          time: SECOND,
          easing: { type: "linear" as const },
          value: { closed: true, points: moved },
        },
      ],
    };
    expect(pathAt(anim, SECOND / 2)[0]?.position).toEqual({ x: -50, y: -100 });
    expect(pathAt(anim, 2 * SECOND)[0]?.position).toEqual({ x: 0, y: -100 });
  });

  it("garde la valeur d'une image clé « maintenir »", () => {
    const anim = {
      type: "keyframed" as const,
      value: [
        { time: 0, easing: { type: "hold" as const }, value: { closed: true, points: SQUARE } },
        {
          time: SECOND,
          easing: { type: "linear" as const },
          value: { closed: true, points: moved },
        },
      ],
    };
    expect(pathAt(anim, SECOND / 2)[0]?.position).toEqual({ x: -100, y: -100 });
  });
});

describe("temps du clip", () => {
  it("passe d'un instant du média au temps du clip, vitesse comprise", () => {
    const clip = { ...videoClip("c1"), source_in: 2 * SECOND };
    expect(localAt(timingOf(clip, 1), 3)).toBe(SECOND);
    expect(localAt(timingOf(clip, 2), 4)).toBe(SECOND);
  });

  it("refuse un instant hors du clip", () => {
    expect(localAt(timingOf(videoClip("c1"), 1), 10)).toBeNull();
  });
});

describe("analyses gardées", () => {
  it("pose le tracé de départ et une image par image analysée", () => {
    const data = tracked(10);
    expect(data.samples).toHaveLength(11);
    expect(data.samples[0]?.state).toBe("set");
    const last = data.samples[10];
    expect(last && pathOf(data, last)[0]?.position).toEqual({ x: -80, y: -100 });
  });

  it("remplace la plage relancée et garde ce qui est avant", () => {
    const data = tracked(10);
    const from = 5 / 30;
    const base = pathOf(data, sampleOf(data, from));
    const again = mergeMaskRun(data, base, from, slide(from, 2), { from, to: 7 / 30 }, TOL);
    // Images 0 à 5 gardées, 6 et 7 refaites, 8 à 10 (dans la plage d'avant, hors de la nouvelle) gardées.
    expect(again.samples.map((s) => Math.round(s.t * 30))).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    const six = sampleAt(again, 6 / 30, TOL);
    // Tracé de l'image 5 (10 px), plus 2 px.
    expect(six && pathOf(again, six)[0]?.position.x).toBeCloseTo(-88);
  });

  it("garde le tracé déplacé à la main et repart de lui", () => {
    const data = tracked(10);
    const at = 4 / 30;
    const shown = pathOf(data, sampleOf(data, at));
    const fixed = shiftMask(data, at, shown, { x: 0, y: 5 }, TOL);
    const s = sampleAt(fixed, at, TOL);
    expect(s?.state).toBe("set");
    expect(s && pathOf(fixed, s)[0]?.position).toEqual({ x: -92, y: -95 });
    expect(hasSamplesAfter(fixed, at, TOL)).toBe(true);
    // Une relance depuis l'image corrigée la garde telle quelle.
    const rerun = mergeMaskRun(fixed, shown, at, slide(at, 1), { from: at, to: 5 / 30 }, TOL);
    expect(sampleAt(rerun, at, TOL)?.state).toBe("set");
  });

  it("oublie les tracés de départ que plus aucune image n'utilise", () => {
    // Un tracé déplacé à l'image 2, puis toute la plage relancée depuis l'image 0 : le tracé
    // déplacé n'est plus utilisé (restent celui de l'image 0, posée, et celui de la relance).
    const shifted = shiftMask(tracked(3), 2 / 30, SQUARE, { x: 1, y: 0 }, TOL);
    expect(shifted.bases).toHaveLength(2);
    const all = mergeMaskRun(shifted, SQUARE, 0, slide(0, 3), { from: 0, to: 0.1 }, TOL);
    expect(all.bases).toHaveLength(2);
    expect(all.samples.every((s) => s.state !== "set" || s.t === 0)).toBe(true);
  });

  it("relit un suivi gardé et refuse une autre version", () => {
    const data = tracked(4);
    expect(asMaskTrackData(JSON.parse(JSON.stringify(data)))).toEqual(data);
    expect(asMaskTrackData({ ...data, version: 2 })).toBeNull();
    expect(asMaskTrackData({ ...data, method: "visage" })).toBeNull();
  });

  it("tient dans un message en ne gardant qu'une image sur plusieurs si besoin", () => {
    const long = mergeMaskRun(
      emptyMaskTrack("c1", "m1", "k1", SOURCE),
      SQUARE,
      0,
      slide(0, 900),
      { from: 0, to: 30 },
      TOL,
    );
    const view = maskView(long, 20_000);
    expect(JSON.stringify(view).length).toBeLessThanOrEqual(20_000);
    expect(view.samples.length).toBeGreaterThan(50);
    expect(view.samples[0]?.state).toBe("set");
  });
});

describe("images clés proposées", () => {
  const clip = videoClip("c1");
  const timing = timingOf(clip, 1);

  it("pose une image clé linéaire du tracé par image suivie", () => {
    const made = maskCommands(
      clip,
      mask({ type: "static", value: { closed: true, points: SQUARE } }),
      tracked(3),
      timing,
    );
    expect(made?.keys).toBe(4);
    expect(made?.stride).toBe(1);
    const second = made?.commands[1];
    expect(second).toMatchObject({
      type: "SetMaskPath",
      clip: "c1",
      mask: "k1",
      time: Math.round(SECOND / 30),
      easing: { type: "linear" },
    });
    expect(second?.type === "SetMaskPath" && second.path.points[0]?.position).toEqual({
      x: -98,
      y: -100,
    });
  });

  it("retire les images clés du masque dans la plage suivie seulement", () => {
    const keyed = mask({
      type: "keyframed",
      value: [0.05, 2].map((s) => ({
        time: Math.round(s * SECOND),
        easing: { type: "linear" as const },
        value: { closed: true, points: SQUARE },
      })),
    });
    const made = maskCommands(clip, keyed, tracked(3), timing);
    const removed = made?.commands.filter((c) => c.type === "RemoveKeyframe") ?? [];
    expect(removed).toEqual([
      {
        type: "RemoveKeyframe",
        clip: "c1",
        prop: { mask: { mask: "k1", param: "path" } },
        time: Math.round(0.05 * SECOND),
      },
    ]);
  });

  it("garde une image sur plusieurs au-delà de 500 commandes, la dernière comprise", () => {
    const long = mergeMaskRun(
      emptyMaskTrack("c1", "m1", "k1", SOURCE),
      SQUARE,
      0,
      slide(0, 3 * 30),
      { from: 0, to: 3 },
      TOL,
    );
    const many = { ...long, samples: [...long.samples] };
    // 600 images à 200 im./s (un clip ralenti) : plus que ce qu'une proposition accepte.
    many.samples = Array.from({ length: 600 }, (_, i) => ({
      t: i / 200,
      base: 0,
      m: IDENTITY,
      c: 1,
      state: "tracked" as const,
    }));
    const made = maskCommands(
      clip,
      mask({ type: "static", value: { closed: true, points: SQUARE } }),
      many,
      timing,
    );
    expect(made?.stride).toBe(2);
    expect(made?.commands.length).toBeLessThanOrEqual(500);
    const last = made?.commands[made.commands.length - 1];
    expect(last?.type === "SetMaskPath" && last.time).toBe(Math.round((599 / 200) * SECOND));
  });
});

describe("messages du suivi de masque", () => {
  it("accepte une demande d'analyse bien formée", () => {
    const run = {
      type: "mask-run",
      clip: "c1",
      mask: "k1",
      direction: "forward",
      steps: null,
      from: 1,
    };
    expect(asMaskMessage(run)).toEqual(run);
  });

  it("refuse une méthode inconnue ou un sens inconnu", () => {
    expect(
      asMaskMessage({ type: "mask-method", clip: "c1", mask: "k1", method: "visage" }),
    ).toBeNull();
    expect(
      asMaskMessage({
        type: "mask-run",
        clip: "c1",
        mask: "k1",
        direction: "up",
        steps: 1,
        from: 0,
      }),
    ).toBeNull();
  });
});
