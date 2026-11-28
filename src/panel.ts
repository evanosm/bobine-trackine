// Panneau de Trackine : point d'entrée. La coquille (`panel/shell.ts`) montre le clip sélectionné,
// l'outil choisi et la carte « En cours » ; chaque outil vit dans son module de `src/panel/`.
// Un nouvel outil s'ajoute en une ligne dans la liste ci-dessous (voir le README).

import { cameraTool } from "./panel/camera";
import { followTool } from "./panel/follow";
import { maskTool } from "./panel/mask";
import { pointsTool } from "./panel/points";
import { start } from "./panel/shell";
import { stabilizeTool } from "./panel/stabilize";
import { surfaceTool } from "./panel/surface";

void start([stabilizeTool, followTool, pointsTool, maskTool, surfaceTool, cameraTool]);
