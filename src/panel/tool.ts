// Ce qu'un outil du panneau fournit à la coquille (`shell.ts`). Un outil = un fichier de
// `src/panel/` qui exporte un `PanelTool` ; la liste des outils est dans `src/panel.ts`.
import type { Project } from "@bobine/plugin-sdk";
import type { TextKey } from "../i18n";
import type { Action } from "../options";
import type { View } from "../panelGeometry";

export interface PanelTool {
  /** Action de l'outil (celle du manifeste, de la carte « En cours » et du message `run`). */
  id: Action;
  /** Libellé dans le champ « Outil » : présent, l'outil se choisit pour un clip vidéo. */
  choice?: TextKey;
  /** Titre du calcul dans la carte « En cours ». */
  jobTitle: TextKey;
  /** L'outil a des préréglages (`PRESETS[id]`) : la coquille montre le champ « Préréglage ». */
  presets?: boolean;
  /** Une fois : textes fixes, listes, écouteurs de ses champs. */
  setup(): void;
  /** Les capacités de Bobine sont connues (`state.canNull`). */
  ready?(): void;
  /** Un projet vient d'être lu (avant le premier dessin). */
  projectLoaded?(project: Project | null): Promise<void> | void;
  /** Un autre clip est montré : l'état propre à l'ancien clip est à jeter. */
  clipChanged?(): void;
  /** L'utilisateur vient de choisir cet outil dans le champ « Outil ». */
  chosen?(): void;
  /** Pose les champs et le bouton principal pour l'outil actif (cible dans `state.target`). */
  draw(): void;
  /** Dessine par-dessus l'image du clip. */
  drawFrame?(ctx: CanvasRenderingContext2D, view: View, accent: string, ratio: number): void;
  /** Redessine ce qui a sa propre taille ou ses couleurs (panneau redimensionné, thème changé). */
  repaint?(): void;
  /** Le bouton principal est pressé (cible présente, pas de calcul en cours). */
  run(): void;
  /** Message de la logique ; vrai si l'outil l'a traité. */
  onMessage?(data: unknown): boolean;
}
