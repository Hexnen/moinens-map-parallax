# Drives a running ComfyUI (127.0.0.1:8188) with the built-in MoGe / DA3 nodes and saves the result as 32-bit float EXR,
# converted to .npy "z" (larger = farther) for analyze.py.
#   python -I run_comfy_api.py <npy_out_dir> <maps.json> [moge3,da3]
# MoGe: MoGeRender "depth" = normalised disparity d in [0,1]  -> stored as z = 1/(d + 0.05) (monotonic; analyze re-normalises 1/z)
# DA3:  DA3Render depth "raw" = model depth                     -> stored as z
import sys, os, json, time, shutil, uuid, urllib.request, subprocess
os.environ["OPENCV_IO_ENABLE_OPENEXR"] = "1"
import numpy as np, av

URL = "http://127.0.0.1:8188"
COMFY = r"C:\Users\santa\ComfyUI"
out_dir, maps = sys.argv[1], json.load(open(sys.argv[2]))
only = sys.argv[3].split(",") if len(sys.argv) > 3 else ["moge3", "da3"]
os.makedirs(out_dir, exist_ok=True)
IN = os.path.join(COMFY, "input", "depthcmp"); os.makedirs(IN, exist_ok=True)

def post(path, data):
    req = urllib.request.Request(URL + path, json.dumps(data).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req))

def get(path):
    return json.load(urllib.request.urlopen(URL + path))

def vram_used():
    o = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True).stdout
    return int(o.strip().splitlines()[0])

def run(graph):
    pid = post("/prompt", {"prompt": graph, "client_id": "depthcmp"})["prompt_id"]
    peak = 0; t = time.perf_counter()
    while True:
        peak = max(peak, vram_used())
        h = get(f"/history/{pid}")
        if pid in h:
            st = h[pid]["status"]
            if st.get("status_str") == "error" or not st.get("completed", False):
                raise RuntimeError(json.dumps(st.get("messages", []))[-1500:])
            msgs = {m[0]: m[1] for m in st.get("messages", [])}
            dt = (msgs["execution_success"]["timestamp"] - msgs["execution_start"]["timestamp"]) / 1000.0
            imgs = [i for n in h[pid]["outputs"].values() for i in n.get("images", [])]
            return imgs, dt, peak
        time.sleep(0.25)

def save(name, kind, imgs):
    i = imgs[0]
    p = os.path.join(COMFY, "output", i.get("subfolder", ""), i["filename"])
    with av.open(p) as c:   # EXR written by PyAV; read it back the same way (cv2 here has no OpenEXR)
        a = next(c.decode(video=0)).to_ndarray()
    a = a[..., 0] if a.ndim == 3 else a
    a = a.astype(np.float32)
    z = 1.0 / (np.clip(a, 0, None) + 0.05) if kind == "moge3" else a
    np.save(os.path.join(out_dir, name + ".npy"), z)

SAVE = lambda src: {"class_type": "SaveImageAdvanced", "inputs": {"images": [src, 0], "filename_prefix": "depthcmp/x",
        "format": "exr", "format.bit_depth": "32-bit float", "format.input_color_space": "linear"}}
log = []
for kind in only:
    first = True
    for m in maps:
        fn = m["name"] + ".png"; shutil.copy(m["src"], os.path.join(IN, fn))
        for s in m.get(kind, []):
            if kind == "moge3":
                g = {"1": {"class_type": "LoadImage", "inputs": {"image": "depthcmp/" + fn}},
                     "2": {"class_type": "LoadMoGeModel", "inputs": {"model_name": "moge_3_vitl_fp16.safetensors"}},
                     "3": {"class_type": "MoGeInference", "inputs": {"moge_model": ["2", 0], "image": ["1", 0], "resolution_level": s.get("level", 9),
                           "fov_x_degrees": float(s.get("fov") or 0.0), "batch_size": 1, "force_projection": True, "apply_mask": False,
                           "refine_steps": s.get("refine", 3)}},
                     "4": {"class_type": "MoGeRender", "inputs": {"moge_geometry": ["3", 0], "output": "depth"}},
                     "5": SAVE("4")}
            else:
                g = {"1": {"class_type": "LoadImage", "inputs": {"image": "depthcmp/" + fn}},
                     "2": {"class_type": "LoadDA3Model", "inputs": {"model_name": "depth_anything_3_mono_large.safetensors", "weight_dtype": s.get("dtype", "default")}},
                     "3": {"class_type": "DA3Inference", "inputs": {"da3_model": ["2", 0], "image": ["1", 0], "resolution": s["res"],
                           "resize_method": "upper_bound_resize", "mode": "mono"}},
                     "4": {"class_type": "DA3Render", "inputs": {"da3_geometry": ["3", 0], "output": "depth", "output.normalization": "raw",
                           "output.apply_sky_clip": False}},
                     "5": SAVE("4")}
            g["5"]["inputs"]["filename_prefix"] = f"depthcmp/{m['name']}__{s['name']}"
            try:
                imgs, dt, pk = run(g)
                save(f"{m['name']}__{s['name']}", kind, imgs)
                rec = dict(map=m["name"], model=kind, setting=s["name"], seconds=round(dt, 2), vram_peak_mb_nvsmi=pk, cold=first)
            except Exception as e:
                rec = dict(map=m["name"], model=kind, setting=s["name"], error=str(e)[-600:])
            first = False
            print(json.dumps(rec), flush=True); log.append(rec)
    urllib.request.urlopen(urllib.request.Request(URL + "/free", json.dumps({"unload_models": True, "free_memory": True}).encode(), {"Content-Type": "application/json"})).read()
with open(os.path.join(out_dir, f"timings_comfy_{'_'.join(only)}.json"), "w") as f:
    json.dump(log, f, indent=1)
print("DONE")
