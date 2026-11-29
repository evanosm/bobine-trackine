# Qualité du suivi et de la stabilisation

Passe de qualité du 2026-11-27 (Trackine 1.1.0), complétée le 2026-11-28 par le suivi de points (T1), mesurée
comme celle de Scaline : des plans au mouvement connu, un chiffre avant et après chaque changement.

## Banc de mesure

Aucun plan réel adapté dans `bench/media` de Bobine (mires, pas de caméra à la main), donc des plans synthétiques avec
vérité terrain, fabriqués par FFmpeg (`scripts/quality/make-clips.mjs`, médias dans `quality/clips/`, hors git) :

- une image fixe texturée (bruit à trois échelles et fractale : grain, taches, zones presque unies, bords nets) ;
- une caméra virtuelle à 120 im./s qui tremble comme une main (sinus de 1 à 9 Hz, roulis jusqu'à 0,9°) et
  panoramique ; `tmix` mélange 2 ou 4 de ces images pour un vrai flou de bougé (obturation 1/60 ou 1/30) ;
- 30 im./s, 1080p, compression libx264 (crf 21) ; images d'analyse extraites comme Bobine les donne (gris, 480 et
  640 px, 15 et 30 im./s).

| Plan          | Ce qu'il teste                                                                     |
| ------------- | ---------------------------------------------------------------------------------- |
| `net`         | Même caméra, ni flou ni compression : vérifie la vérité elle-même (écart < 0,1 px) |
| `main`        | Caméra à la main, panoramique lent, obturation 1/60                                |
| `flou`        | Tremblement 2,5 fois plus fort, obturation 1/30 : flou de bougé marqué             |
| `occultation` | `main`, plus une barre sombre qui traverse l'image et cache la zone suivie ~0,5 s  |
| `marche`      | Panoramique rapide (380 px/s) et rebond de marche                                  |

Mesure (`worker/examples/quality.rs`, par le protocole comme dans Bobine) jugée sur CHAQUE image du clip, images
clés interpolées linéairement comme dans Bobine, en pixels 1080p :

- stabilisation : « à-coups » = moyenne quadratique de la différence seconde de la position d'un point du décor
  d'image en image (coins et centre), avant et après correction ;
- suivi : zone de 360 × 120 px (un titre), écart au vrai sur chaque image, et part du clip couverte avant l'arrêt ;
- suivi de points (T1) : quatre points posés sur des détails du décor à la première image, écart au vrai de
  chaque point à chaque image analysée, et images couvertes avant l'arrêt du point (moyenne des quatre).

```sh
node scripts/quality/make-clips.mjs
(cd worker && cargo run --release --example quality -- ../quality/clips)
# suivi de points seul (moins d'une minute) :
(cd worker && POINTS=1 cargo run --release --example quality -- ../quality/clips)
```

## Résultats

Avant = Trackine 1.0.1 (analyse à 15 im./s, suivi arrêté à la première perte). Après = 1.1.0.

Stabilisation, lissage 50 :

| Plan        | Brut     | Avant    | Après   |
| ----------- | -------- | -------- | ------- |
| main        | 6,17 px  | 4,98 px  | 0,16 px |
| flou        | 14,47 px | 12,49 px | 0,74 px |
| occultation | 6,17 px  | 4,98 px  | 0,17 px |
| marche      | 9,88 px  | 8,70 px  | 0,18 px |

Suivi d'un texte (position seule ; avec taille et rotation, l'écart est le même ou plus petit) :

| Plan        | Avant : couvert | Avant : écart (RMS / max) | Après : couvert | Après : écart (RMS / max) |
| ----------- | --------------- | ------------------------- | --------------- | ------------------------- |
| main        | 119 / 120       | 2,1 / 5,1 px              | 120 / 120       | 0,2 / 0,5 px              |
| flou        | 119 / 120       | 4,9 / 12,4 px             | 120 / 120       | 1,9 / 4,7 px              |
| occultation | 53 / 120        | 2,1 / 4,8 px              | 120 / 120       | 0,3 / 0,6 px              |
| marche      | 119 / 120       | 3,4 / 9,4 px              | 120 / 120       | 0,7 / 1,4 px              |

Vitesse (M1 Pro, programme natif seul) : 120 images stabilisées à 480 px et 120 images suivies à 640 px en 2,4 s au
total.

## Ce qui a changé

1. **Analyse à la cadence de la séquence** (30 im./s au plus, `analysisFps`). C'est le gain principal : à 15 im./s,
   une image sur deux n'était corrigée que par interpolation entre deux images clés, alors qu'une main tremble jusqu'à
   9 Hz. Le tremblement restant (4,98 px) venait presque tout de là ; la mesure du mouvement elle-même était déjà
   précise (0,1 px au 50e centile hors flou). Budget : 3 000 images pour stabiliser (lot de 389 Mo à 480 px), 2 000
   pour suivre (460 Mo à 640 px) ; au-delà, la cadence baisse (un clip de 100 s reste à 30 im./s).
2. **Zone cachée suivie à travers le trou** (`worker/src/protocol.rs`, `RegionTracker::reacquire`). Avant, une perte
   ou trois images douteuses arrêtaient le suivi. Maintenant la zone est portée par le mouvement de l'image entière
   (la caméra, mesuré sur le décor encore visible) et cherchée autour de cette place, par corrélation du motif de
   référence (corrélation ≥ 0,8, puis Lucas-Kanade contre l'image de référence), pendant 2 s au plus. Retrouvée, les
   poses du trou (« hidden ») sont recalées pour finir sur elle ; jamais retrouvée, le suivi s'arrête à la dernière
   image fiable, comme avant (rien d'inventé).
3. **Caméra fixe** (`locked`) : le mode « trépied » du moteur, exposé au plugin.

Essayés sans gain mesurable (gardés tels quels) : analyse à 640 px au lieu de 480 pour stabiliser, fenêtre de
Lucas-Kanade de 21 px au lieu de 15, 400 points au lieu de 200.

## Suivi de points (T1, 2026-11-28)

Moteur `worker/src/points.rs` (corrélation normalisée sur pyramide, parabole puis Lucas-Kanade). Quatre points,
motif de 48 × 48 px et zone de recherche de ± 84 px en 1080p, analyse à 30 im./s, seuil de confiance 80 % et arrêt
sous le seuil sauf mention. Écart au vrai en pixels 1080p (RMS / max), images couvertes en moyenne par point.

| Plan        | Analyse | Sans traitement           | Flou 2 px (réglage par défaut)        |
| ----------- | ------- | ------------------------- | ------------------------------------- |
| net         | 960 px  | 120 / 120, 0,12 / 0,36 px | 120 / 120, 0,08 / 0,24 px             |
| main        | 640 px  | 120 / 120, 0,19 / 0,60 px | (flou 1 px) 120 / 120, 0,18 / 0,58 px |
| main        | 960 px  | 120 / 120, 0,17 / 0,60 px | 120 / 120, 0,15 / 0,59 px             |
| main        | 1280 px | 120 / 120, 0,15 / 0,67 px | 120 / 120, 0,14 / 0,65 px             |
| flou        | 960 px  | 98 / 120, 1,08 / 4,51 px  | 120 / 120, 1,01 / 6,30 px             |
| occultation | 960 px  | 56 / 120, 0,21 / 1,78 px  | 56 / 120, 0,19 / 1,69 px              |
| marche      | 640 px  | 86 / 120, 0,23 / 1,20 px  | (flou 1 px) 94 / 120, 0,22 / 0,75 px  |
| marche      | 960 px  | 60 / 120, 0,33 / 2,36 px  | 112 / 120, 0,19 / 0,74 px             |
| marche      | 1280 px | 57 / 120, 0,37 / 2,44 px  | 112 / 120, 0,20 / 0,93 px             |

Autres réglages, à 960 px :

| Plan        | Réglage                | Couvert   | Écart (RMS / max) |
| ----------- | ---------------------- | --------- | ----------------- |
| flou        | seuil 70 %             | 120 / 120 | 1,30 / 6,97 px    |
| flou        | motif adapté           | 120 / 120 | 1,15 / 6,31 px    |
| flou        | adapter sous le seuil  | 120 / 120 | 2,46 / 8,45 px    |
| marche      | seuil 70 %             | 112 / 120 | 0,63 / 3,29 px    |
| marche      | motif adapté           | 62 / 120  | 0,30 / 2,33 px    |
| marche      | adapter sous le seuil  | 112 / 120 | 2,65 / 8,03 px    |
| occultation | prolonger le mouvement | 120 / 120 | 4,83 / 49,39 px   |

Lecture :

- **Repère « moins de 0,5 px sur `main` » : atteint** en moyenne (0,15 px RMS à 960 px), pas sur chaque image : le
  pire écart d'un point à une image reste de 0,6 px. `net` (0,08 px) donne le plancher de la mesure elle-même.
- **Réglages par défaut retenus** : flou de 2 px avant comparaison (égal ou meilleur partout, et il tient la marche
  rapide : 112 images au lieu de 60, 0,19 px au lieu de 0,33), analyse à 960 px quand le lot tient dans le budget
  (640 px au-delà, `src/trackPlan.ts`), arrêt sous 80 %.
- **Flou de bougé fort** (`flou`) : 1 px RMS, des pointes à 6 px. Le motif net de la première image ressemble mal à
  ses images floues ; ni le motif adapté ni un seuil plus bas n'y gagnent. C'est le point faible du moteur.
- **Occultation** : avec l'arrêt sous le seuil, les points cachés par la barre s'arrêtent (56 images sur 120) sans
  rien inventer. « Prolonger le mouvement » couvre tout mais se trompe de 49 px au plus pendant le trou : utile pour
  un objet au mouvement régulier, pas pour une caméra à la main.
- **Adapter le motif sous le seuil** dérive (2,5 px RMS) : réservé à un objet qui change vraiment d'aspect.

« Accrocher le texte » (zone de 360 × 120 px) suivi par ce moteur, à 640 px, en prolongeant le mouvement sous le
seuil, contre le suivi de zone actuel (même tableau que plus haut, « Après ») :

| Plan        | Moteur de points          | Suivi de zone actuel    |
| ----------- | ------------------------- | ----------------------- |
| main        | 120 / 120, 0,18 / 0,34 px | 120 / 120, 0,2 / 0,5 px |
| flou        | 120 / 120, 0,54 / 1,54 px | 120 / 120, 1,9 / 4,7 px |
| occultation | 60 / 120, 74,9 / 413 px   | 120 / 120, 0,3 / 0,6 px |
| marche      | 120 / 120, 0,64 / 1,45 px | 120 / 120, 0,7 / 1,4 px |

Le moteur de points est meilleur sur le flou, mais perd la zone quand quelque chose passe devant, ce que le suivi de
zone sait traverser (la caméra la porte, puis il la retrouve) et que « Accrocher le texte » promet. **Le préréglage
« Accrocher le texte » garde donc le suivi de zone actuel.** Piste : reprendre la traversée d'occultation du suivi de
zone dans le suivi de points (lot suivant), puis comparer de nouveau.

Vitesse : pas encore mesurée à part. Le banc de points (45 suivis de 4 points sur 120 images, de 640 à 1280 px)
prend 36 s sur un M1 Pro, copie et relecture des images comprises : moins d'une seconde par suivi.

## Limites connues

- Plans synthétiques seulement : pas de rolling shutter, pas de parallaxe (la scène est plane), pas de changement
  d'éclairage. À refaire sur de vrais plans tournés au téléphone dès qu'il y en a dans `bench/media`.
- Pendant une occultation, la zone suit la caméra : juste pour un élément du décor, approché pour un objet qui bouge
  seul (une voiture), dont la trajectoire cachée est recalée aux deux bouts mais pas mesurée.
- Le flou fort reste le cas le plus difficile du suivi (1,9 px RMS) : la zone floue ressemble moins à son motif de
  référence net.

## Caméra 3D (lot T6, moteur seul)

Passe du 2026-11-28 sur le moteur de résolution de caméra du programme natif (`worker/src/camera/`), avant toute
intégration dans le plugin.

### Banc

Aucun FFmpeg : une pièce de synthèse (sol, plafond, quatre murs, un bloc et un pilier, texture de bruit à trois
échelles) est rendue en Rust par lancer de rayons (2 × 2 échantillons par pixel) depuis une caméra connue
(`worker/src/camera/scene.rs`). Les images passent par le protocole (`camera_solve`), comme dans Bobine.

```sh
(cd worker && cargo run --release --example camera_quality)   # 300 images de 480 × 270
(cd worker && cargo test --release -- --ignored)              # plan long à la main, repères vérifiés
```

300 images de 480 × 270, focale vraie 432 px (champ horizontal de 58°). Mouvements : travelling latéral, panoramique
de 40° avec déplacement, marche à la main (balancement, tremblement à plusieurs fréquences), panoramique avec zoom
(×1,4), travelling avant avec zoom, rotation seule (pied), pièce sans texture. « Bruit » : bruit de capteur gaussien
(3 niveaux de gris sur 255).

Mesures : erreur de reprojection sur toutes les mesures gardées ; dérive = écart de la trajectoire après le meilleur
alignement de similitude (Umeyama), maximal et quadratique, en % du chemin parcouru ; orientation = écart maximal de
la rotation de chaque caméra par rapport à la première ; focale = écart relatif moyen (zoom compris).

### Résultats

| Plan                    | Focale        | Résultat                    | Reprojection (moy. / RMS) | Dérive (max / RMS) | Orientation | Focale |
| ----------------------- | ------------- | --------------------------- | ------------------------- | ------------------ | ----------- | ------ |
| travelling              | fixed_known   | solved, 677 points          | 0,15 / 0,31 px            | 0,34 % / 0,22 %    | 0,07°       | —      |
| travelling              | fixed_unknown | solved, 685 points          | 0,16 / 0,33 px            | 0,39 % / 0,24 %    | 0,12°       | 1,5 %  |
| pano + translation      | fixed_known   | solved, 740 points          | 0,13 / 0,23 px            | 1,11 % / 0,55 %    | 0,12°       | —      |
| pano + translation      | fixed_unknown | solved, 749 points          | 0,13 / 0,23 px            | 1,06 % / 0,59 %    | 0,17°       | 0,2 %  |
| pano + translation      | varying       | solved, 736 points          | 0,13 / 0,23 px            | 2,48 % / 1,49 %    | 0,43°       | 0,6 %  |
| main                    | fixed_known   | solved, 498 points          | 0,16 / 0,28 px            | 0,35 % / 0,17 %    | 0,05°       | —      |
| main                    | fixed_unknown | solved, 513 points          | 0,17 / 0,29 px            | 0,47 % / 0,22 %    | 0,13°       | 0,1 %  |
| main, bruit             | fixed_unknown | solved, 521 points          | 0,17 / 0,28 px            | 0,39 % / 0,20 %    | 0,13°       | 0,2 %  |
| pano + zoom             | varying       | solved, 972 points          | 0,15 / 0,25 px            | 8,88 % / 2,10 %    | 0,77°       | 2,6 %  |
| travelling avant + zoom | varying       | solved, 788 points          | 0,18 / 0,29 px            | 2,71 % / 1,03 %    | 2,41°       | 43,5 % |
| rotation seule          | fixed_unknown | rotation_only, 1 115 points | 0,10 / 0,15 px            | —                  | 0,07°       | 0,1 %  |
| sans texture            | fixed_unknown | failed (not_enough_texture) | —                         | —                  | —           | —      |

Repères (reprojection < 0,5 px, dérive < 1 %) :

- reprojection : atteint partout (0,10 à 0,18 px en moyenne) ;
- dérive : atteinte pour le travelling et la marche à la main, à la limite pour le panoramique avec déplacement
  (1,1 %), pas atteinte en focale variable (2,5 % sans vrai zoom, 2,7 % et 8,9 % avec zoom) ;
- focale inconnue : retrouvée à 0,1 à 1,5 % près quand la caméra tourne ou se déplace latéralement ;
- rotation seule : reconnue (`rotation_only`), orientation à 0,07° près et focale à 0,1 % près ;
- sans texture : `failed` propre, en 0,4 s.

Temps (Apple M1 Pro, build release, programme natif seul, suivi des points compris) : 2,2 à 3,4 s pour 300 images de
480 px, jusqu'à 6 s quand la machine compile à côté.

### Ce qui compte dans le moteur

1. **Focale de la paire de départ** : quand elle est inconnue, celle qui explique le mieux la paire par une rotation
   pure. Avec une focale supposée fausse, une vraie rotation pure montrait un angle de triangulation de plusieurs
   degrés (classée « en mouvement », nuage faux) ; avec elle, l'angle tombe à zéro et la rotation seule est reconnue.
   C'est aussi le meilleur point de départ de l'ajustement : focale inconnue du panoramique de 9,9 % à 0,2 %
   d'erreur, dérive de 14,6 % à 1,1 %.
2. **Paires de départ proches et lointaines** (écarts de 1 à 32 images clés) : avec des paires voisines seulement,
   un mouvement lent était pris pour une rotation pure.
3. **Affinage final sur toutes les images** (points contre toutes les caméras, puis caméras contre tous les points,
   trois tours) : dérive de 0,39 à 0,34 % (travelling), de 0,43 à 0,35 % (main).

Essayés sans gain : images clés deux fois plus serrées (deux fois plus lent, dérive égale), rappel plus fort entre
focales voisines en mode zoom, focale libre pour les images situées entre deux images clés.

### Limites connues

- Plans synthétiques seulement : pas de distorsion d'objectif, pas de rolling shutter, pas de flou de bougé, pas
  d'objet qui bouge seul dans le décor (écarté comme aberrant s'il est minoritaire, non mesuré). Centre optique
  supposé au milieu de l'image, pixels carrés.
- **Focale variable** : un zoom et un travelling avant se ressemblent (effet « Vertigo ») ; sur le travelling avant
  avec zoom, la focale est fausse de 43 % alors que la trajectoire reste à 2,7 %. Ne choisir `varying` que pour un
  vrai zoom ; à focale fixe, `fixed_unknown` est nettement plus juste.
- Scène entièrement plane (un seul mur filmé de face) : la matrice essentielle à 8 points y est dégénérée, la paire de
  départ peut manquer. Non mesuré.
- Rotation seule : une seule focale pour tout le clip (pas de zoom sur pied) ; les points sont des directions à
  distance 1, justes pour poser un objet sur le décor lointain, pas pour mesurer.
- Les pistes sont suivies d'image en image (Lucas-Kanade) : un point suivi longtemps glisse un peu, ce qui borne
  probablement la dérive vers 0,3 à 1 % sur ces plans.

## Suivi de masque (lot T2, 2026-11-28)

### Banc

`worker/examples/mask_quality.rs`, sans FFmpeg : une forme texturée (octogone de 420 × 300 px en 1080p) bouge sur un
fond texturé, filmée par la caméra à la main du plan `main` de `make-clips.mjs` (mêmes sinus de tremblement et de
roulis, panoramique de 60 px/s, deux instants à 120 im./s mélangés pour le flou de bougé), plus un grain de capteur
(± 2 niveaux). Images de 960 × 540 à 30 im./s pendant 4 s, comme le plugin les demande. Le masque est posé sur le
contour de la forme à la première image ; mesure : écart de chaque sommet du tracé suivi à sa vraie place, sur chaque
image analysée, en pixels 1080p. Mouvements propres de la forme : glissement (translation), 20° par seconde
(rotation), de 100 % à 148 % en tournant un peu (échelle), panneau qui pivote jusqu'à ±20 % de fuite (perspective).

```sh
(cd worker && cargo run --release --example mask_quality)
```

### Résultats

| Mouvement   | Méthode                       | Couvert   | Écart des sommets (RMS / max) | Temps |
| ----------- | ----------------------------- | --------- | ----------------------------- | ----- |
| translation | position                      | 120 / 120 | 1,70 / 4,05 px                | 2,7 s |
| translation | perspective                   | 120 / 120 | 0,03 / 0,10 px                | 3,6 s |
| rotation    | position et rotation          | 120 / 120 | 0,01 / 0,02 px                | 4,5 s |
| échelle     | position, échelle et rotation | 120 / 120 | 0,01 / 0,03 px                | 3,4 s |
| perspective | affine                        | 8 / 120   | 6,20 / 15,26 px               | 0,3 s |
| perspective | perspective                   | 120 / 120 | 0,02 / 0,05 px                | 2,9 s |

Lecture :

- **Repère « moins de 1 px sur `main` » : atteint** pour chaque méthode adaptée au mouvement (0,05 px au pire en
  perspective). Le recalage de chaque image contre l'image de départ ramenée par le modèle évite toute dérive : le
  premier essai, qui ne recalait que tant que la zone ressemblait au départ (±10 % d'échelle, ±6°), dérivait de
  0,7 px en 8 images de perspective dans les tests de `mask.rs` (images de 320 px).
- **« Position » seule** garde 1,7 px RMS sur une translation pure : la caméra à la main roule (0,9° au plus), et une
  translation ne sait pas tourner. C'est le comportement attendu de la méthode ; « position et rotation » le corrige.
- **Affine sur une perspective** : le suivi s'arrête à la 8e image, honnêtement (écart au modèle de plus de 1 px,
  images douteuses de suite), plutôt que de poser un tracé faux. Choisir « perspective ».
- Ces chiffres sont plus bas que ceux du suivi de points sur `main` (0,15 px) : pas de compression ici, et des
  dizaines de points par zone au lieu d'un motif. À refaire sur un plan réel.

### Limites connues

- Plan rendu sans compression ni changement d'éclairage ; pas d'occultation de la forme mesurée (le suivi s'arrête
  quand elle est cachée, testé seulement dans `mask.rs`).
- Écart mesuré sur les sommets seulement ; les poignées sont transformées par le même modèle (testé dans
  `test/maskTrack.test.ts`), pas mesurées au banc.

## Suivre une surface (lot T4, 2026-11-28)

### Banc

Aucun FFmpeg : la pièce de synthèse de la caméra 3D (`worker/src/camera/scene.rs`) reçoit une surface plane, rendue
par lancer de rayons depuis une caméra connue, puis suivie par le protocole (`track_surface`) comme dans Bobine.
Les vrais coins sont ceux du panneau projetés par la vraie caméra ; le suivi part des vrais coins de la première
image (de la dernière en arrière).

```sh
(cd worker && cargo run --release --example surface_quality)   # 300 images de 960 × 540
```

300 images de 960 × 540 (la taille d'analyse du plugin pour un plan de 10 s), focale 864 px. Surfaces : une
affiche de 3 × 2 unités sur le mur du fond, à 14 unités ; un écran de 2 × 1,2 unités flottant à 7 unités devant le
décor (parallaxe avec le fond), texture fine, ou trois fois moins fine (« peu détaillé » : peu de détails dedans,
des bords contrastés). Mouvements de la caméra 3D : marche à la main (on avance de 2,5 unités : l'affiche grandit
de 22 %), panoramique de 40° avec déplacement, travelling latéral. « Bruit » : bruit de capteur gaussien (3 niveaux
de gris sur 255).

Mesure : écart de chaque coin trouvé au vrai, en pixels d'une image 1080p (écart à 960 px × 2), moyen sur toutes
les images, au pire, et à la dernière image.

### Résultats

Repère : moins de 1 px aux coins en 1080p sur `main`. Temps : Apple M1 Pro, build release, programme natif seul
(machine chargée par d'autres compilations pendant la mesure).

Avant (suivi de zone `Planar` seul, points pris jusqu'au bord de la surface) :

| Plan                           | Images suivies | Écart moyen | Pire coin | Dernière image |
| ------------------------------ | -------------- | ----------- | --------- | -------------- |
| affiche, main                  | 299 / 299      | 0,42 px     | 1,47 px   | 1,29 px        |
| affiche, main, bruit           | 299 / 299      | 0,40 px     | 1,28 px   | 0,98 px        |
| affiche, main, en arrière      | 299 / 299      | 0,33 px     | 1,54 px   | 1,45 px        |
| affiche, pano + translation    | 299 / 299      | 0,29 px     | 1,18 px   | 0,35 px        |
| écran, travelling              | 251 / 299      | 9,24 px     | 72,13 px  | perdu          |
| écran, main                    | 299 / 299      | 1,78 px     | 7,01 px   | 7,01 px        |
| écran peu détaillé, travelling | 59 / 299       | 15,21 px    | 50,74 px  | perdu          |

Après (points à 9 px des bords, puis recalage direct de toute la surface contre l'image de départ) :

| Plan                           | Images suivies | Écart moyen | Pire coin | Dernière image | Temps  |
| ------------------------------ | -------------- | ----------- | --------- | -------------- | ------ |
| affiche, main                  | 299 / 299      | 0,03 px     | 0,12 px   | 0,05 px        | 10,8 s |
| affiche, main, bruit           | 299 / 299      | 0,09 px     | 0,30 px   | 0,16 px        | 9,2 s  |
| affiche, main, en arrière      | 299 / 299      | 0,01 px     | 0,10 px   | 0,10 px        | 6,1 s  |
| affiche, pano + translation    | 299 / 299      | 0,01 px     | 0,05 px   | 0,02 px        | 5,0 s  |
| écran, travelling              | 299 / 299      | 0,01 px     | 0,03 px   | 0,02 px        | 9,8 s  |
| écran, main                    | 299 / 299      | 0,01 px     | 0,07 px   | 0,07 px        | 6,5 s  |
| écran peu détaillé, travelling | 299 / 299      | 0,01 px     | 0,04 px   | 0,02 px        | 9,7 s  |

Repère (< 1 px aux coins sur `main`) : atteint partout, 0,12 px au pire sans bruit, 0,30 px avec bruit. Avant, il
ne l'était pas : la dérive montait à 1,3 à 1,5 px en fin de plan sur l'affiche, et l'écran flottant se perdait.

### Ce qui compte

1. **Points loin des bords** : un point posé sur le bord d'un écran a une fenêtre de Lucas-Kanade (7 px de rayon)
   qui voit aussi le décor derrière, qui bouge autrement (parallaxe). Sur un écran peu détaillé, ces points de bord
   sont les plus contrastés, donc la majorité : le suivi glissait avec le fond (0,7 px par image). Les prendre à
   9 px des bords suffit.
2. **Recalage direct** : le suivi de zone ne se compare à l'image de départ que tant que la surface lui ressemble
   (échelle ± 10 %, rotation ± 6°) ; au-delà, il enchaîne les images et dérive. Le recalage de toute la surface
   (Gauss-Newton sur l'homographie, gain et décalage de luminosité, écarts pondérés) contre l'image de départ, à
   partir de la surface retenue à l'image précédente et du mouvement mesuré depuis, n'a pas cette limite : il passe
   de 1,3 px à 0,05 px en fin de plan. Il coûte environ deux fois le temps du suivi seul.

### Limites connues

- Plans synthétiques : surface parfaitement plane, mate, sans reflet ni flou de bougé, éclairage constant (le gain
  et le décalage de luminosité sont modélisés, non mesurés). Un vrai écran allumé change d'image : seule sa
  bordure, son cadre et ce qui l'entoure dans la surface dessinée restent fixes ; dessiner la surface sur le cadre
  de l'écran plutôt que sur l'image qu'il montre.
- Pas d'occultation mesurée : une main devant l'affiche fait baisser la confiance ; le suivi continue tant que la
  surface reste reconnaissable, sinon il s'arrête.
- Une surface qui sort en partie de l'image continue d'être suivie par ce qui reste visible (non mesuré).

## Stabilisateur complet (lot T3, 2026-11-28)

Banc : `worker/examples/stab_quality.rs`, sur les plans `main`, `flou` et `marche` (analyse à 480 px, 30 im./s) et un
plan **`obturateur`** fabriqué par le banc lui-même (sans FFmpeg) : un décor texturé filmé par une caméra qui glisse
(120 px/s) et tremble vite (3 à 9 Hz, jusqu'à 22 px), chaque ligne de l'image lue 0,8 image plus tard que la
première (capteur à obturateur roulant). À-coups mesurés comme plus haut (différence seconde d'un point du décor,
coins et centre), mais dans l'image de SORTIE de chaque méthode (déformation inversée point par point), en pixels
1080p. Cadrage « recadrer et agrandir », lissage 50.

```sh
(cd worker && cargo run --release --example stab_quality -- ../quality/clips)
```

| Plan       | Brut     | Position | Similitude | Perspective | Déformation locale | Image perdue (similitude) |
| ---------- | -------- | -------- | ---------- | ----------- | ------------------ | ------------------------- |
| main       | 6,17 px  | 1,58 px  | 0,14 px    | 0,19 px     | 0,25 px            | 9 % (agrandi à 105 %)     |
| flou       | 14,47 px | 4,20 px  | 0,76 px    | 0,90 px     | 1,03 px            | 20 % (112 %)              |
| marche     | 9,88 px  | 2,46 px  | 0,16 px    | 0,26 px     | 0,49 px            | 15 % (109 %)              |
| obturateur | 19,93 px | 9,05 px  | 8,94 px    | 1,47 px     | 0,75 px            | 12 % (106 %)              |

Obturateur roulant corrigé (vitesse de lecture estimée sur le clip) :

| Plan               | Similitude, sans → avec | Déformation locale, sans → avec | Lecture estimée                         |
| ------------------ | ----------------------- | ------------------------------- | --------------------------------------- |
| obturateur         | 8,94 → 2,31 px          | 0,75 → 0,76 px                  | 106 % d'image (vrai : 80 %)             |
| main, flou, marche | inchangé                | inchangé                        | 0 à 1 % : rien à corriger, rien d'abîmé |

Cadrage, en similitude : « stabiliser seulement » laisse 0 à 1,4 % de la sortie vide (bords noirs, moyenne sur le
plan) ; « synthétiser les bords » (6 images de chaque côté) les remplit tous (0,00 %) ; « recadrer » perd la même
part de l'image que « recadrer et agrandir », en bandes noires au lieu d'un agrandissement.

Temps (M1 Pro, programme natif seul) : analyse 0,4 à 0,6 s pour 120 images de 480 px (environ 7 s pour 1 min à
30 im./s) ; un réglage changé ne refait que le plan, 0,01 s (similitude) à 0,05 s (déformation locale) pour 120
images ; rendu d'une image 1080p en couleur 9 à 12 ms (recadrer et agrandir) et 13 à 17 ms (bords synthétisés), soit
**16 à 30 s de calcul pour 1 min de 1080p**, extrapolé. Le décodage et l'encodage ProRes par Bobine ne sont pas
mesurés ici (le plugin annonce 15 ms de plus par image, à vérifier dans Bobine).

Ce qui est atteint, ce qui ne l'est pas (repères, pas des seuils) :

- Similitude : à-coups divisés par 19 à 62, du même ordre que le moteur 1.1 (0,16 / 0,74 / 0,18 px avant, 0,14 /
  0,76 / 0,16 px ici) : le suivi sur tout le clip vaut la mesure image par image.
- **Position** seule laisse le roulis (1,6 à 4,2 px) : attendu, c'est sa définition.
- **Perspective et déformation locale** sont un peu moins calmes que la similitude sur une scène plane vue sans
  perspective (0,2 à 1 px) : plus de liberté, donc plus de bruit de mesure. Elles prennent l'avantage dès que l'image
  se déforme : sur le plan à obturateur roulant, 1,47 px (perspective) et 0,75 px (déformation locale) contre 8,9 px.
- **Obturateur roulant** : la correction (un cisaillement par image, vitesse estimée) ramène la similitude de 8,9 à
  2,3 px, sans rien abîmer sur les plans qui n'en ont pas. La vitesse estimée (106 %) dépasse la vraie (80 %) : la
  vitesse de la caméra mesurée d'une image à l'autre sous-estime un tremblement de 9 Hz, le paramètre compense.
  Pour un plan très ondulé, la déformation locale reste la meilleure (0,75 px), avec ou sans correction.
- Pas encore de plan réel avec parallaxe forte (premier plan proche, fond lointain) : c'est là que la déformation
  locale devrait gagner sur la perspective. À mesurer sur un vrai plan.

Réglage essayé sans gain : rigidité des cases du maillage. Plus rigide (1,0) : 0,21 / 0,98 / 0,33 px sur les plans
plans mais 1,05 px sur `obturateur` et moins de parallaxe suivie ; plus souple (0,25) : l'inverse (0,30 / 1,13 / 0,78
et 0,53 px). Gardé : 0,5.

## Plans réels (2026-11-29, Trackine 2.2 en préparation)

L'utilisateur a essayé Trackine 2.1 sur de vrais plans : « les algorithmes fonctionnent très mal ». Tout ce qui précède
ne porte que sur des plans de synthèse ; cette section mesure les outils sur de vrais plans, explique ce qui casse et
donne les chiffres avant et après les corrections. Ce sont des repères, pas des seuils.

### Banc

Plans téléchargés par `bash scripts/quality/fetch-real.sh` dans `quality/real/` (hors git, ~45 min : le serveur de
Xiph débite ~1,5 Mo/s), décrits dans `scripts/quality/real-shots.json` (licence, ce que chaque plan éprouve, surfaces
et masques posés). Tous viennent de Tears of Steel (Blender Foundation, CC-BY 3.0, mango.blender.org) :

| Plan          | Source                                  | Ce qu'il éprouve                                                          |
| ------------- | --------------------------------------- | ------------------------------------------------------------------------- |
| `tos-panel`   | plan brut 02_3a, images 0 à 149         | surface plane (un appareil), perspective, main qui passe devant           |
| `tos-room`    | plan brut 04_2a, images 0 à 149         | panoramique, fond vert sans texture, acteurs qui entrent                  |
| `tos-street`  | plan brut 05_1a, images 0 à 149         | travelling dans une rue, parallaxe, poteau au premier plan                |
| `tos-face`    | plan brut 08_3a, images 0 à 119         | visage, panneau vert presque uni à marqueurs                              |
| `tos-rail`    | film 1080p, 258,5 s à 264,5 s           | grue derrière une rambarde (premier plan qui cache tout), compression     |
| `tos-closeup` | film 1080p, 315,5 s à 319,9 s           | gros plan de visage, faible profondeur de champ                           |
| `tos-dark`    | film 1080p, 158,7 s à 164,7 s           | plan sombre à la main, mouvement rapide, grain                            |

Plans bruts : EXR linéaires 1920 × 1012 à 24 im./s, passés en sRGB 8 bits puis en H.264 quasi sans perte. Manquent
encore : un plan de drone et une vidéo de téléphone (Wikimedia Commons en a sous CC-BY, mais leur serveur refusait
le téléchargement automatisé ce jour-là).

`cd worker && cargo run --release --example real_quality -- ../quality/real` extrait les images comme Bobine les
donne au plugin (`media.frames` : réduction bilinéaire, luminance BT.709, 24 im./s ici) à la taille que le plugin
demande (`plugin` : 960 px pour suivre, 480 px pour stabiliser et pour la caméra), à 960 px pour tout (`mid`) et à la
plus grande que Bobine accepte (`full`, 1920 px). Mesures, sans vérité terrain :

- **aller-retour** : suivi en avant jusqu'à la dernière image suivie, puis en arrière depuis cette image et cette
  position ; écart au départ en pixels de la source (pire coin pour une surface, pire sommet pour un masque) ;
- **suivi** : part des images suivies avant l'arrêt (un point arrêté au bord est compté « sorti du cadre ») ;
- **à-coups** de la stabilisation : différence seconde de pistes indépendantes (Lucas-Kanade à la taille du lot,
  aller-retour à 0,3 px), médiane sur les pistes à chaque image (les acteurs ne comptent pas), moyenne quadratique ;
- **caméra** : état, erreur de reprojection moyenne, focale trouvée ;
- **au vrai** : quatre vis du plan `tos-panel` annotées à la main à 6 images (`scripts/quality/annotations/`, zoom 8×,
  précision ±1 px : c'est le plancher de cette mesure). Le suivi de points les suit ; le suivi de surface les porte par
  l'homographie de la plaque.

Le moteur est une interface (`Engine` dans `real_quality.rs`) : `ENGINE=/chemin/programme` compare tout programme qui
parle le protocole 1 (un futur moteur à réseau de neurones, par exemple) sur les mêmes plans et les mêmes mesures.

### Diagnostic de Trackine 2.1

Chiffres « avant » ci-dessous ; résultats détaillés dans `quality/real/results/` (hors git).

1. **Suivre une surface** dérivait de 2,8 à 6,9 px (aller-retour, `tos-panel`) et de 15,9 px sur le grand
   quadrilatère, se perdait sur la carte murale (63 % du plan) et sur la porte de la rue (27 à 36 %), refusait le
   panneau vert (« trop uni »). Cause mesurée : le recalage direct sur l'image de départ échouait dès qu'une main
   couvrait une partie de la zone (27 images de suite sur 150) : poids de Huber trop tolérants, 12 itérations sans
   pyramide, et un recalage rejeté s'il s'écartait de plus de 3 px de la prédiction. Le premier étage (points FAST et
   Lucas-Kanade) prenait alors le relais et dérivait, puis s'arrêtait pour de bon à moins de 6 points cohérents.
2. **Suivi de points** : le motif fixe, comparé en translation seule, perd sa ressemblance quand le détail tourne,
   change d'échelle ou porte un reflet ; la confiance tombe sous 80 % et le réglage par défaut du plugin (« s'arrêter »)
   arrête le point. Une vis du panneau, avec un bord chromé, s'arrêtait dès la 2e image à pleine résolution. En
   « continuer », les points sautent sur le premier plan qui passe (rambarde : 67 px d'aller-retour médian).
   Bug trouvé : un point prédit hors de l'image faisait paniquer le programme (`clamp` min > max), corrigé.
3. **Masque** : même premier étage que la surface ; le visage en perspective dérivait de 21 px (aller-retour) à 960
   px et s'arrêtait après 8 % du plan à pleine résolution.
4. **Stabilisateur** : bon sur les plans où le décor domine (à-coups divisés par 4 à 12). Mauvais quand des acteurs
   couvrent l'essentiel de ce qui est texturé : sur `tos-room` (fond vert sans texture, acteurs qui entrent), il AJOUTE
   des à-coups (0,48 px brut → 2,35 px à 480 px). La série des corrections le montre : échelle et rotation basculent
   vers 55-65 images, quand l'acteur entre. Même chose sur `tos-dark` à pleine résolution (1,08 → 3,99 px).
5. **Caméra 3D** : à 480 px, le travelling de rue et la grue derrière la rambarde passaient pour une rotation pure
   (« no_parallax », focale absurde jusqu'à 9 600 px). Cause : la focale de départ, choisie pour expliquer la paire par
   une rotation, part vers l'infini (une très longue focale rend toute translation semblable à une rotation).
6. **Ce que le plugin envoie** : le gris 8 bits suffit pour ces plans ; la taille compte surtout pour la caméra (480 px
   trop peu : erreur de reprojection 1,1 à 2,8 px contre 0,4 à 1,5 px à 960 px) et pour le stabilisateur sur `tos-room`.

### Corrections (programme natif)

- **Moteur de surface à la Mocha** (`worker/src/align.rs`, `surface.rs`) : toute la zone de l'image de départ recalée
  sur chaque image par alignement direct (Lucas-Kanade additif, Levenberg-Marquardt), pyramide de 6 étages, gain et
  décalage de luminosité, poids de Huber puis de Tukey (échelle robuste), recherche exhaustive de la translation à
  l'étage le plus réduit (« grand mouvement »), modèles translation, similitude, affine et perspective. Départs : la
  surface prédite, la précédente, sinon un recalage d'image à image puis de nouveau sur le départ. Surface cachée ou
  méconnaissable : portée par la prédiction (images « doubtful ») 2 s au plus, recalée aux deux bouts quand elle
  revient ; jamais revue, arrêt à la dernière image sûre. Paramètres facultatifs ajoutés à `track_surface` (le sens
  des autres ne change pas) : `motion`, `exclude` (polygones de la surface à ne pas comparer, attachés à elle : l'image
  d'un écran qui change) et `search`.
- **Masque** : le même suivi de zone pour position, similitude, affine et perspective (« position et rotation » garde
  l'ancien moteur).
- **Suivi de points** : après la corrélation, recalage direct du motif DE DÉPART en similitude (échelle, rotation, gain,
  Tukey) ; le motif cherché est redessiné à la forme courante ; confiance = ressemblance des pixels qui suivent le
  modèle, réduite quand moins des trois quarts le suivent. L'affine a été essayée : un peu meilleure au vrai, nettement
  moins bonne sur la rue (76 % suivis au lieu de 85 %).
- **Caméra 3D** : quand la focale de départ dépasse 2,5 fois le côté de l'image, trois focales usuelles sont essayées
  pour la paire de départ. Une focale plausible reste seule essayée (sinon une vraie rotation pure montre une fausse
  parallaxe : essayé, le banc de synthèse passait de 1,1 % à 14,7 % de dérive).

### Avant et après

Aller-retour en pixels de la source (médiane / max), suivi en part du plan, écart au vrai (RMS / max) :

| Outil   | Plan, cible              | Taille | Avant                                 | Après                                 |
| ------- | ------------------------ | ------ | ------------------------------------- | ------------------------------------- |
| surface | panel, plaque            | 960    | 100 %, 6,85 px, vrai 1,87 / 4,04 px   | 100 %, 0,38 px, vrai 1,48 / 2,36 px   |
| surface | panel, plaque            | 1920   | 100 %, 2,78 px, vrai 1,39 / 2,40 px   | 100 %, 0,47 px, vrai 1,50 / 2,56 px   |
| surface | panel, appareil (+ main) | 960    | 100 %, 15,86 px                       | 100 %, 1,40 px                        |
| surface | room, carte murale       | 960    | 63 % (perdue)                         | 100 % (sort du cadre : pas de retour) |
| surface | street, porte            | 960    | 36 % (perdue)                         | 100 %, 25,5 px                        |
| surface | street, porte            | 1920   | 27 %, 15,5 px                         | 100 %, 13,8 px                        |
| surface | face, panneau vert       | 960    | refusée (« trop uni »)                | 100 % (pas de retour mesurable)       |
| masque  | panel, plaque            | 960    | 1,63 px                               | 0,39 px                               |
| masque  | face, tête               | 1920   | 2,31 px                               | 1,09 px                               |
| masque  | closeup, visage          | 960    | 21,28 px                              | 1,47 px                               |
| masque  | closeup, visage          | 1920   | 8 % du plan, 5,78 px                  | 100 %, 1,21 px                        |
| points  | panel, vis annotées      | 960    | vrai 1,24 / 2,72 px                   | vrai 1,14 / 1,79 px                   |
| points  | panel, vis annotées      | 1920   | une vis perdue dès la 2e image        | les quatre suivies, 1,22 / 2,06 px    |
| points  | street, 12 coins         | 960    | 75 %, 0,13 / 98 px                    | 85 %, 0,06 / 0,91 px                  |
| points  | face, 12 coins           | 960    | 88 %, 0,09 / 141 px                   | 95 %, 0,28 / 67 px                    |
| caméra  | street                   | 480    | rotation pure (faux), focale 5 672 px | résolue, 1,84 px, focale 5 478 px     |
| caméra  | street                   | 960    | rotation pure (faux)                  | résolue, 0,90 px, focale 4 385 px     |
| caméra  | rail                     | 480    | rotation pure (faux), focale 9 600 px | résolue, 2,48 px, focale 4 396 px     |

Temps (M1 Pro) : la surface coûte 3 à 4 s pour 150 images à 960 px (1,1 s avant), 4,5 à 5 s à 1920 px ; les points
2 à 3 s pour 12 points à 960 px. Bancs de synthèse inchangés (surface : 0,01 à 0,09 px moyen ; caméra : mêmes chiffres).

### Ce qui reste mauvais

- **Stabilisateur sur des acteurs dominants** (`tos-room` : 0,48 → 2,35 px à 480 px, 0,86 px à 960 px ; `tos-dark` à
  pleine résolution : 1,08 → 3,99 px). Non corrigé. Piste : mémoire des pistes du décor (une piste qui a suivi le décor
  pendant des secondes pèse plus qu'une piste neuve), recherche du modèle cohérent avec les images voisines.
  Attention au brevet Microsoft US 9 697 587 (lissage adapté aux erreurs d'estimation, voir `docs/rea-mocha-ae.md`).
- **Surface sur une zone traversée par un premier plan fin** (`tos-street`, porte barrée par la rambarde) : le modèle
  perspective plie le bas de la zone vers la rambarde (coin bas à ±5 px d'une image à l'autre). Il faut exclure la
  rambarde (`exclude`, ou un calque d'exclusion qui bouge, que le protocole n'a pas encore) ou ajouter un lissage du
  modèle comme Mocha.
- **Panneau vert presque uni** (`tos-face`) : suivi sans se perdre, mais le retour ne se mesure pas (la surface sort du
  cadre) ; à annoter pour savoir.
- **Points sur un premier plan qui passe** (`tos-rail`) et **plans sombres et rapides** (`tos-dark`) : 56 à 68 % suivis,
  le reste sort du cadre ou s'arrête sous 80 % : c'est le réglage « s'arrêter » du plugin qui décide.
- **Caméra** : reprojection de 0,4 à 2,5 px sur ces plans, contre 0,15 px en synthèse ; la focale trouvée varie avec la
  taille (rail : 1 944 px à 1920, 4 396 px à 480). Non comparée à la vérité (inconnue).
- La précision au vrai est bornée par l'annotation (±1 px) : sous 1 px, seul l'aller-retour départage.

### Ce que le plugin doit changer pour en profiter

- **Caméra 3D à 960 px** au lieu de 480 (`CAMERA_BOX`) : reprojection divisée par 2 à 3 sur les trois plans.
- **Stabilisation « détaillée » (960 px) par défaut** quand le lot tient dans le budget : `tos-room` 2,35 → 0,86 px.
- **Suivi de points** : envisager « adapter le motif » sous le seuil plutôt que « s'arrêter » comme réglage par défaut
  (le comportement par défaut d'After Effects est à vérifier dans sa version courante) ; la confiance est maintenant
  robuste, donc moins d'arrêts injustifiés.
- **Surface** : exposer `motion` (modèles de Mocha), `exclude` (zone de l'écran qui change d'image, à dessiner dans la
  surface) et `search` ; afficher les images « doubtful » portées par la prédiction autrement que les sûres.
- Pas besoin de la couleur ni de la pleine résolution pour ces plans : 960 px en gris suffit au suivi (1920 px n'apporte
  rien de mesurable au vrai sur `tos-panel`).
