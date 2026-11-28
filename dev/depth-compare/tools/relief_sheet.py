# Hillshade of each height map (light from top-left) - shows terracing, edge quality and floor tilt that a grey depth map hides.
#   python -I relief_sheet.py <work_dir> <depth_compare_dir> <map> <setting>...
import sys, os, numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage as ndi
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from analyze import height
W, OUT, name, sets = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:]
font = ImageFont.truetype("arialbd.ttf", 26)
src = Image.open(os.path.join(W, name + ".png")).convert("RGB")
Ht = min(src.height, 1300); scale = Ht / src.height
def lab(im, t):
    c = Image.new("RGB", (im.width, im.height + 40), (24, 24, 24)); c.paste(im.convert("RGB"), (0, 40)); ImageDraw.Draw(c).text((6, 6), t, fill=(240, 240, 240), font=font); return c
ps = [lab(src.resize((round(src.width * scale), Ht), Image.LANCZOS), "image")]
for s in sets:
    h = height(np.load(os.path.join(W, "npy", f"{name}__{s}.npy")))
    k = 40.0 * max(h.shape) / 1000          # exaggeration
    gy, gx = np.gradient(h * k)
    nx, ny, nz = -gx, -gy, np.ones_like(h); n = np.sqrt(nx * nx + ny * ny + nz * nz)
    L = np.array([-0.5, -0.5, 0.7]); L /= np.linalg.norm(L)
    sh = np.clip((nx * L[0] + ny * L[1] + nz * L[2]) / n, 0, 1)
    im = Image.fromarray(np.round(sh * 255).astype(np.uint8)).resize((round(h.shape[1] * scale), Ht), Image.LANCZOS)
    ps.append(lab(im, s))
sheet = Image.new("RGB", (sum(p.width for p in ps) + 8 * (len(ps) - 1), Ht + 40), (24, 24, 24)); x = 0
for p in ps: sheet.paste(p, (x, 0)); x += p.width + 8
sheet.save(os.path.join(OUT, name, "sheet_relief.png"))
