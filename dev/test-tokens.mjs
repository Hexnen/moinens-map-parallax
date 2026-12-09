// node dev/test-tokens.mjs — tokens riding the map's parallax as rigid pieces (scripts/tokens.mjs).
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import { cleanTokenHeight, heightFor, isDefaultHeight, offsetRange, HEIGHT_DEFAULT, TOP_SHARE, TOP_QUANT, FOOT_SHARE, FOOT_BUDGET } from "../scripts/tokens.mjs";
import { footHeight, elevHeight, tokenHeight, rigidShift, easeHeight, pivotFor, footKey, leanUnit, leanTilt, ELEV_MAX_UNITS, TOKEN_TAU_MS } from "../scripts/tokens.mjs";
import { leanAt, sourceAt, marchHeight, stepsFor } from "../scripts/core.mjs";
import { RELIEF_SQUARES } from "../scripts/light.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

// a 100 x 100 texel depth over a 1000 x 1000 scene px map at (0, 0): ground 0.2, a roof 0.8 on x 400..699, y 400..699 (scene px)
const W = 100, H = 100, G = Math.round(0.2 * 255), R = Math.round(0.8 * 255);
const q = new Uint8Array(W * H).fill(G);
for (let y = 40; y < 70; y++) for (let x = 40; x < 70; x++) q[y * W + x] = R;
const map = { x: 0, y: 0, w: 1000, h: 1000 };
const g = G / 255, r = R / 255;

t("foot height: the street, the roof, an edge decided by the median, off the map = ground", () => {
  near(footHeight(q, W, H, 150, 150, 100, 100, map, g), g);
  near(footHeight(q, W, H, 550, 550, 100, 100, map, g), r);
  // centre just on the roof, a corner of the footprint over the street: still the roof
  near(footHeight(q, W, H, 420, 420, 100, 100, map, g), r);
  // centre just off the roof (most of the central half on the street): the street
  near(footHeight(q, W, H, 385, 550, 100, 100, map, g), g);
  near(footHeight(q, W, H, -500, 300, 100, 100, map, 0.33), 0.33);
  near(footHeight(null, W, H, 500, 500, 100, 100, map, 0.4), 0.4);
});

t("foot height: one noisy texel under a token does not lift it", () => {
  const z = q.slice(); z[15 * W + 15] = 255;
  near(footHeight(z, W, H, 150, 150, 100, 100, map, g), g);
});

t("foot height: sub-sampled to the budget on huge tokens", () => {
  near(footHeight(q, W, H, 550, 550, 600, 600, map, g, 0.5, 16), r);
});

t("elevation: grid units -> height units over the level floor, capped, none below the floor", () => {
  near(elevHeight(0, 0, 5, 0.2), 0.2);
  near(elevHeight(-10, 0, 5, 0.2), 0.2);
  near(elevHeight(5 * RELIEF_SQUARES, 0, 5, 0.2), 1.2, 1e-9);
  near(elevHeight(15 + 5 * RELIEF_SQUARES * 0.5, 15, 5, 0), 0.5, 1e-9);
  near(elevHeight(1000, 0, 5, 0.1), 0.1 + ELEV_MAX_UNITS);
  assert.equal(tokenHeight(0.8, 0.3), 0.8);
  assert.equal(tokenHeight(0.2, 0.5), 0.5);
  // in a pit: a token on its feet (elevation = the ground) sinks with the map; a flyer stays at its elevation
  assert.equal(tokenHeight(0.05, 0.2, 0.2), 0.05);
  assert.equal(tokenHeight(0.05, 0.3, 0.2), 0.3);
  assert.equal(tokenHeight(0.8, 0.2, 0.2), 0.8);
});

t("rigid shift: no parallax / on the ground = 0", () => {
  assert.deepEqual(rigidShift({ x: 100, y: 100 }, { x: 960, y: 540 }, 0, 60, 0.8, 0.2), { x: 0, y: 0 });
  assert.deepEqual(rigidShift({ x: 100, y: 100 }, { x: 960, y: 540 }, 0.09, 60, 0.2, 0.2), { x: 0, y: 0 });
});

t("rigid shift = where the background draws the surface the token stands on (one displacement field)", () => {
  const c = { x: 960, y: 540 };
  for (const [kz, cap] of [[0.09, 64.8], [0.18, 64.8], [0.05, 30], [0.12, 1e9]]) {
    for (const p of [{ x: 960, y: 540 }, { x: 1500, y: 300 }, { x: 100, y: 1000 }, { x: 1900, y: 1060 }]) {
      const s = rigidShift(p, c, kz, cap, r, g);
      const at = { x: p.x + s.x, y: p.y + s.y };
      // the background at `at`, over a surface at height r, reads the flat point p
      const src = sourceAt(at, leanAt(at, c, kz, 1, cap), r, g);
      near(src.x, p.x, 0.02, `x kz ${kz} p ${p.x}`); near(src.y, p.y, 0.02, `y kz ${kz} p ${p.y}`);
    }
  }
});

t("rigid shift agrees with the shader's ray search on a plateau (the token's roof pixel is where the token is drawn)", () => {
  // screen = scene (zoom 1, no pan); a big plateau at r around the token: the march at the drawn centre finds the roof height
  const c = { x: 960, y: 540 }, kz = 0.09, cap = 64.8;
  const Hs = (pt) => (pt.x > 1200 && pt.x < 1800 && pt.y > 100 && pt.y < 500 ? r : g);
  const p = { x: 1500, y: 300 }, s = rigidShift(p, c, kz, cap, r, g), at = { x: p.x + s.x, y: p.y + s.y };
  const lean = leanAt(at, c, kz, 1, cap);
  const nSteps = stepsFor(Math.hypot(lean.x, lean.y), 0, 1, 1);
  near(marchHeight(Hs, at, lean, g, 0, 1, nSteps), r, 2e-3);
  // and the roof moved away from the screen centre
  assert.ok(s.x > 0 && s.y < 0);
});

t("rigid: one shift for the whole token (never a per-pixel warp)", () => {
  const a = rigidShift({ x: 1500, y: 300 }, { x: 960, y: 540 }, 0.09, 64.8, r, g);
  const b = rigidShift({ x: 1500, y: 300 }, { x: 960, y: 540 }, 0.09, 64.8, r, g);
  assert.deepEqual(a, b);
  assert.ok(Math.hypot(a.x, a.y) <= 64.8 * (r - g) + 1e-9);
});

t("height easing: snaps on the first frame, eases over ~tau, settles exactly", () => {
  assert.equal(easeHeight(NaN, 0.8, 16), 0.8);
  assert.equal(easeHeight(0.2, 0.8, 0), 0.8);
  const one = easeHeight(0.2, 0.8, TOKEN_TAU_MS);
  near(one, 0.2 + 0.6 * (1 - Math.exp(-1)), 1e-9);
  let h = 0.2;
  for (let i = 0; i < 60; i++) h = easeHeight(h, 0.8, 16);
  assert.equal(h, 0.8);
  // a long hitch does not overshoot
  assert.ok(easeHeight(0.2, 0.8, 5000) <= 0.8);
});

t("pivot: moves a rotated / scaled / mirrored object by exactly d in its parent", () => {
  const world = (pos, pivot, rot, sx, sy, pt) => {
    const cs = Math.cos(rot), sn = Math.sin(rot), a = cs * sx, b = sn * sx, c = -sn * sy, d = cs * sy;
    const tx = pos.x - (pivot.x * a + pivot.y * c), ty = pos.y - (pivot.x * b + pivot.y * d);
    return { x: a * pt.x + c * pt.y + tx, y: b * pt.x + d * pt.y + ty };
  };
  for (const [rot, sx, sy] of [[0, 1, 1], [0.7, 0.25, 0.25], [Math.PI, -0.5, 0.4], [2.1, 1.3, -0.8]]) {
    const d = { x: 13.5, y: -7.25 }, pv = pivotFor(d, rot, sx, sy), pos = { x: 500, y: 300 };
    for (const pt of [{ x: 0, y: 0 }, { x: 40, y: -90 }]) {
      const w0 = world(pos, { x: 0, y: 0 }, rot, sx, sy, pt), w1 = world(pos, pv, rot, sx, sy, pt);
      near(w1.x - w0.x, d.x, 1e-9, "dx"); near(w1.y - w0.y, d.y, 1e-9, "dy");
    }
  }
  assert.deepEqual(pivotFor({ x: 5, y: 5 }, 0, 0, 1), { x: 0, y: 0 });
});

t("foot key: changes with the move, size, elevation and level; sub-pixel jitter below 1/4 px does not", () => {
  const k = footKey(100, 200, 100, 100, 0, 0);
  assert.equal(footKey(100.1, 200, 100, 100, 0, 0), k);
  assert.notEqual(footKey(101, 200, 100, 100, 0, 0), k);
  assert.notEqual(footKey(100, 200, 200, 100, 0, 0), k);
  assert.notEqual(footKey(100, 200, 100, 100, 10, 0), k);
  assert.notEqual(footKey(100, 200, 100, 100, 0, 20), k);
});

t("lean unit (thick tokens): 0 at the centre and without parallax, outward, the full cap = 1, ramps with the frame's cap", () => {
  const c = { x: 800, y: 450 };
  assert.deepEqual(leanUnit(c, c, 0.09, 54, 54), { x: 0, y: 0 });
  assert.deepEqual(leanUnit({ x: 1000, y: 450 }, c, 0, 0, 54), { x: 0, y: 0 });
  assert.deepEqual(leanUnit({ x: 1000, y: 450 }, c, 0.09, 54, 0), { x: 0, y: 0 });
  const a = leanUnit({ x: 1000, y: 450 }, c, 0.09, 54, 54);
  near(a.x, (0.09 * 200) / 54); near(a.y, 0);
  const far = leanUnit({ x: 0, y: 0 }, c, 0.09, 54, 54);
  near(Math.hypot(far.x, far.y), 1, 1e-9);
  assert.ok(far.x < 0 && far.y < 0);
  const half = leanUnit({ x: 0, y: 0 }, c, 0.045, 27, 54);
  near(Math.hypot(half.x, half.y), 0.5, 1e-9);
});

t("lean tilt (ai-gen cut-out tokens): the map's own lean per px of height, outward, capped like the map, 0 without parallax", () => {
  const c = { x: 800, y: 450 };
  assert.deepEqual(leanTilt(c, c, 0.09, 54, 100), { x: 0, y: 0 });
  assert.deepEqual(leanTilt({ x: 1000, y: 450 }, c, 0, 0, 100), { x: 0, y: 0 });
  assert.deepEqual(leanTilt({ x: 1000, y: 450 }, c, 0.09, 54, 0), { x: 0, y: 0 });
  // a thing H px tall leans H x tilt: the same as the map's dh = H / (RELIEF_SQUARES x sqPx) units leaning L dh (rigidShift's L)
  const s = { x: 1000, y: 450 }, sq = 80, a = leanTilt(s, c, 0.09, 54, sq), H = 3 * RELIEF_SQUARES * sq;
  const map = rigidShift(s, c, 0.09, 54, 3, 0, 1);
  near(a.x * H, map.x, 1e-9); near(a.y, 0);
  // proportional to the strength (kz) until the cap; held at the cap
  const b = leanTilt(s, c, 0.03, 54, sq);
  near(a.x / b.x, 3, 1e-9);
  const far = leanTilt({ x: 0, y: 0 }, c, 0.09, 54, sq);
  near(Math.hypot(far.x, far.y), 54 / (RELIEF_SQUARES * sq), 1e-9);
  assert.ok(far.x < 0 && far.y < 0);
});

// ------------------------------------------------------------------ per-token height settings
t("height settings: junk and missing = today (map, higher, 0); strings from the form are read", () => {
  for (const raw of [undefined, null, 5, {}, { heightMode: "fly", heightElev: 3, heightOffset: "x" }]) {
    assert.deepEqual(cleanTokenHeight(raw), { ...HEIGHT_DEFAULT });
    assert.ok(isDefaultHeight(cleanTokenHeight(raw)));
  }
  assert.deepEqual(cleanTokenHeight({ heightMode: "top", heightElev: "add", heightOffset: "-2.5" }), { mode: "top", elev: "add", offset: -2.5 });
  assert.equal(cleanTokenHeight({ heightOffset: "" }).offset, 0);
  assert.equal(cleanTokenHeight({ heightOffset: Infinity }).offset, 0);
});

t("height settings: the default is exactly tokenHeight (today), with and without elevation, also in a pit", () => {
  for (const [m, e] of [[r, g], [g, g], [r, g + 0.5], [g, g + 0.5], [g - 0.3, g], [g - 0.3, g + 0.4]])
    near(heightFor(HEIGHT_DEFAULT, m, e, g, 5), tokenHeight(m, e, g));
  near(heightFor(null, r, g, g), r);
});

t("height settings: modes", () => {
  const C = (mode, elev = "higher", offset = 0) => ({ mode, elev, offset });
  near(heightFor(C("ground"), r, g, g), g);              // under a roof: stays on the ground
  near(heightFor(C("ground"), g - 0.3, g, g), g);        // over a pit: stays on the ground
  near(heightFor(C("ground"), r, g + 0.4, g), g + 0.4);  // still flies
  near(heightFor(C("off"), r, g + 0.4, g, 5), g);        // never moves (elevation and offset ignored)
  near(heightFor(C("off", "add", 10), r, g + 0.4, g, 5), g);
  near(heightFor(C("map", "add"), r, g + 0.4, g), r + 0.4);   // a flyer over a roof
  near(heightFor(C("map", "higher"), r, g + 0.4, g), Math.max(r, g + 0.4));
  near(heightFor(C("map", "ignore"), g, g + 0.4, g), g);
});

t("height settings: the offset is grid units -> height units, capped near the base", () => {
  const d = 5, u = 1 / d / RELIEF_SQUARES;
  near(heightFor({ mode: "map", elev: "higher", offset: 5 }, g, g, g, d), g + 5 * u);
  near(heightFor({ mode: "map", elev: "higher", offset: -5 }, r, g, g, d), r - 5 * u);
  near(heightFor({ mode: "ground", elev: "higher", offset: 1e6 }, r, g, g, d), g + ELEV_MAX_UNITS);
  near(heightFor({ mode: "ground", elev: "higher", offset: -1e6 }, r, g, g, d), g - ELEV_MAX_UNITS);
  const R = offsetRange(5);
  assert.equal(R.max, Math.ceil(ELEV_MAX_UNITS * RELIEF_SQUARES * 5)); near(R.step, 0.5);
  assert.equal(offsetRange(0).max, offsetRange(5).max);
});

t("height settings: top picks the highest thing under a big token, median does not", () => {
  // a 300 px token centred at (400, 550): its central half is mostly street, but it covers the roof edge
  const med = footHeight(q, W, H, 330, 550, 300, 300, map, g);
  const top = footHeight(q, W, H, 330, 550, 300, 300, map, g, TOP_SHARE, FOOT_BUDGET, TOP_QUANT);
  near(med, g); near(top, r);
  // quant 0.5 is the old median exactly
  near(footHeight(q, W, H, 420, 420, 100, 100, map, g, FOOT_SHARE, FOOT_BUDGET, 0.5), footHeight(q, W, H, 420, 420, 100, 100, map, g));
});

console.log(`test-tokens: ${n} ok`);
