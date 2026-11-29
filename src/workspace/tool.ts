// Ce qu'un outil de Trackine fournit à la coquille (`shell.ts`). Un outil = un fichier de
// `src/workspace/` qui exporte un `PanelTool` ; la liste des outils est dans `src/panel.ts`.
// La coquille tient l'image (zoom, déplacement, loupe), la barre de temps, le clavier, les calques
// et les onglets de paramètres ; l'outil dessine par-dessus l'image, réagit au pointeur et pose ses
// champs (rangés dans les onglets Suivi, Ajuster et Sortie de `panel.html`).
import type { Project } from "@bobine/plugin-sdk";
import type { Action } from "../options";
import type { View } from "../panelGeometry";
import type { Direction } from "../trackMessages";
import type { Focus } from "../workspaceMessages";

/** Ce que l'outil montre sur la barre de temps (instants du média, confiance de 0 à 1). */
export type Timeline = {
  /** Courbes de confiance ; `strong` = celle du point choisi (à la couleur du calque, par-dessus). */
  curves: { samples: { t: number; c: number }[]; strong: boolean }[];
  /** Seuil de confiance tracé en pointillés. */
  threshold?: number;
  /** Instants analysés (les plages suivies en sont tirées). */
  tracked: number[];
  /** Instants douteux (marqués sous la courbe). */
  doubtful: number[];
  /**
   * Instants portés par la prédiction (surface cachée, aucune mesure) : sur la ligne du calque en
   * trait creux, pas en plein. Ils restent dans `tracked`.
   */
  carried?: number[];
  /** Instants posés ou corrigés à la main (losanges sur la ligne du calque). */
  keys: number[];
};

export interface PanelTool {
  /** Action de l'outil (celle du manifeste, du calcul en cours et du message `run`). */
  id: Action;
  /** L'outil a des préréglages (`PRESETS[id]`) : la coquille remplit son champ « Préréglage ». */
  presets?: boolean;
  /**
   * Le suivi part d'un coup jusqu'au bout du clip, sans étape d'annulation (caméra, stabilisation,
   * masque par IA) : seul « en avant » sert. Une fonction quand cela dépend d'un réglage.
   */
  wholeClip?: boolean | (() => boolean);
  /** Une fois : textes fixes, listes, écouteurs de ses champs et du pointeur sur l'image. */
  setup(): void;
  /** Les capacités de Bobine sont connues (`state.canNull`). */
  ready?(): void;
  /** Un projet vient d'être lu (avant le premier dessin). */
  projectLoaded?(project: Project | null): Promise<void> | void;
  /** Un autre clip est montré : l'état propre à l'ancien clip est à jeter. */
  clipChanged?(): void;
  /** L'utilisateur vient de choisir le calque de cet outil. */
  chosen?(): void;
  /** L'espace s'ouvre sur cet outil (commande, calque choisi) : un masque précis, par exemple. */
  focus?(focus: Focus): void;
  /** Lignes sous le calque de l'outil quand il est choisi (zones exclues de la surface). */
  subLayers?(): SubLayer[];
  /** Id du calque montré (`layerId`), s'il dépend de l'outil (un masque précis) ; `null` : aucun. */
  layer?(): string | null;
  /** Pose les champs et le bouton principal pour l'outil actif (cible dans `state.target`). */
  draw(): void;
  /**
   * Dessine par-dessus l'image du clip (`view` : placement de la source dans le canvas) à la
   * couleur du calque, en traits de 1 px.
   */
  drawFrame?(ctx: CanvasRenderingContext2D, view: View, color: string, ratio: number): void;
  /** Ce que la barre de temps montre pour cet outil. */
  timeline?(): Timeline | null;
  /** Suit depuis l'image affichée (boutons de la barre d'outils, T et G). */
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

/** Une ligne sous le calque choisi, tenue par son outil (une zone exclue de la surface). */
export type SubLayer = {
  id: string;
  name: string;
  selected: boolean;
  select(): void;
  remove(): void;
};
