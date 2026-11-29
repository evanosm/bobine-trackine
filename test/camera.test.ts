import { describe, expect, it } from "vitest";
import {
  asCameraData,
  asCameraMessage,
  type CameraFrame,
  cameraFps,
  cameraKey,
  cameraPlan,
  cameraView,
  compactSolve,
  DEFAULT_CAMERA,
  emptyCamera,
  errorLevel,
  frameIndexAt,
  gridLines,
  hitPlane,
  lassoPoints,
  nextSelection,
  ontoPlane,
  type Plane,
  pickPoint,
  planeOf,
  planeQuads,
  pointsAt,
  project,
  rayThrough,
  rectCorners,
  type Solve,
  solveParams,
} from "../src/camera";

const LOT = { width: 101, height: 101 };
const SOURCE = { width: 202, height: 202 };
const still = (t = 0): CameraFrame => ({
  t,
  rotation: [1, 0, 0, 0],
  position: [0, 0, 0],
  focal: 100,
  solved: true,
});

describe("suivre la caméra : réglages", () => {
  it("se garde sous la clé du suivi de points du clip, marquée", () => {
    expect(cameraKey("c1|f:abc")).toBe("c1|f:abc|camera");
  });

  it("une focale connue en millimètres devient des pixels du lot, d'après la largeur du capteur", () => {
    const known = { ...DEFAULT_CAMERA, focal: "known" as const, length: 36, sensor: 36 };
    const p = solveParams(known, { width: 1920, height: 1080 }, { width: 480, height: 270 });
    expect(p).toEqual({ focal_mode: "fixed_known", focal: 480, points: 500 });
    const px = { ...known, unit: "px" as const, length: 1000 };
    expect(solveParams(px, { width: 1920, height: 1080 }, { width: 480, height: 270 }).focal).toBe(
      250,
    );
    expect(solveParams(DEFAULT_CAMERA, SOURCE, LOT)).toEqual({
      focal_mode: "fixed_unknown",
      points: 500,
    });
    expect(
      solveParams({ ...DEFAULT_CAMERA, focal: "varying", detail: "fine" }, SOURCE, LOT),
    ).toEqual({ focal_mode: "varying", points: 1000 });
  });

  it("analyse à la cadence du média, moins souvent pour un long clip", () => {
    expect(cameraFps(25, 10)).toBe(25);
    expect(cameraFps(60, 10)).toBe(30);
    expect(cameraFps(30, 200)).toBe(15);
  });

  it("analyse à 960 px quand le clip tient dans un lot, à 480 px sinon", () => {
    const hd = { width: 1920, height: 1080 };
    expect(cameraPlan(hd, 24, 10)).toEqual({ box: 960, fps: 24 });
    expect(cameraPlan(hd, 30, 40)).toEqual({ box: 480, fps: 30 });
    const long = cameraPlan(hd, 30, 600);
    expect(long.box).toBe(480);
    expect(long.fps).toBeLessThan(30);
  });
});

describe("suivre la caméra : résolution gardée", () => {
  const raw = {
    status: "solved",
    reason: null,
    width: 101,
    height: 101,
    error: { mean: 0.15, rms: 0.3 },
    frames: [still(0), still(1 / 30)],
    points: [
      {
        position: [0, 0, 1],
        error: 0.2,
        seen: [
          [0, 50, 50],
          [1, 50, 50],
        ],
      },
      { position: [0.5, 0, 1], error: 1.4, seen: [[1, 100, 50]] },
    ],
  };

  it("ne garde de chaque point que la première et la dernière image où il est vu", () => {
    const solve = compactSolve(raw);
    expect(solve.points).toEqual([
      { position: [0, 0, 1], error: 0.2, from: 0, to: 1 },
      { position: [0.5, 0, 1], error: 1.4, from: 1, to: 1 },
    ]);
    const data = { ...emptyCamera("c1", "m1", SOURCE), solve, range: { start: 0, end: 1 } };
    expect(asCameraData(JSON.parse(JSON.stringify(data)))).toEqual(data);
    expect(asCameraData({ ...data, version: 9 })).toBeNull();
  });

  it("dessine à une image les points vus là, en pixels de la source", () => {
    const solve = compactSolve(raw);
    expect(pointsAt(solve, SOURCE, 0)).toEqual([{ i: 0, x: 100.5, y: 100.5, e: 0.2 }]);
    expect(pointsAt(solve, SOURCE, 1).map((p) => p.i)).toEqual([0, 1]);
    expect(frameIndexAt(solve.frames, 0.03)).toBe(1);
    expect(errorLevel(0.2)).toBe("good");
    expect(errorLevel(0.7)).toBe("fair");
    expect(errorLevel(1.4)).toBe("poor");
  });

  it("la vue du panneau dit l'état sans le nuage de points", () => {
    const data = { ...emptyCamera("c1", "m1", SOURCE), solve: compactSolve(raw) };
    expect(cameraView(data)).toEqual({
      clip: "c1",
      settings: DEFAULT_CAMERA,
      status: "solved",
      reason: null,
      points: 2,
      error: 0.15,
      lot: { width: 101, height: 101 },
    });
  });
});

describe("suivre la caméra : projection", () => {
  it("projette comme le programme natif : centre optique au milieu, focale en pixels du lot", () => {
    expect(project(still(), LOT, [0, 0, 1])).toEqual({ x: 50, y: 50 });
    expect(project(still(), LOT, [1, 0, 2])).toEqual({ x: 100, y: 50 });
    expect(project(still(), LOT, [0, 0, -1])).toBeNull();
    // Caméra tournée de 90° vers la droite : elle regarde l'axe x du monde.
    const turned = { ...still(), rotation: [Math.SQRT1_2, 0, Math.SQRT1_2, 0] } as CameraFrame;
    const p = project(turned, LOT, [3, 0, 0]);
    expect(p?.x).toBeCloseTo(50, 9);
    expect(p?.y).toBeCloseTo(50, 9);
  });

  it("le rayon d'un pixel retombe sur ce pixel et coupe un plan", () => {
    const cam = { ...still(), position: [0.2, -0.1, 0] } as CameraFrame;
    const ray = rayThrough(cam, LOT, { x: 70, y: 40 });
    const plane = {
      origin: [0, 0, 4] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    const hit = hitPlane(ray, plane);
    expect(hit?.[2]).toBeCloseTo(4, 9);
    const back = hit ? project(cam, LOT, hit) : null;
    expect(back?.x).toBeCloseTo(70, 9);
    expect(back?.y).toBeCloseTo(40, 9);
    expect(hitPlane({ from: [0, 0, 0], dir: [0, 0, -1] }, plane)).toBeNull();
  });
});

describe("suivre la caméra : choix de points", () => {
  const shown = [
    { i: 0, x: 10, y: 10, e: 0.1 },
    { i: 1, x: 50, y: 50, e: 0.1 },
    { i: 2, x: 52, y: 90, e: 0.1 },
  ];

  it("un clic prend le point le plus proche ; un lasso prend ceux qu'il entoure", () => {
    expect(pickPoint(shown, { x: 49, y: 52 }, 5)).toBe(1);
    expect(pickPoint(shown, { x: 30, y: 30 }, 5)).toBeNull();
    const lasso = [
      { x: 40, y: 40 },
      { x: 60, y: 40 },
      { x: 60, y: 100 },
      { x: 40, y: 100 },
    ];
    expect(lassoPoints(shown, lasso)).toEqual([1, 2]);
  });

  it("Maj ajoute ou retire un point ; sans Maj, le choix est remplacé", () => {
    expect(nextSelection([1, 2], [0], false)).toEqual([0]);
    expect(nextSelection([1, 2], [0], true)).toEqual([1, 2, 0]);
    expect(nextSelection([1, 2], [2], true)).toEqual([1]);
    expect(nextSelection([1], [1, 2], true)).toEqual([1, 2]);
    expect(nextSelection([1], [], false)).toEqual([]);
  });
});

describe("suivre la caméra : plan et rectangle", () => {
  const plane: Plane = {
    origin: [0, 0, 5],
    normal: [0, 0, -1],
    u: [1, 0, 0],
    v: [0, 1, 0],
    center: [0, 0, 5],
    side: 2,
  };

  it("lit le plan rendu par camera_plane : axes du rectangle par défaut et son côté", () => {
    const read = planeOf({
      plane: { origin: [0, 0, 5], normal: [0, 0, -1] },
      rect: {
        center: [0, 0, 5],
        width: 2,
        corners: [
          [-1, -1, 5],
          [1, -1, 5],
          [1, 1, 5],
          [-1, 1, 5],
        ],
      },
    });
    expect(read).toEqual(plane);
  });

  it("le rectangle prend sa taille, ses proportions et son angle dans le plan", () => {
    const flat = rectCorners(plane, { center: [0, 0, 5], size: 100, ratio: 2, angle: 0 });
    expect(flat).toEqual([
      [-1, -0.5, 5],
      [1, -0.5, 5],
      [1, 0.5, 5],
      [-1, 0.5, 5],
    ]);
    const turned = rectCorners(plane, { center: [0, 0, 5], size: 100, ratio: 2, angle: 90 });
    expect(turned[0][0]).toBeCloseTo(0.5, 9);
    expect(turned[0][1]).toBeCloseTo(-1, 9);
    expect(ontoPlane(plane, [0.3, 0.2, 7])).toEqual([0.3, 0.2, 5]);
    expect(gridLines(flat, 4)).toHaveLength(10);
  });

  it("les coins projetés à chaque image vont dans l'ordre de l'effet de coins, en pixels de la source", () => {
    const solve: Solve = {
      status: "solved",
      reason: null,
      width: 101,
      height: 101,
      error: { mean: 0.1, rms: 0.1 },
      frames: [still(0), { ...still(1), position: [0, 0, 10] }],
      points: [],
    };
    const quads = planeQuads(
      solve,
      SOURCE,
      rectCorners(plane, { center: [0, 0, 5], size: 100, ratio: 1, angle: 0 }),
    );
    // La seconde caméra est derrière le plan : sautée.
    expect(quads).toHaveLength(1);
    const [tl, tr, br, bl] = quads[0]?.q ?? [];
    expect(tl).toEqual({ x: 60.5, y: 60.5 });
    expect(tr?.x).toBeCloseTo(140.5, 9);
    expect(br?.y).toBeCloseTo(140.5, 9);
    expect(bl?.x).toBeCloseTo(60.5, 9);
  });
});

describe("suivre la caméra : messages", () => {
  it("lit les messages du panneau et refuse ceux qui sont mal formés", () => {
    const rect = { center: [0, 0, 5], size: 120, ratio: 1.5, angle: 10 };
    expect(
      asCameraMessage({
        type: "camera-apply",
        clip: "c",
        reference: 3,
        output: { kind: "plane", target: "v2", points: [1, 2, 3], rect },
      }),
    ).toEqual({
      type: "camera-apply",
      clip: "c",
      reference: 3,
      output: { kind: "plane", target: "v2", points: [1, 2, 3], rect },
    });
    expect(
      asCameraMessage({
        type: "camera-apply",
        clip: "c",
        reference: 0,
        output: { kind: "nulls", points: [-1] },
      }),
    ).toBeNull();
    expect(
      asCameraMessage({ type: "camera-settings", clip: "c", settings: { focal: "fast" } }),
    ).toBeNull();
    expect(asCameraMessage({ type: "camera-frame-get", clip: "c", t: 1.5 })).toEqual({
      type: "camera-frame-get",
      clip: "c",
      t: 1.5,
    });
  });
});
