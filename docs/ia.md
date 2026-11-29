# IA locale dans Trackine (2.2)

Décision de l'utilisateur du 2026-11-29 : Trackine 2.2 ajoute des modèles d'IA légers, sous licence permissive,
qui tournent sur la machine et ne coûtent rien à l'usage. L'IA retrouve l'objet ; la méthode classique reste et
affine au sous-pixel. Ce document est l'étude de faisabilité, puis le mode d'emploi de ce qui est fait.

État (Trackine 2.2, Bobine 0.6.6) : **masque par IA** (EdgeTAM, identique au modèle d'origine) branché dans l'outil
Masque de l'espace ; **« Retrouver la surface »** par correspondances XFeat (`ml_match`, identiques à l'original)
branché dans l'outil Surface et mesuré sur plans réels (§ 8) ; fichiers déclarés dans `resources` du manifeste et
téléchargés par Bobine (§ 5). Reste avant la publication : la release `ia-1` des fichiers. TAPNext : mesuré, trop
lourd (388 Mo, ~1,9 s par image), écarté pour l'instant (§ 8).

## 1. Licences vérifiées (code ET poids, sur les dépôts officiels, le 2026-11-29)

| Modèle                                                             | Code              | Poids        | Où c'est écrit                                                                                                                                                                                        | Verdict      |
| ------------------------------------------------------------------ | ----------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| EdgeTAM (Meta)                                                     | Apache-2.0        | Apache-2.0   | `LICENSE` ; README § License : « The EdgeTAM model checkpoints and code are licensed under Apache 2.0 ». Poids dans le dépôt (`checkpoints/edgetam.pt`, commit `7711e01`)                             | retenu, fait |
| TAPNext, BootsTAPNext, TAPNext++ (Google DeepMind, dépôt `tapnet`) | Apache-2.0        | Apache-2.0   | README § License and Disclaimer : « All pre-trained model checkpoints released in this repository and linked from this README (including … TAPNext, TAPNext++ …) are also licensed under Apache 2.0 » | retenu       |
| ALIKED (Zhao Xiaoming)                                             | BSD-3-Clause      | BSD-3-Clause | `LICENSE` ; poids dans le dépôt (`models/aliked-*.pth`)                                                                                                                                               | permis       |
| LightGlue (cvg, ETH)                                               | Apache-2.0        | Apache-2.0   | README § License : « The pre-trained weights of LightGlue and the code … are released under the Apache-2.0 license » ; poids ALIKED et DISK seulement (celui de SuperPoint exclu)                     | permis       |
| XFeat + LighterGlue (verlab)                                       | Apache-2.0        | Apache-2.0   | `LICENSE` du dépôt, poids dans le même dépôt (`weights/xfeat.pt`, `weights/xfeat-lighterglue.pt`), aucune clause à part pour eux                                                                      | permis       |
| ONNX Runtime (Microsoft)                                           | MIT               | sans objet   | `LICENSE` de la roue ; `ThirdPartyNotices.txt` : composants permissifs, Eigen en MPL-2.0 (fichier par fichier), Mbed TLS au choix Apache-2.0 ou GPL                                                   | permis       |
| `ort` (pykeio)                                                     | MIT OR Apache-2.0 |              | crates.io                                                                                                                                                                                             | permis       |

Écartés : CoTracker3 (poids CC-BY-NC), SuperPoint et son LightGlue (licence Magic Leap restrictive), VGGT de base
(non commercial). Jeux de données d'entraînement : les licences du code et des poids permettent l'usage
commercial ; l'effet des conditions des jeux de données (SA-V, Kubric, MegaDepth…) n'est tranché par aucun
texte, même zone grise que Scaline. Textes dans `THIRD_PARTY_NOTICES.md` et `licenses/`.

## 2. Moteur d'inférence

Mesuré sur ce Mac (M1 Pro, 8 cœurs de performance, 16 Go), EdgeTAM en entrée 1024 × 1024, temps par image :

| Moteur                                                          | Encodeur     | Attention mémoire | Décodeur | Mémoire | **Total**                      | Ajout au paquet                                  | GPU                    |
| --------------------------------------------------------------- | ------------ | ----------------- | -------- | ------- | ------------------------------ | ------------------------------------------------ | ---------------------- |
| **ONNX Runtime 1.32, processeur (`ort`, chargement dynamique)** | 232 à 280 ms | 280 à 330 ms      | 24 ms    | 61 ms   | **~620 ms**                    | +0,6 Mo par programme (bibliothèque téléchargée) | non (voir plus bas)    |
| ONNX Runtime + CoreML                                           | 469 ms       | échec             | échec    | 147 ms  | —                              |                                                  | Mac seulement, fragile |
| `tract` 0.23 (pur Rust, processeur)                             | 494 ms       | 300 ms            | 48 ms    | 84 ms   | ~925 ms                        | +17 Mo par programme (×4 plateformes)            | non                    |
| PyTorch 2.15 processeur (référence)                             | 385 ms       | 195 ms            |          |         | ~1 050 ms (prédicteur complet) |                                                  |                        |
| PyTorch 2.15 MPS f32 / f16 (plafond GPU de ce Mac)              | 63 / 42 ms   | 108 / 69 ms       |          |         | ~200 / ~130 ms                 |                                                  | Metal                  |

Comparaison :

- **`ort` en chargement dynamique : retenu.** Couvre tous les opérateurs des trois familles de modèles (le graphe
  exporté de PyTorch passe tel quel), sorties identiques à PyTorch (IoU ≥ 0,999), 0,6 Mo de plus par programme
  natif. Le prix : la bibliothèque (22 à 35 Mo par plateforme, 8 à 13 Mo compressée) se télécharge comme les
  poids, et rien ne tourne sur le GPU pour l'instant. CoreML échoue sur l'attention (formes dynamiques) et n'est
  pas plus rapide sur l'encodeur ; DirectML (Windows) demande une autre construction d'ONNX Runtime, non essayée.
- **`tract`** : pas de bibliothèque à télécharger, mais 1,5 fois plus lent et 17 Mo par programme natif, soit
  ~70 Mo pour quatre plateformes (au-delà du plafond de 50 Mo une fois les autres fichiers comptés).
- **`burn` (wgpu) et `candle`** : non mesurés. `burn` demande l'import ONNX à la compilation (couverture des
  opérateurs incertaine pour l'attention à RoPE, `ScatterND`, les formes dynamiques) et embarque cubecl + wgpu ;
  `candle` n'a de GPU que Metal et CUDA (rien pour Windows sans NVIDIA ni Linux sans CUDA), et chaque modèle
  s'y réécrit à la main. Ni l'un ni l'autre ne fait mieux que `ort` sur les trois critères à la fois.
- **WGSL à la main (comme Scaline)** : le seul chemin vers le GPU sur les trois systèmes sans rien télécharger
  d'autre que les poids. Gain attendu : 3 à 5 fois (plafond MPS ci-dessus). Coût : réécrire RepViT, l'attention
  mémoire à RoPE, le percepteur, le décodeur de SAM en shaders, puis TAPNext et LightGlue. À faire seulement si
  ~0,6 s par image gêne à l'usage ; le découpage en quatre graphes et les tests de référence de ce lot servent
  tels quels.

Précision des poids : stockés en f16 (fichiers deux fois plus petits), calcul en f32 (ONNX Runtime replie les
`Cast` au chargement). IoU avec le prédicteur PyTorch f32 : moyenne 0,9988 à 0,9996, minimum 0,975 sur une
image de 60.

## 3. Tailles

| Fichier                                                      | Taille           | Compressé |
| ------------------------------------------------------------ | ---------------- | --------- |
| EdgeTAM : 4 graphes ONNX + `edgetam.json` (f16)              | 28,5 Mo          | 25,9 Mo   |
| ONNX Runtime macOS arm64 (1.32.0)                            | 35,3 Mo          | 9,8 Mo    |
| ONNX Runtime macOS x64 (1.23.2, dernière version pour Intel) | 30,8 Mo          | 8,4 Mo    |
| ONNX Runtime Linux x64 (1.32.0)                              | 34,8 Mo          | 13,1 Mo   |
| ONNX Runtime Windows x64 (1.32.0)                            | 22,7 Mo          | 7,6 Mo    |
| BootsTAPNext (TrecViT-B, 194 M paramètres, mesuré)           | 388 Mo en f16    |           |
| XFeat (2 graphes ONNX, f32) ; LighterGlue (non utilisé)      | 2,7 Mo ; 10,8 Mo | 2,5 Mo    |
| ALIKED-n16 + LightGlue (f32)                                 | 2,7 + ~45 Mo     |           |

Paquet (`pnpm build`, dossier `package/`, macOS arm64 seul) : 1,9 Mo avant ce lot (programme natif de 1,5 Mo,
zip de 0,78 Mo), 2,5 Mo après (programme natif de 2,1 Mo : le code de l'IA et `ort`, sans ONNX Runtime ; zip de
0,92 Mo, avis de tiers compris). Pour quatre plateformes, environ +2,4 Mo en tout. Rien de lourd n'entre dans le paquet.

## 4. Vitesse et qualité d'EdgeTAM (mesures)

Plans libres d'essai (`examples/` du dépôt EdgeTAM, hors git), 60 images 1024 × 576, masque de départ = contour
d'EdgeTAM sur une boîte autour de l'objet. Vérité de référence : le prédicteur vidéo officiel (PyTorch, f32).
`cargo run --release --example ml_quality -- <ressources> <cas>`.

| Plan                                       | Masque IA (programme natif) | Tracé rendu, 16 / 32 / 64 sommets | Suivi classique 2.1 (`track_mask`)                                |
| ------------------------------------------ | --------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| Chien qui court, laisse (`01_dog`)         | IoU 0,9988 (min 0,975)      | IoU 0,958 / 0,981 / 0,989         | s'arrête à la 1re ou 2e image (position, similitude, perspective) |
| Skateur dans une rampe (`03_skateboarder`) | IoU 0,9996 (min 0,998)      | IoU 0,959 / 0,982 / 0,989         | s'arrête dès la 1re image                                         |

Lecture : l'IA suit des objets qui se déforment (pattes, corps), là où le moteur classique, fait pour une zone
rigide, perd tout de suite. Le tracé de 32 sommets colle à 98 % au masque ; 64 sommets pour les détails fins.
Le temps (~0,62 s par image sur le processeur) fait de « Masque (IA) » un calcul de fond : 10 s de plan à
12 images par seconde = ~75 s.

## 5. Téléchargement et conservation des fichiers (Bobine 0.6.6)

Les fichiers de l'IA ne vont pas dans le paquet (ONNX Runtime seul pèserait 39 Mo compressés pour quatre plateformes,
à chaque mise à jour) : Bobine 0.6.6 les télécharge au premier usage (`crates/extensions/src/resources.rs` de Bobine,
SDK 0.7.0, commit `61966dc`). Jamais le plugin ni son programme natif.

**Manifeste** (`bobine.json`, champ `resources`) : une liste PLATE, une entrée par fichier, épinglée par sa somme
(le manifeste est signé avec le paquet, la somme vaut signature). ONNX Runtime a une entrée par plateforme, même
`id`, avec `platform` :

| `id`               | `path`                                                                                                                            | Taille                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `onnxruntime`      | `onnxruntime/libonnxruntime.dylib` (`darwin-arm64`, `darwin-x64`), `onnxruntime/libonnxruntime.so`, `onnxruntime/onnxruntime.dll` | 35,3 / 30,8 / 34,8 / 22,7 Mo |
| `edgetam-encoder`  | `edgetam/edgetam_encoder.onnx`                                                                                                    | 10,0 Mo                      |
| `edgetam-mem-attn` | `edgetam/edgetam_mem_attn.onnx`                                                                                                   | 6,0 Mo                       |
| `edgetam-decoder`  | `edgetam/edgetam_decoder.onnx`                                                                                                    | 9,1 Mo                       |
| `edgetam-mem-enc`  | `edgetam/edgetam_mem_enc.onnx`                                                                                                    | 3,5 Mo                       |
| `edgetam-config`   | `edgetam/edgetam.json`                                                                                                            | 21 Ko                        |
| `xfeat`            | `xfeat/xfeat.onnx`                                                                                                                | 2,7 Mo                       |
| `xfeat-sample`     | `xfeat/xfeat_sample.onnx`                                                                                                         | 1 Ko                         |

Adresses : `https://github.com/evanosm/bobine-trackine/releases/download/ia-1/<fichier>` (release `ia-1`, publiée à
la main par `scripts/models/publish-resources.sh` : **à faire avant de publier la 2.2**, sinon le téléchargement
répond `network`). `scripts/models/prepare-resources.sh` écrit ces entrées (`resources.json`) à partir des fichiers
convertis. Plafonds de Bobine : 512 Mo par ressource et au total par plateforme, 64 ressources, HTTPS sur
`github.com`, `objects.githubusercontent.com` ou `release-assets.githubusercontent.com`.

Ce que Bobine fait : accord de l'utilisateur au premier `fetch` (nom du plugin, fichiers, taille), téléchargement
dans ses tâches de fond (Annuler), somme vérifiée, fichiers gardés entre les sessions et les mises à jour du plugin,
supprimés à la désinstallation ; le programme natif les lit dans `BOBINE_RESOURCES_DIR` (`<dossier>/<path>`) et n'y
écrit jamais. Ses propres données vont dans `BOBINE_DATA_DIR` (les suivis restent d'une session à
l'autre).

**Côté plugin** : une seule couche parle à l'API, `src/ml/resources.ts` :

- `FEATURE_RESOURCES` : les ids par usage (`mask` : ONNX Runtime + les cinq fichiers d'EdgeTAM ; `match` : ONNX
  Runtime + XFeat) ;
- `availabilityOf(usage, états, ml_status)` (pure, testée) : `ready`, `missing` (octets restants), `downloading`
  (part reçue), `failed` (code de la dernière erreur), `unsupported` (Bobine sans `resources.status`, qui répond
  `unknown_method`, ou aucune ressource déclarée). Des fichiers déjà là pour le programme natif (`ml_status`, par
  exemple posés à la main dans `resources/` du dossier de travail en développement) comptent comme prêts ;
- `fetchFeature(usage)` : `bobine.resources.fetch(ids)` des seuls fichiers manquants, appelé seulement après un geste
  de l'utilisateur (« Télécharger », « Retrouver la surface ») ; rend le code d'erreur de Bobine (`refused`, puis
  aucune nouvelle demande pendant 10 s ; `cancelled` et `network`, relancer reprend ; `checksum`, `disk_full`,
  `too_large`, `busy`, `unknown_resource`, `not_allowed`), dit à l'utilisateur par `fetchAi` (`src/ml/run.ts`) ;
- `onResourceProgress` : l'événement `resources` (`{ resource, downloaded, total, value }`), relayé à l'espace quatre
  fois par seconde au plus.

## 6. EdgeTAM dans le programme natif

### Conversion (`scripts/models/edgetam/export.py`)

Le modèle est coupé en quatre graphes ONNX ; la logique du prédicteur vidéo (choix des mémoires, des
pointeurs, du masque) est réécrite en Rust (`worker/src/ml/edgetam.rs`), au détail près :

| Graphe                  | Entrées                                                                                                             | Sorties                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `edgetam_encoder.onnx`  | image `[1,3,1024,1024]`                                                                                             | `feat_s0`, `feat_s1`, `vision` `[1,256,64,64]`, `vision_pos`                     |
| `edgetam_mem_attn.onnx` | `vision`, `vision_pos`, `memory` `[1,n,64]`, `memory_pos`, `q_cos`/`q_sin` `[4096,128]`, `k_cos`/`k_sin` `[n,128]`  | `pix` `[1,256,64,64]`                                                            |
| `edgetam_decoder.onnx`  | `pix`, `feat_s0`, `feat_s1`, `coords` `[1,p,2]`, `labels` `[1,p]` (i32), `mask` `[1,1,1024,1024]`, `has_mask` `[1]` | `masks` `[1,4,256,256]`, `ious` `[1,4]`, `obj_ptrs` `[1,4,256]`, `score` `[1,1]` |
| `edgetam_mem_enc.onnx`  | `vision`, `mask_for_mem` `[1,1,1024,1024]`                                                                          | `mem` `[1,512,64]`, `mem_pos`                                                    |

La RoPE (rotation des requêtes et des clés de l'attention) arrive en tables cos / sin par jeton : la mémoire
garde une taille libre (1 à 7 images, 1 à 16 pointeurs) sans nombre entier dans le graphe, et le graphe évite
les nombres complexes que l'export ONNX ne sait pas écrire. Détails reproduits : mémoire arrondie en bfloat16,
image de départ binarisée pour la mémoire, repli sur le meilleur des trois masques quand le masque unique est
instable, réduction avec anticrénelage de PyTorch (`worker/src/ml/resample.rs`, valeurs de référence de PyTorch
dans les tests). Non repris : le bouchage des petits trous (CUDA seulement ; le prédicteur le saute lui-même
sur processeur).

### Méthodes du protocole

`ml_status` `{}` → `{ resources: "bobine" | "work", runtime: bool, models: { edgetam: bool, xfeat: bool } }`.

`ml_mask_track` :

```
{ frames: "<en-tête rgba>", outline?: [{x, y}], box?: {x, y, w, h},
  session?: "<id>", points?: 4..128 (32), overlap?: bool }
→ { session, resumed, width, height, points,
    frames: [{ t, path: [{x, y, ix, iy, ox, oy}] | null, area, iou, score, confidence,
               state: "set" | "reliable" | "doubtful" | "lost" }] }
```

- images `rgba` de `media.frames`, 1024 de côté au plus (EdgeTAM travaille en 1024²) ;
- repère : pixels du lot, origine au COIN haut gauche (celui de `layerToLot`), poignées relatives ;
- départ : `outline` (tracé aplati, rastérisé : un pixel est dedans si son centre l'est) ou `box` ;
- `session` : la mémoire reste dans le programme natif ; un appel suivant avec la même `session` la reprend
  (`resumed: true`). Avec `overlap: true`, la première image du lot est la dernière déjà suivie : sautée en
  reprise, ou servant de nouveau départ avec `outline` si la mémoire a été perdue (programme arrêté après 60 s
  sans appel) ;
- sortie : plus grande zone du masque, bord au sous-pixel (carrés marchants sur les logits), `points` sommets
  également espacés, départ au plus près du premier sommet de l'image précédente et même sens que le tracé de
  départ (pas de rotation entre images clés), poignées ajustées aux moindres carrés (un coin reste un coin) ;
- `lost` : objet caché ou sorti (score d'objet négatif) ; le suivi continue et le retrouve quand il revient ;
  `doubtful` : IoU estimée < 0,5 ou aire qui double d'une image à l'autre ;
- erreurs : `ml_missing` (message = `onnxruntime`, `edgetam` ou `xfeat`), `ml_runtime`, `ml_model`, `ml_inference`,
  `bad_region` (tracé vide), `bad_format` (images en gris).

## 7. API pour l'interface (`src/ml/`) et branchement dans l'espace

`registerMaskAi()` (branché dans `src/main.ts`) écoute les messages du panneau ; tout le calcul est dans la logique,
l'espace n'a qu'à envoyer et écouter :

```ts
// panneau → logique
{ type: "mask-ai-check" }
{ type: "ai-fetch", feature: "mask" | "match" }   // sur un geste de l'utilisateur
{ type: "mask-ai-run", clip, mask, from /* s du média */, to?, points? /* 4..128, 32 */, fps? /* 12 */ }
// logique → panneau
{ type: "mask-ai-status", status: { resources, runtime, models: { edgetam, xfeat? } } | null,
  availability: { mask: AiAvailability, match: AiAvailability } | null }   // aussi pendant un téléchargement
{ type: "mask-ai-done", clip, mask, frames, lost, applied }
```

Dans l'outil Masque de l'espace (`src/workspace/mask.ts`), « IA (contour de l'objet) » est un choix de plus dans
« Modèle », gardé par l'espace (le suivi classique garde son propre modèle). Il montre « Sommets » (16, 32 par
défaut, 64), « Fichiers » (sur cet ordinateur, taille à télécharger, avancement, interruption) et « Télécharger » ;
grisé, avec une infobulle, quand `availability.mask` vaut `unsupported`. Le bouton principal devient « Suivre le
contour » ; avec T, il envoie `mask-ai-run` depuis l'image affichée jusqu'à la fin du clip (les autres boutons de
suivi sont grisés, comme pour la caméra). Pendant le calcul, la carte « En cours » habituelle (`status`, action
`mask`) montre la progression et Annuler marche comme pour les autres outils. À la fin, la logique propose les
images clés (Appliquer / Annuler, une étape d'historique) : le tracé du masque est REMPLACÉ en entier par un tracé
de `points` sommets (Bobine exige le même nombre de sommets à chaque image clé), une image clé linéaire par image
analysée ; « Dernier suivi » dit les images analysées et perdues.

Fonctions pures réutilisables (`src/ml/maskAi.ts`, `src/ml/resources.ts`, testées dans `test/mlMaskAi.test.ts`) :
`aiOutline`, `aiPathToLayer`, `aiKeys`, `aiMaskCommands`, `mergeAiFrames`, `asMaskAiMessage`, `aiReady`,
`availabilityOf`, `missingIds`. Textes des notifications : `src/ml/text.ts` ; ceux de l'espace : `src/i18n.ts`.

## 8. TAPNext (mesuré, écarté pour l'instant) et correspondances XFeat (fait)

### TAPNext : trop lourd pour un modèle « léger »

Mesuré avec `scripts/models/tapnext/export.py` (BootsTAPNext, poids Jax officiels convertis par
`restore_model_from_jax_checkpoint`, un pas de suivi en ligne exporté en ONNX avec l'état de la récurrence en
entrée et en sortie) :

|                                    | BootsTAPNext (TrecViT-B, 256 × 256)                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| Paramètres                         | 194 M : **388 Mo en f16** à télécharger (777 Mo en f32 ; TAPNext++ : point de contrôle de 2,5 Go) |
| Temps par image, 16 points, ce Mac | PyTorch processeur 877 ms ; ONNX Runtime processeur **1 931 ms**                                  |
| État gardé d'une image à l'autre   | 12 blocs × (1 024 + points) jetons × 768 × 4 valeurs : ~150 Mo                                    |

Pour suivre quelques points, c'est 13 fois le poids d'EdgeTAM et trois fois son temps par image, sur une image
réduite à 256 × 256 (précision au pixel de 256, donc ±4 pixels sur un plan 1080p avant affinage). Décision
proposée : pas de TAPNext dans la 2.2 ; le revoir quand l'inférence passera sur le GPU (WGSL ou ONNX Runtime
avec DirectML / CoreML). En attendant, la robustesse aux occultations des points vient de XFeat (ci-dessous) :
un point perdu se retrouve par correspondance de descripteurs autour de sa dernière position, puis le
Lucas-Kanade affine. `ml_track_points` n'est donc pas écrit.

### XFeat : correspondances pour la surface et la caméra

XFeat (2,7 Mo en ONNX, f32) plutôt qu'ALIKED + LightGlue : convolutions simples pensées pour le processeur,
13,5 ms par image de 640 × 352 et 31 ms en 960 × 544 (ONNX Runtime, ce Mac), aucun opérateur exotique
(ALIKED demande `deform_conv2d`), 17 fois plus léger que LightGlue. Appariement par plus proches voisins
mutuels (comme `XFeat.match`), sans LighterGlue (qui passe par kornia) : à ajouter si les correspondances
manquent sur les cas difficiles.

Vérifié contre `XFeat.detectAndCompute` + `XFeat.match` (PyTorch) sur deux images d'un plan en voiture
(640 × 360, 20 images d'écart) : 100 % des 2 048 points identiques sur chaque image, 906 correspondances contre
905, toutes communes (`worker/tests/ml_xfeat.rs`).

`ml_match` (images en GRIS, le lot du moteur classique) :

```
{ frames, pairs: [[a, b], …] (64 au plus), top_k?: 2048, min_cossim?: 0.82, within?: [{x, y}, …] }
→ { pairs: [{ a, b, ta, tb, matches: [[xa, ya, xb, yb, similarité], …], homography?: [9], inliers?: n }] }
```

Positions au pixel près, repère du moteur classique (centre du pixel 0 en 0). `within` (tracé dans l'image `a`)
garde les points de la surface et ajoute une homographie a → b par RANSAC (graine fixe) : la surface retrouvée
dans `b`. Côté plugin : `aiMatch()` dans `src/ml/match.ts`.

**Branché : « Retrouver la surface »** (outil Surface, onglet Suivi ; `surface-recover`, `src/tools/surface.ts`). Quand
le suivi d'une surface s'arrête (cachée plus de 2 s, ou méconnaissable), la notification le propose ; le bouton sert
quand l'image affichée n'a pas de surface mesurée et qu'une surface sûre la précède. La logique prend la dernière
surface sûre (`recoverAnchor`), lit les 4 s suivantes en gris (64 images au plus, la cadence baisse au besoin), demande
`ml_match` de cette image vers chacune des suivantes avec `within`, garde la PREMIÈRE où la surface se retrouve
(`firstRecovery`, `recoveredQuad` : 60 correspondances cohérentes au moins et 30 % de celles de la surface, forme
convexe, même sens, aire entre le quart et le quadruple), la pose (état fiable, confiance = part cohérente) puis
relance le suivi classique en avant depuis là. Les fichiers de XFeat se téléchargent au premier clic (même
couche que le masque). Rien n'est accepté sans assez de correspondances : mieux vaut « introuvable » qu'une surface
fausse.

Banc sur plans réels (`worker/examples/recover_quality.rs`, lots à 960 px de `real_quality`, 2026-11-29). Sans
occultation annotée, la perte est simulée : on saute d'un coup de `saut` images (ce qu'aucun suivi image par image ne
fait) et on compare au suivi classique de tout le plan ; puis le suivi classique repart de la surface retrouvée.
Pire coin, pixels de la source :

| Plan, surface      | Saut 6 : retrouvée, écart (méd. / max) | Saut 24          | Saut 48          | Après reprise +24 images (saut 24) |
| ------------------ | -------------------------------------- | ---------------- | ---------------- | ---------------------------------- |
| panel, plaque      | 10/10, 1,73 / 5,02                     | 9/9, 2,00 / 3,03 | 7/7, 1,41 / 4,31 | 2,14 / 3,31                        |
| panel, appareil    | 10/10, 1,53 / 2,86                     | 9/9, 1,20 / 4,17 | 7/7, 1,54 / 1,85 | 1,25 / 3,91                        |
| room, carte murale | 7/8, 0,99 / 7,56                       | 6/7, 1,53 / 8,44 | 4/5, 1,57 / 9,17 | 1,67 / 3,49                        |
| street, porte      | 1/10, 4,20                             | 0/9              | 0/7              | (rien d'accepté)                   |
| face, panneau vert | 0/8                                    | 0/7              | 0/5              | (rien d'accepté)                   |

Lecture : sur une surface texturée, XFeat retrouve la surface après n'importe quel saut, à 1 à 2 px médians. Le
suivi classique qui repart de là garde cet écart (il se compare à sa nouvelle image de départ) : la surface
retrouvée est juste au pixel, pas au sous-pixel. Sur le panneau vert presque uni et la porte barrée d'une rambarde,
les correspondances sont trop peu nombreuses (19 à 55) et donnaient souvent des surfaces fausses (jusqu'à 170 px) avec le
premier seuil essayé (12) : le seuil de 60 les refuse toutes. Temps : ~31 ms par paire à 960 px, donc 2 s au plus
pour 64 images. Une surface retrouvée en partie hors de l'image n'est pas suivie (`track_surface` demande les quatre
coins dans l'image, `bad_region`).

Pistes non faites : recaler la surface retrouvée sur l'image de départ par le moteur classique (alignement direct
depuis l'homographie de XFeat, sous-pixel) demanderait un point de départ à `track_surface` ; amorcer la caméra par
des correspondances entre images éloignées.

## 9. Vérifier, reproduire

```sh
# Environnement Python HORS du dépôt (torch, timm, hydra-core, iopath, onnx, onnxruntime, opencv)
python -I scripts/models/edgetam/export.py <dépôt EdgeTAM> <edgetam.pt> <sortie> --f16
python -I scripts/models/edgetam/reference.py <dépôt EdgeTAM> <edgetam.pt> <sortie> <vidéo> <cas> \
  --frames 60 --box x0,y0,x1,y1            # images, masque de départ, référence PyTorch, miroir ONNX
bash scripts/models/prepare-resources.sh <sortie> <release> <x>   # ONNX Runtime + poids, SHA256SUMS, resources.json
# Ressources pour les tests : <res>/onnxruntime/libonnxruntime.dylib et <res>/edgetam/*
cd worker
TRACKINE_ML_RESOURCES=<res> TRACKINE_ML_CASE=<cas> cargo test --release --test ml_edgetam
cargo run --release --example ml_quality -- <res> <cas>
# XFeat : deux images grises, référence PyTorch, graphes dans <x> (à copier dans <res>/xfeat/)
python -I scripts/models/xfeat/export.py <dépôt accelerated_features> <x> --pair a.png b.png
TRACKINE_ML_RESOURCES=<res> TRACKINE_ML_XFEAT_CASE=<x> cargo test --release --test ml_xfeat
# « Retrouver la surface » sur les plans réels (lots extraits par real_quality dans <réel>/cache)
BOBINE_RESOURCES_DIR=<res> cargo run --release --example recover_quality -- <réel>
# TAPNext (étude seulement) : taille et temps d'un pas en ligne
python -I scripts/models/tapnext/export.py <dépôt tapnet> <bootstapnext_ckpt.npz> <sortie>
```

Sans ces variables, les tests d'EdgeTAM ne vérifient rien et le disent ; les tests unitaires (`ml::`) tournent
toujours. `scripts/models/publish-resources.sh` publie la release `ia-1` : à lancer à la main.
