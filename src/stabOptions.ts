// Réglages du stabilisateur complet (fonctions pures, testées) : méthode, cadrage, options
// avancées, et leur traduction pour le programme natif (`stab_solve`, `stab_render`).
import { MAX_ANALYSIS_FPS } from "./stabilize";
import { frameSize, TRACK_BUDGET } from "./trackPlan";

/** Ce que la stabilisation corrige. */
export type StabMethod = "position" | "similarity" | "perspective" | "mesh";
export const METHODS: StabMethod[] = ["position", "similarity", "perspective", "mesh"];

/**
 * Que faire des bords vides : les laisser (« stabiliser seulement »), recadrer sans agrandir,
 * recadrer et agrandir (défaut), ou les remplir avec les images voisines.
 */
export type Framing = "none" | "crop" | "auto" | "synthesize";
export const FRAMINGS: Framing[] = ["none", "crop", "auto", "synthesize"];

/** Les réglages du stabilisateur complet (une partie de `Options`). */
export type StabOptions = {
  method: StabMethod;
  framing: Framing;
  /** Agrandissement maximal du cadrage automatique, 100 à 150 %. */
  maxCrop: number;
  keepScale: boolean;
  /** Agrandissement en plus, 0 à 50 %. */
  extraZoom: number;
  detailed: boolean;
  rollingShutter: boolean;
  /** Bords synthétisés : images voisines lues de chaque côté, 1 à 15. */
  synthRange: number;
  /** Bords synthétisés : raccord adouci, 0 à 100 px. */
  feather: number;
};

export const MAX_EXTRA_ZOOM = 50;
export const MAX_SYNTH_RANGE = 15;
export const MAX_FEATHER = 100;

/**
 * Défauts : similitude (images clés modifiables), recadrage automatique, analyse détaillée (960 px :
 * sur un plan réel où des acteurs dominent, à-coups 2,35 → 0,86 px, `docs/qualite.md`) quand le
 * clip tient dans un lot (`detailedFits`).
 */
export const STAB_DEFAULTS: Omit<StabOptions, "framing" | "maxCrop"> = {
  method: "similarity",
  keepScale: false,
  extraZoom: 0,
  detailed: true,
  rollingShutter: false,
  synthRange: 6,
  feather: 24,
};

/** Vrai si `o` porte des réglages du stabilisateur bien formés (message du panneau). */
export function isStabOptions(o: Record<string, unknown>): boolean {
  const number = (v: unknown, min: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
  return (
    METHODS.includes(o.method as StabMethod) &&
    FRAMINGS.includes(o.framing as Framing) &&
    typeof o.keepScale === "boolean" &&
    number(o.extraZoom, 0, MAX_EXTRA_ZOOM) &&
    typeof o.detailed === "boolean" &&
    typeof o.rollingShutter === "boolean" &&
    number(o.synthRange, 1, MAX_SYNTH_RANGE) &&
    number(o.feather, 0, MAX_FEATHER)
  );
}

/** Réglages envoyés au programme natif (`plan::Settings` côté Rust). */
export type StabSettings = {
  method: StabMethod;
  smoothing: number;
  locked: boolean;
  keep_scale: boolean;
  framing: Framing;
  max_zoom: number;
  extra_zoom: number;
  rolling_shutter: boolean;
  synth_range: number;
  feather: number;
  removed: number[];
};

export function stabSettings(
  o: StabOptions & { camera: "smooth" | "locked"; smoothing: number },
  removed: number[],
): StabSettings {
  return {
    method: o.method,
    smoothing: o.smoothing / 100,
    locked: o.camera === "locked",
    // La position ne corrige pas l'échelle : « garder l'échelle » n'y change rien.
    keep_scale: o.keepScale,
    framing: o.framing,
    max_zoom: o.maxCrop / 100,
    extra_zoom: o.extraZoom / 100,
    rolling_shutter: o.rollingShutter,
    synth_range: Math.round(o.synthRange),
    feather: o.feather,
    removed: [...removed].sort((a, b) => a - b),
  };
}

/**
 * Le résultat s'écrit en images clés (modifiables) : position ou similitude, sans obturateur
 * roulant, sans bords synthétisés ni recadrage masqué. Sinon : un rendu (`media.encode`).
 * Même règle que `Settings::keyframes` du programme natif.
 */
export function writesKeyframes(o: StabOptions): boolean {
  return (
    (o.method === "position" || o.method === "similarity") &&
    !o.rollingShutter &&
    (o.framing === "none" || o.framing === "auto")
  );
}

/** Taille des images analysées : 960 px pour une analyse détaillée, 480 sinon. */
export function analysisSide(o: Pick<StabOptions, "detailed">): number {
  return o.detailed ? 960 : 480;
}

/**
 * Images analysées au plus : un lot de Bobine pèse 512 Mo au plus (130 Ko par image de 480 px,
 * 520 Ko à 960 px). Au-delà, la cadence d'analyse baisse.
 */
export function maxAnalysisFrames(o: Pick<StabOptions, "detailed">): number {
  return o.detailed ? 900 : 3000;
}

/**
 * L'analyse détaillée tient : tout le clip, à la cadence de la séquence (30 im./s au plus), dans
 * un lot de 960 px sous le budget et 900 images au plus. Sinon on analyse à 480 px, chaque image
 * gardée, plutôt qu'à 960 px une image sur deux.
 */
export function detailedFits(
  source: { width: number; height: number },
  seconds: number,
  sequenceFps: number,
): boolean {
  const rate = Math.min(MAX_ANALYSIS_FPS, Math.ceil(sequenceFps > 0 ? sequenceFps : 30));
  const count = Math.ceil(Math.max(seconds, 0) * rate) + 1;
  const f = frameSize(source, analysisSide({ detailed: true }));
  return (
    count <= maxAnalysisFrames({ detailed: true }) && count * f.width * f.height <= TRACK_BUDGET
  );
}
