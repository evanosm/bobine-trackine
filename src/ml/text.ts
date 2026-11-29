// Textes de l'IA locale, à part de `i18n.ts` (même règle : langue du système, `{nom}` remplacés).
const french =
  typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("fr");

const TEXTS = {
  aiLabel: { fr: "Trackine : Masque (IA)", en: "Trackine: Mask (AI)" },
  aiMissing: {
    fr: "Il manque des fichiers de l'IA sur cet ordinateur ({what}) : télécharge-les dans Trackine.",
    en: "Some AI files are missing on this computer ({what}): download them in Trackine.",
  },
  aiRefused: {
    fr: "Téléchargement refusé : rien n'a été gardé. Tu peux le relancer plus tard.",
    en: "Download declined: nothing was kept. You can start it again later.",
  },
  aiNetwork: {
    fr: "Le téléchargement s'est arrêté (réseau). Relance-le : il reprendra où il en était.",
    en: "The download stopped (network). Start it again: it resumes where it was.",
  },
  aiCancelled: {
    fr: "Téléchargement annulé. Relance-le : il reprendra où il en était.",
    en: "Download cancelled. Start it again: it resumes where it was.",
  },
  aiDiskFull: {
    fr: "Pas assez de place sur le disque pour les fichiers de l'IA.",
    en: "Not enough disk space for the AI files.",
  },
  aiNeedsUpdate: {
    fr: "Cette version de Bobine ne sait pas télécharger les fichiers de l'IA : mets-la à jour (0.6.6 ou plus).",
    en: "This version of Bobine cannot download the AI files: update it (0.6.6 or later).",
  },
  aiFetchFailed: {
    fr: "Le téléchargement des fichiers de l'IA a échoué ({code}).",
    en: "Downloading the AI files failed ({code}).",
  },
  aiNoMask: { fr: "Ce clip n'a pas ce masque.", en: "This clip does not have this mask." },
  aiEmpty: {
    fr: "Le masque ne couvre rien à cet instant : dessine-le autour de l'objet.",
    en: "The mask covers nothing at this time: draw it around the object.",
  },
  aiLost: {
    fr: "L'objet est caché sur {count} images : le tracé y passe d'une image sûre à l'autre.",
    en: "The object is hidden on {count} frames: the outline goes from one sure frame to the next there.",
  },
  aiDone: { fr: "Masque suivi sur {count} images.", en: "Mask tracked over {count} frames." },
  aiThinned: {
    fr: "Masque suivi : {count} images clés (une image sur {stride}).",
    en: "Mask tracked: {count} keyframes (one frame in {stride}).",
  },
  aiNothing: { fr: "L'IA n'a pas retrouvé l'objet.", en: "The AI did not find the object." },
} as const;

export type AiTextKey = keyof typeof TEXTS;

export function sayAi(key: AiTextKey, values: Record<string, string | number> = {}): string {
  const text: string = TEXTS[key][french ? "fr" : "en"];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}
