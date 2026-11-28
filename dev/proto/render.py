# CPU twin of ai-gen's parallax shader (parallax-gl.mjs FS / token-core TOKEN_FS): ray search from the near plane down
# (stepsFor: one step per ~1.5 depth texels of travel, 8..64) + 6 bisections, colour read at the hit. No hole fill, no light
# (same for every variant, so the comparison is about the depth map only). Focus = the map's ground level: ground pixels
# never move, which is what keeps tokens / walls / grid aligned (proposal §3).
#
# Depth variants (the owner's question "can the depth map be smaller than the map?"):
#   full        depth at the map's resolution (reference)
#   bil:f       depth at 1/f of the map's side, bilinear in the shader (what a plain low-res texture gives)
#   guided:f    1/f depth upsampled ONCE at bake time with a guided filter on the map's luminance (He et al.; ai-gen post.mjs
#               does this for portraits) -> stored at full res: an upper bound of what bake-time edge-aware upsampling buys
#   jbu:f       1/f depth in the shader, bilinear during the ray search, then ONE joint-bilateral correction at the hit:
#               the 2x2 depth texels weighted by how close the map colour there (1/f colour = the map's mip) is to the colour at
#               the hit; the hit moves once (fixed-point step). Cost in a shader: ~4 extra depth + 4 mip fetches per pixel.
import numpy as np
from scipy import ndimage as ndi

def lum(img):
    return img[..., 0] * 0.299 + img[..., 1] * 0.587 + img[..., 2] * 0.114

def down(a, f):
    if f == 1: return a
    H, W = a.shape[:2]
    h, w = H // f, W // f
    a = a[:h * f, :w * f]
    return a.reshape(h, f, w, f, *a.shape[2:]).mean(axis=(1, 3))

def box(a, r):
    return ndi.uniform_filter(a, size=2 * r + 1, mode="nearest")

def guided(p, I, r, eps):
    mI, mp = box(I, r), box(p, r)
    cov = box(I * p, r) - mI * mp
    var = box(I * I, r) - mI * mI
    a = cov / (var + eps); b = mp - a * mI
    return box(a, r) * I + box(b, r)

def upsample_bilinear(low, f, H, W):
    ys = (np.arange(H) + 0.5) / f - 0.5
    xs = (np.arange(W) + 0.5) / f - 0.5
    Y, X = np.meshgrid(ys, xs, indexing="ij")
    return ndi.map_coordinates(low, [Y, X], order=1, mode="nearest").astype(np.float32)

class Sampler:
    """Depth lookups in FULL-res pixel coordinates, from a grid at 1/f."""
    def __init__(self, grid, f):
        self.g, self.f = grid.astype(np.float32), f
    def __call__(self, y, x):
        f = self.f
        return ndi.map_coordinates(self.g, [(y + 0.5) / f - 0.5, (x + 0.5) / f - 0.5], order=1, mode="nearest")

def sample_rgb(img, y, x):
    return np.stack([ndi.map_coordinates(img[..., c], [y, x], order=1, mode="nearest") for c in range(3)], -1)

def steps_for(off_px, f):
    travel = np.hypot(*off_px) / f
    return int(np.clip(np.ceil(travel / 1.5) + 6, 8, 64))

def march(H, Ys, Xs, off, focus, n):
    """Ray search (parallax-gl FS) for every pixel: returns h at the hit."""
    oy, ox = off
    N = Ys.size
    hit = np.full(N, -1.0, np.float32)
    hprev = np.ones(N, np.float32)
    todo = np.arange(N)
    for i in range(n + 1):
        if not todo.size: break
        hh = 1 - i / n
        d = H(Ys[todo] - oy * (hh - focus), Xs[todo] - ox * (hh - focus))
        ok = d >= hh
        hit[todo[ok]] = hh
        hprev[todo[~ok]] = hh
        todo = todo[~ok]
    h = np.zeros(N, np.float32)
    one = hit >= 1
    h[one] = 1
    sel = np.where((hit >= 0) & ~one)[0]
    lo, hi = hit[sel].copy(), hprev[sel].copy()
    for _ in range(6):
        m = 0.5 * (lo + hi)
        ok = H(Ys[sel] - oy * (m - focus), Xs[sel] - ox * (m - focus)) >= m
        lo = np.where(ok, m, lo); hi = np.where(ok, hi, m)
    h[sel] = 0.5 * (lo + hi)
    return h

def render(img, D, focus, off, mode="full", f=1, sigma=0.08):
    """img HxWx3 float 0..1, D HxW 0..1 (1 = near). off = (dy, dx) px between depth 1 and 0. Returns the frame."""
    Hh, Ww = D.shape
    Ys, Xs = np.mgrid[0:Hh, 0:Ww]
    Ys = Ys.ravel().astype(np.float32); Xs = Xs.ravel().astype(np.float32)
    if mode == "full":
        S = Sampler(D, 1); n = steps_for(off, 1)
    elif mode == "bil" or mode == "jbu":
        S = Sampler(down(D, f), f); n = steps_for(off, f)
    elif mode == "guided":
        low = down(D, f)
        up = upsample_bilinear(low, f, Hh, Ww)
        r = int(min(8, max(2, round(f * 2))))
        S = Sampler(np.clip(guided(up, lum(img).astype(np.float32), r, 1e-3), 0, 1), 1); n = steps_for(off, f)
    h = march(S, Ys, Xs, off, focus, n)
    sy, sx = Ys - off[0] * (h - focus), Xs - off[1] * (h - focus)
    if mode == "jbu":
        low = down(D, f); cl = down(img, f)
        c0 = sample_rgb(img, sy, sx)
        u, v = (sy + 0.5) / f - 0.5, (sx + 0.5) / f - 0.5
        u0, v0 = np.floor(u), np.floor(v)
        fu, fv = u - u0, v - v0
        num = np.zeros_like(u); den = np.zeros_like(u)
        lh, lw = low.shape
        for du in (0, 1):
            for dv in (0, 1):
                iu = np.clip(u0 + du, 0, lh - 1).astype(int); iv = np.clip(v0 + dv, 0, lw - 1).astype(int)
                wb = (fu if du else 1 - fu) * (fv if dv else 1 - fv)
                dc = cl[iu, iv] - c0
                wc = np.exp(-(dc * dc).sum(-1) / (2 * sigma * sigma))
                w = wb * wc + 1e-6 * wb
                num += w * low[iu, iv]; den += w
        h2 = num / np.maximum(den, 1e-9)
        sy, sx = Ys - off[0] * (h2 - focus), Xs - off[1] * (h2 - focus)
    out = sample_rgb(img, sy, sx)
    return out.reshape(Hh, Ww, 3), n

def edge_band(D, off):
    g = np.hypot(*np.gradient(D))
    e = g > 0.01
    r = int(np.ceil(np.hypot(*off) * 0.8)) + 2
    return ndi.binary_dilation(e, iterations=r)
