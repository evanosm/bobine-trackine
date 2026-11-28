// Réglages d'un calcul, préréglages et messages entre le panneau et la logique (fonctions pures,
// testées). Une même forme sert aux commandes (réglages de « Mes extensions ») et au panneau.
import type { Follow } from "./follow";

/**
 * Ce que fait le calcul : stabiliser un clip vidéo, accrocher un texte à la vidéo dessous, ou
 * suivre des points posés sur un clip vidéo, un masque du clip, une surface (quatre coins) ou la
 * caméra 3D.
 */
export type Action = "stabilize" | "follow" | "track" | "mask" | "surface" | "camera";

/** Toutes les actions (messages reçus : une action inconnue est ignorée). */
export const ACTIONS: Action[] = ["stabilize", "follow", "track", "mask", "surface", "camera"];

/**
 * Où va le résultat d'un suivi : les images clés du texte lui-même, ou un objet nul animé
 * auquel le texte est lié (Bobine 0.5 et plus : `outputsFor`).
 */
export type Output = "clip" | "null";
export const OUTPUTS: Output[] = ["clip", "null"];

/** Sorties proposées : l'objet nul seulement si Bobine sait en créer. */
export function outputsFor(canCreateNull: boolean): Output[] {
  return canCreateNull ? OUTPUTS : ["clip"];
}

export type Options = {
  /** Stabiliser : caméra fluide (le mouvement voulu reste) ou fixe (comme sur un pied). */
  camera: "smooth" | "locked";
  /** Stabiliser : lissage, 0 (léger) à 100 (fort). */
  smoothing: number;
  /** Stabiliser : agrandir l'image juste assez pour cacher les bords. */
  crop: boolean;
  /** Stabiliser : agrandissement maximal, 100 à 150 %. */
  maxCrop: number;
  /** Accrocher : suivre aussi la taille et la rotation de la zone. */
  scale: boolean;
  rotation: boolean;
  output: Output;
};

export const MIN_CROP = 100;
export const MAX_CROP = 150;

/** Réglages de « Mes extensions » (valeurs brutes) → réglages d'un calcul. */
export function optionsFrom(settings: Record<string, unknown>): Options {
  const number = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  const flag = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  return {
    camera: flag(settings.locked, false) ? "locked" : "smooth",
    smoothing: number(settings.smoothing, 50, 0, 100),
    crop: flag(settings.autocrop, true),
    maxCrop: number(settings["max-crop"], MAX_CROP, MIN_CROP, MAX_CROP),
    scale: flag(settings["follow-scale"], false),
    rotation: flag(settings["follow-rotation"], false),
    output: flag(settings["follow-null"], false) ? "null" : "clip",
  };
}

/** Paramètres de `stabilize` (programme natif) pour ces réglages. */
export function stabilizeParams(o: Options): {
  smoothing: number;
  max_zoom: number;
  locked: boolean;
} {
  return {
    smoothing: o.smoothing / 100,
    max_zoom: o.crop ? o.maxCrop / 100 : 1,
    locked: o.camera === "locked",
  };
}

export function followOf(o: Options): Follow {
  return { scale: o.scale, rotation: o.rotation };
}

export type PresetId = "light" | "medium" | "strong" | "tripod" | "position" | "full";

/** Préréglages de chaque action : chacun pose quelques réglages, le reste ne bouge pas. */
export const PRESETS: Record<Action, { id: PresetId; apply: (o: Options) => Options }[]> = {
  stabilize: [
    { id: "light", apply: (o) => ({ ...o, camera: "smooth", smoothing: 25 }) },
    { id: "medium", apply: (o) => ({ ...o, camera: "smooth", smoothing: 50 }) },
    { id: "strong", apply: (o) => ({ ...o, camera: "smooth", smoothing: 85 }) },
    { id: "tripod", apply: (o) => ({ ...o, camera: "locked" }) },
  ],
  follow: [
    { id: "position", apply: (o) => ({ ...o, scale: false, rotation: false }) },
    { id: "full", apply: (o) => ({ ...o, scale: true, rotation: true }) },
  ],
  // Les réglages du suivi de points sont dans le panneau (`TrackOptions` de `points.ts`).
  track: [],
  // La méthode du suivi de masque est dans le panneau, gardée avec le suivi (`maskTrack.ts`).
  mask: [],
  // Suivre une surface, suivre la caméra : leurs réglages sont dans le panneau.
  surface: [],
  camera: [],
};

/** Le préréglage qui donne exactement ces réglages, sinon `custom` (« Personnalisé »). */
export function presetOf(action: Action, o: Options): PresetId | "custom" {
  const same = (a: Options, b: Options) =>
    action === "stabilize"
      ? a.camera === b.camera && (a.camera === "locked" || a.smoothing === b.smoothing)
      : a.scale === b.scale && a.rotation === b.rotation;
  return PRESETS[action].find((p) => same(p.apply(o), o))?.id ?? "custom";
}

/** Le calcul en cours, tel que les panneaux le montrent (même sans clip sélectionné). */
export type Job = {
  clip: string;
  /** Nom du clip (fichier ou texte). */
  name: string;
  action: Action;
  /** 0 à 1 ; `null` tant que Bobine lit les images (avant le calcul). */
  progress: number | null;
  /** Début du calcul (millisecondes, horloge du plugin) : le panneau en tire le temps restant. */
  started: number;
  /** Annulation demandée, en attente de l'arrêt du programme natif. */
  cancelling: boolean;
};

/** Messages entre le panneau et la logique (`bobine.post`). */
export type PanelMessage =
  | { type: "hello" }
  | { type: "run"; clip: string; options: Options }
  | { type: "cancel" }
  | { type: "status"; busy: boolean; job: Job | null };

export function asPanelMessage(data: unknown): PanelMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "hello") return { type: "hello" };
  if (m.type === "cancel") return { type: "cancel" };
  if (m.type === "status" && typeof m.busy === "boolean") {
    return { type: "status", busy: m.busy, job: isJob(m.job) ? m.job : null };
  }
  if (m.type === "run" && typeof m.clip === "string" && isOptions(m.options)) {
    return { type: "run", clip: m.clip, options: m.options };
  }
  return null;
}

function isJob(value: unknown): value is Job {
  if (typeof value !== "object" || value === null) return false;
  const j = value as Record<string, unknown>;
  return (
    typeof j.clip === "string" &&
    typeof j.name === "string" &&
    ACTIONS.includes(j.action as Action) &&
    (j.progress === null || (typeof j.progress === "number" && Number.isFinite(j.progress))) &&
    typeof j.started === "number" &&
    typeof j.cancelling === "boolean"
  );
}

function isOptions(value: unknown): value is Options {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  const number = (v: unknown, min: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
  return (
    (o.camera === "smooth" || o.camera === "locked") &&
    number(o.smoothing, 0, 100) &&
    typeof o.crop === "boolean" &&
    number(o.maxCrop, MIN_CROP, MAX_CROP) &&
    typeof o.scale === "boolean" &&
    typeof o.rotation === "boolean" &&
    OUTPUTS.includes(o.output as Output)
  );
}

/** Temps restant (secondes) d'après le temps écoulé et la progression ; `null` trop tôt pour le dire. */
export function remaining(job: Job, now: number): number | null {
  if (job.progress === null || job.progress < 0.02) return null;
  const elapsed = (now - job.started) / 1000;
  return (elapsed * (1 - job.progress)) / job.progress;
}
