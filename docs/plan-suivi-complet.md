# Trackine 2 : le système de suivi complet

Date : 2026-11-28. Statut : **tranché** (§7) ; T1 fait sur la branche `feat/t1-points` (§10).
Demande de l'utilisateur du même jour : « Trackine, pas juste un stabilisateur : rétro-ingénierie du système d'After
Effects pour le reprendre dans Trackine. »

Ce qu'on reprend : la **fonction** (outils, types de suivi, réglages et leur sens, flux de travail), décrite par la
documentation publique d'Adobe et le comportement observé. Ce qu'on ne reprend pas : code, noms de marque (« Warp
Stabilizer », « Mocha »), icônes, disposition de leurs panneaux. Les algorithmes viennent de publications ou du moteur
déjà écrit (`worker/src`).

## 1. Le système d'After Effects, démonté

After Effects a cinq outils de suivi. Ils partagent une idée : **analyser** (calcul long, une fois), puis **appliquer**
le résultat à une cible (calque, effet, masque), et pouvoir corriger à la main puis relancer depuis l'image corrigée.

### 1.1 Suiveur de points (Track Motion, Stabilize Motion)

Un **point de suivi** = trois éléments dessinés sur l'image :

| Élément                           | Rôle                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| Zone de motif (feature region)    | Le carré dont on cherche la ressemblance d'image en image                                |
| Zone de recherche (search region) | Où chercher le motif dans l'image suivante ; plus grande = mouvements rapides, plus lent |
| Point d'attache (attach point)    | Où la cible est posée ; peut être décalé du motif (suivre un coin, poser à côté)         |

Types de suivi, selon le nombre de points :

| Type                 | Points                                | Résultat                                                                           |
| -------------------- | ------------------------------------- | ---------------------------------------------------------------------------------- |
| Stabiliser           | 1 (position), 2 (+ rotation, échelle) | Mouvement INVERSE posé sur le calque lui-même (ancre, position, rotation, échelle) |
| Transformer          | 1 ou 2                                | Mouvement posé sur un AUTRE calque (position, rotation, échelle)                   |
| Coins parallèles     | 3                                     | Effet Corner Pin, 4e coin déduit (parallélogramme : affine)                        |
| Coins en perspective | 4                                     | Effet Corner Pin (homographie)                                                     |
| Brut                 | 1 à 4                                 | Données seules, reprises par expression                                            |

Options du suivi :

- canal comparé : RVB, luminance, saturation ;
- traitement avant comparaison : flou de N px (grain) ou accentuation (motif peu contrasté) ;
- position sous-pixel ;
- adapter le motif à chaque image (dérive possible, mais suit les objets qui changent d'aspect) ;
- **si la confiance tombe sous X %** : continuer, s'arrêter, extrapoler le mouvement, adapter le motif ;
- analyser : une image en arrière, en arrière, en avant, une image en avant ; réinitialiser ;
- appliquer : X et Y, X seul, Y seul.

Données écrites sur le calque suivi, une image clé par image : centre du motif, confiance, point d'attache, décalage
du point d'attache. La correction se fait en déplaçant le point à une image puis en relançant l'analyse depuis là :
la suite est recalculée, l'amont garde ses images clés.

Algorithme d'AE : comparaison du motif dans la zone de recherche (corrélation), affinée au sous-pixel, et score de
confiance = qualité de la meilleure correspondance.

### 1.2 Stabilisateur par déformation (Warp Stabilizer)

Deux temps, analyse en tâche de fond puis stabilisation, recalculée sans réanalyse quand un réglage change.

| Réglage                                         | Valeurs                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Résultat                                        | Mouvement lissé, aucun mouvement (pied)                                                                                                                                                                                                                                                        |
| Lissage                                         | % (défaut 50)                                                                                                                                                                                                                                                                                  |
| Méthode                                         | Position ; position, échelle, rotation ; perspective ; **déformation par sous-espaces** (défaut : maillage qui déforme localement)                                                                                                                                                             |
| Garder l'échelle                                | Ne pas corriger les zooms avant/arrière                                                                                                                                                                                                                                                        |
| Cadrage                                         | Stabiliser seulement (bords visibles) ; recadrer ; recadrer et agrandir automatiquement (défaut) ; **synthétiser les bords** (pris dans les images voisines)                                                                                                                                   |
| Agrandissement auto max, agrandissement en plus | %                                                                                                                                                                                                                                                                                              |
| Avancé                                          | analyse détaillée (plus de points), ondulation de l'obturateur roulant (auto, renforcée), recadrer moins / lisser plus, plage des images pour synthétiser, adoucir le raccord des bords synthétisés, afficher les points de suivi (on en sélectionne et supprime, la stabilisation les ignore) |

### 1.3 Suivi de masque

Un masque se déplace avec ce qu'il entoure. Méthodes : position ; position et rotation ; position, échelle et
rotation ; position, échelle, rotation et inclinaison (affine) ; perspective (homographie) ; visage (contour) ; visage
(points détaillés : yeux, nez, bouche). Résultat : images clés du tracé du masque.

### 1.4 Suivi plan (Mocha AE, outil tiers fourni)

Suit une **surface** (une zone dessinée, pas un motif carré) et en donne l'homographie à chaque image. Bien plus
solide que 4 points pour remplacer un écran, une affiche, un panneau. Sorties : Corner Pin, suivi de masque, données.

### 1.5 Suiveur de caméra 3D

Résout la caméra (points 3D, focale), crée caméra, nuls, textes ou solides posés sur un plan du décor. **Hors champ** :
Bobine reste en 2D (décision V7, caméra 2D en 0.6-C).

Le reste (Roto Brush, remplissage d'après le contenu) n'est pas du suivi : un autre plugin un jour, pas Trackine.

## 2. Ce que Trackine 1.1 a déjà

| AE                | Trackine 1.1                                                                                    | Écart                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Suiveur de points | « Accrocher le texte » : une zone = le texte, position (+ taille, rotation)                     | Texte seulement, zone imposée, pas de zone de recherche ni de point d'attache, pas de correction, pas de choix de cible |
| Confiance         | `Reliable / Doubtful / Lost`, arrêt quand perdu, la caméra porte une zone cachée 2 s            | Pas de politique au choix (continuer, extrapoler, adapter), confiance non montrée image par image                       |
| Stabilisateur     | Similitude (position, rotation, échelle), lissage gaussien, caméra fixe, recadrage auto ≤ 150 % | Pas de perspective, de maillage, d'obturateur roulant, de bords synthétisés, ni de choix des points                     |
| Coins             | Moteur : `TrackMode::Planar` (homographie) existe dans `region.rs`                              | Rien d'exposé ; Bobine n'a pas d'effet de coins                                                                         |
| Masque            | Rien                                                                                            | Bobine a les masques (0.5, tracé `BezierPath` animé), mais le SDK 0.4.0 ne type pas leurs commandes                     |
| Nuls              | Sortie « Objet nul » (Bobine 0.5)                                                               | Un seul nul ; pas un nul par point (sortie brute)                                                                       |

## 3. Ce que Bobine permet, ce qui manque

Possible sans toucher l'app : images en gris (`media.frames`), programme natif, propositions de commandes, objet nul,
**sortie d'images** (`media.encode`, comme Scaline : un rendu remplace le clip, annulable, l'original reste).

`media.encode` est la clé : tout ce que Bobine ne sait pas dessiner (perspective, maillage, obturateur roulant, bords
synthétisés, coins) peut sortir en plan **rendu** par Trackine. Prix : le résultat n'est plus des images clés
modifiables. On garde donc deux sorties : **images clés** (ce que le modèle de Bobine sait animer) et **rendu**.

| Besoin                                                      | Côté                                                                    | Où le faire                                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Commandes de masques et d'effets dans le SDK                | SDK seul (régénérer `commands.ts` depuis `schema/commands.json` actuel) | `bobine-plugin-sdk` 0.5.0                                                          |
| Effet « coins » (homographie d'un clip) dans le rendu       | App                                                                     | `IDEAS.md`, après la pile d'effets (0.6-F) ; sans lui, coins = sortie rendue       |
| Couleur pour le canal RVB ou saturation                     | App (`media.frames` ne donne que du gris ?)                             | à vérifier ; sinon luminance seule, suffisant au départ                            |
| Garder les données de suivi d'un clip (reprendre, corriger) | Plugin                                                                  | dossier de données du plugin, clé = clip + empreinte du média ; à confirmer (§7)   |
| Poignées sur l'image du viewer                              | App (surcouche de plugin)                                               | pas nécessaire : le panneau dessine déjà l'image et la zone, on y met les poignées |

## 4. Algorithmes

- **Point** : corrélation normalisée (NCC) du motif dans la zone de recherche, sur une pyramide, puis affinage
  sous-pixel (parabole sur le pic, puis quelques itérations Lucas-Kanade de `lk.rs`). Confiance = pic NCC et netteté du
  pic (écart au second pic). Pré-traitement : flou gaussien ou accentuation, avant comparaison. Motif adapté : mélange
  du motif de départ et du dernier retrouvé (limite la dérive), seulement si la confiance reste haute.
- **2 points** : rotation et échelle déduites du segment entre les deux. **3 points** : affine. **4 points** :
  homographie (`geometry.rs` l'a).
- **Surface** : `RegionTracker` en mode `Planar` (points LK dans la zone, RANSAC homographie), complété par un
  recalage direct de toute la zone (inverse compositionnel) quand les points se raréfient.
- **Masque** : la même transformation (similitude, affine ou homographie) appliquée aux sommets et poignées du tracé,
  image par image. Visage : modèle ONNX de repères faciaux (licence des poids à vérifier, brief 14) : plus tard.
- **Stabilisateur** : méthodes position, similitude (actuelle) et perspective sur l'estimateur de `stabilize.rs`.
  Maillage : chemins de caméra par cellule d'une grille, lissés ensemble (« bundled camera paths », Liu et al. 2013),
  plutôt que les sous-espaces d'Adobe (Liu et al. 2011, **vérifier les brevets** avant de livrer l'un ou l'autre).
  Obturateur roulant : homographie par bande horizontale de l'image. Bords synthétisés : images voisines recalées puis
  mélangées dans les zones vides, raccord adouci.

## 5. Lots

Trackine a sa version à lui ; un lot qui demande l'app attend le milestone de Bobine qui l'apporte (ordre strict).

| Lot    | Version   | Contenu                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Demande                                                       |
| ------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **T1** | 1.2       | **Suiveur de points.** Commande « Suivre » sur n'importe quel clip vidéo. Panneau : 1 à 4 points posés sur l'image (motif, recherche, attache, glissés à la souris), analyser en avant, en arrière, image par image, depuis la tête de lecture ; courbe de confiance sous l'image ; correction d'un point à une image puis reprise de l'analyse depuis là. Options : traitement avant comparaison, sous-pixel, adapter le motif, politique sous le seuil (continuer, s'arrêter, extrapoler, adapter). Sorties : stabiliser (inverse sur le clip), transformer (vers un clip choisi, X et Y, X, Y), un nul par point (brut). « Accrocher le texte » devient un préréglage de « Suivre ». | rien                                                          |
| **T2** | 1.3       | **Suivi de masque** : un masque du clip suit ce qu'il entoure, cinq méthodes (position jusqu'à perspective), images clés du tracé.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | SDK 0.5.0 (commandes de masques)                              |
| **T3** | 1.4       | **Stabilisateur complet** : méthodes position, similitude, perspective, maillage ; garder l'échelle ; cadrage en quatre choix ; analyse détaillée ; points de suivi affichés et supprimables ; obturateur roulant. Similitude et position en images clés, le reste en rendu (`media.encode`). Réglages changés sans réanalyse (analyse gardée).                                                                                                                                                                                                                                                                                                                                         | rien (rendu)                                                  |
| **T4** | 1.5       | **Suivi de surface et coins** : dessiner une surface, la suivre (homographie) ; sorties : masque suivi, nul, et coins : rendu d'une image ou d'une vidéo posée sur la surface (remplacer un écran) tant que Bobine n'a pas d'effet de coins, puis images clés de l'effet quand il existe.                                                                                                                                                                                                                                                                                                                                                                                               | effet « coins » dans l'app (IDEAS) pour la version modifiable |
| T5     | plus tard | Visage (contour, repères), bords synthétisés si T3 ne les a pas.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | modèle ONNX et licence                                        |

Hors Trackine : caméra 3D (Bobine reste 2D), rotoscopie, remplissage.

Chaque lot : plans synthétiques à vérité terrain ajoutés au banc (`scripts/quality/`, `worker/examples/quality.rs`),
chiffre avant et après dans `docs/qualite.md` ; repères, pas des seuils (le ressenti sur un vrai plan prime) :
point suivi à moins de 0,5 px en 1080p sur `main`, surface à moins de 1 px aux coins, masque collé à l'œil.

## 6. Ordre et risques

T1 d'abord : c'est le cœur que tous les autres outils réutilisent (points, confiance, correction, données gardées).
T2 et T3 ensuite en parallèle (moteurs distincts). T4 réutilise T1 (poignées) et T2 (sortie masque).

Risques : brevets du stabilisateur à maillage ; coût du rendu (un plan rendu de 1 min en 1080p) à mesurer ; le
panneau en iframe doit rester fluide avec 4 points glissés sur une image 640 px (dessin en canvas, pas de DOM par
poignée).

## 7. Tranché (2026-11-28)

Réponse de l'utilisateur : « go, ajoute la caméra 3D, on vise la 0.6.4 ». Les quatre questions prennent la proposition :

1. **Sortie rendue** acceptée pour ce que Bobine ne sait pas animer (perspective, maillage) ;
2. **Effet « coins »** (`corner_pin`) dans Bobine **0.6.4** : les coins et la caméra 3D sortent en images clés
   modifiables ;
3. **Données de suivi** gardées par Trackine (dossier de travail du programme natif, clé = clip + empreinte du média) ;
4. **Noms** : « Suivre », « Stabiliser », « Suivre le masque », « Suivre une surface », « Suivre la caméra ».

## 8. Caméra 3D (lot T6, ajouté le 2026-11-28)

Annule « hors champ » du §1.5 pour Trackine. Bobine reste une app 2D (décision V7) : la caméra est **résolue en 3D
dans le programme natif**, puis tout ce qu'on pose dans la scène est **reprojeté en 2D** à chaque image.

- **Résolution** : points suivis sur tout le clip (LK de `lk.rs`), deux images clés de départ éloignées (matrice
  essentielle, focale estimée ou donnée), triangulation, ajout des images une à une (PnP + RANSAC), ajustement de
  faisceaux (Levenberg-Marquardt creux sur caméras et points). Sorties : caméra par image (rotation, position, focale),
  nuage de points 3D, erreur de reprojection par point (les mauvais sont écartés). Modes : focale fixe connue, fixe
  inconnue, variable (zoom).
- **Dans le panneau** : les points résolus dessinés sur l'image (couleur = erreur) ; on en choisit 1 (un nul), 3 ou
  plus (un plan : le sol, un mur).
- **Sorties en 2D** : un **nul** par point choisi (position projetée, échelle ∝ 1/profondeur, rotation du roulis) ;
  un **texte, une image ou un clip posé sur le plan** (homographie du plan projeté, images clés de l'effet
  `corner_pin`) ; un « attrape-ombre » n'a pas de sens sans éclairage 3D : non.
- **Pas fait** : calques 3D, caméra 3D dans le rendu de Bobine (toujours dans `IDEAS.md`), export de la caméra vers
  un autre logiciel (plus tard : `.ma`, `.fbx` ou JSON).
- Qualité : plans synthétiques à vérité terrain (scène 3D texturée, caméra connue, rendu par le programme d'exemple),
  repère : reprojection < 0,5 px, dérive de la caméra < 1 % de la distance parcourue.

### 8.1 État du moteur (2026-11-28, branche `feat/t6-camera`)

Moteur fait dans le programme natif (`worker/src/camera/`), branché dans le plugin sur la branche `feat/t6-surface`
(§ 11). Chiffres et limites : `docs/qualite.md` (« Caméra 3D »). En bref, sur 300 images de 480 px : reprojection 0,1 à
0,2 px, dérive 0,3 à 1,1 % à focale fixe (connue ou non), 2,5 à 9 % en focale variable, 2 à 3,5 s de calcul.

- **Fait** : pistes sur tout le clip (`tracks.rs` : Shi-Tomasi, Lucas-Kanade aller-retour, ré-ensemencement des zones
  vides), images clés, paire de départ (matrice essentielle 8 points normalisés + RANSAC à graine fixe ; focale de
  départ = meilleure rotation pure de la paire si elle est inconnue ; angle de triangulation médian ≥ 1°), ajout des
  images clés une à une (PnP + RANSAC depuis la pose voisine, marche aussi sur un sol plan), ajustement de faisceaux
  Levenberg-Marquardt avec perte de Huber et complément de Schur (`bundle.rs`), rejet des mesures à plus de 3 px et
  des points à plus de 1 px de moyenne, pose des autres images par PnP, affinage final alterné sur toutes les images.
  Rotation pure reconnue (`rotation_only` : rotations seules, points en directions à distance 1), image unie
  (`failed`, `not_enough_texture`).
- **Pas fait** : distorsion d'objectif, centre optique libre, zoom sur pied (rotation seule à focale unique), 5 points
  de Nistér (scène entièrement plane), export de la caméra vers un autre logiciel.

Protocole, sans état. Unités : pixels des images du lot (multiplier par `largeur source / width` pour la source).
Monde : caméra de la première image résolue à l'origine, x à droite, y vers le bas, z vers l'avant, distance médiane
des points à cette caméra = 1.

- `camera_solve` `{frames, focal_mode?, focal?, points?, ignore?}` : `focal_mode` = `fixed_known` (avec `focal`, pixels
  du lot), `fixed_unknown` (défaut) ou `varying` (zoom) ; `points` = points suivis par image (50 à 3 000, 500 par
  défaut) ; `ignore` = indices d'images à ne pas analyser (caméra interpolée). Réponse : `status` (`solved`,
  `rotation_only`, `failed`), `reason` et `message` (`not_enough_texture`, `too_few_frames`, `no_reconstruction`,
  `lost`, `no_parallax`), `width`, `height`, `error: {mean, rms}`, `keyframes`, `frames` (par image : `t`, `rotation`
  caméra → monde en quaternion `[w, x, y, z]`, `position`, `focal`, `solved`), `points` (`position`, `gray` 0 à 255,
  `error` en pixels, `seen: [[image, x, y]…]`). Progression `{progress}` comme les autres méthodes ; Bobine arrête en
  tuant le programme, qui n'écrit rien sur disque.
- `camera_project` `{width, height, cameras, reference?, points}` : `cameras` = les `frames` de `camera_solve`,
  `reference` = image où l'échelle vaut 1 et la rotation 0. Réponse : `tracks`, par point et par image
  `{x, y, scale, rotation}` ou `null` (derrière la caméra) ; `scale` = (focale / profondeur) rapportée à la référence,
  `rotation` = rotation apparente en radians (sens des aiguilles d'une montre à l'écran).
- `camera_plane` `{width, height, cameras, reference?, points, threshold?, center?, size?, angle?}` : plan sur 3 points
  ou plus (RANSAC au-delà de 3, `threshold` = 0,02 unité), rectangle posé dessus (`center` ramené sur le plan, `size:
  [largeur, hauteur]` en unités de la scène, `angle` dans le plan ; par défaut centré sur les points, carré de deux
  fois leur écart médian). Réponse : `plane: {origin, normal, inliers}`, `rect: {center, width, height, angle,
  corners}`, `corners` : par image les 4 coins projetés (haut-gauche, haut-droite, bas-droite, bas-gauche, « haut »
  vu de l'image de référence) ou `null`. Erreur `no_plane` si les points sont alignés.

**Fait dans le plugin** (§ 11, branche `feat/t6-surface`) : demander le lot (`media.frames`, gris ; 480 px suffisent), appeler `camera_solve` avec la
progression, garder la réponse (les `frames` repartent telles quelles vers `camera_project` et `camera_plane`),
dessiner les points (`seen` de l'image courante, couleur selon `error`), choix d'un point (nul) ou de trois et plus
(plan), focale `fixed_known` saisie en pixels source puis ramenée au lot, conversion des pixels du lot vers la source,
images clés du nul et de `corner_pin` (8 nombres par image), messages pour `rotation_only` et `failed`.

## 9. Bobine 0.6.4 et Trackine 2.0.0

Tout sort ensemble : Bobine 0.6.4 apporte l'effet `corner_pin` et le SDK 0.5.0 (commandes de masques et d'effets) ;
Trackine 2.0.0 regroupe T1 à T4 et T6 (T5 plus tard). Ordre : effet `corner_pin`, suivi de points et résolution de
caméra en parallèle ; puis SDK 0.5.0 ; puis masque, stabilisateur complet, surface, sorties de la caméra.

## 10. État de T1 (2026-11-28, branche `feat/t1-points`)

Fait, version du plugin laissée à 1.1.0 (2.0.0 posée à la fusion) :

- **Moteur** (`worker/src/points.rs`) : corrélation normalisée du motif dans la zone de recherche sur une pyramide
  (trois meilleurs pics affinés étage par étage), sous-pixel par parabole puis Lucas-Kanade
  (`lk::refine_translation`), confiance = corrélation, netteté = écart au second pic ; flou ou accentuation avant
  comparaison, sous-pixel au choix, motif adapté (moitié départ, moitié dernier trouvé, à 90 % de confiance et plus),
  politique sous le seuil (s'arrêter, continuer, prolonger le mouvement, adapter le motif). Analyse en avant ou en
  arrière (`FrameSet::frame_at`). Protocole : `track_points`, `track_save`, `track_load`.
- **Plugin** : commande « Suivre » (menu Plugins, palette, clic droit) ; sur un texte, son préréglage « Accrocher le
  texte » (la commande `follow` reste). Panneau : outil « Suivre des points », 1 à 4 points dessinés en canvas et
  glissés (motif, zone, attache par Alt), quatre boutons d'analyse depuis l'image affichée, courbe de confiance,
  correction qui relance l'analyse depuis l'image corrigée. Calcul mené par la logique, Annuler et progression comme
  les autres calculs.
- **Sorties** : ce clip stabilisé (1 point : position ; 2 : aussi rotation et échelle), un autre clip (X et Y, X, Y ;
  rotation et échelle avec 2 points), un nul par point, coins (effet `corner_pin`, 3 points parallèles ou 4).
- **Données gardées** : format JSON version 1 (`src/points.ts`), clé = id du clip + empreinte du média (sinon
  chemin, taille d'image et durée), dans `tracks/` du dossier de travail du programme natif.
- **Banc** : quatre points sur `net`, `main`, `flou`, `occultation`, `marche` ; 0,15 px RMS sur `main` à 960 px
  (repère < 0,5 px atteint en moyenne, 0,6 px au pire). Détail et réglages comparés : `docs/qualite.md`.

À savoir avant la fusion :

- Le dossier de travail est vidé par Bobine à chaque session (`native_worker.rs::slot`) : le suivi gardé ne survit
  pas à un redémarrage de Bobine. Pour le garder vraiment, il faudrait un dossier de données du plugin qui dure
  (côté app) ou l'écrire dans le projet.
- Coins : aucune sonde sans effet n'existe dans l'API 0.4 ; l'option apparaît si le manifeste exige Bobine 0.6.4
  (à poser avec la 2.0.0) ou si le projet a déjà un effet `corner_pin`. `src/cornerPin.ts` utilise
  les types du SDK 0.5.0 (fait, 2026-11-28).
- « Accrocher le texte » garde le suivi de zone : le suivi de points est meilleur sur le flou (0,54 px contre 1,9)
  mais ne traverse pas encore une occultation. Reprendre la traversée du suivi de zone dans le suivi de points
  permettrait de n'avoir qu'un moteur.
- Panneau vu seulement dans un navigateur avec un faux Bobine (captures 375 et 1 280 px), pas dans Bobine.

## 11. État de T2 (2026-11-28, branche `feat/t2-masque`)

Fait, version du plugin laissée à 1.1.0 (2.0.0 posée à la fusion) :

- **Moteur** (`worker/src/mask.rs`, méthode `track_mask`) : le tracé aplati arrive en polygone ; points de
  Shi-Tomasi pris dans le tracé, à plus d'une fenêtre de son bord (complétés par ceux du bord s'il en manque) ;
  Lucas-Kanade aller-retour d'image en image, puis deux recalages contre l'image de départ ramenée par le modèle
  courant (aucune dérive, quel que soit le mouvement) ; RANSAC à graine fixe du modèle de la méthode. `geometry.rs`
  gagne l'affine (`Affine`, `ransac_affine`), la rotation seule (`fit_rigid`, `ransac_rigid`) et la translation
  robuste (`ransac_translation`). Confiance par image (ressemblance de la zone à celle du départ) et mêmes seuils que
  le suivi de zone ; arrêt après une image perdue ou trois douteuses de suite, à la dernière image sûre.
- **Plugin** : commande « Suivre le masque » (menu Plugins, palette, clic droit : le masque choisi en dernier, en
  avant depuis la tête de lecture, puis proposé) ; outil du panneau du même nom : choix du masque et de la méthode,
  tracé dessiné sur l'image (suivi, douteux, ou venu du projet), quatre boutons d'analyse depuis l'image affichée,
  courbe de confiance, tracé entier glissé pour corriger une image (l'analyse repart de là), « Appliquer ».
- **Sortie** : une image clé du tracé par image analysée (sommets et poignées transformés), `SetMaskPath` linéaires,
  les images clés existantes du tracé dans la plage suivie retirées (`RemoveKeyframe`), une seule proposition ; le
  tracé de départ est celui de l'image de départ (interpolé s'il est animé, ou corrigé à la main). Au-delà de 500
  commandes, une image sur deux (ou plus), dit à l'utilisateur.
- **Données gardées** : format JSON version 1 (`src/maskTrack.ts`) : un tracé de départ par analyse, une matrice
  par image (repère du calque), clé = celle du suivi de points du clip plus l'id du masque.
- **Banc** (`worker/examples/mask_quality.rs`) : 0,01 à 0,03 px RMS en 1080p pour chaque méthode adaptée au
  mouvement, sous la caméra à la main de `main` ; détail dans `docs/qualite.md`.

À savoir avant la fusion :

- Pas vu dans Bobine : panneau vu dans Chromium avec un faux Bobine (captures 375 et 1 280 px), commandes de masque
  vérifiées contre `crates/core/src/masks.rs` (repère, `SetMaskPath`, `RemoveKeyframe` sur `{mask, param: "path"}`)
  mais jamais appliquées dans l'app.
- Les masques arrivent avec Bobine 0.6 : la commande dit « ce clip n'a pas de masque » sur une version plus ancienne.
- Visage (contour, repères) : lot T5.

## 12. État de T4 et de l'intégration de T6 (2026-11-28, branche `feat/t6-surface`)

**T4, « Suivre une surface »** (outil du panneau, pas de commande : il faut d'abord dessiner la surface) :

- **Moteur** (`worker/src/surface.rs`, méthode `track_surface`) : suivi de zone en mode `Planar` avec des points pris
  à 9 px des bords (un point de bord voit le décor derrière la surface), puis recalage direct de toute la surface
  contre l'image de départ (Gauss-Newton sur l'homographie, gain et décalage de luminosité, écarts pondérés). Le
  recalage est appliqué à chaque image, pas seulement quand les points se raréfient : mesuré, il retire la dérive
  dès qu'elle existe (1,3 px en fin de plan sur l'affiche à la main, 0,05 px après).
- **Panneau** : quatre coins glissés sur l'image (un coin, ou toute la surface par l'intérieur), quatre boutons
  d'analyse depuis l'image affichée, courbe de confiance (ressemblance à la surface de départ), correction d'une
  surface à une image qui relance le suivi depuis là. Données gardées comme le suivi de points (clé `|surface`).
- **Sorties** : coins d'un clip (effet `corner_pin`, `quadPinCommands`), nul au centre (croisement des diagonales,
  avec taille et rotation de la surface), masque suivi. Le masque n'est pris que s'il est **fixe** et déjà sur le clip
  suivi : chaque image clé de son tracé est le tracé déformé par l'homographie depuis l'image affichée (une commande
  `SetMaskPath` par image clé, allégées, 490 au plus). Un masque déjà animé est refusé avec un message : c'est le
  travail de « Suivre le masque » (T2).
- **Banc** (`worker/examples/surface_quality.rs`) : affiche et écran dans la pièce de synthèse, sept plans ; 0,01 à
  0,09 px de moyenne, 0,30 px au pire (avec bruit), repère < 1 px sur `main` atteint. Détail : `docs/qualite.md`.
- **Pas fait** : sortie rendue (inutile avec `corner_pin`), traversée d'une occultation, surface non plane.

**T6, « Suivre la caméra »** (commande `camera` et outil du panneau) :

- **Analyse** : lot de 480 px en gris, à la cadence du média (30 au plus), 3 000 images au plus ; `camera_solve` avec
  la progression et Annuler ; focale inconnue fixe (défaut), connue (millimètres et largeur du capteur, ou pixels de
  la source, ramenée au lot) ou variable ; détail léger, normal ou fin (250, 500 ou 1 000 points par image). Messages
  pour `rotation_only` (caméra sur pied : nuls seulement) et `failed` (raison en clair).
- **Données gardées** : la réponse compactée (caméras, et pour chaque point sa position, son erreur, la première et
  la dernière image où il est vu : `seen_ends` de `camera_solve`), clé `|camera`. Le panneau ne reçoit jamais le
  nuage entier (64 Ko par message) : il demande les points vus à l'image affichée et la caméra de cette image.
- **Panneau** : points dessinés (vert, jaune, rouge selon l'erreur), clic, Maj et clic, lasso ; avec trois points ou
  plus, le plan ajusté (`camera_plane`) est dessiné en grille projetée, glissé sur le plan à la souris (rayon de la
  caméra de l'image affichée), taille et angle en champs, proportions du clip choisi.
- **Sorties** : un nul par point (`camera_project` : position, taille, roulis, ramenés à la source puis à la séquence
  par la transformation du clip suivi) ; un clip posé sur le plan (coins du rectangle projetés à chaque image en
  TypeScript, `planeQuads`, puis `quadPinCommands`).
- **Vérifié** : tests du plugin (projection identique à celle du programme natif, rayon et plan, choix, rectangle,
  messages), panneau dans un navigateur avec un faux Bobine. **Pas vérifié** : dans Bobine, sur un vrai plan.

## 13. État de T3 (2026-11-28, branche `feat/t3-stab`)

L'outil « Stabiliser » existant devient le stabilisateur complet (pas d'outil en plus). Fait :

- **Analyse gardée** (`worker/src/stab/analysis.rs`) : pistes sur tout le clip (Shi-Tomasi, Lucas-Kanade aller-retour,
  ré-ensemencement, repris de `camera/tracks.rs`), 250 points par image (600 en analyse détaillée, images de 960 px),
  gardées dans le dossier de travail (`stab/`). Changer un réglage ou retirer des points ne relit pas les images : le
  plan est refait en 0,01 à 0,05 s pour 120 images (`stab_solve`), et gardé en mémoire pour le rendu.
- **Méthodes** (`stab/motion.rs`, `stab/plan.rs`) : position ; position, échelle, rotation ; perspective (homographie
  lissée coefficient par coefficient) ; déformation locale (maillage 8 × 8, une homographie par case estimée par un
  maillage « aussi semblable que possible » autour de l'homographie globale, chemins de caméra par case lissés
  ensemble : lissage gaussien fixe dans le temps, chaque case tirée vers ses voisines, d'après Liu et al. 2013).
  Garder l'échelle ; mouvement lissé ou caméra fixe.
- **Cadrage** : stabiliser seulement, recadrer (bandes noires, sans agrandir), recadrer et agrandir (défaut), bords
  synthétisés (images voisines recalées par les chemins globaux, mélangées des plus proches aux plus lointaines, raccord
  adouci sur 0 à 100 px, 1 à 15 images de chaque côté). Agrandissement maximal et agrandissement en plus.
- **Obturateur roulant** : un cisaillement par image, `κ_k·(y/H − ½)` avec `κ_k = ρ·v_k` (vitesse de l'image), `ρ`
  estimé sur tout le clip par moindres carrés sur l'écart à une similitude de chaque paire. **Pas** d'homographie par
  bande horizontale : voir § 13.1.
- **Points de suivi** dans le panneau : dessinés sur l'image affichée (anneau d'accent pour un point qui bouge
  autrement que le décor), choisis au lasso (Maj ajoute), retirés ou remis ; la stabilisation les ignore. Gardés par la
  logique le temps d'une session.
- **Sorties** : position et similitude, sans obturateur roulant, cadrage « stabiliser seulement » ou « recadrer et
  agrandir » → images clés comme avant. Le reste → **rendu** : `media.frames` en RGBA (la couleur existe déjà dans
  Bobine, rien à changer), chaque image du média, rendu par le programme natif (`stab_render`, bilinéaire, coordonnées
  normalisées : la même déformation à 480 px et à 1080p), `media.encode`, puis `ReplaceClipMedia` proposé (annulable,
  l'original reste dans le projet). Durée annoncée avant le rendu (calcul mesuré sur l'image, `stab_estimate`), carte
  « En cours » et Annuler comme le reste (la session d'encodage est annulée).
- **Banc** : `worker/examples/stab_quality.rs`, chiffres dans `docs/qualite.md` (« Stabilisateur complet »).

Limites :

- Les points retirés vivent dans la logique (perdus si le plugin redémarre), l'analyse dans le dossier de travail
  (vidé à chaque session de Bobine) : comme le suivi de points.
- Le rendu suit la vitesse constante du clip (`speedRate`) ; une courbe de vitesse n'est pas suivie. Une source plus
  grande que 1920 px est rendue à 1920 px (plafond de `media.frames`).
- Les commandes du menu gardent les réglages de « Mes extensions » (similitude en images clés) : les autres méthodes
  se choisissent dans le panneau.
- Pas vu dans Bobine : panneau regardé dans Chromium avec un faux Bobine (375 et 1 280 px) ; le rendu passé par
  `media.encode` n'a été vérifié qu'avec un faux hôte (tests) et par le programme natif seul.

### 13.1 Brevets (recherche du 2026-11-28, pas un avis juridique)

Recherche rapide sur Google Patents, avant d'écrire le maillage :

- **Chemins de caméra groupés (Liu, Yuan, Tan, Sun, SIGGRAPH 2013)** : aucun brevet trouvé sur la méthode elle-même.
  Brevet voisin de Microsoft, mêmes auteurs en partie : US 9 697 587 B2 et US 9 953 400 B2, « Adaptive path smoothing
  for video stabilization » (priorité 2013-07-23). Toutes leurs revendications indépendantes demandent un lissage
  **adaptatif fondé sur les erreurs d'estimation** ; aucune ne parle de maillage ni de chemins par case. US 9 953 400
  est indiqué « expiré, annuités impayées ». Trackine lisse avec un noyau gaussien fixe, sans erreur d'estimation :
  hors de ces revendications à notre lecture.
  Sources : https://patents.google.com/patent/US9697587, https://patents.google.com/patent/US9953400,
  https://www.microsoft.com/en-us/research/wp-content/uploads/2016/11/Stabilization_SIGGRAPH13.pdf
- **Stabilisation par sous-espaces (Adobe)** : US 8 872 928 B2 (Agarwala, Jin, Wang ; priorité 2010-09-14, en vigueur
  jusqu'au 2033-03-20 environ) : factorisation de la matrice des trajectoires en trajectoires propres de faible rang.
  **Non utilisée** par Trackine (aucune factorisation). Même famille : US 9 013 634 B2 (complétion vidéo par sous-espace
  pour remplir les bords, jusqu'en 2031) ; nos bords synthétisés recalent les images voisines par les chemins globaux,
  sans modèle de sous-espace, comme la stabilisation plein cadre de Matsushita et al. (2005-2006, antérieure).
  Sources : https://patents.google.com/patent/US8872928, https://patents.google.com/patent/US9013634
- **Déformation selon le contenu (Adobe)** : US 8 102 428 B2 (priorité 2008, jusqu'en 2030 environ) : chaque
  revendication indépendante demande une déformation fondée sur une **saillance** des zones de l'image, ou une
  reconstruction métrique 3D. Trackine n'utilise ni l'une ni l'autre. Source : https://patents.google.com/patent/US8102428
- **Obturateur roulant par mélange d'homographies (Google)** : US 8 860 825 B2 (Grundmann, Kwatra, Essa ; priorité
  2012-09-12, **en vigueur jusqu'au 2033-04-11 environ**) et US 9 357 129 B1. La revendication 1 couvre une homographie
  par **ensemble de lignes** de l'image, combinée à celles des autres ensembles en une transformation mélangée, pour
  estimer le mouvement en tenant compte de la lecture ligne par ligne : c'est exactement « une homographie par bande
  horizontale ». **Pas écrit.** À la place, une correction globale par image (cisaillement proportionnel à la vitesse,
  modèle de Liang, Chang et Chen 2008, antérieur), moins fine sur un plan qui ondule beaucoup (voir les chiffres) ; la
  déformation locale y supplée. Source : https://patents.google.com/patent/US8860825
- Risque restant, à faire vérifier : les revendications 16 et 20 de US 8 860 825 parlent d'« ensembles de pixels »
  et non plus de lignes ; une homographie par case (notre maillage) combinée aux voisines pourrait en être rapprochée,
  bien que notre but soit la parallaxe et non la lecture ligne par ligne. Un avis de conseil en brevets avant la
  publication de la 2.0.0 lèverait le doute. Les brevets chinois éventuels des auteurs de 2013 n'ont pas été cherchés.

## 14. État de la 2.1 (2026-11-29, branche `feat/2.1-espace`) : l'espace de suivi

Demande de l'utilisateur : le petit canvas en haut du panneau ne se prêtait pas à poser des points, et rien ne disait
que c'est là qu'on suit. Bobine 0.6.5 donne aux plugins un panneau `where: "stage"` (toute la zone de l'image de la
Scène, timeline visible dessous, `ui.openPanel` / `ui.closePanel`, événement `panel`). Fait :

- **Espace de suivi** (panneau `workspace`) : le seul endroit où l'on suit. Outils à gauche (Points, Masque,
  Surface, Caméra, Stabiliser ; Accrocher le texte pour un texte), image au centre (ajustée, molette et pincement
  centrés sous le pointeur, Espace ou bouton du milieu pour déplacer, « Ajuster »), loupe ×4 pendant un glissé,
  cibles de 24 px à l'écran, réglages et sorties à droite avec « Appliquer » en bas, barre de temps à soi (image par
  image, quatre boutons d'analyse groupés au milieu, plages suivies, confiance, seuil, images douteuses et posées).
  Clavier : ←/→, Maj+←/→, Suppr, 0, Échap (abandonne, sinon ferme). Un clic sur l'image pose un point.
- Les calculs et les rendus des outils n'ont pas bougé : `src/panel/` est devenu `src/workspace/`, `PanelTool` a gagné
  `timeline`, `analyze`, `dragging`, `removeSelected`, `cancel`, `focus`, un nom court et une ligne ; les courbes et
  les boutons d'analyse de chaque outil sont passés dans la coquille. Couleurs du stabilisateur et de la caméra lues
  dans le thème (plus de blanc ni de vert en dur).
- **Lanceur** (panneau `trackine` de la bibliothèque) : clip sélectionné, une phrase, « Ouvrir l'espace de suivi »,
  suivis déjà faits sur le clip (outil, plage, état ; résumés par la logique, `summary-get`), carte « En cours ».
- **Commandes** : « Suivre », « Suivre le masque », « Suivre la caméra » ouvrent l'espace sur le clip et l'outil ;
  « Stabiliser le plan » et « Accrocher le texte » calculent toujours directement, leur notification de fin renvoie
  à l'espace (le SDK n'a pas de lien dans une notification).

Limites et points ouverts :

- `media.thumbnail` de Bobine 0.6.4 borne la hauteur à 256 px et arrondit l'instant au dixième de seconde
  (`get_thumbnail`, `THUMBNAIL_MAX_HEIGHT`) : l'espace demande déjà la taille affichée et l'image exacte. Relever ces
  bornes côté Bobine (jusqu'à 2160 px, instant à l'image) suffit pour la précision au pixel, sans rien changer ici.
- Une touche frappée dans l'iframe ne remonte pas à Bobine : Ctrl/Cmd+Z n'annule rien depuis l'espace (réglé en 2.2, §15). À ajouter
  côté Bobine et SDK (relais des raccourcis de l'historique, ou méthode `history.undo`).
- La barre de temps ne déplace pas la tête de lecture de Bobine (pas de méthode dans le SDK) ; la tête de lecture
  amène l'espace, pas l'inverse.
- Vu dans Chromium avec un faux Bobine (espace à 1 280 × 720 et 1 920 × 1 080, lanceur à 360 et 375 px, thèmes
  clair et sombre, états vide, en cours et perdu), pas encore dans Bobine 0.6.5.

## 15. État de la 2.2 (2026-11-29, branche `feat/2.2-ui`) : une seule entrée, une interface d'outil pro

Retour de l'utilisateur sur la 2.1 : l'interface « fait IA », et la bibliothèque montrait deux entrées (Trackine et
Espace de suivi). Références voulues : les logiciels de suivi professionnels (un suivi = un calque, des onglets de
paramètres) et le panneau Suivi d'After Effects, sans leurs icônes, noms ni visuels. Fait :

- **Une seule entrée** : le panneau `trackine` de la bibliothèque est retiré, le panneau `workspace` (sur la scène)
  s'appelle « Trackine ». Ce que faisait le lanceur y vit : le clip choisi (en tête des calques), les suivis déjà
  faits (les calques, tirés de `summary`), le calcul en cours (dans la barre d'outils, avec Annuler, même sans
  clip). Les commandes ouvrent l'espace comme en 2.1 ; un calcul lancé reste visible quand on y revient.
- **Calques de suivi** (`src/layers.ts`, pur et testé) : Points, Surface, Caméra, Stabilisation, un par masque du
  clip ; nom modifiable, couleur (celles des étiquettes de Bobine), œil, cadenas, plage suivie en numéros d'image ;
  « + » en ajoute un, « − » supprime le calque et son suivi (message `layer-clear`, la logique remet le suivi à vide ;
  second clic pour confirmer). Le calque choisi porte les réglages ; l'affichage est gardé par clip dans le
  navigateur de l'iframe.
- **Barre d'outils fine** : Choisir, Ajouter un point, Dessiner une surface (un glissé tire un rectangle), Déplacer
  l'image, Zoom (clic, Alt+clic) ; suivi en arrière, une image en arrière, une image en avant, en avant, arrêter ;
  zoom et « Ajuster ». Icônes dessinées pour le plugin, une seule famille (traits de 1,25 px).
- **Image** bord à bord, sur fond sombre dans les deux thèmes, tracés de 1 px à la couleur du calque, poignées
  carrées.
- **Barre de temps** dense : numéros d'image, une ligne par calque visible (le calque choisi en plein, images posées
  en losanges), courbe de confiance du calque choisi, seuil, images douteuses.
- **Onglets Suivi, Ajuster, Sortie** et « Appliquer » au bout des onglets. Tous les réglages de la 2.1 y sont
  rangés ; nouveaux : taille du motif et de la zone de recherche du point choisi (Suivi), position X/Y du point à
  l'image affichée (Ajuster). Les phrases d'aide sont passées en infobulles.
- **Clavier** : V, A, S, H, Z (outils), T et Maj+T (suivre en avant, en arrière), G et Maj+G (une image), en plus de
  ←/→, Maj, Suppr, 0, Espace et Échap (abandonne, puis ferme par `ui.closePanel`). Lettres libres dans Bobine.
- Densité d'outil pro : 11 et 12 px, chiffres tabulaires, filets de 1 px, aucune carte, ombre ni dégradé ;
  l'accent ne marque que l'état actif (outil, onglet) et « Appliquer » ; transitions de couleur de 120 ms en sortie
  douce, rien d'autre, coupées en mouvement réduit.

Aucun calcul n'a changé (`worker/` intact, protocole natif identique) ; la logique gagne seulement l'oubli d'un
suivi (`pointsClear`, `surfaceClear`, `maskClear`, `cameraClear`).

Limites et points ouverts :

- Seul le calque choisi est tracé sur l'image (les modules d'outil ne tiennent que le suivi de leur calque) ; les
  autres montrent leur plage dans la barre de temps.
- Pas de choix de canal (le suivi compare la luminance) ; un seul calque Points, une surface et une caméra par clip,
  comme la logique les garde.
- Les réglages d'affichage des calques sont dans le navigateur, pas dans le projet.
- Vu dans Chromium avec un faux Bobine (1 280 × 720 et 1 920 × 1 080, thèmes clair et sombre, états vide, calques,
  calcul en cours, suivi perdu ; renommer, cacher, verrouiller, ajouter, supprimer, dessiner une surface, raccourcis,
  Échap), pas encore dans Bobine 0.6.5.

### 15.1 Annuler dans l'espace (2026-11-29, demande de l'utilisateur)

Ctrl/Cmd+Z annule, Ctrl/Cmd+Maj+Z et Ctrl+Y refont, dans l'espace même :

- **Pile locale** (`src/undo.ts`, pur et testé) : un geste sur l'image (un glissé = une étape), un calque ajouté,
  supprimé, renommé, recoloré, caché, verrouillé, un réglage (une saisie d'un même champ = une étape), une analyse
  (son résultat d'un bloc). 100 étapes par clip.
- **Suivis gardés par la logique** : les vues envoyées à l'espace sont allégées (une position sur `n`, arrondies),
  on ne restaure donc jamais depuis elles. L'espace marque l'étape (`history-step`) avant d'envoyer ses changements ;
  la logique (`src/tools/history.ts`) garde les données complètes d'un suivi à sa première modification dans
  l'étape, puis, sur `history`, les remet, les réécrit chez le programme natif et renvoie la vue. Une correction de
  point annulée efface donc aussi la réanalyse qu'elle avait relancée ; la liste des points retirés du
  stabilisateur suit le même chemin. Rien n'est réécrit côté calcul.
- **Sans étape** : l'analyse de toute la caméra, celle du stabilisateur (cache du programme natif) et « Appliquer »
  (la proposition est dans l'historique de Bobine) ; les choix de sortie des points, de la surface et de la caméra.
- **Pile vide** : relais à Bobine par `bobine.history.undo()` / `redo()` (SDK 0.7.0, Bobine 0.6.6, d'où
  `engines.bobine >=0.6.6`) ; une Bobine plus ancienne répond `unknown_method`, l'espace le dit une fois et n'essaie
  plus. Dans un champ de saisie, Ctrl/Cmd+Z reste au champ.
- Vu dans Chromium avec le faux Bobine (étapes et messages envoyés, œil annulé, relais puis note unique) ; la
  restauration côté logique est testée en unitaire (`createHistory`), pas encore de bout en bout dans Bobine 0.6.6.

### 15.2 Moteurs refaits, IA locale et données durables (2026-11-29, branche `dev-2.2.0`)

La 2.2 réunit trois chantiers : l'interface ci-dessus, les moteurs refaits sur plans réels (`docs/qualite.md`,
« Plans réels » ; `docs/rea-mocha-ae.md`) et l'IA locale (`docs/ia.md`). Ce que le plugin en fait :

- **Réglages par défaut d'après les plans réels** : la caméra s'analyse à 960 px quand tout le clip tient dans un lot
  de Bobine (`cameraPlan`, sinon 480 px ; reprojection divisée par 2 à 3) ; la stabilisation analyse en détail par
  défaut dans la même limite (`detailedFits` ; `tos-room` 2,35 → 0,86 px) ; sous le seuil, un point adapte son motif
  au lieu de s'arrêter (« s'arrêter » reste au choix).
- **Surface** : modèle (position ; position, échelle, rotation ; avec inclinaison ; perspective), recherche (% du
  plus grand côté) et **zones exclues** (outil « Exclure une zone », C : polygone dans la surface, rangé en
  coordonnées de la surface pour la suivre, calque enfant sous la surface, hachuré sur l'image, retiré par Suppr ou
  la croix), passés à `track_surface` (`motion`, `search`, `exclude`), gardés avec le suivi et annulables. Les images
  **portées par la prédiction** (`doubtful`) sont montrées à part : trait creux sur la ligne du calque, contour en
  tirets et coins creux sur l'image, « Portée par la prédiction » dans Ajuster, infobulle du calque.
- **« Retrouver la surface »** (XFeat) quand le suivi s'arrête : la dernière surface sûre est cherchée dans les 4 s
  suivantes, la première image retrouvée est posée et le suivi classique repart de là. Banc réel : 1 à 2 px médians
  sur les surfaces texturées, rien d'accepté sur un panneau uni ou une porte derrière une rambarde (seuil de 60
  correspondances, `docs/ia.md` § 8).
- **Masque par IA** dans l'outil Masque : « IA (contour de l'objet) » à côté des modèles géométriques, sommets 16,
  32 ou 64, taille à télécharger annoncée, « Télécharger », « Suivre le contour » avec la carte « En cours » et
  Annuler, résultat proposé (images clés du tracé). Grisé avec une infobulle sur une Bobine sans l'API des ressources.
- **Fichiers de l'IA** déclarés dans `resources` du manifeste (liste plate, un id par fichier, ONNX Runtime par
  plateforme, sommes réelles), téléchargés par Bobine 0.6.6 après l'accord de l'utilisateur ; une seule couche les
  touche (`src/ml/resources.ts`).
- **Suivis durables** : le programme natif range suivis et analyses du stabilisateur dans `BOBINE_DATA_DIR`
  (Bobine 0.6.6), plus dans le dossier de travail vidé à chaque session : un suivi n'est plus perdu au redémarrage.
  Repli sur le dossier de travail avec une Bobine plus ancienne. Le protocole natif ne change pas.

Vérifié : tests unitaires (disponibilité des fichiers, messages, zones, paramètres de surface, choix de la surface
retrouvée, réglages par défaut), Chromium avec le faux Bobine (1 280 × 720 et 1 920 × 1 080, sombre et clair : zone
dessinée en quatre clics, calque enfant, image portée par la prédiction, « Retrouver » activé, masque par IA à
télécharger, en cours, interrompu, prêt, grisé, puis en cours de suivi). Pas vérifié : le téléchargement réel par
Bobine 0.6.6 (la release `ia-1` n'est pas encore publiée), un masque par IA et une surface retrouvée de bout en bout
dans Bobine.

## 16. État de la 2.3 (2026-11-29, branche `feat/2.3-onboarding`) : accueil et aide

Demande de l'utilisateur : un accueil pour une interface dense à la première ouverture, et une aide à portée d'un
bouton. Bobine a quitté les visites en bulles (0.4.3) ; ici l'accueil reste celui d'un outil pro : cinq étapes au
plus, une phrase ou deux, passé en un geste. Fait :

- **Accueil** (`src/guide.ts`, pur et testé ; affichage `src/workspace/guide.ts`) : posé sur la vraie interface,
  une étape par zone (calques, image, barre d'outils, barre de temps, onglets et « Appliquer »). Un voile tiré du fond
  de l'image couvre tout sauf la zone (`clip-path` pair-impair : la zone reste cliquable pour essayer), un filet de
  1 px la borde, le texte se place du côté qui a la place, sinon dans la zone, toujours dans la vue. La méthode en
  trois temps (poser, suivre, vérifier et appliquer) se lit en tête du texte, le temps de l'étape marqué. Une zone
  cachée ou trop petite est passée (barre de temps d'un texte). Montré seul la première fois qu'un clip vidéo
  s'affiche ; vu (passé, fini ou Échap) = noté dans le navigateur de l'iframe avec sa version (`GUIDE_VERSION` :
  la monter le remontre une fois), une fois par session si le stockage manque.
- **Clavier** : le clavier va où est le focus. Dans l'accueil, → et Entrée avancent, ← recule, Tab reste dedans ;
  dans la zone essayée, les touches de l'espace marchent, Échap ferme l'accueil et jamais l'espace
  (`overlayKeydown`, appelé avant le clavier de l'espace). Texte de l'étape en `aria-live`.
- **Aide** : bouton « ? » au bout de la barre d'outils (ou ?, F1), volet à droite, l'espace inerte dessous ; Tab y
  reste, Échap ou un clic à côté la ferment et rendent le focus. « Revoir l'accueil », la méthode, une fiche par
  outil (points, surface, masque, masque par IA, caméra, stabiliser : quand, comment, attention), les raccourcis et
  l'adresse du README en texte (le SDK n'a pas de méthode pour ouvrir un lien).
- **Une seule table des raccourcis** : `KEY_BINDINGS` (`src/stageGeometry.ts`) ; `keyAction` la lit, la fiche de l'aide,
  les infobulles des boutons de suivi et les textes (« {track} suit… ») en tirent les touches (`src/help.ts`). Maj
  s'écrit « Shift » en anglais, Cmd sur Mac et Ctrl ailleurs (les infobulles disaient « Maj+T » en anglais).
- **État vide** : un clip où rien n'est posé ni suivi dit en une ligne, sous ses calques, par où commencer (touches
  de la table). Pas d'autre texte permanent.
- Animation : fondu de 160 ms, découpe et texte qui glissent en 200 ms d'une zone à l'autre, sortie douce sans
  dépassement ; rien au premier placement ; coupé en mouvement réduit (vérifié : durées à 0).

Vérifié : tests unitaires (une seule fois, version, sans stockage, clavier, zones cachées, placement à 1 280 × 720 et
1 920 × 1 080, fiche = table) et tests dans un DOM (happy-dom, ajouté en dépendance de développement : relance depuis
l'aide, Échap sans fermer l'espace, même focus dans la zone essayée, navigation, Tab piégé). Chromium avec le faux
Bobine : chaque étape à 1 280 × 720 et 1 920 × 1 080 en sombre et en clair, l'aide, l'état vide, mouvement réduit,
anglais. Pas vérifié : dans Bobine 0.6.6 (focus de l'iframe à l'ouverture du panneau, F1 si Bobine le prend avant),
avec un lecteur d'écran.
