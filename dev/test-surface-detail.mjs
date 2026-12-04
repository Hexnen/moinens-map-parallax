// node dev/test-surface-detail.mjs — the surface texture in the cursor light (scripts/light.mjs detailMap, dev/surface-detail.md):
// the bake from the map picture (flat = flat, seams become grooves, painted shadows stay a gentle step, contrast does not matter),
// the gain, the settings, and the shader carrying it only in the background's light program (off = the source as before).
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import {
  detailMap, decodeDetail, detailGain, detailSigma, cleanDetailStrength, shadeAt, DETAIL_DEFAULT, DETAIL_STRENGTH_DEFAULT, DETAIL_GMAX,
  DETAIL_AMP_SQUARES, DETAIL_KEY, DETAIL_STRENGTH_KEY, detailBump, detailGrad, tileDetailSize, tileDetailM, mapDetailM,
  TILE_DETAIL_MAX_SIDE, TILE_DETAIL_TEX_PER_SQUARE, DETAIL_OFF_KEY, DETAIL_OLD_KEY, DETAIL_FLAG_KEYS, cleanDetailFlag, detailChoice, detailMigration,
  DETAIL_WHERE_KEY, DETAIL_WHERE, DETAIL_WHERE_MODES, DETAIL_WHERE_DEFAULT, DETAIL_STEADY, steadyOf
} from "../scripts/light.mjs";
import { evictable, tileDetailJob } from "../scripts/tile-detail.mjs";
import { cacheKey } from "../scripts/depth-io.mjs";
import { fragmentSource, detailOf } from "../scripts/filter.mjs";
import { plainLight } from "./shader-strip.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

const W = 96, H = 64;
const picture = (fn) => {
  const p = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = fn(x, y), j = (y * W + x) * 4; p[j] = p[j + 1] = p[j + 2] = v; p[j + 3] = 255; }
  return p;
};
const gx = (m, x, y) => decodeDetail(m[(y * W + x) * 2] / 255), gy = (m, x, y) => decodeDetail(m[(y * W + x) * 2 + 1] / 255);
const maxAbs = (m, x0, x1) => { let a = 0; for (let y = 4; y < H - 4; y++) for (let x = x0; x < x1; x++) a = Math.max(a, Math.abs(gx(m, x, y)), Math.abs(gy(m, x, y))); return a; };
// bricks: light faces, dark mortar every 8 texels (and a little texture so the robust scale is not all seams)
const bricks = (x, y) => ((x % 8 === 0 || y % 6 === 0) ? 70 : 170 + ((x * 7 + y * 13) % 5));

t("settings: on by default, strength in range, junk = default", () => {
  assert.equal(DETAIL_DEFAULT, true); assert.equal(DETAIL_STRENGTH_DEFAULT, 0.8);
  // new keys: the old client ones (lightDetail*) would read the client's stored values under the world scope
  assert.equal(DETAIL_KEY, "detail"); assert.equal(DETAIL_STRENGTH_KEY, "detailStrength"); assert.equal(DETAIL_OFF_KEY, "detailOff");
  assert.equal(DETAIL_OLD_KEY, "lightDetail"); assert.deepEqual([...DETAIL_FLAG_KEYS], ["detail", "detailStrength", "detailWhere"]);
  assert.equal(cleanDetailStrength("x"), DETAIL_STRENGTH_DEFAULT); assert.equal(cleanDetailStrength(9), 1); assert.equal(cleanDetailStrength(0), 0.05);
  near(cleanDetailStrength(0.33), 0.35, 1e-9);
});

t("who decides: world master switch and default, scene world / own / off, client off for me", () => {
  assert.deepEqual(cleanDetailFlag(null), { mode: "world", strength: DETAIL_STRENGTH_DEFAULT, where: "world" });
  assert.deepEqual(cleanDetailFlag({ detail: "junk", detailStrength: 0.42, detailWhere: "junk" }), { mode: "world", strength: 0.4, where: "world" });
  const W0 = DETAIL_WHERE_DEFAULT === "whole";
  assert.deepEqual(detailChoice(), { on: true, strength: 0.8, why: "", whole: W0 });
  assert.deepEqual(detailChoice({ worldStrength: 0.5, worldWhere: "light" }), { on: true, strength: 0.5, why: "", whole: false });
  assert.deepEqual(detailChoice({ worldStrength: 0.5, worldWhere: "light", flag: { detail: "world", detailStrength: 0.2 } }), { on: true, strength: 0.5, why: "", whole: false }, "world: the scene's stored strength is ignored");
  assert.deepEqual(detailChoice({ worldStrength: 0.5, worldWhere: "light", flag: { detail: "own", detailStrength: 0.2 } }), { on: true, strength: 0.2, why: "", whole: false });
  // where (owner 2026-12-04, a choice): the world's default, the scene's own, junk = as in the world; off is never "whole"
  assert.equal(DETAIL_WHERE_KEY, "detailWhere"); assert.deepEqual([...DETAIL_WHERE], ["light", "whole"]); assert.deepEqual([...DETAIL_WHERE_MODES], ["world", "light", "whole"]);
  assert.equal(detailChoice({ worldWhere: "whole" }).whole, true);
  assert.equal(detailChoice({ worldWhere: "junk" }).whole, W0, "junk world value = the default");
  assert.equal(detailChoice({ worldWhere: "whole", flag: { detailWhere: "light" } }).whole, false, "the scene's own");
  assert.equal(detailChoice({ worldWhere: "light", flag: { detailWhere: "whole" } }).whole, true);
  assert.equal(detailChoice({ worldWhere: "light", flag: { detailWhere: "world" } }).whole, false);
  assert.equal(detailChoice({ worldWhere: "whole", flag: { detail: "off" } }).whole, false, "off is off");
  assert.equal(detailChoice({ worldWhere: "whole", clientOff: true }).whole, false);
  assert.equal(steadyOf(false, 1), 0); assert.equal(steadyOf(true, 1), DETAIL_STEADY); assert.equal(steadyOf(true, 0.5), DETAIL_STEADY / 2, "follows the light's fade");
  assert.equal(steadyOf(true, 2), DETAIL_STEADY); assert.equal(steadyOf(true, NaN), 0);
  assert.equal(detailChoice({ flag: { detail: "off" } }).why, "scene");
  assert.equal(detailChoice({ worldOn: false, flag: { detail: "own", detailStrength: 0.2 } }).why, "world", "the world switch is the master");
  assert.equal(detailChoice({ clientOff: true, flag: { detail: "own" } }).why, "client");
  assert.equal(detailChoice({ clientOff: true }).on, false);
});

t("migration of the old client settings: off -> off for me, the strength dropped", () => {
  assert.deepEqual(detailMigration({ oldOn: false }), { clientOff: true });
  assert.deepEqual(detailMigration({ oldOn: "false" }), { clientOff: true });
  assert.deepEqual(detailMigration({ oldOn: true }), { clientOff: null });
  assert.deepEqual(detailMigration({}), { clientOff: null });
  assert.deepEqual(detailMigration({ oldOn: undefined, oldStrength: 0.6 }), { clientOff: null }, "no world strength from a client");
});

t("a flat picture is flat (every byte 128)", () => {
  const m = detailMap(picture(() => 120), W, H, 4);
  assert.ok(m.every((b) => b === 128));
});

t("a dark seam is a groove: the slopes point down into it from both sides; along it nothing", () => {
  const m = detailMap(picture((x) => (x === 48 ? 60 : 180)), W, H, 4);
  assert.ok(gx(m, 47, 30) < -0.05, "left of the seam the surface falls");
  assert.ok(gx(m, 49, 30) > 0.05, "right of it it rises again");
  near(gy(m, 47, 30), 0, 1e-9, "no slope along the seam");
  assert.ok(Math.abs(gx(m, 10, 30)) < 0.01, "far away: flat");
});

t("bricks catch a grazing light: lit side of the mortar brighter than the far side", () => {
  const m = detailMap(picture(bricks), W, H, 4), K = detailGain(0.5, 50) / 200;   // (shadeAt takes height units per px: / zr)
  const u = { lx: 0, ly: 30, radius: 400, lz: 60, zr: 200, ground: 0, hMax: 0 };
  const flat = () => 0;
  // at x = 47 the surface falls towards the seam (faces away from a light at the left), at x = 49 it rises (faces it)
  const away = shadeAt({ x: 47, y: 30 }, 0, { x: gx(m, 47, 33) * K, y: 0 }, flat, u).lam;
  const to = shadeAt({ x: 49, y: 30 }, 0, { x: gx(m, 49, 33) * K, y: 0 }, flat, u).lam;
  const none = shadeAt({ x: 48, y: 30 }, 0, { x: 0, y: 0 }, flat, u).lam;
  assert.ok(to > none * 1.05 && away < none * 0.95, `${away} ${none} ${to}`);
});

t("a painted shadow is a gentle step, not a dent: its inside is flat, its edge no steeper than a mortar seam", () => {
  const m = detailMap(picture((x, y) => (x < 48 ? 60 : 180) + ((x * 7 + y * 13) % 5)), W, H, 6);
  const b = detailMap(picture(bricks), W, H, 6);
  assert.ok(maxAbs(m, 8, 30) < 0.03 && maxAbs(m, 66, 88) < 0.03, "inside both halves: flat");
  assert.ok(maxAbs(m, 40, 56) <= Math.max(maxAbs(b, 8, 88), 0.5) + 1e-9, "the edge saturates like any seam");
  assert.ok(maxAbs(m, 0, W) <= DETAIL_GMAX);
});

t("contrast does not matter (robust scale): a washed-out copy gives nearly the same texture", () => {
  const a = detailMap(picture(bricks), W, H, 4), b = detailMap(picture((x, y) => 100 + (bricks(x, y) - 100) * 0.4), W, H, 4);
  let d = 0;
  for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  assert.ok(d <= 6, `max byte difference ${d}`);
});

t("gain: strength x amplitude x texels per square; 0 = nothing; the high-pass scales with the grid", () => {
  assert.equal(detailGain(0, 50), 0); assert.equal(detailGain(1, 0), 0); assert.equal(detailGain(NaN, 50), 0);
  near(detailGain(0.5, 50), 0.5 * DETAIL_AMP_SQUARES * 50 * DETAIL_GMAX, 1e-12);
  near(detailGain(1, 100) / detailGain(1, 50), 2, 1e-12);
  assert.ok(detailSigma(100) > detailSigma(50)); assert.equal(detailSigma(1), 1);
});

t("shader: only the background's light program reads the texture; off = the program as before", () => {
  for (const tile of [false, true]) {
    assert.equal(fragmentSource(false, tile, true), fragmentSource(false, tile), "no light: no texture");
    assert.ok(!fragmentSource(true, tile).includes("uDetail"), "off: not in the source");
  }
  assert.equal(fragmentSource(true, true, true), fragmentSource(true, true), "tile programs: only \"tile\" / \"map\"");
  const s = fragmentSource(true, false, true);
  assert.ok(s.includes("uniform sampler2D uDetail") && s.includes("uniform float uDetailK"));
  assert.equal((s.match(/texture(Lod)?\(uDetail/g) ?? []).length, 1, "one fetch");
  // "whole map" (owner 2026-12-04): one read per pixel, shared by the spot; "only in the light" (uSteady 0): read in direct() after
  // the spot test only (pixels outside the light read nothing, as before)
  assert.equal((s.match(/detailSlope\(/g) ?? []).length, 3, "defined once, two uniform-branched calls");
  assert.ok(s.indexOf("vec2 sd = uSteady > 0.0 ? detailSlope(vScreen + d) : vec2(0.0);") < s.indexOf("direct(vScreen + d, h, sd)"), "the spot gets the same slope");
  const dIdx = s.indexOf("float direct("), att = s.indexOf("if (att < 0.004) return 0.0;", dIdx);
  assert.ok(att > dIdx && s.indexOf("if (uSteady <= 0.0) sd = detailSlope(P);", dIdx) > att, "only in the light: after the spot test");
  // no lens (owner 2026-12-03): the texture is lit from the fixed DETAIL_LIGHT, never along the direction to the cursor (v) and
  // never through the light's normal (its relief would be the picture shifted radially around the cursor)
  for (const src of [s, fragmentSource(true, true, "tile"), fragmentSource(true, true, "map"), fragmentSource(true, true, "self")]) {
    const lines = src.split("\n").filter((l) => /\bsd\b|relief\(/.test(l));
    // (the formula itself is shared with Foundry's lights: shade-glsl.mjs mmpxTexRelief)
    assert.ok(lines.some((l) => /float relief\(vec2 s\)\{ return mmpxTexRelief\(s\); \}/.test(l)) && src.split("\n").some((l) => /float mmpxTexRelief\(vec2 s\).*-0\.4243, -0\.4243/.test(l))
      && !lines.some((l) => /\bv\b|nrm|sl \+=/.test(l)), "fixed direction");
    // the steady relief: on the ambient only (brightness), the same fixed light, scaled by uSteady
    assert.ok(src.includes("float amb = uAmb * relief(uSteady * sd);") && !src.includes("(uAmb + "), "steady on the ambient");
  }
  // removing the inserted pieces gives the plain light program back exactly
  assert.equal(plainLight(s), fragmentSource(true, false));
});

t("the light's texture is the bump's gradient; the depth's cache key never changes with it", () => {
  assert.deepEqual(detailGrad(detailBump(picture(bricks), W, H, 4), W, H), detailMap(picture(bricks), W, H, 4));
  const job = { url: "u", w: 4, h: 4, align: null, ground: 0.2, clean: true };
  assert.equal(cacheKey(job), "u|4|4|null|0.2|true", "the key as before");
  assert.equal(cacheKey({ ...job, detail: { url: "m", sigma: 4 } }), cacheKey(job));
});

t("tile programs: the tile's own texture or the map's; off / no light = the plain tile program; one fetch per pixel", () => {
  for (const m of ["tile", "map"]) {
    assert.equal(fragmentSource(false, true, m), fragmentSource(false, true), "no light: nothing");
    const src = fragmentSource(true, true, m);
    assert.ok(src.includes("uniform sampler2D uDetail") && src.includes("uniform vec4 uDetailM") && !src.includes("uDetailK"));
    assert.equal((src.match(/texture(Lod)?\(uDetail/g) ?? []).length, 1, "one fetch");
    assert.ok(src.includes("uniform float uSteady") && src.includes("vec2 sd = uSteady > 0.0 ? detailSlope(vScreen + d)"), "steady everywhere");
    assert.equal(plainLight(src), fragmentSource(true, true), "removing the inserted pieces gives the plain tile program back");
  }
  assert.ok(fragmentSource(true, true, "tile").includes("(otherMatrix * vec3(vTextureCoord + (P - vScreen) * inputSize.zw, 1.0)).xy, 0.0)"), "tile uv of the lit surface");
  assert.ok(fragmentSource(true, true, "map").includes("textureLod(uDetail, uvOf(P - vScreen), 0.0)"), "map uv");
  assert.equal(detailOf(true, false, "tile"), true); assert.equal(detailOf(true, true, true), false); assert.equal(detailOf(false, true, "tile"), false);
  assert.equal(fragmentSource(true, false, "tile"), fragmentSource(true, false, true), "background: one variant");
});

t("tile gain: an upright tile of the same bake density gets the map's gain; rotation turns the slope; mirror flips it", () => {
  const W2 = 400, H2 = 200, tps = 50, sqPx = 80, s0 = 0.3, iw = 1000, ih = 700;
  // filter tc -> tile uv for a tile 8 squares (640 screen px) wide, 320 high, upright: du/dx = 1/640 -> m.a = iw / 640
  const m = { a: iw / 640, b: 0, c: 0, d: ih / 320 };
  const M = tileDetailM(new Float32Array(4), m, iw, ih, W2, H2, s0, sqPx);
  near(M[0], detailGain(s0, tps) / 127, 1e-6, "x gain = the map's");
  near(M[3], detailGain(s0, tps) / 127, 1e-6, "y gain = the map's"); near(M[1], 0, 1e-12); near(M[2], 0, 1e-12);
  // rotated 90 degrees: screen x runs along the tile's v
  const r = tileDetailM(new Float32Array(4), { a: 0, b: iw / 320, c: -ih / 640, d: 0 }, iw, ih, W2, H2, s0, sqPx);
  near(r[0], 0, 1e-9); near(r[1], M[0], 1e-6, "screen x <- the v gradient"); near(r[2], -M[0], 1e-6, "screen y <- -u");
  const x = tileDetailM(new Float32Array(4), { ...m, a: -m.a }, iw, ih, W2, H2, s0, sqPx);
  near(x[0], -M[0], 1e-9, "mirrored");
  assert.ok(tileDetailM(new Float32Array(4), m, iw, ih, W2, H2, 0, sqPx).every((v) => v === 0), "strength 0: none");
  const mm = mapDetailM(new Float32Array(4), detailGain(s0, tps));
  near(mm[0], detailGain(s0, tps) / 127, 1e-6); assert.equal(mm[1], 0); near(mm[3], mm[0], 0);
});

t("tile bake size: at most 100 texels per square and 2048 a side, aspect kept; jobs: none for videos or no size", () => {
  assert.deepEqual(tileDetailSize(512, 256, 10), { w: 512, h: 256, texPerSquare: 51.2 }, "small: native");
  const b = tileDetailSize(4000, 2000, 10);
  assert.equal(b.w, TILE_DETAIL_TEX_PER_SQUARE * 10); assert.equal(b.h, 500);
  const c = tileDetailSize(8000, 8000, 200);
  assert.equal(c.w, TILE_DETAIL_MAX_SIDE); assert.equal(c.h, TILE_DETAIL_MAX_SIDE);
  assert.equal(tileDetailSize(0, 10, 1), null); assert.equal(tileDetailSize(10, 10, 0), null);
  const doc = { texture: { src: "a.webp" }, width: 500 }, mesh = (tag) => ({ texture: { baseTexture: { realWidth: 1000, realHeight: 500, resource: { source: { tagName: tag } } } } });
  const j = tileDetailJob(doc, mesh("IMG"), 100);
  assert.equal(j.w, 500); assert.equal(j.h, 250); assert.ok(j.key.startsWith("a.webp|500x250|"));
  assert.equal(tileDetailJob(doc, mesh("VIDEO"), 100), null, "video: none");
  assert.equal(tileDetailJob({ ...doc, texture: {} }, mesh("IMG"), 100), null);
  assert.notEqual(tileDetailJob({ ...doc, width: 2000 }, mesh("IMG"), 100).key, j.key, "another bake size: another key");
});

t("tile cache bound: only unused pictures go, oldest first, until under bytes and count", () => {
  const E = (users, idleAt, bytes) => ({ users: new Set(users), idleAt, bytes });
  const a = E([], 1, 10), b = E([], 2, 10), c = E(["t"], 0, 100), d = E([], 3, 10);
  assert.deepEqual(evictable([a, b, c, d], 15, 99), [a, b], "bytes");
  assert.deepEqual(evictable([d, c, b, a], 1000, 1), [a, b], "count");
  assert.deepEqual(evictable([c], 0, 0), [], "in use: never");
});

console.log(`test-surface-detail: ${n} passed`);
