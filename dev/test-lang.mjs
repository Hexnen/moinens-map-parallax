// node dev/test-lang.mjs — the language files: valid JSON, the same keys in en and pl, and no key that is both a string and
// the parent of other keys ("A.B" and "A.B.C"): Foundry expands the dotted keys into objects and then rejects the whole file
// (every MMPX.* string shows raw; seen live on lane 8, 2026-11-29).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PAINT_KEYS } from "../scripts/depth-layer.mjs";
import { TOOLS, ROOFS, CURVES, BUILTIN_STAMPS } from "../scripts/depth-edit-core.mjs";
import { VIEW_MODES } from "../scripts/depth-view-core.mjs";
import { HEIGHT_MODES, ELEV_MODES } from "../scripts/tokens.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const load = (l) => JSON.parse(readFileSync(new URL(`../lang/${l}.json`, import.meta.url), "utf8"));
const en = load("en"), pl = load("pl");

/** Keys that are a string AND a prefix of another key. */
export function parentClashes(o) {
  const keys = Object.keys(o), set = new Set(keys);
  return keys.filter((k) => { const parts = k.split("."); for (let i = 1; i < parts.length; i++) if (set.has(parts.slice(0, i).join("."))) return true; return false; })
    .map((k) => `${k} under a string key`);
}

t("no string key is also a parent of other keys", () => {
  assert.deepEqual(parentClashes(en), []);
  assert.deepEqual(parentClashes(pl), []);
  assert.deepEqual(parentClashes({ "A.B": "x", "A.B.C": "y" }), ["A.B.C under a string key"]);
});
t("en and pl have the same keys, all non-empty strings", () => {
  assert.deepEqual(Object.keys(pl).sort(), Object.keys(en).sort());
  for (const o of [en, pl]) for (const [k, v] of Object.entries(o)) assert.ok(typeof v === "string" && v.trim(), k);
});
t("every MMPX key the scripts use exists", () => {
  const src = ["main.mjs", "edits-live.mjs", "tiles-live.mjs", "tokens-live.mjs", "scene-config.mjs", "depth-layer.mjs", "depth-bar.mjs", "depth-paint.mjs", "filter.mjs", "viewpoint.mjs"].map((f) => readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8")).join("\n");
  for (const m of src.matchAll(/"(MMPX\.[A-Za-z.]+[A-Za-z])"/g)) assert.ok(m[1] in en, m[1]);
  // the bar's short keys (L("X") = MMPX.Depth.X), the scene tab's (L("X") = MMPX.Scene.X) and the mode / ramp / status lists
  const bar = readFileSync(new URL("../scripts/depth-bar.mjs", import.meta.url), "utf8");
  for (const m of bar.matchAll(/L\("([A-Za-z]+)"/g)) assert.ok(`MMPX.Depth.${m[1]}` in en, m[1]);
  for (const k of VIEW_MODES) assert.ok(`MMPX.Depth.Mode.${k}` in en, k);
  // phase 3: the shapes' lists, the dialogs' keys (L(`X.${k}`) built at run time)
  for (const k of ROOFS) assert.ok(`MMPX.Depth.RoofKind.${k}` in en, k);
  for (const k of CURVES) assert.ok(`MMPX.Depth.CurveKind.${k}` in en, k);
  for (const k of BUILTIN_STAMPS) assert.ok(`MMPX.Depth.StampKind.${k}` in en, k);
  const layer = readFileSync(new URL("../scripts/depth-layer.mjs", import.meta.url), "utf8");
  for (const m of layer.matchAll(/ask\("([A-Za-z]+)", "([A-Za-z]+)"/g)) for (const k of [m[1], m[2]]) assert.ok(`MMPX.Depth.${k}` in en, k);
  for (const m of layer.matchAll(/L\("([A-Za-z]+)"\)/g)) assert.ok(`MMPX.Depth.${m[1]}` in en, m[1]);
  // phase 2: the tools, the save states, every key of the layer
  for (const k of [...TOOLS, "flat"]) assert.ok(`MMPX.Depth.Tool.${k}` in en, k);
  for (const k of ["Prep", "PaintError", "Saving", "Unsaved", "Saved"]) assert.ok(`MMPX.Depth.State.${k}` in en, k);
  for (const a of Object.keys(PAINT_KEYS)) for (const x of ["Name", "Hint"]) assert.ok(`MMPX.Depth.Key.${a}.${x}` in en, a);
  for (const k of ["turbo", "viridis"]) assert.ok(`MMPX.Depth.Ramp.${k}` in en, k);
  for (const k of ["NoScene", "NoDepth", "Error", "Video", "NoMap", "Loading"]) assert.ok(`MMPX.Depth.Status.${k}` in en, k);
  const sc = readFileSync(new URL("../scripts/scene-config.mjs", import.meta.url), "utf8");
  // (the tile window uses the same helper name for MMPX.Tile.X)
  for (const m of sc.matchAll(/L\("([A-Za-z]+)"\)/g)) assert.ok(`MMPX.Scene.${m[1]}` in en || `MMPX.Tile.${m[1]}` in en, m[1]);
  // the token configuration's Parallax tab (token-config.mjs): L("X") = MMPX.Token.X, the choices and their hints
  const tc = readFileSync(new URL("../scripts/token-config.mjs", import.meta.url), "utf8");
  for (const m of tc.matchAll(/L\("([A-Za-z]+)"\)/g)) assert.ok(`MMPX.Token.${m[1]}` in en, m[1]);
  for (const k of HEIGHT_MODES) for (const p of ["Mode", "ModeHint"]) assert.ok(`MMPX.Token.${p}.${k}` in en, k);
  for (const k of ELEV_MODES) for (const p of ["Elev", "ElevHint"]) assert.ok(`MMPX.Token.${p}.${k}` in en, k);
  assert.ok("MMPX.Token.Tab" in en);
  // the steep-edge switch (filter.mjs registerEdgeSettings); the prototype's mode / strength keys are gone
  for (const x of ["Name", "Hint"]) assert.ok(`MMPX.Settings.Edges.${x}` in en, x);
  assert.ok(!Object.keys(en).some((k) => /^MMPX\.Settings\.Edge(Mode|Strength)\./.test(k)), "no prototype keys left");
});
console.log(`test-lang: ${n} passed`);
