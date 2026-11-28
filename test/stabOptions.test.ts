import { describe, expect, it } from "vitest";
import { asOptions, optionsFrom } from "../src/options";
import { analysisSide, maxAnalysisFrames, stabSettings, writesKeyframes } from "../src/stabOptions";

const BASE = optionsFrom({});

describe("réglages du stabilisateur complet", () => {
  it("traduit les réglages pour le programme natif, points retirés triés", () => {
    expect(stabSettings(BASE, [7, 2])).toEqual({
      method: "similarity",
      smoothing: 0.5,
      locked: false,
      keep_scale: false,
      framing: "auto",
      max_zoom: 1.5,
      extra_zoom: 0,
      rolling_shutter: false,
      synth_range: 6,
      feather: 24,
      removed: [2, 7],
    });
    const s = stabSettings({ ...BASE, camera: "locked", extraZoom: 10, keepScale: true }, []);
    expect(s.locked).toBe(true);
    expect(s.extra_zoom).toBeCloseTo(0.1);
    expect(s.keep_scale).toBe(true);
  });

  it("garde les images clés pour la position et la similitude seules, sinon un rendu", () => {
    expect(writesKeyframes(BASE)).toBe(true);
    expect(writesKeyframes({ ...BASE, method: "position", framing: "none" })).toBe(true);
    expect(writesKeyframes({ ...BASE, method: "perspective" })).toBe(false);
    expect(writesKeyframes({ ...BASE, method: "mesh" })).toBe(false);
    expect(writesKeyframes({ ...BASE, rollingShutter: true })).toBe(false);
    expect(writesKeyframes({ ...BASE, framing: "synthesize" })).toBe(false);
    expect(writesKeyframes({ ...BASE, framing: "crop" })).toBe(false);
  });

  it("analyse plus finement et moins d'images quand l'analyse est détaillée", () => {
    expect(analysisSide(BASE)).toBe(480);
    expect(analysisSide({ detailed: true })).toBe(960);
    expect(maxAnalysisFrames({ detailed: true })).toBeLessThan(maxAnalysisFrames(BASE));
  });

  it("refuse un message du panneau aux réglages hors bornes", () => {
    expect(asOptions(BASE)).toEqual(BASE);
    expect(asOptions({ ...BASE, method: "subspace" })).toBe(null);
    expect(asOptions({ ...BASE, framing: "zoom" })).toBe(null);
    expect(asOptions({ ...BASE, extraZoom: 80 })).toBe(null);
    expect(asOptions({ ...BASE, synthRange: 0 })).toBe(null);
    expect(asOptions({ ...BASE, feather: -1 })).toBe(null);
  });
});
