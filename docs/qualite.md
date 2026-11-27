# Qualité du suivi et de la stabilisation

Passe de qualité du 2026-11-27 (Trackine 1.1.0), mesurée comme celle de Scaline : des plans au mouvement connu, un
chiffre avant et après chaque changement.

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
- suivi : zone de 360 × 120 px (un titre), écart au vrai sur chaque image, et part du clip couverte avant l'arrêt.

```sh
node scripts/quality/make-clips.mjs
(cd worker && cargo run --release --example quality -- ../quality/clips)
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

## Limites connues

- Plans synthétiques seulement : pas de rolling shutter, pas de parallaxe (la scène est plane), pas de changement
  d'éclairage. À refaire sur de vrais plans tournés au téléphone dès qu'il y en a dans `bench/media`.
- Pendant une occultation, la zone suit la caméra : juste pour un élément du décor, approché pour un objet qui bouge
  seul (une voiture), dont la trajectoire cachée est recalée aux deux bouts mais pas mesurée.
- Le flou fort reste le cas le plus difficile du suivi (1,9 px RMS) : la zone floue ressemble moins à son motif de
  référence net.
