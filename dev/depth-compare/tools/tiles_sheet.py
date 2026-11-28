# street: global vs tiled (8 tiles fitted to global) per model.  python -I tiles_sheet.py <work_dir> <depth_compare_dir>
import sys, os
from PIL import Image, ImageDraw, ImageFont
Image.MAX_IMAGE_PIXELS = None
W, OUT = sys.argv[1], sys.argv[2]; F = os.path.join(OUT, "street"); Ht = 1400
font = ImageFont.truetype("arialbd.ttf", 26)
def panel(p, label):
    im = Image.open(p).convert("RGB"); w = round(im.width * Ht / im.height); im = im.resize((w, Ht), Image.LANCZOS)
    c = Image.new("RGB", (w, Ht + 40), (24, 24, 24)); c.paste(im, (0, 40)); ImageDraw.Draw(c).text((6, 6), label, fill=(240, 240, 240), font=font); return c
ps = [panel(os.path.join(W, "street.png"), "image")]
for k, n in [("moge3", "MoGe-3"), ("da3", "DA3"), ("dp2", "DP2 H+")]:
    ps += [panel(os.path.join(F, f"{k}_preview.png"), f"{n} global"), panel(os.path.join(F, f"{k}_tiled_preview.png"), f"{n} 8 tiles")]
s = Image.new("RGB", (sum(p.width for p in ps) + 8 * (len(ps) - 1), Ht + 40), (24, 24, 24)); x = 0
for p in ps: s.paste(p, (x, 0)); x += p.width + 8
s.save(os.path.join(F, "sheet_tiling.png"))
