# Avis de tiers (third-party notices)

Trackine est sous licence MIT (`LICENSE`). Les textes des licences citées ici sont dans `licenses/`.

## Ressources téléchargées au premier usage (IA locale, docs/ia.md)

Ces fichiers ne sont PAS dans le paquet : ils se téléchargent une fois, sommes vérifiées, depuis la release
`ia-1` de ce dépôt (`scripts/models/prepare-resources.sh` les fabrique, `SHA256SUMS` les liste).

| Fichiers                                | Contenu                                       | Origine                                                               | Licence                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edgetam_*.onnx`, `edgetam.json`        | EdgeTAM, converti en ONNX, poids en f16       | facebookresearch/EdgeTAM, `checkpoints/edgetam.pt` (commit `7711e01`) | Apache-2.0, code ET poids (« The EdgeTAM model checkpoints and code are licensed under Apache 2.0 », README) (`licenses/EdgeTAM-LICENSE.txt`)                                                                                                                                                                                         |
| `xfeat.onnx`, `xfeat_sample.onnx`       | XFeat, converti en ONNX (f32)                 | verlab/accelerated_features, `weights/xfeat.pt` (commit `e92685f`)    | Apache-2.0, code ET poids (poids dans le dépôt, sous son `LICENSE`, sans clause à part) (`licenses/XFeat-LICENSE.txt`)                                                                                                                                                                                                                |
| `onnxruntime-*` (bibliothèque partagée) | ONNX Runtime 1.32.0 (1.23.2 pour macOS Intel) | roues officielles `onnxruntime` de PyPI (Microsoft), sommes épinglées | MIT, Copyright (c) Microsoft Corporation (`licenses/MIT-onnxruntime.txt`) ; ses propres composants tiers sont listés dans `ThirdPartyNotices.txt` de la roue : licences permissives, Eigen sous MPL-2.0 (fichier par fichier, non modifié), Mbed TLS au choix Apache-2.0 ou GPL (Apache-2.0 retenue) ; aucun composant sous GPL seule |

Conversion : `scripts/models/edgetam/export.py` découpe EdgeTAM en quatre graphes sans changer ses poids
(stockés en f16, calcul en f32). Modification au sens de la licence Apache-2.0 (§4 b) : format et précision
des poids, signalés ici. `scripts/models/xfeat/export.py` exporte XFeat tel quel (le découpage en pavés 8 × 8 réécrit en `pixel_unshuffle`, identique).

Jeux de données d'entraînement d'EdgeTAM : ceux de SAM 2 (SA-1B, SA-V, de Meta, d'après l'article ; le README ne les détaille pas). Les licences du code et des poids permettent
un usage commercial ; l'effet des conditions des jeux de données sur les poids n'est tranché par aucun texte
(même zone grise que pour Scaline).

## Bibliothèques Rust du programme natif

Compilées dans `bin/trackine-worker-*`. Toutes sous licences permissives (MIT, Apache-2.0, Zlib, ISC,
Unlicense, Unicode-3.0 ; au choix quand plusieurs sont proposées). `ort` (MIT OR Apache-2.0) ne lie PAS ONNX
Runtime : il le charge depuis les ressources (`libloading`, ISC, `licenses/ISC-libloading.txt`).

Liste tirée de `worker/Cargo.lock` :
`cargo metadata --format-version 1 | jq -r '.packages[] | select(.name != "trackine-worker") | "| \(.name) | \(.version) | \(.license) |"' | sort -u`

| Bibliothèque         | Version     | Licence                             |
| -------------------- | ----------- | ----------------------------------- |
| approx               | 0.5.1       | Apache-2.0                          |
| autocfg              | 1.5.1       | Apache-2.0 OR MIT                   |
| bytemuck             | 1.25.2      | Zlib OR Apache-2.0 OR MIT           |
| cfg-if               | 1.0.5       | MIT OR Apache-2.0                   |
| crossbeam-deque      | 0.8.8       | MIT OR Apache-2.0                   |
| crossbeam-epoch      | 0.9.21      | MIT OR Apache-2.0                   |
| crossbeam-utils      | 0.8.23      | MIT OR Apache-2.0                   |
| either               | 1.19.0      | MIT OR Apache-2.0                   |
| glam                 | 0.30.10     | MIT OR Apache-2.0                   |
| glam                 | 0.31.1      | MIT OR Apache-2.0                   |
| glam                 | 0.32.1      | MIT OR Apache-2.0                   |
| glam                 | 0.33.12     | MIT OR Apache-2.0                   |
| itoa                 | 1.0.19      | MIT OR Apache-2.0                   |
| libloading           | 0.9.1       | ISC                                 |
| matrixmultiply       | 0.3.11      | MIT/Apache-2.0                      |
| memchr               | 2.8.3       | Unlicense OR MIT                    |
| nalgebra             | 0.35.0      | Apache-2.0                          |
| ndarray              | 0.17.2      | MIT OR Apache-2.0                   |
| num-bigint           | 0.4.8       | MIT OR Apache-2.0                   |
| num-complex          | 0.4.6       | MIT OR Apache-2.0                   |
| num-integer          | 0.1.47      | MIT OR Apache-2.0                   |
| num-rational         | 0.4.2       | MIT OR Apache-2.0                   |
| num-traits           | 0.2.19      | MIT OR Apache-2.0                   |
| once_cell            | 1.21.4      | MIT OR Apache-2.0                   |
| ort                  | 2.0.0-rc.15 | MIT OR Apache-2.0                   |
| ort-sys              | 2.0.0-rc.15 | MIT OR Apache-2.0                   |
| pin-project-lite     | 0.2.18      | Apache-2.0 OR MIT                   |
| portable-atomic      | 1.15.0      | Apache-2.0 OR MIT                   |
| portable-atomic-util | 0.2.8       | Apache-2.0 OR MIT                   |
| proc-macro2          | 1.0.107     | MIT OR Apache-2.0                   |
| quote                | 1.0.47      | MIT OR Apache-2.0                   |
| rawpointer           | 0.2.1       | MIT/Apache-2.0                      |
| rayon                | 1.12.0      | MIT OR Apache-2.0                   |
| rayon-core           | 1.13.0      | MIT OR Apache-2.0                   |
| safe_arch            | 1.2.0       | Zlib OR Apache-2.0 OR MIT           |
| serde                | 1.0.229     | MIT OR Apache-2.0                   |
| serde_core           | 1.0.229     | MIT OR Apache-2.0                   |
| serde_derive         | 1.0.229     | MIT OR Apache-2.0                   |
| serde_json           | 1.0.154     | MIT OR Apache-2.0                   |
| simba                | 0.10.2      | Apache-2.0                          |
| smallvec             | 1.16.6      | MIT OR Apache-2.0                   |
| syn                  | 3.0.10      | MIT OR Apache-2.0                   |
| tracing              | 0.1.44      | MIT                                 |
| tracing-core         | 0.1.36      | MIT                                 |
| typenum              | 1.20.1      | MIT OR Apache-2.0                   |
| unicode-ident        | 1.0.27      | (MIT OR Apache-2.0) AND Unicode-3.0 |
| wide                 | 1.7.1       | Zlib OR Apache-2.0 OR MIT           |
| windows-link         | 0.2.1       | MIT OR Apache-2.0                   |
| zmij                 | 1.0.23      | MIT                                 |
