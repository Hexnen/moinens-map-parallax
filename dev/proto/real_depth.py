# The owner's two REAL depth maps (generated, "clay render" look): alignment with the colour map, height order per object
# class (labels = the hand-made shapes of depthmaps.py, drawn in the same image px), shading spread on flat surfaces, and two
# cleanups. python -I real_depth.py  ->  real_metrics.json, <map>_realraw16.png / <map>_realclean16.png (at colour-map size)
import os, sys, json
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from depthmaps import MAPS

HERE = os.path.dirname(os.path.abspath(__file__))
M = "C:/Users/santa/AppData/Local/FoundryVTT/Data/worlds/invincible/maps/"
FILES = {"yard": "industrial-yard", "interior": "warehouse-interior"}

def lumf(a): return a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114

def gradmag(a):
    a = ndi.gaussian_filter(a, 1.0)
    return np.hypot(ndi.sobel(a, 0), ndi.sobel(a, 1))

def ncc(a, b):
    a = a - a.mean(); b = b - b.mean()
    return float((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum()))

def align(col, dep_img):
    """Best scale (about the centre) + shift of the depth over the colour map, by edge correlation."""
    W, H = col.size
    gc = gradmag(lumf(np.asarray(col, np.float32) / 255))
    best = None
    for s in np.linspace(0.97, 1.03, 13):
        d = dep_img.resize((max(1, round(W * s)), max(1, round(H * s))), Image.BICUBIC)
        dd = np.asarray(d.convert("L"), np.float32) / 255
        # place it centred on the colour frame
        canvas = np.zeros((H, W), np.float32)
        ox, oy = (W - d.width) // 2, (H - d.height) // 2
        xs0, ys0 = max(0, ox), max(0, oy)
        xs1, ys1 = min(W, ox + d.width), min(H, oy + d.height)
        canvas[ys0:ys1, xs0:xs1] = dd[ys0 - oy:ys1 - oy, xs0 - ox:xs1 - ox]
        gd = gradmag(canvas)
        for dy in range(-6, 7):
            for dx in range(-6, 7):
                sh = np.roll(np.roll(gd, dy, 0), dx, 1)[10:-10, 10:-10]
                v = ncc(gc[10:-10, 10:-10], sh)
                if best is None or v > best[0]: best = (v, round(float(s), 3), dy, dx)
    d0 = np.asarray(dep_img.resize((W, H), Image.BICUBIC).convert("L"), np.float32) / 255
    v0 = ncc(gc[10:-10, 10:-10], gradmag(d0)[10:-10, 10:-10])
    return {"ncc_plain_resize": round(v0, 3), "best": {"ncc": round(best[0], 3), "scale": best[1], "dy": best[2], "dx": best[3]}}

def labels(name, H, W):
    m = MAPS[name]
    lab = np.zeros((H, W), np.int32); info = {0: ("ground", m["ground"])}
    k = 1
    for sh in m["shapes"]:
        if sh[0] == "r":
            _, x0, y0, x1, y1, h = sh
            lab[int(y0):int(y1), int(x0):int(x1)] = k
        elif sh[0] == "c":
            _, cx, cy, r, h = sh
            yy, xx = np.mgrid[0:H, 0:W]
            lab[(xx - cx) ** 2 + (yy - cy) ** 2 <= r * r] = k
        else:
            k += 1; continue
        info[k] = (sh[0], h); k += 1
    # shrink every label by 3 px (edge slop of the hand-drawn shapes)
    core = np.zeros_like(lab)
    for i in np.unique(lab):
        core[ndi.binary_erosion(lab == i, iterations=3)] = i
    return core, info

def order_report(D, core, info):
    rows = []
    for i, (kind, h) in info.items():
        v = D[core == i]
        if v.size < 30: continue
        rows.append({"id": int(i), "kind": kind, "hand_h": h, "med": round(float(np.median(v)), 3),
                     "p10": round(float(np.percentile(v, 10)), 3), "p90": round(float(np.percentile(v, 90)), 3), "n": int(v.size)})
    hs = np.array([r["hand_h"] for r in rows]); md = np.array([r["med"] for r in rows])
    # rank agreement (Spearman) between the hand-made heights and the map's medians
    from scipy.stats import spearmanr
    rho = spearmanr(hs, md).correlation
    g = [r for r in rows if r["id"] == 0][0]
    above = [r for r in rows if r["id"] != 0]
    return {"spearman_vs_hand": round(float(rho), 3), "ground": g,
            "objects_below_ground_med": sum(1 for r in above if r["med"] <= g["med"]),
            "objects": len(above),
            "mean_spread_p90_p10_objects": round(float(np.mean([r["p90"] - r["p10"] for r in above])), 3),
            "rows": rows}

def clean(D, short):
    """Cleanup A (automatic, no labels): (1) floor flatten: the ground level = the histogram mode; everything within +-0.06 of
    it -> the mode (floor cracks, debris, light patches painted on the floor); (2) plateau fill: grey closing with a disc of
    1.2 % of the short side (a dark roof interior inside its bright rim, corrugation grooves) ; (3) a light median (3 px)."""
    hist, edges = np.histogram(D, bins=128, range=(0, 1))
    mode = (edges[np.argmax(hist)] + edges[np.argmax(hist) + 1]) / 2
    out = D.copy()
    near = np.abs(out - mode) < 0.06
    out[near] = mode
    r = max(2, int(round(short * 0.012)))
    yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
    disc = (xx * xx + yy * yy) <= r * r
    out = ndi.grey_closing(out, footprint=disc)
    out = ndi.median_filter(out, 3)
    return out, float(mode)

if __name__ == "__main__":
    res = {}
    for name, f in FILES.items():
        col = Image.open(M + f + ".webp").convert("RGB")
        dimg = Image.open(M + f + "_depth.webp")
        W, H = col.size
        r = {"colour": [W, H], "depth": list(dimg.size), "align": align(col, dimg)}
        D = np.asarray(dimg.resize((W, H), Image.LANCZOS).convert("L"), np.float32) / 255
        core, info = labels(name, H, W)
        r["raw"] = order_report(D, core, info)
        C, mode = clean(D, min(W, H))
        r["clean_mode"] = round(mode, 3)
        r["clean"] = order_report(C, core, info)
        Image.fromarray(np.round(D * 65535).astype(np.uint16)).save(os.path.join(HERE, f"{name}_realraw16.png"))
        Image.fromarray(np.round(C * 65535).astype(np.uint16)).save(os.path.join(HERE, f"{name}_realclean16.png"))
        sm = lambda a: Image.fromarray(np.round(a * 255).astype(np.uint8)).resize((360, round(360 * H / W)))
        s = Image.new("L", (724, round(360 * H / W))); s.paste(sm(D), (0, 0)); s.paste(sm(C), (364, 0)); s.save(os.path.join(HERE, "out", f"{name}_real_raw_vs_clean.png"))
        res[name] = r
        print(name, json.dumps({k: v for k, v in r.items() if k not in ("raw", "clean")}), "raw", {k: v for k, v in r["raw"].items() if k != "rows"}, "clean", {k: v for k, v in r["clean"].items() if k != "rows"}, flush=True)
    json.dump(res, open(os.path.join(HERE, "real_metrics.json"), "w"), indent=1)
