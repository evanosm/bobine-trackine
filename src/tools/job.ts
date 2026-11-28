// Ce que tous les outils de la logique partagent : un calcul à la fois (état envoyé aux panneaux,
// progression, annulation), les appels au programme natif, les erreurs expliquées, le contexte
// du projet et l'enregistrement d'une commande. Un outil n'a rien d'autre à reprendre ici.
import {
  activeSequence,
  BobineError,
  bobine,
  flicks,
  LIMITS,
  type Project,
  type Selection,
  type Sequence,
} from "@bobine/plugin-sdk";
import { say, type TextKey } from "../i18n";
import { type Action, asPanelMessage, type Job } from "../options";
import { commandTarget, type Target } from "../target";

/** Délai d'un calcul natif : 10 minutes, le plafond de Bobine. */
const NATIVE = { timeout: LIMITS.nativeMaxTimeout };

/**
 * Appels au programme natif, un après l'autre : Bobine n'en mène qu'un à la fois par plugin
 * (`busy`), et un suivi se garde pendant qu'un autre s'ouvre.
 */
let nativeChain: Promise<unknown> = Promise.resolve();
export function native<T>(method: string, params: unknown): Promise<T> {
  const next = nativeChain.then(() => bobine.native.call<T>(method, params, NATIVE));
  nativeChain = next.catch(() => undefined);
  return next;
}

/** Le calcul a été annulé entre deux étapes (pas d'erreur à montrer). */
export class Cancelled extends Error {}

// ── Un calcul à la fois ; les panneaux le montrent (carte « En cours ») et peuvent l'annuler ──
let busy = false;
let current: Job | null = null;
let signal = { cancelled: false };
let lastPost = 0;

export const isBusy = (): boolean => busy;
export const isCancelled = (): boolean => signal.cancelled;

/** Envoie l'état aux panneaux ; la progression au plus 4 fois par seconde. */
function publish(force = true): void {
  const now = Date.now();
  if (!force && now - lastPost < 250) return;
  lastPost = now;
  void bobine.post({ type: "status", busy, job: current }).catch(() => undefined);
}

export function setBusy(value: boolean, job: Job | null = null): void {
  busy = value;
  current = job;
  publish();
}

/** Un calcul commence : l'annulation repart à zéro et les panneaux voient la carte « En cours ». */
export function beginJob(job: Job): void {
  signal = { cancelled: false };
  setBusy(true, job);
}

/** Le calcul natif commence : la progression part de 0 (la lecture des images ne compte pas). */
export function computing(): void {
  if (signal.cancelled) throw new Cancelled();
  if (current) current = { ...current, progress: 0, started: Date.now() };
  publish();
}

/** Bouton Annuler d'un panneau : le calcul natif s'arrête tout de suite, le reste à l'étape suivante. */
async function cancel(): Promise<void> {
  if (!busy || !current || signal.cancelled) return;
  signal.cancelled = true;
  current = { ...current, cancelling: true };
  publish();
  await bobine.native.stop().catch(() => undefined);
}

/** Progression, état demandé par un panneau (`hello`) et Annuler : à brancher une fois. */
export function registerJob(): void {
  bobine.on("progress", ({ value }) => {
    if (!current || value === null) return;
    current = { ...current, progress: value };
    publish(false);
  });
  bobine.on("message", (data) => {
    const message = asPanelMessage(data);
    if (message?.type === "hello") publish();
    if (message?.type === "cancel") void cancel();
  });
}

/** Codes d'erreur connus (Bobine ou programme natif) → message clair ; les autres sont nommés. */
const KNOWN: Record<string, TextKey> = {
  not_ready: "notReady",
  unknown_method: "nullNeedsUpdate",
  busy: "busy",
  decode_failed: "decodeFailed",
  too_uniform: "tooUniform",
  bad_region: "badRegion",
};

export async function explain(error: unknown): Promise<void> {
  const code = error instanceof BobineError ? error.code : null;
  const known = code ? KNOWN[code] : undefined;
  if (known) return bobine.ui.notify("info", say(known));
  console.error(error);
  await bobine.ui.notify("error", say("failed", { code: code ?? String(error).slice(0, 80) }));
}

// ── Contexte et commandes ────────────────────────────────────────────────────────────────────
/** Projet, séquence active et sélection, ou `null` sans projet ouvert. */
export async function context(): Promise<{
  project: Project;
  sequence: Sequence;
  selection: Selection;
} | null> {
  const [project, selection] = await Promise.all([bobine.project.get(), bobine.selection.get()]);
  const sequence = activeSequence(project);
  if (!project || !sequence) return null;
  return { project, sequence, selection };
}

export type Context = NonNullable<Awaited<ReturnType<typeof context>>>;

/**
 * Enregistre la commande `action` du manifeste : le clip visé (sélection, sinon sous la tête de
 * lecture) est trouvé ici, `handler` reçoit le contexte et la cible, ou l'utilisateur lit pourquoi
 * il n'y en a pas.
 */
export function registerCommand(
  action: Action,
  handler: (ctx: Context, target: Target) => Promise<void>,
): void {
  bobine.command(action, async () => {
    const ctx = await context();
    if (!ctx) return;
    const { project, sequence, selection } = ctx;
    const target = commandTarget(
      action,
      project,
      sequence,
      selection.clips,
      flicks(selection.playhead),
    );
    if ("reason" in target) return bobine.ui.notify("info", say(target.reason));
    await handler(ctx, target);
  });
}
