# Tiling test on "street" (4320x7680): 8 tiles 2400 px (overlap 480-640) per model, each tile's inverse depth
# affine-fitted (least squares) to the model's own global run, feather-blended.  python -I tiles.py <work_dir> <depth_compare_dir>
import sys, os, json
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
Image.MAX_IMAGE_PIXELS = None
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from analyze import height, save_pair, grad, ncc

W, OUT = sys.argv[1], sys.argv[2]
NPY = os.path.join(W, "npy")
tiles = json.load(open(os.path.join(W, "tiles.json")))
GLOBAL = {"moge3": ("moge3_l9", "moge3_l9"), "da3": ("da3_2016", "da3_2394"), "dp2": ("dp2h_x025", "dp2h_x05")}
H, Wd = 7680, 4320

def disp(z):
    z = np.where(np.isfinite(z) & (z > 0), z, np.nan); d = 1.0 / z
    return np.where(np.isnan(d), np.nanmin(d), d)

def feather(h, w, m=240):
    wy = np.clip(np.minimum(np.arange(h), np.arange(h)[::-1]) / m, 0.02, 1)
    wx = np.clip(np.minimum(np.arange(w), np.arange(w)[::-1]) / m, 0.02, 1)
    return np.outer(wy, wx).astype(np.float32)

res = {}
for model, (gs, ts) in GLOBAL.items():
    gp = os.path.join(NPY, f"street__{gs}.npy")
    if not os.path.exists(gp):
        continue
    G = disp(np.load(gp)); rng = float(np.percentile(G, 99.5) - np.percentile(G, 0.5))
    acc = np.zeros((H, Wd), np.float32); wsum = np.zeros((H, Wd), np.float32)
    acc_raw = np.zeros((H, Wd), np.float32)
    fitted = {}
    ok = True
    for t in tiles:
        p = os.path.join(NPY, "tiles", f"{t['name']}__{ts}.npy")
        if not os.path.exists(p):
            ok = False; break
        x0, y0, x1, y1 = t["box"]; T = disp(np.load(p)); g = G[y0:y1, x0:x1]
        A = np.c_[T[::4, ::4].ravel(), np.ones(T[::4, ::4].size)]
        (a, b), *_ = np.linalg.lstsq(A, g[::4, ::4].ravel(), rcond=None)
        F = a * T + b; fitted[t["name"]] = (F, t["box"])
        w = feather(y1 - y0, x1 - x0)
        acc[y0:y1, x0:x1] += F * w; wsum[y0:y1, x0:x1] += w
        lo, hi = np.percentile(T, [0.5, 99.5])                       # naive: each tile normalised on its own
        acc_raw[y0:y1, x0:x1] += np.clip((T - lo) / (hi - lo), 0, 1) * w
    if not ok:
        continue
    M = acc / wsum; Mr = acc_raw / wsum
    # seam: disagreement between neighbouring fitted tiles in their overlap, relative to the global range
    seams = []
    names = list(fitted)
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            (Fi, bi), (Fj, bj) = fitted[names[i]], fitted[names[j]]
            ox0, oy0, ox1, oy1 = max(bi[0], bj[0]), max(bi[1], bj[1]), min(bi[2], bj[2]), min(bi[3], bj[3])
            if ox1 - ox0 < 100 or oy1 - oy0 < 100:
                continue
            a_ = Fi[oy0 - bi[1]:oy1 - bi[1], ox0 - bi[0]:ox1 - bi[0]]; b_ = Fj[oy0 - bj[1]:oy1 - bj[1], ox0 - bj[0]:ox1 - bj[0]]
            seams.append(float(np.mean(np.abs(a_ - b_)) / rng))
    # how far the fitted tiles drift from the global run (low-frequency disagreement), and detail gained
    lowdiff = float(np.mean(np.abs(ndi.zoom(M, 1 / 8, order=1) - ndi.zoom(G, 1 / 8, order=1))) / rng)
    hM, hG = height(1 / np.maximum(M, 1e-9)), height(1 / np.maximum(G, 1e-9))
    s = (slice(0, H, 2), slice(0, Wd, 2))
    L = np.asarray(Image.open(os.path.join(W, "street.png")).convert("L"), np.float32)[s] / 255
    res[model] = dict(seam_mean=round(float(np.mean(seams)), 4), seam_max=round(float(np.max(seams)), 4), drift_vs_global=round(lowdiff, 4),
                      edge_ncc_image_global=round(ncc(grad(hG[s]), grad(L)), 3), edge_ncc_image_tiled=round(ncc(grad(hM[s]), grad(L)), 3))
    print(model, res[model], flush=True)
    folder = os.path.join(OUT, "street")
    save_pair(hM, folder, f"{model}_tiled")
    Mr8 = np.round(np.clip(Mr, 0, 1) * 255).astype(np.uint8)
    Image.fromarray(Mr8).save(os.path.join(folder, f"{model}_tiled_naive_preview.png"))
json.dump(res, open(os.path.join(W, "tiles_metrics.json"), "w"), indent=1)
