# Aligned real depth maps (affine fit from align_metrics.json) + a GENTLE cleanup, at the colour map's size.
#   <map>_real16.png       raw, aligned
#   <map>_realsoft16.png   floor values within ~0.03 of the ground mode pulled onto it (smooth ramp to 0.10: no blotches),
#                          grey closing with a disc of 0.4 % of the short side (fills corrugation grooves / thin dark rims
#                          only), 3 px median
import json, numpy as np
from PIL import Image
from scipy import ndimage as ndi
M = "C:/Users/santa/AppData/Local/FoundryVTT/Data/worlds/invincible/maps/"
A = json.load(open("align_metrics.json"))
for name, f in [("yard", "industrial-yard"), ("interior", "warehouse-interior")]:
    col = Image.open(M + f + ".webp").convert("RGB"); W, H = col.size
    col.save(f"{name}_src.png")
    D = np.asarray(Image.open(M + f + "_depth.webp").convert("L"), np.float32) / 255; dh, dw = D.shape
    a = A[f]; yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    X = ((xx - W / 2) * a["sx"] + W / 2 + a["tx_px"]) * dw / W; Y = ((yy - H / 2) * a["sy"] + H / 2 + a["ty_px"]) * dh / H
    R = ndi.map_coordinates(ndi.gaussian_filter(D, 0.6 * dw / W), [Y, X], order=1, mode="nearest")   # (pre-blur = area filter of the shrink)
    hist, e = np.histogram(R, 128, (0, 1)); mode = (e[hist.argmax()] + e[hist.argmax() + 1]) / 2
    d = R - mode; t = np.clip((np.abs(d) - 0.03) / 0.07, 0, 1); t = t * t * (3 - 2 * t)
    S = mode + d * t
    r = max(1, round(min(W, H) * 0.004)); y, x = np.mgrid[-r:r + 1, -r:r + 1]
    S = ndi.median_filter(ndi.grey_closing(S, footprint=(x * x + y * y) <= r * r), 3)
    for tag, arr in (("real", R), ("realsoft", S)):
        Image.fromarray(np.round(np.clip(arr, 0, 1) * 65535).astype(np.uint16)).save(f"{name}_{tag}16.png")
    print(name, "mode", round(float(mode), 3))
