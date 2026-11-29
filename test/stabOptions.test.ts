import { describe, expect, it } from "vitest";
import { asOptions, optionsFrom } from "../src/options";
import {
  analysisSide,
  detailedFits,
  maxAnalysisFrames,
  stabSettings,
  writesKeyframes,
} from "../src/stabOptions";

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
    expect(analysisSide({ detailed: false })).toBe(480);
    expect(analysisSide({ detailed: true })).toBe(960);
    expect(maxAnalysisFrames({ detailed: true })).toBeLessThan(
      maxAnalysisFrames({ detailed: false }),
    );
  });

  it("analyse en détail par défaut, sauf un clip trop long pour un lot à 960 px", () => {
    expect(BASE.detailed).toBe(true);
    const hd = { width: 1920, height: 1080 };
    expect(detailedFits(hd, 20, 30)).toBe(true);
    expect(detailedFits(hd, 60, 30)).toBe(false);
    expect(detailedFits(hd, 60, 12)).toBe(true);
    // Un plan carré pèse plus par image : il passe à 480 px plus tôt.
    expect(detailedFits({ width: 1080, height: 1080 }, 20, 30)).toBe(false);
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
