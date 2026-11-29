#!/usr/bin/env bash
# Publie les ressources préparées par prepare-resources.sh dans une release GitHub de ce dépôt
# (comme les poids de Scaline). À lancer À LA MAIN, après relecture de SHA256SUMS :
#
#   bash scripts/models/publish-resources.sh <dossier préparé> [tag]
#
# La release porte un tag à part (`ia-1` par défaut), jamais celui d'une version du plugin.
set -euo pipefail

DIR="${1:?dossier préparé}"
TAG="${2:-ia-1}"
cd "$DIR"
shasum -a 256 -c SHA256SUMS
gh release create "$TAG" --repo evanosm/bobine-trackine --title "Ressources IA ($TAG)" \
  --notes "ONNX Runtime (MIT), poids EdgeTAM et XFeat (Apache-2.0) pour Trackine. Sommes : SHA256SUMS." \
  ./*.onnx ./*.json ./onnxruntime-* SHA256SUMS
