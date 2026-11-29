# Exporte XFeat (verlab/accelerated_features, Apache-2.0, code et poids `weights/xfeat.pt`) en deux
# graphes ONNX pour les correspondances du programme natif (worker/src/ml/xfeat.rs, docs/ia.md) :
#   xfeat.onnx         image grise [1,1,H,W] (côtés multiples de 32, valeurs 0..1)
#                      → heat [1,1,H,W] (carte des points), local_max (maximum 5 × 5 de heat),
#                        rel [1,1,H/8,W/8] (fiabilité), feats [1,64,H/8,W/8] (descripteurs normés)
#   xfeat_sample.onnx  feats, rel, grid [1,N,1,2] (positions normalisées comme `InterpolateSparse2d`)
#                      → desc [1,N,64] (bicubique, normés), rel_at [1,N] (bilinéaire)
# Puis, si une image est donnée, la référence : `XFeat.detectAndCompute` (top_k points) sur deux
# images et les correspondances `match` (plus proches voisins mutuels, cos > 0,82), dans <sortie>.
#
#   python -I export.py <dépôt accelerated_features> <sortie> [--pair a.png b.png --top-k 2048]
import argparse
import json
import os
import sys

import numpy as np
import torch
import torch.nn.functional as F

parser = argparse.ArgumentParser()
parser.add_argument("repo")
parser.add_argument("out")
parser.add_argument("--pair", nargs=2, default=None)
parser.add_argument("--top-k", type=int, default=2048)
args = parser.parse_args()
sys.path.insert(0, args.repo)
os.chdir(args.repo)

from modules.xfeat import XFeat  # noqa: E402

xf = XFeat(weights=os.path.join(args.repo, "weights/xfeat.pt"), top_k=args.top_k)
net = xf.net.eval()
net.requires_grad_(False)
# `unfold` à taille libre ne s'exporte pas : pour une image grise, le découpage en pavés 8 × 8 de
# `_unfold2d` est exactement `pixel_unshuffle` (vérifié ci-dessous).
_unfold = net._unfold2d
net._unfold2d = lambda x, ws=2: F.pixel_unshuffle(x, ws)
_probe = torch.rand(1, 1, 64, 96)
assert torch.equal(_unfold(_probe, ws=8), net._unfold2d(_probe, ws=8))


class Dense(torch.nn.Module):
    def forward(self, gray):
        feats, kpts, rel = net(gray)
        feats = F.normalize(feats, dim=1)
        heat = xf.get_kpts_heatmap(kpts)
        local_max = F.max_pool2d(heat, kernel_size=5, stride=1, padding=2)
        return heat, local_max, rel, feats


class Sample(torch.nn.Module):
    def forward(self, feats, rel, grid):
        desc = F.grid_sample(feats, grid, mode="bicubic", align_corners=False)
        desc = F.normalize(desc[..., 0].transpose(1, 2), dim=-1)
        rel_at = F.grid_sample(rel, grid, mode="bilinear", align_corners=False)[:, 0, :, 0]
        return desc, rel_at


def export():
    gray = torch.rand(1, 1, 480, 640)
    heat, local_max, rel, feats = Dense()(gray)
    torch.onnx.export(Dense(), (gray,), f"{args.out}/xfeat.onnx",
                      input_names=["gray"], output_names=["heat", "local_max", "rel", "feats"],
                      dynamic_axes={"gray": {2: "h", 3: "w"}, "heat": {2: "h", 3: "w"},
                                    "local_max": {2: "h", 3: "w"}, "rel": {2: "h8", 3: "w8"},
                                    "feats": {2: "h8", 3: "w8"}},
                      opset_version=17, dynamo=False)
    grid = torch.rand(1, 100, 1, 2) * 2 - 1
    torch.onnx.export(Sample(), (feats, rel, grid), f"{args.out}/xfeat_sample.onnx",
                      input_names=["feats", "rel", "grid"], output_names=["desc", "rel_at"],
                      dynamic_axes={"feats": {2: "h8", 3: "w8"}, "rel": {2: "h8", 3: "w8"},
                                    "grid": {1: "n"}, "desc": {1: "n"}, "rel_at": {1: "n"}},
                      opset_version=17, dynamo=False)


def reference():
    from PIL import Image

    out = {}
    feats = []
    for name, path in zip(["a", "b"], args.pair):
        gray = np.asarray(Image.open(path).convert("L"))
        gray.tofile(f"{args.out}/xfeat_{name}.raw")
        img = gray.astype(np.float32) / 255.0
        x = torch.from_numpy(img)[None, None]
        d = xf.detectAndCompute(x, top_k=args.top_k)[0]
        feats.append(d)
        out[name] = {"width": img.shape[1], "height": img.shape[0],
                     "keypoints": d["keypoints"].tolist()}
    i0, i1 = xf.match(feats[0]["descriptors"], feats[1]["descriptors"], min_cossim=0.82)
    out["matches"] = [[int(a), int(b)] for a, b in zip(i0.tolist(), i1.tolist())]
    with open(f"{args.out}/xfeat_reference.json", "w") as f:
        json.dump(out, f)
    print(f"référence : {len(out['a']['keypoints'])} et {len(out['b']['keypoints'])} points, "
          f"{len(out['matches'])} correspondances")


with torch.no_grad():
    export()
    if args.pair:
        reference()
print("ok")
