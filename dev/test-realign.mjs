// node dev/test-realign.mjs — bughunt 6 (BH6-MPX3): "Align again" (the scene tab's button, api.realign) wrote
// {align: undefined, auto: undefined}: the WHOLE per-map `auto` entry went, and with it every map's bake (auto.<map>.baked, which
// also stashes the edits the bake replaced in baked.prev): the map silently fell back to the generated depth and the painted
// edits were no longer referenced anywhere ("undo bake" gone too). core.mjs forgetAutoPatch keeps the bakes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { forgetAutoPatch, mapKey, autoEntryOf, pickAlign } from "../scripts/core.mjs";
import { bakedOf } from "../scripts/depth-shape-core.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

/** flagPatch's effect on the stored flag (sync/lib.mjs: each relPath becomes exactly the value; undefined deletes it). */
function applyPatch(raw, entries) {
  const out = structuredClone(raw);
  for (const [rel, v] of Object.entries(entries)) {
    const ks = rel.split("."), last = ks.pop();
    let o = out;
    for (const k of ks) o = o[k] && typeof o[k] === "object" ? o[k] : (o[k] = {});
    if (v === undefined) delete o[last]; else o[last] = v;
  }
  return out;
}

const A = "worlds/w/maps/a.webp", B = "worlds/w/maps/b.webp";
const ka = mapKey(A), kb = mapKey(B);
const align = { sx: 1.01, sy: 1, tx: 3, ty: -2, score: 0.8, base: 0.7, auto: true };
const raw = {
  enabled: true, align: { sx: 1, sy: 1, tx: 1, ty: 1 },
  auto: {
    [ka]: { map: A, depth: "worlds/w/maps/a_depth.webp", align: { ...align, depth: "worlds/w/maps/a_depth.webp" },
      baked: { path: "worlds/w/mmpx/bake-a.png", ground: 0.4, w: 64, h: 64, at: 5, by: "gm", tag: "5", prev: { edits: { path: "worlds/w/mmpx/e-a.png", rev: 4 }, baked: null } } },
    [kb]: { map: B, depth: "worlds/w/maps/b_depth.webp", align: { ...align, depth: "worlds/w/maps/b_depth.webp" } }
  }
};

t("the old patch lost the bake (what the button did before)", () => {
  const after = applyPatch(raw, { align: undefined, auto: undefined });
  assert.equal(bakedOf(after, A), null);
});

t("forgetAutoPatch: every map's alignment and found depth and the scene-wide alignment go; a map's bake stays whole", () => {
  const after = applyPatch(raw, forgetAutoPatch(raw));
  assert.equal(after.align, undefined);
  for (const src of [A, B]) {
    const e = autoEntryOf(after, src);
    assert.equal(e.depth, ""); assert.equal(e.align, null);
    assert.equal(pickAlign(after, src, `${src.replace(".webp", "")}_depth.webp`).needsAlign, true, "measured again");
  }
  const bk = bakedOf(after, A);
  assert.ok(bk, "the bake of map A is kept");
  assert.equal(bk.path, "worlds/w/mmpx/bake-a.png");
  assert.deepEqual(bk.prev.edits, { path: "worlds/w/mmpx/e-a.png", rev: 4 }, "with the edits it stashed (undo bake)");
  assert.equal(after.auto[kb], undefined, "a map without a bake: its entry goes");
  assert.equal(after.enabled, true);
});

t("no auto values / an odd one: the whole key goes (as before)", () => {
  assert.deepEqual(forgetAutoPatch({}), { align: undefined, auto: undefined });
  assert.deepEqual(forgetAutoPatch({ auto: "x" }), { align: undefined, auto: undefined });
  assert.deepEqual(Object.keys(forgetAutoPatch({ auto: { m1: null } })), ["align", "auto.m1"]);
});

t("wiring: the tab's button and api.realign use it (no whole-`auto` delete left)", () => {
  for (const f of ["main.mjs", "scene-config.mjs"]) {
    const src = readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8");
    assert.match(src, /forgetAutoPatch\(scene\.flags\?\.\[MODULE_ID\]\)/, f);
    assert.doesNotMatch(src, /auto: undefined/, f);
  }
});

console.log(`test-realign: ${n} ok`);
