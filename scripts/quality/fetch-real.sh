#!/usr/bin/env bash
# Plans réels du banc de qualité (docs/qualite.md, « Plans réels »), sous licence libre, dans
# quality/real/ (hors git). Licence et auteur de chaque plan : scripts/quality/real-shots.json.
#
#   bash scripts/quality/fetch-real.sh            # tous les plans
#   bash scripts/quality/fetch-real.sh tos-panel  # un seul
#
# Chaque plan devient quality/real/<nom>.mp4 (H.264 crf 12, quasi sans perte, couleur), la source
# telle que Bobine la lirait. Les images brutes téléchargées (EXR linéaires de Tears of Steel) sont
# mises à la corbeille après conversion. Le serveur de Xiph débite ~1,5 Mo/s : compter ~45 min.
# Reprise possible : une image déjà téléchargée n'est pas redemandée.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/quality/real"
SRC="$OUT/src"
mkdir -p "$SRC"

XIPH="https://media.xiph.org/tearsofsteel"
# EXR linéaires → sRGB 8 bits (gamma 2,2 approché, sans étalonnage : c'est un plan brut).
TONE="format=rgb48le,lutrgb=r='gammaval(0.4545)':g='gammaval(0.4545)':b='gammaval(0.4545)'"

remove() {
  if command -v trash >/dev/null; then trash "$@"; else mv "$@" "${TMPDIR:-/tmp}/"; fi
}

# Plan brut de Tears of Steel (CC-BY 3.0, Blender Foundation) : images <first>..<last> du dossier
# tearsofsteel-footage-exr/<shot>/linear_hd (1920 × 1012, 24 im./s).
tos_plate() {
  local name="$1" shot="$2" first="$3" last="$4"
  [[ -f "$OUT/$name.mp4" ]] && { echo "$name : déjà là"; return; }
  local dir="$SRC/$shot"
  mkdir -p "$dir"
  echo "$name : téléchargement de $((last - first + 1)) images EXR ($shot)"
  local i
  for ((i = first; i <= last; i++)); do
    local file
    file=$(printf "%s_%05d.exr" "$shot" "$i")
    [[ -s "$dir/$file" ]] && continue
    # 8 téléchargements à la fois : le débit par connexion est bas.
    curl -sf --retry 3 -o "$dir/$file" "$XIPH/tearsofsteel-footage-exr/$shot/linear_hd/$file" &
    if (((i - first) % 8 == 7)); then wait; fi
  done
  wait
  ffmpeg -loglevel error -y -framerate 24 -start_number "$first" -i "$dir/${shot}_%05d.exr" \
    -frames:v $((last - first + 1)) -vf "$TONE,format=yuv420p" \
    -c:v libx264 -crf 12 -preset slow -movflags +faststart "$OUT/$name.mp4"
  remove "$dir"
  echo "$name : prêt"
}

# Extrait du film Tears of Steel en 1080p (CC-BY 3.0) : de <start> pendant <seconds> secondes.
tos_film() {
  local name="$1" start="$2" seconds="$3"
  [[ -f "$OUT/$name.mp4" ]] && { echo "$name : déjà là"; return; }
  local film="$SRC/tears_of_steel_1080p.webm"
  if [[ ! -s "$film" ]]; then
    echo "film Tears of Steel 1080p (545 Mo)"
    curl -sf --retry 3 -C - -o "$film" "$XIPH/tears_of_steel_1080p.webm"
  fi
  ffmpeg -loglevel error -y -ss "$start" -i "$film" -t "$seconds" -an \
    -c:v libx264 -crf 12 -preset slow -movflags +faststart "$OUT/$name.mp4"
  echo "$name : prêt"
}

want() { [[ $# -eq 0 || " $* " == *" $NAME "* ]]; }

for NAME in tos-panel tos-room tos-street tos-face tos-rail tos-closeup tos-dark; do
  want "$@" || continue
  case "$NAME" in
    tos-panel) tos_plate "$NAME" 02_3a 0 149 ;;
    tos-room) tos_plate "$NAME" 04_2a 0 149 ;;
    tos-street) tos_plate "$NAME" 05_1a 0 149 ;;
    tos-face) tos_plate "$NAME" 08_3a 0 119 ;;
    tos-rail) tos_film "$NAME" 258.5 6 ;;
    tos-closeup) tos_film "$NAME" 315.5 4.4 ;;
    tos-dark) tos_film "$NAME" 158.7 6 ;;
  esac
done
