# Prototype clips (CPU twin of the planned shader; frames rendered offline, then VP9). python -I video.py <clip> [...]
# Every panel = a screen viewport over the map: camera (cx, cy) in map px, zoom = screen px per map px.
# Drives (proposal §2):
#   camera  per-pixel perspective lean: off(p) = K * zoom * (p - cam)   (ground never moves; roofs lean away from the
#           view centre; lean grows towards the screen edge and when zooming in, like a real camera)
#   pointer uniform tilt towards the pointer (as ai-gen's tokens)
#   drift   uniform slow circular sway
#   none    the flat map
# Light: a point light at the pointer, LZ px above the ground, Lambert from the depth normals + cast shadows (16-step march
# towards the light through the height field). Heights: (depth - ground) * ZR px.
import os, sys, math, shutil, subprocess, json
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage as ndi
from multiprocessing import Pool

HERE = os.path.dirname(os.path.abspath(__file__))
VID = os.path.join(HERE, "..", "videos"); os.makedirs(VID, exist_ok=True)
TMP = os.path.join(os.environ.get("MPX_TMP", os.path.join(HERE, "_frames")))
FPS = 30

def down(a, f):
    if f == 1: return a
    H, W = a.shape[:2]; h, w = H // f, W // f
    return a[:h * f, :w * f].reshape(h, f, w, f, *a.shape[2:]).mean(axis=(1, 3))

class MapData:
    def __init__(self, name, depth_file, ground, f=1):
        self.img = np.asarray(Image.open(os.path.join(HERE, f"{name}_src.png")).convert("RGB"), np.float32) / 255
        D = np.asarray(Image.open(os.path.join(HERE, depth_file)), np.float32) / 65535
        self.H, self.W = D.shape
        self.ground, self.f = ground, f
        self.low = down(D, f).astype(np.float32)
        short = min(self.W, self.H)
        self.ZR = 0.13 * short                       # px of height for depth 1 (ai-gen LIGHT.relief)
        Dn = ndi.gaussian_filter(D, max(1.0, 0.004 * short))
        gy, gx = np.gradient(Dn * self.ZR)
        n = np.stack([-gx, -gy, np.ones_like(gx)], -1); n /= np.linalg.norm(n, axis=-1, keepdims=True)
        self.N = n.astype(np.float32)
    def Hs(self, y, x):
        f = self.f
        return ndi.map_coordinates(self.low, [(y + 0.5) / f - 0.5, (x + 0.5) / f - 0.5], order=1, mode="nearest")
    def rgb(self, y, x):
        return np.stack([ndi.map_coordinates(self.img[..., c], [y, x], order=1, mode="constant", cval=0.08) for c in range(3)], -1)
    def nrm(self, y, x):
        return np.stack([ndi.map_coordinates(self.N[..., c], [y, x], order=1, mode="nearest") for c in range(3)], -1)

def march(md, Y, X, oy, ox, focus, n):
    N = Y.size; hit = np.full(N, -1.0, np.float32); hprev = np.ones(N, np.float32); todo = np.arange(N)
    for i in range(n + 1):
        if not todo.size: break
        hh = 1 - i / n
        d = md.Hs(Y[todo] - oy[todo] * (hh - focus), X[todo] - ox[todo] * (hh - focus))
        ok = d >= hh; hit[todo[ok]] = hh; hprev[todo[~ok]] = hh; todo = todo[~ok]
    h = np.zeros(N, np.float32); h[hit >= 1] = 1
    sel = np.where((hit >= 0) & (hit < 1))[0]; lo, hi = hit[sel].copy(), hprev[sel].copy()
    for _ in range(6):
        m = 0.5 * (lo + hi)
        ok = md.Hs(Y[sel] - oy[sel] * (m - focus), X[sel] - ox[sel] * (m - focus)) >= m
        lo = np.where(ok, m, lo); hi = np.where(ok, hi, m)
    h[sel] = 0.5 * (lo + hi)
    return h

def panel(md, w, h, cam, zoom, drive, look=(0, 0), t=0.0, light=None, K=0.09, amp=0.045):
    """One viewport frame. look = pointer in panel coords (-1..1). light = (sx, sy) panel px or None."""
    sy, sx = np.mgrid[0:h, 0:w].astype(np.float32)
    X = cam[0] + (sx - w / 2) / zoom; Y = cam[1] + (sy - h / 2) / zoom
    X, Y = X.ravel(), Y.ravel()
    short = min(md.W, md.H)
    if drive == "camera":
        ox = K * zoom * (X - cam[0]); oy = K * zoom * (Y - cam[1])
        # cap: the lean at the screen corner never exceeds ~6 % of the screen's short side (in screen px)
        cap = 0.06 * min(w, h) / zoom
        m = np.hypot(ox, oy); s = np.minimum(1, cap / np.maximum(m, 1e-6)); ox *= s; oy *= s
    elif drive == "pointer":
        ox = np.full_like(X, amp * short * look[0]); oy = np.full_like(X, amp * short * look[1])
    elif drive == "drift":
        ox = np.full_like(X, amp * short * 0.7 * math.cos(t * 2 * math.pi / 6)); oy = np.full_like(X, amp * short * 0.7 * math.sin(t * 2 * math.pi / 6))
    else:
        ox = np.zeros_like(X); oy = np.zeros_like(X)
    focus = md.ground
    if drive == "none":
        hh = None; py, px = Y, X
    else:
        mx = float(np.max(np.hypot(ox, oy))) if ox.size else 0
        n = int(np.clip(math.ceil(mx / md.f / 1.5) + 6, 8, 64))
        hh = march(md, Y, X, oy, ox, focus, n)
        py, px = Y - oy * (hh - focus), X - ox * (hh - focus)
    c = md.rgb(py, px)
    if light is not None:
        lx = cam[0] + (light[0] - w / 2) / zoom; ly = cam[1] + (light[1] - h / 2) / zoom
        LZ = 0.30 * short
        z = (md.Hs(py, px) - focus) * md.ZR
        Lv = np.stack([lx - px, ly - py, LZ - z], -1); dist = np.linalg.norm(Lv, axis=-1); Lv /= dist[:, None]
        nr = md.nrm(py, px)
        lam = np.clip((nr * Lv).sum(-1), 0, 1)
        # shadow: 16 steps from the surface towards the light
        vis = np.ones_like(lam)
        for k in range(1, 17):
            tt = k / 17
            qx, qy, qz = px + (lx - px) * tt, py + (ly - py) * tt, z + (LZ - z) * tt
            occ = (md.Hs(qy, qx) - focus) * md.ZR > qz + 1.5
            vis = np.where(occ, np.minimum(vis, 0.25 + 0.75 * tt), vis)
        d2 = np.hypot(lx - px, ly - py)
        R = 0.45 * min(w, h) / zoom
        att = np.exp(-(d2 / R) ** 2)
        c = c * (0.5 + 1.15 * att[:, None] * (lam * vis)[:, None]) + np.array([1.0, 0.85, 0.6]) * 0.06 * att[:, None] * (lam * vis)[:, None]
    out = np.clip(c.reshape(h, w, 3), 0, 1)
    if light is not None:   # the cursor
        im = Image.fromarray((out * 255 + 0.5).astype(np.uint8)); d = ImageDraw.Draw(im)
        x0, y0 = light; d.polygon([(x0, y0), (x0, y0 + 16), (x0 + 4, y0 + 12), (x0 + 11, y0 + 12)], fill=(255, 255, 255), outline=(0, 0, 0))
        return im
    return Image.fromarray((out * 255 + 0.5).astype(np.uint8))

# ---------------------------------------------------------------- clips
_MD = {}
def md_get(key):
    if key not in _MD:
        name, dep, ground, f = key
        _MD[key] = MapData(name, dep, ground, f)
    return _MD[key]

def smooth(a, b, t):
    t = min(1, max(0, t)); t = t * t * (3 - 2 * t); return a + (b - a) * t

def path(keys, t):
    """keys = [(t, value tuple)], smoothstep between them."""
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if t <= t1: return tuple(smooth(a, b, (t - t0) / max(1e-6, t1 - t0)) for a, b in zip(v0, v1))
    return keys[-1][1]

def label(im, txt):
    d = ImageDraw.Draw(im)
    try: fnt = ImageFont.truetype("arial.ttf", 18)
    except Exception: fnt = ImageFont.load_default()
    d.rectangle([0, 0, d.textlength(txt, font=fnt) + 14, 26], fill=(0, 0, 0))
    d.text((7, 3), txt, fill=(255, 255, 255), font=fnt)
    return im

def grid(panels, cols):
    w, h = panels[0].size; rows = math.ceil(len(panels) / cols)
    S = Image.new("RGB", (cols * w + (cols - 1) * 4, rows * h + (rows - 1) * 4), (40, 40, 40))
    for i, p in enumerate(panels): S.paste(p, ((i % cols) * (w + 4), (i // cols) * (h + 4)))
    return S

def pointer_at(t, w, h):
    return (w / 2 + w * 0.36 * math.sin(t * 1.1), h / 2 + h * 0.34 * math.sin(t * 0.77 + 0.6))

CLIPS = {}
def clip(name, secs):
    def deco(fn): CLIPS[name] = (fn, secs); return fn
    return deco

def camkeys_for(md_key, secs):
    md = md_get(md_key); W, H = md.W, md.H
    return [(0, (W * 0.35, H * 0.25, 1.4)), (secs * 0.35, (W * 0.65, H * 0.5, 1.4)), (secs * 0.6, (W * 0.7, H * 0.52, 2.0)), (secs * 0.85, (W * 0.4, H * 0.75, 1.2)), (secs, (W * 0.4, H * 0.75, 1.2))]

def modes_grid(md_key, t, secs, w=480, h=480, lbl=""):
    md = md_get(md_key)
    cx, cy, z = path(camkeys_for(md_key, secs), t)
    p = pointer_at(t, w, h); look = ((p[0] - w / 2) / (w / 2), (p[1] - h / 2) / (h / 2))
    P = [label(panel(md, w, h, (cx, cy), z, "camera"), "kamera (pan/zoom)"),
         label(panel(md, w, h, (cx, cy), z, "pointer", look=look), "kursor (przechyl)"),
         label(panel(md, w, h, (cx, cy), z, "drift", t=t), "dryf (powolny)"),
         label(panel(md, w, h, (cx, cy), z, "none"), "bez paralaksy")]
    # pointer marker on the pointer panel
    d = ImageDraw.Draw(P[1]); d.ellipse([w * 0 + p[0] - 5, p[1] - 5, p[0] + 5, p[1] + 5], outline=(255, 255, 0), width=2)
    return grid(P, 2)

YARD = ("yard", "yard_real16.png", 0.332, 1)
INTR = ("interior", "interior_real16.png", 0.223, 1)

@clip("yard_modes", 9)
def _(t): return modes_grid(YARD, t, 9)
@clip("interior_modes", 9)
def _(t): return modes_grid(INTR, t, 9)

def light_grid(md_key, t, secs, w=480, h=600):
    md = md_get(md_key)
    cx, cy, z = path(camkeys_for(md_key, secs), t)
    p = pointer_at(t, w, h)
    return grid([label(panel(md, w, h, (cx, cy), z, "none", light=p), "światło z kursora"),
                 label(panel(md, w, h, (cx, cy), z, "camera", light=p), "światło + kamera"),
                 label(panel(md, w, h, (cx, cy), z, "none"), "płasko (bez niczego)")], 3)

@clip("yard_cursor_light", 9)
def _(t): return light_grid(YARD, t, 9)
@clip("interior_cursor_light", 9)
def _(t): return light_grid(INTR, t, 9)

def res_grid(name, dep, ground, t, secs, w=560, h=560, fs=(1, 4), keys=None):
    a = md_get((name, dep, ground, fs[0])); b = md_get((name, dep, ground, fs[1]))
    cx, cy, z = path(keys or camkeys_for((name, dep, ground, fs[0]), secs), t)
    lab = lambda f: "głębia pełna" if f == 1 else f"głębia 1/{f} boku"
    return grid([label(panel(a, w, h, (cx, cy), z, "camera", K=0.15), lab(fs[0])), label(panel(b, w, h, (cx, cy), z, "camera", K=0.15), lab(fs[1]))], 2)

@clip("street_res_full_vs_quarter", 8)
def _(t):
    W = 2160
    keys = [(0, (700, 500, 1.0)), (3, (1100, 1100, 1.0)), (5.5, (500, 700, 2.0)), (8, (800, 1500, 1.6))]
    return res_grid("street", "street_depth16.png", 0.30, t, 8, keys=keys)
@clip("interior_res_full_vs_quarter", 8)
def _(t): return res_grid("interior", "interior_real16.png", 0.223, t, 8)
@clip("warehouse_res_full_vs_eighth", 8)
def _(t):
    keys = [(0, (700, 700, 1.0)), (4, (1500, 1300, 1.3)), (8, (1000, 1700, 0.9))]
    return res_grid("warehouse", "warehouse_depth16.png", 0.25, t, 8, fs=(1, 8), keys=keys)

@clip("interior_raw_vs_soft_depth", 8)
def _(t):
    a = md_get(INTR); b = md_get(("interior", "interior_realsoft16.png", 0.223, 1))
    w, h = 480, 600
    cx, cy, z = path(camkeys_for(INTR, 8), t); p = pointer_at(t, w, h)
    return grid([label(panel(a, w, h, (cx, cy), z, "camera", light=p), "głębia surowa (z generatora)"),
                 label(panel(b, w, h, (cx, cy), z, "camera", light=p), "głębia po łagodnym czyszczeniu")], 2)

def _frame(args):
    name, i = args
    fn, secs = CLIPS[name]
    im = fn(i / FPS)
    im.save(os.path.join(TMP, name, f"{i:05d}.png"))
    return i

def make(name, workers=16):
    fn, secs = CLIPS[name]
    d = os.path.join(TMP, name); shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
    n = int(secs * FPS)
    with Pool(workers) as pool:
        for _ in pool.imap_unordered(_frame, [(name, i) for i in range(n)], chunksize=2): pass
    out = os.path.join(VID, f"{name}.webm")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(d, "%05d.png"),
                    "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "30", "-row-mt", "1", "-pix_fmt", "yuv420p", out], check=True)
    # keep a contact strip (4 frames) for the proposal, drop the frames
    fr = sorted(os.listdir(d)); pick = [fr[int(k * (len(fr) - 1) / 3)] for k in range(4)]
    ims = [Image.open(os.path.join(d, p)) for p in pick]
    sc = 0.5; ims = [im.resize((int(im.width * sc), int(im.height * sc))) for im in ims]
    strip = Image.new("RGB", (sum(i.width for i in ims) + 12, ims[0].height), (30, 30, 30)); x = 0
    for im in ims: strip.paste(im, (x, 0)); x += im.width + 4
    strip.save(os.path.join(VID, f"{name}_strip.jpg"), quality=85)
    shutil.rmtree(d, ignore_errors=True)
    print(name, os.path.getsize(out) // 1024, "KB", flush=True)

if __name__ == "__main__":
    for nm in sys.argv[1:] or CLIPS:
        make(nm)
