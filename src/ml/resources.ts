// Fichiers de l'IA locale (ONNX Runtime, poids d'EdgeTAM et de XFeat) : déclarés dans `resources` du
// manifeste, téléchargés par Bobine 0.6.6 (`bobine.resources`, jamais par le plugin), lus par le
// programme natif dans `BOBINE_RESOURCES_DIR`. Cette couche est la seule à parler à l'API de Bobine :
// le reste de Trackine ne voit qu'une disponibilité par usage (`AiAvailability`).
//
// En développement, ou avec une Bobine sans cette API, le programme natif lit `resources/` de son
// dossier de travail (`ml_status`) : des fichiers posés là comptent comme prêts.
import { BobineError, bobine, type ResourceState } from "@bobine/plugin-sdk";
import type { AiStatus } from "./maskAi";

/** Un usage de l'IA : le masque (EdgeTAM) ou les correspondances (XFeat). */
export type AiFeature = "mask" | "match";
export const AI_FEATURES: AiFeature[] = ["mask", "match"];

/** Ids des ressources du manifeste dont chaque usage a besoin (ONNX Runtime pour les deux). */
export const FEATURE_RESOURCES: Record<AiFeature, string[]> = {
  mask: [
    "onnxruntime",
    "edgetam-encoder",
    "edgetam-mem-attn",
    "edgetam-decoder",
    "edgetam-mem-enc",
    "edgetam-config",
  ],
  match: ["onnxruntime", "xfeat", "xfeat-sample"],
};

/**
 * Ce que l'espace peut dire d'un usage : prêt ; à télécharger (`bytes` restants) ; en cours
 * (`value` de 0 à 1) ; le dernier essai a échoué (`error` : code de Bobine) ; impossible avec cette
 * version de Bobine (ni API ni fichiers posés à la main).
 */
export type AiAvailability =
  | { state: "ready" }
  | { state: "missing"; bytes: number }
  | { state: "downloading"; bytes: number; value: number }
  | { state: "failed"; bytes: number; error: string | null }
  | { state: "unsupported" };

/** Le programme natif a déjà tous les fichiers de cet usage. */
function workerHas(feature: AiFeature, worker: AiStatus | null): boolean {
  if (!worker?.runtime) return false;
  return feature === "mask" ? worker.models.edgetam : worker.models.xfeat === true;
}

/**
 * Disponibilité d'un usage d'après l'état des ressources (`null` : Bobine sans l'API) et ce que le
 * programme natif trouve (`ml_status`, `null` s'il ne répond pas).
 */
export function availabilityOf(
  feature: AiFeature,
  states: ResourceState[] | null,
  worker: AiStatus | null,
): AiAvailability {
  if (workerHas(feature, worker)) return { state: "ready" };
  const ids = FEATURE_RESOURCES[feature];
  const mine = (states ?? []).filter((s) => ids.includes(s.id));
  if (!states || mine.length === 0) return { state: "unsupported" };
  const waiting = mine.filter((s) => s.state !== "ready");
  if (waiting.length === 0) return { state: "ready" };
  const bytes = waiting.reduce((sum, s) => sum + s.size, 0);
  if (waiting.some((s) => s.state === "downloading")) {
    const got = waiting.reduce((sum, s) => sum + Math.min(s.downloaded, s.size), 0);
    return { state: "downloading", bytes, value: bytes > 0 ? got / bytes : 0 };
  }
  const failed = waiting.find((s) => s.state === "failed");
  if (failed) return { state: "failed", bytes, error: failed.error };
  return { state: "missing", bytes };
}

const STATES = ["ready", "missing", "downloading", "failed", "unsupported"];

export function isAvailability(value: unknown): value is AiAvailability {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (!STATES.includes(v.state as string)) return false;
  if (v.state === "ready" || v.state === "unsupported") return true;
  return typeof v.bytes === "number" && Number.isFinite(v.bytes);
}

/** Ids à demander pour un usage : ceux qui ne sont pas encore prêts. */
export function missingIds(feature: AiFeature, states: ResourceState[]): string[] {
  const ids = FEATURE_RESOURCES[feature];
  return states.filter((s) => ids.includes(s.id) && s.state !== "ready").map((s) => s.id);
}

/** Après un refus, Bobine ne redemande pas l'accord avant 10 s. */
export const REFUSAL_PAUSE_MS = 10_000;

// ── Appels à Bobine ──────────────────────────────────────────────────────────────────────────

/** État des ressources déclarées, ou `null` si cette version de Bobine n'a pas l'API. */
export async function resourceStates(): Promise<ResourceState[] | null> {
  try {
    return await bobine.resources.status();
  } catch (error) {
    if (!(error instanceof BobineError && error.code === "unknown_method")) console.error(error);
    return null;
  }
}

let refusedAt = 0;

/**
 * Télécharge ce qui manque à un usage (après un geste de l'utilisateur : Bobine demande l'accord).
 * Rend `null` quand tout est prêt, sinon le code d'erreur de Bobine (`refused`, `network`,
 * `cancelled`, `checksum`, `disk_full`, `too_large`, `busy`, `unknown_resource`, `not_allowed`,
 * `unknown_method` pour une Bobine sans l'API, `wait` juste après un refus).
 */
export async function fetchFeature(feature: AiFeature): Promise<string | null> {
  if (Date.now() - refusedAt < REFUSAL_PAUSE_MS) return "wait";
  try {
    const states = await bobine.resources.status();
    const ids = missingIds(feature, states);
    if (ids.length === 0) return null;
    await bobine.resources.fetch(ids);
    return null;
  } catch (error) {
    const code = error instanceof BobineError ? error.code : "failed";
    if (code === "refused") refusedAt = Date.now();
    if (!(error instanceof BobineError)) console.error(error);
    return code;
  }
}

/** Avancement d'un téléchargement (événement `resources` de Bobine) ; rend le désabonnement. */
export function onResourceProgress(handler: (value: number) => void): () => void {
  try {
    return bobine.on("resources", (e) => handler(e.value));
  } catch {
    return () => undefined;
  }
}
