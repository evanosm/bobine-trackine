import type { BezierPath, CopiedKeyframe, Vec2 } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import { quadPinCommands } from "../src/cornerPin";
import {
  applyHomography,
  asSurfaceData,
  asSurfaceMessage,
  defaultQuad,
  emptySurface,
  firstRecovery,
  fromLot,
  hasSurfaceAfter,
  homographyOf,
  mergeSurface,
  nearestSurface,
  type Quad,
  quadCenter,
  quadMotion,
  recoverAnchor,
  recoveredQuad,
  type SurfaceSample,
  samplesOfView,
  setSurface,
  simplifyPaths,
  surfaceAt,
  surfaceKey,
  surfaceParams,
  surfaceView,
  toLot,
  warpPath,
  zoneFromQuad,
  zoneOnQuad,
} from "../src/surface";
import { sequence, videoClip } from "./fixtures";

const SOURCE = { width: 1920, height: 1080 };
const TOL = 1 / 60;

const square = (x: number, y: number, side: number): Quad => [
  { x, y },
  { x: x + side, y },
  { x: x + side, y: y + side },
  { x, y: y + side },
];

const sample = (t: number, q: Quad, state: SurfaceSample["state"] = "reliable"): SurfaceSample => ({
  t,
  q,
  c: 0.9,
  state,
});

describe("suivre une surface : le suivi gardé", () => {
  it("se garde sous la clé du suivi de points du clip, marquée", () => {
    expect(surfaceKey("c1|f:abc")).toBe("c1|f:abc|surface");
  });

  it("pose une surface par défaut au milieu de l'image", () => {
    const q = defaultQuad(SOURCE);
    expect(quadCenter(q)).toEqual({ x: 960, y: 540 });
    expect(q[1].x - q[0].x).toBe(960);
  });

  it("relit un suivi gardé, et refuse une autre version ou une forme fausse", () => {
    const data = { ...emptySurface("c1", "m1", SOURCE), samples: [sample(0, square(0, 0, 10))] };
    expect(asSurfaceData(JSON.parse(JSON.stringify(data)))).toEqual(data);
    expect(asSurfaceData({ ...data, version: 2 })).toBeNull();
    expect(asSurfaceData({ ...data, samples: [{ t: 0, q: [], c: 1, state: "set" }] })).toBeNull();
  });

  it("une surface corrigée à une image remplace celle de cette image, et dit si la suite est à refaire", () => {
    const samples = [sample(0, square(0, 0, 10)), sample(0.5, square(5, 0, 10))];
    const next = setSurface(samples, 0.5, square(6, 0, 10), TOL);
    expect(next).toHaveLength(2);
    expect(surfaceAt(next, 0.5, TOL)?.state).toBe("set");
    expect(hasSurfaceAfter(samples, 0, TOL)).toBe(true);
    expect(hasSurfaceAfter(samples, 0.5, TOL)).toBe(false);
    expect(nearestSurface(samples, 0.4)?.t).toBe(0.5);
  });

  it("une analyse remplace l'intervalle analysé, ramène les coins en pixels de la source et garde le reste", () => {
    const k = { x: 0.5, y: 0.5 };
    const before = [
      sample(0, square(0, 0, 100), "set"),
      sample(1 / 30, square(1, 0, 100)),
      sample(1, square(50, 0, 100)),
    ];
    const lot = square(10, 0, 50).map((p) => toLot(p, k));
    const merged = mergeSurface(
      before,
      {
        width: 960,
        height: 540,
        start: 0,
        lost: false,
        frames: [
          { t: 1 / 30, corners: lot.map((p) => [p.x, p.y]), confidence: 0.97, state: "reliable" },
        ],
      },
      { from: 0, to: 0.5 },
      k,
      TOL,
    );
    expect(merged.map((s) => s.t)).toEqual([0, 1 / 30, 1]);
    const replaced = merged[1]?.q[0] ?? { x: 0, y: 0 };
    const expected = fromLot(lot[0] ?? { x: 0, y: 0 }, k);
    expect(replaced.x).toBeCloseTo(expected.x, 9);
    expect(merged[1]?.c).toBe(0.97);
    expect(merged[0]?.state).toBe("set");
  });

  it("les pixels du lot et de la source s'échangent centre de pixel contre centre de pixel", () => {
    const k = { x: 0.5, y: 0.25 };
    const p = { x: 12.3, y: 45.6 };
    const back = fromLot(toLot(p, k), k);
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
    expect(toLot({ x: -0.5, y: -0.5 }, k)).toEqual({ x: -0.5, y: -0.5 });
  });

  it("la vue du panneau tient dans un message et garde les surfaces posées", () => {
    const samples = Array.from({ length: 2500 }, (_, i) =>
      sample(i / 30, square(i, 0, 100), i === 1001 ? "set" : "reliable"),
    );
    const view = surfaceView({ ...emptySurface("c1", "m1", SOURCE), samples });
    expect(JSON.stringify(view).length).toBeLessThan(64 * 1024);
    const back = samplesOfView(view);
    expect(back.some((s) => s.state === "set" && Math.abs(s.t - 1001 / 30) < 1e-3)).toBe(true);
    expect(back[0]?.q[1]).toEqual({ x: 100, y: 0 });
  });
});

describe("suivre une surface : messages", () => {
  it("lit les messages du panneau et refuse ceux qui sont mal formés", () => {
    const q = square(0, 0, 10);
    expect(asSurfaceMessage({ type: "surface-set", clip: "c", t: 1, q })).toEqual({
      type: "surface-set",
      clip: "c",
      t: 1,
      q,
    });
    expect(asSurfaceMessage({ type: "surface-set", clip: "c", t: 1, q: q.slice(0, 3) })).toBeNull();
    expect(
      asSurfaceMessage({
        type: "surface-run",
        clip: "c",
        direction: "backward",
        steps: 1,
        from: 2,
      }),
    ).toEqual({ type: "surface-run", clip: "c", direction: "backward", steps: 1, from: 2 });
    expect(
      asSurfaceMessage({ type: "surface-run", clip: "c", direction: "up", steps: null, from: 0 }),
    ).toBeNull();
    expect(
      asSurfaceMessage({
        type: "surface-apply",
        clip: "c",
        output: { kind: "mask", mask: "m1" },
        at: 0,
      }),
    ).toEqual({ type: "surface-apply", clip: "c", output: { kind: "mask", mask: "m1" }, at: 0 });
    expect(
      asSurfaceMessage({ type: "surface-apply", clip: "c", output: { kind: "x" } }),
    ).toBeNull();
  });
});

describe("suivre une surface : géométrie des sorties", () => {
  it("l'homographie envoie chaque coin sur le sien, et les points intérieurs en perspective", () => {
    const from = square(0, 0, 100);
    const to: Quad = [
      { x: 10, y: 20 },
      { x: 130, y: 10 },
      { x: 120, y: 140 },
      { x: 5, y: 110 },
    ];
    const h = homographyOf(from, to);
    expect(h).not.toBeNull();
    if (!h) return;
    for (let i = 0; i < 4; i++) {
      const p = applyHomography(h, from[i] as Vec2);
      expect(p.x).toBeCloseTo((to[i] as Vec2).x, 6);
      expect(p.y).toBeCloseTo((to[i] as Vec2).y, 6);
    }
    // Le centre du carré tombe au croisement des diagonales de l'image.
    const c = applyHomography(h, { x: 50, y: 50 });
    const center = quadCenter(to);
    expect(c.x).toBeCloseTo(center.x, 6);
    expect(c.y).toBeCloseTo(center.y, 6);
    expect(homographyOf(from, [to[0], to[0], to[0], to[0]])).toBeNull();
  });

  it("taille et rotation d'une surface par rapport à celle de départ", () => {
    const a = square(0, 0, 100);
    const b: Quad = [
      { x: 0, y: 0 },
      { x: 0, y: 200 },
      { x: -200, y: 200 },
      { x: -200, y: 0 },
    ];
    const m = quadMotion(b, a);
    expect(m.scale).toBeCloseTo(2, 9);
    expect(m.rotation).toBeCloseTo(90, 9);
  });

  it("un masque suit la surface : points et poignées déformés, en pixels du calque", () => {
    const path: BezierPath = {
      closed: true,
      points: [
        { position: { x: -100, y: -100 }, out_handle: { x: 20, y: 0 } },
        { position: { x: 100, y: -100 } },
        { position: { x: 0, y: 100 }, in_handle: { x: 0, y: 0 } },
      ],
    };
    // Surface décalée de 40 px de la source à droite : avec un ajustement de 0,5, 20 px de calque.
    const h = homographyOf(square(0, 0, 100), square(40, 0, 100));
    if (!h) throw new Error("homographie");
    const moved = warpPath(path, h, 0.5, SOURCE);
    expect(moved.closed).toBe(true);
    expect(moved.points[0]?.position.x).toBeCloseTo(-80, 6);
    expect(moved.points[0]?.position.y).toBeCloseTo(-100, 6);
    expect(moved.points[0]?.out_handle?.x).toBeCloseTo(20, 6);
    expect(moved.points[2]?.in_handle).toEqual({ x: 0, y: 0 });
  });

  it("les images clés d'un masque suivi sont allégées, sans dépasser le plafond", () => {
    const path = (x: number): BezierPath => ({
      points: [{ position: { x, y: 0 } }, { position: { x: x + 10, y: 0 } }],
    });
    const linear = Array.from({ length: 100 }, (_, i) => ({ time: i * 1000, value: path(i) }));
    expect(simplifyPaths(linear, 50)).toHaveLength(2);
    const shaky = Array.from({ length: 100 }, (_, i) => ({
      time: i * 1000,
      value: path(i % 2 === 0 ? 0 : 5),
    }));
    const kept = simplifyPaths(shaky, 30);
    expect(kept.length).toBeLessThanOrEqual(30);
    expect(kept[kept.length - 1]?.time).toBe(99_000);
  });

  it("les coins d'une surface posent l'effet de coins d'un autre clip", () => {
    const video = videoClip("v1");
    const target = videoClip("v2");
    const seq = sequence([
      { kind: "video", clips: [target] },
      { kind: "video", clips: [video] },
    ]);
    const full = (dx: number): Quad => [
      { x: dx, y: 0 },
      { x: 1920 + dx, y: 0 },
      { x: 1920 + dx, y: 1080 },
      { x: dx, y: 1080 },
    ];
    const commands = quadPinCommands(
      seq,
      video,
      SOURCE,
      [
        { t: 0, q: full(0) },
        { t: 1, q: full(30) },
      ],
      target,
      SOURCE,
    );
    expect(commands[0]?.type).toBe("AddEffect");
    const paste = commands[1];
    const keys: CopiedKeyframe[] = paste?.type === "PasteKeyframes" ? paste.keys : [];
    const param = (k: CopiedKeyframe) =>
      typeof k.prop === "object" && "effect" in k.prop ? k.prop.effect.param : "";
    expect(keys.filter((k) => param(k) === "tl_x").map((k) => k.value)).toEqual([0, 30]);
    expect(keys.filter((k) => param(k) === "br_y").map((k) => k.value)).toEqual([0, 0]);
  });
});

describe("suivre une surface : réglages, zones exclues, surface retrouvée", () => {
  it("relit un suivi gardé avant la 2.2 avec le modèle perspective et rien d'exclu", () => {
    const old = { version: 1, clip: "c1", media: "m1", source: SOURCE, samples: [] };
    expect(asSurfaceData(old)).toMatchObject({ motion: "perspective", search: 6, exclude: [] });
    const set = { ...old, motion: "affine", search: 99, exclude: [[{ x: 0, y: 0 }]] };
    // Recherche bornée, zone de moins de trois sommets écartée.
    expect(asSurfaceData(set)).toMatchObject({ motion: "affine", search: 40, exclude: [] });
  });

  it("garde une zone exclue attachée à la surface quand elle bouge", () => {
    const q = square(100, 100, 200);
    const drawn = [
      { x: 150, y: 150 },
      { x: 250, y: 150 },
      { x: 200, y: 250 },
    ];
    const zone = zoneFromQuad(drawn, q);
    expect(zone).toEqual([
      { x: 0.25, y: 0.25 },
      { x: 0.75, y: 0.25 },
      { x: 0.5, y: 0.75 },
    ]);
    const moved = zoneOnQuad(zone ?? [], square(300, 120, 400));
    expect(moved[0]?.x).toBeCloseTo(400);
    expect(moved[2]?.y).toBeCloseTo(420);
  });

  it("passe modèle, recherche et zones au programme natif en pixels du lot", () => {
    const q = square(0, 0, 1000);
    const data = {
      motion: "similarity" as const,
      search: 10,
      exclude: [
        [
          { x: 0, y: 0 },
          { x: 0.5, y: 0 },
          { x: 0.5, y: 0.5 },
        ],
      ],
    };
    const params = surfaceParams(data, q, { x: 0.5, y: 0.5 }, { width: 960, height: 540 });
    expect(params.motion).toBe("similarity");
    expect(params.search).toBe(96);
    expect(params.exclude?.[0]?.[1]?.[0]).toBeCloseTo(249.75);
    expect(surfaceParams({ ...data, exclude: [] }, q, { x: 1, y: 1 }, SOURCE)).not.toHaveProperty(
      "exclude",
    );
  });

  it("lit les messages de réglage, de zones et de reprise, et refuse le reste", () => {
    expect(asSurfaceMessage({ type: "surface-settings", clip: "c", motion: "affine" })).toEqual({
      type: "surface-settings",
      clip: "c",
      motion: "affine",
    });
    expect(asSurfaceMessage({ type: "surface-settings", clip: "c", motion: "fish" })).toBeNull();
    expect(asSurfaceMessage({ type: "surface-exclude", clip: "c", exclude: [] })).toEqual({
      type: "surface-exclude",
      clip: "c",
      exclude: [],
    });
    expect(asSurfaceMessage({ type: "surface-recover", clip: "c", from: 2 })).toEqual({
      type: "surface-recover",
      clip: "c",
      from: 2,
    });
  });

  it("repart de la dernière surface sûre, pas de celle portée par la prédiction", () => {
    const samples = [
      sample(0, square(0, 0, 10), "set"),
      sample(1, square(1, 0, 10)),
      sample(2, square(2, 0, 10), "doubtful"),
    ];
    expect(recoverAnchor(samples, 3, 0.01)?.t).toBe(1);
    expect(recoverAnchor(samples, 0.5, 0.01)?.t).toBe(0);
    expect(recoverAnchor([], 3, 0.01)).toBeNull();
  });

  it("croit une surface retrouvée seulement si assez de correspondances la portent", () => {
    const q = square(100, 100, 100);
    const shift = [1, 0, 50, 0, 1, 20, 0, 0, 1];
    const matches = new Array(200).fill(0);
    const found = recoveredQuad({ homography: shift, inliers: 150, matches }, q);
    expect(found?.[0]).toEqual({ x: 150, y: 120 });
    expect(recoveredQuad({ homography: shift, inliers: 40, matches }, q)).toBeNull();
    const many = new Array(300).fill(0);
    expect(recoveredQuad({ homography: shift, inliers: 61, matches: many }, q)).toBeNull();
    // Retournée (miroir) ou écrasée : refusée.
    const mirror = [-1, 0, 400, 0, 1, 0, 0, 0, 1];
    expect(recoveredQuad({ homography: mirror, inliers: 150, matches }, q)).toBeNull();
    const crush = [0.1, 0, 0, 0, 0.1, 0, 0, 0, 1];
    expect(recoveredQuad({ homography: crush, inliers: 150, matches }, q)).toBeNull();
    const pairs = [
      { b: 3, tb: 0.3, homography: shift, inliers: 150, matches },
      { b: 1, tb: 0.1, inliers: 0, matches },
      { b: 2, tb: 0.2, homography: shift, inliers: 150, matches },
    ];
    expect(firstRecovery(pairs, q)?.pair.b).toBe(2);
  });
});
