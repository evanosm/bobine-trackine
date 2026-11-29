# Références d'EdgeTAM pour les tests du programme natif (worker/src/ml/edgetam.rs).
#
#   python -I reference.py <dépôt EdgeTAM> <edgetam.pt> <dossier ONNX> <vidéo> <sortie> \
#       [--frames 24] [--box x0,y0,x1,y1] [--side 1024]
#
# 1. Extrait les images de la vidéo comme Bobine les donne (`media.frames`, format `rgba`, tenant
#    dans side × side) : <sortie>/frames-1.json et frames-1.raw.
# 2. Masque de départ : EdgeTAM (prédicteur d'image officiel) segmente la boîte sur la première
#    image ; son contour devient le tracé `outline` (pixels des images), comme un masque de Bobine.
#    Le tracé est rastérisé à 1024² par la même règle que le programme natif (centre de pixel,
#    pair-impair).
# 3. Suit ce masque avec le prédicteur VIDÉO officiel (PyTorch, processeur) : masques de
#    référence (logits à la taille des images) dans <sortie>/reference.raw (f32, image par image).
# 4. Refait le même suivi avec les quatre graphes ONNX et la logique de mémoire du programme natif
#    (miroir Python de edgetam.rs) et compare : la décomposition est juste si les masques
#    coïncident. Temps mesurés pour chaque graphe (ONNX Runtime, processeur puis CoreML).
import argparse
import json
import subprocess
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F

parser = argparse.ArgumentParser()
parser.add_argument("repo")
parser.add_argument("checkpoint")
parser.add_argument("onnx")
parser.add_argument("video")
parser.add_argument("out")
parser.add_argument("--frames", type=int, default=24)
parser.add_argument("--box", default=None)
parser.add_argument("--side", type=int, default=1024)
parser.add_argument("--start", type=float, default=0.0)
parser.add_argument("--providers", default="cpu")
parser.add_argument("--skip-torch", action="store_true")
args = parser.parse_args()
sys.path.insert(0, args.repo)

import sam2.modeling.backbones.timm as timm_backbone  # noqa: E402

_create = timm_backbone.create_model
timm_backbone.create_model = lambda *a, **k: _create(*a, **{**k, "pretrained": False})

IMAGE = 1024
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


# ---------------------------------------------------------------- images comme Bobine les donne
def extract_frames():
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height", "-of", "csv=p=0", args.video],
        capture_output=True, text=True, check=True).stdout.split()[0].split(",")
    sw, sh = int(probe[0]), int(probe[1])
    scale = min(args.side / sw, args.side / sh, 1.0)
    w, h = max(16, round(sw * scale)), max(16, round(sh * scale))
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", str(args.start), "-i", args.video, "-frames:v",
         str(args.frames), "-vf", f"scale={w}:{h}:flags=bilinear", "-pix_fmt", "rgba", "-f",
         "rawvideo", "-"], capture_output=True, check=True).stdout
    count = len(raw) // (w * h * 4)
    frames = np.frombuffer(raw[: count * w * h * 4], np.uint8).reshape(count, h, w, 4)
    frames.tofile(f"{args.out}/frames-1.raw")
    header = {"raw": "frames-1.raw", "count": count, "width": w, "height": h, "format": "rgba",
              "fps": 24, "every_frame": True, "bytes_per_frame": w * h * 4,
              "timestamps": [i / 24 for i in range(count)]}
    with open(f"{args.out}/frames-1.json", "w") as f:
        json.dump(header, f)
    return frames


def preprocess(rgba):
    """RGBA (h, w) → [1, 3, 1024, 1024] : bilinéaire demi-pixel sans anticrénelage, comme
    edgetam.rs (et `F.interpolate(align_corners=False)`), puis moyenne / écart d'ImageNet."""
    x = torch.from_numpy(rgba[..., :3].astype(np.float32) / 255.0).permute(2, 0, 1)[None]
    x = F.interpolate(x, size=(IMAGE, IMAGE), mode="bilinear", align_corners=False)
    x = (x - torch.from_numpy(MEAN)[None, :, None, None]) / torch.from_numpy(STD)[None, :, None, None]
    return x


def rasterize(outline, w, h):
    """Tracé (pixels des images) → masque 1024² : un pixel est dedans si son centre l'est
    (pair-impair). Même règle que `raster::fill_polygon` du programme natif."""
    pts = [(x * IMAGE / w, y * IMAGE / h) for x, y in outline]
    mask = np.zeros((IMAGE, IMAGE), np.uint8)
    n = len(pts)
    for row in range(IMAGE):
        cy = row + 0.5
        xs = []
        for i in range(n):
            x0, y0 = pts[i]
            x1, y1 = pts[(i + 1) % n]
            if (y0 <= cy < y1) or (y1 <= cy < y0):
                xs.append(x0 + (cy - y0) * (x1 - x0) / (y1 - y0))
        xs.sort()
        for a, b in zip(xs[0::2], xs[1::2]):
            # pixels dont le centre col + 0.5 est dans [a, b)
            c0 = max(0, int(np.ceil(a - 0.5)))
            c1 = min(IMAGE, int(np.ceil(b - 0.5)))
            if c1 > c0:
                mask[row, c0:c1] = 1
    return mask


def outline_from_box(model_img, rgba, box):
    from sam2.sam2_image_predictor import SAM2ImagePredictor
    import cv2

    pred = SAM2ImagePredictor(model_img)
    pred.set_image(rgba[..., :3])
    masks, scores, _ = pred.predict(box=np.array(box, np.float32), multimask_output=False)
    m = (masks[0] > 0).astype(np.uint8)
    contours, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    c = max(contours, key=cv2.contourArea)
    c = cv2.approxPolyDP(c, 1.5, True)[:, 0, :].astype(np.float64)
    return [[float(x) + 0.5, float(y) + 0.5] for x, y in c]


# ---------------------------------------------------------------- miroir de edgetam.rs
def axial(dim, end_x, end_y, theta=10000.0):
    freqs = 1.0 / (theta ** (np.arange(0, dim, 4)[: dim // 4].astype(np.float32) / dim))
    t = np.arange(end_x * end_y)
    tx, ty = (t % end_x).astype(np.float32), (t // end_x).astype(np.float32)
    ang = np.concatenate([np.outer(tx, freqs), np.outer(ty, freqs)], axis=1).astype(np.float32)
    return np.cos(ang).astype(np.float32), np.sin(ang).astype(np.float32)


def bf16(x):
    """Arrondi au plus proche pair vers bfloat16 (le prédicteur range la mémoire ainsi)."""
    return torch.from_numpy(x).to(torch.bfloat16).to(torch.float32).numpy()


class Mirror:
    def __init__(self, folder, providers):
        import onnxruntime as ort

        opts = ort.SessionOptions()
        self.s = {n: ort.InferenceSession(f"{folder}/edgetam_{n}.onnx", opts, providers=providers)
                  for n in ["encoder", "mem_attn", "decoder", "mem_enc"]}
        c = json.load(open(f"{folder}/edgetam.json"))
        self.tpos = np.array(c["maskmem_tpos_enc"], np.float32)
        self.no_mem = np.array(c["no_mem_embed"], np.float32)
        self.no_obj_ptr = np.array(c["no_obj_ptr"], np.float32)
        self.q_cos, self.q_sin = axial(256, 64, 64)
        self.k_cos16, self.k_sin16 = axial(256, 16, 16)
        self.times = {n: [] for n in self.s}

    def run(self, name, feeds):
        t0 = time.perf_counter()
        out = self.s[name].run(None, feeds)
        self.times[name].append(time.perf_counter() - t0)
        return out

    def decode(self, pix, s0, s1, mask1024=None, coords=None, labels=None):
        if coords is None:
            coords = np.zeros((1, 1, 2), np.float32)
            labels = -np.ones((1, 1), np.int32)
        has = np.array([1.0 if mask1024 is not None else 0.0], np.float32)
        if mask1024 is None:
            mask1024 = np.zeros((1, 1, IMAGE, IMAGE), np.float32)
        return self.run("decoder", {"pix": pix, "feat_s0": s0, "feat_s1": s1, "coords": coords,
                                    "labels": labels, "mask": mask1024, "has_mask": has})

    def track(self, images, mask1024):
        """images : liste de [1,3,1024,1024] ; mask1024 : uint8 1024². Renvoie les logits 256²."""
        mems = []  # (index, mem bf16 [512,64])
        ptrs = []  # (index, ptr [256])
        out_masks = []
        mem_pos = None
        for idx, img in enumerate(images):
            s0, s1, vis, vpos = self.run("encoder", {"image": img.numpy()})
            if idx == 0:
                m = mask1024.astype(np.float32)[None, None]
                _, _, p, _ = self.decode(vis, s0, s1, mask1024=m)
                app = float(m.any())
                ptr = app * p[0, 0] + (1 - app) * self.no_obj_ptr
                high = torch.from_numpy(m * 20.0 - 10.0)
                low = F.interpolate(high, size=(256, 256), mode="bilinear", align_corners=False,
                                    antialias=True)
                up = F.interpolate(low, size=(IMAGE, IMAGE), mode="bilinear", align_corners=False)
                for_mem = ((up > 0).float() * 20.0 - 10.0).numpy()
                low_out = low.numpy()[0, 0]
            else:
                pix = self.mem_attn(idx, vis, vpos, mems, ptrs, mem_pos)
                masks, ious, p, score = self.decode(pix, s0, s1)
                best = 1 + int(np.argmax(ious[0, 1:]))
                low = masks[0, best]
                app = float(score[0, 0] > 0)
                if not app:
                    low = np.full_like(low, -1024.0)
                ptr = app * p[0, best] + (1 - app) * self.no_obj_ptr
                up = F.interpolate(torch.from_numpy(low)[None, None], size=(IMAGE, IMAGE),
                                   mode="bilinear", align_corners=False)
                for_mem = (torch.sigmoid(up) * 20.0 - 10.0).numpy()
                low_out = low
            mem, mpos = self.run("mem_enc", {"vision": vis, "mask_for_mem": for_mem})
            mem_pos = mpos[0]
            mems.append((idx, bf16(mem[0])))
            ptrs.append((idx, ptr.astype(np.float32)))
            mems = [mems[0]] + mems[1:][-6:]
            ptrs = [ptrs[0]] + ptrs[1:][-15:]
            out_masks.append(low_out)
        return out_masks

    def mem_attn(self, idx, vis, vpos, mems, ptrs, mem_pos):
        feats, poss, cos, sin = [], [], [], []
        ident_c, ident_s = np.ones((256, 128), np.float32), np.zeros((256, 128), np.float32)
        cond = mems[0]
        others = [m for m in mems[1:] if idx - m[0] <= 6]
        # conditionnement d'abord (position temporelle 6), puis du plus ancien au plus récent
        for mem in [cond] + sorted(others, key=lambda m: m[0]):
            d = idx - mem[0]
            t = 6 if mem is cond else d - 1
            feats.append(mem[1])
            poss.append(mem_pos + self.tpos[t])
            cos += [ident_c, self.k_cos16]
            sin += [ident_s, self.k_sin16]
        ptr_list = [ptrs[0][1]] + [p for i, p in sorted(ptrs[1:], key=lambda x: -x[0])
                                   if idx - i <= 15]
        for p in ptr_list:
            feats.append(p.reshape(4, 64))
            poss.append(np.zeros((4, 64), np.float32))
            cos.append(np.ones((4, 128), np.float32))
            sin.append(np.zeros((4, 128), np.float32))
        memory = np.concatenate(feats)[None]
        memory_pos = np.concatenate(poss)[None]
        (pix,) = self.run("mem_attn", {
            "vision": vis, "vision_pos": vpos, "memory": memory, "memory_pos": memory_pos,
            "q_cos": self.q_cos, "q_sin": self.q_sin,
            "k_cos": np.concatenate(cos), "k_sin": np.concatenate(sin)})
        return pix


def iou(a, b):
    u = np.logical_or(a, b).sum()
    return 1.0 if u == 0 else np.logical_and(a, b).sum() / u


def to_frame(low, h, w):
    return F.interpolate(torch.from_numpy(np.asarray(low, np.float32))[None, None], size=(h, w),
                         mode="bilinear", align_corners=False)[0, 0].numpy()


def main():
    import os

    os.makedirs(args.out, exist_ok=True)
    frames = extract_frames()
    n, h, w = frames.shape[0], frames.shape[1], frames.shape[2]
    images = [preprocess(f) for f in frames]
    from sam2.build_sam import build_sam2, build_sam2_video_predictor

    box = [float(v) for v in args.box.split(",")] if args.box else [w * 0.3, h * 0.3, w * 0.7, h * 0.7]
    outline = outline_from_box(build_sam2("configs/edgetam.yaml", args.checkpoint, device="cpu"),
                               frames[0], box)
    mask1024 = rasterize(outline, w, h)
    mask1024.tofile(f"{args.out}/mask1024.raw")

    ref = None
    if not args.skip_torch:
        import sam2.sam2_video_predictor as vp

        vp.load_video_frames = lambda **k: (torch.cat(images), h, w)
        pred = build_sam2_video_predictor("configs/edgetam.yaml", args.checkpoint, device="cpu")
        with torch.inference_mode():
            state = pred.init_state(video_path="(images)")
            pred.add_new_mask(state, frame_idx=0, obj_id=1, mask=torch.from_numpy(mask1024 > 0))
            ref = np.zeros((n, h, w), np.float32)
            t0 = time.perf_counter()
            for fi, _, logits in pred.propagate_in_video(state):
                ref[fi] = logits[0, 0].float().numpy()
            torch_ms = (time.perf_counter() - t0) / n * 1000
        ref.tofile(f"{args.out}/reference.raw")
        print(f"PyTorch processeur : {torch_ms:.0f} ms par image")

    providers = {"cpu": ["CPUExecutionProvider"],
                 "coreml": [("CoreMLExecutionProvider", {"MLComputeUnits": "ALL"}),
                            "CPUExecutionProvider"]}[args.providers]
    mirror = Mirror(args.onnx, providers)
    lows = mirror.track(images, mask1024)
    ious = []
    for i in range(1, n):
        mine = to_frame(lows[i], h, w) > 0
        if ref is not None:
            ious.append(iou(mine, ref[i] > 0))
    for name, t in mirror.times.items():
        t = t[1:] if len(t) > 1 else t
        print(f"{name}: {1000 * np.median(t):.1f} ms (médiane, {len(t)} appels)")
    if ious:
        print(f"IoU miroir ONNX / PyTorch : min {min(ious):.4f}, moyenne {np.mean(ious):.4f}")
    np.stack([to_frame(l, h, w) for l in lows]).astype(np.float32).tofile(f"{args.out}/mirror.raw")
    with open(f"{args.out}/case.json", "w") as f:
        json.dump({"frames": "frames-1.json", "outline": outline, "box": box, "count": n,
                   "width": w, "height": h}, f)


main()
