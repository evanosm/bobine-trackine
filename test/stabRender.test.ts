import type { FramesRequest } from "@bobine/plugin-sdk";
import { describe, expect, it } from "vitest";
import { optionsFrom } from "../src/options";
import { stabSettings } from "../src/stabOptions";
import {
  estimatedSeconds,
  frameSize,
  newSourceIn,
  type RenderHost,
  type RenderJob,
  renderLots,
  renderName,
  renderStabilized,
  sourceRange,
} from "../src/stabRender";
import { SECOND, videoClip } from "./fixtures";

const FLICKS = SECOND;

function job(framing: "auto" | "synthesize"): RenderJob {
  return {
    media: "m1",
    range: { from: 0, to: 4 },
    fps: { num: 30, den: 1 },
    frame: { width: 1920, height: 1080 },
    key: "k",
    settings: stabSettings({ ...optionsFrom({}), method: "mesh", framing }, []),
    offset: 0,
    rate: 1,
    name: "plan stabilisé",
  };
}

/** Faux Bobine : des images à 30 im./s ; le programme natif rend celles de `[from, to)`. */
function fakeHost(calls: string[], fail?: string): RenderHost {
  let lot: { from: number; to: number } = { from: 0, to: 0 };
  const inRange = (a: number, b: number) => {
    const out: number[] = [];
    for (let i = 0; i < 120; i++) if (i / 30 >= a && i / 30 < b) out.push(i / 30);
    return out;
  };
  return {
    frames: async (request: FramesRequest) => {
      lot = { from: request.from ?? 0, to: request.to ?? 0 };
      calls.push(`frames ${lot.from.toFixed(3)}-${lot.to.toFixed(3)}`);
      return { raw: "f.raw", header: "f.json", count: 1, width: 1920, height: 1080 };
    },
    call: async <T>(method: string, params: unknown) => {
      if (method === fail) throw new Error("boom");
      const p = params as { from: number; to: number };
      const times = inRange(Math.max(p.from, lot.from), Math.min(p.to, lot.to));
      calls.push(`render ${times.length}`);
      return {
        raw: "out.raw",
        count: times.length,
        width: 1920,
        height: 1080,
        first_time: times[0] ?? null,
        last_time: times.at(-1) ?? null,
      } as T;
    },
    encodeBegin: async () => {
      calls.push("begin");
      return { session: "s1" };
    },
    encodeAppend: async () => {
      calls.push("append");
      return { frames: 0 };
    },
    encodeFinish: async () => {
      calls.push("finish");
      return { media: "rendu" };
    },
    encodeCancel: async () => {
      calls.push("cancel");
    },
  };
}

describe("rendu d'un plan stabilisé", () => {
  it("découpe la plage en lots qui ne rendent jamais deux fois la même image", () => {
    const lots = renderLots({ from: 0, to: 10 }, 30, { width: 1920, height: 1080 }, 6);
    expect(lots.length).toBeGreaterThan(5);
    for (let i = 1; i < lots.length; i++) {
      expect(lots[i]?.outFrom).toBeCloseTo(lots[i - 1]?.outTo ?? Number.NaN, 9);
    }
    // Les voisines des bords synthétisés débordent de chaque côté, dans la plage.
    expect(lots[1]?.from).toBeLessThan(lots[1]?.outFrom ?? 0);
    expect(lots[0]?.from).toBe(0);
  });

  it("rend chaque image une fois, encode en couleur puis importe le rendu", async () => {
    const calls: string[] = [];
    const done = await renderStabilized(fakeHost(calls), job("synthesize"), 0.01, {
      cancelled: false,
    });
    expect(done).toEqual({ media: "rendu", first: 0 });
    const rendered = calls
      .filter((c) => c.startsWith("render"))
      .reduce((sum, c) => sum + Number(c.split(" ")[1]), 0);
    expect(rendered).toBe(120);
    expect(calls.filter((c) => c === "begin")).toHaveLength(1);
    expect(calls.at(-1)).toBe("finish");
  });

  it("annule la session d'encodage si le rendu échoue ou est annulé", async () => {
    const calls: string[] = [];
    await expect(
      renderStabilized(fakeHost(calls), job("auto"), 0.01, { cancelled: false }),
    ).resolves.toBeTruthy();
    const failed: string[] = [];
    const signal = { cancelled: false };
    const host = fakeHost(failed);
    const append = host.encodeAppend;
    host.encodeAppend = async (request) => {
      signal.cancelled = true;
      return append(request);
    };
    await expect(renderStabilized(host, job("auto"), 0.01, signal)).rejects.toThrow();
    expect(failed.at(-1)).toBe("cancel");
  });

  it("estime la durée avant de lancer et reprend le clip au début du rendu", () => {
    // 1 800 images 1080p à 20 ms de calcul : 1 min de calcul plus le décodage et l'encodage.
    expect(estimatedSeconds(1800, 0.02, { width: 1920, height: 1080 })).toBeCloseTo(63, 0);
    const clip = { ...videoClip("c1"), source_in: 2 * FLICKS };
    expect(newSourceIn(clip, 1.9)).toBe(Math.round(0.1 * FLICKS));
    expect(frameSize({ width: 3840, height: 2160 })).toEqual({ width: 1920, height: 1080 });
    const range = sourceRange(clip, { duration: 10 * FLICKS, fps: { num: 30, den: 1 } }, 1);
    expect(range.from).toBeCloseTo(2 - 1 / 30);
    expect(range.to).toBeCloseTo(6 + 1 / 30);
    expect(renderName("/films/plan 1.mov", "stabilisé")).toBe("plan 1 stabilisé");
  });
});
