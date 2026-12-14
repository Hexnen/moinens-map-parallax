# python dev/viewpoint-video.py <VP_DIR> <out.webm>: the two screencasts of dev/viewpoint-lane.mjs side by side (GM | player) on
# one time line, the GM's mouse drawn in (a screencast has none), the step's caption above and, below, the same small piece of each
# screen magnified 3 x (the lean is a few px to a few tens of px by design). Needs Pillow and ffmpeg.
import bisect, json, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

src, out = sys.argv[1], sys.argv[2]
data = json.load(open(f"{src}/frames.json", encoding="utf-8"))
FPS, PW, PH, HEAD = 30, 960, 600, 56
CLOSE = (0, 290, 320, 430)   # the magnified piece, px of the 1280 x 800 screen
ZH = (CLOSE[3] - CLOSE[1]) * PW // (CLOSE[2] - CLOSE[0])
frames = data["frames"]
times = {k: [f["t"] for f in v] for k, v in frames.items()}
pointer = data["pointer"]
ptimes = [p["t"] for p in pointer]
captions = data["captions"]
start = captions[0]["t"]
end = max(times["gm"][-1], times["pl"][-1])
font = ImageFont.truetype("arialbd.ttf", 22)
small = ImageFont.truetype("arialbd.ttf", 16)
cache = {}


def frame(k, t):
    """(the screen scaled to the panel, the magnified piece) of client k at time t."""
    i = max(0, bisect.bisect_right(times[k], t) - 1)
    name = frames[k][i]["f"]
    if cache.get(k, (None,))[0] != name:
        full = Image.open(f"{src}/frames/{k}/{name}").convert("RGB")
        cache[k] = (name, full.resize((PW, PH), Image.LANCZOS), full.crop(CLOSE).resize((PW, ZH), Image.LANCZOS))
    return cache[k][1:]


enc = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{PW * 2 + 8}x{PH + HEAD + ZH + 30}",
                        "-r", str(FPS), "-i", "-", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "30", "-row-mt", "1", "-pix_fmt", "yuv420p", out],
                       stdin=subprocess.PIPE)
for n in range(int((end - start) * FPS) + 1):
    t = start + n / FPS
    canvas = Image.new("RGB", (PW * 2 + 8, PH + HEAD + ZH + 30), (16, 16, 20))
    d = ImageDraw.Draw(canvas)
    for k, x0 in (("gm", 0), ("pl", PW + 8)):
        screen, piece = frame(k, t)
        canvas.paste(screen, (x0, HEAD))
        canvas.paste(piece, (x0, HEAD + PH + 30))
        d.rectangle([x0 + CLOSE[0] * PW // 1280, HEAD + CLOSE[1] * PH // 800, x0 + CLOSE[2] * PW // 1280, HEAD + CLOSE[3] * PH // 800], outline=(255, 230, 60), width=2)
        d.text((x0 + 12, HEAD + PH + 7), "the framed piece, 3 x", font=small, fill=(255, 230, 60))
    text = [c["text"] for c in captions if c["t"] <= t][-1]
    d.text((12, 6), text, font=font, fill=(255, 255, 255))
    d.text((12, 34), "GM", font=small, fill=(255, 170, 90))
    d.text((PW + 20, 34), "PLAYER (Test Gracz 1)", font=small, fill=(130, 190, 255))
    i = bisect.bisect_right(ptimes, t) - 1
    if i >= 0:
        p = pointer[i]
        x, y = p["x"] * PW / 1280, p["y"] * PH / 800 + HEAD
        arrow = [(x, y), (x, y + 20), (x + 5, y + 15), (x + 9, y + 23), (x + 13, y + 21), (x + 9, y + 13), (x + 15, y + 13)]
        d.polygon(arrow, fill=(255, 230, 60) if p["down"] else (255, 255, 255), outline=(0, 0, 0))
    enc.stdin.write(canvas.tobytes())
enc.stdin.close()
sys.exit(enc.wait())
