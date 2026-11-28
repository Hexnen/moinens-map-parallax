# Side-by-side sheet of crops: python -I sheet.py <map> <x> <y> <w> <h> <zoom> <out.png> <variant> [variant ...]
# (crop in the region's px; "flat" = the map unmoved). Labels on top.
import os, sys
from PIL import Image, ImageDraw
HERE = os.path.dirname(os.path.abspath(__file__))
name, x, y, w, h, z, outp = sys.argv[1], *map(int, sys.argv[2:7]), sys.argv[7]
vs = sys.argv[8:]
tiles = []
for v in vs:
    im = Image.open(os.path.join(HERE, "out", f"{name}_{v}.png")).crop((x, y, x + w, y + h)).resize((w * z, h * z), Image.NEAREST)
    t = Image.new("RGB", (w * z, h * z + 22), (20, 20, 20)); t.paste(im, (0, 22))
    ImageDraw.Draw(t).text((6, 4), v, fill=(255, 255, 255))
    tiles.append(t)
W = sum(t.width for t in tiles) + 4 * (len(tiles) - 1)
S = Image.new("RGB", (W, tiles[0].height), (60, 60, 60)); xx = 0
for t in tiles: S.paste(t, (xx, 0)); xx += t.width + 4
S.save(os.path.join(HERE, outp))
