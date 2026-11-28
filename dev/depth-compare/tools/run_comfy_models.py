# Runs MoGe-3 ViT-L and Depth Anything 3 Mono-Large through ComfyUI's own code (no server),
# saving raw float depth (.npy, z = distance from camera, larger = farther) per map/setting.
# Run with ComfyUI's Python:  python run_comfy_models.py <out_dir> <map_list.json>
import sys, os, json, time
COMFY = r"C:\Users\santa\ComfyUI"
sys.path.insert(0, COMFY)
os.chdir(COMFY)
sys.argv = [sys.argv[0]] + sys.argv[1:]
out_dir, maps_json = sys.argv[1], sys.argv[2]
only = sys.argv[3].split(",") if len(sys.argv) > 3 else None
sys.argv = [sys.argv[0]]  # keep comfy's cli_args parser quiet

import numpy as np, torch
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
import comfy.model_management as mm
import comfy.utils, comfy.sd, folder_paths
from comfy.ldm.moge.model import MoGeModel
from comfy_extras.nodes_depth_anything_3 import _run_da3

maps = json.load(open(maps_json))
GE = os.path.join(COMFY, "models", "geometry_estimation")
log = []

def load_img(p):
    im = np.asarray(Image.open(p).convert("RGB"), dtype=np.float32) / 255.0
    return torch.from_numpy(im)[None]  # (1,H,W,3)

def peak_reset():
    torch.cuda.synchronize(); torch.cuda.empty_cache(); torch.cuda.reset_peak_memory_stats()

def run(tag, fn):
    peak_reset(); t = time.perf_counter()
    d = fn()
    torch.cuda.synchronize(); dt = time.perf_counter() - t
    pk = torch.cuda.max_memory_allocated() / 2**20
    return d, dt, pk

jobs = []
if only is None or "moge3" in only:
    jobs.append("moge3")
if only is None or "da3" in only:
    jobs.append("da3")

for job in jobs:
    t0 = time.perf_counter()
    if job == "moge3":
        sd = comfy.utils.load_torch_file(os.path.join(GE, "moge_3_vitl_fp16.safetensors"))
        model = MoGeModel(sd); del sd
        print("MoGe version", model.version, "dtype", model.dtype, "tokens", model.num_tokens_range, flush=True)
    else:
        model = comfy.sd.load_diffusion_model(os.path.join(GE, "depth_anything_3_mono_large.safetensors"))
        print("DA3 loaded dtype", model.model.diffusion_model.dtype, flush=True)
    load_s = time.perf_counter() - t0
    for m in maps:
        img = load_img(m["src"])
        H, W = img.shape[1:3]
        settings = m.get(job, [])
        for s in settings:
            name = s["name"]
            if job == "moge3":
                bchw = img.movedim(-1, -3).contiguous()
                def fn():
                    o = model.infer(bchw, resolution_level=s.get("level", 9), num_tokens=s.get("tokens"),
                                    fov_x=s.get("fov"), force_projection=True, apply_mask=False,
                                    refine_steps=s.get("refine", 3))
                    return o["depth"][0].float().cpu().numpy()
            else:
                def fn():
                    d, conf, sky = _run_da3(model, img, s["res"], method=s.get("method", "upper_bound_resize"))
                    return d[0].float().numpy()
            # warm-up excluded: first run includes weight upload; record both
            d, dt, pk = run(name, fn)
            np.save(os.path.join(out_dir, f"{m['name']}__{name}.npy"), d.astype(np.float32))
            rec = dict(map=m["name"], model=job, setting=name, size=[W, H], seconds=round(dt, 2), vram_peak_mb=round(pk), load_s=round(load_s, 1),
                       dmin=float(np.nanmin(d[np.isfinite(d)])), dmax=float(np.nanmax(d[np.isfinite(d)])))
            print(json.dumps(rec), flush=True); log.append(rec)
    del model; mm.unload_all_models(); mm.soft_empty_cache()

with open(os.path.join(out_dir, f"timings_comfy_{'_'.join(jobs)}.json"), "w") as f:
    json.dump(log, f, indent=1)
print("DONE")
