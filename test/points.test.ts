import { describe, expect, it } from "vitest";
import {
  asShape,
  asTrackData,
  commonTimes,
  DEFAULT_OPTIONS,
  emptyTrack,
  freePointId,
  hasSamplesAfter,
  mergeAnalysis,
  newPoint,
  type PointsResult,
  pointsOfView,
  setPosition,
  startingPoints,
  stoppedPoints,
  type TrackPoint,
  trackKey,
  viewOf,
  withShapes,
  workerOptions,
} from "../src/points";

const SOURCE = { width: 1920, height: 1080 };
const TOL = 1 / 60;

/** Un point suivi de 0 à `n` / 30 s, qui glisse de 2 px par image vers la droite. */
function sliding(id: string, n: number, x0 = 500, y0 = 400): TrackPoint {
  const p = newPoint(id, { x: x0, y: y0 }, 0, SOURCE);
  return {
    ...p,
    samples: Array.from({ length: n + 1 }, (_, k) => ({
      t: k / 30,
      x: x0 + 2 * k,
      y: y0,
      c: k === 0 ? 1 : 0.95,
      state: k === 0 ? ("set" as const) : ("tracked" as const),
    })),
  };
}

/** Réponse du programme natif : `points` (id → x de départ) glissent de `dx` px par image. */
function result(start: number, frames: number[], ids: string[], scale = 0.5): PointsResult {
  return {
    width: 960,
    height: 540,
    start,
    frames: frames.map((t) => ({
      t,
      points: ids.map((id) => ({
        id,
        x: (1000 + 3 * t * 30) * scale,
        y: 400 * scale,
        confidence: 0.9,
        state: "tracked",
      })),
    })),
  };
}

describe("points de suivi", () => {
  it("garde l'amont et remplace l'intervalle analysé, en pixels de la source", () => {
    const p = sliding("p1", 10);
    const frames = [6 / 30, 7 / 30, 8 / 30];
    const [merged] = mergeAnalysis(
      [p],
      ["p1"],
      result(5 / 30, frames, ["p1"]),
      { from: 5 / 30, to: 8 / 30 },
      0.5,
      TOL,
    );
    const samples = merged?.samples ?? [];
    expect(samples).toHaveLength(11);
    // Amont (0 à 5) et aval hors de l'intervalle (9, 10) inchangés.
    expect(samples[5]?.x).toBe(510);
    expect(samples[9]?.x).toBe(518);
    // Images 6 à 8 : la nouvelle analyse, ramenée en pixels de la source (÷ 0,5).
    expect(samples[6]?.x).toBeCloseTo(1000 + 18, 6);
    expect(samples[8]?.state).toBe("tracked");
  });

  it("une analyse en arrière remplace ce qui précède l'image de départ seulement", () => {
    const p = sliding("p1", 10);
    const [merged] = mergeAnalysis(
      [p],
      ["p1"],
      result(5 / 30, [4 / 30, 3 / 30], ["p1"], 1),
      { from: 5 / 30, to: 3 / 30 },
      1,
      TOL,
    );
    const samples = merged?.samples ?? [];
    expect(samples[3]?.x).toBeCloseTo(1000 + 9, 6);
    expect(samples[5]?.x).toBe(510);
    expect(samples[2]?.x).toBe(504);
  });

  it("un point non analysé ne bouge pas, un point arrêté est signalé", () => {
    const a = sliding("p1", 4);
    const b = sliding("p2", 4, 800);
    const r = result(0, [1 / 30, 2 / 30], ["p1"]);
    const merged = mergeAnalysis([a, b], ["p1", "p2"], r, { from: 0, to: 4 / 30 }, 1, TOL);
    expect(merged[1]?.samples.map((s) => s.t)).toEqual([0]);
    expect(stoppedPoints(["p1", "p2"], r)).toEqual([{ id: "p2", at: 0 }]);
  });

  it("corriger un point à une image remplace sa position là, la suite reste à relancer", () => {
    const p = sliding("p1", 10);
    const moved = setPosition(p, 4 / 30, { x: 600, y: 410 }, TOL);
    const at4 = moved.samples.filter((s) => Math.abs(s.t - 4 / 30) < TOL);
    expect(at4).toEqual([{ t: 4 / 30, x: 600, y: 410, c: 1, state: "set" }]);
    expect(moved.samples).toHaveLength(11);
    expect(hasSamplesAfter(moved, 4 / 30, TOL)).toBe(true);
    expect(hasSamplesAfter(moved, 10 / 30, TOL)).toBe(false);
  });

  it("seuls les points posés à l'image de départ partent, en pixels analysés", () => {
    const a = sliding("p1", 3);
    const b = newPoint("p2", { x: 100, y: 100 }, 2, SOURCE);
    const start = startingPoints([a, b], 1 / 30, 0.5, TOL);
    expect(start).toHaveLength(1);
    expect(start[0]).toMatchObject({ id: "p1", x: 251, y: 200 });
    expect(start[0]?.feature_w).toBe(a.feature.w / 2);
  });

  it("les instants communs sont ceux où tous les points ont une position", () => {
    const a = sliding("p1", 5);
    const b = { ...sliding("p2", 5), samples: sliding("p2", 5).samples.slice(2) };
    expect(commonTimes([a, b], TOL)).toEqual([2, 3, 4, 5].map((k) => k / 30));
  });

  it("la clé d'un suivi suit le clip et l'empreinte du média, sinon son chemin", () => {
    const media = { path: "/a.mp4", width: 1920, height: 1080, duration: 10 };
    expect(trackKey("c1", { ...media, fingerprint: "123:abc" })).toBe("c1|f:123:abc");
    expect(trackKey("c1", media)).toBe("c1|p:/a.mp4|1920x1080|10");
  });

  it("un suivi gardé se relit ; une autre version ou une forme fausse est ignorée", () => {
    const data = { ...emptyTrack("c1", "m1", SOURCE), points: [sliding("p1", 3)] };
    const copy = JSON.parse(JSON.stringify(data)) as unknown;
    expect(asTrackData(copy)).toEqual(data);
    expect(asTrackData({ ...data, version: 2 })).toBeNull();
    expect(asTrackData({ ...data, options: { ...DEFAULT_OPTIONS, below: "fly" } })).toBeNull();
  });

  it("la vue du panneau garde les positions au dixième de pixel et les positions posées", () => {
    const data = { ...emptyTrack("c1", "m1", SOURCE), points: [sliding("p1", 3)] };
    const [back] = pointsOfView(viewOf(data));
    expect(back?.samples[2]).toMatchObject({ x: 504, y: 400, c: 0.95, state: "tracked" });
    expect(back?.samples[2]?.t).toBeCloseTo(2 / 30, 3);
    expect(back?.samples[0]?.state).toBe("set");
    // Un long suivi est éclairci, mais la position posée reste.
    const long = { ...emptyTrack("c1", "m1", SOURCE), points: [sliding("p1", 6000)] };
    const view = viewOf(long);
    expect(view.points[0]?.t.length).toBeLessThan(2500);
    expect(view.points[0]?.s[0]).toBe("s");
    expect(JSON.stringify(view).length).toBeLessThan(64 * 1024);
  });

  it("les formes du panneau gardent les positions et contiennent le motif", () => {
    const a = sliding("p1", 3);
    const shape = asShape({
      id: "p1",
      feature: { w: 30, h: 30 },
      search: { w: 10, h: 10 },
      attach: { x: 5, y: 0 },
    });
    expect(shape?.search).toEqual({ w: 32, h: 32 });
    const [kept, added] = withShapes(
      [a],
      [
        shape ?? { id: "p1", feature: a.feature, search: a.search, attach: a.attach },
        { id: "p2", feature: a.feature, search: a.search, attach: { x: 0, y: 0 } },
      ],
    );
    expect(kept?.samples).toEqual(a.samples);
    expect(kept?.attach).toEqual({ x: 5, y: 0 });
    expect(added?.samples).toEqual([]);
    expect(asShape({ id: "../x", feature: a.feature, search: a.search, attach: a.attach })).toBe(
      null,
    );
  });

  it("donne un id libre et passe le seuil au programme natif entre 0 et 1", () => {
    expect(freePointId([sliding("p1", 1), sliding("p3", 1)])).toBe("p2");
    expect(workerOptions(DEFAULT_OPTIONS)).toMatchObject({ threshold: 0.8, prefilter: "blur" });
  });

  it("adapte le motif sous le seuil par défaut, au lieu d'arrêter le point", () => {
    expect(DEFAULT_OPTIONS.below).toBe("adapt");
    expect(workerOptions(DEFAULT_OPTIONS)).toMatchObject({ below: "adapt" });
  });
});
