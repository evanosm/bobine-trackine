import { describe, expect, it } from "vitest";
import { asTrackMessage, outputKinds } from "../src/trackMessages";
import { frameSize, lotRange, snapTime, trackPlan } from "../src/trackPlan";

const HD = { width: 1920, height: 1080 };
const CLIP = { start: 2, end: 6 };

describe("analyse de points : ce qu'on demande à Bobine", () => {
  it("analyse à 960 px un clip court, à 640 px puis moins vite un clip long", () => {
    expect(trackPlan(HD, 10, 30)).toEqual({ box: 960, fps: 30 });
    expect(trackPlan(HD, 60, 30)).toEqual({ box: 640, fps: 30 });
    const long = trackPlan(HD, 600, 30);
    expect(long.box).toBe(640);
    expect(long.fps).toBeLessThan(30);
    expect(trackPlan(HD, 10, 60).fps).toBe(30);
    expect(frameSize({ width: 1080, height: 1920 }, 960)).toEqual({ width: 540, height: 960 });
  });

  it("cale un instant sur la grille des images du média", () => {
    expect(snapTime(1.016, 30)).toBeCloseTo(1, 9);
    expect(snapTime(1.02, 30)).toBeCloseTo(31 / 30, 9);
  });

  it("en avant : de l'image affichée à la fin du clip, ou une seule image de plus", () => {
    expect(lotRange("forward", null, 3, CLIP, 30)).toEqual({ from: 3, to: 6 });
    const one = lotRange("forward", 1, 3, CLIP, 30);
    expect(one?.from).toBe(3);
    expect(one?.to).toBeCloseTo(3 + 1.5 / 30, 9);
    expect(lotRange("forward", null, 6 - 0.5 / 30, CLIP, 30)).toBeNull();
  });

  it("en arrière : une image tombe pile sur l'image affichée", () => {
    const all = lotRange("backward", null, 3, CLIP, 30);
    expect(all?.from).toBeCloseTo(2, 9);
    expect(all?.to).toBeCloseTo(3 + 0.5 / 30, 9);
    const one = lotRange("backward", 1, 3, CLIP, 30);
    expect(one?.from).toBeCloseTo(3 - 1 / 30, 9);
    expect(lotRange("backward", null, 2, CLIP, 30)).toBeNull();
  });
});

describe("messages du suivi de points", () => {
  it("lit les messages du panneau et refuse ceux qui sont mal formés", () => {
    expect(asTrackMessage({ type: "track-open", clip: "c1" })).toEqual({
      type: "track-open",
      clip: "c1",
    });
    expect(
      asTrackMessage({ type: "track-run", clip: "c1", direction: "backward", steps: 1, from: 2 }),
    ).toEqual({ type: "track-run", clip: "c1", direction: "backward", steps: 1, from: 2 });
    expect(
      asTrackMessage({ type: "track-run", clip: "c1", direction: "up", steps: null, from: 2 }),
    ).toBeNull();
    expect(
      asTrackMessage({ type: "track-set", clip: "c1", point: "p1", t: 1, x: Number.NaN, y: 0 }),
    ).toBeNull();
    expect(
      asTrackMessage({
        type: "track-apply",
        clip: "c1",
        output: { kind: "transform", target: "t1", axes: "x", rotation: false, scale: true },
      }),
    ).toMatchObject({ output: { axes: "x" } });
    expect(asTrackMessage({ type: "track-apply", clip: "c1", output: { kind: "fly" } })).toBeNull();
  });

  it("propose les sorties que les points et Bobine permettent", () => {
    const all = { nulls: true, cornerPin: true };
    expect(outputKinds(0, all)).toEqual([]);
    expect(outputKinds(2, all)).toEqual(["stabilize", "transform", "raw"]);
    expect(outputKinds(3, all)).toEqual(["stabilize", "transform", "raw", "corners"]);
    expect(outputKinds(4, { nulls: false, cornerPin: false })).toEqual(["stabilize", "transform"]);
  });
});
