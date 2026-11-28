import { describe, expect, it } from "vitest";
import { asOptions, optionsFrom } from "../src/options";
import { asStabMessage, pointsInLasso, type StabPoint } from "../src/stabMessages";

const BASE = optionsFrom({});

describe("messages du stabilisateur", () => {
  it("lit les demandes du panneau, avec des réglages valides", () => {
    expect(
      asStabMessage({ type: "stab-look", clip: "c1", time: 1.5, options: BASE }, asOptions),
    ).toEqual({ type: "stab-look", clip: "c1", time: 1.5, options: BASE });
    expect(
      asStabMessage(
        { type: "stab-remove", clip: "c1", time: 0, options: BASE, ids: [3, 4] },
        asOptions,
      ),
    ).toEqual({ type: "stab-remove", clip: "c1", time: 0, options: BASE, ids: [3, 4] });
    expect(
      asStabMessage(
        { type: "stab-remove", clip: "c1", time: 0, options: BASE, ids: [-1] },
        asOptions,
      ),
    ).toBe(null);
    expect(
      asStabMessage({ type: "stab-look", clip: "c1", time: 0, options: { camera: 1 } }, asOptions),
    ).toBe(null);
  });

  it("lit l'état envoyé au panneau, sans résumé s'il est mal formé", () => {
    const state = {
      type: "stab-state",
      clip: "c1",
      analyzed: true,
      points: [{ id: 1, x: 0.5, y: 0.5, agrees: true }],
      removed: [2],
      summary: {
        keyframes: false,
        zoom: 1.1,
        zoom_capped: false,
        cropped: 0.17,
        uncovered: 0,
        readout: 0,
      },
    };
    expect(asStabMessage(state, () => null)).toEqual(state);
    expect(asStabMessage({ ...state, summary: { zoom: "x" } }, () => null)).toEqual({
      ...state,
      summary: null,
    });
    expect(asStabMessage({ ...state, points: [{ id: "a" }] }, () => null)).toBe(null);
  });

  it("choisit les points entourés par le lasso", () => {
    const points: StabPoint[] = [
      { id: 1, x: 0.2, y: 0.2, agrees: true },
      { id: 2, x: 0.5, y: 0.5, agrees: true },
      { id: 3, x: 0.8, y: 0.8, agrees: false },
    ];
    const square = [
      { x: 0.4, y: 0.4 },
      { x: 0.9, y: 0.4 },
      { x: 0.9, y: 0.9 },
      { x: 0.4, y: 0.9 },
    ];
    expect(pointsInLasso(points, square)).toEqual([2, 3]);
    expect(pointsInLasso(points, square.slice(0, 2))).toEqual([]);
  });
});
