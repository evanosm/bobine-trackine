// Logique de Trackine : tourne dans l'iframe isolée du plugin. Bobine décode les images
// (`media.frames`), le programme natif calcule (`native.call`), le plugin propose des images clés
// (`project.propose`) que l'utilisateur applique ou annule.
// Les calculs partent des commandes (réglages de « Mes extensions ») ou de l'espace Trackine
// (messages pour le clip qu'il montre) : c'est toujours la logique qui calcule, l'espace peut se
// fermer. « Suivre », « Suivre le masque » et « Suivre la caméra » ouvrent l'espace (`workspace.ts`).
// Un outil = un fichier de `src/tools/` avec sa fonction `register…` : un nouvel outil s'ajoute ici
// d'une ligne (voir « Comment c'est fait » dans le README).

import { registerMaskAi } from "./ml/run";
import { cameraClear, cameraSummary, registerCamera } from "./tools/camera";
import { registerFollow } from "./tools/follow";
import { registerHistory } from "./tools/history";
import { registerJob } from "./tools/job";
import { maskClear, maskSummary, registerMask } from "./tools/mask";
import { pointsClear, pointsSummary, registerPoints } from "./tools/points";
import { registerRunMessage } from "./tools/proposal";
import { registerStabilize } from "./tools/stabilize";
import { registerSurface, surfaceClear, surfaceSummary } from "./tools/surface";
import { registerWorkspace } from "./tools/workspace";

// L'annulation d'abord : elle note l'étape avant que les outils ne lisent le message.
registerHistory();
registerJob();
registerRunMessage();
registerWorkspace([pointsSummary, maskSummary, surfaceSummary, cameraSummary], {
  track: (ctx, clip) => pointsClear(ctx, clip),
  surface: (ctx, clip) => surfaceClear(ctx, clip),
  camera: (ctx, clip) => cameraClear(ctx, clip),
  mask: (ctx, clip, mask) => (mask ? maskClear(ctx, clip, mask) : Promise.resolve()),
});
registerStabilize();
registerFollow();
registerPoints();
registerMask();
registerSurface();
registerCamera();
// IA locale (docs/ia.md) : « Masque (IA) », piloté par messages depuis l'espace de suivi.
registerMaskAi();
