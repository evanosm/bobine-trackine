import { describe, expect, it } from "vitest";
import {
  addableLayers,
  addLayer,
  asSavedLayers,
  layerId,
  listLayers,
  NO_LAYERS,
  neighbourOf,
  parseLayerId,
  removeLayer,
  setLayerPrefs,
} from "../src/layers";
import type { SummaryItem } from "../src/workspaceMessages";

const item = (tool: SummaryItem["tool"], more: Partial<SummaryItem> = {}): SummaryItem => ({
  tool,
  mask: null,
  maskIndex: 0,
  points: 0,
  from: 1,
  to: 2,
  analysed: 30,
  doubtful: 0,
  status: null,
  ...more,
});

describe("calques de suivi", () => {
  it("l'id d'un calque se relit : un type, ou un masque précis", () => {
    expect(layerId("track")).toBe("track");
    expect(layerId("mask", "m2")).toBe("mask:m2");
    expect(parseLayerId("mask:m2")).toEqual({ kind: "mask", mask: "m2" });
    expect(parseLayerId("surface")).toEqual({ kind: "surface", mask: null });
    expect(parseLayerId("mask")).toBeNull();
    expect(parseLayerId("mask:")).toBeNull();
    expect(parseLayerId("warp")).toBeNull();
  });

  it("les suivis connus de la logique deviennent des calques, après ceux gardés", () => {
    const saved = addLayer(NO_LAYERS, "stabilize", []);
    const layers = listLayers(saved, [item("track", { points: 2 }), item("camera")], []);
    expect(layers.map((l) => l.id)).toEqual(["stabilize", "track", "camera"]);
    expect(layers[1]).toMatchObject({ points: 2, range: { from: 1, to: 2 }, visible: true });
    expect(layers[0]?.range).toBeNull();
  });

  it("chaque calque a sa propre couleur tant qu'il en reste", () => {
    const layers = listLayers(NO_LAYERS, [item("track"), item("surface"), item("camera")], []);
    expect(new Set(layers.map((l) => l.color)).size).toBe(3);
    const saved = addLayer(NO_LAYERS, "stabilize", layers);
    const next = listLayers(saved, [item("track"), item("surface"), item("camera")], []);
    expect(new Set(next.map((l) => l.color)).size).toBe(4);
  });

  it("un calque de masque prend le rang du masque et disparaît avec lui", () => {
    const items = [item("mask", { mask: "k2", maskIndex: 2 })];
    expect(listLayers(NO_LAYERS, items, ["k1", "k2"])[0]).toMatchObject({
      id: "mask:k2",
      maskIndex: 2,
    });
    expect(listLayers(NO_LAYERS, items, ["k1"])).toEqual([]);
  });

  it("ajouter un calque déjà là ne le double pas", () => {
    const once = addLayer(NO_LAYERS, "surface", []);
    const twice = addLayer(once, "surface", listLayers(once, [], []));
    expect(twice.order).toEqual(["surface"]);
    expect(addLayer(NO_LAYERS, "warp", []).order).toEqual([]);
  });

  it("nom, œil et cadenas se gardent ; un nom vide rend le nom par défaut", () => {
    let saved = setLayerPrefs(NO_LAYERS, "track", { name: "  Fenêtre gauche ", locked: true });
    saved = setLayerPrefs(saved, "track", { hidden: true });
    const [layer] = listLayers(saved, [], []);
    expect(layer).toMatchObject({ name: "Fenêtre gauche", locked: true, visible: false });
    saved = setLayerPrefs(saved, "track", { name: "" });
    expect(listLayers(saved, [], [])[0]?.name).toBeNull();
  });

  it("supprimer un calque l'ôte de la liste et oublie ses réglages", () => {
    const saved = setLayerPrefs(addLayer(NO_LAYERS, "camera", []), "camera", { name: "Plan" });
    const removed = removeLayer(saved, "camera");
    expect(removed).toEqual({ order: [], prefs: {} });
  });

  it("on ne propose d'ajouter que ce qui manque : un de chaque type, un par masque", () => {
    const layers = listLayers(
      NO_LAYERS,
      [item("track"), item("mask", { mask: "k1" })],
      ["k1", "k2"],
    );
    expect(addableLayers(layers, ["k1", "k2"])).toEqual([
      "surface",
      "mask:k2",
      "camera",
      "stabilize",
    ]);
  });

  it("quand un calque part, on choisit le suivant, sinon le précédent", () => {
    const layers = listLayers(NO_LAYERS, [item("track"), item("surface"), item("camera")], []);
    expect(neighbourOf(layers, "surface")?.id).toBe("camera");
    expect(neighbourOf(layers, "camera")?.id).toBe("surface");
    expect(neighbourOf([], "camera")).toBeNull();
  });

  it("des réglages relus abîmés sont nettoyés, pas refusés en bloc", () => {
    const saved = asSavedLayers({
      order: ["track", "track", "warp", 3, "mask:k1"],
      prefs: { track: { name: "A", hidden: "oui", locked: true }, warp: { name: "B" } },
    });
    expect(saved).toEqual({
      order: ["track", "mask:k1"],
      prefs: { track: { name: "A", locked: true } },
    });
    expect(asSavedLayers("n'importe quoi")).toEqual(NO_LAYERS);
  });
});
