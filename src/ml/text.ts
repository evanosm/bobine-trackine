// Textes de l'IA locale, à part de `i18n.ts` (même règle : langue du système, `{nom}` remplacés).
const french =
  typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("fr");

const TEXTS = {
  aiLabel: { fr: "Trackine : Masque (IA)", en: "Trackine: Mask (AI)" },
  aiMissing: {
    fr: "Le masque par IA demande un téléchargement ({what}) que cette version de Bobine ne sait pas encore faire.",
    en: "The AI mask needs a download ({what}) this version of Bobine cannot do yet.",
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
