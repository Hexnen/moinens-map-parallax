// node dev/test-depth-view.mjs — the depth preview's pure parts (scripts/depth-view-core.mjs; dev/depth-paint.md §4, phase 1).
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import {
  cleanView, toggleView, withMode, unitsPerHeight, heightUnits, unitsHeight, niceStep, contourStep, fmtUnits, rangeShare,
  turbo, viridis, rampCss, RAMP_GLSL, sampleLinear, probeMedian, hitSurface, keyClashes, VIEW_MODES, BLEND_DEFAULT, BAND_LO, BAND_HI
} from "../scripts/depth-view-core.mjs";
import { snapFloor, leanAt, sourceAt } from "../scripts/core.mjs";
import { RELIEF_SQUARES } from "../scripts/light.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

t("options: defaults, junk, clamps", () => {
  assert.deepEqual(cleanView(null), { mode: "off", last: "gray", ramp: "turbo", blend: BLEND_DEFAULT, lean: true, top: false, step: null, hideDamage: false });
  assert.equal(cleanView({ hideDamage: true }).hideDamage, true); assert.equal(cleanView({ hideDamage: "yes" }).hideDamage, false);
  const v = cleanView({ mode: "ramp", last: "off", ramp: "viridis", blend: 3, lean: false, step: -2 });
  assert.equal(v.mode, "ramp"); assert.equal(v.last, "gray"); assert.equal(v.ramp, "viridis"); assert.equal(v.blend, 1);
  assert.equal(v.lean, false); assert.equal(v.step, null);
  assert.equal(cleanView({ mode: "diff" }).mode, "diff");   // (phase 2: the difference preview)
  assert.equal(cleanView({ mode: "clean" }).mode, "clean");  // (phase 3: the clean-up and the shaded relief)
  assert.equal(cleanView({ mode: "shade" }).mode, "shade");
  assert.equal(cleanView({ mode: "nope" }).mode, "off");
  assert.equal(cleanView({ step: "2.5" }).step, 2.5);
  assert.equal(cleanView({ blend: "" }).blend, BLEND_DEFAULT);
  assert.equal(cleanView({ blend: 0 }).blend, 0);
});

t("toggle: map <-> last mode; a chosen mode becomes the last", () => {
  let v = withMode(null, "contours");
  assert.equal(v.mode, "contours"); assert.equal(v.last, "contours");
  v = toggleView(v); assert.equal(v.mode, "off"); assert.equal(v.last, "contours");
  v = toggleView(v); assert.equal(v.mode, "contours");
  v = withMode(v, "off"); assert.equal(v.last, "contours");
  assert.equal(toggleView(null).mode, "gray");
  for (const m of VIEW_MODES) assert.equal(withMode(null, m).mode, m);
});

t("units: 1 depth unit = RELIEF_SQUARES squares (the tokens' elevation scale), both ways", () => {
  near(unitsPerHeight(5), RELIEF_SQUARES * 5);
  near(unitsPerHeight(0), RELIEF_SQUARES * 5);         // (no distance: 5)
  near(heightUnits(0.6, 0.2, 1.5), 0.4 * RELIEF_SQUARES * 1.5, 1e-12);
  near(unitsHeight(heightUnits(0.73, 0.21, 5), 0.21, 5), 0.73, 1e-12);
  assert.ok(heightUnits(0.1, 0.2, 5) < 0);             // pits are negative
});

t("contour step: nice numbers, automatic from the range, the view's own wins", () => {
  assert.equal(niceStep(10, 10), 1); assert.equal(niceStep(17, 10), 2); assert.equal(niceStep(43, 10), 5); assert.equal(niceStep(80, 10), 10);
  near(niceStep(0.3, 10), 0.05, 1e-12);
  assert.equal(niceStep(0), 1);
  const info = { ground: 0.2, hMax: 0.8 };   // 0.6 units * 2.2 * 5 = 6.6 m of relief
  const a = contourStep({}, info, 5);
  assert.equal(a.units, 1); near(a.h, 1 / (RELIEF_SQUARES * 5), 1e-12);   // 6.6 m / 12 lines = 0.55 -> 1
  const b = contourStep({ step: 2 }, info, 5);
  assert.equal(b.units, 2); near(b.h * unitsPerHeight(5), 2, 1e-12);
  assert.equal(contourStep({}, { ground: 0.5, hMax: 0.5 }, 5).units, 1);   // flat map: still a valid step
});

t("display: decimals, sign, share of the range", () => {
  assert.equal(fmtUnits(7.44, "m"), "7.4 m"); assert.equal(fmtUnits(12.6, "ft"), "13 ft"); assert.equal(fmtUnits(-0.01), "0.0");
  assert.equal(fmtUnits(-2.25), "-2.3");
  assert.equal(rangeShare(0.5, { ground: 0.2, hMax: 0.8 }), 50);
  assert.equal(rangeShare(0.2, { ground: 0.2, hMax: 0.2 }), 0);
});

t("ramps: known end colours, in range, GLSL carries the same coefficients", () => {
  // (polynomial fits: turbo within 0.13 of the true map, viridis within 0.03)
  const close = (c, e, tol = 0.03) => c.forEach((x, i) => near(x, e[i], tol));
  close(turbo(0), [0.19, 0.07, 0.23], 0.13); close(turbo(1), [0.48, 0.02, 0.01], 0.13); close(turbo(0.5), [0.64, 0.99, 0.24], 0.13);
  close(viridis(0), [0.267, 0.005, 0.329]); close(viridis(1), [0.993, 0.906, 0.144]); close(viridis(0.5), [0.128, 0.567, 0.551]);
  for (let i = 0; i <= 50; i++) for (const c of [...turbo(i / 50), ...viridis(i / 50)]) assert.ok(c >= 0 && c <= 1);
  assert.ok(RAMP_GLSL.includes("132.13108234") && RAMP_GLSL.includes("26.3124352495832") && RAMP_GLSL.includes("vec3 viridis"));
  const css = rampCss("turbo", 5);
  assert.ok(css.startsWith("linear-gradient(to right, rgb(") && css.endsWith("100%)"));
  assert.ok(rampCss("gray", 2).includes("rgb(0,0,0) 0%") && rampCss("gray", 2).includes("rgb(255,255,255) 100%"));
});

t("ground band = the clean-up's floor band (core.mjs snapFloor)", () => {
  // inside lo the clean-up puts a height exactly on the ground; from hi on it leaves it alone
  near(snapFloor(0.2 + BAND_LO * 0.99, 0.2), 0.2, 1e-4);
  near(snapFloor(0.2 + BAND_HI, 0.2), 0.2 + BAND_HI, 1e-12);
});

// a 10 x 10 texel depth: ground 51 (0.2), a block 204 (0.8) on x 4..6, y 4..6
const W = 10, H = 10, q = new Uint8Array(W * H).fill(51);
for (let y = 4; y <= 6; y++) for (let x = 4; x <= 6; x++) q[y * W + x] = 204;

t("linear sample like the GPU: texel centres, clamped edges", () => {
  near(sampleLinear(q, W, H, 0.55, 0.55), 0.8, 1e-12);   // centre of texel 5
  near(sampleLinear(q, W, H, 0.05, 0.05), 0.2, 1e-12);
  near(sampleLinear(q, W, H, -1, 2), 0.2, 1e-12);        // clamped
  near(sampleLinear(q, W, H, 0.4, 0.55), (51 + 204) / 2 / 255, 1e-12);   // halfway between texel 3 and 4
  assert.equal(sampleLinear(null, W, H, 0.5, 0.5), 0);
});

t("probe: median of a small disc (one odd texel does not count), off the map = null", () => {
  near(probeMedian(q, W, H, 0.55, 0.55, 1), 0.8, 1e-12);
  const z = q.slice(); z[1 * W + 1] = 255;
  near(probeMedian(z, W, H, 0.15, 0.15, 1), 0.2, 1e-12);
  assert.equal(probeMedian(q, W, H, 1.2, 0.5), null);
  assert.equal(probeMedian(null, W, H, 0.5, 0.5), null);
});

t("hit: flat = the point itself; leaning = the roof the GM sees, its flat point where the shader reads it", () => {
  // screen px = texel * 10 (100 x 100 screen px map); height at a flat screen point
  const at = (p) => sampleLinear(q, W, H, p.x / 100, p.y / 100);
  const info = { ground: 0.2, hMin: 0.2, hMax: 0.8, texPerPx: 0.1 };
  const flat = hitSurface({ x: 55, y: 55 }, null, at, info);
  near(flat.h, 0.8, 1e-9); assert.deepEqual(flat.src, { x: 55, y: 55 });
  // camera centre far to the upper left: the lean at the screen point points away from it; the roof is drawn shifted by
  // +L (h - g). A screen point just right/below the block's flat footprint shows the roof.
  const fs = { cx: -1000, cy: -1000, kz: 0.02, cap: 30 };
  const s = { x: 75, y: 75 };   // (flat footprint 40..70 px; the roof is drawn ~12.7 px further out)
  const L = leanAt(s, { x: fs.cx, y: fs.cy }, fs.kz, 1, fs.cap);
  const hit = hitSurface(s, fs, at, info);
  near(hit.h, 0.8, 0.02, "roof seen");
  const src = sourceAt(s, L, hit.h, 0.2);
  near(hit.src.x, src.x, 1e-9); near(hit.src.y, src.y, 1e-9);
  assert.ok(at(hit.src) > 0.7, "its flat point lies on the roof");
  // a point on the street far from the block: the street, unshifted
  const st = hitSurface({ x: 15, y: 90 }, fs, at, info);
  near(st.h, 0.2, 0.01); near(st.src.x, 15, 0.5);
});

t("key clashes: same key + modifiers (any order) only", () => {
  const b = new Map([
    ["moinens-map-parallax.depthView", [{ key: "KeyV", modifiers: [] }]],
    ["core.paste", [{ key: "KeyV", modifiers: ["Control"] }]],
    ["other.thing", [{ key: "KeyV" }]],
    ["x.y", [{ key: "KeyB", modifiers: ["Shift", "Alt"] }]],
    ["moinen-pixel-vfx.lab", [{ key: "KeyV", modifiers: ["Shift", "Alt"] }]]
  ]);
  assert.deepEqual(keyClashes(b, "moinens-map-parallax.depthView").map((c) => c.action), ["other.thing"]);
  b.delete("other.thing");
  assert.deepEqual(keyClashes(b, "moinens-map-parallax.depthView"), []);
  const c = new Map([["a", [{ key: "KeyB", modifiers: ["Alt", "Shift"] }]], ["x.y", [{ key: "KeyB", modifiers: ["Shift", "Alt"] }]]]);
  assert.equal(keyClashes(c, "a").length, 1);
});

console.log(`test-depth-view: ${n} passed`);
