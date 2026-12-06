// node dev/test-map-depth.mjs — a scene map's depth made or carried over by ai-gen (scripts/map-depth-core.mjs, 2026-12-04).
import assert from "node:assert/strict";
import { identityAlign, rootEdits, attachPatch, carryPatch, resizeEditTiles } from "../scripts/map-depth-core.mjs";
import { mapKey } from "../scripts/core.mjs";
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

console.log(`ok test-map-depth (${n})`);
