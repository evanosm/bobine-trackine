# Étude de TAPNext (google-deepmind/tapnet, Apache-2.0, code et poids) : un pas de suivi en ligne
# exporté en ONNX, puis mesuré (taille, temps par image) avec ONNX Runtime sur le processeur.
# Sert à décider (docs/ia.md § 8) ; le programme natif ne s'en sert pas encore.
#
#   python -I export.py <dépôt tapnet> <bootstapnext_ckpt.npz> <sortie> [--points 16]
#
# Le pas en ligne reçoit l'image (256², valeurs dans [-1, 1]), les points demandés (t relatif au
# pas, y, x en pixels 256) et l'état de la récurrence (RG-LRU et convolution temporelle de chacun
# des 12 blocs, pour chaque jeton) ; il rend les positions, les logits de visibilité et le nouvel
# état. `first` vaut 1 à la première image (remise à zéro de la récurrence).
import argparse
import os
import sys
import time

import numpy as np
import torch

parser = argparse.ArgumentParser()
parser.add_argument("repo")
parser.add_argument("checkpoint")
parser.add_argument("out")
parser.add_argument("--points", type=int, default=16)
args = parser.parse_args()
sys.path.insert(0, args.repo)

from tapnet.tapnext import tapnext_lru_modules as lru  # noqa: E402
from tapnet.tapnext.tapnext_torch import TAPNext  # noqa: E402
from tapnet.tapnext.tapnext_torch_utils import restore_model_from_jax_checkpoint  # noqa: E402

FIRST = torch.zeros(1)
# Le chemin rapide de `nn.MultiheadAttention` (opérateur natif) ne s'exporte pas en ONNX.
torch.backends.mha.set_fastpath_enabled(False)


def rglru_forward(self, x, cache=None, use_linear_scan=True):
    """RG-LRU d'un pas, remise à zéro pilotée par `FIRST` (tenseur) au lieu d'un `None` Python."""
    gate_x = torch.sigmoid(self.input_gate(x))
    gate_a = torch.sigmoid(self.a_gate(x))
    log_a = -8.0 * gate_a * torch.nn.functional.softplus(self.a_param)
    a = torch.exp(log_a)
    multiplier = torch.sqrt(1 - torch.exp(2 * log_a))
    multiplier = FIRST + (1 - FIRST) * multiplier
    normalized_x = x * gate_x * multiplier
    y = (1 - FIRST) * a * cache[:, None] + normalized_x
    return y, y[:, -1]


lru.RGLRU.forward = rglru_forward


class Step(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.m = model

    def forward(self, frame, queries, first, lru_state, conv_state):
        global FIRST
        FIRST = first
        m = self.m
        tokens = m.lin_proj(frame.permute(0, 3, 1, 2))  # [1, c, 32, 32]
        _, _, h, w = tokens.shape
        tokens = tokens.flatten(2).transpose(1, 2)[:, None] + m.image_pos_emb[None]
        points = m.embed_queries(1, queries)
        x = torch.cat([tokens, points], dim=2)
        new_lru, new_conv = [], []
        for i, blk in enumerate(m.blocks):
            cache = lru.RecurrentBlockCache(rg_lru_state=lru_state[i], conv1d_state=conv_state[i])
            x, c = blk(x, cache=cache)
            new_lru.append(c.rg_lru_state)
            new_conv.append(c.conv1d_state)
        x = m.encoder_norm(x)
        tracks, track_logits, visible = m.prediction_heads(x[:, :, h * w :])
        return tracks, visible, torch.stack(new_lru), torch.stack(new_conv)


def main():
    model = TAPNext(image_size=(256, 256))
    restore_model_from_jax_checkpoint(model, args.checkpoint)
    model.eval()
    step = Step(model)
    q = args.points
    n = 32 * 32 + q
    frame = torch.rand(1, 256, 256, 3) * 2 - 1
    queries = torch.cat([torch.zeros(1, q, 1), torch.rand(1, q, 2) * 255], dim=-1)
    lru_state = torch.zeros(12, n, 768)
    conv_state = torch.zeros(12, n, 3, 768)
    params = sum(p.numel() for p in model.parameters())
    print(f"paramètres : {params / 1e6:.1f} M ({params * 2 / 1e6:.0f} Mo en f16)")
    with torch.no_grad():
        t0 = time.perf_counter()
        for k in range(3):
            first = torch.ones(1) if k == 0 else torch.zeros(1)
            out = step(frame, queries, first, lru_state, conv_state)
            lru_state, conv_state = out[2], out[3]
        print(f"PyTorch processeur : {(time.perf_counter() - t0) / 3 * 1000:.0f} ms par image")
        path = os.path.join(args.out, "tapnext_step.onnx")
        torch.onnx.export(
            step,
            (frame, queries, torch.zeros(1), lru_state, conv_state),
            path,
            input_names=["frame", "queries", "first", "lru_state", "conv_state"],
            output_names=["tracks", "visible", "lru_out", "conv_out"],
            dynamic_axes={"queries": {1: "q"}, "lru_state": {1: "n"}, "conv_state": {1: "n"},
                          "tracks": {2: "q"}, "visible": {2: "q"}, "lru_out": {1: "n"},
                          "conv_out": {1: "n"}},
            opset_version=17,
            dynamo=False,
            external_data=True,
        )
    import onnxruntime as ort

    s = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    feeds = {"frame": frame.numpy(), "queries": queries.numpy(), "first": np.zeros(1, np.float32),
             "lru_state": lru_state.numpy(), "conv_state": conv_state.numpy()}
    s.run(None, feeds)
    t0 = time.perf_counter()
    for _ in range(3):
        s.run(None, feeds)
    print(f"ONNX Runtime processeur : {(time.perf_counter() - t0) / 3 * 1000:.0f} ms par image, "
          f"{q} points")


main()
