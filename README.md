# Trackine

Plugin de suivi et de stabilisation 2D pour [Bobine](https://genez.app/bobine), l'éditeur vidéo de Genez.
Identifiant : `genez.trackine`. Demande Bobine 0.6.4 ou plus récente (effet `corner_pin`, masques ; panneaux qui suivent le clip, `media.thumbnail`,
`plugin.post`, `native.stop`, progression).

## Ce qu'il fait

Cinq commandes, dans le menu Plugins, la palette (Ctrl+K) et le clic droit sur un clip, et un panneau dans la
bibliothèque :

- **Suivre.** Le suivi de points : on pose de 1 à 4 points sur l'image d'un clip vidéo (le sélectionné, sinon
  celui sous la tête de lecture), Trackine les suit image par image, puis on applique le résultat. Chaque point a
  une zone de motif (le détail à retrouver), une zone de recherche (où le chercher dans l'image suivante : plus
  grande pour un mouvement rapide, mais plus lente) et un point d'attache, décalable du motif (suivre un coin et
  poser l'objet à côté). L'analyse part de l'image affichée, en avant ou en arrière, d'une image ou jusqu'au bout du
  clip ; chaque image reçoit une confiance (ressemblance au motif), tracée en courbe sous l'image. Déplacer un point
  à une image le corrige là et relance l'analyse depuis cette image ; ce qui précède est gardé. Sorties :
  - **ce clip, stabilisé** : le mouvement inverse sur le clip lui-même (1 point : position ; 2 points : aussi
    rotation et échelle) ;
  - **un autre clip** (parmi ceux qui chevauchent le clip suivi) : il suit le point d'attache 1, en X et Y, en X
    seul ou en Y seul, et avec 2 points il peut tourner et changer de taille avec le segment entre eux ;
  - **un nul par point** (Bobine 0.5 ou plus) : un objet nul animé par point, auquel on lie ce qu'on veut ;
  - **les coins d'un clip** (Bobine 0.6.4 ou plus, 3 ou 4 points) : l'effet « coins » du clip choisi suit les points
    1 à 4 (haut gauche, haut droite, bas gauche, bas droite) ; avec 3 points, le 4e coin complète le
    parallélogramme. Le choix n'apparaît que si Bobine sait poser cet effet.

  Lancée depuis le menu sur un clip sans point, la commande pose un premier point au centre de l'image ; avec des
  points, elle relance l'analyse en avant depuis la tête de lecture. Sur un texte, « Suivre » prend son préréglage
  **Accrocher le texte** (ci-dessous).
- **Stabiliser le plan.** Prend le clip vidéo sélectionné (sinon celui sous la tête de lecture), mesure le
  mouvement de la caméra à chaque image et propose des images clés de position, de rotation et d'échelle qui
  annulent le tremblement (caméra fluide), ou tout mouvement (caméra fixe, comme sur un pied). L'image est
  légèrement agrandie pour cacher les bords (150 % au plus).

  Dans le panneau, le stabilisateur complet : quatre **méthodes** (position ; position, échelle, rotation ;
  perspective ; déformation locale, une grille de chemins de caméra lissés ensemble), **garder l'échelle** (les zooms
  restent), quatre **cadrages** (stabiliser seulement, recadrer en bandes noires, recadrer et agrandir, synthétiser
  les bords avec les images voisines, raccord adouci et nombre d'images réglables), agrandissement en plus, **analyse
  détaillée** (plus de points), **obturateur roulant** (l'image qui ondule est redressée, vitesse de lecture estimée).
  « Analyser » montre les **points suivis** sur l'image ; on en entoure au lasso et on les retire (un objet qui passe),
  la stabilisation les ignore. L'analyse est gardée : changer un réglage ou retirer des points ne refait que le
  lissage, et le panneau dit aussitôt ce que donnera le réglage (images clés ou rendu, agrandissement, part de l'image
  perdue). Position et similitude, sans obturateur roulant ni bords synthétisés ou recadrés, sortent en images clés
  comme ci-dessus. Le reste sort en **rendu** : Trackine annonce la durée, rend le plan en couleur, Bobine l'encode
  (ProRes) et l'importe, puis propose que le clip lise ce rendu ; annuler rend l'original, qui reste dans le projet.
- **Accrocher le texte** (le préréglage de « Suivre » pour un texte, gardé aussi comme commande). Sélectionne un
  clip texte posé au-dessus d'une vidéo. Trackine suit la zone de la vidéo cachée sous le texte au début du clip,
  sur toute la durée du texte, et propose des images clés de position (et de taille, de rotation si on le
  demande). Si quelque chose passe devant la zone, elle suit la caméra le temps d'être retrouvée (2 s au plus). Quand elle n'est plus reconnue, le suivi s'arrête là et Trackine le dit, plutôt que
  d'inventer la suite. Avec Bobine 0.5 ou plus, le résultat peut aussi être un **objet nul** animé auquel le texte
  est lié (sortie « Objet nul ») : on y lie ensuite d'autres clips dans l'Inspector. Ce préréglage garde son propre
  suivi de zone : sur le banc, il traverse une occultation que le suivi de points ne sait pas encore traverser
  ([docs/qualite.md](docs/qualite.md)).
- **Suivre le masque** (Bobine 0.6 ou plus, masques). Un masque d'un clip vidéo suit ce qu'il entoure. Le tracé de
  l'image de départ (interpolé s'il est animé) sert de référence ; Trackine suit la zone qu'il entoure, avec des
  points pris dans le tracé, loin de son bord, et transforme sommets ET poignées par le modèle de la méthode choisie :
  position ; position et rotation ; position, échelle et rotation ; position, échelle, rotation et inclinaison ;
  perspective. Résultat : une image clé du tracé par image analysée, proposée en une étape d'historique ; les images
  clés du tracé comprises dans la plage suivie sont remplacées, les autres gardées. La commande suit le masque choisi
  en dernier dans le panneau (sinon le premier), en avant depuis la tête de lecture, puis propose le résultat.
- **Suivre la caméra.** Résout la caméra 3D du clip vidéo (sa rotation, sa position et sa focale à chaque image)
  et un nuage de points du décor, sur toute la durée du clip. La commande lance l'analyse avec les réglages du
  panneau ; le reste se fait dans le panneau (outil « Suivre la caméra ») : on choisit des points du décor, puis
  on pose **un nul par point** (position, taille et roulis apparents à chaque image) ou **un clip sur un plan** du
  décor (le sol, un mur : trois points ou plus), par l'effet « coins » du clip choisi. Une caméra sur pied est
  reconnue : rotation seule, des nuls mais pas de plan.

Dans le panneau seulement, l'outil **Suivre une surface** : on glisse les quatre coins d'une surface plane (un
écran, une affiche, un panneau) sur l'image, Trackine la suit image par image en perspective, en avant ou en
arrière depuis l'image affichée, une image ou jusqu'au bout. Corriger un coin à une image relance le suivi depuis
là. Sorties : **les coins d'un clip** (le clip choisi recouvre la surface : remplacer un écran), **un nul au
centre** (position, taille et rotation de la surface) ou **un masque de ce clip** (un masque fixe déjà dessiné
sur le clip suivi épouse la surface à chaque image).

Dans tous les cas, Bobine montre la proposition sur la timeline : tu l'appliques ou tu l'annules. Une fois
appliquée, c'est une étape de l'historique (« Trackine : Stabiliser le plan »), annulable, et les images clés sont
ordinaires : visibles et modifiables comme les autres. L'animation existante de la position, de la rotation et de
l'échelle du clip est remplacée.

**Panneau Trackine** (onglet de la bibliothèque) : il suit le clip sélectionné. Un clip vidéo montre son image et
un choix d'outil : « Stabiliser le plan » (ses réglages) ou « Suivre des points ». Un texte montre la vidéo dessous
avec la zone qui sera suivie, et les réglages du suivi. Préréglages (Léger, Moyen, Fort, Trépied ; Position,
Complet), puis tous les réglages ; un réglage sans effet disparaît (le lissage d'une caméra fixe). Le calcul est
mené par la logique du plugin : il continue panneau fermé. La carte « En cours » montre la progression et l'annule.

Suivre des points, dans le panneau : les points sont dessinés sur l'image à la tête de lecture (motif en trait
plein, zone de recherche en pointillés, attache en croix ; un point sans position à cette image est estompé, à sa
position la plus proche). Glisser un point le place, glisser un coin du point choisi change la taille de son motif
ou de sa zone, Alt et glisser décale l'attache. « Ajouter un point » (4 au plus), « Retirer le point », puis les
quatre boutons d'analyse : une image en arrière, en arrière, en avant, une image en avant. Réglages du suivi :

| Réglage            | Défaut  | Effet                                                                                                                |
| ------------------ | ------- | -------------------------------------------------------------------------------------------------------------------- |
| Avant comparaison  | flouter | Rien, flouter (rayon en pixels de l'image analysée, 2 par défaut) ou accentuer (motif peu contrasté).                |
| Sous-pixel         | oui     | Position au centième de pixel ; sans lui, au pixel près.                                                             |
| Adapter le motif   | non     | Le motif mélange celui du départ et le dernier retrouvé, aux images sûres (90 % et plus) : suit un objet qui change. |
| Seuil de confiance | 80 %    | En dessous, la règle suivante s'applique.                                                                            |
| Sous le seuil      | arrêter | S'arrêter (rien d'inventé), continuer, prolonger le mouvement, ou adapter le motif à ce qui est trouvé.              |

Suivre le masque, dans le panneau : le choix du masque (s'il y en a plusieurs) et de la méthode, gardée avec le suivi
(défaut : position, échelle et rotation). Le tracé est dessiné sur l'image à la tête de lecture : plein une fois
suivi, estompé là où l'image est douteuse, en pointillés là où il vient encore du projet. Les quatre boutons
d'analyse partent de l'image affichée ; la courbe de confiance montre la ressemblance de la zone à celle du départ
(un trait sous la courbe marque une image douteuse). Glisser le tracé entier le corrige à cette image : s'il avait été
analysé après, l'analyse repart de là. « Appliquer » propose les images clés du tracé.

Suivre une surface, dans le panneau : « Poser la surface ici » place un rectangle au milieu de l'image affichée ;
glisser un coin le déplace seul, glisser l'intérieur déplace toute la surface. Les diagonales en pointillés se
croisent au centre (là où se pose le nul). Mêmes quatre boutons d'analyse et courbe de confiance (ressemblance
de la surface trouvée à celle posée) que pour les points. Une surface est perdue quand elle ne ressemble plus à
celle du départ : le suivi s'arrête là et le dit. Sorties, d'après ce que Bobine sait faire : les coins d'un clip
qui chevauche (effet `corner_pin`), un nul au centre (Bobine 0.5), un masque fixe du clip suivi.

Suivre la caméra, dans le panneau :

- **Focale**, inconnue et fixe par défaut (le plus juste) ; connue, en millimètres avec la largeur du capteur
  (36 mm par défaut) ou en pixels de la source ; variable, seulement pour un vrai zoom pendant le plan.
- **Détail**, normal par défaut : points suivis par image, léger 250, normal 500, fin 1 000 (plus lent, plus juste
  sur un décor riche).

Après l'analyse, les points du décor sont dessinés sur l'image affichée, en vert (erreur sous 0,5 px du lot), jaune
(sous 1 px) ou rouge. Un clic en choisit un, Maj et clic en ajoute ou en retire, un lasso tracé à la souris prend
ceux qu'il entoure. Avec trois points ou plus et la sortie « Un clip sur le plan », le plan qui passe par eux est
dessiné en grille : la glisser la déplace sur le plan, « Taille » (% du carré par défaut) et « Angle » (degrés dans
le plan) la règlent ; ses proportions sont celles du clip choisi. « Analyser de nouveau » relance la résolution
(après un changement de focale, par exemple).

Réglages des commandes, dans « Mes extensions » (ceux du suivi de points sont dans le panneau, gardés avec
le suivi) :

| Réglage                        | Défaut | Effet                                                                                             |
| ------------------------------ | ------ | ------------------------------------------------------------------------------------------------- |
| Stabiliser : lissage           | 50     | Écart type du lissage de la trajectoire : de 0,17 s à 1,33 s. Plus fort = caméra plus calme.      |
| Stabiliser : caméra fixe       | non    | Tout mouvement est annulé, comme sur un pied (le lissage ne compte plus).                         |
| Stabiliser : recadrer          | oui    | Agrandit l'image juste assez pour cacher les bords. Sans lui, des bords noirs peuvent apparaître. |
| Stabiliser : recadrage max (%) | 150    | Agrandissement maximal ; au-delà, des bords restent visibles.                                     |
| Accrocher : suivre la taille   | non    | Le texte grandit et rapetisse avec la zone suivie.                                                |
| Accrocher : suivre la rotation | non    | Le texte tourne avec la zone suivie.                                                              |
| Accrocher : créer un objet nul | non    | Bobine 0.5 ou plus : un nul porte la trajectoire, le texte lui est lié.                           |

Limites connues :

- Les images clés de la stabilisation ne savent faire qu'une similitude (déplacement, rotation, zoom) : perspective,
  déformation locale, obturateur roulant, recadrage en bandes noires et bords synthétisés passent par un rendu, qui
  n'est plus modifiable image par image (on le refait). Un rendu suit une vitesse constante du clip et plafonne à
  1920 px de large (taille des images que Bobine donne aux plugins). L'obturateur roulant est corrigé par un
  cisaillement par image, pas par bandes (brevet, `docs/plan-suivi-complet.md` § 13.1). Les points retirés sont
  gardés le temps d'une session. Une coupe dans le clip est traitée comme une image immobile.
- Images analysées à la cadence de la séquence, 30 par seconde au plus (moins au-delà de 100 s pour stabiliser, de
  66 s pour accrocher un texte), réduites à 480 px pour la stabilisation et 640 px pour un texte. Le suivi d'un
  texte accepte un saut de 15 % de l'image entre deux images analysées.
- Pendant une occultation, la zone suit la caméra : juste pour un élément du décor, approché pour un objet qui bouge
  seul.
- La taille du texte est estimée d'après sa police et son nombre de lettres (Bobine ne la donne pas aux plugins) :
  la zone suivie peut être un peu plus grande ou plus petite que le texte dessiné.
- Une courbe d'accélération sur les images clés existantes de la vidéo n'est pas suivie (interpolation linéaire).
- Suivi de points : luminance seule (Bobine donne aux plugins des images en niveaux de gris, `media.frames`) ; un
  motif qui ne se distingue que par sa couleur ne se suit pas. Images analysées à la cadence du média (30 par seconde
  au plus), à 960 px de large quand le lot tient sous 480 Mo (environ 30 s en 16:9), sinon à 640 px puis moins
  souvent. Un point est un motif qui glisse : ni sa rotation ni son changement de taille ne sont suivis (deux points
  donnent rotation et échelle). Il ne traverse pas une occultation : il s'arrête, ou prolonge son mouvement si on le
  demande.
- Le suivi de points est gardé par Trackine dans le dossier de travail de son programme natif (clé : le clip et
  l'empreinte du média) pour le reprendre ou le corriger plus tard. Bobine vide ce dossier à chaque session (et
  quand le plugin est désactivé ou mis à jour) : le suivi tient le temps d'une session de Bobine, pas d'une
  réouverture du projet. Les images clés appliquées, elles, restent dans le projet.
- Un clip à vitesse variable ou inversé : le suivi de points suppose une vitesse constante.
- « Un nul par point » demande une confirmation par nul (une proposition chacun).
- Suivi de masque : la zone suivie est une seule surface (un objet qui se plie ou se déforme n'est suivi qu'en
  moyenne), sans traversée d'occultation (le suivi s'arrête à la dernière image sûre). « Position » seule ne corrige
  pas le roulis d'une caméra à la main (1,7 px sur le banc). Une image clé du tracé avec courbe d'accélération est
  lue linéaire pour le tracé de départ. Une proposition prend 500 commandes au plus : au-delà (plus de 16 s à
  30 im./s), une image sur deux (ou plus) reçoit une image clé, et Trackine le dit. Un tracé dont le nombre de
  points change après l'analyse remet le suivi à zéro. Le visage (contour, repères) n'est pas encore suivi.
- Suivre une surface : une surface plane seulement (une affiche pliée ou un visage ne se suivent pas en
  perspective), luminance seule, analysée comme le suivi de points (960 px, 30 images par seconde au plus). Elle ne
  traverse pas une occultation : elle s'arrête, on la corrige à l'image où elle revient puis on relance. Un reflet
  qui bouge sur un écran compte moins (pondération des écarts) mais peut la faire perdre. La surface est gardée
  comme le suivi de points (même clé, marquée `|surface`), le temps d'une session de Bobine.
- Masque suivi : seulement un masque fixe (non animé) déjà dessiné sur le clip suivi, à sa place à l'image affichée
  au moment d'appliquer ; ses poignées suivent la surface en perspective approchée. Un masque déjà animé, ou un
  masque qui doit suivre autre chose qu'une surface plane, relève de l'outil « Suivre le masque ». 490 images clés
  au plus (une commande chacune) : au-delà, une sur deux, puis une sur trois.
- Suivre la caméra : images de 480 px, 3 000 au plus (cadence réduite au-delà de 100 s à 30 images par seconde).
  Pas de distorsion d'objectif, centre optique au milieu de l'image, focale variable fragile (un travelling avant
  ressemble à un zoom). Les nuls portent la position, la taille apparente et le roulis, pas la profondeur (Bobine
  reste en 2D). La résolution est gardée comme le suivi de points (clé marquée `|camera`).

Qualité mesurée sur des plans à mouvement connu (caméra à la main, flou de bougé, occultation, marche) :
[docs/qualite.md](docs/qualite.md).

## Comment c'est fait

```
bobine.json        manifeste (source de vérité : permissions, commandes, réglages, panneau, programmes natifs)
src/main.ts        logique : une ligne par outil (`register…`), rien d'autre
src/tools/         logique, un fichier par outil (stabilize, follow, points, mask, surface, camera) + socle commun (job.ts : un calcul
                   à la fois, progression, Annuler, natif, commandes ; proposal.ts : calcul puis proposition)
src/panel.ts       panneau : point d'entrée, la liste des outils
src/panel/         panneau : coquille commune (shell.ts : clip choisi, image, carte « En cours », événements),
                   interface d'un outil (tool.ts), un fichier par outil (stabilize, follow, points, mask, surface, camera)
src/*.ts           fonctions pures (modèle, trajectoires, suivi, sorties), testées dans test/
test/              tests du plugin (vitest)
worker/            programme natif en Rust : moteur de suivi et protocole 1 des programmes natifs de Bobine
scripts/build.mjs  assemble le dossier du plugin dans package/ (hors git)
scripts/quality/   plans de test à vérité terrain (FFmpeg) ; mesure : worker/examples/quality.rs
```

Ajouter un outil : côté logique, un fichier `src/tools/<outil>.ts` qui exporte `register<Outil>()` (calcul proposé par
`registerProposer`, commande par `registerCommand`, messages par `bobine.on("message")`) et une ligne dans `src/main.ts` ;
côté panneau, un fichier `src/panel/<outil>.ts` qui exporte un `PanelTool` (`tool.ts` : champs, dessin, bouton) et une
ligne dans la liste de `src/panel.ts`. Ses champs HTML vont dans `src/panel.html` (un `fieldset` `data-action`), son
action dans `Action` (`src/options.ts`) et son titre de carte dans `jobTitle`.

Le plugin demande les images à Bobine (`media.frames`, niveaux de gris), qui les décode et les écrit dans le dossier
de travail du programme natif. Le plugin passe ensuite le nom du lot au programme natif (`native.call`), reçoit de
la géométrie, en fait une trajectoire (`src/trajectory.ts` : position, rotation, échelle au fil du temps) et la pose
en images clés par `project.propose`, ou sur un objet nul par `project.createNull` (Bobine 0.5). Le panneau ne propose
l'objet nul que si Bobine sait en créer (sonde sans effet, `src/nullObject.ts`).

Suivi de points : `src/points.ts` (le suivi et son format gardé, version 1), `src/trackPlan.ts` (taille et cadence
d'analyse, intervalle à lire), `src/pointOutputs.ts` (stabiliser, transformer, un nul par point),
`src/cornerPin.ts` (coins), `src/trackMessages.ts` (messages entre le panneau et la logique),
`src/panelGeometry.ts` (poignées). Les coins visent l'effet `corner_pin` de Bobine 0.6.4 : `src/cornerPin.ts` utilise
les types du SDK 0.5.0 (`AddEffect`, `PasteKeyframes`, `CopiedKeyframe`) et la proposition part par
`bobine.project.propose`. Aucune méthode de l'API ne dit sans effet visible si Bobine connaît
cet effet : l'option n'apparaît que si le manifeste exige Bobine 0.6.4 ou plus (lu depuis les fichiers du plugin)
ou si le projet contient déjà un effet `corner_pin`. Le manifeste demande 0.6.4 : elle est donc proposée.

Le suivi de points (`worker/src/points.rs`) est écrit pour Trackine : corrélation normalisée du motif dans la zone
de recherche, sur une pyramide (les trois meilleurs pics de l'étage le plus réduit descendent jusqu'à la pleine
résolution), puis sous-pixel par une parabole sur le pic et quelques itérations Lucas-Kanade
(`lk::refine_translation`). Confiance = corrélation au point trouvé ; netteté = écart au second pic.

Le moteur (`worker/src/`, sauf `frames.rs`, `protocol.rs` et `main.rs`) vient de `crates/tracking` de Bobine au tag
`avant-refresh` : Lucas-Kanade pyramidal, RANSAC à graine fixe, lissage gaussien de la trajectoire. Il est pur
(images en gris en entrée, géométrie en sortie), déterministe (mêmes images, même résultat) et ne dépend ni
d'OpenCV ni d'une bibliothèque GPL : `nalgebra`, `rayon`, `serde`, `serde_json` (MIT ou Apache-2.0).

Protocole du programme natif (`trackine-worker --bobine-worker 1`, une ligne JSON par message) :

| Méthode         | Paramètres                                                                                                                                                                                                                                                                                                                                                                                                                       | Réponse                                                                                                                                                                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ping`          | aucun                                                                                                                                                                                                                                                                                                                                                                                                                            | `"pong"`                                                                                                                                                                                                                                       |
| `track_region`  | `frames` (champ `header` renvoyé par `media.frames`), `rect: {x, y, w, h}` en pixels de ces images, `scale` (booléen)                                                                                                                                                                                                                                                                                                            | `poses` : une pose par image suivie (`t`, `x`, `y` du centre, `scale`, `rotation` en radians, `confidence` : `reliable`, `doubtful` ou `hidden`), `gaps` (`{from, to}` cachés), `lost`, `total`                                                |
| `stabilize`     | `frames`, `smoothing` (0 à 1), `max_zoom` (1 à 1,5), `locked` (booléen)                                                                                                                                                                                                                                                                                                                                                          | `corrections` : par image, `p' = scale · R(rotation) · p + (dx, dy)`, origine au centre de l'image ; `zoom`, `needed_zoom`, `zoom_capped`, `unreliable`                                                                                        |
| `track_points`  | `frames`, `direction` (`forward` depuis la première image du lot, `backward` depuis la dernière), `steps` (facultatif), `points` (`id`, `x`, `y` du centre du motif, demi-côtés `feature_w`, `feature_h`, `search_w`, `search_h`, en pixels de ces images), `options` (`prefilter` : `none`, `blur` avec `blur` en px, `sharpen` ; `subpixel`, `adapt`, `threshold` 0 à 1, `below` : `stop`, `continue`, `extrapolate`, `adapt`) | `start` (instant de l'image de départ), `frames` : par image analysée, `t` et les points encore suivis (`id`, `x`, `y`, `confidence` 0 à 1, `sharpness`, `state` : `tracked`, `low`, `extrapolated`, `adapted`) ; un point arrêté n'y est plus |
| `track_save`    | `key`, `data` (objet JSON avec un champ `version` entier, 8 Mo au plus)                                                                                                                                                                                                                                                                                                                                                          | `true` ; écrit `tracks/<empreinte de la clé>.json` dans le dossier de travail                                                                                                                                                                  |
| `track_load`    | `key`                                                                                                                                                                                                                                                                                                                                                                                                                            | le `data` gardé sous cette clé, ou `null`                                                                                                                                                                                                      |
| `track_surface` | `frames`, `direction` (comme `track_points`), `steps` (facultatif), `corners` : les quatre coins `[x, y]` à l'image de départ (haut gauche, haut droite, bas droite, bas gauche), en pixels de ces images                                                                                                                                                                                                                        | `start`, `frames` : par image suivie, `t`, `corners`, `confidence` (0 à 1, ressemblance à la surface de départ), `state` (`reliable` ou `doubtful`) ; `lost` si le suivi s'arrête avant la fin                                                 |
| `track_mask`    | `frames`, `direction`, `steps` (comme `track_points`), `outline` (tracé aplati, `[{x, y}]` en pixels de ces images, à l'image de départ), `method` (`position`, `rotation`, `similarity`, `affine`, `perspective`)                                                                                                                                                                                                               | `start`, `points` (points suivis), `lost`, `frames` : par image suivie, `t`, `m` (modèle départ → image, homographie 3 × 3 rangée par lignes), `confidence` (0 à 1), `state` (`reliable`, `doubtful`)                                          |

Suivre une surface (`worker/src/surface.rs`, méthode `track_surface`) : le suivi de zone en mode `Planar`
(`region.rs` : points Lucas-Kanade pris à 9 px des bords de la surface, homographie par RANSAC) donne le mouvement
d'une image à la suivante, puis un recalage direct de toute la surface contre l'image de départ (Gauss-Newton sur
les 8 coefficients de l'homographie, plus un gain et un décalage de luminosité, écarts pondérés) retire la dérive.
Côté plugin : `src/surface.ts` (format gardé version 1, vue du panneau, messages, homographie, centre, masque
déformé), `src/tools/surface.ts`, `src/panel/surface.ts`. Banc : `worker/examples/surface_quality.rs`.

Suivi de masque : `worker/src/mask.rs` (points de Shi-Tomasi dans le tracé, loin du bord ; Lucas-Kanade aller-retour
d'image en image, puis recalage contre l'image de départ ramenée par le modèle : pas de dérive ; RANSAC à graine fixe
du modèle de la méthode, `geometry.rs` : translation, rotation seule, similitude, affine, homographie ; mêmes seuils
de confiance que le suivi de zone, arrêt après une image perdue ou trois douteuses de suite). Côté plugin :
`src/maskTrack.ts` (repères calque, source et lot ; tracé transformé, sommets et poignées ; format gardé, version 1 ;
images clés proposées), `src/tools/mask.ts`, `src/panel/mask.ts`. Banc : `worker/examples/mask_quality.rs`.

Suivre la caméra (`worker/src/camera/`) résout la caméra de chaque image et un nuage de points (pistes sur tout le
clip, matrice essentielle, PnP, ajustement de faisceaux), puis reprojette en 2D ce qu'on pose dans la scène :
méthodes `camera_solve` (`seen_ends` : seulement la première et la dernière image où chaque point est vu),
`camera_project` et `camera_plane`, décrites dans `docs/plan-suivi-complet.md` (§ 8.1) ; banc à vérité terrain
sans FFmpeg : `worker/examples/camera_quality.rs`. Côté plugin : `src/camera.ts` (réglages, résolution gardée
version 1, projection, choix de points, plan et rectangle, messages), `src/tools/camera.ts` (commande `camera`),
`src/panel/camera.ts`. Le panneau ne reçoit pas le nuage entier (un message fait 64 Ko au plus) : il demande les
points vus à l'image affichée (`camera-frame-get`) et la caméra de cette image, qui lui suffit pour dessiner la
grille du plan et y glisser le rectangle. Les sorties passent par `quadPinCommands` (`src/cornerPin.ts`) : coins en
pixels de la source du clip suivi, ramenés à la séquence par sa transformation, puis à la source du clip choisi.

Stabilisateur complet (`worker/src/stab/`, lot T3) : l'analyse (pistes sur tout le clip) est gardée dans le dossier
de travail, le plan (lissage, cadrage) est refait à chaque réglage sans relire les images, le rendu se fait en
couleur. Côté plugin : `src/stabOptions.ts` (réglages, ce qui sort en images clés), `src/stabMessages.ts` (points et
résumé entre le panneau et la logique, lasso), `src/stabRender.ts` (lots d'images RGBA, `media.encode`, testé avec un
faux hôte), `src/tools/stabilize.ts` et `src/panel/stabilize.ts`. Méthodes du programme natif :

- `stab_analyze` `{frames, key, detailed?}` (lot en gris) → `frames`, `width`, `height`, `tracks` ; garde l'analyse
  sous `key` (fichier `stab/<empreinte>.json`) ;
- `stab_points` `{key, t}` (`t` en secondes du clip) → `analyzed`, et les points de l'image la plus proche : `id` de
  la piste, `x`, `y` de 0 à 1, `agrees` (faux : bouge autrement que le décor) ;
- `stab_solve` `{key, settings}` → `keyframes`, `corrections` (comme `stabilize`, si `keyframes`), `zoom`,
  `needed_zoom`, `zoom_capped`, `unreliable`, `readout`, `cropped` et `uncovered` (0 à 1). `settings` : `method`
  (`position`, `similarity`, `perspective`, `mesh`), `smoothing` (0 à 1), `locked`, `keep_scale`, `framing`
  (`none`, `crop`, `auto`, `synthesize`), `max_zoom` (1 à 1,5), `extra_zoom` (0 à 0,5), `rolling_shutter`,
  `synth_range` (1 à 15), `feather` (0 à 100 px), `removed` (pistes retirées) ;
- `stab_estimate` `{key, settings, width, height}` → `seconds_per_frame`, mesuré sur des images de bruit ;
- `stab_render` `{key, settings, frames, from, to, offset, rate, progress?}` (lot en RGBA, `from`/`to` en temps du
  média, instant du clip = (instant du média − `offset`) / `rate`) → `raw` (images RGBA pour `media.encode.append`),
  `count`, `width`, `height` (côtés pairs), `first_time`, `last_time`.

Sans analyse gardée sous `key`, `stab_solve`, `stab_estimate` et `stab_render` répondent `no_analysis` : le plugin
relance l'analyse.

La caméra 3D (`worker/src/camera/`, lot T6, pas encore branchée dans le plugin) résout la caméra de chaque image et un
nuage de points (pistes sur tout le clip, matrice essentielle, PnP, ajustement de faisceaux), puis reprojette en 2D
ce qu'on pose dans la scène : méthodes `camera_solve`, `camera_project` et `camera_plane`, décrites dans
`docs/plan-suivi-complet.md` (§ 8.1) ; banc à vérité terrain sans FFmpeg : `worker/examples/camera_quality.rs`.

Le programme ne lit que les fichiers du dossier `BOBINE_WORK_DIR` : un chemin absolu ou qui contient `..` est
refusé (`bad_path`). Il avance la progression ligne par ligne et s'arrête quand stdin se ferme.

## Développer

Il faut Node 22.12 ou plus récent, pnpm et Rust (stable). Le SDK (0.5.0 ou plus récent : `native.call`,
`media.frames`, `media.thumbnail`, `post`, commandes d'effets) n'est pas encore sur npm : clone-le à côté de ce dépôt, la dépendance pointe vers
`../bobine-plugin-sdk`. La CI le prend à un commit fixé dans `.github/workflows/`.

```sh
git clone https://github.com/evanosm/bobine-plugin-sdk.git
(cd bobine-plugin-sdk && pnpm install && pnpm build)
git clone https://github.com/evanosm/bobine-trackine.git
cd bobine-trackine
pnpm install
pnpm build      # logique JS + programme natif de ta machine dans package/
pnpm check      # règles de Bobine sur package/ (bobine-plugin check)
pnpm test       # tests du plugin
(cd worker && cargo test)
```

`package/bobine.json` ne déclare que les programmes natifs présents : un dossier de développement n'a que celui de
ta machine. `pnpm build:js` reconstruit seulement la logique.

### Essayer dans Bobine

1. Dans Bobine, menu **Plugins > Charger une extension en développement…**, puis choisis le dossier `package/`
   (pas la racine du dépôt).
2. Pose une vidéo sur la timeline, sélectionne-la, puis lance **Stabiliser le plan** depuis le menu Plugins.
3. Pour le suivi, ajoute un texte au-dessus de la vidéo, sélectionne-le, puis lance **Accrocher le texte** (ou ouvre
   l'onglet Trackine de la bibliothèque : il suit le clip sélectionné).
4. Pour suivre des points, sélectionne la vidéo, ouvre l'onglet Trackine, choisis l'outil « Suivre des points »,
   ajoute un point, glisse-le sur un détail contrasté, puis analyse en avant.
5. Pour suivre un masque, dessine un masque sur la vidéo dans l'Inspector, ouvre l'onglet Trackine, choisis l'outil
   « Suivre le masque », la méthode, analyse en avant, puis « Appliquer ».

Après `pnpm build`, désactive puis réactive le plugin dans « Mes extensions » : le programme natif est relancé au
prochain appel. Son stderr arrive dans le journal de Bobine.

Sans clic, depuis le dépôt de Bobine (dossier de configuration isolé, voir `docs/agent/captures.md` là-bas) : écrire
`<EDITOR_CONFIG_DIR>/data/extensions/extensions.json` avec une source `{"type": "dev", "path": ".../package"}`, puis
lancer `pnpm tauri dev` avec `VITE_CAPTURE_MEDIA=<vidéo>` et
`VITE_CAPTURE_OPEN=run:plugin.genez.trackine.stabilize` (ou `textanim,run:plugin.genez.trackine.follow` pour poser
un texte sélectionné puis le suivre).

## Publier une version

1. Monte la version dans `bobine.json` (et `package.json`), commite.
2. Pousse un tag `v<version>` (par exemple `git tag v1.1.0 && git push origin v1.1.0`). La CI `release.yml` compile le
   programme natif pour macOS arm64 et x64, Linux x64 et Windows x64, assemble un seul paquet
   `genez.trackine-<version>.bobine-ext` qui les contient tous, le vérifie avec `bobine-plugin check` et le joint à
   la GitHub Release du tag.
3. Télécharge le paquet de la release et décompresse-le dans un dossier, puis publie-le sur la marketplace depuis le
   poste admin de `genez-suite-web` (clé de signature dans `~/.genez/extensions-signing/`, clés Supabase dans
   `.dev.vars`) ; `--dry-run` construit et signe sans rien envoyer :

   ```sh
   mkdir -p /tmp/trackine-1.1.0 && cd /tmp/trackine-1.1.0
   gh release download v1.1.0 --repo evanosm/bobine-trackine --pattern '*.bobine-ext'
   unzip genez.trackine-1.1.0.bobine-ext -d paquet
   cd ~/Documents/dev/genez-suite-web
   node scripts/publish-extension.mjs /tmp/trackine-1.1.0/paquet
   ```

Le script refuse de republier une version existante. Par l'API (`bobine-plugin publish`), un programme natif n'est
accepté que d'un compte admin (rôle admin, second facteur, session de moins de 12 h). Un dossier issu de `pnpm build` n'a que le programme de ta machine : publie toujours le paquet de la CI.

## Licence

Licence MIT, copyright (c) 2026 Genez (voir `LICENSE`). Le moteur repris de Bobine est publié sous la même licence.
