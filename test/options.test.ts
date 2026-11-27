import { describe, expect, it } from "vitest";
import {
  asPanelMessage,
  type Job,
  type Options,
  optionsFrom,
  outputsFor,
  PRESETS,
  presetOf,
  remaining,
  stabilizeParams,
} from "../src/options";

const BASE: Options = optionsFrom({});

describe("réglages d'un calcul", () => {
  it("prend les réglages de « Mes extensions », bornés, et les défauts sinon", () => {
    expect(BASE).toEqual({
      camera: "smooth",
      smoothing: 50,
      crop: true,
      maxCrop: 150,
      scale: false,
      rotation: false,
      output: "clip",
    });
    const o = optionsFrom({
      smoothing: 300,
      locked: true,
      "max-crop": 90,
      "follow-rotation": true,
    });
    expect(o.smoothing).toBe(100);
    expect(o.camera).toBe("locked");
    expect(o.maxCrop).toBe(100);
    expect(o.rotation).toBe(true);
  });

  it("traduit les réglages en paramètres du programme natif", () => {
    expect(stabilizeParams(BASE)).toEqual({ smoothing: 0.5, max_zoom: 1.5, locked: false });
    expect(stabilizeParams({ ...BASE, crop: false }).max_zoom).toBe(1);
    expect(stabilizeParams({ ...BASE, camera: "locked" }).locked).toBe(true);
  });

  it("reconnaît le préréglage choisi, et « Personnalisé » dès qu'un réglage s'en écarte", () => {
    for (const action of ["stabilize", "follow"] as const) {
      for (const preset of PRESETS[action]) {
        expect(presetOf(action, preset.apply(BASE))).toBe(preset.id);
      }
    }
    expect(presetOf("stabilize", { ...BASE, smoothing: 40 })).toBe("custom");
    // Caméra fixe : le lissage ne compte plus.
    expect(presetOf("stabilize", { ...BASE, camera: "locked", smoothing: 12 })).toBe("tripod");
    expect(presetOf("follow", { ...BASE, scale: true })).toBe("custom");
  });

  it("n'accepte du panneau que des messages bien formés", () => {
    expect(asPanelMessage({ type: "run", clip: "c1", options: BASE })).toEqual({
      type: "run",
      clip: "c1",
      options: BASE,
    });
    expect(asPanelMessage({ type: "run", clip: "c1", options: { ...BASE, smoothing: 500 } })).toBe(
      null,
    );
    // Une sortie inconnue est refusée.
    expect(asPanelMessage({ type: "run", clip: "c1", options: { ...BASE, output: "nul" } })).toBe(
      null,
    );
    expect(asPanelMessage({ type: "cancel" })).toEqual({ type: "cancel" });
    expect(asPanelMessage("run")).toBe(null);
    expect(asPanelMessage({ type: "status", busy: true, job: { clip: 1 } })).toEqual({
      type: "status",
      busy: true,
      job: null,
    });
  });

  it("estime le temps restant d'après la progression, pas avant 2 %", () => {
    const job: Job = {
      clip: "c1",
      name: "plan.mp4",
      action: "stabilize",
      progress: 0.25,
      started: 0,
      cancelling: false,
    };
    expect(remaining(job, 10_000)).toBe(30);
    expect(remaining({ ...job, progress: 0.01 }, 10_000)).toBe(null);
    expect(remaining({ ...job, progress: null }, 10_000)).toBe(null);
  });
});

describe("sortie d'un suivi", () => {
  it("propose l'objet nul seulement si Bobine sait en créer", () => {
    expect(outputsFor(false)).toEqual(["clip"]);
    expect(outputsFor(true)).toEqual(["clip", "null"]);
    expect(optionsFrom({ "follow-null": true }).output).toBe("null");
    expect(
      asPanelMessage({ type: "run", clip: "c1", options: { ...BASE, output: "null" } }),
    ).not.toBe(null);
  });
});
