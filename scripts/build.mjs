// Assemble le dossier du plugin dans package/ (hors git) : c'est lui que Bobine charge en mode
// développeur et que `bobine-plugin check` / `pack` vérifient.
//   node scripts/build.mjs               logique JS + programme natif de cette machine
//   node scripts/build.mjs --no-worker   logique JS seulement (les binaires déjà dans package/bin restent)
//   node scripts/build.mjs --release     exige les quatre programmes natifs (paquet publié)
//
// package/bobine.json est la copie du manifeste, dont `native` ne garde que les plateformes dont
// le binaire est présent : un dossier de développement n'a que celui de sa machine.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// 1. Logique : un script classique (Bobine le charge par un <script> simple, pas en module).
rmSync(join(out, "dist"), { recursive: true, force: true });
mkdirSync(join(out, "dist"), { recursive: true });
await build({
  entryPoints: [join(root, "src/main.ts")],
  bundle: true,
  format: "iife",
  target: "es2022",
  outfile: join(out, "dist/main.js"),
  logLevel: "warning",
});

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
  const exe = process.platform === "win32" ? "trackine-worker.exe" : "trackine-worker";
  mkdirSync(join(out, "bin"), { recursive: true });
  copyFileSync(join(root, "worker/target/release", exe), join(out, target));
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
