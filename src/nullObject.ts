// Objet nul de Bobine 0.5 (`project.null.create`), pas encore typé par le SDK 0.3 : l'appel est
// typé ici, à retirer quand le SDK aura `bobine.project.createNull`.
import { type Bobine, BobineError, type Method } from "@bobine/plugin-sdk";
import type { NullRequest } from "./trajectory";

// `Method` du SDK 0.3 ne connaît pas encore ce nom ; Bobine 0.5 le sert.
const CREATE_NULL = "project.null.create" as string as Method;

/** Montre le nul et ses liens en une proposition ; `null` = id du nul créé. */
export async function createNull(
  bobine: Bobine,
  request: NullRequest,
): Promise<{ applied: boolean; null: string }> {
  return (await bobine.call(CREATE_NULL, request)) as { applied: boolean; null: string };
}

/**
 * Bobine sait-elle créer un objet nul ? Un appel sans paramètres est refusé avant tout effet :
 * `invalid_params` si la méthode existe (0.5 et plus), `unknown_method` sinon.
 */
export async function canCreateNull(bobine: Bobine): Promise<boolean> {
  try {
    await bobine.call(CREATE_NULL, {});
    return true;
  } catch (error) {
    return error instanceof BobineError && error.code === "invalid_params";
  }
}
