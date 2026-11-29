// @vitest-environment happy-dom
// L'accueil et l'aide dans un vrai DOM (happy-dom), avec le HTML du panneau : relance depuis l'aide,
// Échap, navigation au clavier. Les zones reçoivent une taille fixe (happy-dom ne met rien en page).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GUIDE_STORE, resetGuideSession } from "../src/guide";
import {
  closeGuide,
  closeHelp,
  guideOnClip,
  guideOpen,
  helpOpen,
  openGuide,
  overlayKeydown,
  setupGuide,
} from "../src/workspace/guide";

const ZONES: Record<string, DOMRect> = {
  bar: new DOMRect(0, 0, 1280, 34),
  layers: new DOMRect(0, 34, 232, 500),
  stage: new DOMRect(232, 34, 1048, 400),
  time: new DOMRect(232, 434, 1048, 96),
  dock: new DOMRect(0, 530, 1280, 190),
};

/** Ce que fait l'espace d'une touche : le même ordre que `setupKeys` de la coquille. */
const closeSpace = vi.fn();

function press(key: string, target: EventTarget = document.activeElement ?? document.body) {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

function stepTitle(): string {
  return document.getElementById("guide-title")?.textContent ?? "";
}

beforeAll(() => {
  const html = readFileSync(join(__dirname, "../src/panel.html"), "utf8");
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  const ws = document.getElementById("workspace");
  if (ws) ws.hidden = false;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const key = this.id || this.classList[0] || "";
    return ZONES[key] ?? new DOMRect(0, 0, 0, 0);
  };
  HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
    return [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
  };
  window.addEventListener("keydown", (e) => {
    if (overlayKeydown(e)) return;
    if (e.key === "Escape") closeSpace();
  });
  setupGuide();
});

beforeEach(() => {
  closeHelp(false);
  closeGuide();
  closeSpace.mockClear();
  localStorage.clear();
  resetGuideSession();
});

describe("accueil sur l'espace", () => {
  it("l'accueil s'affiche seul une fois, puis plus jamais", async () => {
    guideOnClip();
    await new Promise((r) => requestAnimationFrame(r));
    expect(guideOpen()).toBe(true);
    press("Escape");
    expect(guideOpen()).toBe(false);
    expect(localStorage.getItem(GUIDE_STORE)).not.toBeNull();
    guideOnClip();
    await new Promise((r) => requestAnimationFrame(r));
    expect(guideOpen()).toBe(false);
  });

  it("Échap ferme l'accueil sans fermer l'espace", () => {
    openGuide();
    press("Escape");
    expect(guideOpen()).toBe(false);
    expect(closeSpace).not.toHaveBeenCalled();
    // L'accueil fermé, Échap revient à l'espace.
    press("Escape", document.body);
    expect(closeSpace).toHaveBeenCalledTimes(1);
  });

  it("Échap ferme l'accueil même quand on essaie dans la zone éclairée", () => {
    openGuide();
    const tab = document.getElementById("tab-track") as HTMLButtonElement;
    tab.focus();
    press("Escape", tab);
    expect(guideOpen()).toBe(false);
    expect(closeSpace).not.toHaveBeenCalled();
  });

  it("navigation clavier : → et Entrée avancent, ← recule, la fin ferme", () => {
    openGuide();
    const first = stepTitle();
    const count = () => document.getElementById("guide-count")?.textContent ?? "";
    expect(count()).toMatch(/^1 \S+ 5$/);
    const body = document.getElementById("guide") as HTMLElement;
    body.focus();
    press("ArrowRight", body);
    expect(count()).toMatch(/^2 /);
    press("Enter", body);
    expect(count()).toMatch(/^3 /);
    press("ArrowLeft", body);
    press("ArrowLeft", body);
    expect(stepTitle()).toBe(first);
    for (let i = 0; i < 5; i++) press("ArrowRight", body);
    expect(guideOpen()).toBe(false);
  });

  it("une zone cachée n'a pas d'étape", () => {
    const time = document.getElementById("time") as HTMLElement;
    time.hidden = true;
    openGuide();
    expect(document.getElementById("guide-count")?.textContent).toMatch(/^1 \S+ 4$/);
    time.hidden = false;
  });

  it("Tab reste dans l'accueil", () => {
    openGuide();
    const next = document.getElementById("guide-next") as HTMLButtonElement;
    next.focus();
    const e = press("Tab", next);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe("guide-skip");
  });
});

describe("aide", () => {
  it("? ouvre et ferme l'aide, Échap la ferme sans fermer l'espace", () => {
    (document.getElementById("help-open") as HTMLButtonElement).click();
    expect(helpOpen()).toBe(true);
    expect(document.activeElement?.id).toBe("help-close");
    press("Escape");
    expect(helpOpen()).toBe(false);
    expect(closeSpace).not.toHaveBeenCalled();
    expect(document.activeElement?.id).toBe("help-open");
  });

  it("l'accueil se relance depuis l'aide, même déjà vu", () => {
    localStorage.setItem(GUIDE_STORE, "99");
    (document.getElementById("help-open") as HTMLButtonElement).click();
    (document.getElementById("help-guide") as HTMLButtonElement).click();
    expect(helpOpen()).toBe(false);
    expect(guideOpen()).toBe(true);
  });

  it("la fiche des raccourcis est remplie depuis la table", () => {
    const rows = document.querySelectorAll("#help-keys > div");
    expect(rows.length).toBeGreaterThan(10);
    expect(document.querySelector("#help-keys kbd")?.textContent).toBe("V");
  });
});
