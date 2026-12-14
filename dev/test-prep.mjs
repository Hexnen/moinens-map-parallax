// node dev/test-prep.mjs — depth preparation (scripts/depth-prep.mjs) and auto-alignment (scripts/align.mjs) on synthetic data.
import assert from "node:assert/strict";
import "./aigen-libs.mjs";   // ai-gen's relief tools (levelMap / reliefOf) used by prepareHeights
import { heightsFromRgba, morph, closing, median3, prepareHeights, wantsLevel, fillBlank } from "../scripts/depth-prep.mjs";
import { findAlignment, warp, ncc, edges } from "../scripts/align.mjs";
import { quantize, groundMode } from "../scripts/core.mjs";
import { footHeight } from "../scripts/tokens.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; };
const near = (a, b, e, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

t("an image model's map is never levelled; every other depth file is", () => {
  assert.equal(wantsLevel("a/b/pokoj.generative-mxnocmwq_depth.png?rev=2"), false);
  assert.equal(wantsLevel("a/b/pokoj.da2-small-abc_depth.png"), true);
  assert.equal(wantsLevel(undefined), true);
  const w = 64, h = 48, D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) D[y * w + x] = 0.1 + 0.4 * (x / w) + (x > 20 && x < 30 && y > 20 && y < 30 ? 0.3 : 0);
  assert.ok(prepareHeights(D, w, h).leveled > 0);
  assert.equal(prepareHeights(D, w, h, { level: false }).leveled, 0);
});

t("an image model's blank outside takes the floor's height; a map whose floor is 0 is left alone", () => {
  const D = new Float32Array(1000);
  for (let i = 0; i < 1000; i++) D[i] = i < 200 ? 0 : i < 900 ? 0.5 : 1;
  near(fillBlank(D)[0], 0.5, 0.01);
  near(prepareHeights(D, 40, 25, { level: false }).ground, 0.5, 0.01);
  const F = new Float32Array(1000);
  for (let i = 0; i < 1000; i++) F[i] = i < 600 ? 0 : i < 700 ? 0.1 : 0.8;
  assert.equal(fillBlank(F), F);
});

t("heights from RGBA: R channel, uncovered rim takes the nearest covered pixel", () => {
  const w = 4, h = 3, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const j = (y * w + x) * 4;
    if (x >= 1 && x <= 2 && y >= 1) { rgba[j] = 100 + x; rgba[j + 1] = 7; rgba[j + 2] = 9; rgba[j + 3] = 255; }
  }
  const D = heightsFromRgba(rgba, w, h);
  near(D[0], 101 / 255, 1e-6); near(D[3], 102 / 255, 1e-6); near(D[2 * w + 1], 101 / 255, 1e-6);
});

t("heights from RGBA: a partly covered rim pixel (non-premultiplied data) keeps its height, and so does the margin copied from it", () => {
  const w = 5, h = 1, rgba = new Uint8ClampedArray(w * h * 4);
  for (let x = 1; x < w; x++) { const j = x * 4; rgba[j] = rgba[j + 1] = rgba[j + 2] = 102; rgba[j + 3] = x === 1 ? 180 : 255; }
  const D = heightsFromRgba(rgba, w, h);
  for (let x = 0; x < w; x++) near(D[x], 102 / 255, 1e-6, `x ${x}`);
});

t("morph: running max/min equals brute force", () => {
  const w = 23, h = 17, D = new Float32Array(w * h);
  for (let i = 0; i < D.length; i++) D[i] = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
  for (const r of [1, 2, 4]) for (const isMax of [true, false]) {
    const M = morph(D, w, h, r, isMax);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = isMax ? -Infinity : Infinity;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
        v = isMax ? Math.max(v, D[yy * w + xx]) : Math.min(v, D[yy * w + xx]);
      }
      assert.equal(M[y * w + x], Math.fround(v));
    }
  }
});

t("closing fills a thin groove, median kills a speck", () => {
  const w = 20, h = 20, D = new Float32Array(w * h).fill(0.8);
  for (let y = 0; y < h; y++) D[y * w + 10] = 0.2;           // 1 px dark groove in a roof
  const C = closing(D, w, h, 1);
  assert.ok(C.every((v) => Math.abs(v - 0.8) < 1e-6));
  const S = new Float32Array(w * h).fill(0.3); S[5 * w + 5] = 0.9;
  assert.ok(Math.abs(median3(S, w, h)[5 * w + 5] - 0.3) < 1e-6);
});

t("prepare: the floor ends exactly on the quantised ground; a crate keeps its height", () => {
  const w = 120, h = 100, D = new Float32Array(w * h);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const crate = x >= 40 && x < 70 && y >= 30 && y < 60;
    D[y * w + x] = crate ? 0.75 + (rnd() - 0.5) * 0.02 : 0.33 + (rnd() - 0.5) * 0.04;   // floor noise ±0.02
  }
  const r = prepareHeights(D, w, h, { clean: true });
  near(r.groundAuto, 0.33, 0.021);
  const gq = quantize(r.ground * 1);
  let floorOff = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const crate = x >= 38 && x < 72 && y >= 28 && y < 62;
    if (!crate && r.q[y * w + x] !== gq) floorOff++;
  }
  assert.equal(floorOff, 0, "every floor texel equals the ground");
  near(r.q[45 * w + 55] / 255, 0.75, 0.02);
  near(r.hMax, 0.76, 0.02); near(r.hMin, r.ground, 1e-9);
  const raw = prepareHeights(D, w, h, { clean: false, ground: 0.4 });
  near(raw.ground, quantize(0.4) / 255, 1e-9);
});

t("a tilted, bulging floor is flattened to the ground; objects keep their height over it", () => {
  const w = 300, h = 400, D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0.04 + 0.08 * (y / h) + 0.02 * Math.exp(-((x - 150) ** 2 + (y - 200) ** 2) / 8000);   // tilt + a soft bulge
    if (x >= 100 && x < 160 && y >= 250 && y < 330) v += 0.5;                                     // a box
    D[y * w + x] = v;
  }
  const r = prepareHeights(D, w, h, {});
  let off = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const box = x >= 96 && x < 164 && y >= 246 && y < 334;
    if (!box && r.q[y * w + x] !== Math.round(r.ground * 255)) off++;
  }
  assert.ok(off / (w * h) < 0.002, `floor texels off the ground: ${off}`);
  near(r.q[290 * w + 130] / 255 - r.ground, 0.5, 0.04, "box height over its floor");
});

// 2026-12-06, scene "map 3d" (owner: "mapa pusta", "tokeny pływają"): its depth (Depth Anything V2 Large on an oblique aerial map)
// was 99 % one slope (near edge bright, far edge dark) with the roofs ~11 % on top, percentile-clipped (1 % at exactly 0 and 1).
// The ground mode landed on a clip pile or mid-slope; the local floor fit (gentle tilts only) then flattened one half and lifted
// the other as a slab (tokens there floated) or, with the ground at the top pile, lifted EVERYTHING onto it (an empty map).
const oblique = (w, h) => {
  const D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0.02 + 0.9 * Math.pow(y / (h - 1), 0.8);
    if ((Math.floor(x / 20) + Math.floor(y / 20)) % 3 === 0 && x % 20 > 4 && y % 20 > 4) v += 0.1;   // blocks
    D[y * w + x] = v;
  }
  // percentile normalisation like ai-gen's (1 % clipped at each end)
  const s = Float32Array.from(D).sort(), lo = s[Math.floor(s.length * 0.01)], hi = s[Math.floor(s.length * 0.99)];
  for (let i = 0; i < D.length; i++) D[i] = Math.round(Math.min(1, Math.max(0, (D[i] - lo) / (hi - lo))) * 255) / 255;
  return D;
};

t("ground mode: the small clip piles at exactly 0 / 1 never win; a real floor at 0 still does", () => {
  const v = new Float32Array(10000);
  for (let i = 0; i < v.length; i++) v[i] = i < 150 ? 1 : i < 300 ? 0 : 0.05 + 0.9 * ((i * 7919) % 9700) / 9700;   // 1.5 % piles, an even spread
  const g = groundMode(v);
  assert.ok(g > 0.02 && g < 0.98, `ground ${g}`);
  const f = new Float32Array(1000).map((_, i) => (i < 400 ? 0 : (i % 9) / 9 + 0.05));
  near(groundMode(f), 0.5 / 128, 1e-9, "a floor painted at 0 (40 %) is the ground");
});

t("an oblique map (one slope over the whole range + blocks) is levelled: the floor is the ground everywhere, blocks stand, tokens on the floor stay down", () => {
  const w = 240, h = 160, D = oblique(w, h);
  const r = prepareHeights(D, w, h, { clean: true });
  assert.ok(r.leveled > 0.5, `levelled ${r.leveled}`);
  assert.equal(r.flat, false);
  const gq = Math.round(r.ground * 255);
  // floor texels (between the blocks) at the top and at the bottom are the ground: no slab
  for (const y of [10, h - 12]) {
    let off = 0, n = 0;
    for (let x = 0; x < w; x++) { if ((Math.floor(x / 20) + Math.floor(y / 20)) % 3 === 0) continue; n++; if (Math.abs(r.q[y * w + x] - gq) > 3) off++; }
    assert.ok(off / n < 0.1, `row ${y}: ${off}/${n} floor texels off the ground`);
  }
  // a block near the camera and one far away both stand over the floor
  assert.ok(r.q[12 * w + 12] - gq > 20, `far block ${r.q[12 * w + 12]} vs ${gq}`);
  assert.ok(r.q[(h - 8) * w + 72] - gq > 20 || r.q[(h - 28) * w + 12] - gq > 20, "a near block stands");
  // a token on the floor near the camera (bottom) is not lifted (before: +0.3..0.5 on the slab)
  const rect = { x: 0, y: 0, w, h };
  const tok = footHeight(r.q, w, h, 30, h - 10, 8, 8, rect, r.ground);
  near(tok, r.ground, 0.02, "token on the near floor");
});

t("a depth with no relief (one value, or only a slope) is held flat at the ground: nothing leans, no token rises", () => {
  const w = 200, h = 120, ramp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ramp[y * w + x] = Math.round((y / (h - 1)) * 255) / 255;
  for (const D of [ramp, new Float32Array(w * h).fill(0.6)]) {
    const r = prepareHeights(D, w, h, { clean: true, keep: true });
    assert.ok(r.flat, "flat");
    assert.equal(r.hMin, r.hMax);
    assert.ok(r.q.every((b) => b === r.q[0]));
    assert.ok(r.S.every((v) => v === r.S[0]));
    near(footHeight(r.q, w, h, 100, 110, 20, 20, { x: 0, y: 0, w, h }, r.ground), r.ground, 1e-9);
  }
  assert.equal(prepareHeights(ramp, w, h, { clean: false }).flat, "ramp", "also without the clean-up");
});

t("auto-align recovers a known scale + shift (synthetic map and drifted depth)", () => {
  // map: blocks of different brightness; depth: the same blocks as heights, drawn with a drift
  const W = 300, H = 480;
  const blocks = [];
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  for (let i = 0; i < 22; i++) blocks.push({ x: rnd() * (W - 60), y: rnd() * (H - 60), w: 15 + rnd() * 45, h: 15 + rnd() * 45, v: 0.3 + rnd() * 0.7 });
  const col = new Float32Array(W * H).fill(0.15);
  for (const b of blocks) for (let y = Math.floor(b.y); y < b.y + b.h; y++) for (let x = Math.floor(b.x); x < b.x + b.w; x++) col[y * W + x] = b.v;
  // depth image at 1.6x the map's size, with the true drift: map px (x, y) reads depth px ((x - W/2) sx + W/2 + tx) * dw / W
  const truth = { sx: 1.025, sy: 0.988, tx: 6, ty: -4 };
  const dw = 480, dh = 768, dep = new Float32Array(dw * dh).fill(0.2);
  for (let Y = 0; Y < dh; Y++) for (let X = 0; X < dw; X++) {
    // invert: depth px -> map px
    const x = ((X * W / dw) - W / 2 - truth.tx) / truth.sx + W / 2, y = ((Y * H / dh) - H / 2 - truth.ty) / truth.sy + H / 2;
    for (const b of blocks) if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) { dep[Y * dw + X] = 0.4 + b.v * 0.5; break; }
  }
  const a = findAlignment(col, W, H, dep, dw, dh, { sizes: [150, 300, 300] });
  assert.ok(a.score > a.base + 0.05, `score ${a.score} vs base ${a.base}`);
  near(a.sx, truth.sx, 0.004, "sx"); near(a.sy, truth.sy, 0.004, "sy");
  near(a.tx, truth.tx, 1.2, "tx"); near(a.ty, truth.ty, 1.2, "ty");
  const plain = ncc(edges(col, W, H), edges(warp(dep, dw, dh, W, H, { sx: 1, sy: 1, tx: 0, ty: 0 }), W, H), W, H, 4);
  assert.ok(plain < a.score);
  // a depth drawn without drift (a model run on this very map) keeps the plain stretch
  const dep0 = new Float32Array(dw * dh).fill(0.2);
  for (let Y = 0; Y < dh; Y++) for (let X = 0; X < dw; X++) {
    const x = X * W / dw, y = Y * H / dh;
    for (const b of blocks) if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) { dep0[Y * dw + X] = 0.4 + b.v * 0.5; break; }
  }
  const z = findAlignment(col, W, H, dep0, dw, dh, { sizes: [150, 300, 300] });
  assert.deepEqual([z.sx, z.sy, z.tx, z.ty], [1, 1, 0, 0], JSON.stringify(z));
});

console.log(`test-prep: ${n} passed`);
