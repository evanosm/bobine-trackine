// Textes du plugin en français et en anglais, choisis d'après la langue du système (la logique
// tourne dans une iframe isolée : `navigator.language` est tout ce qu'elle voit).
const french =
  typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("fr");

const TEXTS = {
  // Pourquoi rien n'est possible (notifications des commandes, état vide du panneau).
  panelEmpty: { fr: "Sélectionne un clip vidéo ou un texte", en: "Select a video clip or a text" },
  noVideo: {
    fr: "Sélectionne un clip vidéo ou place la tête de lecture dessus.",
    en: "Select a video clip or put the playhead over one.",
  },
  noText: { fr: "Sélectionne le texte à accrocher.", en: "Select the text to pin." },
  notReady: {
    fr: "Le média est encore en analyse, réessaie dans un instant.",
    en: "The media is still being analysed, try again in a moment.",
  },
  still: { fr: "Ce clip est une image fixe.", en: "This clip is a still image." },
  noVideoBelow: {
    fr: "Pose ce texte sur un clip vidéo.",
    en: "Place this text over a video clip.",
  },

  // Stabiliser.
  stabilizeLabel: { fr: "Stabiliser le plan", en: "Stabilize the shot" },
  stabilized: { fr: "Plan stabilisé, recadrage {zoom} %.", en: "Shot stabilized, {zoom} % crop." },
  edgesLeft: {
    fr: "Plan stabilisé, des bords restent visibles : baisse le lissage ou monte le recadrage.",
    en: "Shot stabilized, some edges show: lower the smoothing or raise the crop.",
  },
  noCrop: {
    fr: "Plan stabilisé sans recadrage, des bords peuvent apparaître.",
    en: "Shot stabilized without crop, edges may show.",
  },
  unreliable: {
    fr: " {count} images trop floues restent telles quelles.",
    en: " {count} frames too blurry to measure stay as they are.",
  },

  // Accrocher.
  followLabel: { fr: "Accrocher le texte", en: "Pin the text" },
  followed: {
    fr: "Texte accroché sur toute sa durée.",
    en: "Text pinned over its whole duration.",
  },
  followedHidden: {
    fr: "Texte accroché. Là où la zone était cachée, il suit la caméra.",
    en: "Text pinned. Where the area was hidden, it follows the camera.",
  },
  nulled: {
    fr: "Objet nul créé, le texte le suit. Lie-lui d'autres clips dans l'Inspector.",
    en: "Null object created, the text follows it. Link more clips to it in the Inspector.",
  },
  nullNeedsUpdate: {
    fr: "Pour créer un objet nul, mets Bobine à jour (0.5 ou plus).",
    en: "To create a null object, update Bobine (0.5 or later).",
  },
  followStopped: {
    fr: "Suivi arrêté à {at} s : la zone n'est plus reconnue.",
    en: "Tracking stopped at {at} s: the area is no longer recognised.",
  },
  lostAtStart: {
    fr: "La zone sous le texte se perd tout de suite, rien n'a été proposé.",
    en: "The area under the text is lost right away, nothing was proposed.",
  },
  tooUniform: {
    fr: "La zone sous le texte est trop unie : pose-le sur un détail contrasté.",
    en: "The area under the text is too plain: place it over a contrasted detail.",
  },
  badRegion: {
    fr: "Le texte ne recouvre pas assez la vidéo.",
    en: "The text does not cover enough of the video.",
  },

  // Calcul.
  busy: {
    fr: "Un calcul de Trackine est déjà en cours.",
    en: "A Trackine job is already running.",
  },
  runCancelled: { fr: "Calcul annulé.", en: "Job cancelled." },
  decodeFailed: {
    fr: "Les images de ce clip sont illisibles.",
    en: "The frames of this clip cannot be read.",
  },
  failed: { fr: "Le calcul a échoué ({code}).", en: "The job failed ({code})." },

  // Panneau.
  fieldPreset: { fr: "Préréglage", en: "Preset" },
  presetLight: { fr: "Léger", en: "Light" },
  presetMedium: { fr: "Moyen", en: "Medium" },
  presetStrong: { fr: "Fort", en: "Strong" },
  presetTripod: { fr: "Trépied", en: "Tripod" },
  presetPosition: { fr: "Position", en: "Position" },
  presetFull: { fr: "Complet", en: "Full" },
  presetCustom: { fr: "Personnalisé", en: "Custom" },
  fieldCamera: { fr: "Caméra", en: "Camera" },
  cameraSmooth: { fr: "Fluide", en: "Smooth" },
  cameraLocked: { fr: "Fixe", en: "Locked" },
  tipCamera: {
    fr: "Fixe : comme sur un pied, tout mouvement est annulé",
    en: "Locked: like a tripod, all motion is removed",
  },
  fieldSmoothing: { fr: "Lissage", en: "Smoothing" },
  tipSmoothing: {
    fr: "Plus fort : caméra plus calme, image plus recadrée",
    en: "Stronger: calmer camera, more crop",
  },
  fieldCrop: { fr: "Recadrer", en: "Crop" },
  tipCrop: {
    fr: "Agrandit juste assez pour cacher les bords",
    en: "Zooms in just enough to hide the edges",
  },
  fieldMaxCrop: { fr: "Recadrage max", en: "Max crop" },
  fieldFollow: { fr: "Suivre", en: "Follow" },
  followScale: { fr: "Taille", en: "Size" },
  followRotation: { fr: "Rotation", en: "Rotation" },
  fieldOutput: { fr: "Sortie", en: "Output" },
  outputClip: { fr: "Le texte", en: "The text" },
  outputNull: { fr: "Objet nul", en: "Null object" },
  runStabilize: { fr: "Stabiliser", en: "Stabilize" },
  runFollow: { fr: "Accrocher le texte", en: "Pin the text" },
  clipMeta: { fr: "{size} · {fps} im./s · {duration} s", en: "{size} · {fps} fps · {duration} s" },
  textMeta: { fr: "Sur {name}", en: "Over {name}" },
  jobTitle: { fr: "En cours", en: "Running" },
  jobCancel: { fr: "Annuler", en: "Cancel" },
  jobPreparing: { fr: "Lecture des images…", en: "Reading frames…" },
  jobPercent: { fr: "{percent} %", en: "{percent} %" },
  jobLeft: { fr: "{percent} % · encore {time}", en: "{percent} % · {time} left" },
  jobCancelling: { fr: "Arrêt…", en: "Stopping…" },

  // Suivre (points) : notifications.
  trackLabel: { fr: "Suivre", en: "Track" },
  runTrack: { fr: "Suivre", en: "Track" },
  noPointHere: {
    fr: "Aucun point n'est posé à cette image : place les points d'abord.",
    en: "No point is placed on this frame: place the points first.",
  },
  nothingToTrack: { fr: "Rien à analyser dans ce sens.", en: "Nothing to analyse that way." },
  pointStopped: {
    fr: "Le point {point} s'arrête à {at} s : il n'est plus reconnu.",
    en: "Point {point} stops at {at} s: it is no longer recognised.",
  },
  tracked: { fr: "Points suivis jusqu'au bout.", en: "Points tracked to the end." },
  pointOutside: {
    fr: "Un point est trop près du bord de l'image.",
    en: "A point is too close to the edge of the frame.",
  },
  pointUniform: {
    fr: "Un point est posé sur une zone trop unie : choisis un détail contrasté.",
    en: "A point sits on a plain area: pick a contrasted detail.",
  },
  pointPlaced: {
    fr: "Point posé au centre : place-le dans le panneau Trackine, puis relance Suivre.",
    en: "Point placed in the middle: move it in the Trackine panel, then run Track again.",
  },
  nothingToApply: {
    fr: "Rien à appliquer : analyse d'abord les points.",
    en: "Nothing to apply: analyse the points first.",
  },
  noTarget: {
    fr: "Choisis le clip qui reçoit le suivi.",
    en: "Choose the clip that receives the tracking.",
  },
  pointNull: { fr: "Point {point}", en: "Point {point}" },
  nullsMade: { fr: "Objets nuls créés : {count}.", en: "Null objects created: {count}." },
  cornersNeedUpdate: {
    fr: "Les coins demandent Bobine 0.6.4 ou plus.",
    en: "Corners need Bobine 0.6.4 or later.",
  },
  cornersDone: { fr: "Coins posés sur le clip.", en: "Corners pinned on the clip." },
  trackApplied: { fr: "Suivi appliqué.", en: "Tracking applied." },

  // Suivre (points) : panneau.
  fieldTool: { fr: "Outil", en: "Tool" },
  toolStabilize: { fr: "Stabiliser le plan", en: "Stabilize the shot" },
  toolTrack: { fr: "Suivre des points", en: "Track points" },
  trackHint: {
    fr: "Glisse un point pour le placer, ses coins pour changer sa taille ; Alt et glisser décale l'attache.",
    en: "Drag a point to place it, its corners to resize it; Alt and drag moves the attach point.",
  },
  addPoint: { fr: "Ajouter un point", en: "Add a point" },
  removePoint: { fr: "Retirer le point {point}", en: "Remove point {point}" },
  analyzeGroup: { fr: "Analyser", en: "Analyse" },
  analyzeBackOne: { fr: "Une image en arrière", en: "One frame back" },
  analyzeBack: { fr: "Analyser en arrière", en: "Analyse backward" },
  analyzeForward: { fr: "Analyser en avant", en: "Analyse forward" },
  analyzeForwardOne: { fr: "Une image en avant", en: "One frame forward" },
  fieldConfidence: { fr: "Confiance", en: "Confidence" },
  fieldPrefilter: { fr: "Avant comparaison", en: "Before matching" },
  prefilterNone: { fr: "Rien", en: "Nothing" },
  prefilterBlur: { fr: "Flouter", en: "Blur" },
  prefilterSharpen: { fr: "Accentuer", en: "Sharpen" },
  tipPrefilter: {
    fr: "Flouter atténue le grain et le flou de bougé ; accentuer aide un motif peu contrasté",
    en: "Blur softens grain and motion blur; sharpen helps a low-contrast pattern",
  },
  fieldBlur: { fr: "Flou", en: "Blur" },
  fieldSubpixel: { fr: "Sous-pixel", en: "Subpixel" },
  fieldAdapt: { fr: "Adapter le motif", en: "Adapt the pattern" },
  tipAdapt: {
    fr: "Le motif suit un objet qui change d'aspect ; un peu de dérive possible",
    en: "The pattern follows an object whose look changes; may drift a little",
  },
  fieldThreshold: { fr: "Seuil de confiance", en: "Confidence threshold" },
  fieldBelow: { fr: "Sous le seuil", en: "Below the threshold" },
  belowStop: { fr: "S'arrêter", en: "Stop" },
  belowContinue: { fr: "Continuer", en: "Continue" },
  belowExtrapolate: { fr: "Prolonger le mouvement", en: "Extrapolate the motion" },
  belowAdapt: { fr: "Adapter le motif", en: "Adapt the pattern" },
  fieldApplyTo: { fr: "Appliquer à", en: "Apply to" },
  outStabilize: { fr: "Ce clip, stabilisé", en: "This clip, stabilized" },
  outTransform: { fr: "Un autre clip", en: "Another clip" },
  outRaw: { fr: "Un nul par point", en: "One null per point" },
  outCorners: { fr: "Les coins d'un clip", en: "The corners of a clip" },
  tipCorners: {
    fr: "Points 1 à 4 : haut gauche, haut droite, bas gauche, bas droite (le 4e se déduit avec 3 points)",
    en: "Points 1 to 4: top left, top right, bottom left, bottom right (3 points infer the 4th)",
  },
  fieldTarget: { fr: "Clip", en: "Clip" },
  noTargets: { fr: "Aucun clip au même moment", en: "No clip at the same time" },
  fieldAxes: { fr: "Axes", en: "Axes" },
  axesXY: { fr: "X et Y", en: "X and Y" },
  axesX: { fr: "X seul", en: "X only" },
  axesY: { fr: "Y seul", en: "Y only" },
  runApply: { fr: "Appliquer", en: "Apply" },
  pointLabel: { fr: "Point {point}", en: "Point {point}" },

  // Suivre le masque (T2).
  toolMask: { fr: "Suivre le masque", en: "Track the mask" },
  runMask: { fr: "Suivre le masque", en: "Track the mask" },
  maskLabel: { fr: "Suivre le masque", en: "Track the mask" },
  noMask: {
    fr: "Ce clip n'a pas de masque. Dessines-en un dans l'Inspector, puis reviens ici.",
    en: "This clip has no mask. Draw one in the Inspector, then come back here.",
  },
  noMaskShort: { fr: "Aucun masque", en: "No mask" },
  maskName: { fr: "Masque {n}", en: "Mask {n}" },
  maskHint: {
    fr: "Glisse le tracé pour le corriger à cette image : l'analyse repart de là.",
    en: "Drag the path to correct it on this frame: the analysis resumes from there.",
  },
  fieldMask: { fr: "Masque", en: "Mask" },
  fieldMethod: { fr: "Méthode", en: "Method" },
  tipMethod: {
    fr: "Ce que le masque suit : la position seule, puis la rotation, la taille, l'inclinaison, jusqu'à la perspective d'une surface plane",
    en: "What the mask follows: position only, then rotation, size, skew, up to the perspective of a flat surface",
  },
  methodPosition: { fr: "Position", en: "Position" },
  methodRotation: { fr: "Position et rotation", en: "Position and rotation" },
  methodSimilarity: { fr: "Position, échelle et rotation", en: "Position, scale and rotation" },
  methodAffine: {
    fr: "Position, échelle, rotation et inclinaison",
    en: "Position, scale, rotation and skew",
  },
  methodPerspective: { fr: "Perspective", en: "Perspective" },
  maskLost: {
    fr: "Masque perdu à {at} s : le suivi s'arrête là. Corrige le tracé à cette image, puis relance.",
    en: "Mask lost at {at} s: tracking stops there. Correct the path on that frame, then run again.",
  },
  maskTracked: { fr: "Masque suivi jusqu'au bout.", en: "Mask tracked to the end." },
  maskOutside: {
    fr: "Le masque sort de l'image à cet instant.",
    en: "The mask is outside the picture at this time.",
  },
  maskUniform: {
    fr: "La zone du masque est trop unie pour être suivie : entoure un endroit plus détaillé.",
    en: "The masked area is too plain to track: surround a more detailed spot.",
  },
  maskApplied: { fr: "Tracé suivi : {count} images clés.", en: "Path tracked: {count} keyframes." },
  maskAppliedThinned: {
    fr: "Tracé suivi : {count} images clés, une image sur {stride} (500 au plus par proposition).",
    en: "Path tracked: {count} keyframes, one frame in {stride} (500 at most per proposal).",
  },
} as const;

export type TextKey = keyof typeof TEXTS;

/** Texte dans la langue du système, `{nom}` remplacés par `values`. */
export function say(key: TextKey, values: Record<string, string | number> = {}): string {
  const text: string = TEXTS[key][french ? "fr" : "en"];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}

/** Nombre lisible (virgule décimale en français, décimales inutiles retirées). */
export function formatNumber(value: number, digits = 1): string {
  const text = String(Number(value.toFixed(digits)));
  return french ? text.replace(".", ",") : text;
}

/** Durée lisible : « 40 s », « 12 min », « 1 h 20 min ». */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Langue des textes (attribut `lang` du panneau). */
export const LANG = french ? "fr" : "en";
