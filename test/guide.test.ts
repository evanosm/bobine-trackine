import { beforeEach, describe, expect, it } from "vitest";
import {
  clampRect,
  GUIDE_STEPS,
  GUIDE_STORE,
  GUIDE_VERSION,
  guideKey,
  guidePending,
  markGuideSeen,
  placeBox,
  resetGuideSession,
  type Store,
  veilPath,
  visibleSteps,
} from "../src/guide";
import { keyLabel, keyOf, keyWords, shortcutSheet } from "../src/help";
import { KEY_BINDINGS, keyAction, MODE_KEYS } from "../src/stageGeometry";

function memory(initial: Record<string, string> = {}): Store & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

describe("accueil : une seule fois par machine", () => {
  beforeEach(() => resetGuideSession());

  it("l'accueil s'affiche une seule fois", () => {
    const store = memory();
    expect(guidePending(() => store)).toBe(true);
    markGuideSeen(() => store);
    expect(store.data[GUIDE_STORE]).toBe(String(GUIDE_VERSION));
    resetGuideSession();
    expect(guidePending(() => store)).toBe(false);
  });

  it("une version plus récente de l'accueil se remontre une fois", () => {
    const store = memory({ [GUIDE_STORE]: String(GUIDE_VERSION - 1) });
    expect(guidePending(() => store)).toBe(true);
  });

  it("sans stockage, l'accueil se montre une fois par session, sans erreur", () => {
    const broken = (): Store => {
      throw new Error("SecurityError");
    };
    expect(guidePending(broken)).toBe(true);
    expect(() => markGuideSeen(broken)).not.toThrow();
    expect(guidePending(broken)).toBe(false);
  });
});

describe("accueil : clavier", () => {
  it("→, Entrée et Page suivante avancent, ← recule, Échap ferme", () => {
    expect(guideKey("ArrowRight", false)).toBe("next");
    expect(guideKey("Enter", false)).toBe("next");
    expect(guideKey("PageDown", false)).toBe("next");
    expect(guideKey("ArrowLeft", false)).toBe("prev");
    expect(guideKey("Escape", false)).toBe("dismiss");
    expect(guideKey("Escape", true)).toBe("dismiss");
  });

  it("Entrée sur un bouton de l'accueil reste au bouton", () => {
    expect(guideKey("Enter", true)).toBeNull();
  });

  it("les autres touches ne font rien dans l'accueil", () => {
    expect(guideKey("t", false)).toBeNull();
    expect(guideKey(" ", false)).toBeNull();
  });
});

describe("accueil : zones et placement", () => {
  const view = { width: 1280, height: 720 };

  it("cinq étapes au plus, une zone cachée est passée", () => {
    expect(GUIDE_STEPS.length).toBeLessThanOrEqual(5);
    const shown = visibleSteps(GUIDE_STEPS, (target) =>
      target === "#time" ? null : { x: 0, y: 0, width: 200, height: 100 },
    );
    expect(shown.map((s) => s.id)).toEqual(["layers", "stage", "bar", "dock"]);
  });

  it("le voile garde toute la vue et découpe la zone", () => {
    expect(veilPath({ x: 10, y: 20, width: 100, height: 50 }, view)).toBe(
      "M0 0H1280V720H0ZM10 20H110V70H10Z",
    );
  });

  it("la zone est ramenée dans la vue", () => {
    expect(clampRect({ x: -5, y: 700, width: 100, height: 100 }, view)).toEqual({
      x: 0,
      y: 700,
      width: 95,
      height: 20,
    });
  });

  it("le texte va à droite des calques, au-dessus de la barre du bas, dedans pour l'image", () => {
    const box = { width: 300, height: 160 };
    expect(placeBox({ x: 0, y: 34, width: 232, height: 500 }, box, view)).toEqual({
      x: 244,
      y: 34,
    });
    expect(placeBox({ x: 0, y: 560, width: 1280, height: 160 }, box, view)).toEqual({
      x: 12,
      y: 388,
    });
    const inside = placeBox({ x: 232, y: 34, width: 1048, height: 686 }, box, view);
    expect(inside.x).toBeGreaterThanOrEqual(232);
    expect(inside.y + box.height).toBeLessThanOrEqual(720 - 12);
  });

  it("le texte reste dans la vue à 1280 × 720 comme à 1920 × 1080", () => {
    const box = { width: 300, height: 180 };
    for (const v of [view, { width: 1920, height: 1080 }]) {
      for (const zone of [
        { x: 0, y: 0, width: v.width, height: 34 },
        { x: 232, y: 34, width: v.width - 232, height: v.height - 300 },
        { x: 232, y: v.height - 266, width: v.width - 232, height: 96 },
      ]) {
        const at = placeBox(zone, box, v);
        expect(at.x).toBeGreaterThanOrEqual(12);
        expect(at.y).toBeGreaterThanOrEqual(12);
        expect(at.x + box.width).toBeLessThanOrEqual(v.width - 12);
        expect(at.y + box.height).toBeLessThanOrEqual(v.height - 12);
      }
    }
  });
});

describe("fiche des raccourcis", () => {
  it("la fiche des raccourcis suit la table du code", () => {
    const sheet = shortcutSheet(false);
    const listed = sheet.flatMap((r) => r.keys);
    expect(listed).toEqual(KEY_BINDINGS.map((b) => keyLabel(b, false)));
    // Chaque touche de la fiche fait bien ce que la ligne dit.
    for (const b of KEY_BINDINGS) {
      const action = keyAction({
        key: b.key,
        shiftKey: b.shift === true,
        ctrlKey: b.mod !== undefined,
        metaKey: false,
        altKey: false,
        editing: false,
      });
      expect(action).toEqual(b.action);
    }
  });

  it("les lettres des outils viennent de la table des outils", () => {
    const sheet = shortcutSheet(false);
    expect(sheet.find((r) => r.text === "modePoint")?.keys).toEqual([
      MODE_KEYS.point.toUpperCase(),
    ]);
    expect(keyWords(false)).toMatchObject({ point: "A", surface: "S", track: "T" });
  });

  it("Ctrl hors Mac, Cmd sur Mac ; Maj nommée", () => {
    expect(keyOf({ type: "undo" }, false)).toBe("Ctrl+Z");
    expect(keyOf({ type: "undo" }, true)).toBe("Cmd+Z");
    expect(keyOf({ type: "track", direction: "backward", steps: null }, false)).toMatch(
      /^(Maj|Shift)\+T$/,
    );
  });

  it("? et F1 ouvrent l'aide", () => {
    const k = (key: string, shiftKey = false) =>
      keyAction({ key, shiftKey, ctrlKey: false, metaKey: false, altKey: false, editing: false });
    expect(k("?", true)).toEqual({ type: "help" });
    expect(k("?")).toEqual({ type: "help" });
    expect(k("F1")).toEqual({ type: "help" });
  });
});
