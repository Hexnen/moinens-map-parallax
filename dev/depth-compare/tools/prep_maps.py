# Writes the source PNGs (full maps + the two prototype crops) and maps.json with the run settings.
#   python -I prep_maps.py <work_dir>
import sys, os, json
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
W = sys.argv[1]
D = r"C:\Users\santa\AppData\Local\FoundryVTT\Data"
srcs = {
    "industrial-yard": ("worlds/invincible/maps/industrial-yard.webp", None),
    "warehouse-interior": ("worlds/invincible/maps/warehouse-interior.webp", None),
    "street": ("assets/qcjm17wx4u7c1.webp", None),                     # scene "street"
    "street-crop": ("assets/qcjm17wx4u7c1.webp", (0, 4480, 2160, 6640)),   # proto crop (2160 px tile)
    "the-warehouse": ("systems/invincible/assets/maps/the-clone-job.webp", None),   # scene "The Warehouse"
    "the-warehouse-crop": ("systems/invincible/assets/maps/the-clone-job.webp", (2400, 2000, 4800, 4400)),
}
maps = []
for n, (p, c) in srcs.items():
    im = Image.open(os.path.join(D, p)).convert("RGB")
    if c:
        im = im.crop(c)
    out = os.path.join(W, n + ".png")
    im.save(out)
    big = im.size[0] * im.size[1] > 6e6
    small = max(im.size) <= 1400
    m = dict(name=n, src=out,
             moge3=[dict(name="moge3_l9", level=9, refine=3), dict(name="moge3_l9_r0", level=9, refine=0),
                    dict(name="moge3_l9_fov10", level=9, refine=3, fov=10.0)],
             da3=[dict(name=f"da3_{r}", res=r) for r in ([504, 1008, 1512] if small else [1008, 2016, 2520])],
             dp2=([dict(name="dp2h_x1", scale=1.0), dict(name="dp2h_x2", scale=2.0)] if small else
                  [dict(name="dp2h_x025", scale=0.25), dict(name="dp2h_x05", scale=0.5)] if big else
                  [dict(name="dp2h_x1", scale=1.0), dict(name="dp2h_x05", scale=0.5)]))
    maps.append(m)
    print(n, im.size)
json.dump(maps, open(os.path.join(W, "maps.json"), "w"), indent=1)

# Tiling test on the big "street" map: 2 x 4 tiles of 2400 px with 480 px overlap, one default setting per model.
im = Image.open(os.path.join(D, srcs["street"][0])).convert("RGB")
TS, xs, ys = 2400, [0, 1920], [0, 1760, 3520, 5280]
tiles = []
for r, y in enumerate(ys):
    for c, x in enumerate(xs):
        n = f"street-tile-r{r}c{c}"
        out = os.path.join(W, n + ".png")
        im.crop((x, y, x + TS, y + TS)).save(out)
        tiles.append(dict(name=n, src=out, box=[x, y, x + TS, y + TS],
                          moge3=[dict(name="moge3_l9", level=9, refine=3)],
                          da3=[dict(name="da3_2394", res=2394)],
                          dp2=[dict(name="dp2h_x05", scale=0.5)]))
json.dump(tiles, open(os.path.join(W, "tiles.json"), "w"), indent=1)
print("tiles", len(tiles))
