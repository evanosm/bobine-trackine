import type { Mask, ResourceState } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import { timingOf } from "../src/maskTrack";
import {
  type AiMaskFrame,
  type AiPathPoint,
  aiKeys,
  aiMaskCommands,
  aiOutline,
  aiPathToLayer,
  aiReady,
  asMaskAiMessage,
  isAiStatus,
  mergeAiFrames,
} from "../src/ml/maskAi";
import { availabilityOf, FEATURE_RESOURCES, isAvailability, missingIds } from "../src/ml/resources";
import { SECOND, videoClip } from "./fixtures";

// Source 1920 × 1080 ajustée 1:1 au cadre, lot à moitié (960 × 540).
const FRAME = { source: { width: 1920, height: 1080 }, fit: 1, scale: 0.5 };

const point = (x: number, y: number, h = 0): AiPathPoint => ({
  x,
  y,
  ix: -h,
  iy: 0,
  ox: h,
  oy: 0,
});

function frame(t: number, path: AiPathPoint[] | null): AiMaskFrame {
  return {
    t,
    path,
    area: 0.1,
    iou: 0.9,
    score: 5,
    confidence: 0.9,
    state: path ? "reliable" : "lost",
  };
}

describe("repères du masque par IA", () => {
  it("ramène le centre du lot au centre du calque, poignées à l'échelle", () => {
    const [p] = aiPathToLayer([point(480, 270, 10)], FRAME);
    expect(p?.position).toEqual({ x: 0, y: 0 });
    expect(p?.out_handle).toEqual({ x: 20, y: 0 });
    expect(p?.in_handle).toEqual({ x: -20, y: 0 });
  });

  it("aplatit le tracé du calque dans le repère du lot", () => {
    const square = [
      { position: { x: -100, y: -100 } },
      { position: { x: 100, y: -100 } },
      { position: { x: 100, y: 100 } },
    ];
    expect(aiOutline(square, FRAME)).toEqual([
      { x: 430, y: 220 },
      { x: 530, y: 220 },
      { x: 530, y: 320 },
    ]);
  });
});

describe("images clés du masque par IA", () => {
  const clip = videoClip("c1");
  const timing = timingOf(clip, 1);
  const mask = {
    id: "k1",
    path: { type: "static", value: { closed: true, points: [] } },
  } as unknown as Mask;
  const square = [point(400, 200), point(560, 200), point(560, 340), point(400, 340)];

  it("saute les images perdues et range les images clés dans le temps", () => {
    const keys = aiKeys([frame(1, square), frame(0.5, null), frame(0, square)], FRAME, timing);
    expect(keys.map((k) => k.time)).toEqual([0, SECOND]);
    expect(keys[0]?.path).toHaveLength(4);
  });

  it("remplace l'animation du tracé puis pose une image clé linéaire par image", () => {
    const keys = aiKeys([frame(0, square), frame(1, square)], FRAME, timing);
    const made = aiMaskCommands("c1", mask, keys);
    expect(made?.commands[0]).toMatchObject({ type: "SetMaskPath", time: null });
    expect(made?.commands.slice(1)).toEqual([
      expect.objectContaining({ time: 0, easing: { type: "linear" } }),
      expect.objectContaining({ time: SECOND, easing: { type: "linear" } }),
    ]);
    expect(made?.stride).toBe(1);
  });

  it("garde une image sur deux au-delà du plafond de commandes, et toujours la dernière", () => {
    const many = Array.from({ length: 700 }, (_, i) => ({ time: i, path: [] }));
    const made = aiMaskCommands("c1", mask, many);
    expect(made?.stride).toBe(2);
    expect(made?.commands.length).toBeLessThanOrEqual(500);
    expect(made?.commands.at(-1)).toMatchObject({ time: 699 });
  });

  it("ne propose rien sans image retrouvée", () => {
    expect(aiMaskCommands("c1", mask, [])).toBeNull();
  });

  it("garde l'image du lot suivant quand deux lots se recouvrent", () => {
    const a = [frame(0, square), frame(1, null)];
    const b = [frame(1, square), frame(2, square)];
    const merged = mergeAiFrames(a, b, 0.01);
    expect(merged.map((f) => [f.t, f.state])).toEqual([
      [0, "reliable"],
      [1, "reliable"],
      [2, "reliable"],
    ]);
  });
});

describe("messages du masque par IA", () => {
  it("borne les sommets et la cadence demandés", () => {
    expect(
      asMaskAiMessage({ type: "mask-ai-run", clip: "c", mask: "k", from: 1, points: 999, fps: 99 }),
    ).toEqual({ type: "mask-ai-run", clip: "c", mask: "k", from: 1, points: 128, fps: 30 });
  });

  it("refuse un départ qui n'est pas un nombre", () => {
    expect(asMaskAiMessage({ type: "mask-ai-run", clip: "c", mask: "k", from: "x" })).toBeNull();
  });

  it("lit l'état des ressources", () => {
    const status = { resources: "work", runtime: true, models: { edgetam: false } };
    expect(isAiStatus(status)).toBe(true);
    expect(aiReady(status as never)).toBe(false);
    expect(asMaskAiMessage({ type: "mask-ai-status", status })).toEqual({
      type: "mask-ai-status",
      status,
      availability: null,
    });
    const availability = { mask: { state: "missing", bytes: 64e6 }, match: { state: "ready" } };
    expect(asMaskAiMessage({ type: "mask-ai-status", status, availability })).toMatchObject({
      availability,
    });
    expect(asMaskAiMessage({ type: "mask-ai-check" })).toEqual({ type: "mask-ai-check" });
    expect(asMaskAiMessage({ type: "ai-fetch", feature: "match" })).toEqual({
      type: "ai-fetch",
      feature: "match",
    });
    expect(asMaskAiMessage({ type: "ai-fetch", feature: "tout" })).toBeNull();
  });
});

const state = (
  id: string,
  s: ResourceState["state"],
  size = 1000,
  downloaded = 0,
): ResourceState => ({ id, path: `${id}.onnx`, size, state: s, downloaded, error: null });

describe("fichiers de l'IA (API ressources de Bobine 0.6.6)", () => {
  const worker = { resources: "bobine" as const, runtime: false, models: { edgetam: false } };
  const all = (s: ResourceState["state"]) => FEATURE_RESOURCES.mask.map((id) => state(id, s));

  it("dit prêt quand le programme natif a déjà les fichiers, même sans l'API", () => {
    const here = { resources: "work" as const, runtime: true, models: { edgetam: true } };
    expect(availabilityOf("mask", null, here)).toEqual({ state: "ready" });
    expect(availabilityOf("match", null, here)).toEqual({ state: "unsupported" });
  });

  it("grise l'IA avec une Bobine sans l'API ou sans ressources déclarées", () => {
    expect(availabilityOf("mask", null, worker)).toEqual({ state: "unsupported" });
    expect(availabilityOf("mask", [state("autre", "missing")], worker)).toEqual({
      state: "unsupported",
    });
  });

  it("annonce la taille qui reste à télécharger pour un usage", () => {
    const states = [...all("missing"), state("xfeat", "missing", 5000)];
    states[0] = state("onnxruntime", "ready", 35e6);
    expect(availabilityOf("mask", states, worker)).toEqual({ state: "missing", bytes: 5000 });
    expect(missingIds("mask", states)).toEqual(FEATURE_RESOURCES.mask.slice(1));
  });

  it("suit un téléchargement en cours, puis un échec", () => {
    const states = all("missing");
    states[1] = state(FEATURE_RESOURCES.mask[1] ?? "", "downloading", 1000, 500);
    expect(availabilityOf("mask", states, worker)).toMatchObject({
      state: "downloading",
      value: 500 / 6000,
    });
    states[1] = { ...state("x", "failed"), id: FEATURE_RESOURCES.mask[1] ?? "", error: "network" };
    expect(availabilityOf("mask", states, worker)).toMatchObject({
      state: "failed",
      error: "network",
    });
    expect(availabilityOf("mask", all("ready"), worker)).toEqual({ state: "ready" });
  });

  it("refuse une disponibilité mal formée", () => {
    expect(isAvailability({ state: "missing" })).toBe(false);
    expect(isAvailability({ state: "ready" })).toBe(true);
    expect(isAvailability({ state: "plein" })).toBe(false);
  });
});
