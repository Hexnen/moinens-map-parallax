// node dev/test-depth-shape.mjs — depth painting phase 3, pure parts (scripts/depth-shape-core.mjs, scripts/depth-io.mjs PNG16 on ai-gen's api.imgLib, the worker's
// bake / clean-up jobs; dev/depth-paint.md §13): footprints with roofs, the ramp, stamps, stamping a field into the tower, the
// painters' lock, versions, "generated again", offsets, the baked map entry, the 16-bit PNG.
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import { deflateSync, inflateSync } from "node:zlib";
import {
  polyField, rectField, rampField, stampField, fieldRow, stampFieldRows, rampShare, polyArea, builtinStamp, stampFromRgba, stampSize,
  lockState, LOCK_STALE_MS, versionList, genChanged, withoutOffsets, bakedOf, editFileKey, bakePath, cleanStamps, addStamp, stampLabel,
  STAMPS_MAX, stampKey, mergeStamps, stampUpdate
} from "../scripts/depth-shape-core.mjs";
import {
  EditLayer, BIAS, DSCALE, LUT, H16, TILE_N, to16, histOf, editedHeight, nextEntry, KEEP
} from "../scripts/depth-edit-core.mjs";
import { mapKey } from "../scripts/core.mjs";
import { img } from "./aigen-libs.mjs";
import { readFileSync } from "node:fs";
import { handle, cleanBytes, CLEAN_SPAN, NO_CANVAS, encodePng16, decodePng16, resample16 } from "../scripts/depth-io.mjs";
// (ai-gen's PNG code and D230 rounding, api.imgLib: what the bake and the baked-depth reader use)
const { crc32, quantizeDepth16, DEPTH_BITS, DEPTH_PNG_FILTER, PNG_FILTER } = img;

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

/** f / t of a whole field as maps keyed "x,y". */
function sample(F) {
  const R = F.rect, f = new Float32Array(R.w), tt = new Float32Array(R.w), out = new Map();
  for (let y = R.y; y < R.y + R.h; y++) { fieldRow(F, y, f, tt); for (let i = 0; i < R.w; i++) if (f[i] > 0) out.set(`${R.x + i},${y}`, { f: f[i], t: tt[i] }); }
  return out;
}
function tower(w, h, fn, g = 0.2) {
  const G16 = new Uint16Array(w * h), B16 = new Uint16Array(w * h), q = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const j = y * w + x, v = to16(fn(x, y)); G16[j] = v; B16[j] = v; q[j] = LUT[v]; }
  const touched = new Set();
  return { E: new EditLayer(w, h), G16, B16, q, w, h, ground: g, hist: histOf(q), touched, touch: (i) => touched.add(i) };
}

await t("rect footprint, flat roof: every texel centre inside at the eave, none outside; soft edge inside the outline", () => {
  const F = rectField({ x: 10, y: 20 }, { x: 40, y: 30 }, { roof: "flat", eave: 0.5, rise: 0.2, feather: 0, w: 100, h: 100 });
  const s = sample(F);
  assert.equal(s.size, 30 * 10);
  for (const v of s.values()) { assert.equal(v.f, 1); near(v.t, 0.5, 1e-7); }
  assert.ok(s.has("10,20") && s.has("39,29") && !s.has("40,29") && !s.has("9,25"));
  const S = sample(rectField({ x: 10, y: 20 }, { x: 40, y: 30 }, { roof: "flat", eave: 0.5, feather: 3, w: 100, h: 100 }));
  assert.ok(S.get("10,25").f < 0.2 && S.get("25,25").f === 1);   // (the outline stays the outer limit)
  assert.equal(S.size, 300);
  // clipped to the grid, degenerate = null
  assert.equal(rectField({ x: -10, y: -10 }, { x: 5, y: 5 }, { eave: 0.3, w: 100, h: 100 }).rect.x, 0);
  assert.equal(rectField({ x: 5, y: 5 }, { x: 5, y: 9 }, { eave: 0.3, w: 100, h: 100 }), null);
  assert.equal(polyField({ pts: [{ x: 1, y: 1 }, { x: 5, y: 5 }], eave: 0.3, w: 10, h: 10 }), null);
});

await t("gable: the ridge runs along the longer side at eave + rise, the long sides at the eave", () => {
  const F = rectField({ x: 0, y: 0 }, { x: 60, y: 20 }, { roof: "gable", eave: 0.4, rise: 0.2, w: 100, h: 100 }), s = sample(F);
  near(s.get("30,9").t, 0.4 + 0.2 * (1 - 0.5 / 10), 1e-5);
  near(s.get("30,0").t, 0.4 + 0.2 * (0.5 / 10), 1e-5);
  near(s.get("5,9").t, s.get("55,9").t, 1e-6);                 // (constant along the ridge)
  const V = sample(rectField({ x: 0, y: 0 }, { x: 20, y: 60 }, { roof: "gable", eave: 0.4, rise: 0.2, w: 100, h: 100 }));
  near(V.get("9,30").t, V.get("9,5").t, 1e-6);                 // a tall rect: the ridge runs along y
  // rise 0 = flat
  assert.equal(rectField({ x: 0, y: 0 }, { x: 60, y: 20 }, { roof: "gable", eave: 0.4, rise: 0, w: 100, h: 100 }).roof, "flat");
});

await t("hip: eave + rise x (distance to the outline / half the shorter side); corners slope two ways", () => {
  const F = rectField({ x: 0, y: 0 }, { x: 60, y: 20 }, { roof: "hip", eave: 0.4, rise: 0.2, w: 100, h: 100 }), s = sample(F);
  assert.equal(F.dMax, 10);
  near(s.get("30,9").t, 0.4 + 0.2 * (9.5 / 10), 1e-5);
  near(s.get("2,9").t, 0.4 + 0.2 * (2.5 / 10), 1e-5);          // the hip end
  near(s.get("0,0").t, 0.4 + 0.2 * (0.5 / 10), 1e-5);
  // a polygon's deepest point is found by sampling: an L-shape's dMax is about half its arm width
  const L = polyField({ pts: [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 60 }, { x: 0, y: 60 }], roof: "hip", eave: 0.4, rise: 0.2, w: 100, h: 100 });
  assert.ok(L.dMax > 9 && L.dMax < 15, String(L.dMax));
  const sl = sample(L);
  assert.ok(!sl.has("40,40") && sl.has("10,50") && sl.has("50,10"));
});

await t("polygon: even-odd inside test (a triangle), area sign either way", () => {
  const pts = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 40 }];
  assert.equal(polyArea(pts), 800); assert.equal(polyArea([...pts].reverse()), -800);
  const s = sample(polyField({ pts, roof: "flat", eave: 0.3, w: 64, h: 64 }));
  assert.ok(s.has("5,5") && s.has("30,5") && !s.has("30,30"));
  assert.ok(Math.abs(s.size - 800) < 45, String(s.size));
});

await t("ramp: heights from start to end (linear, smooth, steps), a band of the radius, flat ends", () => {
  const o = { a: { x: 10, y: 50 }, b: { x: 90, y: 50 }, ha: 0.2, hb: 0.6, r: 6, soft: 0, w: 100, h: 100 };
  const s = sample(rampField(o));
  near(s.get("10,50").t, 0.2 + 0.4 * (0.5 / 80), 1e-6);
  near(s.get("49,50").t, 0.2 + 0.4 * (39.5 / 80), 1e-6);
  assert.ok(s.has("50,55") && !s.has("50,57") && !s.has("9,50") && !s.has("90,50"));
  const sm = rampField({ ...o, curve: "smooth" });
  near(rampShare(sm, 0.5), 0.5); near(rampShare(sm, 0.1), 0.028); near(rampShare(sm, 1.4), 1);
  const st = rampField({ ...o, curve: "steps", steps: 4 }), S = sample(st);
  assert.deepEqual([0.1, 0.3, 0.6, 0.99].map((x) => rampShare(st, x)), [0, 1 / 3, 2 / 3, 1]);
  assert.equal(new Set([...S.values()].map((v) => v.t.toFixed(5))).size, 4);
  assert.equal(rampField({ ...o, b: { x: 10.2, y: 50 } }), null);
  // soft sides
  const soft = sample(rampField({ ...o, soft: 1 }));
  assert.ok(soft.get("50,50").f > 0.95 && soft.get("50,54").f < 0.5 && soft.get("50,54").f > 0);
});

await t("stamps: built-in pictures, a picture from RGBA, size kept within STAMP_SIDE, the field turned", () => {
  const dome = builtinStamp("dome", 64), cone = builtinStamp("cone", 64), pyr = builtinStamp("pyramid", 64);
  assert.ok(dome.lum[32 * 64 + 32] > 0.99 && dome.alpha[0] === 0 && cone.lum[32 * 64 + 32] > 0.97 && pyr.alpha[0] === 1);
  const s = sample(stampField({ img: dome, c: { x: 50, y: 50 }, R: 20, base: 0.3, rise: 0.2, w: 100, h: 100 }));
  near(s.get("50,50").t, 0.5, 0.005);
  assert.ok(!s.has("50,71") && !s.has("50,28"));
  // a picture: left half white / opaque, right half transparent; turned 180 degrees the halves swap
  const rgba = new Uint8Array(8 * 4 * 4);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) { const j = (y * 8 + x) * 4; rgba.set(x < 4 ? [255, 255, 255, 255] : [0, 0, 0, 0], j); }
  const img = stampFromRgba(rgba, 8, 4);
  assert.deepEqual([img.w, img.h, img.lum[0], img.alpha[7]], [8, 4, 1, 0]);
  const a = sample(stampField({ img, c: { x: 50, y: 50 }, R: 16, base: 0.3, rise: 0.2, angle: 0, w: 100, h: 100 }));
  const b = sample(stampField({ img, c: { x: 50, y: 50 }, R: 16, base: 0.3, rise: 0.2, angle: 180, w: 100, h: 100 }));
  assert.ok(a.has("40,50") && !a.has("60,50") && b.has("60,50") && !b.has("40,50"));
  assert.deepEqual(stampSize(1024, 512), { w: 256, h: 128 }); assert.deepEqual(stampSize(100, 50), { w: 100, h: 50 });
});

await t("a field stamped into the tower: target exactly (weight 255) where covered, soft weights at the edge, undo copies", () => {
  const T = tower(128, 128, (x) => 0.2 + 0.001 * x, 0.2);
  const F = rectField({ x: 10, y: 10 }, { x: 74, y: 40 }, { roof: "flat", eave: 0.6, feather: 4, w: 128, h: 128 });
  const r1 = stampFieldRows(T, F, F.rect.y, F.rect.y + 10), r2 = stampFieldRows(T, F, F.rect.y + 10, F.rect.y + F.rect.h);
  assert.equal(r1.n + r2.n, F.rect.w * F.rect.h);
  const j = 25 * 128 + 40, tile = T.E.tiles.get(0);
  near(T.B16[j], to16(0.6), H16 / DSCALE); assert.equal(T.q[j], LUT[T.B16[j]]);   // (exact to the edit layer's step, 1/DSCALE)
  assert.equal(tile.w[25 * 64 + 40], 255); assert.equal(tile.v[25 * 64 + 40], BIAS + Math.round(0.4 * DSCALE));
  const e = 25 * 128 + 10, we = tile.w[25 * 64 + 10];
  assert.ok(we > 0 && we < 128, String(we));
  near(T.B16[e] / H16, editedHeight(T.G16[e] / H16, tile.v[25 * 64 + 10], we, 0.2), 1 / H16);
  assert.deepEqual([...T.touched].sort(), [0, 1]);
  assert.deepEqual([...T.hist], [...histOf(T.q)]);
  assert.equal(T.B16[5 * 128 + 5], T.G16[5 * 128 + 5]);
  // a stamp below the ground (a pit stamp: base under the ground) stops at the pit floor (ground - 0.3)
  const P = tower(64, 64, () => 0.5, 0.5), pit = rectField({ x: 0, y: 0 }, { x: 64, y: 64 }, { roof: "flat", eave: 0.05, w: 64, h: 64 });
  stampFieldRows(P, pit, 0, 64);
  near(P.B16[100] / H16, 0.2, 2 / H16);
});

await t("the painters' lock (MPX-3 lease view): free, mine (this page), another page's, lapsed = free, old {user, at} = free", () => {
  const rec = (page, user = "u1") => ({ page, user, until: 1e7, gen: 1, born: 5 });
  assert.deepEqual(lockState(null, "p1"), { state: "free", user: "" });
  assert.deepEqual(lockState({ rec: null, live: false }, "p1"), { state: "free", user: "" });
  assert.deepEqual(lockState({ rec: rec("p1"), live: true }, "p1"), { state: "mine", user: "u1" });
  assert.deepEqual(lockState({ rec: rec("p2", "u2"), live: true }, "p1"), { state: "other", user: "u2" });
  // a second tab of the same GM is another painter (P1: per page, not per user)
  assert.deepEqual(lockState({ rec: rec("p2", "u1"), live: true }, "p1"), { state: "other", user: "u1" });
  assert.equal(lockState({ rec: rec("p2", "u2"), live: false }, "p1").state, "free");
  // the record of the old soft lock ({user, at}) is never live
  assert.equal(lockState({ rec: { user: "u2", at: 1 }, live: false }, "p1").state, "free");
  assert.equal(lockState({ rec: { user: "u2", at: 1 }, live: true }, "p1").state, "free");
  assert.ok(LOCK_STALE_MS > 2 * 30000);
});

await t("versions, generated again, offsets", () => {
  let e = null;
  for (let k = 0; k < 8; k++) e = nextEntry(e, { path: k === 6 ? "" : `p${k}`, rev: k + 1, slot: k % 7, w: 10, h: 5, gen: { path: "d.png", rev: null }, by: "u", at: 100 + k });
  const V = versionList(e);
  assert.equal(V.length, 1 + KEEP); assert.equal(V[0].current, true); assert.equal(V[0].path, "p7");
  assert.equal(V[1].empty, true); assert.equal(V[2].path, "p5");
  assert.deepEqual(versionList(null), []);
  assert.equal(genChanged(e, { path: "d.png", rev: null }), false);
  assert.equal(genChanged(e, { path: "d2.png", rev: null }), true);
  assert.equal(genChanged(e, { path: "d.png", rev: 5 }), true);
  assert.equal(genChanged({ ...e, gen: null }, { path: "x" }), false);
  const tl = { v: new Uint16Array(TILE_N).fill(BIAS), w: new Uint8Array(TILE_N) };
  tl.v[3] = BIAS + 100; tl.v[4] = BIAS + 200; tl.w[4] = 255;
  const o = withoutOffsets(tl);
  assert.deepEqual([o.v[3], o.v[4], o.w[4]], [BIAS, BIAS + 200, 255]);
  tl.w[4] = 0;
  assert.equal(withoutOffsets(tl), null);
});

await t("the baked map entry (per map), its file key and path", () => {
  const src = "maps/a.webp?x=1", key = mapKey(src);
  const raw = { auto: { [key]: { map: "maps/a.webp", baked: { path: "worlds/w/b.png", ground: 0.2235, w: 10, h: 5, at: 46655, prev: { edits: { path: "e" } } } } } };
  const b = bakedOf(raw, src);
  assert.equal(b.path, "worlds/w/b.png"); assert.equal(b.tag, (46655).toString(36)); assert.deepEqual(b.prev.edits, { path: "e" });
  assert.equal(bakedOf(raw, "maps/other.webp"), null);
  assert.equal(bakedOf({ auto: { [key]: { map: "maps/zzz.webp", baked: { path: "x" } } } }, src), null);
  assert.equal(editFileKey("mk", { source: "baked", tag: "abc" }), "mk-babc");
  assert.equal(editFileKey("mk", { source: "file" }), "mk");
  assert.equal(bakePath("w", "S", "mk", "t1"), "worlds/w/moinens-map-parallax/baked/S-mk-t1.png");
});

await t("stamp list: clean, newest first, no duplicates, built-ins never stored", () => {
  assert.deepEqual(cleanStamps(["a.png", " a.png ", "", 3, "builtin:dome", "b.png"]), ["a.png", "b.png"]);
  assert.deepEqual(addStamp(["a.png", "b.png"], "b.png"), ["b.png", "a.png"]);
  assert.equal(addStamp(Array.from({ length: 40 }, (_, i) => `s${i}.png`), "n.png").length, STAMPS_MAX);
  assert.equal(stampLabel("builtin:cone"), "cone"); assert.equal(stampLabel("worlds/w/stamps/Tower Top.webp"), "Tower Top");
});

await t("stamp list (MPX-5): two GMs adding at once both survive; per-key writes, never the whole list", () => {
  // a tiny model of Foundry's update with dotted keys on one document's flags (merge per key; the deletion operator removes)
  const DEL = Symbol("del");
  const apply = (doc, upd) => {
    for (const [p, v] of Object.entries(upd)) {
      const parts = p.split("."), last = parts.pop();
      let o = doc; for (const k of parts) o = (o[k] ??= {});
      if (v === DEL) delete o[last]; else o[last] = v;
    }
  };
  const M = "mod", legacy = ["old/a.png", "old/b.png"];
  const gmA = {}, gmB = {}, flags = (u) => u.flags?.[M]?.stamps;
  // both read their (empty) own flag before either write lands; the two updates touch different documents and keys
  const uA = stampUpdate(M, flags(gmA), "w/x.png", 100, DEL), uB = stampUpdate(M, flags(gmB), "w/y.png", 101, DEL);
  assert.deepEqual(Object.keys(uA), [`flags.${M}.stamps.${stampKey("w/x.png")}`]);
  apply(gmA, uA); apply(gmB, uB);
  assert.deepEqual(mergeStamps(legacy, [flags(gmA), flags(gmB)]), ["w/y.png", "w/x.png", "old/a.png", "old/b.png"]);
  // the old whole-list write lost one: each GM wrote addStamp(list he read, his path)
  const read = legacy; let world = addStamp(read, "w/x.png"); world = addStamp(read, "w/y.png");
  assert.ok(!world.includes("w/x.png"));
  // the same GM on two tabs: two keys on his own document, both kept
  apply(gmA, stampUpdate(M, {}, "w/z.png", 102, DEL));
  assert.deepEqual(mergeStamps([], [flags(gmA)]), ["w/z.png", "w/x.png"]);
  // re-adding moves it to the top (same key, newer time), legacy duplicates and built-ins dropped, bad entries ignored
  apply(gmA, stampUpdate(M, flags(gmA), "w/x.png", 200, DEL));
  assert.deepEqual(Object.keys(flags(gmA)).length, 2);
  assert.deepEqual(mergeStamps(["w/z.png", "builtin:dome"], [flags(gmA), { bad: { path: 3 }, b2: "x", b3: { path: "builtin:cone", at: 9 } }, null, []]),
    ["w/x.png", "w/z.png"]);
  // the own flag stays at most STAMPS_MAX: the oldest own entries are deleted in the same update
  const big = {};
  for (let i = 0; i < STAMPS_MAX; i++) apply(big, stampUpdate(M, flags(big), `p${i}.png`, i, DEL));
  const u = stampUpdate(M, flags(big), "new.png", 999, DEL);
  assert.equal(u[`flags.${M}.stamps.${stampKey("p0.png")}`], DEL);
  apply(big, u);
  assert.equal(Object.keys(flags(big)).length, STAMPS_MAX);
  assert.equal(mergeStamps([], [flags(big)])[0], "new.png");
  // keys: no dots or slashes, stable, distinct
  for (const p of ["a/b.c.png", "worlds/w x/é.webp"]) assert.match(stampKey(p), /^s[0-9a-z]+$/);
  assert.equal(stampKey(" a.png "), stampKey("a.png")); assert.notEqual(stampKey("a.png"), stampKey("b.png"));
});

await t("PNG16: round trip exact (odd sizes, extremes), the zlib stream valid, CRCs right", async () => {
  const w = 37, h = 11, v = new Uint16Array(w * h);
  for (let i = 0; i < v.length; i++) v[i] = (i * 7919 + (i % 3 ? 0 : 65535)) & 0xffff;
  v[0] = 0; v[1] = 65535;
  const png = await encodePng16(v, w, h, { bits: 16, filter: PNG_FILTER.sub }), d = await decodePng16(png);   // the pre-D270 bake
  assert.deepEqual([d.w, d.h], [w, h]); assert.deepEqual([...d.v], [...v]);
  // IHDR: 16-bit grey; IDAT inflates with Node's zlib to h rows of 1 + 2w bytes
  const dv = new DataView(png.buffer, png.byteOffset);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20), png[24], png[25]], [w, h, 16, 0]);
  const idatLen = dv.getUint32(33), raw = inflateSync(png.subarray(41, 41 + idatLen));
  assert.equal(raw.length, h * (1 + 2 * w));
  assert.equal(dv.getUint32(29), (crc32(png.subarray(12, 29)) ^ 0xffffffff) >>> 0);
  assert.equal(await decodePng16(new Uint8Array(10)), null);
});

await t("PNG16 D270: default = 12 bits replicated in 16, filter Up; error <= half a 12-bit step; idempotent; input untouched", async () => {
  assert.equal(DEPTH_BITS, 12); assert.equal(DEPTH_PNG_FILTER, PNG_FILTER.up);
  const w = 300, h = 7, v = new Uint16Array(w * h);
  for (let i = 0; i < v.length; i++) v[i] = (i * 7919 + 13) & 0xffff;
  v[0] = 0; v[1] = 65535; v[2] = 8; v[3] = 65527;
  const keep = v.slice(), png = await encodePng16(v, w, h), d = await decodePng16(png);
  assert.deepEqual([...v], [...keep]);
  let max = 0;
  for (let i = 0; i < v.length; i++) max = Math.max(max, Math.abs(d.v[i] - v[i]));
  assert.ok(max <= 8, `max error ${max}`);
  assert.equal(d.v[0], 0); assert.equal(d.v[1], 65535);
  assert.deepEqual([...quantizeDepth16(d.v.slice())], [...d.v]);   // on the 12-bit lattice: re-baking a 12-bit bake changes nothing
  const raw = inflateSync(png.subarray(41, 41 + new DataView(png.buffer, png.byteOffset).getUint32(33)));
  for (let y = 0; y < h; y++) assert.equal(raw[y * (1 + 2 * w)], 2);   // every row "Up"
  // old bakes (16 bit, Sub) still read exactly
  const old = await encodePng16(keep, w, h, { bits: 16, filter: PNG_FILTER.sub });
  assert.deepEqual([...(await decodePng16(old)).v], [...keep]);
});

await t("PNG16 D271 (2026-12-02): the bake IS ai-gen's coder and rounding (api.imgLib), no copy left here", async () => {
  const w = 19, h = 6, v = Uint16Array.from({ length: w * h }, (_, i) => (i * 4099 + 7) & 0xffff);
  assert.deepEqual([...(await encodePng16(v, w, h))], [...(await img.encodeDepthPng16Samples(v, w, h))]);
  const io = readFileSync(new URL("../scripts/depth-io.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(io, /function (quantizeDepth16|encodePng|crc32|deflate|inflate)|Math\.round\(\(Math\.round\(/, "no PNG writer / rounding of our own");
  for (const f of ["png16.mjs", "vendor/aigen-img/png.mjs", "vendor/aigen-img/worker-client.mjs"]) {
    assert.throws(() => readFileSync(new URL(`../scripts/${f}`, import.meta.url)), /ENOENT/, `${f} is gone`);
  }
});

await t("PNG16: every row filter decodes (a file written by another tool), 8-bit greyscale refused", async () => {
  const w = 5, h = 5, v = new Uint16Array(w * h).map((_, i) => (i * 3001) & 0xffff), row = 2 * w;
  const bytes = (y) => { const b = new Uint8Array(row); for (let x = 0; x < w; x++) { b[2 * x] = v[y * w + x] >> 8; b[2 * x + 1] = v[y * w + x] & 255; } return b; };
  const raw = new Uint8Array(h * (row + 1));
  let prev = new Uint8Array(row);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const cur = bytes(y), f = y % 5, o = y * (row + 1);
    raw[o] = f;
    for (let x = 0; x < row; x++) {
      const a = x >= 2 ? cur[x - 2] : 0, up = prev[x], c = x >= 2 ? prev[x - 2] : 0;
      const pred = f === 1 ? a : f === 2 ? up : f === 3 ? (a + up) >> 1 : f === 4 ? paeth(a, up, c) : 0;
      raw[o + 1 + x] = (cur[x] - pred) & 255;
    }
    prev = cur;
  }
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length), d = new DataView(out.buffer);
    d.setUint32(0, data.length); for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8); d.setUint32(8 + data.length, (crc32(out.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0); return out;
  };
  const ihdr = new Uint8Array(13), hd = new DataView(ihdr.buffer); hd.setUint32(0, w); hd.setUint32(4, h); ihdr[8] = 16;
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))];
  const file = Buffer.concat(parts);
  assert.deepEqual([...(await decodePng16(file)).v], [...v]);
  ihdr[8] = 8;
  assert.equal(await decodePng16(Buffer.concat([parts[0], chunk("IHDR", ihdr), parts[2], parts[3]])), null);
});

await t("resample16: same size exact; smaller = area average", () => {
  const v = Uint16Array.from([0, 65535, 65535, 0, 0, 0, 65535, 65535]);
  assert.deepEqual([...resample16(v, 4, 2, 4, 2)].map((x) => Math.round(x * 65535)), [...v]);
  const s = resample16(v, 4, 2, 2, 1);
  near(s[0], 0.25, 1e-6); near(s[1], 0.75, 1e-6);
});

await t("worker jobs: the bake's PNG decodes to the very heights; the clean-up bytes", async () => {
  assert.ok(NO_CANVAS.has("encodePng16"));
  const b = Uint16Array.from({ length: 64 * 3 }, (_, i) => i * 300);
  const { png } = await handle("encodePng16", { b, w: 64, h: 3 });
  assert.ok(png instanceof ArrayBuffer);
  assert.deepEqual([...(await decodePng16(png)).v], [...quantizeDepth16(b.slice())]);   // D270: the very heights, rounded to 12 bits
  const d = cleanBytes(Float32Array.of(0.5, 0.5, 0.5, 0.9), Float32Array.of(0.5, 0.45, 0.6, 0.1));
  assert.deepEqual([...d], [128, 128 + Math.round((0.05 / CLEAN_SPAN) * 127), 128 - 127, 255]);
});

console.log(`test-depth-shape: ${n} passed`);
