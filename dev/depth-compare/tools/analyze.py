# Metrics + outputs for the depth comparison.  python -I analyze.py <work_dir> <depth_compare_dir>
# Height convention everywhere: h = robust-normalised inverse depth (1/z), 0 = lowest, 1 = highest (bright = high).
import sys, os, json, glob
import numpy as np
from PIL import Image
from scipy import ndimage as ndi, stats
Image.MAX_IMAGE_PIXELS = None

W, OUT = sys.argv[1], sys.argv[2]
NPY = os.path.join(W, "npy")
PROTO = r"C:\Users\santa\AppData\Local\FoundryVTT\Data\modules\moinens-map-parallax\dev\proto"

def height(z, lo_q=0.5, hi_q=99.5):
    z = np.where(np.isfinite(z) & (z > 0), z, np.nan)
    disp = 1.0 / z
    disp = np.where(np.isnan(disp), np.nanmin(disp), disp)
    lo, hi = np.percentile(disp, [lo_q, hi_q])
    return np.clip((disp - lo) / max(hi - lo, 1e-9), 0, 1).astype(np.float32)

def load_h(map_name, setting):
    return height(np.load(os.path.join(NPY, f"{map_name}__{setting}.npy")))

# ---- reference / hand layouts from the proto (read only) -------------------------------------------------------------
def proto_maps():
    src = open(os.path.join(PROTO, "depthmaps.py"), encoding="utf-8").read()
    i = src.index("MAPS = {"); j = src.index("\n}\n", i)
    return eval(src[i + 7:j + 2], {"dict": dict})
PM = proto_maps()
REF = {  # owner refs aligned by the proto (affine fit), at colour size
    "industrial-yard": os.path.join(PROTO, "yard_real16.png"),
    "warehouse-interior": os.path.join(PROTO, "interior_real16.png"),
}
HAND = {"industrial-yard": "yard", "warehouse-interior": "interior", "street-crop": "street", "the-warehouse-crop": "warehouse"}

def load16(p):
    return np.asarray(Image.open(p), np.float32) / 65535.0

def shape_masks(key, H, Wd):
    m = PM[key]; k = m["k"]; yy, xx = np.mgrid[0:H, 0:Wd].astype(np.float32) / k
    out = []
    for s in m["shapes"]:
        if s[0] == "r":
            _, x0, y0, x1, y1, h = s; msk = (xx >= x0) & (xx < x1) & (yy >= y0) & (yy < y1)
        elif s[0] == "c":
            _, cx, cy, r, h = s; msk = (xx - cx) ** 2 + (yy - cy) ** 2 <= r * r
        elif s[0] == "dome":
            _, cx, cy, r, h0, h = s; msk = (xx - cx) ** 2 + (yy - cy) ** 2 <= (0.6 * r) ** 2
        else:
            continue  # ramps: not a single height
        msk = ndi.binary_erosion(msk, iterations=max(2, int(4 * k)))   # stay off the edges
        if msk.sum() > 50:
            out.append((h, msk))
    allm = np.zeros((H, Wd), bool)
    for s in m["shapes"]:
        pass
    return out, m["ground"]

def order_metrics(h, key):
    H, Wd = h.shape
    shapes, g = shape_masks(key, H, Wd)
    hand = np.asarray(load16(os.path.join(PROTO, f"{key}_depth16.png")))
    if hand.shape != h.shape:
        hand = np.asarray(Image.fromarray(hand).resize((Wd, H), Image.NEAREST))
    ground = np.abs(hand - g) < 0.005
    ground = ndi.binary_erosion(ground, iterations=6)
    gmed = float(np.median(h[ground]))
    hs = np.array([s[0] for s in shapes]); ms = np.array([float(np.median(h[s[1]])) for s in shapes])
    above = float(np.mean(ms[hs > g + 0.05] > gmed + 0.02)) if np.any(hs > g + 0.05) else float("nan")
    # pairwise order of clearly different tiers (hand heights differ by >= 0.15: roof/container vs crate/kerb)
    ok = tot = 0
    for i in range(len(hs)):
        for j in range(len(hs)):
            if hs[i] - hs[j] >= 0.15:
                tot += 1; ok += ms[i] > ms[j]
    return dict(tier_pair_acc=round(ok / tot, 3) if tot else float("nan"), frac_above_floor=round(above, 3), n_shapes=len(shapes)), ground

def grad(a, s=1.0):
    a = ndi.gaussian_filter(a, s)
    return np.hypot(ndi.sobel(a, 0), ndi.sobel(a, 1))

def ncc(a, b):
    a = a - a.mean(); b = b - b.mean()
    return float((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum() + 1e-12))

def floor_metrics(h, floor, contrast):
    H, Wd = h.shape
    yy, xx = np.mgrid[0:H, 0:Wd]; x = (xx / Wd - 0.5)[floor]; y = (yy / H - 0.5)[floor]; v = h[floor]
    sub = np.random.default_rng(0).choice(v.size, min(v.size, 200000), replace=False)
    A1 = np.c_[np.ones(sub.size), x[sub], y[sub]]
    c1, *_ = np.linalg.lstsq(A1, v[sub], rcond=None)
    A2 = np.c_[A1, x[sub] ** 2, y[sub] ** 2, x[sub] * y[sub]]
    c2, *_ = np.linalg.lstsq(A2, v[sub], rcond=None)
    tilt = (abs(c1[1]) + abs(c1[2]))            # plane span over the image (corner to corner, in h units)
    bowl = abs(c2[3]) * 0.25 + abs(c2[4]) * 0.25   # centre-vs-edge sag of the quadratic part
    resid = float(np.std(v[sub] - A1 @ c1))
    return dict(floor_tilt=round(tilt / contrast, 3), floor_bowl=round(bowl / contrast, 3), floor_noise=round(resid / contrast, 3))

def light_metrics(h, floor, rgb, contrast):
    L = rgb.mean(-1) / 255.0
    fl = L[floor]; hi, lo, med = np.percentile(fl, 92), np.percentile(fl, 8), np.median(fl)
    patch = floor & (L >= hi); dark = floor & (L <= lo); mid = floor & (np.abs(L - med) < 0.05)
    # compare locally: subtract a wide floor trend so a tilt does not count as light leakage
    trend = ndi.gaussian_filter(np.where(floor, h, 0), 60) / np.maximum(ndi.gaussian_filter(floor.astype(np.float32), 60), 1e-3)
    r = h - trend
    return dict(light_false_h=round(float((r[patch].mean() - r[mid].mean()) / contrast), 3),
                dark_false_h=round(float((r[dark].mean() - r[mid].mean()) / contrast), 3))

def rgb_of(name):
    return np.asarray(Image.open(os.path.join(W, name + ".png")).convert("RGB"))

def evaluate(name, h, key=None):
    rgb = rgb_of(name); res = {}
    Lg = grad(rgb.mean(-1) / 255.0)
    if name in REF:
        ref = load16(REF[name])
        res["spearman_owner_ref"] = round(float(stats.spearmanr(h[::2, ::2].ravel(), ref[::2, ::2].ravel()).statistic), 3)
        res["edge_ncc_owner_ref"] = round(ncc(grad(h), grad(ref)), 3)
    if key:
        om, ground = order_metrics(h, key); res.update(om)
        hand = load16(os.path.join(PROTO, f"{key}_depth16.png"))
        if hand.shape == h.shape:
            res["spearman_hand"] = round(float(stats.spearmanr(h[::3, ::3].ravel(), hand[::3, ::3].ravel()).statistic), 3)
        top = h[~ground]; contrast = max(float(np.percentile(top, 90) - np.median(h[ground])), 0.05)
        res["contrast"] = round(contrast, 3)
        res.update(floor_metrics(h, ground, contrast)); res.update(light_metrics(h, ground, rgb, contrast))
    res["edge_ncc_image"] = round(ncc(grad(h), Lg), 3)
    # sharpness: share of gradient energy at fine scale (sigma 1 vs sigma 4)
    g1, g4 = grad(h, 1.0), grad(h, 4.0)
    res["fine_edge_ratio"] = round(float(np.percentile(g1, 99) / max(np.percentile(g4, 99), 1e-9)), 3)
    return res

def save_pair(h, folder, model):
    os.makedirs(folder, exist_ok=True)
    Image.fromarray(np.round(h * 65535).astype(np.uint16)).save(os.path.join(folder, f"{model}.png"))
    Image.fromarray(np.round(h * 255).astype(np.uint8)).save(os.path.join(folder, f"{model}_preview.png"))

if __name__ == "__main__":
    maps = json.load(open(os.path.join(W, "maps.json")))
    timings = []
    for f in glob.glob(os.path.join(NPY, "timings_*.json")):
        timings += json.load(open(f))
    metrics = {}
    for m in maps:
        n = m["name"]; key = HAND.get(n); metrics[n] = {}
        settings = [s["name"] for s in m["moge3"] + m["da3"] + m["dp2"]]
        for s in settings:
            p = os.path.join(NPY, f"{n}__{s}.npy")
            if not os.path.exists(p):
                continue
            h = load_h(n, s)
            metrics[n][s] = evaluate(n, h, key)
            print(n, s, metrics[n][s], flush=True)
    # global run of the big maps, evaluated on the proto crop region (tile vs global)
    for full, crop, box in [("street", "street-crop", (0, 4480, 2160, 6640)), ("the-warehouse", "the-warehouse-crop", (2400, 2000, 4800, 4400))]:
        m = next(x for x in maps if x["name"] == full)
        for s in [x["name"] for x in m["moge3"] + m["da3"] + m["dp2"]]:
            p = os.path.join(NPY, f"{full}__{s}.npy")
            if not os.path.exists(p):
                continue
            z = np.load(p)[box[1]:box[3], box[0]:box[2]]
            h = height(z)
            r = evaluate(crop, h, HAND[crop])
            metrics.setdefault(crop + "@global", {})[s] = r
            print(crop + "@global", s, r, flush=True)
    json.dump(dict(metrics=metrics, timings=timings), open(os.path.join(W, "metrics.json"), "w"), indent=1)
