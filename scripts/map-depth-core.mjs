// A scene map's depth made or carried over by ai-gen (2026-12-04, map-depth.mjs): the flag writes as pure functions (node
// tests: dev/test-map-depth.mjs).
//  - attachPatch: a NEW depth map of map `src` (ai-gen's "Generate depth", the Parallax tab's button or the Scenes tab's): it
//    becomes this map's depth for every client at once (auto.<map>.depth, the same slot a file found next to the map uses,
//    so it wins over an older found file and every client reloads on the scene update). It was made from this very picture:
//    no auto-alignment is needed (identity, stored for this depth file). A scene-wide depth path (the tab's file field) that
//    names this map's depth is emptied (it would win over the new map); one that names another map's sidecar is stale anyway.
//    A baked depth of this map (depth-paint.md §13) would win too: the bake goes, the edits from before the FIRST bake come
//    back as the map's edit layer ("Undo bake" until none is left), and the usual "generated again" warning (genChanged:
//    the edits were painted over another depth file) offers keep / drop the offsets / drop everything.
//  - followPatch (2026-12-09): ai-gen's "Align to picture" (api.depth.realign) saved a NEW version of an image's map
//    ("moinensAiGen.depthSaved" with `of` = the version it replaces): every map of a scene that uses that old version (its
//    stored depth: the scene-wide field, else auto.<map>.depth; or nothing stored, so ai-gen's index answered) follows to the new
//    one through attachPatch, with `keepBake` (a bake is the GM's own later depth: it stays and keeps winning; the new version
//    lies under it for "undo bake"). Maps on any other depth are not touched.
//  - carryPatch: a level got an upscaled picture of the same framing (ai-gen "Use as the map" / "Restore"): this module's
//    per-map values (the found depth file, the bake, the edit layer) are copied to the new picture's key when it has none;
//    the alignment is NOT copied (it is in map px and a generative upscale may shift the picture: the GM's next load measures
//    the pair again). An edit layer of another canonical size is resized (resizeEditTiles, the worker's "resizeEdits").
import { mapKey } from "./core.mjs";
import { TILE, BIAS, EditLayer } from "./depth-edit-core.mjs";

const mapPath = (src) => String(src ?? "").split(/[?#]/)[0];
const obj = (v) => (v && typeof v === "object" ? v : null);

/**
 * How the Parallax tab's "Generate depth" runs with ai-gen's `api.depth` `d` (2026-12-09):
 *  - "choose": api.depth 5+ — ai-gen's run window (`d.scene.choose(scene, {levelId})`: engine, model, size tier, thinking,
 *    Now / Batch with prices). A Now run and a batch result (later, through ai-gen's batch handler "aiimg.scene-depth") both
 *    end in ai-gen's sceneDepth, which calls "moinensAiGen.sceneDepthSaved": the attach is the same hook either way;
 *  - "run": api.depth 3-4 — `d.scene.run({...})` with the scene type's Depth settings, this module's own progress / cancel;
 *  - "": no scene-map depth API.
 */
export function sceneDepthRunKind(d) {
  if (!d || !(d.version >= 3) || !d.scene) return "";
  if (d.version >= 5 && typeof d.scene.choose === "function") return "choose";
  return typeof d.scene.run === "function" ? "run" : "";
}

/** The stored alignment of a depth made from the map itself: identity, for that depth file. */
export const identityAlign = (depth) => ({ sx: 1, sy: 1, tx: 0, ty: 0, auto: true, made: true, depth });

/** The edit entry from before the first bake of a baked entry chain (raw baked objects: {prev: {edits, baked}}), or null. */
export function rootEdits(baked) {
  let b = obj(baked), guard = 0;
  while (b && obj(b.prev?.baked) && guard++ < 50) b = b.prev.baked;
  return obj(b?.prev?.edits) ?? null;
}

/**
 * The flag patch (flagPatch entries: relative path -> value, undefined deletes) that makes `depth` the depth of map `src`.
 * `raw` = the scene's flags of this module. `keepBake`: a bake of the map stays (followPatch).
 * @returns {{entries: object, unbaked: boolean, cleared: boolean}}
 */
export function attachPatch(raw, src, depth, { foreign = () => false, keepBake = false } = {}) {
  const key = mapKey(src), r = obj(raw) ?? {};
  const base = `auto.${key}`;
  const entries = { [`${base}.map`]: mapPath(src), [`${base}.depth`]: depth, [`${base}.align`]: identityAlign(depth) };
  const e = obj(r.auto?.[key]);
  const baked = !keepBake && e && (typeof e.map !== "string" || e.map === mapPath(src)) ? obj(e.baked) : null;
  let unbaked = false;
  if (baked) { entries[`${base}.baked`] = undefined; entries[`edits.${key}`] = rootEdits(baked) ?? undefined; unbaked = true; }
  const flagDepth = typeof r.depth === "string" ? r.depth.trim() : "";
  const cleared = !!flagDepth && flagDepth !== depth && !foreign(flagDepth, src);
  if (cleared) entries.depth = "";
  return { entries, unbaked, cleared };
}

/**
 * The flag patch that makes the maps `srcs` of a scene (those of the image whose map was realigned) follow from depth version
 * `of` to `depth` (see the header: followPatch). `raw` = the scene's flags of this module.
 * @returns {{entries: object, maps: string[], cleared: boolean}} `maps` = the maps that follow (none: entries is empty)
 */
export function followPatch(raw, srcs, of, depth, { foreign = () => false } = {}) {
  const r = obj(raw) ?? {}, old = mapPath(of), entries = {}, maps = [];
  let cleared = false;
  if (!old || !depth || mapPath(depth) === old) return { entries, maps, cleared };
  const flagDepth = typeof r.depth === "string" ? r.depth.trim() : "";
  for (const src of new Set((srcs ?? []).filter(Boolean))) {
    const key = mapKey(src), e = obj(r.auto?.[key]);
    const auto = e && (typeof e.map !== "string" || e.map === mapPath(src)) && typeof e.depth === "string" ? e.depth.trim() : "";
    // what this map loads besides a bake (main.mjs findDepth): the scene-wide field unless it is another map's sidecar, else the
    // stored per-map file, else ai-gen's index (which already answers the new version)
    const used = flagDepth && !foreign(flagDepth, src) ? flagDepth : auto;
    if (used && mapPath(used) !== old) continue;
    const p = attachPatch(r, src, depth, { foreign, keepBake: true });
    Object.assign(entries, p.entries);
    cleared ||= p.cleared;
    maps.push(src);
  }
  return { entries, maps, cleared };
}

/**
 * The flag patch that carries map `from`'s values to map `to` (same framing). `canon(to)` = the new picture's canonical edit
 * grid {w, h}. @returns {{entries: object, resize: {entry: object, w: number, h: number}|null}} `resize`: an edit layer to
 * resize first (the caller writes its file and adds `edits.<to key>`).
 */
export function carryPatch(raw, from, to, canonTo) {
  const r = obj(raw) ?? {}, kf = mapKey(from), kt = mapKey(to), entries = {};
  if (!from || !to || kf === kt) return { entries, resize: null };
  const ef = obj(r.auto?.[kf]), et = obj(r.auto?.[kt]);
  const fromOk = ef && (typeof ef.map !== "string" || ef.map === mapPath(from));
  if (fromOk && !(et && (et.depth || et.baked))) {
    entries[`auto.${kt}.map`] = mapPath(to);
    if (typeof ef.depth === "string" && ef.depth) entries[`auto.${kt}.depth`] = ef.depth;
    if (obj(ef.baked)) entries[`auto.${kt}.baked`] = ef.baked;
  }
  let resize = null;
  const ed = obj(r.edits?.[kf]);
  if (ed && !obj(r.edits?.[kt])) {
    const w = Math.round(Number(ed.w) || 0), h = Math.round(Number(ed.h) || 0);
    if (!ed.path || (w === canonTo?.w && h === canonTo?.h)) entries[`edits.${kt}`] = ed;   // (an empty entry has no file)
    else if (canonTo?.w > 0 && canonTo?.h > 0) resize = { entry: ed, w: canonTo.w, h: canonTo.h };
  }
  return { entries, resize };
}

/**
 * Edit tiles of a w x h layer -> the same edits on a nw x nh layer (nearest texel; a blank target texel stays blank).
 * @returns {{i: number, v: Uint16Array, w: Uint8Array}[]}
 */
export function resizeEditTiles(list, w, h, nw, nh) {
  const src = EditLayer.fromList(w, h, list), out = new EditLayer(nw, nh);
  if (!src.tiles.size) return [];
  const sx = new Int32Array(nw), sy = new Int32Array(nh);
  for (let x = 0; x < nw; x++) sx[x] = Math.min(w - 1, Math.floor(((x + 0.5) * w) / nw));
  for (let y = 0; y < nh; y++) sy[y] = Math.min(h - 1, Math.floor(((y + 0.5) * h) / nh));
  for (let y = 0; y < nh; y++) {
    const yy = sy[y], ty = Math.floor(yy / TILE), oy = yy - ty * TILE;
    for (let x = 0; x < nw; x++) {
      const xx = sx[x], tx = Math.floor(xx / TILE);
      const t = src.tiles.get(ty * src.tw + tx);
      if (!t) continue;
      const k = oy * TILE + (xx - tx * TILE), wt = t.w[k], v = t.v[k];
      if (!wt && v === BIAS) continue;
      const i = Math.floor(y / TILE) * out.tw + Math.floor(x / TILE);
      const d = out.ensure(i);
      const j = (y % TILE) * TILE + (x % TILE);
      d.v[j] = v; d.w[j] = wt;
    }
  }
  return out.prune().toList();
}
