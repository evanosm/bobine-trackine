// Espace de suivi, côté logique : l'ouvrir sur un clip et un outil (commandes), lui dire quoi
// montrer quand il démarre, lui résumer les suivis déjà faits sur un clip (ses calques) et oublier
// le suivi d'un calque qu'on y supprime. La logique tient la demande : l'espace peut s'ouvrir après
// elle et la redemande (`hello`).
import { BobineError, bobine } from "@bobine/plugin-sdk";
import { say } from "../i18n";
import { type Action, asPanelMessage } from "../options";
import type { Target } from "../target";
import {
  asWorkspaceMessage,
  type Focus,
  type KeptTool,
  type SummaryItem,
  WORKSPACE,
} from "../workspaceMessages";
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
/** Oublie le suivi d'un outil sur un clip (`mask` : le masque, pour l'outil « Masque »). */
export type Clearer = (ctx: Context, clip: string, mask: string | null) => Promise<void>;

async function summarizeClip(summarizers: Summarizer[], clip: string): Promise<void> {
  const ctx = await context();
  if (!ctx) return;
  const lists = await Promise.all(
    summarizers.map((s) =>
      s(ctx, clip).catch((error: unknown): SummaryItem[] => {
        console.error(error);
        return [];
      }),
    ),
  );
  await bobine.post({ type: "summary", clip, items: lists.flat() });
}

/** Branche l'espace : `hello`, ouverture, résumés d'un clip et calques supprimés. */
export function registerWorkspace(
  summarizers: Summarizer[],
  clearers: Record<KeptTool, Clearer>,
): void {
  bobine.on("message", (data) => {
    if (asPanelMessage(data)?.type === "hello") return postFocus();
    const message = asWorkspaceMessage(data);
    if (message?.type === "open") {
      void openWorkspace(message.clip, message.tool, message.time, message.mask);
    } else if (message?.type === "summary-get") {
      void summarizeClip(summarizers, message.clip).catch((e: unknown) => console.error(e));
    } else if (message?.type === "layer-clear") {
      void (async () => {
        const ctx = await context();
        if (!ctx) return;
        await clearers[message.tool](ctx, message.clip, message.mask);
        await summarizeClip(summarizers, message.clip);
      })().catch((error: unknown) => console.error(error));
    }
  });
}
