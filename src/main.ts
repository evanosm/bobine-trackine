// Logique de Trackine : tourne dans l'iframe isolée du plugin. Bobine décode les images
// (`media.frames`), le programme natif calcule (`native.call`), le plugin propose des images clés
// (`project.propose`) que l'utilisateur applique ou annule.
// Les calculs partent des commandes (réglages de « Mes extensions ») ou du panneau (message `run`
// pour le clip qu'il montre) : c'est toujours la logique qui calcule, le panneau peut se fermer.
// Un outil = un fichier de `src/tools/` avec sa fonction `register…` : un nouvel outil s'ajoute ici
// d'une ligne (voir « Comment c'est fait » dans le README).

import { registerCamera } from "./tools/camera";
import { registerFollow } from "./tools/follow";
import { registerJob } from "./tools/job";
import { registerMask } from "./tools/mask";
import { registerPoints } from "./tools/points";
import { registerRunMessage } from "./tools/proposal";
import { registerStabilize } from "./tools/stabilize";
import { registerSurface } from "./tools/surface";

registerJob();
registerRunMessage();
registerStabilize();
registerFollow();
registerPoints();
registerMask();
registerSurface();
registerCamera();
