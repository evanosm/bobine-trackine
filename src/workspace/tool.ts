// Ce qu'un outil de l'espace de suivi fournit à la coquille (`shell.ts`). Un outil = un fichier de
// `src/workspace/` qui exporte un `PanelTool` ; la liste des outils est dans `src/panel.ts`.
// La coquille tient l'image (zoom, déplacement, loupe), la barre de temps, le clavier et la colonne
// des réglages ; l'outil dessine par-dessus l'image, réagit au pointeur et pose ses champs.
import type { Project } from "@bobine/plugin-sdk";
import type { TextKey } from "../i18n";
import type { Action } from "../options";
import type { View } from "../panelGeometry";
import type { Direction } from "../trackMessages";
import type { Focus } from "../workspaceMessages";

/** Ce que l'outil montre sur la barre de temps (instants du média, confiance de 0 à 1). */
export type Timeline = {
  /** Courbes de confiance ; `strong` = celle du point choisi (dessinée par-dessus, en accent). */
  curves: { samples: { t: number; c: number }[]; strong: boolean }[];
  /** Seuil de confiance tracé en pointillés. */
  threshold?: number;
  /** Instants analysés (les plages suivies en sont tirées). */
  tracked: number[];
  /** Instants douteux (marqués sous la barre). */
  doubtful: number[];
  /** Instants posés ou corrigés à la main (marqués au-dessus). */
  keys: number[];
};

export interface PanelTool {
  /** Action de l'outil (celle du manifeste, de la carte « En cours » et du message `run`). */
  id: Action;
  /** Nom court dans la liste des outils, et ce que l'outil fait, en une ligne. */
  short: TextKey;
  line: TextKey;
  /** L'outil se choisit dans la liste pour un clip vidéo (« Accrocher » vient seul avec un texte). */
  choice?: boolean;
  /** L'outil a des préréglages (`PRESETS[id]`) : la coquille montre le champ « Préréglage ». */
  presets?: boolean;
  /** Une fois : textes fixes, listes, écouteurs de ses champs et du pointeur sur l'image. */
  setup(): void;
  /** Les capacités de Bobine sont connues (`state.canNull`). */
  ready?(): void;
  /** Un projet vient d'être lu (avant le premier dessin). */
  projectLoaded?(project: Project | null): Promise<void> | void;
  /** Un autre clip est montré : l'état propre à l'ancien clip est à jeter. */
  clipChanged?(): void;
  /** L'utilisateur vient de choisir cet outil dans la liste. */
  chosen?(): void;
  /** L'espace s'ouvre sur cet outil (commande, lanceur) : un masque précis, par exemple. */
  focus?(focus: Focus): void;
  /** Pose les champs et le bouton principal pour l'outil actif (cible dans `state.target`). */
  draw(): void;
  /** Dessine par-dessus l'image du clip (`view` : placement de la source dans le canvas). */
  drawFrame?(ctx: CanvasRenderingContext2D, view: View, accent: string, ratio: number): void;
  /** Ce que la barre de temps montre pour cet outil. */
  timeline?(): Timeline | null;
  /** Analyse depuis l'image affichée (les quatre boutons de la barre de temps). */
  analyze?(direction: Direction, steps: number | null): void;
  canAnalyze?(): boolean;
  /** Un point, un coin ou un tracé est en train d'être glissé : la coquille montre la loupe. */
  dragging?(): boolean;
  /** Touche Suppr : retire ce qui est choisi (un point, des points du lasso). */
  removeSelected?(): void;
  /**
   * Touche Échap : abandonne ce qui est en cours (glissé, lasso, points choisis) ; vrai s'il y avait
   * quelque chose. Sinon, Échap ferme l'espace.
   */
  cancel?(): boolean;
  /** Le bouton principal est pressé (cible présente, pas de calcul en cours). */
  run(): void;
  /** Message de la logique ; vrai si l'outil l'a traité. */
  onMessage?(data: unknown): boolean;
}
