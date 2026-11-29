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

  // Stabiliser, stabilisateur complet (T3) : sorties rendues, méthodes, cadrage, points.
  stabilizedSynth: {
    fr: "Plan stabilisé, bords remplis avec les images voisines.",
    en: "Shot stabilized, edges filled from neighbouring frames.",
  },
  stabilizedCrop: {
    fr: "Plan stabilisé et recadré, {lost} % de l'image perdue.",
    en: "Shot stabilized and cropped, {lost} % of the frame lost.",
  },
  renderAnnounce: {
    fr: "Rendu du plan stabilisé : environ {time} pour {frames} images.",
    en: "Rendering the stabilized shot: about {time} for {frames} frames.",
  },
  renderSuffix: { fr: "stabilisé", en: "stabilized" },
  renderDone: {
    fr: " Le clip lit le rendu, l'original reste dans le projet.",
    en: " The clip plays the render, the original stays in the project.",
  },
  stabAnalyzed: {
    fr: "Plan analysé. Entoure les points à retirer, ou stabilise.",
    en: "Shot analysed. Circle the points to remove, or stabilize.",
  },
  fieldMethod: { fr: "Méthode", en: "Method" },
  methodPosition: { fr: "Position", en: "Position" },
  methodSimilarity: { fr: "Position, échelle, rotation", en: "Position, scale, rotation" },
  methodPerspective: { fr: "Perspective", en: "Perspective" },
  methodMesh: { fr: "Déformation locale", en: "Local warp" },
  tipMethod: {
    fr: "Les deux premières donnent des images clés modifiables ; perspective et déformation locale donnent un rendu",
    en: "The first two give editable keyframes; perspective and local warp give a render",
  },
  fieldKeepScale: { fr: "Garder l'échelle", en: "Keep the scale" },
  tipKeepScale: {
    fr: "Les zooms de la caméra restent, seul le tremblement part",
    en: "Camera zooms stay, only the shake goes",
  },
  fieldFraming: { fr: "Cadrage", en: "Framing" },
  framingNone: { fr: "Stabiliser seulement", en: "Stabilize only" },
  framingCrop: { fr: "Recadrer", en: "Crop" },
  framingAuto: { fr: "Recadrer et agrandir", en: "Crop and enlarge" },
  framingSynth: { fr: "Synthétiser les bords", en: "Synthesize edges" },
  tipFraming: {
    fr: "Ce qui remplit les bords vides : rien, des bandes noires, un agrandissement, ou les images voisines",
    en: "What fills the empty edges: nothing, black bars, an enlargement, or the neighbouring frames",
  },
  fieldSynthRange: { fr: "Images voisines", en: "Neighbouring frames" },
  tipSynthRange: {
    fr: "Images lues de chaque côté pour remplir les bords ; plus = moins de vide, plus lent",
    en: "Frames read on each side to fill the edges; more = fewer gaps, slower",
  },
  fieldFeather: { fr: "Raccord adouci", en: "Soft seam" },
  fieldExtraZoom: { fr: "Agrandir en plus", en: "Extra enlargement" },
  fieldRolling: { fr: "Obturateur roulant", en: "Rolling shutter" },
  tipRolling: {
    fr: "Redresse l'image qui ondule quand la caméra bouge vite (vitesse de lecture estimée)",
    en: "Straightens the wobble when the camera moves fast (readout speed estimated)",
  },
  fieldDetailed: { fr: "Analyse détaillée", en: "Detailed analysis" },
  tipDetailed: {
    fr: "Plus de points, sur une image deux fois plus grande : plus lent",
    en: "More points, on a frame twice as large: slower",
  },
  stabHintIdle: {
    fr: "Analyse le plan pour voir les points suivis et en retirer.",
    en: "Analyse the shot to see the tracked points and remove some.",
  },
  stabHintPoints: {
    fr: "Entoure des points pour les choisir, puis retire-les : la stabilisation les ignore.",
    en: "Circle points to select them, then remove them: stabilization ignores them.",
  },
  stabCount: { fr: "{count} points, {removed} retirés", en: "{count} points, {removed} removed" },
  stabSelected: { fr: "{selected} choisis sur {count}", en: "{selected} selected of {count}" },
  stabNone: { fr: "Pas encore analysé", en: "Not analysed yet" },
  stabAnalyze: { fr: "Analyser", en: "Analyse" },
  stabRemove: { fr: "Retirer", en: "Remove" },
  stabRestore: { fr: "Tout remettre", en: "Restore all" },
  summaryKeyframes: { fr: "Sortie en images clés", en: "Output as keyframes" },
  summaryRender: { fr: "Sortie en rendu", en: "Output as a render" },
  summaryZoom: { fr: "agrandi à {zoom} %", en: "enlarged to {zoom} %" },
  summaryLost: { fr: "{lost} % de l'image perdue", en: "{lost} % of the frame lost" },
  summaryEmpty: { fr: "{empty} % de bords vides", en: "{empty} % empty edges" },
  summaryReadout: {
    fr: "lecture en {readout} % d'image",
    en: "readout over {readout} % of a frame",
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

  // Espace de suivi : la liste des outils, l'image, la barre de temps.
  toolsTitle: { fr: "Outils", en: "Tools" },
  shortTrack: { fr: "Points", en: "Points" },
  lineTrack: {
    fr: "Suis jusqu'à quatre détails, image par image.",
    en: "Follow up to four details, frame by frame.",
  },
  shortMask: { fr: "Masque", en: "Mask" },
  lineMask: {
    fr: "Le masque du clip suit ce qu'il entoure.",
    en: "The clip's mask follows what it surrounds.",
  },
  shortSurface: { fr: "Surface", en: "Surface" },
  lineSurface: {
    fr: "Un écran ou une affiche suivis en perspective.",
    en: "A screen or a poster tracked in perspective.",
  },
  shortCamera: { fr: "Caméra", en: "Camera" },
  lineCamera: {
    fr: "Retrouve la caméra et les points du décor.",
    en: "Recovers the camera and the scene points.",
  },
  shortStabilize: { fr: "Stabiliser", en: "Stabilize" },
  lineStabilize: {
    fr: "Calme un plan qui tremble, jusqu'en perspective.",
    en: "Steadies a shaky shot, up to perspective.",
  },
  shortFollow: { fr: "Accrocher le texte", en: "Pin the text" },
  lineFollow: {
    fr: "Le texte suit ce qu'il recouvre dans la vidéo.",
    en: "The text follows what it covers in the video.",
  },
  zoomFit: { fr: "Ajuster", en: "Fit" },
  tipFit: { fr: "Toute l'image dans la zone (0)", en: "The whole image in view (0)" },
  zoomIn: { fr: "Zoom avant", en: "Zoom in" },
  zoomOut: { fr: "Zoom arrière", en: "Zoom out" },
  framePrev: { fr: "Image précédente (←)", en: "Previous frame (←)" },
  frameNext: { fr: "Image suivante (→)", en: "Next frame (→)" },
  frameOf: { fr: "Image {n} sur {total}", en: "Frame {n} of {total}" },
  emptyHint: {
    fr: "La timeline reste juste en dessous : clique sur un clip pour le suivre ici.",
    en: "The timeline is right below: click a clip to track it here.",
  },
  workspaceNeedsUpdate: {
    fr: "L'espace de suivi demande Bobine 0.6.5 ou plus.",
    en: "The tracking space needs Bobine 0.6.5 or later.",
  },
  moreInWorkspace: {
    fr: "Pour aller plus loin, ouvre l'espace de suivi depuis le panneau Trackine.",
    en: "To go further, open the tracking space from the Trackine panel.",
  },

  // Lanceur (onglet de la bibliothèque).
  launcherLead: {
    fr: "Le suivi se règle sur l'image en grand, dans l'espace de suivi.",
    en: "Tracking is set up on the full-size image, in the tracking space.",
  },
  launcherLeadText: {
    fr: "Ce texte s'accroche à la vidéo depuis l'espace de suivi.",
    en: "This text gets pinned to the video from the tracking space.",
  },
  launcherLeadOpen: {
    fr: "L'espace de suivi est ouvert à la place de l'image. Échap y revient au montage.",
    en: "The tracking space is open in place of the image. Escape goes back to editing.",
  },
  openWorkspace: { fr: "Ouvrir l'espace de suivi", en: "Open the tracking space" },
  tracksTitle: { fr: "Suivis de ce clip", en: "Tracks on this clip" },
  tracksNone: {
    fr: "Aucun suivi sur ce clip pour l'instant.",
    en: "No tracking on this clip yet.",
  },
  pointsOne: { fr: "1 point", en: "1 point" },
  pointsCount: { fr: "{count} points", en: "{count} points" },
  rangeOf: { fr: "De {from} s à {to} s", en: "From {from} s to {to} s" },
  rangeAt: { fr: "Posé à {at} s", en: "Placed at {at} s" },
  openOn: { fr: "Ouvrir l'espace de suivi sur {name}", en: "Open the tracking space on {name}" },
  stateTracked: { fr: "Suivi", en: "Tracked" },
  stateToAnalyse: { fr: "À analyser", en: "To analyse" },
  stateDoubtful: { fr: "{count} images douteuses", en: "{count} doubtful frames" },
  stateSolved: { fr: "Caméra résolue", en: "Camera solved" },
  stateRotation: { fr: "Rotation seule", en: "Rotation only" },
  stateFailed: { fr: "Analyse à reprendre", en: "Analysis to redo" },

  // Suivre (points).
  trackHint: {
    fr: "Clique sur l'image pour poser un point, glisse-le pour le placer, ses coins pour changer sa taille ; Alt et glisser décale l'attache.",
    en: "Click the image to place a point, drag it into position, its corners to resize it; Alt and drag moves the attach point.",
  },
  addPoint: { fr: "Ajouter un point", en: "Add a point" },
  removePoint: { fr: "Retirer le point {point}", en: "Remove point {point}" },
  analyzeGroup: { fr: "Analyser", en: "Analyse" },
  analyzeBackOne: { fr: "Une image en arrière", en: "One frame back" },
  analyzeBack: { fr: "Analyser en arrière", en: "Analyse backward" },
  analyzeForward: { fr: "Analyser en avant", en: "Analyse forward" },
  analyzeForwardOne: { fr: "Une image en avant", en: "One frame forward" },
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
  tipMaskMethod: {
    fr: "Ce que le masque suit : la position seule, puis la rotation, la taille, l'inclinaison, jusqu'à la perspective d'une surface plane",
    en: "What the mask follows: position only, then rotation, size, skew, up to the perspective of a flat surface",
  },
  methodRotation: { fr: "Position et rotation", en: "Position and rotation" },
  methodAffine: {
    fr: "Position, échelle, rotation et inclinaison",
    en: "Position, scale, rotation and skew",
  },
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
  // Suivre une surface.
  runSurface: { fr: "Suivre une surface", en: "Track a surface" },
  surfaceHint: {
    fr: "Glisse les quatre coins sur un écran, une affiche ou un panneau, puis analyse. Corrige un coin à une image : le suivi repart de là.",
    en: "Drag the four corners onto a screen, a poster or a sign, then analyse. Fix a corner on a frame: tracking starts again from there.",
  },
  surfacePlace: { fr: "Poser la surface ici", en: "Place the surface here" },
  surfaceReset: { fr: "Reposer la surface ici", en: "Place the surface again here" },
  noSurfaceHere: {
    fr: "Pose la surface sur l'image affichée avant d'analyser.",
    en: "Place the surface on the frame shown before analysing.",
  },
  surfaceTracked: { fr: "Surface suivie.", en: "Surface tracked." },
  surfaceStopped: {
    fr: "Surface perdue à {at} s : corrige-la à cette image, puis relance.",
    en: "Surface lost at {at} s: fix it on that frame, then run again.",
  },
  surfaceOutside: {
    fr: "La surface sort de l'image ou est trop petite.",
    en: "The surface goes outside the image or is too small.",
  },
  surfaceUniform: {
    fr: "Trop peu de détails dans la surface pour la suivre.",
    en: "Too little detail in the surface to track it.",
  },
  surfaceLabel: { fr: "Trackine : Suivre une surface", en: "Trackine: Track a surface" },
  surfaceOutCorners: { fr: "Les coins d'un clip", en: "The corners of a clip" },
  surfaceOutNull: { fr: "Un nul au centre", en: "A null at the centre" },
  surfaceOutMask: { fr: "Un masque de ce clip", en: "A mask of this clip" },
  tipSurfaceOutputs: {
    fr: "Coins : le clip choisi recouvre la surface (remplacer un écran). Nul : suit le centre, la taille et la rotation. Masque : un masque fixe de ce clip suit la surface",
    en: "Corners: the chosen clip covers the surface (replace a screen). Null: follows the centre, size and rotation. Mask: a still mask of this clip follows the surface",
  },
  surfaceNull: { fr: "Surface", en: "Surface" },
  surfaceNullDone: {
    fr: "Objet nul créé au centre de la surface.",
    en: "Null object created at the centre of the surface.",
  },
  maskAnimated: {
    fr: "Ce masque est déjà animé : seul un masque fixe suit la surface.",
    en: "This mask is already animated: only a still mask follows the surface.",
  },
  maskDone: { fr: "Le masque suit la surface.", en: "The mask follows the surface." },

  // Suivre la caméra.
  runCamera: { fr: "Suivre la caméra", en: "Track the camera" },
  cameraSolve: { fr: "Analyser la caméra", en: "Analyse the camera" },
  cameraSolveAgain: { fr: "Analyser de nouveau", en: "Analyse again" },
  cameraNotSolved: {
    fr: "Règle la focale si tu la connais, puis analyse la caméra du clip.",
    en: "Set the focal length if you know it, then analyse the clip's camera.",
  },
  cameraStatus: {
    fr: "{points} points, écart moyen {error} px",
    en: "{points} points, mean error {error} px",
  },
  cameraStatusRotation: {
    fr: "Caméra sur pied : rotation seule, des nuls mais pas de plan",
    en: "Camera on a tripod: rotation only, nulls but no plane",
  },
  cameraHintNulls: {
    fr: "Clique un point, Maj et clic pour en ajouter, ou entoure-les : un nul suivra chacun.",
    en: "Click a point, Shift-click to add more, or draw around them: a null will follow each one.",
  },
  cameraStatusFailed: {
    fr: "La caméra n'a pas pu être résolue.",
    en: "The camera could not be solved.",
  },
  cameraSolved: {
    fr: "Caméra résolue : {points} points, écart moyen {error} px. Choisis des points dans le panneau Trackine.",
    en: "Camera solved: {points} points, mean error {error} px. Pick points in the Trackine panel.",
  },
  cameraRotationOnly: {
    fr: "Caméra sur pied : seulement la rotation. Un nul suit bien ; un plan n'a pas de profondeur ici.",
    en: "Camera on a tripod: rotation only. A null follows well; a plane has no depth here.",
  },
  cameraFailed: { fr: "Caméra non résolue : {reason}.", en: "Camera not solved: {reason}." },
  cameraFailTexture: { fr: "trop peu de détails à suivre", en: "too little detail to track" },
  cameraFailShort: { fr: "le clip est trop court", en: "the clip is too short" },
  cameraFailRelief: {
    fr: "aucune paire d'images ne donne de relief",
    en: "no pair of frames gives any depth",
  },
  cameraFailParallax: {
    fr: "la caméra ne se déplace pas assez",
    en: "the camera does not move enough",
  },
  cameraFailLost: { fr: "la caméra s'est perdue en route", en: "the camera got lost on the way" },
  cameraHint: {
    fr: "Clique un point, Maj et clic pour en ajouter, ou entoure-les. Trois points ou plus posent un plan : glisse sa grille pour la placer.",
    en: "Click a point, Shift-click to add more, or draw around them. Three points or more make a plane: drag its grid to place it.",
  },
  noPointChosen: { fr: "Aucun point choisi", en: "No point chosen" },
  pointsChosen: { fr: "Points choisis : {count}", en: "Points chosen: {count}" },
  clearChoice: { fr: "Tout désélectionner", en: "Clear the choice" },
  fieldFocal: { fr: "Focale", en: "Focal length" },
  focalUnknown: { fr: "Inconnue, fixe", en: "Unknown, fixed" },
  focalKnown: { fr: "Connue", en: "Known" },
  focalVarying: { fr: "Variable (zoom)", en: "Varying (zoom)" },
  tipFocal: {
    fr: "Inconnue et fixe donne le plus juste. Variable seulement pour un vrai zoom pendant le plan : un travelling avant s'y confond",
    en: "Unknown and fixed is the most accurate. Varying only for a real zoom during the shot: a forward move looks the same",
  },
  fieldFocalLength: { fr: "Longueur", en: "Length" },
  fieldSensor: { fr: "Capteur", en: "Sensor" },
  tipSensor: {
    fr: "Largeur du capteur : 36 mm en plein format, environ 23,5 mm en APS-C",
    en: "Sensor width: 36 mm for full frame, about 23.5 mm for APS-C",
  },
  fieldDetail: { fr: "Détail", en: "Detail" },
  detailLight: { fr: "Léger", en: "Light" },
  detailNormal: { fr: "Normal", en: "Normal" },
  detailFine: { fr: "Fin", en: "Fine" },
  tipDetail: {
    fr: "Points suivis par image : léger 250, normal 500, fin 1 000 (plus lent, plus juste sur un décor riche)",
    en: "Points tracked per frame: light 250, normal 500, fine 1,000 (slower, more accurate on a rich scene)",
  },
  cameraOutNulls: { fr: "Un nul par point", en: "One null per point" },
  cameraOutPlane: { fr: "Un clip sur le plan", en: "A clip on the plane" },
  fieldSize: { fr: "Taille", en: "Size" },
  fieldAngle: { fr: "Angle", en: "Angle" },
  cameraNoPlane: {
    fr: "Ces points sont alignés : choisis-en qui ne le sont pas pour poser un plan.",
    en: "These points are in a line: pick some that are not to make a plane.",
  },
  cameraNull: { fr: "Point du décor {point}", en: "Scene point {point}" },
  cameraLabel: { fr: "Trackine : Suivre la caméra", en: "Trackine: Track the camera" },
  cameraPlaneDone: { fr: "Le clip est posé sur le plan.", en: "The clip is placed on the plane." },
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
