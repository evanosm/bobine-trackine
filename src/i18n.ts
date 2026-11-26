// Textes du plugin en français et en anglais, choisis d'après la langue du système (la logique
// tourne dans une iframe isolée : `navigator.language` est tout ce qu'elle voit).
const french =
  typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("fr");

const TEXTS = {
  noVideo: {
    fr: "Choisis d'abord un clip vidéo, ou place la tête de lecture sur un clip vidéo.",
    en: "Select a video clip first, or put the playhead over a video clip.",
  },
  notReady: {
    fr: "Ce média est encore en cours d'analyse : réessaie dans un instant.",
    en: "This media is still being analysed: try again in a moment.",
  },
  stabilizeLabel: { fr: "Stabiliser le plan", en: "Stabilize the shot" },
  stabilized: {
    fr: "Plan stabilisé, recadrage {zoom} %.",
    en: "Shot stabilized, {zoom} % crop.",
  },
  edgesLeft: {
    fr: "Plan stabilisé ; des bords restent visibles (il faudrait {needed} %). Baisse le lissage pour les cacher.",
    en: "Shot stabilized; some edges stay visible ({needed} % would be needed). Lower the smoothing to hide them.",
  },
  noCrop: {
    fr: "Plan stabilisé sans recadrage : des bords peuvent apparaître.",
    en: "Shot stabilized without crop: edges may show.",
  },
  unreliable: {
    fr: " {count} images sans mouvement mesurable (flou, coupe) ont été laissées telles quelles.",
    en: " {count} frames without measurable motion (blur, cut) were left as they are.",
  },
  noText: {
    fr: "Sélectionne d'abord le clip texte à accrocher, posé au-dessus d'une vidéo.",
    en: "Select the text clip to pin first, placed above a video.",
  },
  noVideoBelow: {
    fr: "Aucune vidéo sous ce texte au début du clip : pose-le au-dessus d'un clip vidéo.",
    en: "No video under this text at the start of the clip: place it above a video clip.",
  },
  followLabel: { fr: "Accrocher le texte", en: "Pin the text" },
  tooUniform: {
    fr: "La zone sous le texte est trop unie pour être suivie : place le texte sur un détail contrasté.",
    en: "The area under the text is too plain to track: place the text over a contrasted detail.",
  },
  badRegion: {
    fr: "Le texte ne recouvre pas assez l'image de la vidéo pour la suivre.",
    en: "The text does not cover enough of the video picture to track it.",
  },
  followed: {
    fr: "Texte accroché sur toute sa durée.",
    en: "Text pinned over its whole duration.",
  },
  followStopped: {
    fr: "Suivi arrêté à {at} s : la zone n'est plus reconnue. Texte accroché jusque-là, immobile ensuite.",
    en: "Tracking stopped at {at} s: the area is no longer recognised. Text pinned until then, still afterwards.",
  },
  lostAtStart: {
    fr: "La zone sous le texte se perd dès les premières images : rien n'a été proposé.",
    en: "The area under the text is lost from the first frames: nothing was proposed.",
  },
} as const;

export type TextKey = keyof typeof TEXTS;

/** Texte dans la langue du système, `{nom}` remplacés par `values`. */
export function say(key: TextKey, values: Record<string, string | number> = {}): string {
  const text: string = TEXTS[key][french ? "fr" : "en"];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}

/** Nombre lisible (virgule décimale en français). */
export function formatNumber(value: number, digits = 1): string {
  const text = value.toFixed(digits);
  return french ? text.replace(".", ",") : text;
}
