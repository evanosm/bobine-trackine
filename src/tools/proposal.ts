// Un outil qui calcule puis PROPOSE (stabiliser, accrocher le texte) : le calcul, la carte « En
// cours », la proposition à l'utilisateur (annulable) et le message `run` du panneau sont ici ;
// l'outil ne fournit que son calcul (`registerProposer`).
import { bobine, type NullRequest, type PluginCommand, type Sequence } from "@bobine/plugin-sdk";
import { say } from "../i18n";
import { fileName } from "../model";
import { asPanelMessage, type Options, optionsFrom } from "../options";
import { panelTarget, type Target } from "../target";
import { beginJob, Cancelled, context, explain, isBusy, isCancelled, setBusy } from "./job";

/** Ce qu'un calcul propose : une étape d'historique, et les messages avant et après. */
export type Proposal = {
  label: string;
  commands: PluginCommand[];
  /** Sortie « Objet nul » : créée par Bobine à la place des commandes. */
  nullRequest?: NullRequest;
  done: string;
  before?: string;
};

type Proposer = (target: Target, options: Options, sequence: Sequence) => Promise<Proposal | null>;

const proposers = new Map<Target["action"], Proposer>();

/** Branche le calcul d'un outil sur son type de cible (`stabilize`, `follow`). */
export function registerProposer<A extends Target["action"]>(
  action: A,
  proposer: (
    target: Extract<Target, { action: A }>,
    options: Options,
    sequence: Sequence,
  ) => Promise<Proposal | null>,
): void {
  proposers.set(action, proposer as Proposer);
}

function nameOf(target: Target): string {
  if (target.action === "stabilize") {
    return fileName(target.media.path) || target.video.clip.id;
  }
  const source = target.text.clip.source;
  const line = source.type === "text" ? (source.text.split("\n")[0] ?? "") : "";
  return line.trim().slice(0, 60) || target.text.clip.id;
}

/** Fin d'une commande : la notification dit où régler plus finement (200 caractères au plus). */
function withWorkspaceHint(text: string): string {
  const more = `${text} ${say("moreInWorkspace")}`;
  return text && more.length <= 200 ? more : text;
}

export async function run(
  target: Target,
  options: Options,
  sequence: Sequence,
  fromCommand = false,
): Promise<void> {
  if (isBusy()) return bobine.ui.notify("info", say("busy"));
  const clip = target.action === "stabilize" ? target.video.clip : target.text.clip;
  beginJob({
    clip: clip.id,
    name: nameOf(target),
    action: target.action,
    progress: null,
    started: Date.now(),
    cancelling: false,
  });
  try {
    const proposal = await proposers.get(target.action)?.(target, options, sequence);
    // Le calcul est fini : un autre peut partir pendant que la proposition attend une réponse.
    setBusy(false);
    if (!proposal || (proposal.commands.length === 0 && !proposal.nullRequest)) return;
    // Dit tout de suite où le suivi s'arrête : la proposition attend la réponse de l'utilisateur.
    if (proposal.before) await bobine.ui.notify("info", proposal.before);
    const { applied } = proposal.nullRequest
      ? await bobine.project.createNull(proposal.nullRequest)
      : await bobine.project.propose({ label: proposal.label, commands: proposal.commands });
    const done = fromCommand ? withWorkspaceHint(proposal.done) : proposal.done;
    if (applied && done) await bobine.ui.notify("ok", done);
  } catch (error) {
    // Annulé : le programme natif a été arrêté (`stopped`) ou le calcul s'est arrêté à une étape.
    if (isCancelled() || error instanceof Cancelled) {
      await bobine.ui.notify("info", say("runCancelled"));
    } else await explain(error);
  } finally {
    if (isBusy()) setBusy(false);
  }
}

/** Lance le calcul avec les réglages de « Mes extensions » (commandes du menu et de la palette). */
export async function runWithSettings(target: Target, sequence: Sequence): Promise<void> {
  await run(target, optionsFrom(await bobine.settings.get()), sequence, true);
}

/** Message `run` d'un panneau : le clip qu'il montre, avec les réglages qu'il envoie. */
export function registerRunMessage(): void {
  bobine.on("message", (data) => {
    const message = asPanelMessage(data);
    if (message?.type !== "run") return;
    void (async () => {
      const ctx = await context();
      if (!ctx) return;
      const target = panelTarget(ctx.project, ctx.sequence, [message.clip]);
      if ("reason" in target) return bobine.ui.notify("info", say(target.reason));
      await run(target, message.options, ctx.sequence);
    })().catch((error: unknown) => console.error(error));
  });
}
