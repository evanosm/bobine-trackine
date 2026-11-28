# Trackine

Plugin de suivi et de stabilisation 2D pour [Bobine](https://genez.app/bobine), l'éditeur vidéo de Genez.
Identifiant : `genez.trackine`. Demande Bobine 0.4.2 ou plus récente (panneaux qui suivent le clip, `media.thumbnail`,
`plugin.post`, `native.stop`, progression).

## Ce qu'il fait

Deux commandes, dans le menu Plugins, la palette (Ctrl+K) et le clic droit sur un clip, et un panneau dans la
bibliothèque :

- **Stabiliser le plan.** Prend le clip vidéo sélectionné (sinon celui sous la tête de lecture), mesure le
  mouvement de la caméra à chaque image et propose des images clés de position, de rotation et d'échelle qui
  annulent le tremblement (caméra fluide), ou tout mouvement (caméra fixe, comme sur un pied). L'image est
  légèrement agrandie pour cacher les bords (150 % au plus).
- **Accrocher le texte.** Sélectionne un clip texte posé au-dessus d'une vidéo. Trackine suit la zone de la vidéo
  cachée sous le texte au début du clip, sur toute la durée du texte, et propose des images clés de position (et de
  taille, de rotation si on le demande). Si quelque chose passe devant la zone, elle suit la caméra le temps d'être
  retrouvée (2 s au plus). Quand elle n'est plus reconnue, le suivi s'arrête là et Trackine le dit, plutôt que
  d'inventer la suite. Avec Bobine 0.5 ou plus, le résultat peut aussi être un **objet nul** animé auquel le texte
  est lié (sortie « Objet nul ») : on y lie ensuite d'autres clips dans l'Inspector.

Dans les deux cas, Bobine montre la proposition sur la timeline : tu l'appliques ou tu l'annules. Une fois
appliquée, c'est une étape de l'historique (« Trackine : Stabiliser le plan »), annulable, et les images clés sont
ordinaires : visibles et modifiables comme les autres. L'animation existante de la position, de la rotation et de
l'échelle du clip est remplacée.

**Panneau Trackine** (onglet de la bibliothèque) : il suit le clip sélectionné. Un clip vidéo montre son image et
les réglages de stabilisation ; un texte montre la vidéo dessous avec la zone qui sera suivie, et les réglages du
suivi. Préréglages (Léger, Moyen, Fort, Trépied ; Position, Complet), puis tous les réglages ; un réglage sans effet
disparaît (le lissage d'une caméra fixe). Le calcul est mené par la logique du plugin : il continue panneau fermé.
La carte « En cours » montre la progression et l'annule.

Réglages des commandes, dans « Mes extensions » :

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

- La stabilisation corrige une similitude (déplacement, rotation, zoom), pas la perspective ni le rolling shutter.
  Une coupe dans le clip est traitée comme une image immobile.
- Images analysées à la cadence de la séquence, 30 par seconde au plus (moins au-delà de 100 s pour stabiliser, de
  66 s pour suivre), réduites à 480 px pour la stabilisation et 640 px pour le suivi. Le suivi d'un texte accepte
  un saut de 15 % de l'image entre deux images analysées.
- Pendant une occultation, la zone suit la caméra : juste pour un élément du décor, approché pour un objet qui bouge
  seul.
- La taille du texte est estimée d'après sa police et son nombre de lettres (Bobine ne la donne pas aux plugins) :
  la zone suivie peut être un peu plus grande ou plus petite que le texte dessiné.
- Une courbe d'accélération sur les images clés existantes de la vidéo n'est pas suivie (interpolation linéaire).

Qualité mesurée sur des plans à mouvement connu (caméra à la main, flou de bougé, occultation, marche) :
[docs/qualite.md](docs/qualite.md).

## Comment c'est fait

```
bobine.json        manifeste (source de vérité : permissions, commandes, réglages, panneau, programmes natifs)
src/               logique du plugin (main.ts) et panneau (panel.*) en TypeScript (SDK @bobine/plugin-sdk)
test/              tests du plugin (vitest)
worker/            programme natif en Rust : moteur de suivi et protocole 1 des programmes natifs de Bobine
scripts/build.mjs  assemble le dossier du plugin dans package/ (hors git)
scripts/quality/   plans de test à vérité terrain (FFmpeg) ; mesure : worker/examples/quality.rs
```

Le plugin demande les images à Bobine (`media.frames`, niveaux de gris), qui les décode et les écrit dans le dossier
de travail du programme natif. Le plugin passe ensuite le nom du lot au programme natif (`native.call`), reçoit de
la géométrie, en fait une trajectoire (`src/trajectory.ts` : position, rotation, échelle au fil du temps) et la pose
en images clés par `project.propose`, ou sur un objet nul par `project.null.create` (Bobine 0.5 ; pas encore dans le SDK,
typé dans `src/nullObject.ts`). Le panneau ne propose l'objet nul que si Bobine sait en créer (sonde sans effet).

Le moteur (`worker/src/`, sauf `frames.rs`, `protocol.rs` et `main.rs`) vient de `crates/tracking` de Bobine au tag
`avant-refresh` : Lucas-Kanade pyramidal, RANSAC à graine fixe, lissage gaussien de la trajectoire. Il est pur
(images en gris en entrée, géométrie en sortie), déterministe (mêmes images, même résultat) et ne dépend ni
d'OpenCV ni d'une bibliothèque GPL : `nalgebra`, `rayon`, `serde`, `serde_json` (MIT ou Apache-2.0).

Protocole du programme natif (`trackine-worker --bobine-worker 1`, une ligne JSON par message) :

| Méthode        | Paramètres                                                                                                            | Réponse                                                                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ping`         | aucun                                                                                                                 | `"pong"`                                                                                                                                                                                        |
| `track_region` | `frames` (champ `header` renvoyé par `media.frames`), `rect: {x, y, w, h}` en pixels de ces images, `scale` (booléen) | `poses` : une pose par image suivie (`t`, `x`, `y` du centre, `scale`, `rotation` en radians, `confidence` : `reliable`, `doubtful` ou `hidden`), `gaps` (`{from, to}` cachés), `lost`, `total` |
| `stabilize`    | `frames`, `smoothing` (0 à 1), `max_zoom` (1 à 1,5), `locked` (booléen)                                               | `corrections` : par image, `p' = scale · R(rotation) · p + (dx, dy)`, origine au centre de l'image ; `zoom`, `needed_zoom`, `zoom_capped`, `unreliable`                                         |

La caméra 3D (`worker/src/camera/`, lot T6, pas encore branchée dans le plugin) résout la caméra de chaque image et un
nuage de points (pistes sur tout le clip, matrice essentielle, PnP, ajustement de faisceaux), puis reprojette en 2D
ce qu'on pose dans la scène : méthodes `camera_solve`, `camera_project` et `camera_plane`, décrites dans
`docs/plan-suivi-complet.md` (§ 8.1) ; banc à vérité terrain sans FFmpeg : `worker/examples/camera_quality.rs`.

Le programme ne lit que les fichiers du dossier `BOBINE_WORK_DIR` : un chemin absolu ou qui contient `..` est
refusé (`bad_path`). Il avance la progression ligne par ligne et s'arrête quand stdin se ferme.

## Développer

Il faut Node 22.12 ou plus récent, pnpm et Rust (stable). Le SDK (0.4.0 ou plus récent : `native.call`,
`media.frames`, `media.thumbnail`, `post`) n'est pas encore sur npm : clone-le à côté de ce dépôt, la dépendance pointe vers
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
