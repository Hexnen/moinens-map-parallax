// node dev/test-drape.mjs — destruction layer x parallax (scripts/drape-core.mjs, dev/destruction.md).
import assert from "node:assert/strict";
import {
  isHoleByte, holeCells, holeDiff, holesBoth, cellsToTexels, holeTexels, growRect, patchRegion, patchJob, readRect, writeRect, updateBlocks,
  screenArea, viewScene, linkUsable, slopeReach, blurRadius, FLAT_TYPES
} from "../scripts/drape-core.mjs";
import { slopeMap, slopeSigma, decodeSlope } from "../scripts/light.mjs";
import { blockMax, sceneToScreenRect } from "../scripts/tiles.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const TYPES = ["blast", "collapse", "scorch", "flood", "cracks", "gash"];
const byte = (level, type) => (level & 3) | (TYPES.indexOf(type) << 2);

t("hole bytes: only level-3 craters of blast / collapse / flood", () => {
  assert.deepEqual([...FLAT_TYPES], ["blast", "collapse", "flood"]);
  for (const type of TYPES) for (const level of [0, 1, 2, 3]) {
    assert.equal(isHoleByte(byte(level, type)), level === 3 && FLAT_TYPES.includes(type), `${type} ${level}`);
  }
  assert.equal(isHoleByte(0), false, "erased");
  assert.deepEqual([...holeCells(Uint8Array.from([0, byte(3, "blast"), byte(2, "blast"), byte(3, "scorch"), byte(3, "flood")]))], [0, 1, 0, 0, 1]);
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

t("read / write rect round trip (R8 and RG8)", () => {
  const d = Uint8Array.from({ length: 10 * 6 * 2 }, (_, i) => i & 255), r = { x: 3, y: 1, w: 4, h: 3 };
  const c = readRect(d, 10, r, 2), e = new Uint8Array(d.length);
  writeRect(e, 10, r, c, 2);
  for (let y = 0; y < 6; y++) for (let x = 0; x < 10; x++) for (let k = 0; k < 2; k++) {
    const i = (y * 10 + x) * 2 + k, inside = x >= 3 && x < 7 && y >= 1 && y < 4;
    assert.equal(e[i], inside ? d[i] : 0);
  }
});

t("max grid follows a patch", () => {
  const w = 37, h = 21, q = Uint8Array.from({ length: w * h }, (_, i) => (i * 37) % 251);
  const grid = blockMax(q, w, h);
  for (let i = 0; i < q.length; i += 3) q[i] = 0;
  updateBlocks(grid, q, w, h, { x: 0, y: 0, w, h });
  assert.deepEqual(grid.m, blockMax(q, w, h).m);
  const q2 = q.slice(); q2[10 * w + 20] = 255;
  updateBlocks(grid, q2, w, h, { x: 20, y: 10, w: 1, h: 1 });
  assert.deepEqual(grid.m, blockMax(q2, w, h).m);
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

t("link: only version 1 with its readers", () => {
  const ok = { v: 1, layers: () => null, bounds: () => null };
  assert.equal(linkUsable(ok), true);
  assert.equal(linkUsable({ ...ok, v: 2 }), false);
  assert.equal(linkUsable({ v: 1 }), false);
  assert.equal(linkUsable(null), false);
  assert.equal(blurRadius(0.2), 0); assert.equal(slopeReach(0.2), 2);
});

console.log(`test-drape: ${n} passed`);
