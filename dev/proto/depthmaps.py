# HAND-MADE depth maps for the prototype (no model, no API call): rectangles / circles / ramps drawn by eye over the four
# test maps. Bright = near (high). Drawn at 4x supersampling and box-reduced, so edges are anti-aliased like a clean map.
# Run: python -I depthmaps.py   -> <name>_src.png (colour, the region used) + <name>_depth16.png (16-bit) + <name>_depth_view.png
import os, sys
import numpy as np
from PIL import Image, ImageDraw

DATA = r"C:/Users/santa/AppData/Local/FoundryVTT/Data"
HERE = os.path.dirname(os.path.abspath(__file__))
SS = 4

# each map: source image, crop box in source px (None = whole), drawing scale (shapes are given in "design" px = crop px / k),
# ground level, shapes: ("r", x0, y0, x1, y1, h) | ("c", cx, cy, r, h) | ("dome", cx, cy, r, h0, h1) | ("ramp", x0, y0, x1, y1, hA, hB, axis)
MAPS = {
  # street (ZZ-ultra / "street", 4320x7680): crop 2160x2160 at (0, 4480); design coords = 1080 grid (x2)
  "street": dict(src="assets/qcjm17wx4u7c1.webp", crop=(0, 4480, 2160, 6640), k=2, ground=0.30, shapes=[
    ("r", 885, 0, 1080, 1080, 0.27),                  # road a little lower
    ("r", 860, 0, 885, 1080, 0.31),                   # kerb
    ("r", 0, 390, 180, 1080, 0.88),                   # big building, left
    ("r", 155, 405, 245, 510, 0.74), ("r", 155, 660, 245, 780, 0.74),   # AC units on its wall
    ("r", 0, 105, 240, 150, 0.70), ("r", 205, 0, 240, 150, 0.70),       # top-left walls
    ("r", 490, 0, 520, 150, 0.75), ("r", 495, 105, 690, 150, 0.75), ("r", 615, 105, 690, 375, 0.75), ("r", 395, 340, 650, 375, 0.75),
    ("r", 395, 345, 455, 590, 0.75), ("r", 395, 790, 455, 1050, 0.75),
    ("r", 395, 935, 675, 1055, 0.80),                 # block bottom centre
    ("ramp", 415, 525, 615, 790, 0.70, 0.31, "y"),    # stairs: high at the top
    ("r", 455, 875, 700, 915, 0.50), ("r", 690, 900, 735, 1080, 0.50),  # pipe
    ("c", 728, 220, 45, 0.60),                        # tank
    ("r", 140, 860, 195, 1005, 0.40), ("r", 275, 880, 390, 935, 0.40), ("r", 745, 860, 860, 925, 0.40), ("r", 385, 20, 490, 75, 0.42),
    ("r", 660, 760, 745, 860, 0.40),
    ("r", 0, 255, 100, 330, 0.55),                    # planter
    ("r", 1050, 230, 1080, 310, 0.6), ("r", 1050, 510, 1080, 590, 0.6), ("r", 1050, 790, 1080, 870, 0.6),
  ]),
  # The Warehouse (systems/invincible/.../the-clone-job.webp, 5102x6650): crop 2400x2400 at (2400, 2000); design = 1200 grid (x2)
  "warehouse": dict(src="systems/invincible/assets/maps/the-clone-job.webp", crop=(2400, 2000, 4800, 4400), k=2, ground=0.25, shapes=[
    ("r", 0, 640, 525, 1200, 0.55),                   # glass cylinder body
    ("dome", 135, 455, 395, 0.50, 0.92),              # tank cap
    ("r", 955, 150, 1140, 380, 0.42), ("r", 960, 400, 1155, 635, 0.42), ("r", 908, 655, 1095, 885, 0.42), ("r", 960, 905, 1148, 1135, 0.42),
    ("r", 1050, 0, 1150, 125, 0.52), ("r", 1050, 1165, 1150, 1200, 0.52),
    ("r", 600, 520, 645, 1160, 0.50),                 # pole
    ("r", 1168, 0, 1200, 1200, 0.85),                 # wall
  ]),
  # industrial yard (worlds/invincible/maps/industrial-yard.webp, 561x1000): whole image, design = image px
  "yard": dict(src="worlds/invincible/maps/industrial-yard.webp", crop=None, k=1, ground=0.20, shapes=[
    ("r", 0, 0, 160, 80, 0.70), ("r", 45, 150, 200, 285, 0.70), ("r", 355, 0, 455, 170, 0.75), ("r", 490, 80, 561, 355, 0.70),
    ("r", 0, 290, 190, 355, 0.45), ("r", 0, 405, 95, 555, 0.65), ("r", 430, 680, 561, 1000, 0.70), ("r", 0, 735, 50, 1000, 0.65),
    ("r", 105, 400, 165, 665, 0.36), ("r", 125, 775, 185, 1000, 0.40), ("r", 205, 780, 260, 1000, 0.40), ("r", 340, 495, 485, 555, 0.45),
    ("r", 400, 805, 430, 920, 0.35), ("r", 430, 565, 561, 630, 0.40), ("r", 205, 295, 250, 355, 0.36), ("r", 360, 278, 440, 312, 0.36),
    ("r", 385, 345, 445, 375, 0.32), ("r", 175, 0, 275, 70, 0.34), ("r", 50, 755, 95, 820, 0.32),
  ]),
  # interior warehouse (worlds/invincible/maps/warehouse-interior.webp, 736x1308): whole image
  "interior": dict(src="worlds/invincible/maps/warehouse-interior.webp", crop=None, k=1, ground=0.20, shapes=[
    ("r", 0, 0, 38, 1308, 0.90), ("r", 700, 0, 736, 1308, 0.90), ("r", 0, 0, 736, 38, 0.90),
    ("r", 38, 230, 155, 1090, 0.58),                  # mezzanine walkway: a real height step
    ("ramp", 148, 300, 215, 360, 0.58, 0.22, "x"), ("ramp", 148, 965, 215, 1020, 0.58, 0.22, "x"),   # its stairs
    ("ramp", 68, 175, 118, 230, 0.22, 0.58, "y"), ("ramp", 40, 1090, 80, 1200, 0.58, 0.22, "y"),
    ("r", 250, 410, 355, 510, 0.40), ("r", 410, 440, 535, 500, 0.42), ("r", 525, 320, 585, 440, 0.50), ("r", 530, 445, 590, 590, 0.50),
    ("r", 460, 380, 525, 440, 0.40), ("r", 485, 500, 530, 580, 0.40), ("r", 505, 595, 580, 640, 0.38),
    ("r", 405, 805, 535, 860, 0.42), ("r", 525, 700, 585, 840, 0.50), ("r", 535, 845, 590, 985, 0.50), ("r", 475, 860, 530, 985, 0.44),
    ("r", 440, 765, 530, 805, 0.38), ("r", 235, 785, 325, 870, 0.36),
    ("r", 645, 225, 710, 360, 0.50), ("r", 645, 390, 710, 485, 0.50), ("r", 645, 825, 710, 950, 0.50), ("r", 650, 1125, 715, 1240, 0.50),
    ("r", 525, 1210, 650, 1255, 0.40), ("r", 345, 45, 460, 110, 0.40), ("r", 495, 40, 615, 130, 0.46), ("r", 35, 275, 70, 345, 0.36),
    ("c", 255, 210, 22, 0.95), ("c", 505, 205, 22, 0.95), ("c", 258, 1110, 22, 0.95), ("c", 505, 1110, 22, 0.95),
  ]),
}


def build(name, m):
    im = Image.open(os.path.join(DATA, m["src"])).convert("RGB")
    if m["crop"]:
        im = im.crop(m["crop"])
    W, H = im.size
    s = SS * m["k"]
    D = np.full((H * SS, W * SS), m["ground"], np.float32)
    yy, xx = np.mgrid[0:H * SS, 0:W * SS].astype(np.float32)
    for sh in m["shapes"]:
        t = sh[0]
        if t == "r":
            _, x0, y0, x1, y1, h = sh
            D[int(y0 * s):int(y1 * s), int(x0 * s):int(x1 * s)] = h
        elif t == "c":
            _, cx, cy, r, h = sh
            D[(xx - cx * s) ** 2 + (yy - cy * s) ** 2 <= (r * s) ** 2] = h
        elif t == "dome":
            _, cx, cy, r, h0, h1 = sh
            rr = np.sqrt((xx - cx * s) ** 2 + (yy - cy * s) ** 2) / (r * s)
            inside = rr <= 1
            D[inside] = h0 + (h1 - h0) * np.sqrt(np.clip(1 - rr[inside] ** 2, 0, 1))
        elif t == "ramp":
            _, x0, y0, x1, y1, a, b, ax = sh
            X0, Y0, X1, Y1 = int(x0 * s), int(y0 * s), int(x1 * s), int(y1 * s)
            if ax == "y":
                g = np.linspace(a, b, Y1 - Y0)[:, None]
            else:
                g = np.linspace(a, b, X1 - X0)[None, :]
            D[Y0:Y1, X0:X1] = np.broadcast_to(g, (Y1 - Y0, X1 - X0))
    D = D.reshape(H, SS, W, SS).mean(axis=(1, 3))
    im.save(os.path.join(HERE, f"{name}_src.png"))
    Image.fromarray(np.round(D * 65535).astype(np.uint16)).save(os.path.join(HERE, f"{name}_depth16.png"))
    Image.fromarray(np.round(D * 255).astype(np.uint8)).save(os.path.join(HERE, f"{name}_depth_view.png"))
    print(name, W, H)


if __name__ == "__main__":
    for n in (sys.argv[1:] or MAPS):
        build(n, MAPS[n])
