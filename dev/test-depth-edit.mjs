// node dev/test-depth-edit.mjs — depth painting, pure parts (scripts/depth-edit-core.mjs; dev/depth-paint.md §3, §5, phase 2).
import assert from "node:assert/strict";
import {
  TILE, TILE_N, BIAS, DSCALE, H16, PIT_MAX, KEEP, SLOTS, LUT, EditLayer, editedHeight, encodeRGBA, decodeRGBA, canonMap, toGrid,
  applyEdits, composeRect, changedTiles, clipRect, growRect, unionRect, intersects, mergeRects, histOf, rangeOf, falloff, dabRect,
  dabAmount, dabsAlong, discMedian16, blurRect16, texelEdit, stampRows, restoreTile, trimUndo, cleanBrush, sizeStep, strengthStep,
  editPath, cleanEntry, nextEntry, nextSlot, emptySlot, to16, lowOf, RAISE_RATE, TICK_MS, UNDO_STEPS
} from "../scripts/depth-edit-core.mjs";
import { quantize } from "../scripts/core.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);
const te = (...a) => [...texelEdit(...a)];

/** A small tower: w x h, generated heights from fn(x, y), ground g. */
function tower(w, h, fn, g = 0.2) {
  const G16 = new Uint16Array(w * h), B16 = new Uint16Array(w * h), q = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const j = y * w + x, v = to16(fn(x, y)); G16[j] = v; B16[j] = v; q[j] = LUT[v]; }
  const E = new EditLayer(w, h), touched = new Set();
  return { E, G16, B16, q, w, h, ground: g, hist: histOf(q), touched, touch: (i) => { touched.add(i); } };
}
function stamp(ctx, d) {
  ctx.rect = dabRect(d, ctx.w, ctx.h);
  ctx.blur = d.tool === "smooth" ? blurRect16(ctx.B16, ctx.w, ctx.h, ctx.rect, Math.max(1, Math.round(d.r / 4))) : null;
  return stampRows(ctx, d, ctx.rect.y, ctx.rect.y + ctx.rect.h);
}

t("LUT = core quantize of the same height; to16 round trip", () => {
  for (const v of [0, 0.1, 0.2, 0.5, 0.731, 0.999, 1]) assert.equal(LUT[to16(v)], quantize(v), String(v));
  for (let i = 0; i < 65536; i += 97) assert.equal(LUT[i], quantize(i / H16));
});

t("edited height: offset, target, weight, pit floor", () => {
  const g = 0.2;
  near(editedHeight(0.5, BIAS, 0, g), 0.5);
  near(editedHeight(0.5, BIAS + 0.1 * DSCALE, 0, g), 0.6, 1e-6);
  near(editedHeight(0.5, BIAS + 0.3 * DSCALE, 255, g), 0.5, 1e-6);           // target 0.3 above ground = 0.5
  near(editedHeight(0.3, BIAS + 0.5 * DSCALE, 255, g), 0.7, 1e-6);
  near(editedHeight(0.3, BIAS + 0.5 * DSCALE, 128, g), 0.3 + (128 / 255) * 0.4, 1e-6);
  near(editedHeight(0.3, BIAS - 1 * DSCALE, 0, g), 0, 1e-9);                  // (ground 0.2: never below 0)
  near(editedHeight(0.5, BIAS - 0.6 * DSCALE, 0, 0.5), 0.5 - PIT_MAX, 1e-9);   // P9: at most PIT_MAX under the ground
  near(editedHeight(0.5, BIAS + 2 * DSCALE, 0, g), 1);
});

t("PNG pixels round trip, only edited tiles kept; blank = (128, 0, 0, 255)", () => {
  const E = new EditLayer(150, 70);
  const a = E.ensure(0), b = E.ensure(E.tw + 2);   // tile (2, 1): clipped at the edges
  a.v[5] = 40000; a.w[5] = 0; a.v[TILE + 3] = 1234; a.w[TILE + 3] = 200;
  b.v[0] = BIAS; b.w[0] = 255; b.v[5 * TILE + 20] = 70000 & H16;
  const px = encodeRGBA(E);
  assert.equal(px.length, 150 * 70 * 4);
  assert.deepEqual([...px.slice(0, 4)], [128, 0, 0, 255]);
  const D = decodeRGBA(px, 150, 70);
  assert.deepEqual([...D.tiles.keys()].sort(), [0, E.tw + 2]);
  assert.deepEqual(changedTiles(E, D), []);
  assert.equal(D.tiles.get(0).v[5], 40000); assert.equal(D.tiles.get(0).w[TILE + 3], 200);
  E.tiles.get(0).v[5] = 40001;
  assert.deepEqual(changedTiles(E, D), [0]);
  assert.deepEqual(changedTiles(null, D), [0, E.tw + 2]);
  assert.equal(decodeRGBA(encodeRGBA(new EditLayer(100, 100)), 100, 100).tiles.size, 0);
});

t("tile rects, canonical lookup, grid rects", () => {
  const E = new EditLayer(130, 65);
  assert.equal(E.tw, 3); assert.equal(E.th, 2);
  assert.deepEqual(E.tileRect(2), { x: 128, y: 0, w: 2, h: 64 });
  assert.deepEqual(E.tileRect(5), { x: 128, y: 64, w: 2, h: 1 });
  assert.deepEqual([...canonMap(4, 8)], [1, 3, 5, 7]);
  assert.deepEqual([...canonMap(3, 3)], [0, 1, 2]);
  assert.deepEqual(toGrid({ x: 64, y: 0, w: 64, h: 64 }, { w: 128, h: 64 }, 64, 32), { x: 32, y: 0, w: 32, h: 32 });
});

t("applyEdits: same grid = composeRect; a half-size client samples the canonical texel", () => {
  const w = 128, h = 64, g = 0.2, S = new Float32Array(w * h).fill(0.25);
  const E = new EditLayer(w, h), T = E.ensure(1);
  for (let k = 0; k < TILE_N; k++) { T.v[k] = BIAS + 0.5 * DSCALE; T.w[k] = 255; }
  const q = new Uint8Array(w * h);
  const G16 = new Uint16Array(w * h).fill(to16(0.25));
  const n1 = applyEdits(S, w, h, E, g, q);
  assert.equal(n1, TILE_N);
  near(S[70], 0.7, 1e-5); near(S[10], 0.25, 1e-6); assert.equal(q[70], quantize(0.7)); assert.equal(q[10], 0);
  const C = composeRect(G16, w, h, E, { x: 60, y: 0, w: 8, h: 2 }, g);
  near(C[0], 0.25, 1e-4); near(C[4], 0.7, 1e-5);
  // the load (applyEdits), the hot swap (composeRect) and the brush (stampRows / restoreTile) keep B in the same 16-bit steps
  assert.equal(S[70], C[4]); assert.equal(q[70], LUT[to16(C[4])]);
  const S2 = new Float32Array(64 * 32).fill(0.25);
  assert.equal(applyEdits(S2, 64, 32, E, g), 32 * 32);
  near(S2[31], 0.25, 1e-6); near(S2[32], 0.7, 1e-5);
  const C2 = composeRect(new Uint16Array(64 * 32).fill(to16(0.25)), 64, 32, E, { x: 30, y: 5, w: 4, h: 1 }, g);
  near(C2[1], 0.25, 1e-4); near(C2[2], 0.7, 1e-5);
  // bytes: random edits over a random G, load path = swap path, texel by texel (live 2026-11-29: 16 texels were 1 off)
  const W = 192, Hh = 128, G = new Uint16Array(W * Hh), E3 = new EditLayer(W, Hh);
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < G.length; i++) G[i] = to16(0.1 + 0.8 * rnd());
  for (const ti of [0, 1, 4]) { const t = E3.ensure(ti); for (let k = 0; k < TILE_N; k++) { t.v[k] = Math.round(BIAS + (rnd() - 0.5) * DSCALE); t.w[k] = rnd() < 0.5 ? 0 : Math.round(rnd() * 255); } }
  const S3 = Float32Array.from(G, (x) => x / H16), q3 = Uint8Array.from(G, (x) => LUT[x]);
  applyEdits(S3, W, Hh, E3, g, q3, G);
  const C3 = composeRect(G, W, Hh, E3, { x: 0, y: 0, w: W, h: Hh }, g);
  for (let i = 0; i < G.length; i++) { assert.equal(q3[i], LUT[to16(C3[i])], `byte ${i}`); assert.equal(S3[i], C3[i], `height ${i}`); }
});

t("rects: clip, grow, union, intersect, merge", () => {
  assert.deepEqual(clipRect({ x: -5, y: 3, w: 20, h: 100 }, 10, 50), { x: 0, y: 3, w: 10, h: 47 });
  assert.deepEqual(growRect({ x: 2, y: 2, w: 2, h: 2 }, 3, 100, 100), { x: 0, y: 0, w: 7, h: 7 });
  assert.deepEqual(unionRect(null, { x: 1, y: 1, w: 1, h: 1 }), { x: 1, y: 1, w: 1, h: 1 });
  assert.deepEqual(unionRect({ x: 0, y: 0, w: 2, h: 2 }, { x: 5, y: 1, w: 1, h: 4 }), { x: 0, y: 0, w: 6, h: 5 });
  assert.ok(intersects({ x: 0, y: 0, w: 2, h: 2 }, { x: 1, y: 1, w: 2, h: 2 }));
  assert.ok(!intersects({ x: 0, y: 0, w: 2, h: 2 }, { x: 2, y: 0, w: 2, h: 2 }));
  const tiles = []; for (let i = 0; i < 40; i++) tiles.push({ x: (i % 8) * 64, y: Math.floor(i / 8) * 64 * 3, w: 64, h: 64 });
  const m = mergeRects(tiles, 16);
  assert.ok(m.length <= 16);
  for (const r of tiles) assert.ok(m.some((u) => u.x <= r.x && u.y <= r.y && u.x + u.w >= r.x + r.w && u.y + u.h >= r.y + r.h));
  assert.equal(mergeRects([{ x: 0, y: 0, w: 4, h: 4 }, { x: 4, y: 0, w: 4, h: 4 }], 16).length, 1);   // touching: one
  assert.equal(mergeRects([{ x: 0, y: 0, w: 4, h: 4 }, { x: 40, y: 40, w: 4, h: 4 }], 16).length, 2);
});

t("range from the histogram, with the ground", () => {
  const h = new Uint32Array(256); h[51] = 10; h[200] = 1;
  assert.deepEqual(rangeOf(h, 51 / 255), { hMin: 51 / 255, hMax: 200 / 255 });
  assert.deepEqual(rangeOf(h, 0.9), { hMin: 51 / 255, hMax: 0.9 });
  assert.deepEqual(rangeOf(new Uint32Array(256), 0.3), { hMin: 0.3, hMax: 0.3 });
});

t("brush profile, dab rect, amounts, spacing", () => {
  assert.equal(falloff(0, 10, 0.5), 1); assert.equal(falloff(5, 10, 0.5), 1); assert.equal(falloff(10, 10, 0.5), 0);
  near(falloff(7.5, 10, 0.5), 0.5, 1e-9); assert.equal(falloff(9.99, 10, 0), 1); assert.ok(falloff(0.1, 10, 1) > 0.99);
  assert.deepEqual(dabRect({ x: 5.5, y: 5.5, r: 2 }, 100, 100), { x: 3, y: 3, w: 5, h: 5 });
  near(dabAmount("raise", 1), RAISE_RATE * TICK_MS / 1000); assert.equal(dabAmount("set", 1), 1); assert.ok(dabAmount("set", 0.5) < 0.5);
  assert.equal(dabAmount("raise", 0), 0);
  const a = dabsAlong(null, { x: 0, y: 0 }, 2); assert.equal(a.points.length, 1);
  const b = dabsAlong(a.last, { x: 7, y: 0 }, 2); assert.deepEqual(b.points.map((p) => p.x), [2, 4, 6]); assert.equal(b.last.x, 6);
  assert.equal(dabsAlong(b.last, { x: 7, y: 0 }, 2).points.length, 0);
});

t("median of a disc and the box blur", () => {
  const w = 20, h = 20, B = new Uint16Array(w * h).fill(to16(0.2));
  for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) B[y * w + x] = to16(0.6);
  near(discMedian16(B, w, h, 10, 10, 3), 0.6, 1e-4); near(discMedian16(B, w, h, 2, 2, 1.5), 0.2, 1e-4);
  assert.equal(discMedian16(B, w, h, -1, 3, 2), null);
  const bl = blurRect16(B, w, h, { x: 0, y: 10, w: 20, h: 1 }, 2);
  near(bl[0], 0.2, 1e-4); near(bl[10], 0.6, 1e-4); assert.ok(bl[5] > 0.25 && bl[5] < 0.55);
});

t("texel edits per tool", () => {
  const g = 0.2, d = (tool, a, extra = {}) => ({ tool, a, dir: 1, target: 0.6, ...extra });
  // raise on untouched ground: an offset
  let [v, w] = te("raise", BIAS, 0, 0.3, 0.3, 1, d("raise", 0.1), g);
  assert.equal(w, 0); near(editedHeight(0.3, v, w, g), 0.4, 1e-4);
  // lower below the ground stops at the pit floor (P9)
  [v, w] = te("raise", BIAS, 0, 0.2, 0.2, 1, d("raise", 1, { dir: -1 }), g);
  near(editedHeight(0.2, v, w, g), lowOf(g), 1e-4);
  // set height: the target is exactly the asked height above the ground, the weight grows
  [v, w] = te("set", BIAS, 0, 0.3, 0.3, 1, d("set", 0.5), g);
  assert.equal(v, Math.round(Math.round(BIAS + 0.4 * DSCALE))); near(w / 255, 0.5, 0.003);
  near(editedHeight(0.3, v, w, g), 0.45, 0.002);
  [v, w] = te("set", BIAS, 0, 0.3, 0.3, 1, d("set", 1), g);
  assert.equal(w, 255); near(editedHeight(0.3, v, w, g), 0.6, 1e-4);
  // repeated soft dabs reach the target (no stall a few % short)
  let vv = BIAS, ww = 0, B = 0.3;
  for (let k = 0; k < 200; k++) { [vv, ww] = te("set", vv, ww, 0.3, B, 1, d("set", 0.3), g); B = editedHeight(0.3, vv, ww, g); }
  assert.equal(ww, 255); near(B, 0.6, 1e-4);
  // set on a raised offset texel past the target: pinned at the wanted height
  [v, w] = te("set", Math.round(BIAS + 0.5 * DSCALE), 0, 0.3, 0.8, 1, d("set", 0.5), g);
  assert.equal(w, 255); near(editedHeight(0.3, v, w, g), 0.7, 1e-4);
  // raise on a target texel moves the target, keeps the weight
  [v, w] = te("raise", Math.round(BIAS + 0.4 * DSCALE), 255, 0.3, 0.6, 1, d("raise", 0.05), g);
  assert.equal(w, 255); near(editedHeight(0.3, v, w, g), 0.65, 1e-4);
  // smooth pulls towards the blur
  [v, w] = te("smooth", BIAS, 0, 0.3, 0.3, 1, d("smooth", 0.5), g, 0.5);
  near(editedHeight(0.3, v, w, g), 0.4, 1e-4);
  // erase: towards no edit, all the way at full strength
  [v, w] = te("erase", Math.round(BIAS + 0.4 * DSCALE), 200, 0.3, 0.5, 1, d("erase", 0.5), g);
  assert.equal(w, 100); assert.equal(v, Math.round(BIAS + 0.4 * DSCALE));
  assert.deepEqual(te("erase", Math.round(BIAS + 0.4 * DSCALE), 200, 0.3, 0.5, 1, d("erase", 1), g), [BIAS, 0]);
  assert.deepEqual(te("erase", BIAS + 1000, 0, 0.3, 0.5, 1, d("erase", 1), g), [BIAS, 0]);
  [v, w] = te("erase", BIAS + 1000, 0, 0.3, 0.5, 1, d("erase", 0.5), g); assert.equal(v, BIAS + 500);
  // nothing at f = 0
  assert.deepEqual(te("set", 123, 4, 0.3, 0.3, 0, d("set", 1), g), [123, 4]);
});

t("stamping: tiles copy-on-write, B / q / histogram follow, undo restores bytes exactly", () => {
  const ctx = tower(200, 140, (x) => 0.2 + (x > 100 ? 0.1 : 0));
  const q0 = ctx.q.slice(), B0 = ctx.B16.slice(), before = new Map();
  ctx.touch = (i) => { if (!before.has(i)) { const c = ctx.E.tiles.get(i); before.set(i, c ? { v: c.v.slice(), w: c.w.slice() } : null); } };
  const r = stamp(ctx, { tool: "set", x: 100, y: 64, r: 30, soft: 0.3, a: 1, dir: 1, target: 0.7 });
  assert.ok(r.changed > 2000 && r.rect);
  assert.equal(ctx.q[64 * 200 + 100], quantize(0.7));
  assert.equal(ctx.q[5], q0[5]);
  assert.deepEqual([...before.keys()].sort((a, b) => a - b), [...ctx.E.tiles.keys()].sort((a, b) => a - b));
  assert.deepEqual(histOf(ctx.q), ctx.hist);
  assert.ok(rangeOf(ctx.hist, 0.2).hMax >= 0.7 - 1 / 255);
  // a raise dab over it, then the whole stroke undone
  stamp(ctx, { tool: "raise", x: 110, y: 70, r: 20, soft: 0.5, a: 0.05, dir: 1, target: 0 });
  for (const [i, s] of before) restoreTile(ctx, i, s);
  assert.deepEqual([...ctx.q], [...q0]); assert.deepEqual([...ctx.B16], [...B0]);
  assert.equal(ctx.E.tiles.size, 0); assert.deepEqual(histOf(ctx.q), ctx.hist);
});

t("smooth and level through stampRows", () => {
  const ctx = tower(64, 64, (x, y) => ((x + y) % 2 ? 0.5 : 0.3));
  stamp(ctx, { tool: "smooth", x: 32, y: 32, r: 16, soft: 0, a: 1, dir: 1 });
  near(ctx.B16[32 * 64 + 32] / H16, 0.4, 0.02);
  const ctx2 = tower(64, 64, (x) => 0.2 + x / 200);
  const target = discMedian16(ctx2.B16, 64, 64, 32, 32, 8);
  stamp(ctx2, { tool: "level", x: 32, y: 32, r: 20, soft: 0, a: 1, dir: 1, target });
  near(ctx2.B16[32 * 64 + 20] / H16, target, 1e-4); near(ctx2.B16[32 * 64 + 44] / H16, target, 1e-4);
});

t("undo history trimmed by steps and bytes", () => {
  const step = (k) => ({ before: new Map(Array.from({ length: k }, (_, i) => [i, null])), after: new Map() });
  const L = Array.from({ length: UNDO_STEPS + 5 }, () => step(1));
  assert.equal(trimUndo(L).length, UNDO_STEPS);
  const big = [step(10), step(10), step(10)];
  assert.equal(trimUndo(big, 100, 10 * TILE_N * 3 * 2).length, 2);
  assert.equal(trimUndo([step(1000)], 100, 1).length, 1);   // (the newest step is always kept)
});

t("brush options and steps", () => {
  assert.deepEqual(cleanBrush(null), {
    size: 2, strength: 0.5, soft: 0.5, target: 0.2, autosave: true, flat: false, roof: "flat", rise: 0.1, edge: 0, curve: "linear", stamp: "builtin:dome", angle: 0
  });
  const s = cleanBrush({ roof: "hip", rise: 5, edge: -1, curve: "steps", stamp: "  a/b.png ", angle: 999 });
  assert.deepEqual([s.roof, s.rise, s.edge, s.curve, s.stamp, s.angle], ["hip", 1, 0, "steps", "a/b.png", 360]);
  assert.equal(cleanBrush({ roof: "dome", curve: "x", stamp: "" }).roof, "flat");
  const b = cleanBrush({ size: 99, strength: -1, soft: "0.25", target: -5, autosave: false, flat: true });
  assert.equal(b.size, 20); assert.equal(b.strength, 0); assert.equal(b.soft, 0.25); assert.equal(b.target, -PIT_MAX);
  assert.equal(b.autosave, false); assert.equal(b.flat, true);
  assert.equal(sizeStep(2, 1), 2.5); assert.equal(sizeStep(2, -1), 1.6); assert.equal(sizeStep(20, 1), 20); assert.equal(sizeStep(0.1, -1), 0.1);
  assert.equal(strengthStep(0.5, 1), 0.6); assert.equal(strengthStep(0.1, -1), 0.05); assert.equal(strengthStep(1, 1), 1);
});

t("files and the scene flag entry: rotating slots, history of KEEP", () => {
  assert.equal(editPath("w1", "S1", "mabc", 3), "worlds/w1/moinens-map-parallax/edits/S1-mabc.3.png");
  assert.equal(cleanEntry(null), null); assert.equal(cleanEntry({ path: "x" }), null);
  let e = null;
  for (let k = 0; k < 9; k++) {
    const slot = nextSlot(e);
    assert.equal(slot, k % SLOTS);
    e = nextEntry(e, { path: `p${slot}`, rev: k + 1, slot, w: 10, h: 5, gen: { path: "d", rev: null }, by: "u", at: k });
  }
  const c = cleanEntry(e);
  assert.equal(c.rev, 9); assert.equal(c.history.length, KEEP); assert.equal(c.history[0].rev, 8);
  // every file a flag still names is a different slot than the next one written
  const next = nextSlot(e), named = [c.path, ...c.history.map((x) => x.path)];
  assert.ok(!named.includes(`p${next}`));
  assert.equal(new Set(named).size, named.length);
});

t("phase 3: an empty entry (all cleared) keeps the history and the slot rotation", () => {
  assert.equal(cleanEntry({ path: "", w: 10, h: 5 }), null);                  // (no file and not marked empty: nothing)
  let e = null;
  const written = [];
  for (let k = 0; k < 14; k++) {
    const clear = k % 3 === 2;
    const slot = clear ? emptySlot(e) : nextSlot(e);
    e = nextEntry(e, { path: clear ? "" : `p${slot}`, rev: k + 1, slot, w: 10, h: 5, by: "u", at: k });
    if (!clear) written.push(slot);
    const c = cleanEntry(e);
    assert.ok(c, String(k)); assert.equal(c.empty, clear); assert.equal(c.path, clear ? "" : `p${slot}`);
    // the files the flag names are never the next one written
    const named = [c.path, ...c.history.map((x) => x.path)].filter(Boolean);
    assert.ok(!named.includes(`p${nextSlot(e)}`), String(k));
  }
  for (let i = 1; i < written.length; i++) assert.equal(written[i], (written[i - 1] + 1) % SLOTS);   // (consecutive slots)
  assert.equal(cleanEntry(e).history.length, KEEP);
});

t("wide smoothing blur (coarse grid): a flat field stays flat, a ramp stays a ramp, a step comes out soft", () => {
  const w = 400, h = 300, B = new Uint16Array(w * h);
  B.fill(to16(0.4));
  const r = { x: 100, y: 80, w: 200, h: 150 };
  for (const v of blurRect16(B, w, h, r, 24)) assert.ok(Math.abs(v - to16(0.4) / H16) < 1e-6);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) B[y * w + x] = to16(0.2 + 0.001 * x);
  const o = blurRect16(B, w, h, r, 24);
  for (let y = 0; y < r.h; y += 7) for (let x = 0; x < r.w; x += 7) assert.ok(Math.abs(o[y * r.w + x] - (0.2 + 0.001 * (r.x + x + 0.5))) < 0.003, `${x},${y}`);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) B[y * w + x] = to16(x < 200 ? 0.2 : 0.6);
  const s = blurRect16(B, w, h, r, 24), row = 70 * r.w;
  assert.ok(s[row + 0] < 0.25 && s[row + r.w - 1] > 0.55);
  assert.ok(Math.abs(s[row + 100] - 0.4) < 0.05);
  for (let x = 1; x < r.w; x++) assert.ok(s[row + x] >= s[row + x - 1] - 1e-6);
});

console.log(`test-depth-edit: ${n} passed`);
