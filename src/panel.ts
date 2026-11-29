// Panneau de Trackine (`workspace`, sur la scène de Bobine, seule entrée de la bibliothèque) : la
// coquille `workspace/shell.ts` et un module par outil dans `src/workspace/` ; un nouvel outil
// s'ajoute en une ligne ci-dessous.

import { cameraTool } from "./workspace/camera";
import { followTool } from "./workspace/follow";
import { maskTool } from "./workspace/mask";
import { pointsTool } from "./workspace/points";
import { start } from "./workspace/shell";
import { stabilizeTool } from "./workspace/stabilize";
import { surfaceTool } from "./workspace/surface";

void start([pointsTool, surfaceTool, maskTool, cameraTool, stabilizeTool, followTool]);
