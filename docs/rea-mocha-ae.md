# Rétro-ingénierie documentée : Mocha et After Effects

Périmètre : sources publiques uniquement (manuels, aides en ligne, articles scientifiques, brevets publiés, état de
l'art ouvert). Aucune analyse de binaire d'Adobe ou de Boris FX, et aucune n'est à faire.

Objectif : orienter les moteurs de Trackine (suivi de zone et de surface, suivi de points, stabilisateur, caméra 3D).

## 0. Avertissements de méthode

- Première rédaction de mémoire, puis vérification en ligne le 2026-11-29 (Google Patents, recherche web) des points
  marqués « vérifié ». Le reste (URL, numéros, dates) est à revérifier avant de s'y appuyer ; les mentions « à vérifier »
  le rappellent aux endroits les plus fragiles.
- Les statuts de brevet sont des ESTIMATIONS : date de dépôt (ou de priorité) + 20 ans, sans compter les ajustements de
  durée (PTA aux États-Unis, qui peuvent ajouter des mois ou des années) ni les déchéances pour non-paiement des
  annuités. Seul Google Patents (onglet « Légal ») ou le registre de l'office donne l'état réel.
- Règle ferme : un brevet EN VIGUEUR, ou dont l'état n'est pas établi, ne s'implémente pas tel que revendiqué. Un
  brevet expiré, ou une technique publiée dans un article sans brevet, peut se réimplémenter librement (le droit
  d'auteur sur le code d'autrui, lui, reste à respecter : on réimplémente à partir de l'article, jamais d'un code
  copié sous licence incompatible).
- Ce que font réellement Mocha et After Effects à l'intérieur n'est PAS publié. Tout « algorithme probable » ci-dessous
  est une déduction à partir du comportement documenté et de la littérature, pas un fait.

## 1. Mocha (Boris FX, ex-Imagineer Systems) : suivi planaire

### 1.1 Ce que fait l'outil (d'après la documentation publique)

Sources : documentation Mocha Pro, https://borisfx.com/documentation/ (section Mocha Pro, « Tracking » et
« Tracking Parameters »), tutoriels officiels de la chaîne Boris FX.

Principe : au lieu de suivre des points, on dessine une ou plusieurs formes (splines X-Spline ou Bézier) autour d'une
surface plane, et Mocha estime pour chaque image le mouvement de TOUTE la texture contenue dans la forme. Le résultat
est une transformation de plan, pas un nuage de points. C'est ce qui le rend robuste aux reflets, au flou et aux
occultations partielles : l'information vient de milliers de pixels, pas de dix coins.

Notions :

- Calque (layer) : une forme plus la piste de son plan. Plusieurs calques peuvent coexister (premier plan, arrière-plan).
- Surface : un quadrilatère (4 coins) posé par l'utilisateur sur le plan suivi. Il est transporté par la transformation
  du calque. Il sert à exporter des données de corner pin ou à faire du « insert ». La surface est une visualisation et
  un export du plan, pas un deuxième suivi. Le calque définit ce qui est suivi, la surface définit où on pose le
  résultat. Elle peut être alignée sur une zone qui n'est pas dans la forme (par exemple un écran dont seule la
  bordure texturée est suivie).
- Suivi en avant et en arrière : boutons de lecture arrière et avant depuis n'importe quelle image clé de départ. On
  peut suivre depuis le milieu d'un plan dans les deux sens.

### 1.2 Réglages (onglet Track, Motion, Search area, Advanced)

Les noms ci-dessous sont ceux de l'interface de Mocha Pro ; la version exacte de l'interface est à revérifier.

| Réglage                                                                         | Rôle documenté                                                                              | Remarque pour Trackine                                                                                                                    |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Input Clip / Channel                                                            | Image analysée ; canal Auto Channel, Luminance, Red, Green, Blue, Depth                     | Auto Channel choisit le canal le plus contrasté. Trackine est en niveaux de gris fixes.                                                   |
| Pre-Filter / Preprocessing (Min % Pixels Used, Smoothing Level, Use Pre-Filter) | Prétraitement (contraste, flou) avant l'estimation                                          | Le « Smoothing Level » règle la finesse de la pyramide spatiale ; il sert à la fois à l'anti-bruit et à élargir le bassin de convergence. |
| Motion : Translation, Scale, Rotation, Shear, Perspective                       | Cases à cocher : degrés de liberté autorisés                                                | Modèles emboîtés (translation, similitude, affine, homographie). Désactiver des paramètres contraint le modèle.                           |
| Search Area : Horizontal / Vertical, Angle, Zoom %                              | Fenêtre de recherche de l'initialisation par image                                          | Correspond à la plage de mouvement inter-images supposée.                                                                                 |
| Large Motion                                                                    | Option pour les mouvements rapides                                                          | Probablement une pyramide plus profonde ou un balayage grossier avant l'affinage. Non publié.                                             |
| Min % Pixels Used                                                               | Fraction minimale de pixels de la forme que l'algorithme doit utiliser                      | Sélection robuste : seuls les pixels les mieux explicatifs entrent dans l'estimation. Voir 1.4.                                           |
| Smoothing Level                                                                 | Lissage de l'image avant suivi                                                              | Voir ci-dessus.                                                                                                                           |
| Track Individual Fields                                                         | Suit chaque trame entrelacée séparément                                                     | Hors périmètre pour Trackine (contenu progressif).                                                                                        |
| Angle / Zoom ranges                                                             | Plages de recherche en rotation et en échelle                                               | Équivalent d'une initialisation multi-hypothèses.                                                                                         |
| Exclusion (Layers Above, Exclude from track)                                    | Zones à ne pas suivre (objet qui passe devant)                                              | Un second calque peut servir de masque d'exclusion pour le premier : ses pixels sont retirés de l'estimation.                             |
| Adjust Track                                                                    | Mode de correction manuelle : l'utilisateur déplace les coins de la surface, Mocha réajuste | Voir 1.5.                                                                                                                                 |
| Auto Track / Keyframing                                                         | Suivi image par image avec points clés de la forme                                          | Voir 1.6.                                                                                                                                 |

### 1.3 Comportement à l'occultation et à la dérive

Ce que la documentation et les tutoriels décrivent :

- Mocha NE s'arrête PAS quand le plan est partiellement caché : il continue avec les pixels visibles (d'où l'intérêt
  de « Min % Pixels Used » bas), puis la forme peut dériver. L'utilisateur corrige alors avec Adjust Track et relance.
- Il n'y a pas de « perdu » binaire documenté. L'outil produit toujours une transformation, c'est à l'utilisateur de
  juger visuellement et de réparer (méthode image clé, retour en arrière, suivi bidirectionnel).
- Un calque d'exclusion permet de dire explicitement quelle zone mobile ignorer, au lieu de laisser l'estimateur robuste
  la traiter en aberrante.

### 1.4 Algorithme publié le plus probable

Ce qui est établi publiquement :

- Imagineer Systems a été fondée par Allan Jaenicke et Philip McLauchlan (doctorat à Oxford, Active Vision Lab, puis
  Surrey). Ils ont publié des travaux sur la mise en correspondance dense et l'optimisation d'alignement d'images,
  notamment : P. McLauchlan et A. Jaenicke, « Image mosaicing using sequential bundle adjustment », Image and Vision
  Computing 20 (2002), et BMVC 2000 (version conférence). Cet article aligne des images en optimisant directement un
  critère photométrique sur des plans (homographies), avec un ajustement séquentiel. URL à vérifier :
  https://www.sciencedirect.com/science/article/pii/S0262885602000739 (hypothèse de DOI).
- P. McLauchlan, « The Variable State Dimension Filter applied to surface-based structure from motion », rapport de
  Surrey, 1999 : méthode de structure depuis le mouvement séquentielle (utile pour la section 4, caméra 3D).
- Le suivi planaire de Mocha est décrit publiquement (marketing et brevet éventuel) comme un suivi « de texture
  planaire », pas de points : cela correspond à l'alignement direct d'image (« direct methods ») plutôt qu'à des
  correspondances de caractéristiques.

Hypothèse la plus probable (NON PUBLIÉE, déduite) : minimisation d'un écart photométrique (SSD ou variante robuste)
entre la région du plan dans l'image de référence et sa version déformée dans l'image courante, sur un modèle de
mouvement paramétrique (translation, similitude, affine, homographie), résolu par une descente de type Gauss-Newton
ou Levenberg-Marquardt, sur pyramide, avec sélection des meilleurs pixels (Min % Pixels Used) et pondération robuste.
Le réglage « Min % Pixels Used » correspond très probablement à un tri des résidus avec rejet d'une fraction des pires
pixels, c'est-à-dire à un moindres carrés « tronqués » (least trimmed squares), ce qui est cohérent avec les M-estimateurs.

État de l'art ouvert le plus proche (réimplémentable librement) :

1. Lucas et Kanade 1981, alignement par moindres carrés avec dérivées de l'image.
2. S. Baker et I. Matthews, « Lucas-Kanade 20 Years On: A Unifying Framework », IJCV 56(3), 2004,
   https://www.ri.cmu.edu/pub_files/pub3/baker_simon_2004_1/baker_simon_2004_1.pdf. Le variant inverse compositionnel
   précalcule la hessienne sur le gabarit : coût par itération quasi nul. C'est le candidat naturel pour un suivi de
   surface contre l'image de référence.
3. S. Benhimane et E. Malis, « Real-time image-based tracking of planes using Efficient Second-order Minimization »,
   IROS 2004 (ESM), https://hal.inria.fr/inria-00352095. Convergence quadratique sans calculer la hessienne, bassin
   plus large que Gauss-Newton. Brevet : aucun connu de l'auteur ; à vérifier (l'INRIA est titulaire de nombreux
   dépôts autour de Malis).
4. G. Evangelidis et E. Psarakis, « Parametric image alignment using enhanced correlation coefficient maximization »,
   IEEE TPAMI 30(10), 2008. Critère invariant au gain et au biais (corrélation normalisée), implémenté dans OpenCV
   (`findTransformECC`).
5. Robustesse : P. Huber 1964 (M-estimateur), Tukey biweight, IRLS (moindres carrés itérativement repondérés) ;
   Z. Zhang, « Parameter estimation techniques: a tutorial with application to conic fitting », Image and Vision
   Computing 1997 (comparaison des poids).
6. Illumination : G. Silveira et E. Malis, « Real-time visual tracking under arbitrary illumination changes », CVPR
   2007 (modèle photométrique affine gain/biais, local ou global, intégré à ESM). Voir aussi Jin, Favaro et Soatto,
   « Real-time feature tracking and outlier rejection with changes in illumination », ICCV 2001 (gain et biais dans
   Lucas-Kanade, auteurs ensuite chez Adobe pour Jin).
7. Pyramides : J.-Y. Bouguet, « Pyramidal implementation of the Lucas Kanade feature tracker », Intel, 2000
   (description de référence de l'implémentation OpenCV).

### 1.5 Adjust Track

Comportement documenté : l'utilisateur déplace les coins de la surface sur une image ; Mocha ne change pas la forme du
calque mais corrige la transformation du calque à cette image (une « image clé de piste »). Entre deux images
corrigées, la correction est interpolée.

Hypothèse : correction de la transformation de plan par une homographie résiduelle, avec interpolation (probablement
des paramètres, éventuellement des coins) entre les images clés. C'est une édition de la piste, pas un nouvel
algorithme de suivi, et ça se réimplémente trivialement dans Trackine (points de contrôle sur les coins, résiduel
interpolé dans l'espace des 4 coins puis homographie par DLT).

### 1.6 Brevets liés à Mocha

Recherche à faire sur Google Patents : inventeurs « Philip McLauchlan » et « Allan Jaenicke », titulaire « Imagineer
Systems Ltd » ou « Boris FX ». Vérifié le 2026-11-29 : US 10,078,905 B2 « Processing of digital motion images »
(Imagineer Systems Ltd, inventeurs J.-P. Smith et D. Volegov, déposé le 2015-04-02, publié le 2018-09-18, en vigueur
jusque vers 2035) : un suivi planaire qui produit une homographie entre les vues des deux yeux d'une image
stéréoscopique. Il ne touche pas au suivi d'une seule vue que fait Trackine ; ne pas implémenter de traitement stéréo
fondé sur cette homographie. Aucun brevet de McLauchlan et Jaenicke sur le suivi planaire lui-même n'a été trouvé (la
technique date de 2001 et a reçu un prix scientifique et technique de l'Académie) ; recherche non exhaustive.
Ce qui est établi : Imagineer a déposé en Grande-Bretagne et à l'étranger des demandes sur le suivi de régions planes
par minimisation d'écart d'intensité. Numéros, familles et statuts exacts : NON VÉRIFIÉS. Conduite à tenir : tant que le
statut n'est pas confirmé par l'onglet « Légal » de Google Patents, considérer ces brevets comme EN VIGUEUR et ne pas
implémenter d'éventuelles revendications sur le seul détail qui serait spécifique (par exemple une sélection de
pixels à seuil adaptatif lié à l'utilisateur, ou un mécanisme précis de mise à jour de gabarit). Le fond (alignement
direct robuste par Gauss-Newton) est couvert par une littérature antérieure largement ouverte, donc difficilement
brevetable : un brevet valide ne peut porter que sur une combinaison étroite.

### 1.7 Écart avec Trackine

Mise à jour du 2026-11-29 (branche `feat/2.2-algos`) : la surface et le masque passent à l'alignement direct sur
pyramide (`worker/src/align.rs`), poids de Huber puis Tukey, gain et décalage, recherche de grand mouvement, modèles de
Mocha, zones exclues attachées à la surface, surface cachée portée par la prédiction au lieu de l'arrêt. Restent :
calques d'exclusion qui bougent, lissage du modèle, ajustement de piste par points de contrôle, canal couleur.
Chiffres : `docs/qualite.md`, « Plans réels ». Constat d'avant cette mise à jour :

Déduit du résumé de l'état actuel :

- Trackine est en deux étages : points FAST/Shi-Tomasi, Lucas-Kanade pyramidal avec contrôle aller-retour et RANSAC,
  puis recalage direct Gauss-Newton (homographie + gain/biais, Huber) contre l'image de DÉPART. Mocha est vraisemblablement
  direct d'un bout à l'autre, sans étage de points. Conséquence : Trackine décroche quand moins de 6 points restent
  cohérents (flou, reflet, occultation de 50 % de la zone), alors que Mocha continue avec les pixels restants.
- Recalage direct à pleine résolution seulement, pas de pyramide : bassin de convergence étroit. D'où le rejet à 3 px
  de la prédiction. Une pyramide sur le recalage direct (grossier vers fin) est l'écart le plus rentable.
- Gabarit fixe sur l'image de départ : bon contre la dérive, mauvais contre les changements d'aspect (perspective
  forte, rotation, éclairage). Mocha propose un gabarit mis à jour par l'utilisateur (images clés). Piste : gabarit
  composite (image de départ + dernière image fiable) avec contrainte de non-dérive.
- Arrêt définitif dès « perdu » : Mocha ne s'arrête jamais. À envisager : mode « continuer avec prédiction et marquer
  une confiance faible », réessai ultérieur (réacquisition par recherche multi-hypothèses sur la dernière bonne image).
- Pas de sélection de pixels : Min % Pixels Used est un M-estimateur à rejet dur. Trackine a Huber seul ; ajouter un
  rejet par quantile (moindres carrés tronqués) ou Tukey, pour les occultations franches.
- Pas de masque d'exclusion explicite : Trackine peut accepter un masque (calques d'exclusion) que le recalage direct
  applique en poids nul.
- Pas de suivi arrière depuis une image clé : le même moteur sait pourtant le faire en retournant l'ordre des images.
- Images en niveaux de gris 8 bits à 960 px, 30 im./s : suffisant pour la plupart des cas, mais perte de contraste
  chromatique (Mocha propose Auto Channel) et perte de précision sous-pixel sur de petites zones.

## 2. After Effects : suiveur de points (Track Motion)

### 2.1 Ce que fait l'outil

Source : aide Adobe « Tracking and stabilizing motion in After Effects »,
https://helpx.adobe.com/after-effects/using/tracking-stabilizing-motion-cs5.html (page historique de l'aide, à revérifier)
et la section « Tracker panel ». Le suiveur « Track Motion » pose un ou plusieurs points de suivi, chacun composé de :

- Feature region (zone de motif) : carré intérieur, ce qu'on cherche à retrouver à chaque image.
- Search region (zone de recherche) : carré extérieur, jusqu'où on cherche entre deux images ; plus il est grand, plus
  le suivi tolère de mouvement et plus il est lent.
- Attach point : point où est rattachée la donnée de suivi (calque cible), qui peut être décalé du centre du motif.

Les données produites alimentent un calque ou un effet (position, échelle, rotation selon un, deux ou quatre points).

### 2.2 Réglages (Tracker Options)

| Réglage                                                                                                         | Rôle                                                                                                     |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Track Type : Stabilize, Transform (Position, Rotation, Scale), Parallel Corner Pin, Perspective Corner Pin, Raw | Ce que l'on calcule à partir des 1 à 4 points.                                                           |
| Channel : RGB, Luminance, Saturation                                                                            | Canal comparé.                                                                                           |
| Process Before Match : Blur (valeur en pixels), Enhance                                                         | Prétraitement avant correspondance : flou (anti-bruit, anti-grain) ou amélioration du contraste de bord. |
| Subpixel Positioning                                                                                            | Résultat à une fraction de pixel au lieu d'un pixel entier.                                              |
| Track Fields                                                                                                    | Entrelacé : suit chaque trame.                                                                           |
| Adapt Feature on Every Frame                                                                                    | Met à jour le motif à chaque image.                                                                      |
| If Confidence Is Below : Continue Tracking, Stop Tracking, Predict Motion, Adapt Feature                        | Que faire quand la confiance chute.                                                                      |
| Confidence                                                                                                      | Valeur affichée par image (0 à 100 %) dans le panneau.                                                   |

Le point de suivi d'une version plus récente (After Effects CC) utilise le même mécanisme, avec la piste « Track
Motion » dans le panneau Tracker, mais l'aide indique que les valeurs de confiance sont stockées par image dans les
propriétés du suivi (« Confidence ») et accessibles aux expressions.

### 2.3 Algorithme probable

Non publié. Description d'Adobe (aide) : le suiveur compare « the pixels in the feature region with the pixels in the
search region » et retient la meilleure correspondance, avec sous-pixel optionnel. Cela décrit une
correspondance de blocs : on compare le motif à chaque position candidate de la zone de recherche avec une mesure de
similitude, puis on raffine.

Probable :

- Mesure : SSD ou corrélation normalisée (NCC, plus robuste à l'éclairage). La valeur « Confidence » ressemble à une
  corrélation normalisée remise sur 0 à 100 %.
- Sous-pixel : interpolation du pic de corrélation (ajustement parabolique sur le voisinage de 3 x 3), ou Lucas-Kanade
  local. Au choix et non publié.
- « Adapt Feature on Every Frame » : remplacement du motif par la région retrouvée, avec dérive cumulée connue.
- « If confidence is below : Extrapolate / Predict motion » : prolongation de la vitesse précédente (modèle à vitesse
  constante), cohérent avec le comportement observé quand le motif sort de l'écran.
- Plusieurs points : « Transform » estime position, rotation et échelle à partir de deux points (similitude), « Perspective
  Corner Pin » à partir de quatre (homographie exacte, sans estimation robuste).

Références ouvertes : Lewis, « Fast Normalized Cross-Correlation », Vision Interface 1995 ; Brunelli, « Template
Matching Techniques in Computer Vision » (Wiley, 2009) ; interpolation parabolique : Tian et Huhns, « Algorithms for
subpixel registration », CVGIP 1986 ; Lucas-Kanade (voir 1.4). La NCC est libre de brevet à notre connaissance.

### 2.4 Brevets

Aucun brevet d'Adobe spécifique au « Track Motion » d'After Effects n'a été identifié avec certitude. Le suiveur
dérive d'une technologie ancienne (After Effects, années 1990 : le suiveur est l'héritage de Motion Tracker de
Production Bundle 5, qui précède 2005). Toute revendication sur la seule corrélation de blocs en zone de recherche
serait antérieure de plusieurs décennies (art antérieur) et, pour les familles des années 1990, expirée. À vérifier
avec Google Patents (titulaire « Adobe Systems » ou « Adobe Inc », mots « tracking », « feature region », « search
region »).

### 2.5 Écart avec Trackine

Le suivi de points de Trackine (NCC sur pyramide, parabole, Lucas-Kanade, motif fixe, options proches d'AE) a la même
structure. Écarts à envisager :

- Motif fixe : AE propose l'adaptation à chaque image ET un mode « Adapt » sur seuil de confiance. Trackine n'a que le
  motif fixe. Piste : mise à jour conditionnelle (seuil haut) avec garde-fou « distance au motif d'origine » (stratégie de
  Matthews, Ishikawa et Baker, « The template update problem », TPAMI 2004, ouvert).
- Canal : AE propose RGB, Luminance, Saturation. Trackine est en niveaux de gris seulement : une saturation seule
  est utile quand un objet coloré a la même luminance que le fond.
- Extrapolation : prévoir « Predict Motion » (vitesse constante, éventuellement filtre de Kalman à gain faible) quand
  la confiance chute, au lieu d'arrêter.
- Confiance par image exposée aux expressions : exposer la corrélation par image dans l'API.

## 3. After Effects : Warp Stabilizer

### 3.1 Ce que fait l'outil

Source : aide Adobe « Stabilize motion with the Warp Stabilizer effect »,
https://helpx.adobe.com/after-effects/using/stabilizing-motion.html (à revérifier).

Warp Stabilizer analyse le plan en arrière-plan, estime le mouvement de la caméra, le lisse, puis déforme chaque image
pour compenser la différence entre le trajet réel et le trajet lissé.

### 3.2 Réglages

| Réglage                                                                                                                                   | Rôle                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Result : Smooth Motion / No Motion                                                                                                        | Conserver un mouvement lissé, ou viser une caméra fixe.                                                      |
| Method : Position, Position Scale Rotation, Perspective, Subspace Warp                                                                    | Complexité du modèle de mouvement compensé.                                                                  |
| Smoothness (% ou valeur)                                                                                                                  | Fréquence de coupure du lissage ; plus c'est haut, plus le cadrage varie lentement mais plus il faut rogner. |
| Preserve Scale                                                                                                                            | Ne pas zoomer pour cacher les bords.                                                                         |
| Rolling Shutter Ripple : Automatic Reduction / Enhanced Reduction                                                                         | Correction de l'obturateur roulant.                                                                          |
| Framing : Stabilize Only, Stabilize/Crop, Stabilize/Crop/Auto-scale, Stabilize/Synthesize Edges                                           | Gestion des bords laissés vides après déformation.                                                           |
| Auto-scale (maximum scale, action safe margin, additional scale)                                                                          | Recadrage et zoom limités.                                                                                   |
| Advanced : Detailed Analysis, Synthesize Edge Feathering, Synthesis Input Range, Hide Warning Banner, Bounding Box, Crop Less/Smooth More | Réglages fins.                                                                                               |

Les bannières « Analyzing in background » et « Stabilizing » reflètent un pipeline en deux passes : analyse (suivi de
points sur tout le plan) puis stabilisation (lissage et déformation).

### 3.3 Algorithme publié le plus probable

C'est le cas le mieux documenté, car l'équipe auteur est connue : Adobe a présenté « Subspace Video Stabilization »
comme base du Warp Stabilizer (After Effects CS5.5, 2011).

Articles :

1. F. Liu, M. Gleicher, H. Jin, A. Agarwala, « Content-Preserving Warps for 3D Video Stabilization », ACM SIGGRAPH 2009
   (ACM TOG 28(3)). Principe : reconstruction 3D éparse de la scène par structure depuis le mouvement, définition
   d'une trajectoire de caméra lissée, projection de points 3D sur cette caméra virtuelle, puis déformation de l'image
   par une grille à contraintes (les points de contrôle vont aux positions cibles, un terme de similarité pénalise la
   distorsion locale) résolue en moindres carrés. Page de projet : http://pages.cs.wisc.edu/~fliu/project/3dstabilization.htm
   (à vérifier).
2. F. Liu, M. Gleicher, J. Wang, H. Jin, A. Agarwala, « Subspace Video Stabilization », ACM TOG 30(1), 2011 (article 4),
   http://pages.cs.wisc.edu/~fliu/project/subspace_stabilization.htm (à vérifier). Idée : pas de reconstruction 3D
   explicite. On suit beaucoup de points sur le plan (suiveur de type KLT), on assemble les trajectoires dans une matrice
   (2 x nombre d'images en lignes, points en colonnes), on suppose qu'elle est de rang faible (les trajectoires de
   points d'une scène rigide vue par une caméra se placent dans un sous-espace de faible dimension). On projette sur ce
   sous-espace (base par factorisation SVD) pour obtenir des trajectoires plus lisses et des points manquants
   complétés, on lisse les coefficients (filtre passe-bas sur les trajectoires dans le sous-espace) et on déforme
   l'image avec une grille de déformation préservant le contenu pour atteindre les trajectoires lissées.
3. Pour l'obturateur roulant : « Calibration-free Rolling Shutter Removal » (Grundmann, Kwatra, Castro, Essa, ICCP 2012,
   Google) et « Video Stabilization using robust feature trajectories » (Lee, Kim, Cho, Choi, ICCV 2009) : modèles à
   plusieurs homographies par bandes (mélange d'homographies), ouverts. Le « Rolling Shutter Ripple » d'Adobe n'est pas
   décrit en détail ; l'hypothèse est une estimation du décalage par ligne dans le modèle de mouvement
   (déformation locale), probablement apparentée à Liu et al. 2013 (« Bundled camera paths for video stabilization »,
   SIGGRAPH 2013, qui gère le roulant par grille de chemins de caméra).
4. Autres références ouvertes : Matsushita et al., « Full-frame video stabilization with motion inpainting », TPAMI 2006
   (comble les bords par pavage de l'image voisine, base du « Synthesize Edges »), et Grundmann et al., « Auto-directed
   video stabilization with robust L1 optimal camera paths », CVPR 2011 (lissage par trajectoires L1 par morceaux
   constants, paraboliques, linéaires).

Méthodes de l'interface et modèle probable :

- Position : translation (2 ddl).
- Position, échelle, rotation : similitude (4 ddl).
- Perspective : homographie globale (8 ddl) lissée sur ses paramètres ou sur les quatre coins.
- Subspace Warp : sous-espace de trajectoires + déformation par grille (cas général).

Lissage : filtre passe-bas (gaussien ou à longueur de fenêtre ajustable) ou optimisation du chemin. Le curseur
Smoothness correspond à la fenêtre du filtre. « No motion » correspond à un chemin cible constant. L'ordre du lissage
a un effet connu : lisser les trajectoires de points (sous-espace) plutôt que les paramètres d'un modèle évite les
artefacts de composition.

Recadrage et bords : mesure du rectangle maximal sans trou après déformation (« Crop »), mise à l'échelle limitée, et
synthèse des bords en copiant le contenu des images voisines recalées (« Synthesize Edges »).

### 3.4 Brevets Adobe et voisins

Vérifié le 2026-11-29 sur Google Patents : US 8,872,928 B2 « Methods and apparatus for subspace video stabilization »,
titulaires Adobe Inc. et Wisconsin Alumni Research Foundation, priorité 2010-09-14, dépôt 2010-11-24, EN VIGUEUR,
expiration ajustée annoncée au 2033-03-20. Il couvre la factorisation des trajectoires de points en trajectoires
propres, leur lissage puis la reconstitution des trajectoires et la déformation de l'image.

Vérifié aussi : US 9,697,587 B2 « Adaptive path smoothing for video stabilization » (Microsoft, inventeurs Lu Yuan et Jian
Sun, priorité 2013-07-23, EN VIGUEUR jusqu'au 2033-07-10 annoncé ; famille US 9,953,400 B2 et EP 3 025 491 B1). La
revendication 1 couvre : points ou bords suivis, homographies entre images, erreurs d'estimation, puis lissage du
chemin ADAPTÉ aux changements entre images et à ces erreurs. Les mêmes auteurs ont publié « Bundled camera paths for
video stabilization » (SIGGRAPH 2013), dont la méthode « déformation locale » de Trackine (une homographie par case,
chemins lissés ensemble) est proche : à faire examiner (voir le tableau).

Brevets voisins à rechercher (numéros NON confirmés ici) : famille « Content-preserving warps for 3D video
stabilization » (Adobe, priorité vers 2008 à 2009 : expiration estimée vers 2029 à 2030, EN VIGUEUR probable) ;
famille « rolling shutter » d'Adobe autour du Warp Stabilizer (2011 à 2013 : EN VIGUEUR probable) ; famille Google de
Grundmann et al. (« Calibration-free rolling shutter removal », 2012 : EN VIGUEUR probable). Requêtes Google Patents
suggérées : « subspace video stabilization », « content-preserving warp », inventeur « Feng Liu » avec titulaire
Adobe, et « rolling shutter » avec « mixture of homographies ».

Ce qu'il NE FAUT PAS implémenter tel que revendiqué : la combinaison « matrice de trajectoires de points + projection
sur un sous-espace de faible rang + lissage des coefficients + déformation par grille à contraintes de préservation
de contenu pour produire l'image stabilisée ». Les composantes isolées (SVD, lissage passe-bas, grille de déformation
par moindres carrés) sont de l'art antérieur ouvert, mais l'assemblage précis est revendiqué.

### 3.5 Écart avec Trackine

Trackine : points suivis, similitude / perspective / déformation locale, lissage, correction d'obturateur roulant.

- Probable proximité forte avec les méthodes « Position », « Position Scale Rotation », « Perspective » d'AE (modèles
  paramétriques globaux). Cette partie est libre (art antérieur de plusieurs décennies : lissage de chemin de caméra
  par filtrage).
- Le point critique est la « déformation locale » : si elle s'appuie sur un sous-espace de trajectoires, elle risque
  de recouper les revendications du brevet Adobe (3.4). Préférer des voies différentes et ouvertes : mélange d'homographies
  par bandes (Grundmann 2012, brevet Google à vérifier), chemins de caméra L1 (Grundmann 2011, brevet Google à
  vérifier), ou grille de chemins groupés (Bundled paths, brevet Adobe à vérifier). Aucune de ces voies n'est
  automatiquement libre : un contrôle des brevets est nécessaire avant le choix.
- Voie sûre en l'état : similitude ou homographie globale par fenêtre + lissage de chemin + correction de roulant par
  décalage par ligne issu d'un modèle à vitesse linéaire (ex. Baker et al., « Removing rolling shutter wobble »,
  CVPR 2010, Microsoft, brevet à vérifier).
- Bords : AE propose Synthesize Edges, probablement de l'inpainting temporel de type Matsushita 2006 (art ouvert).
- Pas de « Preserve Scale » ni d'auto-scale limité documentés dans le résumé de Trackine ; à comparer.

## 4. After Effects : suiveur de caméra 3D (3D Camera Tracker)

### 4.1 Ce que fait l'outil

Source : aide Adobe « Track 3D camera movement », https://helpx.adobe.com/after-effects/using/tracking-3d-camera-movement.html
(à revérifier). Introduit dans After Effects CS6 (2012) : analyse en arrière-plan, résultat sous forme de calque de
caméra 3D, avec un nuage de points 3D de la scène et des cibles pour poser des calques.

### 4.2 Réglages

| Réglage                                                                     | Rôle                                                                                        |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Shot Type : Fixed Angle of View, Variable Zoom, Specify Angle of View       | Focale constante (inconnue), variable dans le plan, ou imposée.                             |
| Method (solve method) : Auto Detect, Typical, Mostly Flat Scene, Tripod Pan | Hypothèse de scène : générale, quasi plane (mur, sol), caméra en rotation pure sur trépied. |
| Detailed Analysis                                                           | Davantage de points (analyse plus longue).                                                  |
| Render Track Points                                                         | Affiche les points suivis (balises colorées).                                               |
| Average Error                                                               | Erreur de reprojection moyenne (en pixels) du résultat, affichée dans l'effet.              |
| Create Text / Solid / Null, Set Ground Plane and Origin                     | Pose de calques sur les points, définition du plan de sol et de l'origine.                  |
| Track point filtering (sélection, calcul de plan par trois points ou plus)  | Sélection manuelle de points pour créer une cible.                                          |

Remarques de l'aide : le suiveur travaille après réduction ; la qualité tient au parallaxe (un déplacement latéral
de caméra, pas une simple rotation) ; en rotation pure, il faut choisir Tripod Pan.

### 4.3 Algorithme probable

Non publié, mais le champ est classique :

1. Suivi de caractéristiques (probable KLT, ou détection de coins + suivi) sur tout le plan, avec rejet d'aberrantes.
2. Structure depuis le mouvement incrémentale ou factorisation (probable), avec ajustement de faisceaux (bundle
   adjustment) pour affiner caméras et points, minimisant l'erreur de reprojection (« Average Error » en est la
   moyenne).
3. Options de scène :
   - « Mostly Flat Scene » : hypothèse planaire, cas spécial qui stabilise la reconstruction (homographie entre deux
     vues, décomposition de l'homographie). Le cas planaire est dégénéré pour l'estimation fondamentale.
   - « Tripod Pan » : rotation pure, pas de triangulation (point à l'infini) ; la rotation relative est estimée par
     l'homographie infinie.
   - « Fixed angle of view » vs « Variable zoom » : focale constante ou paramètre par image, intégrée dans l'ajustement.
4. Plan de sol : ajustement d'un plan par RANSAC sur les points 3D sélectionnés.

Références ouvertes :

- D. Nistér, « An efficient solution to the five-point relative pose problem », TPAMI 26(6), 2004 (matrice
  essentielle). Brevet possible lié à Sarnoff (« Method and apparatus for relative pose... », à VÉRIFIER) : si il existe
  et qu'il est en vigueur, utiliser une alternative (huit points normalisés de Hartley 1997, brevet absent à notre connaissance).
- H. Stewénius, C. Engels, D. Nistér, « Recent developments on direct relative orientation », ISPRS 2006 (solveur de
  Gröbner).
- R. Hartley et A. Zisserman, « Multiple View Geometry in Computer Vision », Cambridge University Press, 2e éd. 2004
  (référence de base).
- B. Triggs, P. McLauchlan, R. Hartley, A. Fitzgibbon, « Bundle adjustment: a modern synthesis », Vision Algorithms
  1999 (LNCS 1883). Philip McLauchlan, cofondateur d'Imagineer, est coauteur : le lien avec la section 1 est direct.
- N. Snavely, S. Seitz, R. Szeliski, « Photo tourism: exploring photo collections in 3D », SIGGRAPH 2006 (Bundler) :
  https://www.cs.cornell.edu/~snavely/bundler/ ; le code est GPL.
- J. L. Schönberger et J.-M. Frahm, « Structure-from-Motion Revisited », CVPR 2016 (COLMAP),
  https://colmap.github.io/ (licence BSD, code réutilisable).
- S. Agarwal, K. Mierle et al., Ceres Solver, http://ceres-solver.org/ (licence BSD à vérifier : Apache 2.0 ou
  BSD-3 selon la version).
- Auto-calibration de la focale : Hartley, « Estimation of relative camera positions for uncalibrated cameras »,
  ECCV 1992 (matrice fondamentale et focale de Bougnoux 1998, « From projective to Euclidean space under any practical
  situation, a criticism of self-calibration », ICCV 1998) ; Kruppa ; contrainte de la focale à 7 points pour deux vues
  de Kukelova.
- Adobe : Hailin Jin (Adobe Research) a travaillé sur le suivi de caractéristiques sous changement d'illumination
  (ICCV 2001, avec Favaro et Soatto) et la reconstruction 3D à partir de séquences de vidéo : sa présence chez Adobe
  est le lien le plus probable avec le suiveur 3D, mais le suiveur n'a pas fait l'objet d'un article complet à notre
  connaissance. Origine exacte (technologie propre à Adobe, acquise ou sous licence) : NON PUBLIÉE ; aucune acquisition
  confirmée n'a été trouvée par l'auteur. Ne pas supposer un lien avec The Foundry.

### 4.4 Brevets

Plusieurs brevets Adobe existent sur la reconstruction à partir de vidéo et sur le suivi de caméra (inventeurs Hailin
Jin, Jue Wang, Aseem Agarwala, Sylvain Paris entre autres). Numéros et statuts NON confirmés ici. Procédure : Google
Patents avec « Hailin Jin » et « structure from motion », « camera tracking », « bundle adjustment », « Adobe ». Les
dépôts postérieurs à 2005 sont à considérer EN VIGUEUR jusqu'à preuve du contraire. Le fond classique
(structure depuis le mouvement incrémentale, PnP, ajustement de faisceaux) est du domaine public de la recherche,
mais des revendications étroites peuvent subsister : par exemple sur la reconstruction guidée par segmentation de
parties statiques, sur la gestion de zoom, ou sur une initialisation particulière.

### 4.5 Écart avec Trackine

Trackine : SfM incrémental (paires de départ, PnP, ajustement de faisceaux maison), focale fixe, inconnue ou variable.

- La structure est la même que celle présumée d'AE (et de COLMAP). L'équivalent des quatre « solve methods » semble absent
  du résumé : Tripod Pan (rotation pure, homographie infinie), Mostly Flat (initialisation par homographie, évite
  l'échec de la paire de départ sur un plan) et Typical. Ajouter un détecteur de dégénérescence (rapport du score
  homographie sur score matrice fondamentale, critère GRIC de Torr, ou test de parallaxe) qui choisit la méthode
  automatiquement, comme « Auto Detect ».
- Ajustement de faisceaux « maison » : à comparer avec Ceres (méthode de Schur, noyaux robustes Huber ou Cauchy, paramètres
  de focale et de distorsion). Vérifier le complément de Schur creux (gros plans, 480 px).
- Images à 480 px : limite la précision de focale. Garder la résolution d'analyse pour la détection mais élargir pour
  l'affinage final de la focale ; c'est coûteux, donc seulement en raffinement final.
- « Average Error » : exposer l'erreur de reprojection moyenne (px) à l'utilisateur, comme AE, avec un seuil
  d'alerte.
- Plan de sol : RANSAC sur les points 3D, orientation par la verticale de la scène (la gravité n'est pas connue sans
  IMU, d'où le réglage manuel dans AE).

## 5. Tableau récapitulatif des brevets

Les dates sont des estimations. Statut : « oui » signifie en vigueur ou présumé en vigueur tant que la vérification
n'est pas faite ; ne pas implémenter. Les lignes marquées « à confirmer » ont un numéro ou un titre incertain :
la ligne décrit une famille à rechercher.

| Numéro                                                      | Titre                                                                                         | Titulaire                                | Dépôt                              | Expiration estimée        | En vigueur ?                              | Ce qu'il ne faut pas implémenter                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------- | ------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| US 8,872,928 B2 (vérifié)                                   | Methods and apparatus for subspace video stabilization                                        | Adobe Inc., WARF                         | 2010-11-24 (priorité 2010-09-14)   | 2033-03-20 (ajustée)      | oui                                       | Matrice de trajectoires de points, projection sur sous-espace de faible rang, lissage des coefficients, déformation par grille préservant le contenu.                                                                                                                                                                                                    |
| Famille à rechercher (numéro non confirmé)                  | Content-preserving warps for 3D video stabilization (famille de Liu, Gleicher, Jin, Agarwala) | Adobe Systems Inc                        | vers 2008 à 2009                   | vers 2029 à 2030          | oui (présumé)                             | Reconstruction 3D éparse puis déformation à grille contrainte vers une caméra virtuelle lissée.                                                                                                                                                                                                                                                          |
| Famille à rechercher (numéro non confirmé)                  | Rolling shutter / stabilisation (autour du Warp Stabilizer)                                   | Adobe Systems Inc                        | 2011 à 2013                        | 2031 à 2033               | oui (présumé)                             | Correction d'obturateur roulant couplée à la déformation du stabilisateur telle que revendiquée.                                                                                                                                                                                                                                                         |
| Famille à rechercher (numéros non confirmés)                | Calibration-free rolling shutter removal / L1 optimal camera paths                            | Google Inc                               | 2011 à 2012                        | 2031 à 2032               | oui (présumé)                             | Mélange d'homographies par bandes calibrées par lissage ; chemins de caméra L1 par morceaux, tels que revendiqués.                                                                                                                                                                                                                                       |
| US 9,697,587 B2 (vérifié), US 9,953,400 B2, EP 3 025 491 B1 | Adaptive path smoothing for video stabilization                                               | Microsoft Technology Licensing           | 2013-07-23                         | 2033-07-10 (ajustée)      | oui                                       | Lissage du chemin de caméra dont la force dépend des changements entre images ET des erreurs d'estimation des homographies. Trackine lisse à force fixe (gaussienne) : à garder ainsi ; ne pas faire dépendre le lissage de l'erreur d'estimation sans avis. Sa « déformation locale » ressemble aux chemins groupés des mêmes auteurs : faire vérifier. |
| US 10,078,905 B2 (vérifié)                                  | Processing of digital motion images                                                           | Imagineer Systems Ltd                    | 2015-04-02                         | vers 2035                 | oui                                       | Homographie de suivi planaire entre les vues gauche et droite d'une image stéréo et son usage ; sans objet pour Trackine.                                                                                                                                                                                                                                |
| Famille à rechercher (numéros non confirmés)                | Image processing (suivi planaire, GB / US)                                                    | Imagineer Systems Ltd (puis Boris FX)    | non connue (années 2000 probables) | non connue                | inconnu, présumé oui tant que non vérifié | Toute sélection de pixels, mise à jour de gabarit ou mécanisme particulier revendiqué ; non vérifié.                                                                                                                                                                                                                                                     |
| Famille à rechercher (numéros non confirmés)                | Structure from motion / camera tracking (Hailin Jin, Jue Wang, etc.)                          | Adobe Systems Inc                        | 2005 à 2018                        | 2025 à 2038 selon la date | inconnu (variable selon la date)          | Revendications étroites (initialisation, gestion de zoom, segmentation). À lire au cas par cas.                                                                                                                                                                                                                                                          |
| US 6,711,293                                                | Method and apparatus for identifying scale invariant features in an image                     | University of British Columbia (D. Lowe) | 1999-03-08                         | 2020-03-08 environ        | non (expiré)                              | Rien : SIFT est libre depuis 2020 (le brevet américain a expiré). Vérifier d'éventuelles familles hors États-Unis.                                                                                                                                                                                                                                       |
| Non identifié                                               | Five-point relative pose (Nistér)                                                             | Sarnoff Corporation (à vérifier)         | 2003 environ (à vérifier)          | 2023 environ              | probablement non, à vérifier              | Si un brevet existe encore, utiliser l'algorithme à huit points de Hartley à la place.                                                                                                                                                                                                                                                                   |

Remarques sur les non-brevets : Lucas-Kanade (1981), KLT (Tomasi et Kanade, 1991), Shi-Tomasi (1994), FAST (Rosten et
Drummond, 2006), RANSAC (Fischler et Bolles, 1981, brevet ancien expiré), DLT, Gauss-Newton, Levenberg-Marquardt, IRLS,
Huber, ECC, inverse compositionnel (Baker et Matthews), NCC rapide (Lewis) sont de l'art ouvert ou expiré. À notre
connaissance, aucun brevet n'est attaché à ESM, ECC, ni à Baker et Matthews, mais ce n'est pas vérifié.

Précaution juridique : ce document n'est pas un avis juridique. Avant d'implémenter une technique voisine d'une ligne du
tableau, faire valider par un conseil en propriété industrielle ou une recherche d'antériorité et de liberté
d'exploitation (FTO).

## 6. Synthèse des enseignements pour Trackine

1. Suivi planaire : passer le recalage direct à une pyramide et en faire le moteur principal, les points ne servant plus
   qu'à l'initialisation. Cela élargit le bassin de convergence, retire la limite de 3 px et rend le suivi robuste au
   flou et aux reflets, comme Mocha.
2. Robustesse à l'occultation : ajouter une sélection de pixels de type moindres carrés tronqués (équivalent de
   Min % Pixels Used) et un masque d'exclusion en poids nul, au lieu de l'arrêt définitif sur « perdu ».
3. Au lieu de s'arrêter, prédire et marquer la confiance : trajectoire prolongée, confiance par image exposée, réacquisition
   multi-hypothèses ; c'est ce que font Mocha (jamais d'arrêt) et AE (Predict Motion, Adapt Feature).
4. Stabilisateur : le modèle paramétrique global est libre, mais la déformation locale par sous-espace est brevetée
   (Adobe, présumé en vigueur). Prévoir une alternative ouverte et vérifiée (chemins L1, ou lissage de paramètres sur
   fenêtres) et faire une recherche de brevets avant de livrer.
5. Caméra 3D : ajouter les méthodes de scène (Tripod Pan, Mostly Flat) avec détection automatique de dégénérescence, et
   exposer l'erreur de reprojection moyenne ; vérifier l'ajustement de faisceaux maison contre Ceres ou COLMAP sur des
   scènes de référence.
