// Objet nul de Bobine 0.5 (`project.null.create`). Trackine vise aussi la 0.4 : la sortie « Objet
// nul » n'est proposée que si Bobine sait en créer.
import { type Bobine, BobineError } from "@bobine/plugin-sdk";

/**
 * Bobine sait-elle créer un objet nul ? Un appel sans paramètres est refusé avant tout effet :
 * `invalid_params` si la méthode existe (0.5 et plus), `unknown_method` sinon.
 */
export async function canCreateNull(bobine: Bobine): Promise<boolean> {
  try {
    await bobine.call("project.null.create", {});
    return true;
  } catch (error) {
    return error instanceof BobineError && error.code === "invalid_params";
  }
}
