// Annuler et refaire dans l'espace, côté logique : la mémoire des suivis (`createHistory`, voir
// `src/undo.ts`). Chaque outil appelle `remember` juste avant de changer un suivi ; l'espace marque
// les étapes (`history-step`) et demande d'en annuler ou refaire une (`history`). L'étape est
// notée dès la réception du message, avant toute attente : les changements envoyés après elle par
// l'espace en font partie.
import { bobine } from "@bobine/plugin-sdk";
import { createHistory } from "../undo";
import { asWorkspaceMessage } from "../workspaceMessages";

export const history = createHistory();

/** Branche l'annulation ; à brancher avant les outils (l'étape doit être notée avant eux). */
export function registerHistory(): void {
  bobine.on("message", (data) => {
    const message = asWorkspaceMessage(data);
    if (message?.type === "history-step") history.mark(message.id);
    else if (message?.type === "history") {
      if (message.op === "undo") history.undo(message.id);
      else history.redo(message.id);
    }
  });
}
