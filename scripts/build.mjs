// Assemble le dossier du plugin dans package/ (hors git) : c'est lui que Bobine charge en mode
// développeur et que `bobine-plugin check` / `pack` vérifient.
//   node scripts/build.mjs               logique JS + programme natif de cette machine
//   node scripts/build.mjs --no-worker   logique JS seulement (les binaires déjà dans package/bin restent)
//   node scripts/build.mjs --release     exige les quatre programmes natifs (paquet publié)
//
// package/bobine.json est la copie du manifeste, dont `native` ne garde que les plateformes dont
// le binaire est présent : un dossier de développement n'a que celui de sa machine. Le programme
// natif est compilé dans $CARGO_TARGET_DIR (sinon worker/target), jamais dans package/.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "package");
const args = new Set(process.argv.slice(2));
const manifest = JSON.parse(readFileSync(join(root, "bobine.json"), "utf8"));

/** Plateforme de Bobine pour cette machine (`crates/extensions/src/native.rs::current_platform`). */
function currentPlatform() {
  const key = `${process.platform}-${process.arch}`;
  const known = {
    "darwin-arm64": "darwin-arm64",
    "darwin-x64": "darwin-x64",
    "linux-x64": "linux-x64",
    "win32-x64": "windows-x64",
  };
  return known[key] ?? null;
}

// 1. Logique et panneau : des scripts classiques (Bobine les charge par un <script> simple, pas
// en module), plus la page et la feuille de style du panneau.
rmSync(join(out, "dist"), { recursive: true, force: true });
mkdirSync(join(out, "dist"), { recursive: true });
await build({
  entryPoints: [join(root, "src/main.ts"), join(root, "src/panel.ts")],
  bundle: true,
  format: "iife",
  target: "es2022",
  outdir: join(out, "dist"),
  logLevel: "warning",
});
for (const file of ["panel.html", "panel.css"]) {
  copyFileSync(join(root, "src", file), join(out, "dist", file));
}
// Icône du plugin (menus, onglet de la bibliothèque), citée par `icon` dans le manifeste.
mkdirSync(join(out, "assets"), { recursive: true });
copyFileSync(join(root, "assets/icon.svg"), join(out, "assets/icon.svg"));
// Avis de tiers et textes des licences (IA locale : modèles et ONNX Runtime téléchargés, docs/ia.md).
copyFileSync(join(root, "THIRD_PARTY_NOTICES.md"), join(out, "THIRD_PARTY_NOTICES.md"));
rmSync(join(out, "licenses"), { recursive: true, force: true });
cpSync(join(root, "licenses"), join(out, "licenses"), { recursive: true });

// 2. Programme natif de cette machine, compilé hors de package/ (un dossier target/ y
// dépasserait les plafonds d'un paquet).
if (!args.has("--no-worker")) {
  const platform = currentPlatform();
  const target = platform && manifest.native[platform];
  if (!target)
    throw new Error(`no native program declared for ${process.platform}-${process.arch}`);
  execFileSync(
    process.env.CARGO ?? "cargo",
    ["build", "--release", "--locked", "--manifest-path", join(root, "worker/Cargo.toml")],
    { stdio: "inherit" },
  );
  const targetDir = process.env.CARGO_TARGET_DIR ?? join(root, "worker/target");
  const exe = process.platform === "win32" ? "trackine-worker.exe" : "trackine-worker";
  mkdirSync(join(out, "bin"), { recursive: true });
  copyFileSync(join(targetDir, "release", exe), join(out, target));
}

// 3. Manifeste : seulement les plateformes dont le binaire est là.
const native = {};
const missing = [];
for (const [platform, path] of Object.entries(manifest.native)) {
  if (existsSync(join(out, path))) native[platform] = path;
  else missing.push(platform);
}
if (args.has("--release") && missing.length > 0) {
  throw new Error(`missing native programs for: ${missing.join(", ")}`);
}
writeFileSync(join(out, "bobine.json"), `${JSON.stringify({ ...manifest, native }, null, 2)}\n`);
copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));
console.log(
  `package/ ready: ${Object.keys(native).join(", ") || "no native program"}${
    missing.length > 0 ? ` (missing: ${missing.join(", ")})` : ""
  }`,
);
