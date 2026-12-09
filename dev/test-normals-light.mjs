// node dev/test-normals-light.mjs — 2026-12-09 (owner: "dodaj obsługę"): a map whose depth came with Nano Banana 3 surface
// normals (ai-gen saves `<map>..._normals.png` next to its depth; api.depthMaps.normalsOf) lights its relief from them: the
// cursor light, the scene lights and their shadows read the slope map, which is made from the normals instead of the depth.
// Proves: (1) WITHOUT normals every slope is byte for byte what it was (the old slopeMap / slope job code is kept below as the
// reference); (2) the normals' slopes give the shader's Lambert the normal itself back; (3) edits / painting still shade on top;
// (4) which loads use normals (never a baked depth, only the nb3 encoding). The canvas parts (drawing the file aligned like the
// depth) run in the browser (checked live on a lane).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handle, testHooks, bakeSlopes } from "../scripts/depth-io.mjs";
import { EditLayer, TILE_N, BIAS, DSCALE, LUT, to16, H16, composeRect, histOf } from "../scripts/depth-edit-core.mjs";
import {
  slopeMap, slopeSigma, blur3, encodeSlope, decodeSlope, slopeFloats, encodeSlopes, normalSlopes, normalSlopeK, normalsChoice, lambert,
  normalsRead, bakedNormals,
  RELIEF_SQUARES, NORMAL_NZ_MIN, NORMAL_RELIEF, SLOPE_MAX
} from "../scripts/light.mjs";
import { slopeReach } from "../scripts/drape-core.mjs";
import { bakedOf, bakeNormalsPath, bakePath } from "../scripts/depth-shape-core.mjs";
import { mapKey } from "../scripts/core.mjs";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log(`ok   ${name}`); } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; } };
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---- the slope code as it was before 2026-12-09 (light.mjs slopeMap, depth-io.mjs slopeBytes), the reference for "unchanged"
function oldSlopeMap(S, w, h, sigma = slopeSigma(w, h)) {
  const B = blur3(S, w, h, sigma), out = new Uint8Array(w * h * 2);
  for (let y = 0; y < h; y++) {
    const ya = y > 0 ? y - 1 : 0, yb = y < h - 1 ? y + 1 : h - 1, dy = yb - ya || 1;
    for (let x = 0; x < w; x++) {
      const xa = x > 0 ? x - 1 : 0, xb = x < w - 1 ? x + 1 : w - 1, dx = xb - xa || 1;
      const i = y * w + x;
      out[i * 2] = encodeSlope((B[y * w + xb] - B[y * w + xa]) / dx);
      out[i * 2 + 1] = encodeSlope((B[yb * w + x] - B[ya * w + x]) / dy);
    }
  }
  return out;
}
function oldSlopeBytes(B, rw, rh, out) {
  const g = new Uint8Array(out.w * out.h * 2);
  for (let y = 0; y < out.h; y++) {
    const yy = out.y + y, ya = yy > 0 ? yy - 1 : 0, yb = yy < rh - 1 ? yy + 1 : rh - 1, dy = yb - ya || 1;
    for (let x = 0; x < out.w; x++) {
      const xx = out.x + x, xa = xx > 0 ? xx - 1 : 0, xb = xx < rw - 1 ? xx + 1 : rw - 1, dx = xb - xa || 1, j = (y * out.w + x) * 2;
      g[j] = encodeSlope((B[yy * rw + xb] - B[yy * rw + xa]) / dx);
      g[j + 1] = encodeSlope((B[yb * rw + xx] - B[ya * rw + xx]) / dy);
    }
  }
  return g;
}

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
function terrain(w, h) {
  const S = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    S[y * w + x] = 0.2 + 0.1 * Math.sin(x / 9) * Math.cos(y / 13) + (x > 40 && x < 70 && y > 20 && y < 50 ? 0.35 : 0) + 0.02 * rnd();
  }
  return S;
}
/** NB3-encoded RGBA of one normal everywhere (or per pixel through fn(x, y) -> [nx, ny, nz]). */
function normalsRgba(w, h, fn) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let [nx, ny, nz] = fn(x, y);
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    px.set([Math.round(((1 - nx) / 2) * 255), Math.round(((1 + ny) / 2) * 255), Math.round(((1 + nz) / 2) * 255), 255], (y * w + x) * 4);
  }
  return px;
}

// ---------------------------------------------------------------- (1) unchanged without normals
await t("without normals: slopeMap is byte for byte the old one (refactor into slopeFloats + encodeSlopes)", () => {
  for (const [w, h] of [[97, 61], [160, 120], [1, 1], [3, 200]]) {
    const S = terrain(w, h);
    assert.deepEqual(Array.from(slopeMap(S, w, h)), Array.from(oldSlopeMap(S, w, h)), `${w}x${h}`);
    assert.deepEqual(Array.from(slopeMap(S, w, h, 3.5)), Array.from(oldSlopeMap(S, w, h, 3.5)));
    const B = blur3(S, w, h, 2), out = { x: Math.min(2, w - 1), y: Math.min(3, h - 1), w: Math.max(1, w - 4), h: Math.max(1, h - 5) };
    assert.deepEqual(Array.from(encodeSlopes(slopeFloats(B, w, h, out))), Array.from(oldSlopeBytes(B, w, h, out)));
  }
});

/** A kept depth (depth-io cache) of w x h: terrain G, one edited tile (a 0.5-high roof) at tile `ti`; `N` = normals' slopes or none. */
function kept(w, h, { N = null, ti = 1 } = {}) {
  const S = terrain(w, h), G16 = new Uint16Array(w * h);
  for (let i = 0; i < S.length; i++) G16[i] = to16(S[i]);
  const E = new EditLayer(w, h), T = E.ensure(ti);
  for (let k = 0; k < TILE_N; k++) { T.v[k] = BIAS + 0.5 * DSCALE; T.w[k] = 255; }
  const q = new Uint8Array(w * h);
  for (let i = 0; i < q.length; i++) q[i] = LUT[G16[i]];
  const c = { key: "k1", w, h, ground: 0.2, G16, E, hist: histOf(q), light: true, sigma: slopeSigma(w, h), N };
  testHooks.set(c);
  return c;
}
const roofB16 = (c) => {
  const all = { x: 0, y: 0, w: c.w, h: c.h }, F = composeRect(c.G16, c.w, c.h, c.E, all, c.ground), B16 = new Uint16Array(F.length);
  for (let i = 0; i < F.length; i++) B16[i] = to16(F[i]);
  return B16;
};
const rectOf = (B16, w, r) => { const b = new Uint16Array(r.w * r.h); for (let y = 0; y < r.h; y++) b.set(B16.subarray((r.y + y) * w + r.x, (r.y + y) * w + r.x + r.w), y * r.w); return b; };

await t("without normals: the paint slope job and reedit give the old bytes (extra key / at change nothing)", async () => {
  const c = kept(200, 100);
  const B16 = roofB16(c), reach = slopeReach(c.sigma);
  const write = { x: 60, y: 10, w: 70, h: 40 }, rd = { x: write.x - reach, y: write.y - reach, w: write.w + 2 * reach, h: write.h + 2 * reach };
  const b = rectOf(B16, 200, rd), F = Float32Array.from(b, (v) => v / H16);
  const out = { x: reach, y: reach, w: write.w, h: write.h };
  const old = oldSlopeBytes(blur3(F, rd.w, rd.h, c.sigma), rd.w, rd.h, out);
  assert.deepEqual(Array.from((await handle("slope", { b, rw: rd.w, rh: rd.h, sigma: c.sigma, out })).g), Array.from(old));
  assert.deepEqual(Array.from((await handle("slope", { b, rw: rd.w, rh: rd.h, sigma: c.sigma, out, key: "k1", at: rd })).g), Array.from(old));
  const r = await handle("reedit", { key: "k1", edits: null });
  const e = r.rects[0], rr = { x: e.grect.x - reach, y: e.grect.y - reach };
  const readR = { x: Math.max(0, e.grect.x - reach), y: Math.max(0, e.grect.y - reach) };
  readR.w = Math.min(200, e.grect.x + e.grect.w + reach) - readR.x; readR.h = Math.min(100, e.grect.y + e.grect.h + reach) - readR.y;
  const F0 = composeRect(c.G16, 200, 100, null, readR, c.ground);
  assert.deepEqual(Array.from(e.g), Array.from(oldSlopeBytes(blur3(F0, readR.w, readR.h, c.sigma), readR.w, readR.h, { x: e.grect.x - readR.x, y: e.grect.y - readR.y, w: e.grect.w, h: e.grect.h })));
  assert.ok(rr);
});

// ---------------------------------------------------------------- (2) normals -> slopes -> the shader's Lambert
await t("normal slopes: facing the camera = flat (128); the Lambert of the decoded slope is the normal's own dot with the light", () => {
  const w = 40, h = 30, tps = 20, k = normalSlopeK(tps);
  near(k, 1 / (RELIEF_SQUARES * tps));
  const flat = normalSlopes(normalsRgba(w, h, () => [0, 0, 1]), w, h, k);
  assert.ok(encodeSlopes(flat).every((v) => v === 128));
  // a ramp on the right quarter: normal leaning +x (facing right, camera space) and +y (facing up the picture); the flat left half
  // is the median floor, so the levelling takes nothing away
  const a = 0.5, b = 0.3, nTrue = [Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)];
  const s = normalSlopes(normalsRgba(w, h, (x) => (x >= 30 ? nTrue : [0, 0, 1])), w, h, k, 0, 1);   // (gain 1: the true normals)
  const i = 15 * w + 35;
  assert.ok(s.x[i] < 0, "facing right: height falls to the right");
  assert.ok(s.y[i] > 0, "facing up the picture: height grows down the texture");
  // the shader: slope per screen px = texel slope x texels per px; zr = RELIEF_SQUARES x px per square; screen y down
  const sq = 64, zr = RELIEF_SQUARES * sq, texPerPx = tps / sq;
  const g = encodeSlopes(s);
  const slopePx = { x: decodeSlope(g[i * 2] / 255) * texPerPx, y: decodeSlope(g[i * 2 + 1] / 255) * texPerPx };
  for (const L of [[100, -40, 120], [-80, 30, 60], [0, 0, 200]]) {
    const ll = Math.hypot(...L), want = (nTrue[0] * L[0] - nTrue[1] * L[1] + nTrue[2] * L[2]) / ll;   // camera y up = screen -y
    near(lambert(slopePx, L[0], L[1], L[2], zr), want, 0.02, `light ${L}`);
  }
});

await t("normal slopes: a wall is held at NORMAL_NZ_MIN (finite); a picture tilted as a whole is levelled to flat", () => {
  const w = 20, h = 20, k = normalSlopeK(10);
  const wall = normalSlopes(normalsRgba(w, h, (x) => (x < 10 ? [0, 0, 1] : x < 12 ? [1, 0, 0] : [0, 0, 1])), w, h, k, 0);
  const m = Math.max(...wall.x.map(Math.abs));
  assert.ok(Number.isFinite(m) && m <= (1 / NORMAL_NZ_MIN) * k * NORMAL_RELIEF * 1.01, `${m}`);
  const tilted = normalSlopes(normalsRgba(w, h, () => [0, 0.3, 0.95]), w, h, k);
  assert.ok(encodeSlopes(tilted).every((v) => v === 128), "an oblique picture's floor tilt is taken away, like the depth's");
  assert.ok(k * 10 < SLOPE_MAX * 100);
});

await t("normal slopes: the relief gain (NORMAL_RELIEF, 2026-12-09) scales the true slopes; flat stays flat", () => {
  const w = 40, h = 30, k = normalSlopeK(20), fn = (x, y) => (x >= 30 ? [0.4, -0.2, 0.9] : [0.1 * Math.sin(y / 3), 0, 1]);
  assert.ok(NORMAL_RELIEF > 1);
  const one = normalSlopes(normalsRgba(w, h, fn), w, h, k, 0, 1), dflt = normalSlopes(normalsRgba(w, h, fn), w, h, k, 0);
  for (let i = 0; i < w * h; i++) { near(dflt.x[i], one.x[i] * NORMAL_RELIEF, 1e-6); near(dflt.y[i], one.y[i] * NORMAL_RELIEF, 1e-6); }
  assert.ok(encodeSlopes(normalSlopes(normalsRgba(w, h, () => [0, 0, 1]), w, h, k)).every((v) => v === 128));
  // a 15° rib: the gain makes its Lambert half a radius from the light differ visibly from flat ground
  const rib = normalSlopes(normalsRgba(w, h, (x) => (x >= 30 ? [Math.sin(0.26), 0, Math.cos(0.26)] : [0, 0, 1])), w, h, k, 0, 1);
  const sq = 64, zr = RELIEF_SQUARES * sq, tpp = 20 / sq, L = [-120, 0, 0.6 * 4 * sq];
  const lit = (g) => lambert({ x: g * tpp, y: 0 }, L[0], L[1], L[2], zr) / lambert({ x: 0, y: 0 }, L[0], L[1], L[2], zr);
  const plain = Math.abs(lit(rib.x[35]) - 1), gained = Math.abs(lit(rib.x[35] * NORMAL_RELIEF) - 1);
  assert.ok(plain < 0.3 && gained > 2 * plain, `${plain} ${gained}`);
});

// ---------------------------------------------------------------- (3) edits on top of normals
await t("with normals: the load's slope = normals + the edits' change; the paint slope job and reedit keep the normals", async () => {
  const w = 200, h = 100, tps = 25;
  const N = normalSlopes(normalsRgba(w, h, (x, y) => [0.2 * Math.sin(x / 7), 0.15 * Math.cos(y / 5), 1]), w, h, normalSlopeK(tps));
  const c = kept(w, h, { N });
  const reach = slopeReach(c.sigma);
  // outside the edited tile (x 64..127) and its reach: exactly the normals
  const write = { x: 0, y: 0, w: 200, h: 100 }, B16 = roofB16(c);
  const { g } = await handle("slope", { b: rectOf(B16, w, write), rw: w, rh: h, sigma: c.sigma, out: { x: 0, y: 0, w, h }, key: "k1", at: { x: 0, y: 0 } });
  const nb = encodeSlopes(N);
  for (const [x, y] of [[5, 5], [30, 80], [180, 50], [150, 90]]) for (let ch = 0; ch < 2; ch++) assert.equal(g[(y * w + x) * 2 + ch], nb[(y * w + x) * 2 + ch], `${x},${y}`);
  // on the roof's edge: the normals + the roof's own slope (a step up at x = 64)
  const j = (30 * w + 64) * 2;
  assert.ok(decodeSlope(g[j] / 255) > decodeSlope(nb[j] / 255) + 0.01, "the painted roof's edge still shades");
  // a key that is not the kept depth's: the depth's slopes (as before)
  const other = await handle("slope", { b: rectOf(B16, w, write), rw: w, rh: h, sigma: c.sigma, out: { x: 0, y: 0, w, h }, key: "nope", at: { x: 0, y: 0 } });
  assert.deepEqual(Array.from(other.g), Array.from(slopeMap(Float32Array.from(rectOf(B16, w, write), (v) => v / H16), w, h, c.sigma)));
  // reedit back to no edits: the rect's slopes are the normals again
  const r = await handle("reedit", { key: "k1", edits: null });
  const e = r.rects[0];
  for (let y = 0; y < e.grect.h; y += 7) for (let x = 0; x < e.grect.w; x += 7) for (let ch = 0; ch < 2; ch++) {
    assert.equal(e.g[(y * e.grect.w + x) * 2 + ch], nb[((e.grect.y + y) * w + e.grect.x + x) * 2 + ch]);
  }
  assert.ok(reach > 0);
});

// ---------------------------------------------------------------- (4) which loads use normals
await t("normalsChoice: an nb3 file (ai-gen's, or a bake's own), with a grid; else null (as before)", () => {
  const info = { path: "worlds/x/yard-webp-1.generative-r9_normals.png", encoding: "nb3" };
  assert.deepEqual(normalsChoice({ path: "a_depth.png", source: "scene" }, info, 20), { path: info.path, k: normalSlopeK(20) });
  assert.deepEqual(normalsChoice({ path: "a_depth.png", source: "aigen" }, info, 20)?.path, info.path);
  assert.equal(normalsChoice({ path: "a.png", source: "baked" }, info, 20), null, "a bake without normals of its own: none (ai-gen's are never asked)");
  assert.equal(normalsChoice({ path: "a.png", source: "baked", normals: null }, info, 20), null);
  const bn = { path: "worlds/w/moinens-map-parallax/baked/S-m1-t-normals.png", encoding: "nb3" };
  assert.deepEqual(normalsChoice({ path: "a.png", source: "baked", normals: bn }, null, 20), { path: bn.path, k: normalSlopeK(20), baked: true });
  assert.equal(normalsChoice({ path: "a.png", source: "baked", normals: { ...bn, encoding: "x" } }, null, 20), null);
  assert.equal(normalsChoice({ path: "a.png", source: "baked", normals: bn }, null, 0), null);
  assert.equal(normalsChoice({ path: "a_depth.png", source: "scene" }, null, 20), null);
  assert.equal(normalsChoice({ path: "a_depth.png", source: "scene" }, { ...info, encoding: "other" }, 20), null);
  assert.equal(normalsChoice({ path: "a_depth.png", source: "scene" }, info, 0), null);
  assert.equal(normalsChoice(null, info, 20), null);
});

await t("wiring: main asks ai-gen's normalsOf only for the light, passes {url, k}; loadDepth falls back to slopeMap", () => {
  const m = read("scripts/main.mjs");
  assert.match(m, /const nf = v\.wantSlope \? await normalsFor\(found, texPerSquare\) : null;/);
  assert.match(m, /const nc = normalsChoice\(found, await normalsInfo\(found\), texPerSquare\);/);
  assert.match(m, /job: \{ url: urlOf\(nc\.path\), k: nc\.k, \.\.\.\(nc\.baked \? \{ baked: true \} : \{\}\) \}/);
  assert.match(m, /\.\.\.\(normals \? \{ normals \} : \{\}\)/);
  assert.match(m, /normalsFor: \(v\) => \(v\?\.depth \? normalsFor\(v\.depth, v\.loadTexPerSquare \?\? 0\)/);
  assert.match(m, /source: "baked", ground: bk\.ground, tag: bk\.tag, normals: bk\.normals \}/);
  const dp = read("scripts/depth-paint.mjs");
  assert.match(dp, /const normals = await bakeNormals\(path\);/);
  assert.match(dp, /tag, \.\.\.\(normals \? \{ normals \} : \{\}\),/);
  assert.match(dp, /host\.runJob\("bakeNormals", \{ b: B16\.slice\(\), g: G16\.slice\(\), w, h, sigma, normals: nf\.job/);
  assert.match(m, /api\?\.depthMaps\?\.normalsOf\?\.\(found\.path\)/);
  const io = read("scripts/depth-io.mjs");
  assert.match(io, /if \(job\.light && job\.normals\?\.url\)/);
  assert.match(io, /\} else r\.g = slopeMap\(S, job\.w, job\.h\);/);
  assert.match(read("scripts/depth-paint.mjs"), /key: v\.cacheKey, at: \{ x: read\.x, y: read\.y \}/);
});

// ---------------------------------------------------------------- (5) the bake keeps the normals (2026-12-09)
/** A paint session's G16 / B16 of kept depth `c` (B = G + the edited roof). */
const sessionOf = (c) => ({ g: c.G16.slice(), b: roofB16(c) });

await t("bake: the baked normals read back (normalsRead baked) give the bake-time light slopes, the gain once (8-bit encoding)", async () => {
  const w = 200, h = 100, tps = 25, k = normalSlopeK(tps);
  const N = normalSlopes(normalsRgba(w, h, (x, y) => [0.25 * Math.sin(x / 6), 0.2 * Math.cos(y / 4), 1]), w, h, k);
  const c = kept(w, h, { N }), { g, b } = sessionOf(c);
  const s = await bakeSlopes({ b, g, w, h, sigma: c.sigma }, N);
  // the bake-time slopes are what the light shows now: normals + the edits' change (the load / paint job's own bytes)
  const live = (await handle("slope", { b, rw: w, rh: h, sigma: c.sigma, out: { x: 0, y: 0, w, h }, key: "k1", at: { x: 0, y: 0 } })).g;
  assert.deepEqual(Array.from(encodeSlopes(s)), Array.from(live));
  const px = bakedNormals(s, w, h, k), back = normalsRead(px, w, h, k, true);
  let worst = 0, worstByte = 0;
  const bb = encodeSlopes(back), sb = encodeSlopes(s);
  for (let i = 0; i < w * h; i++) {
    for (const [a, z] of [[back.x[i], s.x[i]], [back.y[i], s.y[i]]]) {
      const ga = a / (k * NORMAL_RELIEF), gz = z / (k * NORMAL_RELIEF);
      worst = Math.max(worst, Math.abs(ga - gz) / (1 + gz * gz));   // geometric gradient error, relative to the 8-bit normal's step
    }
    worstByte = Math.max(worstByte, Math.abs(bb[i * 2] - sb[i * 2]), Math.abs(bb[i * 2 + 1] - sb[i * 2 + 1]));
  }
  assert.ok(worst < 0.02, `gradient error ${worst}`);
  // the light's Lambert under a light: the same within 1 %
  const sq = 64, zr = RELIEF_SQUARES * sq, tpp = tps / sq;
  for (const i of [15 * w + 35, 30 * w + 64, 60 * w + 120, 90 * w + 190]) for (const L of [[100, -40, 120], [-80, 30, 60]]) {
    const at = (S) => lambert({ x: S.x[i] * tpp, y: S.y[i] * tpp }, L[0], L[1], L[2], zr);
    near(at(back), at(s), 0.01, `texel ${i}`);
  }
  // the gain is applied once: the file holds the slopes WITHOUT it (its true normals = s / NORMAL_RELIEF), the read adds it back
  const plain = normalSlopes(px, w, h, k, 0, 1, false), j = 30 * w + 64;
  near(plain.x[j] * NORMAL_RELIEF, s.x[j], k * NORMAL_RELIEF * 0.012);
  near(back.x[j], s.x[j], k * NORMAL_RELIEF * 0.012);
  console.log(`     (round trip: worst gradient error ${worst.toFixed(4)}, worst slope byte ${worstByte})`);
  assert.ok(worstByte <= 8, `byte ${worstByte}`);
});

await t("bake: the painted roof is in the baked normals; without edits the bake's normals are the normals", async () => {
  const w = 200, h = 100, k = normalSlopeK(25);
  const N = normalSlopes(normalsRgba(w, h, (x) => [0.15 * Math.sin(x / 5), 0, 1]), w, h, k);
  const c = kept(w, h, { N });
  const { g, b } = sessionOf(c);
  const back = normalsRead(bakedNormals(await bakeSlopes({ b, g, w, h, sigma: c.sigma }, N), w, h, k), w, h, k, true);
  const j = 30 * w + 64;
  assert.ok(back.x[j] > N.x[j] + 0.01, "the roof's edge shades after the bake");
  const plain = normalsRead(bakedNormals(await bakeSlopes({ b: g, g, w, h, sigma: c.sigma }, N), w, h, k), w, h, k, true);
  for (const i of [5 * w + 5, 50 * w + 100, j]) near(plain.x[i] / (k * NORMAL_RELIEF), N.x[i] / (k * NORMAL_RELIEF), 0.012);
});

await t("bake: the baked map entry carries its normals (bakedOf), their file sits next to the bake", () => {
  const src = "maps/a.webp", key = mapKey(src), path = bakePath("w", "S", key, "t1");
  assert.equal(bakeNormalsPath(path), `worlds/w/moinens-map-parallax/baked/S-${key}-t1-normals.png`);
  const raw = (normals) => ({ auto: { [key]: { map: src, baked: { path, ground: 0.2, w: 4, h: 4, at: 1, ...(normals !== undefined ? { normals } : {}) } } } });
  assert.deepEqual(bakedOf(raw({ path: bakeNormalsPath(path), encoding: "nb3" }), src).normals, { path: bakeNormalsPath(path), encoding: "nb3" });
  assert.equal(bakedOf(raw(undefined), src).normals, null, "a bake from before 2026-12-09 / of a map without normals");
  assert.equal(bakedOf(raw({ path: "" }), src).normals, null);
});

function near(a, b, eps = 1e-9, msg = "") { assert.ok(Math.abs(a - b) < eps, `${msg} ${a} != ${b}`); }

console.log(`\n${n} passed${process.exitCode ? ", some FAILED" : ""}`);
