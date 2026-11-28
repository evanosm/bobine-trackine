// Plans de test à mouvement connu (vérité terrain) pour mesurer la qualité du suivi et de la
// stabilisation : `node scripts/quality/make-clips.mjs`, puis
// `cargo run --release --example quality -- ../quality/clips` dans worker/.
//
// Une image fixe texturée (bruit à plusieurs échelles + fractale, 1920 × 1080) est filmée par une
// caméra virtuelle : à 120 im./s, `perspective` y prend un cadre de 1280 × 720 (agrandi 1,5 fois)
// qui tremble, tourne et se déplace selon des sommes de sinus ; `tmix` mélange 2 ou 4 de ces images
// (obturation 1/60 ou 1/30 : flou de bougé réel), on garde une image sur 4 (30 im./s), puis
// libx264 compresse comme un téléphone. Les images d'analyse sont extraites comme Bobine les donne
// (gris, 480 et 640 px, 15 et 30 im./s). `truth.json` donne, pour chaque image du clip, la caméra
// moyenne pendant l'obturation. Le plan « net » (sans flou ni compression) vérifie la vérité
// elle-même : la mesure y tombe sous 0,1 px.
//
// Il faut un FFmpeg avec libx264 (sert seulement à fabriquer ces fichiers, jamais livré).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(root, "quality/clips");
mkdirSync(out, { recursive: true });

const RATE = 120; // images par seconde de la caméra virtuelle
const STEP = 4; // une image gardée sur 4 : 30 im./s
const SECONDS = 4;
const ZOOM = 1.5; // pixels de sortie par pixel de l'image fixe
const W = 1920;
const H = 1080;

/** Sinus : [amplitude, fréquence en Hz, phase]. */
const sum = (terms, scale = 1) => ({
  value: (t) =>
    terms.reduce((a, [amp, f, p]) => a + scale * amp * Math.sin(2 * Math.PI * f * t + p), 0),
  expr: (t) =>
    terms.map(([amp, f, p]) => `${scale * amp}*sin(${2 * Math.PI * f}*${t}+${p})`).join("+"),
});

// Tremblement d'une caméra à la main (pixels de sortie, degrés) : quelques fréquences de 1 à 9 Hz.
const SHAKE_X = [
  [9, 1.3, 0.4],
  [6, 3.1, 1.1],
  [3, 6.7, 2.0],
];
const SHAKE_Y = [
  [7, 1.7, 2.2],
  [5, 4.3, 0.3],
  [2, 8.9, 1.7],
];
const ROLL = [
  [0.6, 1.1, 0.0],
  [0.3, 3.7, 0.5],
];

/**
 * Scènes : déplacement voulu (pixels de sortie par seconde), tremblement (facteur), obturation
 * (images mélangées à 120 im./s), occultation éventuelle (une barre sombre traverse l'image).
 */
const SCENES = [
  // Référence : même caméra, sans flou ni compression (écart dû à la mesure seule).
  { name: "net", pan: [60, 0], shake: 1, mix: 1, lossless: true },
  { name: "main", pan: [60, 0], shake: 1, mix: 2 },
  { name: "flou", pan: [60, 0], shake: 2.5, mix: 4 },
  { name: "occultation", pan: [60, 0], shake: 1, mix: 2, occluder: true },
  { name: "marche", pan: [380, 0], shake: 1.5, mix: 2, bounce: [24, 2.0] },
];

/** Caméra à l'instant `t` : centre visé dans l'image fixe (px) et roulis (radians). */
function camera(scene, t) {
  const sx = sum(SHAKE_X, scene.shake).value(t);
  const sy = sum(SHAKE_Y, scene.shake).value(t);
  const bounce = scene.bounce
    ? scene.bounce[0] * Math.abs(Math.sin(Math.PI * scene.bounce[1] * t))
    : 0;
  return {
    // Le déplacement de la caméra en pixels de sortie devient des pixels de l'image fixe (÷ ZOOM).
    cx: 960 + (scene.pan[0] * (t - SECONDS / 2) + sx) / ZOOM,
    cy: 540 + (scene.pan[1] * (t - SECONDS / 2) + sy + bounce) / ZOOM,
    a: (sum(ROLL, scene.shake).value(t) * Math.PI) / 180,
  };
}

/** Les mêmes formules en expressions FFmpeg (variable `in` = numéro d'image à 120 im./s). */
function cameraExpr(scene) {
  const t = `(in/${RATE})`;
  const bounce = scene.bounce
    ? `+${scene.bounce[0]}*abs(sin(${Math.PI * scene.bounce[1]}*${t}))`
    : "";
  return {
    cx: `(960+(${scene.pan[0]}*(${t}-${SECONDS / 2})+${sum(SHAKE_X, scene.shake).expr(t)})/${ZOOM})`,
    cy: `(540+(${scene.pan[1]}*(${t}-${SECONDS / 2})+${sum(SHAKE_Y, scene.shake).expr(t)}${bounce})/${ZOOM})`,
    a: `((${sum(ROLL, scene.shake).expr(t)})*${Math.PI / 180})`,
  };
}

/** Coins du cadre dans l'image fixe : `s = c + R(−a)·(coin − centre) / ZOOM`. */
function cornerExprs(scene) {
  const { cx, cy, a } = cameraExpr(scene);
  const corner = (u, v) => {
    const du = u / ZOOM;
    const dv = v / ZOOM;
    return [`${cx}+cos(${a})*${du}+sin(${a})*${dv}`, `${cy}-sin(${a})*${du}+cos(${a})*${dv}`];
  };
  const [x0, y0] = corner(-W / 2, -H / 2);
  const [x1, y1] = corner(W / 2, -H / 2);
  const [x2, y2] = corner(-W / 2, H / 2);
  const [x3, y3] = corner(W / 2, H / 2);
  return { x0, y0, x1, y1, x2, y2, x3, y3 };
}

function run(args) {
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" });
}

// Image fixe : bruit à trois échelles (grain, taches, grandes zones) et une fractale (bords nets).
const still = join(out, "still.png");
if (!existsSync(still)) {
  run([
    ...[
      "-f",
      "lavfi",
      "-i",
      "color=c=gray:s=1920x1080:d=1,format=rgb24,noise=alls=100:allf=0:all_seed=7",
    ],
    ...["-f", "lavfi", "-i"],
    "mandelbrot=s=1920x1080:start_scale=0.25:end_scale=0.25:start_x=-0.743643887:start_y=0.131825904:maxiter=400,format=rgb24",
    "-filter_complex",
    "[0]split=3[a][b][c];[a]gblur=sigma=1.5,normalize[a1];[b]gblur=sigma=7,normalize[b1];" +
      "[c]gblur=sigma=40,normalize[c1];[b1][c1]blend=all_mode=average[bc];" +
      "[a1][bc]blend=all_expr='A*0.3+B*0.7'[abc];[1]format=gray,format=rgb24[m];" +
      "[abc][m]blend=all_expr='A*0.6+B*0.4',normalize,eq=contrast=1.3,format=gray",
    ...["-frames:v", "1", still],
  ]);
}
// Barre d'occultation : sombre et texturée (un passant, un poteau), 200 px de large.
const bar = join(out, "bar.png");
if (!existsSync(bar)) {
  run([
    ...["-f", "lavfi", "-i", "color=c=0x202020:s=200x1080:d=1,noise=alls=30:allf=0:all_seed=3"],
    ...["-vf", "format=gray", "-frames:v", "1", bar],
  ]);
}

for (const scene of SCENES) {
  const dir = join(out, scene.name);
  mkdirSync(dir, { recursive: true });
  const c = cornerExprs(scene);
  const warp = `perspective=x0=${c.x0}:y0=${c.y0}:x1=${c.x1}:y1=${c.y1}:x2=${c.x2}:y2=${c.y2}:x3=${c.x3}:y3=${c.y3}:interpolation=cubic:eval=frame`;
  const weights = Array(scene.mix).fill(1).join(" ");
  // La barre traverse de gauche à droite entre 1 s et 3 s (1 040 px/s), devant la caméra.
  const occluder = scene.occluder ? "[v0][1]overlay=x=-200+1040*(t-1):y=0:eval=frame[v1];" : "";
  const head = scene.occluder ? "[v1]" : "[v0]";
  const clip = join(dir, "clip.mp4");
  if (!existsSync(clip))
    run([
      ...["-loop", "1", "-framerate", String(RATE), "-t", String(SECONDS + 0.05), "-i", still],
      ...(scene.occluder ? ["-loop", "1", "-framerate", String(RATE), "-i", bar] : []),
      "-filter_complex",
      `[0]format=gray,${warp},scale=${W}:${H}[v0];${occluder}${head}tmix=frames=${scene.mix}:weights='${weights}',framestep=${STEP},setpts=N/30/TB,format=yuv420p[out]`,
      ...["-map", "[out]", "-frames:v", String(SECONDS * 30)],
      ...[
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        scene.lossless ? "0" : "21",
        "-r",
        "30",
        clip,
      ],
    ]);
  // Images d'analyse comme Bobine les donne (niveaux de gris) : `<largeur>-<cadence>.raw`, à
  // 480 et 640 px, à 15 im./s (une image sur 2) et 30 im./s (toutes) ; 960 et 1280 px à 30 im./s
  // pour le suivi de points.
  for (const [width, height, rates] of [
    [480, 270, [15, 30]],
    [640, 360, [15, 30]],
    [960, 540, [30]],
    [1280, 720, [30]],
  ]) {
    for (const fps of rates) {
      run([
        ...["-i", clip],
        ...["-vf", `framestep=${30 / fps},scale=${width}:${height}:flags=area,format=gray`],
        ...["-f", "rawvideo", join(dir, `${width}-${fps}.raw`)],
      ]);
    }
  }
  // Vérité, pour chaque image du clip (30 im./s) : l'image j est l'image 4j à 120 im./s, qui
  // mélange les `mix` images précédentes (comprise) ; la caméra moyenne sur l'obturation. Le `in`
  // de `perspective` compte à partir de 1 : l'image i montre la caméra de l'instant (i + 1) / 120
  // (vérifié sur le plan « net » : un décalage d'une image y donne 2 px d'écart au lieu de 0,05).
  const frames = [];
  for (let j = 0; j < SECONDS * 30; j++) {
    const last = j * STEP;
    const subs = [];
    for (let i = Math.max(0, last - scene.mix + 1); i <= last; i++)
      subs.push(camera(scene, (i + 1) / RATE));
    const mean = (f) => subs.reduce((a, s) => a + f(s), 0) / subs.length;
    frames.push({ t: j / 30, cx: mean((s) => s.cx), cy: mean((s) => s.cy), a: mean((s) => s.a) });
  }
  writeFileSync(
    join(dir, "truth.json"),
    `${JSON.stringify({ zoom: ZOOM, width: W, height: H, fps: 30, occluder: !!scene.occluder, frames }, null, 1)}\n`,
  );
  console.log(`${scene.name}: ${frames.length} images`);
}
