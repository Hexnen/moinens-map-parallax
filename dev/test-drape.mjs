// node dev/test-drape.mjs — destruction layer x parallax (scripts/drape-core.mjs, dev/destruction.md).
import assert from "node:assert/strict";
import {
  isHoleByte, holeCells, holeDiff, holesBoth, cellsToTexels, holeTexels, growRect, patchRegion, patchJob, readRect, writeRect, updateBlocks,
  screenArea, viewScene, linkUsable, slopeReach, blurRadius, FLAT_TYPES, HOLE, PIT_DEPTH, holeKind, holeByte, pitDistance, rimTexels,
  shapeKind, shapeTexels, patchRects, texelsToScene, isPit, LIP_RISE, SHAPE_BITS
} from "../scripts/drape-core.mjs";
import { slopeMap, slopeSigma, decodeSlope } from "../scripts/light.mjs";
import { blockMax, flatUnder, sceneToScreenRect } from "../scripts/tiles.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const TYPES = ["blast", "collapse", "scorch", "flood", "cracks", "gash"];
const byte = (level, type) => (level & 3) | (TYPES.indexOf(type) << 2);

t("hole bytes (owner 2026-11-29): level 2 of blast / collapse / flood flattens, level 3 is a pit of its type", () => {
  assert.deepEqual([...FLAT_TYPES], ["blast", "collapse", "flood"]);
  const pit = { blast: HOLE.BLAST, collapse: HOLE.COLLAPSE, flood: HOLE.FLOOD };
  for (const type of TYPES) for (const level of [0, 1, 2, 3]) {
    const want = !FLAT_TYPES.includes(type) || level < 2 ? HOLE.NONE : level === 2 ? HOLE.FLAT : pit[type];
    assert.equal(holeKind(byte(level, type)), want, `${type} ${level}`);
    assert.equal(isHoleByte(byte(level, type)), want !== HOLE.NONE);
  }
  assert.equal(isHoleByte(0), false, "erased");
  assert.deepEqual([...holeCells(Uint8Array.from([0, byte(3, "blast"), byte(2, "blast"), byte(3, "scorch"), byte(3, "flood")]))], [0, HOLE.BLAST, HOLE.FLAT, 0, HOLE.FLOOD]);
  // the deepest pit is the brush's limit below the ground; a flood is the shallowest
  assert.equal(PIT_DEPTH[HOLE.BLAST], 0.3);
  assert.ok(PIT_DEPTH[HOLE.FLOOD] < PIT_DEPTH[HOLE.COLLAPSE] && PIT_DEPTH[HOLE.COLLAPSE] < PIT_DEPTH[HOLE.BLAST]);
});

t("hole bytes -> heights: flat = min(b, ground); pit = a bowl below the ground, never below 0, a deeper base kept", () => {
  const g = 100;
  assert.equal(holeByte(HOLE.NONE, 200, g), 200);
  assert.equal(holeByte(HOLE.FLAT, 200, g), g); assert.equal(holeByte(HOLE.FLAT, 20, g), 20);
  assert.equal(holeByte(HOLE.BLAST, 200, g, 1), g - Math.round(0.3 * 255));
  assert.equal(holeByte(HOLE.BLAST, 200, g, 0), g);                              // the rim: the ground
  assert.equal(holeByte(HOLE.BLAST, 200, 30, 1), 0);                             // ground 30 < 0.3: clamped at 0
  assert.equal(holeByte(HOLE.BLAST, 2, g, 1), 2);                                // a deeper painted canal keeps its depth
  let prev = 999;
  for (let s = 0; s <= 1.0001; s += 0.1) { const b = holeByte(HOLE.BLAST, 200, g, s); assert.ok(b <= prev); prev = b; }
  assert.ok(holeByte(HOLE.FLOOD, 200, g, 1) > holeByte(HOLE.BLAST, 200, g, 1));
  assert.equal(rimTexels(100, 1000, 500), 32); assert.equal(rimTexels(100, 4000, 500), 9); assert.equal(rimTexels(10, 4000, 500), 2);
});

t("pit distance: chamfer distance to the rim, capped; a rect with the cap as margin = the whole map", () => {
  const w = 60, h = 40, f = new Uint8Array(w * h);
  for (let y = 5; y < 35; y++) for (let x = 10; x < 50; x++) f[y * w + x] = HOLE.BLAST;
  const d = pitDistance(f, w, h, 8);
  assert.equal(d[0], 0); assert.equal(d[5 * w + 20], 1); assert.equal(d[6 * w + 20], 2);
  assert.equal(d[20 * w + 30], 8);                                              // deep inside: the cap
  const r = { x: 15, y: 10, w: 30, h: 20 }, m = 8, R = { x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m };
  const fs = readRect(f, w, R), ds = pitDistance(fs, R.w, R.h, 8);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) assert.equal(ds[(y + m) * R.w + x + m], d[(r.y + y) * w + r.x + x]);
});

t("hole diff: changed cell rect, added / removed; kept-both set", () => {
  const mw = 5, a = new Uint8Array(25), b = new Uint8Array(25);
  assert.equal(holeDiff(a, b, mw), null);
  assert.equal(holeDiff(null, null, mw), null);
  b[1 * 5 + 2] = 1; b[3 * 5 + 4] = 1;
  assert.deepEqual(holeDiff(a, b, mw), { x0: 2, y0: 1, x1: 4, y1: 3, added: true, removed: false });
  assert.deepEqual(holeDiff(b, null, mw), { x0: 2, y0: 1, x1: 4, y1: 3, added: false, removed: true });
  a[0] = 1; a[1 * 5 + 2] = 1;
  const d = holeDiff(a, b, mw);
  assert.equal(d.added && d.removed, true);
  assert.deepEqual([...holesBoth(a, b)].map((x, i) => (x ? i : -1)).filter((i) => i >= 0), [7]);
  // smashed -> crater is an addition (waits for the entry), crater -> smashed (undo) a removal (at once)
  const s = Uint8Array.from([HOLE.FLAT, HOLE.BLAST, HOLE.BLAST, HOLE.FLOOD]), c = Uint8Array.from([HOLE.BLAST, HOLE.FLAT, HOLE.BLAST, HOLE.BLAST]);
  assert.deepEqual(holeDiff(s, c, 4), { x0: 0, y0: 0, x1: 3, y1: 0, added: true, removed: true });
  assert.deepEqual(holeDiff(Uint8Array.of(HOLE.FLAT), Uint8Array.of(HOLE.FLOOD), 1).added, true);
  assert.deepEqual([...holesBoth(s, c)], [HOLE.FLAT, HOLE.FLAT, HOLE.BLAST, HOLE.FLOOD]);
});

// geometry used below: mask cells of 6 scene px from (100, 50); a map rect (100, 50, 600 x 300) with a 300 x 150 depth (2 px/texel)
const geo = { mpx: 6, ox: 100, oy: 50 }, map = { x: 100, y: 50, w: 600, h: 300 }, TW = 300, TH = 150, MW = 100, MH = 50;

t("cells -> texels: the texel rect covers the cells, clipped", () => {
  assert.deepEqual(cellsToTexels({ x0: 10, y0: 5, x1: 12, y1: 6 }, geo, map, TW, TH), { x: 30, y: 15, w: 9, h: 6 });
  assert.deepEqual(cellsToTexels({ x0: -5, y0: -5, x1: 0, y1: 0 }, geo, map, TW, TH), { x: 0, y: 0, w: 3, h: 3 });
  assert.deepEqual(growRect({ x: 1, y: 1, w: 2, h: 2 }, 3, 10, 10), { x: 0, y: 0, w: 6, h: 6 });
});

t("hole texels: each texel takes the cell under its centre (outline matches the crater)", () => {
  const cells = new Uint8Array(MW * MH);
  // a disc of cells (crater) around cell (40, 20), radius 6 cells
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) if ((x + 0.5 - 40) ** 2 + (y + 0.5 - 20) ** 2 < 36) cells[y * MW + x] = 1;
  const r = { x: 0, y: 0, w: TW, h: TH }, f = holeTexels(cells, MW, MH, geo, map, TW, TH, r);
  let bad = 0, on = 0;
  for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) {
    const sx = map.x + (x + 0.5) * 2, sy = map.y + (y + 0.5) * 2, cx = Math.floor((sx - geo.ox) / geo.mpx), cy = Math.floor((sy - geo.oy) / geo.mpx);
    if (f[y * TW + x] !== cells[cy * MW + cx]) bad++;
    on += f[y * TW + x];
  }
  assert.equal(bad, 0);
  assert.ok(Math.abs(on * 4 - Math.PI * 36 * 36) / (Math.PI * 36 * 36) < 0.1, `area ${on * 4}`);
  // a sub-rect reads the same flags as the whole
  const s = { x: 100, y: 40, w: 50, h: 30 }, fs = holeTexels(cells, MW, MH, geo, map, TW, TH, s);
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) assert.equal(fs[y * s.w + x], f[(s.y + y) * TW + s.x + x]);
  // a mask offset from the map (scene padding / origin): shifted by whole cells
  const g2 = { ...geo, ox: 112 }, f2 = holeTexels(cells, MW, MH, g2, map, TW, TH, r);
  assert.equal(f2[20 * TW + 126], f[20 * TW + 120]);
});

/** A scene: ground 0.1, a box building 0.6 tall in the middle, a sloped roof on the right (the light's slope map from floats). */
function scene(w = 120, h = 80) {
  const S = new Float32Array(w * h).fill(0.1);
  for (let y = 20; y < 60; y++) for (let x = 20; x < 60; x++) S[y * w + x] = 0.6;
  for (let y = 15; y < 65; y++) for (let x = 75; x < 110; x++) S[y * w + x] = 0.2 + 0.01 * (x - 75);
  const q = Uint8Array.from(S, (v) => Math.round(v * 255)), sigma = slopeSigma(w, h);
  return { w, h, S, q, g: slopeMap(S, w, h, sigma), sigma, groundQ: Math.round(0.1 * 255) };
}

t("patch: heights come down to the ground only in holes; slopes far from holes keep their bytes exactly", () => {
  const { w, h, q, g, sigma, groundQ } = scene();
  const flags = new Uint8Array(w * h);
  for (let y = 30; y < 50; y++) for (let x = 30; x < 50; x++) flags[y * w + x] = 1;      // a crater inside the building
  flags[5 * w + 5] = 1;                                                                   // a hole on the ground: nothing to do
  const out = { x: 0, y: 0, w, h }, r = patchRegion({ q0: q, g0: g, flags, rw: w, rh: h, groundQ, sigma, out });
  assert.equal(r.holes, 400);
  for (let i = 0; i < w * h; i++) assert.equal(r.q[i], flags[i] ? Math.min(q[i], groundQ) : q[i]);
  const reach = slopeReach(sigma);
  let far = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= 30 - reach && x < 50 + reach && y >= 30 - reach && y < 50 + reach) continue;
    far++;
    assert.equal(r.g[(y * w + x) * 2], g[(y * w + x) * 2]); assert.equal(r.g[(y * w + x) * 2 + 1], g[(y * w + x) * 2 + 1]);
  }
  assert.ok(far > 5000);
  // no holes: the untouched bytes exactly (restore)
  const r0 = patchRegion({ q0: q, g0: g, flags: new Uint8Array(w * h), rw: w, rh: h, groundQ, sigma, out });
  assert.deepEqual(r0.q, q); assert.deepEqual(r0.g, g);
  // heights only (no light)
  const rq = patchRegion({ q0: q, g0: null, flags, rw: w, rh: h, groundQ, sigma, out });
  assert.equal(rq.g, null); assert.deepEqual(rq.q, r.q);
});

t("patch: the new slopes are those of the flattened heights (worker slope map), within byte rounding", () => {
  const { w, h, S, q, g, sigma, groundQ } = scene();
  const flags = new Uint8Array(w * h);
  for (let y = 10; y < 70; y++) for (let x = 10; x < 70; x++) flags[y * w + x] = 1;      // the whole building gone
  const r = patchRegion({ q0: q, g0: g, flags, rw: w, rh: h, groundQ, sigma, out: { x: 0, y: 0, w, h } });
  const F = Float32Array.from(S); for (let i = 0; i < F.length; i++) if (flags[i]) F[i] = Math.min(F[i], groundQ / 255);
  const ref = slopeMap(F, w, h, sigma);
  let worst = 0;
  for (let i = 0; i < ref.length; i++) worst = Math.max(worst, Math.abs(decodeSlope(r.g[i] / 255) - decodeSlope(ref[i] / 255)));
  assert.ok(worst < 0.004, `slope error ${worst}`);
  // inside the flattened building it is flat ground now (exactly 128 away from its rim)
  assert.equal(r.g[(40 * w + 40) * 2], 128); assert.equal(r.g[(40 * w + 40) * 2 + 1], 128);
});

t("patch jobs in pieces (add A, add B, remove A) = one patch of the final set", () => {
  const w = 300, h = 150, sigma = slopeSigma(w, h), groundQ = 26;
  const S = new Float32Array(w * h).fill(0.1);
  for (let y = 20; y < 130; y++) for (let x = 20; x < 280; x++) S[y * w + x] = 0.3 + 0.3 * Math.sin(x / 17) * Math.cos(y / 13) ** 2;
  const q = Uint8Array.from(S, (v) => Math.round(v * 255)), g = slopeMap(S, w, h, sigma);
  const disc = (cells, cx, cy, rr) => { for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 < rr * rr) cells[y * MW + x] = 1; return cells; };
  const A = disc(new Uint8Array(MW * MH), 30, 20, 5), AB = disc(Uint8Array.from(A), 42, 24, 6), B = disc(new Uint8Array(MW * MH), 42, 24, 6);
  const live = { q: q.slice(), g: g.slice() };
  let prev = null;
  for (const cells of [A, AB, B]) {
    const change = holeDiff(prev, cells, MW);
    const P = patchJob({ q, g, tw: w, th: h, cells, mw: MW, mh: MH, geo, map, change, groundQ, sigma });
    const r = patchRegion(P.job);
    writeRect(live.q, w, P.write, r.q); writeRect(live.g, w, P.write, r.g, 2);
    prev = cells;
  }
  const P = patchJob({ q, g, tw: w, th: h, cells: B, mw: MW, mh: MH, geo, map, change: { x0: 0, y0: 0, x1: MW - 1, y1: MH - 1 }, groundQ, sigma });
  const full = patchRegion(P.job);
  assert.deepEqual(live.q, full.q);
  let diff = 0;
  for (let i = 0; i < full.g.length; i++) { const d = Math.abs(full.g[i] - live.g[i]); assert.ok(d <= 1, `slope byte ${i}: ${d}`); diff += d; }
  assert.ok(diff < 20, `rounding flips ${diff}`);
  // A is gone: its texels are back to the untouched bytes
  const ta = holeTexels(A, MW, MH, geo, map, w, h, { x: 0, y: 0, w, h }), tb = holeTexels(B, MW, MH, geo, map, w, h, { x: 0, y: 0, w, h });
  let back = 0;
  for (let i = 0; i < ta.length; i++) if (ta[i] && !tb[i]) { assert.equal(live.q[i], q[i]); back++; }
  assert.ok(back > 100);
});

t("pits: a bowl (deepest in the middle, rim at the ground); in pieces = in one; undone = the untouched bytes; range reached", () => {
  const w = 300, h = 150, sigma = slopeSigma(w, h), groundQ = 77, rim = 10;
  const S = new Float32Array(w * h).fill(groundQ / 255);
  for (let y = 20; y < 130; y++) for (let x = 20; x < 280; x++) S[y * w + x] = 0.45 + 0.2 * Math.sin(x / 17) * Math.cos(y / 13) ** 2;
  const q = Uint8Array.from(S, (v) => Math.round(v * 255)), g = slopeMap(S, w, h, sigma);
  const disc = (cells, cx, cy, rr, k) => { for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 < rr * rr) cells[y * MW + x] = k; return cells; };
  const smashed = disc(new Uint8Array(MW * MH), 40, 24, 9, HOLE.FLAT);
  const crater = disc(Uint8Array.from(smashed), 40, 24, 6, HOLE.BLAST);
  const flood = disc(Uint8Array.from(crater), 70, 20, 5, HOLE.FLOOD);
  const live = { q: q.slice(), g: g.slice() };
  let prev = null, low = 255;
  for (const cells of [smashed, crater, flood, crater]) {
    const change = holeDiff(prev, cells, MW);
    const P = patchJob({ q, g, tw: w, th: h, cells, mw: MW, mh: MH, geo, map, change, groundQ, sigma, rim });
    const r = patchRegion(P.job);
    writeRect(live.q, w, P.write, r.q); writeRect(live.g, w, P.write, r.g, 2);
    low = Math.min(low, r.low);
    prev = cells;
  }
  const P = patchJob({ q, g, tw: w, th: h, cells: crater, mw: MW, mh: MH, geo, map, change: { x0: 0, y0: 0, x1: MW - 1, y1: MH - 1 }, groundQ, sigma, rim });
  const full = patchRegion(P.job);
  assert.deepEqual(live.q, full.q, "heights in pieces = in one");
  for (let i = 0; i < full.g.length; i++) assert.ok(Math.abs(full.g[i] - live.g[i]) <= 1, `slope byte ${i}`);
  // the crater's middle: the full depth; its rim and the smashed ring: the ground; the flood is gone again
  const tx = (cx) => Math.floor((geo.ox + cx * geo.mpx - map.x) / 2), ty = (cy) => Math.floor((geo.oy + cy * geo.mpx - map.y) / 2);
  const mid = ty(24) * w + tx(40);
  assert.equal(full.q[mid], groundQ - Math.round(0.3 * 255));
  assert.equal(full.low, groundQ - Math.round(0.3 * 255)); assert.equal(low, full.low);
  assert.equal(full.q[ty(24) * w + tx(40 + 7.5)], groundQ, "smashed ring = ground");
  const fl = ty(20) * w + tx(70);
  assert.equal(live.q[fl], q[fl], "flood undone: the untouched byte");
  // deeper towards the middle along a row
  for (let x = tx(40 + 5.9); x > tx(40); x--) assert.ok(full.q[ty(24) * w + x - 1] <= full.q[ty(24) * w + x]);
});

t("flat-floor test sees sunk blocks (pits lean too), not a byte of floor noise", () => {
  const w = 64, h = 64, q = new Uint8Array(w * h).fill(40), mapR = { x: 0, y: 0, w: 64, h: 64 }, rect = { x: 0, y: 0, w: 8, h: 8 };
  assert.equal(flatUnder(blockMax(q, w, h), w, h, rect, mapR, 0, 40), true);
  q[3 * w + 3] = 39;
  assert.equal(flatUnder(blockMax(q, w, h), w, h, rect, mapR, 0, 40), true, "one byte below");
  q[3 * w + 3] = 20;
  const grid = blockMax(q, w, h);
  assert.equal(flatUnder(grid, w, h, rect, mapR, 0, 40), false, "a pit");
  q[3 * w + 3] = 40; updateBlocks(grid, q, w, h, { x: 3, y: 3, w: 1, h: 1 });
  assert.equal(flatUnder(grid, w, h, rect, mapR, 0, 40), true, "the pit undone");
});

t("read / write rect round trip (R8 and RG8)", () => {
  const d = Uint8Array.from({ length: 10 * 6 * 2 }, (_, i) => i & 255), r = { x: 3, y: 1, w: 4, h: 3 };
  const c = readRect(d, 10, r, 2), e = new Uint8Array(d.length);
  writeRect(e, 10, r, c, 2);
  for (let y = 0; y < 6; y++) for (let x = 0; x < 10; x++) for (let k = 0; k < 2; k++) {
    const i = (y * 10 + x) * 2 + k, inside = x >= 3 && x < 7 && y >= 1 && y < 4;
    assert.equal(e[i], inside ? d[i] : 0);
  }
});

t("max / min grid follows a patch", () => {
  const w = 37, h = 21, q = Uint8Array.from({ length: w * h }, (_, i) => (i * 37) % 251);
  const grid = blockMax(q, w, h);
  for (let i = 0; i < q.length; i += 3) q[i] = 0;
  updateBlocks(grid, q, w, h, { x: 0, y: 0, w, h });
  assert.deepEqual(grid.m, blockMax(q, w, h).m); assert.deepEqual(grid.n, blockMax(q, w, h).n);
  const q2 = q.slice(); q2[10 * w + 20] = 255; q2[10 * w + 21] = 0;
  updateBlocks(grid, q2, w, h, { x: 20, y: 10, w: 2, h: 1 });
  assert.deepEqual(grid.m, blockMax(q2, w, h).m); assert.deepEqual(grid.n, blockMax(q2, w, h).n);
});

t("filter area: screen rect of the damage, padded, clipped; off screen = none", () => {
  const v = { pivotX: 1000, pivotY: 800, zoom: 0.5, posX: 960, posY: 540 }, screen = { w: 1920, h: 1080 };
  const b = { x: 900, y: 700, w: 400, h: 200 }, s = sceneToScreenRect(b, v);
  assert.deepEqual(screenArea(b, v, screen, 10), { x: Math.floor(s.x - 10), y: Math.floor(s.y - 10), w: Math.ceil(s.x + s.w + 10) - Math.floor(s.x - 10), h: Math.ceil(s.y + s.h + 10) - Math.floor(s.y - 10) });
  assert.equal(screenArea({ x: 99999, y: 0, w: 10, h: 10 }, v, screen, 10), null);
  assert.equal(screenArea(null, v, screen), null);
  assert.deepEqual(screenArea({ x: -1e5, y: -1e5, w: 3e5, h: 3e5 }, v, screen, 10), { x: 0, y: 0, w: 1920, h: 1080 });
  // the view rect asked for maps back to the whole screen
  const vs = viewScene(v, screen, 0), back = sceneToScreenRect(vs, v);
  for (const [k, e] of [["x", 0], ["y", 0], ["w", 1920], ["h", 1080]]) assert.ok(Math.abs(back[k] - e) < 1e-9, k);
  const vm = viewScene(v, screen, 20);
  assert.ok(Math.abs(vm.w - (vs.w + 40)) < 1e-9);
});

t("shape bytes (owner 2026-12-02): the mask kind; a plate over a hole stays at the ground; a heaved plate is the lip / a ridge", () => {
  const P = SHAPE_BITS.PLATE, L = SHAPE_BITS.LIP;
  assert.equal(shapeKind(byte(3, "blast")), HOLE.BLAST); assert.equal(shapeKind(byte(2, "collapse")), HOLE.FLAT);
  assert.equal(shapeKind(byte(3, "blast") | P), HOLE.FLAT, "plate over a pit: flat ground");
  assert.equal(shapeKind(byte(3, "scorch") | P), HOLE.NONE, "plate over no hole: nothing");
  assert.equal(shapeKind(byte(3, "blast") | P | L), HOLE.LIP); assert.equal(shapeKind(L), HOLE.RIDGE);
  assert.equal(shapeKind(0), HOLE.NONE);
  assert.ok(isPit(HOLE.BLAST) && isPit(HOLE.FLOOD) && !isPit(HOLE.LIP) && !isPit(HOLE.RIDGE) && !isPit(HOLE.FLAT));
  const g = 100, up = g + Math.round(LIP_RISE * 255);
  assert.equal(holeByte(HOLE.LIP, 200, g), up, "a roof in the hole falls to the lip");
  assert.equal(holeByte(HOLE.LIP, g, g), up, "ground under the lip rises");
  assert.equal(holeByte(HOLE.RIDGE, 200, g), 200, "a ridge keeps a higher roof");
  assert.equal(holeByte(HOLE.RIDGE, g, g), up);
  assert.equal(holeByte(HOLE.LIP, 20, g), 20, "a painted canal is never raised");
  assert.equal(holeByte(HOLE.LIP, g, g, 1, g + 2), g + 2, "never above the depth's top");
  assert.equal(holeByte(HOLE.RIDGE, g, g, 1, g - 5), g, "a top under the ground: the ground");
});

t("shape: the dent follows the drawn outline (lobes past the cells, inlets kept), plates flat, lip raised; in pieces = in one", () => {
  const w = TW, h = TH, sigma = slopeSigma(w, h), groundQ = 77, rim = 10, hiQ = 250;
  const S = new Float32Array(w * h).fill(groundQ / 255);
  for (let y = 20; y < 130; y++) for (let x = 20; x < 280; x++) S[y * w + x] = 0.45 + 0.2 * Math.sin(x / 17) * Math.cos(y / 13) ** 2;
  const q = Uint8Array.from(S, (v) => Math.round(v * 255)), g = slopeMap(S, w, h, sigma);
  const disc = (cells, cx, cy, rr, k) => { for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 < rr * rr) cells[y * MW + x] = k; return cells; };
  const cells = disc(new Uint8Array(MW * MH), 40, 24, 6, HOLE.BLAST);
  // the drawn shape at art px (ap 3 = half a cell): a disc 7 cells round (a lobe past the brush), an inlet wedge cut into it on the
  // right, a ring of plates on the left, a heaved plate across the rim at the top
  const ap = 3, AW = 200, AH = 100, data = new Uint8Array(AW * AH), CX = 80, CY = 48;   // (cell 40, 24 = art 80, 48)
  const B3 = byte(3, "blast");
  for (let y = 0; y < AH; y++) for (let x = 0; x < AW; x++) {
    const dx = x + 0.5 - CX, dy = y + 0.5 - CY, r = Math.hypot(dx, dy), i = y * AW + x;
    if (r < 14 && !(dx > 4 && Math.abs(dy) < 3)) data[i] = B3;
    if (data[i] && dx < -8 && r > 9) data[i] |= SHAPE_BITS.PLATE;
    if (dy < -10 && dy > -16 && Math.abs(dx) < 3) data[i] |= SHAPE_BITS.LIP | SHAPE_BITS.PLATE;
  }
  const shape = { data, x: 0, y: 0, w: AW, h: AH, ap, ox: geo.ox, oy: geo.oy };
  const reach = 2 * geo.mpx;   // (the outline leaves the cells by a cell; the lip a little more)
  const change = holeDiff(null, cells, MW);
  let asked = null;
  const P = patchJob({ q, g, tw: w, th: h, cells, mw: MW, mh: MH, geo, map, change, groundQ, hiQ, sigma, rim, reach, shapeOf: (r) => { asked = r; return shape; } });
  const rs = patchRects({ tw: w, th: h, geo, map, change, sigma, rim, slope: true, reach });
  assert.deepEqual(P.read, rs.read); assert.deepEqual(asked, texelsToScene(P.read, map, w, h), "the shape is asked for over the read rect");
  const out = patchRegion(P.job), live = q.slice();
  writeRect(live, w, P.write, out.q);
  const T = (ax, ay) => Math.floor(((ay + 0.5) * ap) / 2) * w + Math.floor(((ax + 0.5) * ap) / 2);   // art px -> its texel (map = scene origin)
  assert.ok(live[T(CX - 13, CY)] < q[T(CX - 13, CY)] && live[T(CX, CY + 13)] < groundQ, "a lobe past the brush cells is dented");
  assert.equal(live[T(CX + 9, CY)], q[T(CX + 9, CY)], "an inlet of the outline inside the brush cells is not");
  assert.equal(live[T(CX - 11, CY)], groundQ, "a plate that stays: at the ground, not sunk");
  assert.equal(live[T(CX, CY - 12)], groundQ + Math.round(LIP_RISE * 255), "the heaved lip over the hole: raised");
  assert.equal(live[T(CX, CY - 15)], q[T(CX, CY - 15)], "the lip on a roof outside the hole: the roof");
  assert.equal(live[T(CX - 2, CY + 6)], Math.max(0, groundQ - Math.round(PIT_DEPTH[HOLE.BLAST] * 255)), "the floor: full depth");
  // the bowl's slope runs to the drawn rim (here the inlet), not to the brush cells: shallower next to the inlet
  assert.ok(live[T(CX + 2, CY + 2)] > live[T(CX - 2, CY + 6)] && live[T(CX + 2, CY + 2)] < groundQ);
  // without a shape: the cells, as before (the same as no shapeOf)
  const P0 = patchJob({ q, g, tw: w, th: h, cells, mw: MW, mh: MH, geo, map, change, groundQ, sigma, rim, reach, shapeOf: () => null });
  const P1 = patchJob({ q, g, tw: w, th: h, cells, mw: MW, mh: MH, geo, map, change, groundQ, sigma, rim, reach });
  assert.deepEqual(P0.job.flags, P1.job.flags);
  assert.deepEqual(P1.job.flags, holeTexels(cells, MW, MH, geo, map, w, h, P1.read));
  // a raster that covers only part of the rect: the rest takes the cells
  const half = { ...shape, w: 80, data: new Uint8Array(80 * AH) };
  for (let y = 0; y < AH; y++) half.data.set(data.subarray(y * AW, y * AW + 80), y * 80);
  const fh = shapeTexels(half, map, w, h, P1.read, P1.job.flags), ff = shapeTexels(shape, map, w, h, P1.read, P1.job.flags);
  let left = 0, right = 0;
  for (let y = 0; y < P1.read.h; y++) for (let x = 0; x < P1.read.w; x++) {
    const i = y * P1.read.w + x, ax = Math.floor(((P1.read.x + x + 0.5) * 2) / ap);
    if (ax < 80) { assert.equal(fh[i], ff[i]); left++; } else { assert.equal(fh[i], P1.job.flags[i]); right++; }
  }
  assert.ok(left > 100 && right > 100);
  // in pieces (the crater, then a second change next to it) = one patch of the whole map, with the same shape
  const cells2 = disc(Uint8Array.from(cells), 60, 24, 3, HOLE.FLAT);
  const pieces = q.slice();
  let prev = null;
  for (const c of [cells, cells2]) {
    const Pc = patchJob({ q, g, tw: w, th: h, cells: c, mw: MW, mh: MH, geo, map, change: holeDiff(prev, c, MW), groundQ, hiQ, sigma, rim, reach, shape });
    writeRect(pieces, w, Pc.write, patchRegion(Pc.job).q);
    prev = c;
  }
  const Pf = patchJob({ q, g, tw: w, th: h, cells: cells2, mw: MW, mh: MH, geo, map, change: { x0: 0, y0: 0, x1: MW - 1, y1: MH - 1 }, groundQ, hiQ, sigma, rim, reach, shape });
  assert.deepEqual(pieces, patchRegion(Pf.job).q);
});

t("link: only version 1 with its readers", () => {
  const ok = { v: 1, layers: () => null, bounds: () => null };
  assert.equal(linkUsable(ok), true);
  assert.equal(linkUsable({ ...ok, v: 2 }), false);
  assert.equal(linkUsable({ v: 1 }), false);
  assert.equal(linkUsable(null), false);
  assert.equal(blurRadius(0.2), 0); assert.equal(slopeReach(0.2), 2);
});

console.log(`test-drape: ${n} passed`);
