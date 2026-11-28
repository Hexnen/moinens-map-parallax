# Experiment 1: depth resolution vs the map (stills + numbers). python -I exp_res.py [map ...]
# Writes out/<map>_<variant>.png (whole frame, street/warehouse at half size), res_metrics.json, and the side-by-side sheets.
import os, sys, json, time
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from render import render, edge_band
from depthmaps import MAPS

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out"); os.makedirs(OUT, exist_ok=True)
LEAN = 0.025            # depth 1 vs 0 shift = 2.5 % of the region's short side (a strong lean, to make faults visible)
DIR = np.array([0.6, 0.8])   # (dy, dx): roofs lean down-right (the view's centre is up-left of them)

def load(name):
    img = np.asarray(Image.open(os.path.join(HERE, f"{name}_src.png")).convert("RGB"), np.float32) / 255
    D = np.asarray(Image.open(os.path.join(HERE, f"{name}_depth16.png")), np.float32) / 65535
    return img, D

def run(name, variants):
    img, D = load(name)
    H, W = D.shape
    off = tuple(DIR * LEAN * min(H, W))
    focus = MAPS[name]["ground"]
    band = edge_band(D, off)
    res = {"size": [W, H], "off_px": [round(off[0], 1), round(off[1], 1)], "focus": focus, "band_px": int(band.sum()), "variants": {}}
    ref = None
    for mode, f in variants:
        key = mode if mode == "full" else f"{mode}{f}"
        t0 = time.time()
        fr, n = render(img, D, focus, off, mode, f)
        dt = time.time() - t0
        if ref is None: ref = fr
        err = np.abs(fr - ref).sum(-1) * 255 / 3
        res["variants"][key] = {"steps": n, "mae_band": round(float(err[band].mean()), 2), "p95_band": round(float(np.percentile(err[band], 95)), 1),
                                "bad_px_gt20": int((err > 20).sum()), "cpu_s": round(dt, 1)}
        Image.fromarray(np.clip(fr * 255 + 0.5, 0, 255).astype(np.uint8)).save(os.path.join(OUT, f"{name}_{key}.png"))
        print(name, key, res["variants"][key], flush=True)
    flat = img
    Image.fromarray(np.clip(flat * 255 + 0.5, 0, 255).astype(np.uint8)).save(os.path.join(OUT, f"{name}_flat.png"))
    return res

if __name__ == "__main__":
    names = sys.argv[1:] or ["yard", "interior", "street", "warehouse"]
    path = os.path.join(HERE, "res_metrics.json")
    allr = json.load(open(path)) if os.path.exists(path) else {}
    for nm in names:
        V = [("full", 1)] + [(m, f) for f in (2, 4, 8) for m in ("bil", "guided", "jbu")]
        allr[nm] = run(nm, V)
        json.dump(allr, open(path, "w"), indent=1)
