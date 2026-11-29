// Accueil et aide de l'espace (2.3). L'accueil se pose sur la vraie interface : un voile assombrit
// tout sauf la zone de l'étape, qui reste cliquable (on peut essayer tout de suite) ; le texte se
// place à côté. Le clavier va où est le focus : dans l'accueil, ses touches (→, ←, Entrée, Échap) ;
// dans la zone essayée, celles de l'espace, sauf Échap qui ferme l'accueil. L'aide est un volet à
// droite, modal (l'espace est inerte dessous). Étapes, mémoire et placement : `../guide.ts`.
import {
  clampRect,
  GUIDE_STEPS,
  type GuideStep,
  guideKey,
  guidePending,
  markGuideSeen,
  type Phase,
  placeBox,
  type Rect,
  type Store,
  veilPath,
  visibleSteps,
} from "../guide";
import { keyWords, shortcutSheet } from "../help";
import { say, type TextKey } from "../i18n";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const store = (): Store => window.localStorage;

const workspace = () => $<HTMLElement>("workspace");
const veil = () => $<HTMLElement>("guide-veil");
const ring = () => $<HTMLElement>("guide-ring");
const box = () => $<HTMLElement>("guide");
const help = () => $<HTMLElement>("help");
const helpButton = () => $<HTMLButtonElement>("help-open");

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** L'élément qui a le focus (rien pour le corps de la page : le focus reviendra au bouton d'aide). */
const focused = () => {
  const el = document.activeElement;
  return el instanceof HTMLElement && el !== document.body ? el : null;
};

/** Adresse du README, affichée en texte : le bac à sable n'ouvre pas de lien. */
const README = "github.com/evanosm/bobine-trackine#readme";

const PHASES: [Exclude<Phase, null>, TextKey][] = [
  ["place", "methodPlace"],
  ["track", "methodTrack"],
  ["check", "methodCheck"],
];

const TOOLS: [TextKey, TextKey, TextKey, TextKey][] = [
  ["toolPoints", "toolPointsWhen", "toolPointsHow", "toolPointsCareful"],
  ["toolSurface", "toolSurfaceWhen", "toolSurfaceHow", "toolSurfaceCareful"],
  ["toolMask", "toolMaskWhen", "toolMaskHow", "toolMaskCareful"],
  ["toolAi", "toolAiWhen", "toolAiHow", "toolAiCareful"],
  ["toolCamera", "toolCameraWhen", "toolCameraHow", "toolCameraCareful"],
  ["toolStabilize", "toolStabilizeWhen", "toolStabilizeHow", "toolStabilizeCareful"],
];

// ── Accueil ──────────────────────────────────────────────────────────────────────────────────
let stepId: string | null = null;
/** Où rendre le focus en fermant (l'accueil ou l'aide). */
let returnFocus: HTMLElement | null = null;
let closing: ReturnType<typeof setTimeout> | undefined;

export const guideOpen = () => stepId !== null;
export const helpOpen = () => !help().hidden;

function rectOf(target: string): Rect | null {
  const el = workspace().querySelector<HTMLElement>(target);
  if (!el || el.closest("[hidden]") || getComputedStyle(el).visibility === "hidden") return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

const viewSize = () => ({ width: window.innerWidth, height: window.innerHeight });

function steps(): GuideStep[] {
  return visibleSteps(GUIDE_STEPS, rectOf);
}

/** Montre l'étape `id` (ou la plus proche encore visible) : voile, cadre, texte, place. */
function show(id: string): void {
  const list = steps();
  if (list.length === 0) {
    closeGuide();
    return;
  }
  const wanted = GUIDE_STEPS.findIndex((s) => s.id === id);
  const step =
    list.find((s) => s.id === id) ??
    list.find((s) => GUIDE_STEPS.indexOf(s) > wanted) ??
    (list[list.length - 1] as GuideStep);
  const changed = step.id !== stepId;
  stepId = step.id;
  const index = list.indexOf(step);
  const words = keyWords();
  $("guide-count").textContent = say("guideStep", { n: index + 1, total: list.length });
  for (const li of box().querySelectorAll<HTMLElement>("[data-phase]")) {
    li.toggleAttribute("data-current", li.dataset.phase === step.phase);
  }
  if (changed) {
    $("guide-title").textContent = say(step.title);
    $("guide-text").textContent = say(step.text, words);
  }
  const prev = $<HTMLButtonElement>("guide-prev");
  prev.hidden = index === 0;
  // Revenu à la première étape par « Précédent » : le focus passe à « Suivant ».
  if (prev.hidden && document.activeElement === prev) $("guide-next").focus();
  const last = index === list.length - 1;
  $("guide-next").textContent = say(last ? "guideDone" : "guideNext");
  place();
}

/** Recale le voile et le texte sur la zone (pas d'animation au premier placement). */
function place(): void {
  if (!stepId) return;
  const r = rectOf(GUIDE_STEPS.find((s) => s.id === stepId)?.target ?? "");
  if (!r) {
    show(stepId);
    return;
  }
  const view = viewSize();
  const zone = clampRect(r, view);
  veil().style.clipPath = `path(evenodd, "${veilPath(zone, view)}")`;
  const frame = ring();
  frame.style.transform = `translate(${zone.x}px, ${zone.y}px)`;
  frame.style.width = `${zone.width}px`;
  frame.style.height = `${zone.height}px`;
  const b = box();
  const at = placeBox(zone, { width: b.offsetWidth, height: b.offsetHeight }, view);
  b.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
}

function move(delta: 1 | -1): void {
  const list = steps();
  const index = list.findIndex((s) => s.id === stepId);
  const next = list[index + delta];
  if (next) show(next.id);
  else if (delta === 1) closeGuide();
}

/** Ouvre l'accueil à sa première étape (depuis l'aide, ou seul la première fois). */
export function openGuide(): void {
  if (helpOpen()) closeHelp(false);
  clearTimeout(closing);
  returnFocus = focused();
  const parts = [veil(), ring(), box()];
  for (const el of parts) {
    el.hidden = false;
    delete el.dataset.moving;
    delete el.dataset.open;
  }
  stepId = null;
  show(GUIDE_STEPS[0]?.id ?? "");
  if (!stepId) return;
  // Le premier placement est posé sans transition ; ensuite, la découpe glisse d'une zone à l'autre.
  void box().offsetWidth;
  for (const el of parts) {
    el.dataset.open = "";
    el.dataset.moving = "";
  }
  $("guide-next").focus();
}

/** Ferme l'accueil (passé, fini ou Échap) : il ne revient plus seul. */
export function closeGuide(): void {
  if (stepId === null && veil().hidden) return;
  stepId = null;
  markGuideSeen(store);
  const parts = [veil(), ring(), box()];
  for (const el of parts) delete el.dataset.open;
  const hide = () => {
    for (const el of parts) el.hidden = true;
  };
  if (reduced()) hide();
  else closing = setTimeout(hide, 120);
  const back = returnFocus?.isConnected ? returnFocus : helpButton();
  returnFocus = null;
  back.focus();
}

/** Montre l'accueil s'il ne l'a jamais été sur cette machine (appelé quand un clip vidéo s'affiche). */
export function guideOnClip(): void {
  if (guideOpen() || helpOpen() || !guidePending(store)) return;
  requestAnimationFrame(() => {
    if (!guideOpen() && !helpOpen() && guidePending(store)) openGuide();
  });
}

// ── Aide ─────────────────────────────────────────────────────────────────────────────────────
function fillHelp(): void {
  const words = keyWords();
  $("help-title").textContent = say("helpTitle");
  $("help-close").setAttribute("aria-label", say("helpClose"));
  $("help-close").title = `${say("helpClose")} (${say("keyEscape")})`;
  $("help-guide").textContent = say("helpGuide");
  $("help-method-title").textContent = say("helpMethod");
  $("help-tools-title").textContent = say("helpTools");
  $("help-keys-title").textContent = say("helpKeys");
  $("help-gestures-title").textContent = say("helpGestures");
  $("help-docs-title").textContent = say("helpDocs");
  $("help-docs-text").textContent = say("helpDocsText");
  $("help-docs-url").textContent = README;

  const method: [TextKey, TextKey][] = [
    ["methodPlace", "methodPlaceText"],
    ["methodTrack", "methodTrackText"],
    ["methodCheck", "methodCheckText"],
  ];
  $("help-method").replaceChildren(
    ...method.map(([title, text]) => {
      const li = document.createElement("li");
      const b = document.createElement("strong");
      b.textContent = say(title);
      const p = document.createElement("span");
      p.textContent = say(text, words);
      li.append(b, p);
      return li;
    }),
  );

  $("help-tools").replaceChildren(
    ...TOOLS.map(([title, when, how, careful]) => {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      const name = document.createElement("strong");
      name.textContent = say(title);
      const line = document.createElement("span");
      line.textContent = say(when);
      summary.append(name, line);
      const dl = document.createElement("dl");
      for (const [label, text] of [
        ["helpHow", how],
        ["helpCareful", careful],
      ] as [TextKey, TextKey][]) {
        const dt = document.createElement("dt");
        dt.textContent = say(label);
        const dd = document.createElement("dd");
        dd.textContent = say(text, words);
        dl.append(dt, dd);
      }
      details.append(summary, dl);
      return details;
    }),
  );

  const keyRow = (keys: string[], text: string) => {
    const row = document.createElement("div");
    const dt = document.createElement("dt");
    keys.forEach((k, i) => {
      if (i > 0) dt.append(" ");
      const kbd = document.createElement("kbd");
      kbd.textContent = k;
      dt.append(kbd);
    });
    const dd = document.createElement("dd");
    dd.textContent = text;
    row.append(dt, dd);
    return row;
  };
  $("help-keys").replaceChildren(...shortcutSheet().map((r) => keyRow(r.keys, say(r.text))));
  $("help-gestures").replaceChildren(
    keyRow([say("keySpace"), say("keyMiddle")], say("modeHand")),
    keyRow([say("keyWheel")], say("gestureZoom")),
  );
}

export function openHelp(): void {
  if (guideOpen()) closeGuide();
  clearTimeout(closing);
  returnFocus = focused();
  const h = help();
  h.hidden = false;
  $("help-scrim").hidden = false;
  workspace().inert = true;
  helpButton().setAttribute("aria-expanded", "true");
  void h.offsetWidth;
  h.dataset.open = "";
  $("help-close").focus();
}

/** Ferme l'aide ; le focus revient au bouton d'aide (sauf quand l'accueil prend la suite). */
export function closeHelp(restore = true): void {
  const h = help();
  if (h.hidden) return;
  delete h.dataset.open;
  h.hidden = true;
  $("help-scrim").hidden = true;
  workspace().inert = false;
  helpButton().setAttribute("aria-expanded", "false");
  if (restore) {
    const back = returnFocus?.isConnected ? returnFocus : helpButton();
    returnFocus = null;
    back.focus();
  }
}

// ── Clavier ──────────────────────────────────────────────────────────────────────────────────
/** Garde Tab dans `container` : du dernier au premier élément, et inversement. */
function trapTab(e: KeyboardEvent, container: HTMLElement): void {
  const items = [
    ...container.querySelectorAll<HTMLElement>("button, summary, [tabindex='0'], a[href]"),
  ].filter((el) => !(el instanceof HTMLButtonElement && el.disabled) && el.getClientRects().length);
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return;
  const active = document.activeElement;
  const inside = active instanceof Node && container.contains(active);
  if (!inside) {
    e.preventDefault();
    first.focus();
  } else if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

/**
 * Les touches de l'accueil et de l'aide, avant celles de l'espace : `true` si elles sont prises
 * (l'espace n'en fait rien ; Échap ne le ferme donc pas).
 */
export function overlayKeydown(e: KeyboardEvent): boolean {
  if (helpOpen()) {
    if (e.key === "Escape" || e.key === "F1") {
      e.preventDefault();
      closeHelp();
    } else if (e.key === "?" && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      closeHelp();
    } else if (e.key === "Tab") trapTab(e, help());
    return true;
  }
  if (!guideOpen()) return false;
  const b = box();
  const active = document.activeElement;
  const inGuide = active instanceof Node && b.contains(active);
  if (e.key === "Tab") {
    trapTab(e, b);
    return true;
  }
  // Focus dans la zone essayée : seul Échap revient à l'accueil, le reste va à l'espace.
  const action = guideKey(e.key, active instanceof HTMLButtonElement && inGuide);
  if (!inGuide && action !== "dismiss") return false;
  if (action) e.preventDefault();
  if (action === "dismiss") closeGuide();
  else if (action === "next") move(1);
  else if (action === "prev") move(-1);
  return true;
}

// ── Mise en place ────────────────────────────────────────────────────────────────────────────
export function setupGuide(): void {
  const open = helpButton();
  const label = say("helpOpen");
  open.setAttribute("aria-label", label);
  open.title = `${label} (?)`;
  open.setAttribute("aria-expanded", "false");
  open.addEventListener("click", () => (helpOpen() ? closeHelp() : openHelp()));
  box().setAttribute("aria-label", say("guideLabel"));
  $("guide-skip").textContent = say("guideSkip");
  $("guide-prev").textContent = say("guidePrev");
  $("guide-method").replaceChildren(
    ...PHASES.map(([phase, key]) => {
      const li = document.createElement("li");
      li.dataset.phase = phase;
      li.textContent = say(key);
      return li;
    }),
  );
  $("guide-skip").addEventListener("click", closeGuide);
  $("guide-prev").addEventListener("click", () => move(-1));
  $("guide-next").addEventListener("click", () => move(1));
  $("help-close").addEventListener("click", () => closeHelp());
  $("help-guide").addEventListener("click", openGuide);
  // Un clic hors du volet d'aide le ferme ; le voile de l'accueil, lui, ne fait rien.
  $("help-scrim").addEventListener("click", () => closeHelp());
  fillHelp();
  const follow = new ResizeObserver(() => {
    if (guideOpen()) place();
  });
  follow.observe(document.documentElement);
  for (const target of new Set(GUIDE_STEPS.map((s) => s.target))) {
    const el = workspace().querySelector(target);
    if (el) follow.observe(el);
  }
}
