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
# suivi de points seul (une vingtaine de secondes) :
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
