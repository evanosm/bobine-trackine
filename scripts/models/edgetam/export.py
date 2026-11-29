# Exporte EdgeTAM (facebookresearch/EdgeTAM, Apache-2.0) en quatre graphes ONNX que le programme
# natif enchaîne lui-même (docs/ia.md, « EdgeTAM ») :
#   edgetam_encoder.onnx    image 1024² normalisée → traits s0, s1, traits du haut et leur position
#   edgetam_mem_attn.onnx   traits du haut + mémoire (taille libre) → traits conditionnés
#   edgetam_decoder.onnx    traits + invite (points, masque 1024²) → 4 masques 256², 4 IoU, 4 pointeurs, score
#   edgetam_mem_enc.onnx    traits du haut + masque 1024² → mémoire de l'image (512 jetons de 64)
# plus edgetam.json : petites constantes (encodage temporel, plongements « pas de mémoire »,
# « pas d'objet »). Le tri des mémoires, le choix du masque et la RoPE des clés restent dans le
# programme natif : la RoPE arrive en tables cos / sin par jeton, ce qui laisse la mémoire de taille libre.
#
# Usage (environnement virtuel hors du dépôt, torch, timm, hydra-core, onnx) :
#   python -I export.py <dépôt EdgeTAM> <edgetam.pt> <dossier de sortie> [--f16]
import argparse
import json
import sys

import torch
import torch.nn.functional as F
from torch import nn

parser = argparse.ArgumentParser()
parser.add_argument("repo")
parser.add_argument("checkpoint")
parser.add_argument("out")
parser.add_argument("--f16", action="store_true", help="poids rangés en f16 (calcul en f32)")
args = parser.parse_args()
sys.path.insert(0, args.repo)

# Les poids de la trame RepViT viennent du point de contrôle : rien à télécharger de timm.
import sam2.modeling.backbones.timm as timm_backbone  # noqa: E402

_create = timm_backbone.create_model
timm_backbone.create_model = lambda *a, **k: _create(*a, **{**k, "pretrained": False})

from sam2.build_sam import build_sam2_video_predictor  # noqa: E402
from sam2.modeling.position_encoding import compute_axial_cis  # noqa: E402

model = build_sam2_video_predictor("configs/edgetam.yaml", args.checkpoint, device="cpu")
model.eval()


def cos_sin(freqs_cis):
    """Table complexe [N, C/2] → (cos, sin) réels [N, C/2]."""
    return freqs_cis.real.float().contiguous(), freqs_cis.imag.float().contiguous()


def rope(x, cos, sin):
    """Rotation par paires (x[2i], x[2i+1]) : la multiplication complexe de SAM 2, en réels."""
    b, n, c = x.shape
    x = x.reshape(b, n, c // 2, 2)
    x0, x1 = x[..., 0], x[..., 1]
    out0 = x0 * cos - x1 * sin
    out1 = x0 * sin + x1 * cos
    return torch.stack([out0, out1], dim=-1).reshape(b, n, c)


def attention(mod, q, k, v, q_cs, k_cs):
    """RoPEAttention / RoPEAttentionv2 de SAM 2 (une tête), RoPE par tables."""
    q = rope(mod.q_proj(q), *q_cs)
    k = mod.k_proj(k)
    if k_cs is not None:
        k = rope(k, *k_cs)
    v = mod.v_proj(v)
    out = F.scaled_dot_product_attention(q.unsqueeze(1), k.unsqueeze(1), v.unsqueeze(1))
    return mod.out_proj(out.squeeze(1))


class Encoder(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, image):
        out = self.m.forward_image(image)
        fpn, pos = out["backbone_fpn"], out["vision_pos_enc"]
        return fpn[0], fpn[1], fpn[2], pos[2]


class MemAttn(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.ma = m.memory_attention

    def forward(self, vision, vision_pos, memory, memory_pos, q_cos, q_sin, k_cos, k_sin):
        b, c, h, w = vision.shape
        x = vision.flatten(2).transpose(1, 2)  # [1, 4096, 256]
        pos = vision_pos.flatten(2).transpose(1, 2)
        x = x + 0.1 * pos
        qcs = (q_cos, q_sin)
        for layer in self.ma.layers:
            t = layer.norm1(x)
            x = x + attention(layer.self_attn, t, t, t, qcs, qcs)
            t = layer.norm2(x)
            x = x + attention(
                layer.cross_attn_image, t, memory + memory_pos, memory, qcs, (k_cos, k_sin)
            )
            t = layer.norm3(x)
            x = x + layer.linear2(layer.activation(layer.linear1(t)))
        x = self.ma.norm(x)
        return x.transpose(1, 2).reshape(b, c, h, w)


class Decoder(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, pix, feat_s0, feat_s1, coords, labels, mask, has_mask):
        pe = self.m.sam_prompt_encoder
        sparse = pe._embed_points(coords, labels, pad=True)
        dense_mask = pe.mask_downscaling(self.m.mask_downsample(mask))
        dense_none = pe.no_mask_embed.weight.reshape(1, -1, 1, 1).expand(1, -1, 64, 64)
        dense = has_mask * dense_mask + (1.0 - has_mask) * dense_none
        masks, ious, tokens, score = self.m.sam_mask_decoder.predict_masks(
            image_embeddings=pix,
            image_pe=pe.get_dense_pe(),
            sparse_prompt_embeddings=sparse,
            dense_prompt_embeddings=dense,
            repeat_image=False,
            high_res_features=[feat_s0, feat_s1],
        )
        ptrs = self.m.obj_ptr_proj(tokens)
        return masks, ious, ptrs, score


class MemEnc(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, vision, mask_for_mem):
        # EdgeTAM n'a pas de plongement « pas d'objet » spatial (`no_obj_embed_spatial` vide).
        out = self.m.memory_encoder(vision, mask_for_mem, skip_mask_sigmoid=True)
        return self.m.spatial_perceiver(out["vision_features"], out["vision_pos_enc"][-1])


def export(module, inputs, names, outputs, dynamic, path):
    torch.onnx.export(
        module,
        inputs,
        path,
        input_names=names,
        output_names=outputs,
        dynamic_axes=dynamic,
        opset_version=17,
        dynamo=False,
    )
    if args.f16:
        to_f16(path)


def to_f16(path):
    """Poids en f16 sur le disque, suivis d'un Cast vers f32 (calcul inchangé, fichier deux fois
    plus petit) ; ONNX Runtime replie ces Cast au chargement."""
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    g = onnx.load(path)
    graph = g.graph
    new_inits, casts = [], []
    for init in graph.initializer:
        arr = numpy_helper.to_array(init)
        if init.data_type == TensorProto.FLOAT and arr.size >= 16:
            half = numpy_helper.from_array(arr.astype("float16"), init.name + "_f16")
            new_inits.append(half)
            casts.append(helper.make_node("Cast", [half.name], [init.name], to=TensorProto.FLOAT))
        else:
            new_inits.append(init)
    del graph.initializer[:]
    graph.initializer.extend(new_inits)
    nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(casts + nodes)
    onnx.save(g, path)


with torch.no_grad():
    out = args.out
    image = torch.randn(1, 3, 1024, 1024)
    enc = Encoder(model)
    s0, s1, vis, vpos = enc(image)
    export(enc, (image,), ["image"], ["feat_s0", "feat_s1", "vision", "vision_pos"], None,
           f"{out}/edgetam_encoder.onnx")

    q_cos, q_sin = cos_sin(compute_axial_cis(256, 64, 64, 10000.0))
    n = 512 * 2 + 64
    mem, mpos = torch.randn(1, n, 64), torch.randn(1, n, 64)
    kc, ks = torch.ones(n, 128), torch.zeros(n, 128)
    export(MemAttn(model), (vis, vpos, mem, mpos, q_cos, q_sin, kc, ks),
           ["vision", "vision_pos", "memory", "memory_pos", "q_cos", "q_sin", "k_cos", "k_sin"],
           ["pix"],
           {"memory": {1: "n"}, "memory_pos": {1: "n"}, "k_cos": {0: "n"}, "k_sin": {0: "n"}},
           f"{out}/edgetam_mem_attn.onnx")

    coords = torch.zeros(1, 1, 2)
    labels = -torch.ones(1, 1, dtype=torch.int32)
    mask = torch.zeros(1, 1, 1024, 1024)
    has = torch.zeros(1)
    export(Decoder(model), (vis, s0, s1, coords, labels, mask, has),
           ["pix", "feat_s0", "feat_s1", "coords", "labels", "mask", "has_mask"],
           ["masks", "ious", "obj_ptrs", "score"],
           {"coords": {1: "p"}, "labels": {1: "p"}},
           f"{out}/edgetam_decoder.onnx")

    export(MemEnc(model), (vis, mask), ["vision", "mask_for_mem"], ["mem", "mem_pos"], None,
           f"{out}/edgetam_mem_enc.onnx")

    constants = {
        "maskmem_tpos_enc": model.maskmem_tpos_enc.reshape(7, 64).tolist(),
        "no_mem_embed": model.no_mem_embed.reshape(256).tolist(),
        "no_obj_ptr": model.no_obj_ptr.reshape(256).tolist(),
    }
    with open(f"{out}/edgetam.json", "w") as f:
        json.dump(constants, f)
print("ok")
