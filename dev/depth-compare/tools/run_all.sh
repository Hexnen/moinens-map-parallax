#!/bin/bash
# GPU part. Needs: GPU slot held (node C:/mmwt-ultra/slot.mjs take depth-models 45 --lane 1) and ComfyUI running on :8188.
W="$1"; T="$(dirname "$0")"
CPY=/c/Users/santa/AppData/Local/Programs/Python/Python311/python.exe
cd "$W/.." && mkdir -p "$W/npy/tiles" && mkdir -p runcwd && cd runcwd
"$CPY" -I "$T/run_comfy_api.py" "$W/npy" "$W/maps.json" 2>&1
"$CPY" -I "$T/run_comfy_api.py" "$W/npy/tiles" "$W/tiles.json" 2>&1
export TORCH_HOME='D:\Claude\depth-pro\torch_home'
/d/Claude/depth-pro/venv/Scripts/python.exe -I "$T/run_depthpro2.py" "$W/npy" "$W/maps.json" 2>&1 | grep -E '^\{|loaded|DONE|Error|Traceback'
/d/Claude/depth-pro/venv/Scripts/python.exe -I "$T/run_depthpro2.py" "$W/npy/tiles" "$W/tiles.json" 2>&1 | grep -E '^\{|loaded|DONE|Error|Traceback'
echo ALLDONE
