// A scene map's depth from Moinen's AI Gen (2026-12-04; ai-gen scene/scene-map.mjs, api.depth v3): the map's depth is made by
// ai-gen with the "Scene map" type's Depth settings (this module has no model choice of its own), and this file connects it:
//  - "moinensAiGen.sceneDepthSaved" (the GM who made it): the new map becomes this map's depth for everyone at once
//    (map-depth-core attachPatch: auto.<map>.depth + identity alignment, a bake undone to the edits before it, a scene-wide
//    path that would win emptied, also in an open scene configuration's field);
//  - "moinensAiGen.depthSaved" with `of` (2026-12-09: ai-gen's "Align to picture" saved a new version of an image's map, on the
//    GM who ran it): every scene map still on the old version follows to the new one (map-depth-core followPatch);
//  - "moinensAiGen.mapReplaced" (ai-gen upscale "Use as the map" / "Restore", before the new picture is set): this module's
//    per-map values go to the new picture (carryPatch; an edit layer of another canonical size is resized in the worker);
//  - runSceneDepth: the Parallax tab's "Generate depth" (scene-config.mjs), with a per-scene run state that survives the
//    window's re-renders (status line, bar, cancel). 2026-12-09, api.depth 5+: it opens ai-gen's run window instead
//    (scene.choose: engine, model, thinking, Now / Batch, price); a Batch result comes back later through the same hook.
import { attachPatch, followPatch, carryPatch, sceneDepthRunKind } from "./map-depth-core.mjs";
import { foreignSidecar, depthSize, mapKey, autoEntryOf, sceneMapSrc } from "./core.mjs";
import { bakedOf, editFileKey } from "./depth-shape-core.mjs";
import { editPath, editDir, EDIT_V } from "./depth-edit-core.mjs";
import { flagPatch } from "./sync/lib.mjs";
import { uploadPng, textOrFormatOf } from "./util.mjs";
import { AIGEN_ID } from "./aigen.mjs";

const L = textOrFormatOf("Scene");
/** ai-gen's scene-map depth (api.depth v3), or null. */
export const sceneDepthApi = () => { const d = game.modules.get(AIGEN_ID)?.api?.depth; return d?.version >= 3 && d.scene ? d : null; };

/** Width and height of a Data picture (the browser's decoder, off the page's thread). */
async function pictureSize(urlOf, src) {
  const img = new Image();
  img.src = urlOf(src);
  await img.decode();
  return { w: img.naturalWidth, h: img.naturalHeight };
}

/** Empty the scene-wide depth field of every open configuration window of `scene` (its Save would write the old path back). */
function clearOpenField(MODULE_ID, scene) {
  for (const app of foundry.applications.instances.values()) {
    if (app.document !== scene) continue;
    const el = app.element?.querySelector?.(`[name="flags.${MODULE_ID}.depth"]`);
    if (el) el.value = "";
  }
}

/** The map of a scene at level `levelId` (the level on the board when this scene is, else the initial one). */
export function levelOf(scene, levelId = "") {
  const lv = (levelId && scene?.levels?.get?.(levelId)) || (canvas?.ready && canvas.scene === scene ? canvas.level : null) || scene?.initialLevel || scene?.firstLevel || null;
  return { level: lv, src: lv?.background?.src ?? sceneMapSrc(scene) };
}

/** Has map `src` of this scene a depth now (baked, the scene's field, a found file or ai-gen's index)? */
export async function hasDepth(MODULE_ID, scene, src) {
  const raw = scene?.flags?.[MODULE_ID] ?? {};
  if (bakedOf(raw, src) || autoEntryOf(raw, src).depth) return true;
  if (typeof raw.depth === "string" && raw.depth.trim() && !foreignSidecar(raw.depth, src)) return true;
  try { return !!(await game.modules.get(AIGEN_ID)?.api?.depthMaps?.lookup(src))?.depth; } catch { return false; }
}

// ------------------------------------------------------------------ the Parallax tab's run (state per scene)

const runs = new Map();   // scene id -> {ctl, text, pct, done}
const listeners = new Set();
const changed = (id) => { for (const fn of listeners) { try { fn(id); } catch { /* a closed window */ } } };
/** The run of a scene now ({text, pct, busy}) or null. */
export const runOf = (sceneId) => runs.get(sceneId) ?? null;
/** fn(sceneId) whenever a run's state changes. @returns {() => void} */
export const onRun = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
/** Cancel a scene's run. */
export const cancelRun = (sceneId) => runs.get(sceneId)?.ctl?.abort();

/**
 * Run ai-gen's depth of the scene's map (the tab's button); attach is done by the hook below (a Now run at once, a Batch result
 * when ai-gen's batch handler saves it, at any later start). api.depth 5+: ai-gen's run window (sceneDepthRunKind "choose"), with
 * its own progress, cancel and notifications; older ai-gen: scene.run with the type's settings and this tab's progress.
 * @returns {Promise<boolean>} made now (a batch sent = false)
 */
export async function runSceneDepth(scene, levelId = "") {
  const api = sceneDepthApi();
  if (!api || runs.has(scene.id)) return false;
  if (sceneDepthRunKind(api) === "choose") return chooseSceneDepth(api, scene, levelId);
  const st = { ctl: new AbortController(), text: L("GenStart"), pct: null, busy: true };
  runs.set(scene.id, st);
  changed(scene.id);
  const set = (text, pct) => { if (text) st.text = text; if (pct !== undefined) st.pct = pct; changed(scene.id); };
  const t0 = performance.now();
  try {
    await api.scene.run({
      scene, levelId, signal: st.ctl.signal,
      onStatus: (c, d) => set(api.scene.statusText?.(c, d) ?? "", c === "tile" && d?.tiles ? d.tile / d.tiles : c === "done" ? 1 : null),
      onProgress: (p) => { if (p?.total) set(L("GenDownload", { done: Math.round(p.loaded / 1048576), total: Math.round(p.total / 1048576) }), p.loaded / p.total); }
    });
    ui.notifications?.info(L("GenDone", { s: ((performance.now() - t0) / 1000).toFixed(1) }));
    return true;
  } catch (e) {
    if (e?.cancelled || e?.name === "AbortError" || st.ctl.signal.aborted) ui.notifications?.info(L("GenCancelled"));
    else {
      const k = e?.code ? `AIIMG.DepthRun.Err.${e.code}` : "";
      ui.notifications?.error(k && game.i18n.has(k) ? game.i18n.localize(k) : L("GenFailed", { error: String(e?.message ?? e) }));
      console.error("moinens-map-parallax | generate depth", e);
    }
    return false;
  } finally {
    runs.delete(scene.id);
    changed(scene.id);
  }
}

/** api.depth 5+: ai-gen's run window; the tab shows "in ai-gen's window" (no cancel of its own: the window has one) until it ends. */
async function chooseSceneDepth(api, scene, levelId) {
  runs.set(scene.id, { text: L("GenChoosing"), pct: null, busy: true, noCancel: true });
  changed(scene.id);
  try {
    // null = closed / refused / failed (ai-gen said so), {batch} = sent (attached when the result arrives), else the Now run's result
    const r = await api.scene.choose(scene, { levelId });
    return !!r && !r.batch;
  } catch (e) {
    ui.notifications?.error(L("GenFailed", { error: String(e?.message ?? e) }));
    console.error("moinens-map-parallax | generate depth", e);
    return false;
  } finally {
    runs.delete(scene.id);
    changed(scene.id);
  }
}

// ------------------------------------------------------------------ the hooks

/**
 * "moinensAiGen.sceneDepthSaved" (ai-gen's sceneDepth, on the GM who made it): the new map becomes map `src`'s depth. Every run
 * ends here the same way, whatever `why` says: "button" (a Now run of the tab's or the Scenes tab's window), "batch" (a Batch
 * result saved by ai-gen's handler "aiimg.scene-depth", at any later start), "auto". `write` = flagPatch (node tests: a stub).
 */
export async function attachSavedDepth(MODULE_ID, { scene, src, depth } = {}, { write = flagPatch } = {}) {
  if (!game.user?.isGM || !scene || !src || !depth) return false;
  try {
    const { entries, unbaked, cleared } = attachPatch(scene.flags?.[MODULE_ID], src, depth, { foreign: foreignSidecar });
    if (cleared) clearOpenField(MODULE_ID, scene);
    await write(scene, entries);
    if (unbaked) ui.notifications?.info(L("GenUnbaked"));
    return true;
  } catch (e) { console.warn(`${MODULE_ID} | attach the new depth map`, e); return false; }
}

/** Every map picture of a scene (each level's background; a scene without levels: its background). */
export function sceneMaps(scene) {
  const lv = scene?.levels;
  const srcs = lv !== undefined ? [...(lv?.contents ?? lv ?? [])].map((l) => l?.background?.src) : [sceneMapSrc(scene)];
  return [...new Set(srcs.filter((s) => typeof s === "string" && s))];
}

/**
 * "moinensAiGen.depthSaved" (ai-gen, on the GM who saved it): a NEW version `depth` of image `key`'s map that replaces version
 * `of` (realign; a save without `of` is a first map or another run: nothing here). Every scene whose map of that image is still
 * on `of` follows (map-depth-core followPatch; one update per scene: every client reloads its depth). `keyOf(src)` = ai-gen's
 * image key, `write` = flagPatch (node tests: stubs). @returns {Promise<number>} scenes updated
 */
export async function followNewVersion(MODULE_ID, { key, depth, of } = {}, {
  scenes = game.scenes, write = flagPatch, keyOf = (src) => game.modules.get(AIGEN_ID)?.api?.depthMaps?.keyOf?.(src) ?? null
} = {}) {
  if (!game.user?.isGM || !key || !depth || !of) return 0;
  let n = 0;
  for (const scene of scenes ?? []) {
    try {
      const srcs = sceneMaps(scene).filter((src) => keyOf(src) === key);
      if (!srcs.length) continue;
      const { entries, maps, cleared } = followPatch(scene.flags?.[MODULE_ID], srcs, of, depth, { foreign: foreignSidecar });
      if (!maps.length) continue;
      if (cleared) clearOpenField(MODULE_ID, scene);
      await write(scene, entries);
      n++;
    } catch (e) { console.warn(`${MODULE_ID} | follow the new depth version (${scene?.name})`, e); }
  }
  return n;
}

/** Hooks (init). `runJob(kind, data)` = the depth worker's jobs (main.mjs), `urlOf(path, rev)` = Data path -> URL. */
export function registerMapDepth(MODULE_ID, { runJob, urlOf }) {
  Hooks.on("moinensAiGen.sceneDepthSaved", (data) => attachSavedDepth(MODULE_ID, data));
  Hooks.on("moinensAiGen.depthSaved", (data) => { if (data?.of) followNewVersion(MODULE_ID, data); });

  Hooks.on("moinensAiGen.mapReplaced", (data) => {
    if (!game.user?.isGM || !data?.scene) return;
    const p = carry(MODULE_ID, data, { runJob, urlOf }).catch((e) => console.warn(`${MODULE_ID} | carry the map's depth values`, e));
    data.wait?.push?.(p);
  });
}

/** A level gets an upscaled picture: this module's per-map values go with it (map-depth-core carryPatch). */
async function carry(MODULE_ID, { scene, from, to }, { runJob, urlOf }) {
  const raw = scene.flags?.[MODULE_ID];
  if (!raw || (!raw.auto?.[mapKey(from)] && !raw.edits?.[mapKey(from)])) return;
  const { w, h } = await pictureSize(urlOf, to);
  const gl = canvas?.app?.renderer?.gl;
  const canon = depthSize(w, h, "full", gl?.getParameter?.(gl.MAX_TEXTURE_SIZE) ?? 16384);
  const { entries, resize } = carryPatch(raw, from, to, canon);
  if (resize) {
    const e = resize.entry, kt = mapKey(to);
    const r = await runJob("resizeEdits", { edits: { url: urlOf(e.path, e.rev), w: Math.round(e.w), h: Math.round(e.h) }, nw: resize.w, nh: resize.h });
    if (r?.png) {
      const bk = entries[`auto.${kt}.baked`] ? bakedOf({ auto: { [kt]: { baked: entries[`auto.${kt}.baked`] } } }, to) : null;
      const at = Date.now(), path = editPath(game.world.id, scene.id, editFileKey(kt, bk ? { source: "baked", tag: bk.tag } : null), 0);
      await uploadPng(path, r.png, editDir(game.world.id));
      entries[`edits.${kt}`] = { path, rev: at, slot: 0, w: resize.w, h: resize.h, v: EDIT_V, empty: false, gen: e.gen ?? null, by: game.user.id, at, history: [] };
    }
  }
  if (Object.keys(entries).length) await flagPatch(scene, entries);
}
