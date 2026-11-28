# Finer alignment search: separate x / y scale + shift (affine without rotation), edge-correlation at full colour-map size.
import sys, json, numpy as np
from PIL import Image
from scipy import ndimage as ndi
M = "C:/Users/santa/AppData/Local/FoundryVTT/Data/worlds/invincible/maps/"
def gm(a):
    a = ndi.gaussian_filter(a, 1.2); return np.hypot(ndi.sobel(a, 0), ndi.sobel(a, 1))
def ncc(a, b):
    a = a - a.mean(); b = b - b.mean(); return float((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum()))
out = {}
for f in ["industrial-yard", "warehouse-interior"]:
    col = Image.open(M + f + ".webp").convert("L"); dep = Image.open(M + f + "_depth.webp").convert("L")
    W, H = col.size
    gc = gm(np.asarray(col, np.float32) / 255)[20:-20, 20:-20]
    D = np.asarray(dep, np.float32) / 255; dh, dw = D.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    def score(sx, sy, tx, ty):
        # colour px (x, y) -> depth px: ((x - W/2) * sx + W/2 + tx) * dw / W
        X = ((xx - W / 2) * sx + W / 2 + tx) * dw / W; Y = ((yy - H / 2) * sy + H / 2 + ty) * dh / H
        m = ndi.map_coordinates(D, [Y, X], order=1, mode="nearest")
        return ncc(gc, gm(m)[20:-20, 20:-20])
    best = (score(1, 1, 0, 0), 1, 1, 0, 0); base = best[0]
    for it, (ds, dt) in enumerate([(0.02, 8), (0.005, 2), (0.0015, 0.5)]):
        b = best
        for sx in np.linspace(b[1] - 2 * ds, b[1] + 2 * ds, 5):
            for sy in np.linspace(b[2] - 2 * ds, b[2] + 2 * ds, 5):
                for tx in np.linspace(b[3] - 2 * dt, b[3] + 2 * dt, 5):
                    for ty in np.linspace(b[4] - 2 * dt, b[4] + 2 * dt, 5):
                        v = score(sx, sy, tx, ty)
                        if v > best[0]: best = (v, sx, sy, tx, ty)
    out[f] = {"ncc_plain": round(base, 3), "ncc_best": round(best[0], 3), "sx": round(best[1], 4), "sy": round(best[2], 4), "tx_px": round(best[3], 2), "ty_px": round(best[4], 2)}
    # residual misfit in colour-map px at the corners
    cx = abs((best[1] - 1) * W / 2) + abs(best[3]); cy = abs((best[2] - 1) * H / 2) + abs(best[4])
    out[f]["corner_err_px"] = [round(cx, 1), round(cy, 1)]
    print(f, out[f], flush=True)
json.dump(out, open("align_metrics.json", "w"), indent=1)
