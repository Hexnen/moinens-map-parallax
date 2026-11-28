# Writes <map>/<model>.png (16-bit height, bright = high) + <model>_preview.png and <map>/sheet.png.
#   python -I make_outputs.py <work_dir> <depth_compare_dir> <best.json>   best.json: {"moge3": "moge3_l9", "da3": {...per map or str}, "dp2": ...}
import sys, os, json
import numpy as np
from PIL import Image, ImageDraw, ImageFont
Image.MAX_IMAGE_PIXELS = None
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from analyze import height, load16, REF, save_pair

W, OUT, BEST = sys.argv[1], sys.argv[2], json.load(open(sys.argv[3]))
NPY = os.path.join(W, "npy")
MODELS = [("moge3", "MoGe-3 ViT-L"), ("da3", "DA3 Mono-Large"), ("dp2", "Depth Pro 2 H+")]
try:
    FONT = ImageFont.truetype("arialbd.ttf", 30)
except OSError:
    FONT = ImageFont.load_default()

def pick(model, name):
    b = BEST[model]
    return b.get(name, b["default"]) if isinstance(b, dict) else b

def panel(img, label, Ht):
    w = round(img.width * Ht / img.height)
    img = img.convert("RGB").resize((w, Ht), Image.LANCZOS)
    canvas = Image.new("RGB", (w, Ht + 44), (24, 24, 24))
    canvas.paste(img, (0, 44))
    ImageDraw.Draw(canvas).text((8, 6), label, fill=(240, 240, 240), font=FONT)
    return canvas

def sheet(name, panels, path):
    gap = 8
    Wt = sum(p.width for p in panels) + gap * (len(panels) - 1)
    s = Image.new("RGB", (Wt, panels[0].height), (24, 24, 24)); x = 0
    for p in panels:
        s.paste(p, (x, 0)); x += p.width + gap
    s.save(path)

for name in BEST["maps"]:
    src = Image.open(os.path.join(W, name + ".png"))
    folder = os.path.join(OUT, name)
    Ht = min(src.height, 1400)
    panels = [panel(src, "image", Ht)]
    if name in REF:
        panels.append(panel(Image.fromarray(np.round(load16(REF[name]) * 255).astype(np.uint8)), "owner ref (aligned)", Ht))
    for key, label in MODELS:
        s = pick(key, name)
        p = os.path.join(NPY, f"{name}__{s}.npy")
        if not os.path.exists(p):
            continue
        h = height(np.load(p))
        save_pair(h, folder, key)
        panels.append(panel(Image.fromarray(np.round(h * 255).astype(np.uint8)), f"{label} [{s}]", Ht))
    sheet(name, panels, os.path.join(folder, "sheet.png"))
    print("sheet", name)
