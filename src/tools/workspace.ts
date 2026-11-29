// Espace de suivi, côté logique : l'ouvrir sur un clip et un outil (commandes, lanceur), lui dire
// quoi montrer quand il démarre, et résumer au lanceur les suivis déjà faits sur un clip.
// La logique tient la demande : l'espace peut s'ouvrir après elle et la redemande (`hello`).
import { BobineError, bobine } from "@bobine/plugin-sdk";
import { say } from "../i18n";
import { type Action, asPanelMessage } from "../options";
import type { Target } from "../target";
import { asWorkspaceMessage, type Focus, type SummaryItem, WORKSPACE } from "../workspaceMessages";
import { type Context, context } from "./job";

let focus: Focus | null = null;

function postFocus(): void {
  if (focus) void bobine.post({ type: "focus", focus }).catch(() => undefined);
}

/** Ouvre l'espace de suivi sur le clip `clip` et l'outil `tool`. */
export async function openWorkspace(
  clip: string,
  tool: Action,
  time: number | null = null,
  mask: string | null = null,
): Promise<void> {
  focus = { seq: (focus?.seq ?? 0) + 1, clip, tool, time, mask };
  postFocus();
  try {
    await bobine.ui.openPanel(WORKSPACE);
  } catch (error) {
    // Une Bobine sans panneau sur la scène ne connaît pas la méthode, ou refuse l'id du panneau.
    const code = error instanceof BobineError ? error.code : null;
    if (code === "unknown_method" || code === "invalid_params") {
      await bobine.ui.notify("info", say("workspaceNeedsUpdate"));
    } else console.error(error);
  }
}

/** Commande qui ouvre l'espace : sur le texte choisi (accrocher), sinon sur le clip vidéo. */
export function openFor(target: Target, tool: Action): Promise<void> {
  if (target.action === "follow") return openWorkspace(target.text.clip.id, "follow");
  return openWorkspace(target.video.clip.id, tool);
}

/** Ce que chaque outil a déjà suivi sur un clip. */
export type Summarizer = (ctx: Context, clip: string) => Promise<SummaryItem[]>;

/** Branche l'espace : ouverture demandée par le lanceur, `hello` de l'espace, résumés d'un clip. */
export function registerWorkspace(summarizers: Summarizer[]): void {
  bobine.on("message", (data) => {
    if (asPanelMessage(data)?.type === "hello") return postFocus();
    const message = asWorkspaceMessage(data);
    if (message?.type === "open") {
      void openWorkspace(message.clip, message.tool, message.time, message.mask);
    } else if (message?.type === "summary-get") {
      void (async () => {
        const ctx = await context();
        if (!ctx) return;
        const lists = await Promise.all(
          summarizers.map((s) =>
            s(ctx, message.clip).catch((error: unknown): SummaryItem[] => {
              console.error(error);
              return [];
            }),
          ),
        );
        await bobine.post({ type: "summary", clip: message.clip, items: lists.flat() });
      })().catch((error: unknown) => console.error(error));
    }
  });
}
