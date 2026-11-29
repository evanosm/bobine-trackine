#!/usr/bin/env bash
# Prépare les RESSOURCES téléchargeables de l'IA locale (docs/ia.md) dans <sortie>/ : bibliothèque
# d'ONNX Runtime par plateforme et poids des modèles, chacun un fichier simple, plus SHA256SUMS et
# resources.json (liste plate de Bobine 0.6.6 : id, platform pour ONNX Runtime, path, size, sha256,
# url), à recopier dans `resources` du manifeste (bobine.json). Rien n'est publié :
# scripts/models/publish-resources.sh le fait (à lancer à la main).
#
#   bash scripts/models/prepare-resources.sh <EdgeTAM converti> <sortie> [<XFeat converti>]
#
# ONNX Runtime (MIT, Microsoft) vient des roues officielles de PyPI, sommes épinglées ci-dessous :
# 1.32.0 partout, sauf macOS Intel (1.23.2, dernière version publiée pour x86_64).
set -euo pipefail

MODELS="${1:?dossier des modèles convertis (export.py --f16)}"
OUT="${2:?dossier de sortie}"
TAG="${TRACKINE_RESOURCES_TAG:-ia-1}"
BASE="https://github.com/evanosm/bobine-trackine/releases/download/$TAG"
mkdir -p "$OUT"
TMP="$(mktemp -d)"
trap 'rm -r "$TMP"' EXIT

sha() { shasum -a 256 "$1" | cut -d' ' -f1; }

# plateforme | roue | somme de la roue | membre à extraire | nom publié
WHEELS=(
  "darwin-arm64|https://files.pythonhosted.org/packages/6f/a4/480cd367bc135dd9951c89d461cc6af6be9302cd2ce91e231f6cb0e7ee1b/onnxruntime-1.32.0-cp312-cp312-macosx_14_0_arm64.whl|d52510bbbcc880c13b826f7d75cdf33ac5cf0bb864d960000fc29ce73f0cb83e|onnxruntime/capi/libonnxruntime.1.32.0.dylib|libonnxruntime.dylib"
  "darwin-x64|https://files.pythonhosted.org/packages/91/9d/a81aafd899b900101988ead7fb14974c8a58695338ab6a0f3d6b0100f30b/onnxruntime-1.23.2-cp312-cp312-macosx_13_0_x86_64.whl|218295a8acae83905f6f1aed8cacb8e3eb3bd7513a13fe4ba3b2664a19fc4a6b|onnxruntime/capi/libonnxruntime.1.23.2.dylib|libonnxruntime.dylib"
  "linux-x64|https://files.pythonhosted.org/packages/a3/81/55845186c20cba59f614991f4065dea148e48eeb9749893768c85ce64327/onnxruntime-1.32.0-cp312-cp312-manylinux_2_28_x86_64.whl|99e1074c4b2197accd5073052a465361be17b89c093b8ffb6e6bd8f986c52df8|onnxruntime/capi/libonnxruntime.so.1.32.0|libonnxruntime.so"
  "windows-x64|https://files.pythonhosted.org/packages/a9/3e/27039badc39a1b01628b6b40b1ff1bf4a886e6dfb2f311c483606b7c86f7/onnxruntime-1.32.0-cp312-cp312-win_amd64.whl|efe7456952c243a05a53d5b8732953625144642c2f3989094277f6217f0c0c40|onnxruntime/capi/onnxruntime.dll|onnxruntime.dll"
)

# Id d'une ressource (un par fichier, champ `resources` de Bobine 0.6.6) : edgetam_mem_attn.onnx →
# edgetam-mem-attn, edgetam.json → edgetam-config, xfeat_sample.onnx → xfeat-sample.
resource_id() {
  case "$1" in
    edgetam.json) echo edgetam-config ;;
    *) local base="${1%.*}"; echo "${base//_/-}" ;;
  esac
}

entries=()
add_entry() { # id | plateforme (ou "" : toutes) | chemin local | chemin dans les ressources
  local resource="$1" platform="$2" file="$3" path="$4"
  local name size sum
  name="$(basename "$file")"
  size=$(wc -c <"$file" | tr -d ' ')
  sum=$(sha "$file")
  echo "$sum  $name" >>"$OUT/SHA256SUMS"
  local where=""; [[ -n "$platform" ]] && where=",\"platform\":\"$platform\""
  entries+=("{\"id\":\"$resource\"$where,\"path\":\"$path\",\"size\":$size,\"sha256\":\"$sum\",\"url\":\"$BASE/$name\"}")
}
: >"$OUT/SHA256SUMS"

for line in "${WHEELS[@]}"; do
  IFS='|' read -r platform url wheel_sum member name <<<"$line"
  wheel="$TMP/$platform.whl"
  curl -sfL --retry 3 -o "$wheel" "$url"
  [[ "$(sha "$wheel")" == "$wheel_sum" ]] || { echo "somme de la roue $platform incorrecte" >&2; exit 1; }
  unzip -q -o "$wheel" "$member" -d "$TMP/$platform"
  # Nom publié unique par plateforme ; le programme natif le range sous onnxruntime/<name>.
  published="$OUT/onnxruntime-$platform-${name}"
  cp "$TMP/$platform/$member" "$published"
  add_entry onnxruntime "$platform" "$published" "onnxruntime/$name"
done

for f in edgetam_encoder.onnx edgetam_mem_attn.onnx edgetam_decoder.onnx edgetam_mem_enc.onnx edgetam.json; do
  cp "$MODELS/$f" "$OUT/$f"
  add_entry "$(resource_id "$f")" "" "$OUT/$f" "edgetam/$f"
done

for f in xfeat.onnx xfeat_sample.onnx; do
  [[ -n "${3:-}" ]] || break
  cp "$3/$f" "$OUT/$f"
  add_entry "$(resource_id "$f")" "" "$OUT/$f" "xfeat/$f"
done

{
  echo "["
  for i in "${!entries[@]}"; do
    sep=","; [[ $i -eq $((${#entries[@]} - 1)) ]] && sep=""
    echo "  ${entries[$i]}$sep"
  done
  echo "]"
} >"$OUT/resources.json"
echo "prêt : $OUT (SHA256SUMS, resources.json)"
du -sh "$OUT"/* | sort -k2
