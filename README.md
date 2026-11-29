# Trackine

Plugin de suivi et de stabilisation 2D pour [Bobine](https://genez.app/bobine), l'éditeur vidéo de Genez.
Identifiant : `genez.trackine`. Demande Bobine 0.6.6 ou plus récente (`history.undo` pour les panneaux ; panneau sur la
scène, `ui.openPanel` ; effet
`corner_pin`, masques, `media.thumbnail`, `plugin.post`, `native.stop`, progression).

## Ce qu'il fait

Cinq commandes, dans le menu Plugins, la palette (Ctrl+K) et le clic droit sur un clip, et **une seule entrée
Trackine** dans la bibliothèque : elle ouvre l'espace de suivi, qui prend la place de l'image de la Scène. Tout
suivi se règle dans l'espace :
« Suivre », « Suivre le masque » et « Suivre la caméra » l'ouvrent sur le clip ; « Stabiliser le plan » et
« Accrocher le texte » calculent tout de suite avec les réglages de « Mes extensions », et leur notification de fin
rappelle que l'espace va plus loin.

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

  La commande ouvre l'espace de suivi sur le clip, outil « Points », à la tête de lecture. Sur un texte, elle l'ouvre
  sur **Accrocher le texte** (ci-dessous).
- **Stabiliser le plan.** Prend le clip vidéo sélectionné (sinon celui sous la tête de lecture), mesure le
  mouvement de la caméra à chaque image et propose des images clés de position, de rotation et d'échelle qui
  annulent le tremblement (caméra fluide), ou tout mouvement (caméra fixe, comme sur un pied). L'image est
  légèrement agrandie pour cacher les bords (150 % au plus).

  Dans l'espace de suivi, le stabilisateur complet : quatre **méthodes** (position ; position, échelle, rotation ;
  perspective ; déformation locale, une grille de chemins de caméra lissés ensemble), **garder l'échelle** (les zooms
  restent), quatre **cadrages** (stabiliser seulement, recadrer en bandes noires, recadrer et agrandir, synthétiser
  les bords avec les images voisines, raccord adouci et nombre d'images réglables), agrandissement en plus, **analyse
  détaillée** (plus de points), **obturateur roulant** (l'image qui ondule est redressée, vitesse de lecture estimée).
  « Analyser » montre les **points suivis** sur l'image ; on en entoure au lasso et on les retire (un objet qui passe),
  la stabilisation les ignore. L'analyse est gardée : changer un réglage ou retirer des points ne refait que le
  lissage, et l'espace dit aussitôt ce que donnera le réglage (images clés ou rendu, agrandissement, part de l'image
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
  clés du tracé comprises dans la plage suivie sont remplacées, les autres gardées. La commande ouvre l'espace
  de suivi sur le masque choisi en dernier (sinon le premier) ; l'analyse se lance de là.
- **Suivre la caméra.** Résout la caméra 3D du clip vidéo (sa rotation, sa position et sa focale à chaque image)
  et un nuage de points du décor, sur toute la durée du clip. La commande ouvre l'espace de suivi (outil
  « Caméra ») ; l'analyse se lance et tout le reste se fait de là : on choisit des points du décor, puis
  on pose **un nul par point** (position, taille et roulis apparents à chaque image) ou **un clip sur un plan** du
  décor (le sol, un mur : trois points ou plus), par l'effet « coins » du clip choisi. Une caméra sur pied est
  reconnue : rotation seule, des nuls mais pas de plan.

Dans l'espace de suivi seulement, l'outil **Surface** : on glisse les quatre coins d'une surface plane (un
écran, une affiche, un panneau) sur l'image, Trackine la suit image par image en perspective, en avant ou en
arrière depuis l'image affichée, une image ou jusqu'au bout. Corriger un coin à une image relance le suivi depuis
là. Sorties : **les coins d'un clip** (le clip choisi recouvre la surface : remplacer un écran), **un nul au
centre** (position, taille et rotation de la surface) ou **un masque de ce clip** (un masque fixe déjà dessiné
sur le clip suivi épouse la surface à chaque image).

Dans tous les cas, Bobine montre la proposition sur la timeline : tu l'appliques ou tu l'annules. Une fois
appliquée, c'est une étape de l'historique (« Trackine : Stabiliser le plan »), annulable, et les images clés sont
ordinaires : visibles et modifiables comme les autres. L'animation existante de la position, de la rotation et de
l'échelle du clip est remplacée.

**Espace de suivi** (panneau `workspace`, nommé « Trackine », posé sur la Scène, bord à bord ; la timeline de
Bobine reste visible dessous, Bobine ajoute un en-tête avec « Revenir au montage »). C'est le seul endroit où l'on
suit. Il s'inspire des logiciels de suivi professionnels (un suivi = un calque, des onglets de paramètres) :

- **en haut, une barre d'outils fine** : les outils d'édition (Choisir, Ajouter un point, Dessiner une surface,
  Déplacer l'image, Zoom), le suivi groupé comme une barre de lecture (en arrière, une image en arrière, une image en
  avant, en avant, arrêter), le zoom et « Ajuster », puis, à droite, le calcul en cours (outil et clip, progression,
  temps restant, Annuler), visible même sans clip choisi ;
- **à gauche, les calques** du clip, sous son nom : un calque par suivi (Points, Surface, Caméra, Stabilisation, un
  par masque du clip ; Accrocher le texte, seul, pour un texte). Chacun a sa couleur (clic sur la pastille pour en
  changer), un nom modifiable (double-clic, ou Entrée sur la ligne), un œil (montrer ou cacher sur l'image et dans
  la barre de temps), un cadenas (l'image ne le modifie plus, Suppr non plus) et sa plage suivie en numéros d'image
  (en ambre s'il a des images douteuses). « + » ajoute un calque (un de chaque type, un par masque), « − »
  supprime le calque choisi et son suivi (un second clic confirme, Échap renonce). Le calque choisi porte les
  réglages ;
- **au centre, l'image du clip**, bord à bord sur fond sombre (dans les deux thèmes) : ajustée à la zone, zoom à la
  molette et au pincement centré sous le pointeur, à l'outil Zoom (clic, Alt+clic pour reculer), déplacement à
  l'outil Déplacer, avec Espace tenue ou le bouton du milieu, « Ajuster » (ou 0) pour revenir. Ce que suit le calque
  choisi est tracé en traits de 1 px à sa couleur, poignées carrées. Pendant qu'on glisse un point, un coin ou un
  tracé, une loupe (quatre fois l'image affichée, pixels non lissés, croix sur le pixel visé) suit le pointeur sans
  le cacher. Les cibles font 24 px à l'écran à tout zoom ;
- **dessous, la barre de temps** : l'image affichée (← et → une image, Maj pour dix), les numéros d'image, une ligne
  par calque visible avec sa plage suivie (celle du calque choisi en plein, ses images posées à la main en losanges),
  puis la courbe de confiance du calque choisi, le seuil en pointillés et les images douteuses ;
- **en bas, trois onglets de paramètres** et « Appliquer » au bout, toujours à portée : **Suivi** (comment on
  suit : avant comparaison, flou, sous-pixel, adapter le motif, seuil et ce qu'on fait dessous, taille du motif et
  de la zone de recherche du point choisi ; modèle de mouvement d'un masque ; focale et détail de la caméra ;
  préréglage, méthode et caméra du stabilisateur), **Ajuster** (corriger une image : point choisi et sa position
  X/Y à l'image affichée, ajouter ou retirer un point ; reposer la surface ; points de la caméra choisis ; points du
  stabilisateur retirés) et **Sortie** (type, cible, X/Y, rotation, échelle pour les points ; type, cible, masque
  pour la surface ; cadrage du stabilisateur…). Aucune phrase d'aide permanente : l'aide est dans les infobulles.

Clavier, quand l'espace a le focus :

| Touche                 | Effet                                                                   |
| ---------------------- | ----------------------------------------------------------------------- |
| V, A, S, H, Z          | Choisir, Ajouter un point, Dessiner une surface, Déplacer l'image, Zoom |
| T, Maj+T               | Suivre en avant, en arrière, jusqu'au bout du clip                      |
| G, Maj+G               | Suivre une seule image en avant, en arrière                             |
| ←, →, Maj+←, Maj+→     | Image précédente, suivante ; dix images                                 |
| 0                      | Ajuster l'image à la vue                                                |
| Espace tenue           | Déplacer l'image                                                        |
| Suppr                  | Retirer le point choisi (ou les points pris au lasso)                   |
| Échap                  | Abandonner ce qui est en cours, puis revenir au montage                 |
| Ctrl/Cmd+Z             | Annuler la dernière étape de l'espace, sinon celle du montage           |
| Ctrl/Cmd+Maj+Z, Ctrl+Y | Refaire                                                                 |
| ?, F1                  | Ouvrir ou fermer l'aide                                                 |

Ces lettres sont libres dans Bobine (V y choisit aussi l'outil de sélection) ; Ctrl/Cmd avec une autre touche n'est jamais
retenu. La caméra et le stabilisateur s'analysent d'un coup sur tout le clip : seul « Suivre en avant » (T) sert.
La table qui fait foi est `KEY_BINDINGS` (`src/stageGeometry.ts`) : le clavier la lit, la fiche de l'aide l'affiche.

**Accueil et aide** (2.3). À la première ouverture de l'espace sur un clip vidéo, un accueil en cinq étapes se pose
sur la vraie interface : calques, image, barre d'outils, barre de temps, onglets et « Appliquer ». Chaque étape
assombrit le reste et laisse la zone cliquable pour essayer tout de suite ; le texte suit la méthode (poser, suivre,
vérifier et appliquer) et cite les touches lues dans la table. → et Entrée avancent, ← recule, Échap ou « Passer »
ferment l'accueil pour de bon (sans fermer l'espace) ; une zone cachée (barre de temps d'un texte) est passée.
L'accueil vu est noté dans le navigateur de l'iframe (`trackine.guide`, numéro de version : le monter le remontre
une fois après un gros changement) ; sans stockage, il se montre une fois par session. Le bouton « ? » au bout de la
barre d'outils (ou ?, F1) ouvre l'aide, un volet à droite : « Revoir l'accueil », la méthode, une fiche par outil
(quand s'en servir, comment, pièges : surface plane seulement, 64 Mo à télécharger et environ 0,6 s par image pour
le masque par IA…), les raccourcis et l'adresse de ce README (en texte : le bac à sable n'ouvre pas de lien). Un
clip sans rien de posé dit en une ligne, sous ses calques, par où commencer.

Annuler, refaire : l'espace a sa propre pile d'étapes (100 au plus, par clip). Une étape : un geste sur l'image
(poser, glisser ou supprimer un point, un coin de surface, un tracé de masque corrigé ; un glissé compte pour une
seule étape, avec la réanalyse qu'il relance), un calque ajouté, supprimé (avec son suivi), renommé, recoloré,
caché ou verrouillé, un réglage changé (une saisie dans un même champ fait une étape), une analyse (son résultat
s'annule d'un bloc). L'analyse de toute la caméra ou de tout le plan (stabilisateur) et « Appliquer » ne font pas
d'étape : la proposition appliquée est dans l'historique de Bobine. Les choix de sortie des points, de la surface et
de la caméra non plus. Quand la pile est vide, Ctrl/Cmd+Z passe à Bobine (`history.undo`, Bobine 0.6.6) : on annule
le montage sans quitter l'espace ; une Bobine plus ancienne le dit une fois. Dans un champ (nom d'un calque,
nombre), Ctrl/Cmd+Z reste l'annulation de la saisie.

L'espace part de la tête de lecture si elle est sur le clip (du début sinon) et la suit quand elle bouge sur ce
clip ; choisir un autre clip dans la timeline le montre, désélectionner ne change rien. Un réglage sans effet
disparaît (le lissage d'une caméra fixe). Le calcul est mené par la logique du plugin : il continue espace fermé et
reste visible quand on y revient.

Points, dans l'espace : un calque Points vide s'ouvre sur l'outil « Ajouter un point » ; un clic sur l'image pose
un point (4 au plus) et le laisse glisser aussitôt ; avec « Choisir », un clic ne saisit que les points posés. Les
points sont dessinés à l'image affichée (motif en trait plein, zone de recherche en pointillés, attache en croix ; un
point sans position à cette image est estompé, à sa position la plus proche). Glisser un point le place, glisser un
coin du point choisi change la taille de son motif ou de sa zone, Alt et glisser décale l'attache. « Ajouter un
point » (onglet Ajuster) le pose au milieu de ce qu'on voit, « Retirer le point » (ou Suppr) ; on y corrige aussi
sa position X/Y à l'image affichée. Puis les boutons de suivi de la barre d'outils (ou T et G). Réglages du suivi :

| Réglage            | Défaut  | Effet                                                                                                                |
| ------------------ | ------- | -------------------------------------------------------------------------------------------------------------------- |
| Avant comparaison  | flouter | Rien, flouter (rayon en pixels de l'image analysée, 2 par défaut) ou accentuer (motif peu contrasté).                |
| Sous-pixel         | oui     | Position au centième de pixel ; sans lui, au pixel près.                                                             |
| Adapter le motif   | non     | Le motif mélange celui du départ et le dernier retrouvé, aux images sûres (90 % et plus) : suit un objet qui change. |
| Seuil de confiance | 80 %    | En dessous, la règle suivante s'applique.                                                                            |
| Sous le seuil      | adapter | Adapter le motif à ce qui est trouvé, s'arrêter (rien d'inventé), continuer, ou prolonger le mouvement.              |

Masque, dans l'espace : un calque par masque du clip, et le modèle de mouvement (onglet Suivi), gardé avec le suivi
(défaut : position, échelle et rotation). Le tracé est dessiné sur l'image à la tête de lecture : plein une fois
suivi, estompé là où l'image est douteuse, en pointillés là où il vient encore du projet. Les quatre boutons
de suivi partent de l'image affichée ; la courbe de confiance montre la ressemblance de la zone à celle du départ
(un trait sous la courbe marque une image douteuse). Glisser le tracé entier le corrige à cette image : s'il avait été
analysé après, l'analyse repart de là. « Appliquer » propose les images clés du tracé.

Masque par IA (Bobine 0.6.6 ou plus) : le modèle « IA (contour de l'objet) », à côté des modèles géométriques,
redessine le contour de l'objet à chaque image (EdgeTAM, sur la machine, rien n'est envoyé). Le masque dessiné à
l'image affichée dit quel objet suivre ; « Sommets » règle le tracé redessiné (16, 32 par défaut, 64). Avant le
premier usage, l'espace dit la taille à télécharger (64 Mo sur un Mac Apple : le modèle et le moteur ONNX Runtime) ;
« Télécharger » laisse Bobine demander l'accord, télécharger, vérifier et garder les fichiers. « Suivre le contour »
(ou T) analyse de l'image affichée à la fin du clip, avec la carte « En cours » et Annuler habituelles, puis propose
les images clés du masque (le tracé est remplacé en entier). Avec une Bobine plus ancienne, le choix est grisé.

Surface, dans l'espace : « Poser la surface ici » place un rectangle au milieu de l'image affichée ;
glisser un coin le déplace seul, glisser l'intérieur déplace toute la surface. Les diagonales en pointillés se
croisent au centre (là où se pose le nul). Mêmes quatre boutons d'analyse et courbe de confiance (ressemblance
de la surface trouvée à celle posée) que pour les points. Réglages (onglet Suivi) : le **modèle** (position ;
position, échelle, rotation ; avec inclinaison ; perspective par défaut), la **recherche** d'un grand mouvement (6 %
du plus grand côté de l'image par défaut) et les **zones exclues** : l'outil « Exclure une zone » (C) pose les
sommets d'un polygone dans la surface (clic sur le premier ou double clic pour fermer, Suppr retire le dernier) ; la
zone est attachée à la surface et la suit (l'image d'un écran qui change, un reflet), elle apparaît en calque
enfant sous la surface, hachurée sur l'image, et se retire de là. Une surface cachée est portée par la prédiction
2 s au plus puis recalée quand elle revient : ces images sont dites à part (trait creux sur la barre de temps,
contour en tirets sur l'image, « Portée par la prédiction » dans Ajuster). Jamais revue, le suivi s'arrête à la
dernière image sûre et le dit ; « Retrouver la surface » la cherche alors dans les 4 secondes suivantes
(correspondances XFeat, téléchargées comme le masque par IA) et reprend le suivi classique de l'image où elle est
retrouvée. Sorties, d'après ce que Bobine sait faire : les coins d'un clip qui chevauche (effet `corner_pin`), un
nul au centre (Bobine 0.5), un masque fixe du clip suivi.

Caméra, dans l'espace :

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

Réglages des commandes, dans « Mes extensions » (ceux du suivi de points sont dans l'espace de suivi, gardés avec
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

- Espace de suivi : Bobine 0.6.4 rend les vignettes de `media.thumbnail` à 256 px de haut au plus et au dixième de
  seconde près. L'espace en demande à la taille affichée (jusqu'à 2160 px) et à l'image près : tant que Bobine
  garde ces bornes, l'image en grand est floue de près et passer d'une image à la suivante peut montrer la même
  vignette (trois images de suite à 30 im./s). L'analyse, elle, travaille sur les vraies images, à l'image près.
- L'espace annule ce qu'on y fait, et relaie Ctrl/Cmd+Z à Bobine quand il n'a plus rien à annuler. Un résultat
  d'analyse s'annule d'un bloc ; l'analyse de toute la caméra, celle du stabilisateur et « Appliquer » ne font pas
  d'étape dans l'espace (la proposition appliquée s'annule dans l'historique de Bobine).
- La barre de temps de l'espace ne déplace pas la tête de lecture de Bobine (le SDK ne sait pas la déplacer) ;
  l'inverse marche : la tête de lecture posée sur le clip y amène l'espace.
- Seul le calque choisi est tracé sur l'image ; les autres montrent leur plage dans la barre de temps. L'œil cache
  donc le tracé du calque choisi et la ligne d'un calque dans la barre de temps.
- Noms, couleurs, œil et cadenas des calques sont gardés dans le navigateur de Bobine, par projet et par clip, pas
  dans le projet : ils ne suivent pas le projet sur une autre machine.
- Un seul calque Points par clip (jusqu'à quatre points), une seule surface et une seule caméra : c'est ce que la
  logique garde. Le suivi n'a pas de choix de canal (il compare la luminance).

- Les images clés de la stabilisation ne savent faire qu'une similitude (déplacement, rotation, zoom) : perspective,
  déformation locale, obturateur roulant, recadrage en bandes noires et bords synthétisés passent par un rendu, qui
  n'est plus modifiable image par image (on le refait). Un rendu suit une vitesse constante du clip et plafonne à
  1920 px de large (taille des images que Bobine donne aux plugins). L'obturateur roulant est corrigé par un
  cisaillement par image, pas par bandes (brevet, `docs/plan-suivi-complet.md` § 13.1). Les points retirés sont
  gardés le temps d'une session. Une coupe dans le clip est traitée comme une image immobile.
- Images analysées à la cadence de la séquence, 30 par seconde au plus (moins au-delà de 100 s pour stabiliser, de
  66 s pour accrocher un texte). La stabilisation analyse en détail (960 px) par défaut quand tout le clip tient dans
  un lot de Bobine (environ 30 s en 16:9 à 30 im./s), sinon à 480 px ; un texte à 640 px. Le suivi d'un texte
  accepte un saut de 15 % de l'image entre deux images analysées.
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
- Les suivis (points, surface, masques, caméra) et l'analyse du stabilisateur sont gardés par le programme natif
  (clé : le clip et l'empreinte du média) pour les reprendre ou les corriger plus tard. Avec Bobine 0.6.6, ils vont
  dans le dossier de données du plugin (`BOBINE_DATA_DIR`) : ils restent d'une session à l'autre et après une mise
  à jour du plugin (avant, ils étaient perdus au redémarrage de Bobine). Bobine plafonne ce dossier à 1 Go et retire
  les plus anciens au-delà. Avec une Bobine plus ancienne, ils tiennent le temps d'une session. Les images clés
  appliquées, elles, restent dans le projet.
- Un clip à vitesse variable ou inversé : le suivi de points suppose une vitesse constante.
- « Un nul par point » demande une confirmation par nul (une proposition chacun).
- Suivi de masque : la zone suivie est une seule surface (un objet qui se plie ou se déforme n'est suivi qu'en
  moyenne), sans traversée d'occultation (le suivi s'arrête à la dernière image sûre). « Position » seule ne corrige
  pas le roulis d'une caméra à la main (1,7 px sur le banc). Une image clé du tracé avec courbe d'accélération est
  lue linéaire pour le tracé de départ. Une proposition prend 500 commandes au plus : au-delà (plus de 16 s à
  30 im./s), une image sur deux (ou plus) reçoit une image clé, et Trackine le dit. Un tracé dont le nombre de
  points change après l'analyse remet le suivi à zéro. Le visage (contour, repères) n'est pas encore suivi.
- Suivre une surface : une surface plane seulement (une affiche pliée ou un visage ne se suivent pas en
  perspective), luminance seule, analysée comme le suivi de points (960 px, 30 images par seconde au plus). Cachée
  plus de 2 s, elle s'arrête : « Retrouver la surface », ou la corriger à l'image où elle revient. Retrouver demande
  une surface texturée (60 correspondances cohérentes au moins) : un panneau presque uni ou une porte barrée par une
  rambarde n'est pas retrouvé plutôt que mal placé ; une fois retrouvée, la surface est au pixel près (1 à 2 px
  médians sur le banc, `docs/ia.md` § 8), et le suivi classique garde cet écart. Une surface retrouvée en partie hors
  de l'image ne se suit pas (le moteur demande les quatre coins dans l'image). La surface est gardée comme le suivi
  de points (même clé, marquée `|surface`).
- Masque suivi : seulement un masque fixe (non animé) déjà dessiné sur le clip suivi, à sa place à l'image affichée
  au moment d'appliquer ; ses poignées suivent la surface en perspective approchée. Un masque déjà animé, ou un
  masque qui doit suivre autre chose qu'une surface plane, relève de l'outil « Suivre le masque ». 490 images clés
  au plus (une commande chacune) : au-delà, une sur deux, puis une sur trois.
- Masque par IA : un objet par masque, contour redessiné à chaque image analysée (12 par seconde par défaut, images
  clés linéaires entre elles), environ 0,6 s par image sur le processeur d'un Mac M1 Pro. Le tracé remplace celui du
  masque (même nombre de sommets à chaque image clé, comme Bobine l'exige).
- Suivre la caméra : images de 960 px quand tout le clip tient dans un lot de Bobine (environ 30 s en 16:9 à
  30 im./s), sinon 480 px et 3 000 images au plus (cadence réduite au-delà de 100 s à 30 images par seconde).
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
src/tools/workspace.ts  logique de l'espace : l'ouvrir sur un clip et un outil (`focus`), résumer les suivis d'un clip
                   (ses calques), oublier le suivi d'un calque supprimé (`layer-clear`)
src/panel.ts       point d'entrée du panneau, la liste des outils
src/panel.html     la page de l'espace : barre d'outils, calques, image, barre de temps, onglets Suivi, Ajuster, Sortie
src/workspace/     espace de suivi : coquille (shell.ts : barre d'outils, calques, image zoomée et loupe, vignettes,
                   barre de temps, onglets, clavier, événements), interface d'un outil (tool.ts), un fichier par
                   outil (points, mask, surface, camera, stabilize, follow)
src/layers.ts      calques d'un clip : liste, ordre, nom, couleur, œil, cadenas, ajout et suppression (pur, testé)
src/undo.ts        annuler, refaire : pile des étapes de l'espace, mémoire des suivis de la logique (pur, testé)
src/tools/history.ts  logique : étapes marquées par l'espace, annuler et refaire les suivis gardés
src/jobCard.ts     calcul en cours dans la barre d'outils (progression, temps restant, Annuler)
src/stageGeometry.ts  zoom, déplacement, taille des vignettes, loupe, barre de temps, clavier (pur, testé)
src/workspaceMessages.ts  messages `open`, `focus`, `summary-get`, `summary`, `layer-clear` et résumé d'un suivi
                   (pur, testé)
src/*.ts           fonctions pures (modèle, trajectoires, suivi, sorties), testées dans test/
test/              tests du plugin (vitest)
worker/            programme natif en Rust : moteur de suivi et protocole 1 des programmes natifs de Bobine
scripts/build.mjs  assemble le dossier du plugin dans package/ (hors git)
scripts/quality/   plans de test à vérité terrain (FFmpeg) ; mesure : worker/examples/quality.rs
```

Ajouter un outil : côté logique, un fichier `src/tools/<outil>.ts` qui exporte `register<Outil>()` (calcul proposé par
`registerProposer`, commande par `registerCommand`, messages par `bobine.on("message")`) et une ligne dans `src/main.ts` ;
côté espace, un fichier `src/workspace/<outil>.ts` qui exporte un `PanelTool` (`tool.ts` : champs, dessin sur
l'image à la couleur du calque, barre de temps `timeline`, `analyze`, `dragging` pour la loupe, `removeSelected`,
`cancel`, `layer` s'il a plusieurs calques, bouton) et une ligne dans la liste de `src/panel.ts`. Ses champs HTML
vont dans `src/panel.html`, un `fieldset` `data-action` par onglet (Suivi, Ajuster, Sortie : un onglet sans
champs de l'outil est grisé), son action dans `Action` (`src/options.ts`), son calque dans `LayerKind`
(`src/layers.ts`) et son titre dans `JOB_TITLES` (`src/jobCard.ts`). L'outil reçoit l'image placée par la coquille
(`View` : `canvas = o + k · source`) : zoom et loupe ne lui demandent rien ; il compte ses cibles en `hitRadius`
(24 px à l'écran), lit l'outil d'édition dans `state.mode` et dessine à la couleur que la coquille lui passe. Tout
redessin passe par `drawFrame()`, regroupé à l'image suivante de l'écran (`requestAnimationFrame`).

Les calques se tirent des résumés de la logique (`summary`, redemandé après chaque changement de suivi) et de ce que
l'utilisateur a ajouté ; leur nom, leur couleur, l'œil et le cadenas sont gardés par clip dans le navigateur de
l'iframe (`localStorage`, rien s'il est refusé), pas dans le projet. Supprimer un calque envoie `layer-clear` :
la logique remet le suivi à vide (le programme natif le garde vide), puis renvoie le résumé.

Une commande envoie `open` (clip, outil, instant, masque) ; la logique garde la demande (`focus`, numérotée), l'envoie
et ouvre le panneau (`ui.openPanel`). L'espace qui démarre dit `hello` et reçoit la dernière demande : il ne compte
pas sur l'événement `panel`, qu'une iframe qui s'ouvre peut manquer. Les vignettes (`media.thumbnail`) sont demandées
à la hauteur affichée, par paliers (256 à 2160 px, jamais plus que la source), une à la fois (seule la dernière
voulue attend), gardées (48 au plus) ; l'image d'avant reste jusqu'à l'arrivée de la suivante.

Clavier : l'iframe de l'espace garde les touches frappées quand elle a le focus, Bobine ne les reçoit jamais.
L'espace gère donc Échap lui-même (il abandonne ce qui est en cours, sinon il ferme l'espace par `ui.closePanel`). Il
ne retient avec Ctrl/Cmd que Z (annuler, avec Maj : refaire) et Ctrl+Y (refaire), jamais dans un champ de saisie.

Annuler (`src/undo.ts`, pur et testé) : la pile de l'espace garde l'état local de chaque étape (calques, réglages,
calque choisi). Les suivis restent à la logique : avant d'envoyer un changement, l'espace marque l'étape
(`history-step`, un id unique) ; la logique (`src/tools/history.ts`) garde, à la première modification de chaque
suivi pendant cette étape, ses données complètes (les vues envoyées à l'espace sont allégées, on ne restaure jamais
depuis elles). Annuler (`history`, `undo`) remet ces données, les réécrit chez le programme natif (`track_save`)
et renvoie la vue ; refaire remet celles d'après. Un glissé et la réanalyse qu'il relance, ou une analyse et son
résultat, tombent dans la même étape. Une étape `null` (analyse de tout le clip, « Appliquer ») ne garde rien.

Le plugin demande les images à Bobine (`media.frames`, niveaux de gris), qui les décode et les écrit dans le dossier
de travail du programme natif. Le plugin passe ensuite le nom du lot au programme natif (`native.call`), reçoit de
la géométrie, en fait une trajectoire (`src/trajectory.ts` : position, rotation, échelle au fil du temps) et la pose
en images clés par `project.propose`, ou sur un objet nul par `project.createNull` (Bobine 0.5). L'espace ne propose
l'objet nul que si Bobine sait en créer (sonde sans effet, `src/nullObject.ts`).

Suivi de points : `src/points.ts` (le suivi et son format gardé, version 1), `src/trackPlan.ts` (taille et cadence
d'analyse, intervalle à lire), `src/pointOutputs.ts` (stabiliser, transformer, un nul par point),
`src/cornerPin.ts` (coins), `src/trackMessages.ts` (messages entre l'espace et la logique),
`src/panelGeometry.ts` (poignées). Les coins visent l'effet `corner_pin` de Bobine 0.6.4 : `src/cornerPin.ts` utilise
les types du SDK 0.5.0 (`AddEffect`, `PasteKeyframes`, `CopiedKeyframe`) et la proposition part par
`bobine.project.propose`. Aucune méthode de l'API ne dit sans effet visible si Bobine connaît
cet effet : l'option n'apparaît que si le manifeste exige Bobine 0.6.4 ou plus (lu depuis les fichiers du plugin)
ou si le projet contient déjà un effet `corner_pin`. Le manifeste demande 0.6.5 : elle est donc proposée.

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
| `track_save`    | `key`, `data` (objet JSON avec un champ `version` entier, 8 Mo au plus)                                                                                                                                                                                                                                                                                                                                                          | `true` ; écrit `tracks/<empreinte de la clé>.json` dans le dossier de données (`BOBINE_DATA_DIR`, sinon de travail)                                                                                                                            |
| `track_load`    | `key`                                                                                                                                                                                                                                                                                                                                                                                                                            | le `data` gardé sous cette clé, ou `null`                                                                                                                                                                                                      |
| `track_surface` | `frames`, `direction` (comme `track_points`), `steps` (facultatif), `corners` : les quatre coins `[x, y]` à l'image de départ (haut gauche, haut droite, bas droite, bas gauche), en pixels de ces images ; facultatifs : `motion` (`translation`, `similarity`, `affine`, `perspective` par défaut), `exclude` (polygones dans la surface, même image), `search` (rayon en pixels du lot)                                       | `start`, `frames` : par image suivie, `t`, `corners`, `confidence` (0 à 1, ressemblance à la surface de départ), `state` (`reliable` ou `doubtful`) ; `lost` si le suivi s'arrête avant la fin                                                 |
| `track_mask`    | `frames`, `direction`, `steps` (comme `track_points`), `outline` (tracé aplati, `[{x, y}]` en pixels de ces images, à l'image de départ), `method` (`position`, `rotation`, `similarity`, `affine`, `perspective`)                                                                                                                                                                                                               | `start`, `points` (points suivis), `lost`, `frames` : par image suivie, `t`, `m` (modèle départ → image, homographie 3 × 3 rangée par lignes), `confidence` (0 à 1), `state` (`reliable`, `doubtful`)                                          |

Suivre une surface (`worker/src/surface.rs`, méthode `track_surface`) : le suivi de zone en mode `Planar`
(`region.rs` : points Lucas-Kanade pris à 9 px des bords de la surface, homographie par RANSAC) donne le mouvement
d'une image à la suivante, puis un recalage direct de toute la surface contre l'image de départ (Gauss-Newton sur
les 8 coefficients de l'homographie, plus un gain et un décalage de luminosité, écarts pondérés) retire la dérive.
Côté plugin : `src/surface.ts` (format gardé version 1, vue de l'espace, messages, homographie, centre, masque
déformé), `src/tools/surface.ts`, `src/workspace/surface.ts`. Banc : `worker/examples/surface_quality.rs`.

Suivi de masque : `worker/src/mask.rs` (points de Shi-Tomasi dans le tracé, loin du bord ; Lucas-Kanade aller-retour
d'image en image, puis recalage contre l'image de départ ramenée par le modèle : pas de dérive ; RANSAC à graine fixe
du modèle de la méthode, `geometry.rs` : translation, rotation seule, similitude, affine, homographie ; mêmes seuils
de confiance que le suivi de zone, arrêt après une image perdue ou trois douteuses de suite). Côté plugin :
`src/maskTrack.ts` (repères calque, source et lot ; tracé transformé, sommets et poignées ; format gardé, version 1 ;
images clés proposées), `src/tools/mask.ts`, `src/workspace/mask.ts`. Banc : `worker/examples/mask_quality.rs`.

Suivre la caméra (`worker/src/camera/`) résout la caméra de chaque image et un nuage de points (pistes sur tout le
clip, matrice essentielle, PnP, ajustement de faisceaux), puis reprojette en 2D ce qu'on pose dans la scène :
méthodes `camera_solve` (`seen_ends` : seulement la première et la dernière image où chaque point est vu),
`camera_project` et `camera_plane`, décrites dans `docs/plan-suivi-complet.md` (§ 8.1) ; banc à vérité terrain
sans FFmpeg : `worker/examples/camera_quality.rs`. Côté plugin : `src/camera.ts` (réglages, résolution gardée
version 1, projection, choix de points, plan et rectangle, messages), `src/tools/camera.ts` (commande `camera`),
`src/workspace/camera.ts`. L'espace ne reçoit pas le nuage entier (un message fait 64 Ko au plus) : il demande les
points vus à l'image affichée (`camera-frame-get`) et la caméra de cette image, qui lui suffit pour dessiner la
grille du plan et y glisser le rectangle. Les sorties passent par `quadPinCommands` (`src/cornerPin.ts`) : coins en
pixels de la source du clip suivi, ramenés à la séquence par sa transformation, puis à la source du clip choisi.

Stabilisateur complet (`worker/src/stab/`, lot T3) : l'analyse (pistes sur tout le clip) est gardée dans le dossier
de travail, le plan (lissage, cadrage) est refait à chaque réglage sans relire les images, le rendu se fait en
couleur. Côté plugin : `src/stabOptions.ts` (réglages, ce qui sort en images clés), `src/stabMessages.ts` (points et
résumé entre l'espace et la logique, lasso), `src/stabRender.ts` (lots d'images RGBA, `media.encode`, testé avec un
faux hôte), `src/tools/stabilize.ts` et `src/workspace/stabilize.ts`. Méthodes du programme natif :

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
   Trackine dans la bibliothèque : il prend le clip sélectionné).
4. Pour suivre des points, sélectionne la vidéo, ouvre Trackine dans la bibliothèque (calque Points, outil
   « Ajouter un point »), clique sur un détail contrasté, puis T (suivre en avant).
5. Pour suivre un masque, dessine un masque sur la vidéo dans l'Inspector, ouvre Trackine, « + » puis le masque,
   règle le modèle (onglet Suivi), T, puis « Appliquer ».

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
