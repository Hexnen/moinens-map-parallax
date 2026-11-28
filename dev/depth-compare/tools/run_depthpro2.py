# Depth Pro 2 (Apple, H+) runner. Run with the D: venv:
#   set TORCH_HOME=D:\Claude\depth-pro\torch_home
#   D:\Claude\depth-pro\venv\Scripts\python.exe -I run_depthpro2.py <out_dir> <maps.json>
# Saves z-depth-like float maps (.npy): z = 1/inverse_depth (larger = farther), same convention as the Comfy runner.
import sys, os, json, time
import numpy as np, torch
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from depth_pro_2 import create_model_and_transforms

out_dir, maps_json = sys.argv[1], sys.argv[2]
preset = sys.argv[3] if len(sys.argv) > 3 else "depthpro2-h"
maps = json.load(open(maps_json))
t0 = time.perf_counter()
model, transform = create_model_and_transforms(preset)
load_s = time.perf_counter() - t0
print("loaded", preset, round(load_s, 1), "s", flush=True)
log = []
for m in maps:
    rgb = np.asarray(Image.open(m["src"]).convert("RGB"))
    H, W = rgb.shape[:2]
    for s in m.get("dp2", []):
        scale = s.get("scale", 1.0)
        im = rgb if scale == 1.0 else np.asarray(Image.fromarray(rgb).resize((round(W * scale), round(H * scale)), Image.LANCZOS))
        torch.cuda.synchronize(); torch.cuda.empty_cache(); torch.cuda.reset_peak_memory_stats()
        t = time.perf_counter()
        try:
            # f_px: optional fixed focal (narrow FOV ~ orthographic); default = FOV estimator
            fpx = None if s.get("fov") is None else (im.shape[1] / 2) / np.tan(np.deg2rad(s["fov"] / 2))
            pred = model.infer(transform(im), f_px=fpx)
            inv = pred["inverse_depth"].float()
            torch.cuda.synchronize()
            dt = time.perf_counter() - t
            pk = torch.cuda.max_memory_allocated() / 2**20
            inv = inv.cpu().numpy()
            if scale != 1.0:
                inv = np.asarray(Image.fromarray(inv).resize((W, H), Image.BILINEAR))
            z = 1.0 / np.clip(inv, 1e-6, None)
            np.save(os.path.join(out_dir, f"{m['name']}__{s['name']}.npy"), z.astype(np.float32))
            f = pred["focallength_px"]
            rec = dict(map=m["name"], model="dp2", setting=s["name"], size=[W, H], run_px=[im.shape[1], im.shape[0]], seconds=round(dt, 2),
                       vram_peak_mb=round(pk), load_s=round(load_s, 1), f_px=None if f is None else float(f))
        except (torch.OutOfMemoryError, RuntimeError) as e:
            rec = dict(map=m["name"], model="dp2", setting=s["name"], run_px=[im.shape[1], im.shape[0]], error="OOM")
            torch.cuda.empty_cache()
        print(json.dumps(rec), flush=True); log.append(rec)
with open(os.path.join(out_dir, f"timings_dp2_{preset}.json"), "w") as f:
    json.dump(log, f, indent=1)
print("DONE")
