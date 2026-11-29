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
    fr: "Plus de points, sur une image deux fois plus grande : plus lent. Un clip trop long pour tenir en mémoire est analysé en taille normale",
    en: "More points, on a frame twice as large: slower. A clip too long to fit in memory is analysed at normal size",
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
  followRotation: { fr: "Rotation", en: "Rotation" },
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

  // Trackine sur la scène : barre d'outils, calques, image, barre de temps, onglets.
  toolbar: { fr: "Outils de Trackine", en: "Trackine tools" },
  modeSelect: { fr: "Choisir", en: "Select" },
  modePoint: { fr: "Ajouter un point", en: "Add a point" },
  modeSurface: { fr: "Dessiner une surface", en: "Draw a surface" },
  modeHand: { fr: "Déplacer l'image", en: "Move the image" },
  modeZoom: { fr: "Zoom (Alt pour reculer)", en: "Zoom (Alt to zoom out)" },
  layersTitle: { fr: "Calques", en: "Layers" },
  layerAdd: { fr: "Ajouter un calque", en: "Add a layer" },
  layerRemove: { fr: "Supprimer le calque", en: "Delete the layer" },
  layerRemoveConfirm: {
    fr: "Cliquer encore pour supprimer {name} et son suivi",
    en: "Click again to delete {name} and its tracking",
  },
  layerColor: { fr: "Changer de couleur", en: "Change the colour" },
  layerRename: { fr: "Nom du calque", en: "Layer name" },
  layerRenameTip: { fr: "Double-clic pour renommer", en: "Double-click to rename" },
  layerHide: { fr: "Cacher sur l'image", en: "Hide on the image" },
  layerShow: { fr: "Montrer sur l'image", en: "Show on the image" },
  layerLock: { fr: "Verrouiller", en: "Lock" },
  layerUnlock: { fr: "Déverrouiller", en: "Unlock" },
  layerStabilize: { fr: "Stabilisation", en: "Stabilization" },
  shortTrack: { fr: "Points", en: "Points" },
  shortSurface: { fr: "Surface", en: "Surface" },
  shortCamera: { fr: "Caméra", en: "Camera" },
  shortFollow: { fr: "Accrocher le texte", en: "Pin the text" },
  tabTrack: { fr: "Suivi", en: "Track" },
  tabAdjust: { fr: "Ajuster", en: "Adjust" },
  tabOutput: { fr: "Sortie", en: "Output" },
  zoomFit: { fr: "Ajuster", en: "Fit" },
  tipFit: { fr: "Toute l'image dans la vue (0)", en: "The whole image in view (0)" },
  zoomIn: { fr: "Zoom avant", en: "Zoom in" },
  zoomOut: { fr: "Zoom arrière", en: "Zoom out" },
  framePrev: { fr: "Image précédente", en: "Previous frame" },
  frameNext: { fr: "Image suivante", en: "Next frame" },
  frameOf: { fr: "Image {n} sur {total}", en: "Frame {n} of {total}" },
  workspaceNeedsUpdate: {
    fr: "Trackine sur la scène demande Bobine 0.6.5 ou plus.",
    en: "Trackine on the stage needs Bobine 0.6.5 or later.",
  },
  moreInWorkspace: {
    fr: "Pour régler plus finement, ouvre Trackine dans la bibliothèque.",
    en: "To fine-tune it, open Trackine from the library.",
  },
  stateDoubtful: { fr: "{count} images douteuses", en: "{count} doubtful frames" },
  stateRotation: { fr: "Rotation seule", en: "Rotation only" },
  stateFailed: { fr: "Échec", en: "Failed" },
  fieldModel: { fr: "Modèle", en: "Model" },
  modelPerspective: { fr: "Perspective", en: "Perspective" },
  fieldType: { fr: "Type", en: "Type" },
  fieldScale: { fr: "Échelle", en: "Scale" },
  fieldState: { fr: "État", en: "State" },
  fieldResult: { fr: "Résultat", en: "Result" },
  fieldChoice: { fr: "Choix", en: "Selection" },
  fieldPoints: { fr: "Points", en: "Points" },
  fieldPoint: { fr: "Point", en: "Point" },
  fieldPattern: { fr: "Motif", en: "Pattern" },
  tipPattern: {
    fr: "Taille du carré comparé d'une image à l'autre",
    en: "Size of the square compared from frame to frame",
  },
  fieldSearch: { fr: "Recherche", en: "Search" },
  tipSearch: {
    fr: "Jusqu'où chercher le motif d'une image à l'autre : plus grand pour un mouvement rapide",
    en: "How far to look for the pattern between frames: larger for fast motion",
  },
  maskOutput: { fr: "Tracé du masque", en: "Mask path" },
  noPoint: { fr: "Aucun", en: "None" },
  historyNeedsUpdate: {
    fr: "Annuler le montage depuis Trackine demande Bobine 0.6.6 ou plus : clique dans la timeline, puis Ctrl+Z.",
    en: "Undoing the edit from Trackine needs Bobine 0.6.6 or later: click the timeline, then Ctrl+Z.",
  },
  stepImage: { fr: "Modifier sur l'image", en: "Edit on the image" },
  stepAnalyze: { fr: "Analyse", en: "Analysis" },
  stepRemove: { fr: "Supprimer", en: "Delete" },
  stepSetting: { fr: "Réglage", en: "Setting" },
  stepLayer: { fr: "Calque", en: "Layer" },

  // Suivre (points).
  trackHint: {
    fr: "Clique sur l'image pour poser un point, glisse-le pour le placer, ses coins pour changer sa taille ; Alt et glisser décale l'attache.",
    en: "Click the image to place a point, drag it into position, its corners to resize it; Alt and drag moves the attach point.",
  },
  addPoint: { fr: "Ajouter un point", en: "Add a point" },
  removePoint: { fr: "Retirer le point {point}", en: "Remove point {point}" },
  analyzeStop: { fr: "Arrêter", en: "Stop" },
  analyzeBackOne: { fr: "Suivre une image en arrière", en: "Track one frame backward" },
  analyzeBack: { fr: "Suivre en arrière", en: "Track backward" },
  analyzeForward: { fr: "Suivre en avant", en: "Track forward" },
  analyzeForwardOne: { fr: "Suivre une image en avant", en: "Track one frame forward" },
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
  fieldThreshold: { fr: "Seuil", en: "Threshold" },
  fieldBelow: { fr: "Sous le seuil", en: "Below the threshold" },
  belowStop: { fr: "S'arrêter", en: "Stop" },
  belowContinue: { fr: "Continuer", en: "Continue" },
  belowExtrapolate: { fr: "Prolonger le mouvement", en: "Extrapolate the motion" },
  belowAdapt: { fr: "Adapter le motif", en: "Adapt the pattern" },
  outStabilize: { fr: "Ce clip, stabilisé", en: "This clip, stabilized" },
  outTransform: { fr: "Un autre clip", en: "Another clip" },
  outRaw: { fr: "Un nul par point", en: "One null per point" },
  outCorners: { fr: "Les coins d'un clip", en: "The corners of a clip" },
  tipCorners: {
    fr: "Points 1 à 4 : haut gauche, haut droite, bas gauche, bas droite (le 4e se déduit avec 3 points)",
    en: "Points 1 to 4: top left, top right, bottom left, bottom right (3 points infer the 4th)",
  },
  fieldTarget: { fr: "Cible", en: "Target" },
  noTargets: { fr: "Aucun clip au même moment", en: "No clip at the same time" },
  fieldAxes: { fr: "X/Y", en: "X/Y" },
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
    fr: "Surface perdue à {at} s : « Retrouver la surface » la cherche plus loin, ou corrige-la à la main.",
    en: "Surface lost at {at} s: “Find the surface again” looks further on, or fix it by hand.",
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
    fr: "Pas encore analysée",
    en: "Not analysed yet",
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

  // Surface : modèle, recherche, zones exclues, perte (2.2).
  tipSurfaceMotion: {
    fr: "Ce que la surface peut faire d'une image à l'autre : un modèle plus simple tient mieux une surface peu texturée ou en partie cachée",
    en: "What the surface may do from one frame to the next: a simpler model holds better on a surface with little texture or partly hidden",
  },
  tipSurfaceSearch: {
    fr: "Jusqu'où chercher un grand mouvement d'une image à l'autre, en part du plus grand côté de l'image",
    en: "How far to look for a large move from one frame to the next, as a share of the image's longest side",
  },
  modeExclude: { fr: "Exclure une zone de la surface", en: "Exclude an area of the surface" },
  fieldExclude: { fr: "Zones exclues", en: "Excluded areas" },
  excludeNone: { fr: "Aucune", en: "None" },
  excludeCount: { fr: "{count}", en: "{count}" },
  excludeZone: { fr: "Zone exclue {n}", en: "Excluded area {n}" },
  excludeRemove: { fr: "Retirer la zone", en: "Remove the area" },
  excludeDraw: { fr: "Dessiner une zone", en: "Draw an area" },
  tipExclude: {
    fr: "Ce que le suivi ne regarde pas dans la surface (l'image d'un écran, un reflet). Clique les sommets dans la surface, puis le premier pour fermer",
    en: "What the tracking ignores inside the surface (a screen's picture, a reflection). Click the corners inside the surface, then the first one to close",
  },
  excludeFull: { fr: "{max} zones au plus.", en: "{max} areas at most." },
  fieldFrame: { fr: "Image", en: "Frame" },
  frameSet: { fr: "Posée", en: "Set" },
  frameTracked: { fr: "Suivie, {c} %", en: "Tracked, {c} %" },
  frameCarried: { fr: "Portée par la prédiction", en: "Carried by the prediction" },
  frameNone: { fr: "Pas suivie", en: "Not tracked" },
  stateCarried: {
    fr: "{count} images portées par la prédiction",
    en: "{count} frames carried by the prediction",
  },
  surfaceRecover: { fr: "Retrouver la surface", en: "Find the surface again" },
  tipRecover: {
    fr: "Cherche la surface dans les 4 secondes après la dernière image sûre, puis reprend le suivi de là",
    en: "Looks for the surface in the 4 seconds after the last sure frame, then tracks on from there",
  },
  recoverUnsupported: {
    fr: "Retrouver la surface demande Bobine 0.6.6 ou plus, qui télécharge les fichiers de l'IA.",
    en: "Finding the surface again needs Bobine 0.6.6 or later, which downloads the AI files.",
  },
  recoverNotFound: {
    fr: "Surface introuvable dans les {seconds} secondes suivantes : pose-la à la main là où elle revient.",
    en: "Surface not found in the next {seconds} seconds: set it by hand where it comes back.",
  },

  // Masque par IA (2.2).
  methodAi: { fr: "IA (contour de l'objet)", en: "AI (object outline)" },
  tipMethodAiUnsupported: {
    fr: "Demande Bobine 0.6.6 ou plus : c'est Bobine qui télécharge les fichiers de l'IA",
    en: "Needs Bobine 0.6.6 or later: Bobine downloads the AI files",
  },
  fieldVertices: { fr: "Sommets", en: "Vertices" },
  tipVertices: {
    fr: "Points du tracé redessiné à chaque image : 32 suivent un corps, 64 les détails",
    en: "Points of the outline redrawn on each frame: 32 follow a body, 64 the details",
  },
  fieldAiFiles: { fr: "Fichiers", en: "Files" },
  tipAiFiles: {
    fr: "Modèle EdgeTAM et moteur ONNX Runtime : téléchargés une fois par Bobine, gardés sur cet ordinateur, rien n'est envoyé",
    en: "EdgeTAM model and ONNX Runtime engine: downloaded once by Bobine, kept on this computer, nothing is sent",
  },
  aiFilesReady: { fr: "Sur cet ordinateur", en: "On this computer" },
  aiFilesMissing: { fr: "{size} à télécharger", en: "{size} to download" },
  aiFilesDownloading: { fr: "Téléchargement, {percent} %", en: "Downloading, {percent} %" },
  aiFilesFailed: { fr: "Interrompu, {size} restants", en: "Stopped, {size} left" },
  aiFilesUnsupported: { fr: "Bobine 0.6.6 ou plus", en: "Bobine 0.6.6 or later" },
  aiDownload: { fr: "Télécharger", en: "Download" },
  aiDownloadAgain: { fr: "Reprendre", en: "Resume" },
  aiLast: { fr: "{frames} images, {lost} perdues", en: "{frames} frames, {lost} lost" },
  fieldAiLast: { fr: "Dernier suivi", en: "Last run" },
  aiRun: { fr: "Suivre le contour", en: "Track the outline" },
  tipAiRun: {
    fr: "Redessine le contour de l'objet à chaque image, de l'image affichée à la fin du clip, puis propose les images clés du masque",
    en: "Redraws the object's outline on each frame, from the shown frame to the end of the clip, then offers the mask keyframes",
  },

  // Accueil, aide et état vide (2.3).
  layersEmpty: {
    fr: "Pose un point ({point}) ou tire une surface ({surface}) sur l'image, puis suis avec {track}.",
    en: "Place a point ({point}) or drag a surface ({surface}) on the image, then track with {track}.",
  },
  helpOpen: { fr: "Aide", en: "Help" },
  helpTitle: { fr: "Aide de Trackine", en: "Trackine help" },
  helpClose: { fr: "Fermer l'aide", en: "Close help" },
  helpGuide: { fr: "Revoir l'accueil", en: "Replay the intro" },
  helpMethod: { fr: "Méthode", en: "Method" },
  helpTools: { fr: "Outils", en: "Tools" },
  helpKeys: { fr: "Raccourcis", en: "Shortcuts" },
  helpGestures: { fr: "À la souris", en: "With the mouse" },
  helpDocs: { fr: "Documentation", en: "Documentation" },
  helpDocsText: {
    fr: "Chaque réglage est détaillé dans le README du dépôt :",
    en: "Every setting is described in the repository README:",
  },
  helpWhen: { fr: "Quand", en: "When" },
  helpHow: { fr: "Comment", en: "How" },
  helpCareful: { fr: "Attention", en: "Watch out" },
  methodPlace: { fr: "Poser", en: "Place" },
  methodTrack: { fr: "Suivre", en: "Track" },
  methodCheck: { fr: "Vérifier et appliquer", en: "Check and apply" },
  methodPlaceText: {
    fr: "Un point sur un détail net, une surface sur un plan, ou un masque du clip.",
    en: "A point on a sharp detail, a surface on a flat plane, or a mask of the clip.",
  },
  methodTrackText: {
    fr: "{track} suit jusqu'au bout du clip, {back} en arrière, {one} une seule image.",
    en: "{track} tracks to the end of the clip, {back} backward, {one} a single frame.",
  },
  methodCheckText: {
    fr: "Regarde la confiance dans la barre de temps, recale à la main ce qui glisse, puis Appliquer.",
    en: "Read the confidence in the timebar, fix by hand what slips, then Apply.",
  },
  keyStepTen: { fr: "Dix images en arrière, en avant", en: "Ten frames back, forward" },
  keyFrames: { fr: "Image précédente, suivante", en: "Previous, next frame" },
  keyFit: { fr: "Toute l'image dans la vue", en: "Whole image in view" },
  keyRemove: { fr: "Retirer ce qui est choisi", en: "Remove the selection" },
  keyUndo: { fr: "Annuler", en: "Undo" },
  keyRedo: { fr: "Refaire", en: "Redo" },
  keyHelp: { fr: "Ouvrir ou fermer l'aide", en: "Open or close help" },
  keyClose: {
    fr: "Abandonner ce qui est en cours, puis fermer l'espace",
    en: "Abandon what is in progress, then close the workspace",
  },
  keySpace: { fr: "Espace tenue", en: "Hold Space" },
  keyWheel: { fr: "Molette", en: "Wheel" },
  keyMiddle: { fr: "Bouton du milieu", en: "Middle button" },
  gestureZoom: { fr: "Zoomer sous le pointeur", en: "Zoom under the pointer" },
  keyShift: { fr: "Maj", en: "Shift" },
  keyEscape: { fr: "Échap", en: "Esc" },
  keyDelete: { fr: "Suppr", en: "Delete" },
  keyOr: { fr: "ou", en: "or" },
  toolPoints: { fr: "Points", en: "Points" },
  toolPointsWhen: {
    fr: "Un détail net qui bouge : un coin, une vis, un œil.",
    en: "A sharp detail that moves: a corner, a screw, an eye.",
  },
  toolPointsHow: {
    fr: "{point}, clic sur le détail (4 points au plus), puis {track}. Deux points donnent aussi la rotation et l'échelle.",
    en: "{point}, click the detail (4 points at most), then {track}. Two points also give rotation and scale.",
  },
  toolPointsCareful: {
    fr: "Un motif uni ou répété glisse. Une zone de recherche plus grande suit un mouvement rapide, mais calcule plus longtemps.",
    en: "A plain or repeated pattern slips. A larger search area follows fast motion, but takes longer.",
  },
  toolSurface: { fr: "Surface", en: "Surface" },
  toolSurfaceWhen: {
    fr: "Un plan qui recevra une image : écran, affiche, mur.",
    en: "A plane that will receive a picture: screen, poster, wall.",
  },
  toolSurfaceHow: {
    fr: "{surface}, tire un rectangle, place ses coins sur la surface, puis {track}. {exclude} exclut ce qui passe devant (une main, un reflet).",
    en: "{surface}, drag a rectangle, set its corners on the surface, then {track}. {exclude} excludes what passes in front (a hand, a reflection).",
  },
  toolSurfaceCareful: {
    fr: "Surface plane seulement : un visage ou un tissu ne suit pas. Si le suivi s'arrête, « Retrouver la surface » la cherche dans les 4 s suivantes.",
    en: "Flat surfaces only: a face or fabric will not track. If tracking stops, “Find the surface again” looks for it in the next 4 s.",
  },
  toolMask: { fr: "Masque", en: "Mask" },
  toolMaskWhen: {
    fr: "Un masque du clip doit suivre ce qu'il entoure.",
    en: "A mask of the clip must follow what it surrounds.",
  },
  toolMaskHow: {
    fr: "Dessine le masque dans Bobine, ajoute son calque par « + », choisis le modèle dans Suivi, puis {track}.",
    en: "Draw the mask in Bobine, add its layer with “+”, pick the model in Track, then {track}.",
  },
  toolMaskCareful: {
    fr: "Un modèle géométrique déplace le tracé sans changer sa forme. Pour un contour qui se déforme, prends l'IA.",
    en: "A geometric model moves the outline without changing its shape. For an outline that deforms, use AI.",
  },
  toolAi: { fr: "Masque par IA", en: "AI mask" },
  toolAiWhen: {
    fr: "Un objet dont le contour change : une personne, un animal.",
    en: "An object whose outline changes: a person, an animal.",
  },
  toolAiHow: {
    fr: "Dans le calque du masque, modèle « IA (contour de l'objet) », Télécharger, puis Suivre le contour.",
    en: "In the mask layer, model “AI (object outline)”, Download, then Track the outline.",
  },
  toolAiCareful: {
    fr: "64 Mo à télécharger la première fois, puis environ 0,6 s par image (Mac M1 Pro) : une minute pour 4 s à 25 images par seconde.",
    en: "64 MB to download the first time, then about 0.6 s per frame (M1 Pro Mac): one minute for 4 s at 25 frames per second.",
  },
  toolCamera: { fr: "Caméra", en: "Camera" },
  toolCameraWhen: {
    fr: "Poser un objet dans le décor quand la caméra bouge librement.",
    en: "Set an object into the scene when the camera moves freely.",
  },
  toolCameraHow: {
    fr: "Ajoute le calque Caméra et lance {track} : tout le clip s'analyse d'un coup. Choisis ensuite des points du décor dans Ajuster, puis un nul par point ou un clip sur un plan.",
    en: "Add the Camera layer and press {track}: the whole clip is analysed at once. Then pick scene points in Adjust, and a null per point or a clip on a plane.",
  },
  toolCameraCareful: {
    fr: "Il faut un décor fixe et texturé. Une caméra sur pied ne donne que la rotation : des nuls, pas de plan.",
    en: "It needs a still, textured scene. A camera on a tripod only gives rotation: nulls, no plane.",
  },
  toolStabilize: { fr: "Stabiliser", en: "Stabilize" },
  toolStabilizeWhen: { fr: "Un plan qui tremble.", en: "A shaky shot." },
  toolStabilizeHow: {
    fr: "Calque Stabilisation, préréglage dans Suivi, puis {track} analyse tout le clip. Entoure au lasso les points d'un objet qui passe pour les retirer.",
    en: "Stabilization layer, preset in Track, then {track} analyses the whole clip. Lasso the points of a passing object to remove them.",
  },
  toolStabilizeCareful: {
    fr: "L'image est agrandie pour cacher les bords. Perspective, déformation locale et bords synthétisés sortent en rendu, plus long que des images clés.",
    en: "The image is enlarged to hide the edges. Perspective, local warp and synthesized edges come out as a render, slower than keyframes.",
  },
  guideLabel: { fr: "Accueil de Trackine", en: "Trackine intro" },
  guideStep: { fr: "{n} sur {total}", en: "{n} of {total}" },
  guideSkip: { fr: "Passer", en: "Skip" },
  guidePrev: { fr: "Précédent", en: "Back" },
  guideNext: { fr: "Suivant", en: "Next" },
  guideDone: { fr: "Terminer", en: "Done" },
  guideLayersTitle: { fr: "Un calque par suivi", en: "One layer per track" },
  guideLayersText: {
    fr: "Points, surface, masque, caméra ou stabilisation : chaque suivi du clip a son calque. Celui que tu choisis porte les réglages et se trace sur l'image.",
    en: "Points, surface, mask, camera or stabilization: each track of the clip has its layer. The one you pick carries the settings and is drawn on the image.",
  },
  guideStageTitle: { fr: "Poser sur l'image", en: "Place on the image" },
  guideStageText: {
    fr: "Avec {point}, un clic pose un point sur un détail net ; avec {surface}, un glissé tire une surface plane. Molette pour zoomer, Espace tenue pour déplacer l'image.",
    en: "With {point}, a click places a point on a sharp detail; with {surface}, a drag draws a flat surface. Wheel to zoom, hold Space to move the image.",
  },
  guideBarTitle: { fr: "Suivre", en: "Track" },
  guideBarText: {
    fr: "{track} suit jusqu'au bout du clip, {back} en arrière, {one} une seule image. Le calcul en cours s'affiche à droite et s'arrête avec le carré.",
    en: "{track} tracks to the end of the clip, {back} backward, {one} a single frame. The running job shows on the right and stops with the square.",
  },
  guideTimeTitle: { fr: "Vérifier", en: "Check" },
  guideTimeText: {
    fr: "La ligne du calque montre les images suivies, la courbe dessous leur confiance. Là où elle passe sous le seuil, recale le point à la main : le suivi repart de cette image.",
    en: "The layer's line shows the tracked frames, the curve below their confidence. Where it drops under the threshold, move the point by hand: tracking restarts from that frame.",
  },
  guideDockTitle: { fr: "Régler et appliquer", en: "Adjust and apply" },
  guideDockText: {
    fr: "Suivi, Ajuster et Sortie règlent le calque choisi. Appliquer envoie le résultat à Bobine en images clés ordinaires, qu'un {undo} retire.",
    en: "Track, Adjust and Output set up the chosen layer. Apply sends the result to Bobine as ordinary keyframes, which {undo} removes.",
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

/** Taille lisible d'un téléchargement : « 64 Mo », « 850 Ko ». */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e6)
    return `${formatNumber(bytes / 1e6, bytes >= 1e7 ? 0 : 1)} ${french ? "Mo" : "MB"}`;
  return `${Math.max(1, Math.round(bytes / 1e3))} ${french ? "Ko" : "KB"}`;
}
