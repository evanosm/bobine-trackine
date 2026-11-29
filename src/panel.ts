// Panneaux de Trackine : point d'entrée commun. Bobine charge la même page pour chaque panneau du
// manifeste et dit lequel dans l'adresse (`#panel=<id>`) :
// - `workspace` (sur la scène) : l'espace de suivi, la coquille `workspace/shell.ts` et un module
//   par outil dans `src/workspace/` ; un nouvel outil s'ajoute en une ligne ci-dessous ;
// - `trackine` (bibliothèque) : le lanceur (`launcher.ts`), qui ouvre l'espace.

import { startLauncher } from "./launcher";
import { cameraTool } from "./workspace/camera";
import { followTool } from "./workspace/follow";
import { maskTool } from "./workspace/mask";
import { pointsTool } from "./workspace/points";
import { start } from "./workspace/shell";
import { stabilizeTool } from "./workspace/stabilize";
import { surfaceTool } from "./workspace/surface";
import { WORKSPACE } from "./workspaceMessages";

const panel = new URLSearchParams(window.location.hash.slice(1)).get("panel");
if (panel === WORKSPACE) {
  void start([pointsTool, maskTool, surfaceTool, cameraTool, stabilizeTool, followTool]);
} else {
  void startLauncher();
}
