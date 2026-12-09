// node dev/test-map-depth.mjs — a scene map's depth made or carried over by ai-gen (scripts/map-depth-core.mjs, 2026-12-04).
import assert from "node:assert/strict";
import { identityAlign, rootEdits, attachPatch, followPatch, carryPatch, resizeEditTiles } from "../scripts/map-depth-core.mjs";
import { mapKey, foreignSidecar } from "../scripts/core.mjs";
import { TILE, BIAS, EditLayer } from "../scripts/depth-edit-core.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const A = "maps/a.webp", B = "maps/a-up.webp", ka = mapKey(A), kb = mapKey(B);

t("attach: a fresh map gets auto depth + identity alignment", () => {
  const { entries, unbaked, cleared } = attachPatch(undefined, `${A}?v=2`, "maps/a_depth.png");
  assert.equal(entries[`auto.${ka}.map`], A);
  assert.equal(entries[`auto.${ka}.depth`], "maps/a_depth.png");
  assert.deepEqual(entries[`auto.${ka}.align`], identityAlign("maps/a_depth.png"));
  assert.equal(unbaked, false); assert.equal(cleared, false);
  assert.ok(!("depth" in entries));
});

t("attach: the scene-wide field is emptied unless it is another map's sidecar or this very file", () => {
  assert.equal(attachPatch({ depth: "old.png" }, A, "new.png").entries.depth, "");
  assert.equal(attachPatch({ depth: "new.png" }, A, "new.png").cleared, false);
  const foreign = (p) => p === "maps/b_depth.png";
  assert.equal(attachPatch({ depth: "maps/b_depth.png" }, A, "new.png", { foreign }).cleared, false);
});

t("attach: a bake is undone back to the edits before the first bake", () => {
  const e0 = { path: "e0.png", rev: 1 }, e1 = { path: "e1.png", rev: 2 };
  const baked = { tag: "b2", prev: { edits: e1, baked: { tag: "b1", prev: { edits: e0, baked: null } } } };
  assert.equal(rootEdits(baked), e0);
  const { entries, unbaked } = attachPatch({ auto: { [ka]: { map: A, baked } } }, A, "d.png");
  assert.equal(unbaked, true);
  assert.ok(`auto.${ka}.baked` in entries && entries[`auto.${ka}.baked`] === undefined);
  assert.equal(entries[`edits.${ka}`], e0);
  // a bake without earlier edits: the edit layer goes too
  const r = attachPatch({ auto: { [ka]: { map: A, baked: { tag: "b", prev: { edits: null, baked: null } } } } }, A, "d.png");
  assert.ok(`edits.${ka}` in r.entries && r.entries[`edits.${ka}`] === undefined);
});

t("carry: depth and bake go to the upscaled picture, the alignment does not", () => {
  const raw = { auto: { [ka]: { map: A, depth: "a_depth.png", align: { sx: 2 }, baked: { tag: "x" } } } };
  const { entries, resize } = carryPatch(raw, A, B, { w: 1024, h: 1024 });
  assert.equal(entries[`auto.${kb}.map`], B);
  assert.equal(entries[`auto.${kb}.depth`], "a_depth.png");
  assert.deepEqual(entries[`auto.${kb}.baked`], { tag: "x" });
  assert.ok(!(`auto.${kb}.align` in entries));
  assert.equal(resize, null);
  // the new picture's own depth is never overwritten
  assert.deepEqual(carryPatch({ auto: { ...raw.auto, [kb]: { map: B, depth: "own.png" } } }, A, B, { w: 1, h: 1 }).entries, {});
  // same key: nothing
  assert.deepEqual(carryPatch(raw, A, `${A}?v=3`, { w: 1, h: 1 }).entries, {});
});

t("carry: an edit layer is copied on the same grid, resized on another", () => {
  const ed = { path: "ed.png", rev: 3, w: 1024, h: 512 };
  assert.equal(carryPatch({ edits: { [ka]: ed } }, A, B, { w: 1024, h: 512 }).entries[`edits.${kb}`], ed);
  const r = carryPatch({ edits: { [ka]: ed } }, A, B, { w: 2048, h: 1024 });
  assert.ok(!(`edits.${kb}` in r.entries));
  assert.deepEqual(r.resize, { entry: ed, w: 2048, h: 1024 });
  assert.equal(carryPatch({ edits: { [ka]: ed, [kb]: { path: "own" } } }, A, B, { w: 2048, h: 1024 }).resize, null);
});

t("resizeEditTiles: nearest texel, blank stays blank", () => {
  const w = 100, h = 70, E = new EditLayer(w, h);
  const put = (x, y, v, wt) => { const d = E.ensure(Math.floor(y / TILE) * E.tw + Math.floor(x / TILE)); const j = (y % TILE) * TILE + (x % TILE); d.v[j] = v; d.w[j] = wt; };
  put(10, 10, BIAS + 500, 200); put(90, 65, BIAS - 300, 0);
  const out = EditLayer.fromList(200, 140, resizeEditTiles(E.prune().toList(), w, h, 200, 140));
  const get = (x, y) => { const d = out.tiles.get(Math.floor(y / TILE) * out.tw + Math.floor(x / TILE)); const j = (y % TILE) * TILE + (x % TILE); return d ? [d.v[j], d.w[j]] : [BIAS, 0]; };
  for (const [x, y] of [[20, 20], [21, 21]]) assert.deepEqual(get(x, y), [BIAS + 500, 200]);
  for (const [x, y] of [[180, 130], [181, 131]]) assert.deepEqual(get(x, y), [BIAS - 300, 0]);
  assert.deepEqual(get(100, 60), [BIAS, 0]);
  assert.deepEqual(resizeEditTiles([], w, h, 10, 10), []);
});

// ---- 2026-12-09: a realign's new version is followed by the scenes still on the old one (followPatch / followNewVersion)
const OLD = "worlds/w/ai-depth/a-webp/a.generative-r1_depth.png", NEW = "worlds/w/ai-depth/a-webp/a.generative-r2_depth.png";

t("follow: a map stored on the old version (auto) moves to the new one with identity alignment", () => {
  const raw = { auto: { [ka]: { map: A, depth: OLD, align: identityAlign(OLD) } } };
  const { entries, maps, cleared } = followPatch(raw, [A], OLD, NEW);
  assert.deepEqual(maps, [A]); assert.equal(cleared, false);
  assert.deepEqual(entries, attachPatch(raw, A, NEW).entries);
  assert.equal(entries[`auto.${ka}.depth`], NEW);
  assert.deepEqual(entries[`auto.${ka}.align`], identityAlign(NEW));
});

t("follow: the scene-wide field on the old version moves too (emptied, the map's own entry takes the new one)", () => {
  const r = followPatch({ depth: OLD }, [A], `${OLD}?v=3`, NEW);
  assert.deepEqual(r.maps, [A]); assert.equal(r.cleared, true);
  assert.equal(r.entries.depth, ""); assert.equal(r.entries[`auto.${ka}.depth`], NEW);
});

t("follow: nothing stored (ai-gen's index answered) = pinned to the new version, so every client reloads", () => {
  const r = followPatch(undefined, [A], OLD, NEW);
  assert.deepEqual(r.maps, [A]); assert.equal(r.entries[`auto.${ka}.depth`], NEW);
});

t("follow: maps on another depth, a winning scene-wide field, the same version, or no old version: untouched", () => {
  const empty = { entries: {}, maps: [], cleared: false };
  assert.deepEqual(followPatch({ auto: { [ka]: { map: A, depth: "maps/own_depth.png" } } }, [A], OLD, NEW), empty);
  assert.deepEqual(followPatch({ depth: "maps/picked.png", auto: { [ka]: { map: A, depth: OLD } } }, [A], OLD, NEW), empty, "the field wins over auto");
  assert.deepEqual(followPatch({ auto: { [ka]: { map: A, depth: OLD } } }, [A], OLD, OLD), empty);
  assert.deepEqual(followPatch({ auto: { [ka]: { map: A, depth: OLD } } }, [A], "", NEW), empty);
  assert.deepEqual(followPatch({ auto: { [ka]: { map: A, depth: OLD } } }, [], OLD, NEW), empty);
  // another map's sidecar in the field does not count (findDepth: stale), the map's own entry does
  const r = followPatch({ depth: "maps/b_depth.webp", auto: { [ka]: { map: A, depth: OLD } } }, [A], OLD, NEW, { foreign: foreignSidecar });
  assert.deepEqual(r.maps, [A]); assert.equal(r.cleared, false); assert.ok(!("depth" in r.entries));
});

t("follow: a bake stays (it keeps winning; the new version lies under it for undo bake); edits stay", () => {
  const baked = { path: "b.png", tag: "b1", prev: { edits: { path: "e0.png" }, baked: null } }, ed = { path: "e1.png" };
  const raw = { auto: { [ka]: { map: A, depth: OLD, baked } }, edits: { [ka]: ed } };
  const { entries, maps } = followPatch(raw, [A], OLD, NEW);
  assert.deepEqual(maps, [A]);
  assert.ok(!(`auto.${ka}.baked` in entries) && !(`edits.${ka}` in entries));
  assert.equal(entries[`auto.${ka}.depth`], NEW);
  // attachPatch without keepBake is unchanged (a new map from "Generate depth" undoes the bake, as before)
  assert.equal(attachPatch(raw, A, NEW).unbaked, true);
});

t("follow: two levels of the same picture's key in one scene, only those on the old version", () => {
  const C = "maps/c.webp", kc = mapKey(C);
  const raw = { auto: { [ka]: { map: A, depth: OLD }, [kc]: { map: C, depth: "maps/c_depth.png" } } };
  const r = followPatch(raw, [A, C, A], OLD, NEW);
  assert.deepEqual(r.maps, [A]); assert.ok(!(`auto.${kc}.depth` in r.entries));
});

// followNewVersion: the hook's handler (GM; every scene of the world; one update per scene that follows)
{
  const { followNewVersion, sceneMaps } = await import("../scripts/map-depth.mjs");
  globalThis.game = { user: { isGM: true } };
  const MOD = "moinens-map-parallax", C = "maps/c.webp";
  const lv = (...srcs) => ({ contents: srcs.map((src) => ({ background: { src } })) });
  const scenes = [
    { name: "on old", levels: lv(A, C), flags: { [MOD]: { auto: { [ka]: { map: A, depth: OLD } } } } },
    { name: "other depth", levels: lv(A), flags: { [MOD]: { auto: { [ka]: { map: A, depth: "maps/own_depth.png" } } } } },
    { name: "other picture", levels: lv(C), flags: {} },
    { name: "no levels", background: { src: A }, flags: { [MOD]: { depth: OLD } } }
  ];
  const writes = [], keyOf = (src) => (src === A ? "KEY-A" : "KEY-C");
  const go = (data, o = {}) => followNewVersion(MOD, data, { scenes, keyOf, write: async (sc, e) => { writes.push([sc.name, e]); }, ...o });
  let k = 0;
  const run = async () => {
    assert.deepEqual(sceneMaps(scenes[0]), [A, C]); assert.deepEqual(sceneMaps(scenes[3]), [A]);
    assert.equal(await go({ key: "KEY-A", depth: NEW, of: OLD }), 2);
    assert.deepEqual(writes.map((w) => w[0]), ["on old", "no levels"]);
    assert.equal(writes[0][1][`auto.${ka}.depth`], NEW);
    // (an ai-gen "..._depth.png" in the scene-wide field is another picture's sidecar to findDepth: stale, the index answered;
    // the map is pinned to the new version, which wins over the stale field)
    assert.equal(writes[1][1][`auto.${ka}.depth`], NEW); assert.ok(!("depth" in writes[1][1]));
    writes.length = 0;
    assert.equal(await go({ key: "KEY-A", depth: NEW }), 0, "a save without `of` (a first map, another run): nothing");
    globalThis.game.user.isGM = false;
    assert.equal(await go({ key: "KEY-A", depth: NEW, of: OLD }), 0, "players never write");
    globalThis.game.user.isGM = true;
    assert.equal(await go({ key: "KEY-A", depth: NEW, of: OLD }, { keyOf: () => null }), 0, "no ai-gen key: nothing");
    assert.equal(writes.length, 0);
    k = 1;
  };
  await run();
  assert.equal(k, 1);
  n++;
}

console.log(`ok test-map-depth (${n})`);
