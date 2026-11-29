import { describe, expect, it } from "vitest";
import { toCanvas, toSource } from "../src/panelGeometry";
import {
  clampTime,
  clickZoom,
  fitCamera,
  hitRadius,
  keyAction,
  LOUPE,
  lastFrame,
  loupeCenter,
  loupeView,
  MAX_ZOOM,
  panBy,
  rectQuad,
  rulerStep,
  stepTime,
  thumbHeight,
  timeToX,
  trackedRanges,
  viewOf,
  wheelFactor,
  xToTime,
  zoomAt,
} from "../src/stageGeometry";

const canvas = { width: 1600, height: 900 };
const source = { width: 1920, height: 1080 };

describe("zoom et déplacement de l'image dans l'espace de suivi", () => {
  it("ajustée, l'image tient dans la zone, centrée", () => {
    const view = viewOf(canvas, source, fitCamera(source));
    expect(view.k).toBeCloseTo(900 / 1080, 9);
    const corner = toCanvas(view, { x: 0, y: 0 });
    expect(corner.x).toBeCloseTo((1600 - 1920 * view.k) / 2, 9);
    expect(corner.y).toBeCloseTo(0, 9);
  });

  it("le point de l'image sous le pointeur reste sous le pointeur quand on zoome", () => {
    const at = { x: 1200, y: 250 };
    const before = viewOf(canvas, source, fitCamera(source));
    const under = toSource(before, at);
    const camera = zoomAt(fitCamera(source), canvas, source, at, 3);
    const after = viewOf(canvas, source, camera);
    expect(camera.zoom).toBe(3);
    const same = toCanvas(after, under);
    expect(same.x).toBeCloseTo(at.x, 6);
    expect(same.y).toBeCloseTo(at.y, 6);
  });

  it("zoomer puis dézoomer du même facteur au même endroit revient au cadrage de départ", () => {
    const at = { x: 300, y: 700 };
    const start = zoomAt(fitCamera(source), canvas, source, { x: 800, y: 450 }, 2);
    const back = zoomAt(zoomAt(start, canvas, source, at, 4), canvas, source, at, 1 / 4);
    expect(back.zoom).toBeCloseTo(start.zoom, 9);
    expect(back.center.x).toBeCloseTo(start.center.x, 6);
    expect(back.center.y).toBeCloseTo(start.center.y, 6);
  });

  it("le zoom s'arrête à sa borne sans déplacer l'image", () => {
    const top = { zoom: MAX_ZOOM, center: { x: 100, y: 100 } };
    expect(zoomAt(top, canvas, source, { x: 0, y: 0 }, 2)).toBe(top);
  });

  it("glisser déplace l'image avec le pointeur, sans pouvoir la perdre hors de la zone", () => {
    const camera = { zoom: 4, center: { x: 960, y: 540 } };
    const moved = panBy(camera, canvas, source, { x: 100, y: -50 });
    const k = viewOf(canvas, source, camera).k;
    expect(moved.center.x).toBeCloseTo(960 - 100 / k, 9);
    expect(moved.center.y).toBeCloseTo(540 + 50 / k, 9);
    const far = panBy(camera, canvas, source, { x: 1e6, y: -1e6 });
    expect(far.center).toEqual({ x: 0, y: 1080 });
  });

  it("la molette zoome vers l'avant en montant, le pincement est plus sensible", () => {
    expect(wheelFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeGreaterThan(1);
    expect(wheelFactor({ deltaY: 100, deltaMode: 0, ctrlKey: false })).toBeLessThan(1);
    const wheel = wheelFactor({ deltaY: -10, deltaMode: 0, ctrlKey: false });
    const pinch = wheelFactor({ deltaY: -10, deltaMode: 0, ctrlKey: true });
    expect(pinch).toBeGreaterThan(wheel);
    // Un saut énorme (souris à roue libre) reste borné.
    expect(wheelFactor({ deltaY: -1e5, deltaMode: 0, ctrlKey: false })).toBeLessThan(2);
  });

  it("une cible fait 24 pixels de l'écran à tout zoom", () => {
    const view = viewOf(canvas, source, { zoom: 0.5, center: { x: 960, y: 540 } });
    expect(hitRadius(view, 2) * view.k).toBeCloseTo(24, 9);
  });
});

describe("taille d'image demandée à Bobine", () => {
  it("le premier palier qui couvre la hauteur affichée", () => {
    expect(thumbHeight(200, 1080)).toBe(256);
    expect(thumbHeight(600, 1080)).toBe(720);
    expect(thumbHeight(1000, 2160)).toBe(1080);
  });

  it("jamais plus grande que la source, même très zoomée", () => {
    expect(thumbHeight(8000, 1080)).toBe(1080);
    expect(thumbHeight(8000, 4320)).toBe(2160);
  });

  it("le même palier pour deux zooms voisins (le cache sert)", () => {
    expect(thumbHeight(700, 1080)).toBe(thumbHeight(650, 1080));
  });
});

describe("loupe", () => {
  it("se pose en haut à gauche du pointeur, de l'autre côté près d'un bord", () => {
    const middle = loupeCenter({ x: 800, y: 450 }, canvas, 1);
    expect(middle.x).toBeLessThan(800);
    expect(middle.y).toBeLessThan(450);
    const corner = loupeCenter({ x: 20, y: 20 }, canvas, 1);
    expect(corner.x).toBeGreaterThan(20);
    expect(corner.y).toBeGreaterThan(20);
    expect(corner.x).toBeGreaterThanOrEqual(LOUPE.radius);
  });

  it("montre le point visé en son centre, grossi", () => {
    const view = viewOf(canvas, source, fitCamera(source));
    const v = loupeView(view, { x: 500, y: 300 }, { x: 100, y: 100 });
    expect(v.k).toBeCloseTo(view.k * LOUPE.magnify, 9);
    expect(toCanvas(v, { x: 500, y: 300 })).toEqual({ x: 100, y: 100 });
  });
});

describe("barre de temps", () => {
  const span = { start: 2, end: 4, fps: 25 };

  it("instant et abscisse vont dans les deux sens, sur la grille des images", () => {
    expect(timeToX(span, 3, 400)).toBeCloseTo(200, 9);
    expect(xToTime(span, 200, 400)).toBeCloseTo(3, 9);
    expect(xToTime(span, 201, 400) * 25).toBeCloseTo(Math.round(xToTime(span, 201, 400) * 25), 9);
  });

  it("reste dans le clip : la fin exclue donne la dernière image", () => {
    expect(xToTime(span, -50, 400)).toBeCloseTo(2, 9);
    expect(xToTime(span, 999, 400)).toBeCloseTo(lastFrame(span), 9);
    expect(lastFrame(span)).toBeCloseTo(4 - 1 / 25, 9);
    expect(clampTime(span, 1)).toBeCloseTo(2, 9);
  });

  it("une image ou dix plus loin, sans sortir du clip", () => {
    expect(stepTime(span, 3, 1)).toBeCloseTo(3.04, 9);
    expect(stepTime(span, 3, -10)).toBeCloseTo(2.6, 9);
    expect(stepTime(span, 3.96, 10)).toBeCloseTo(3.96, 9);
  });

  it("regroupe les images suivies en plages, un trou les coupe", () => {
    const f = 1 / 25;
    const times = [0, f, 2 * f, 3 * f, 10 * f, 11 * f];
    expect(trackedRanges(times, 25)).toEqual([
      { from: 0, to: 3 * f },
      { from: 10 * f, to: 11 * f },
    ]);
    expect(trackedRanges([], 25)).toEqual([]);
  });
});

describe("clavier de l'espace de suivi", () => {
  const key = (k: string, more: Partial<Parameters<typeof keyAction>[0]> = {}) =>
    keyAction({
      key: k,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      editing: false,
      ...more,
    });

  it("les flèches avancent d'une image, de dix avec Maj", () => {
    expect(key("ArrowRight")).toEqual({ type: "step", frames: 1 });
    expect(key("ArrowLeft")).toEqual({ type: "step", frames: -1 });
    expect(key("ArrowRight", { shiftKey: true })).toEqual({ type: "step", frames: 10 });
    expect(key("ArrowLeft", { shiftKey: true })).toEqual({ type: "step", frames: -10 });
  });

  it("Suppr et retour arrière retirent, 0 ajuste, Échap ferme", () => {
    expect(key("Delete")).toEqual({ type: "remove" });
    expect(key("Backspace")).toEqual({ type: "remove" });
    expect(key("0")).toEqual({ type: "fit" });
    expect(key("Escape")).toEqual({ type: "close" });
  });

  it("Ctrl/Cmd+Z annule, Ctrl/Cmd+Maj+Z et Ctrl+Y refont", () => {
    expect(key("z", { ctrlKey: true })).toEqual({ type: "undo" });
    expect(key("z", { metaKey: true })).toEqual({ type: "undo" });
    expect(key("Z", { metaKey: true, shiftKey: true })).toEqual({ type: "redo" });
    expect(key("Z", { ctrlKey: true, shiftKey: true })).toEqual({ type: "redo" });
    expect(key("y", { ctrlKey: true })).toEqual({ type: "redo" });
  });

  it("dans un champ de saisie, Ctrl/Cmd+Z reste l'annulation du champ", () => {
    expect(key("z", { ctrlKey: true, editing: true })).toBeNull();
    expect(key("z", { metaKey: true, shiftKey: true, editing: true })).toBeNull();
  });

  it("les autres raccourcis avec Ctrl, Cmd ou Alt ne sont pas retenus", () => {
    expect(key("ArrowRight", { metaKey: true })).toBeNull();
    expect(key("s", { metaKey: true })).toBeNull();
    expect(key("y", { metaKey: true })).toBeNull();
    expect(key("z", { ctrlKey: true, altKey: true })).toBeNull();
  });

  it("dans un champ de saisie, les touches restent au champ", () => {
    expect(key("ArrowRight", { editing: true })).toBeNull();
    expect(key("Backspace", { editing: true })).toBeNull();
    expect(key("Escape", { editing: true })).toBeNull();
  });
});

describe("raccourcis des outils et du suivi", () => {
  const key = (k: string, more: Partial<Parameters<typeof keyAction>[0]> = {}) =>
    keyAction({
      key: k,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      editing: false,
      ...more,
    });

  it("une lettre choisit un outil d'édition, majuscule ou non", () => {
    expect(key("v")).toEqual({ type: "mode", mode: "select" });
    expect(key("a")).toEqual({ type: "mode", mode: "point" });
    expect(key("S")).toEqual({ type: "mode", mode: "surface" });
    expect(key("h")).toEqual({ type: "mode", mode: "hand" });
    expect(key("z")).toEqual({ type: "mode", mode: "zoom" });
    expect(key("x")).toBeNull();
  });

  it("T suit en avant, Maj+T en arrière ; G une seule image", () => {
    expect(key("t")).toEqual({ type: "track", direction: "forward", steps: null });
    expect(key("T", { shiftKey: true })).toEqual({
      type: "track",
      direction: "backward",
      steps: null,
    });
    expect(key("g")).toEqual({ type: "track", direction: "forward", steps: 1 });
    expect(key("G", { shiftKey: true })).toEqual({
      type: "track",
      direction: "backward",
      steps: 1,
    });
  });

  it("Maj avec une lettre d'outil, Alt ou un champ de saisie ne déclenchent rien", () => {
    expect(key("V", { shiftKey: true })).toBeNull();
    expect(key("t", { editing: true })).toBeNull();
    expect(key("t", { altKey: true })).toBeNull();
  });
});

describe("outils de l'image", () => {
  it("un clic du zoom double, Alt+clic divise par deux", () => {
    expect(clickZoom(false)).toBe(2);
    expect(clickZoom(true)).toBe(0.5);
  });

  it("le zoom au clic garde sous le pointeur le même pixel de la source", () => {
    const cam = fitCamera(source);
    const at = { x: 400, y: 300 };
    const before = toSource(viewOf(canvas, source, cam), at);
    const zoomed = zoomAt(cam, canvas, source, at, clickZoom(false));
    const after = toSource(viewOf(canvas, source, zoomed), at);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it("un rectangle tiré dans n'importe quel sens donne quatre coins en sens horaire", () => {
    const q = rectQuad({ x: 300, y: 200 }, { x: 100, y: 50 });
    expect(q).toEqual([
      { x: 100, y: 50 },
      { x: 300, y: 50 },
      { x: 300, y: 200 },
      { x: 100, y: 200 },
    ]);
  });

  it("les numéros de la barre de temps restent lisibles quelle que soit la longueur", () => {
    expect(rulerStep(30, 900, 40)).toBe(2);
    expect(rulerStep(180, 900, 40)).toBe(10);
    expect(rulerStep(9000, 900, 40)).toBe(500);
    expect(rulerStep(10, 900, 40)).toBe(1);
  });

  it("écran et image se répondent : un point de l'image revient au même pixel", () => {
    const view = viewOf(canvas, source, { zoom: 3, center: { x: 500, y: 700 } });
    const p = { x: 812.5, y: 433.25 };
    const back = toSource(view, toCanvas(view, p));
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
  });
});
