// node dev/test-light.mjs — the cursor light's pure parts (scripts/light.mjs) and its switches in decide() (scripts/core.mjs).
import assert from "node:assert/strict";
import {
  cleanLight, cleanColor, rgbOf, lightUniforms, follow, blur3, slopeMap, encodeSlope, decodeSlope, shadeAt, litColor, slopeSigma, rolloff, KNEE,
  LIGHT_RADIUS_DEFAULT, LIGHT_STRENGTH_DEFAULT, LIGHT_SHADE_DEFAULT, LIGHT_COLOR_DEFAULT, LIGHT_HEIGHT, RELIEF_SQUARES, SLOPE_MAX
} from "../scripts/light.mjs";
import { decide, needsRestart, rampParallax, easeRamp, worldLightOf, kFor, leanAt, shiftOf, capPx } from "../scripts/core.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

t("settings: defaults, junk, ranges, colour", () => {
  const d = cleanLight(null);
  assert.deepEqual(d, { on: false, strength: LIGHT_STRENGTH_DEFAULT, radius: LIGHT_RADIUS_DEFAULT, shade: LIGHT_SHADE_DEFAULT, color: LIGHT_COLOR_DEFAULT });
  const f = cleanLight({ light: true, lightStrength: "9", lightRadius: 0, lightShade: "0.33", lightColor: "#ABC" });
  assert.equal(f.on, true); near(f.strength, 2); near(f.radius, 2); near(f.shade, 0.35); assert.equal(f.color, "#aabbcc");
  assert.equal(cleanLight({ light: "yes" }).on, false, "only a real true switches it on");
  assert.equal(cleanColor("zz"), null); assert.equal(cleanColor("FF8800"), "#ff8800");
  assert.deepEqual(rgbOf("#ff0000"), [1, 0, 0]); assert.deepEqual(rgbOf("junk"), rgbOf(LIGHT_COLOR_DEFAULT));
});

t("uniforms scale with grid and zoom; fade brings the map back to plain", () => {
  const L = cleanLight({ light: true, lightStrength: 1, lightRadius: 5, lightColor: "#ffffff", lightShade: 0.4 });
  const u = lightUniforms(L, 100, 2, 1);
  near(u.radius, 1000); near(u.lz, LIGHT_HEIGHT * 1000); near(u.zr, RELIEF_SQUARES * 200);
  assert.deepEqual(u.col, [1, 1, 1]); near(u.amb, 0.6);
  const z = lightUniforms(L, 100, 2, 0);
  assert.deepEqual(z.col, [0, 0, 0]); near(z.amb, 1, 1e-12, "faded out = untouched map");
  // the geometry is zoom-invariant in squares (all lengths scale together)
  const a = lightUniforms(L, 100, 0.5), b = lightUniforms(L, 100, 1.5);
  near(a.lz / a.zr, b.lz / b.zr, 1e-12); near(a.radius / a.zr, b.radius / b.zr, 1e-12);
});

t("follow: converges, no overshoot, dt 0 holds", () => {
  let p = { x: 0, y: 0 };
  assert.deepEqual(follow(p, { x: 100, y: 0 }, 0), p);
  for (let i = 0; i < 60; i++) { p = follow(p, { x: 100, y: 50 }, 1 / 60); assert.ok(p.x <= 100 && p.y <= 50); }
  near(p.x, 100, 1e-6); near(p.y, 50, 1e-6);
  const big = follow({ x: 0, y: 0 }, { x: 10, y: 10 }, 5);
  near(big.x, 10, 1e-9);
});

t("slope codes: 128 = flat, symmetric, monotonic, saturate", () => {
  assert.equal(encodeSlope(0), 128); assert.equal(decodeSlope(128 / 255), 0);
  for (const g of [0.001, 0.01, 0.05, 0.1]) {
    const e = encodeSlope(g), m = encodeSlope(-g);
    assert.equal(e + m, 256, `symmetric ${g}`);
    near(decodeSlope(e / 255), g, Math.max(0.15 * g, 3e-4), `round trip ${g}`);
  }
  assert.equal(encodeSlope(5), 255); assert.equal(encodeSlope(-5), 1);
  let prev = -1;
  for (let g = -0.2; g <= 0.2; g += 0.005) { const e = encodeSlope(g); assert.ok(e >= prev); prev = e; }
});

t("blur keeps the mean and flattens 8-bit stairs", () => {
  const w = 64, h = 8, D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) D[y * w + x] = Math.round((x / w) * 0.2 * 255) / 255;   // a stair ramp
  const B = blur3(D, w, h, 3);
  let sa = 0, sb = 0; for (let i = 0; i < D.length; i++) { sa += D[i]; sb += B[i]; }
  near(sa / D.length, sb / D.length, 2e-3);
  // inner slope is steady (no 0 / jump / 0 stripes)
  const g = []; for (let x = 12; x < 52; x++) g.push(B[4 * w + x + 1] - B[4 * w + x - 1]);
  const mean = g.reduce((a, b) => a + b, 0) / g.length;
  assert.ok(g.every((v) => Math.abs(v - mean) < 0.5 * mean), "smooth slope");
});

t("slope map: flat floor is flat, a box has outward slopes on its sides", () => {
  const w = 40, h = 40, S = new Float32Array(w * h).fill(0.3);
  for (let y = 15; y < 25; y++) for (let x = 15; x < 25; x++) S[y * w + x] = 0.6;
  const g = slopeMap(S, w, h, 1.2);
  const at = (x, y) => [decodeSlope(g[(y * w + x) * 2] / 255), decodeSlope(g[(y * w + x) * 2 + 1] / 255)];
  near(at(3, 3)[0], 0, 1e-5); near(at(3, 3)[1], 0, 1e-5);
  assert.ok(at(14, 20)[0] > 0.01, "left side rises to the right");
  assert.ok(at(25, 20)[0] < -0.01, "right side falls to the right");
  assert.ok(at(20, 14)[1] > 0.01 && at(20, 25)[1] < -0.01, "top / bottom sides (y down)");
  near(slopeSigma(561, 1000), 2.244); near(slopeSigma(100, 100), 1.2);
  assert.ok(SLOPE_MAX > 0);
});

// a flat floor at 0.3 with a 0.6 tall box from x 100..140 (screen px = map px here)
const ground = 0.3;
const box = (q) => (q.x >= 100 && q.x <= 140 && q.y >= 100 && q.y <= 140 ? 0.6 : ground);
const U = { lx: 0, ly: 120, radius: 400, lz: 320, zr: 220, ground, hMax: 0.6 };
const flat = { x: 0, y: 0 };

t("shading: brightest under the light, spot falls off, Lambert", () => {
  const under = shadeAt({ x: 0, y: 120 }, ground, flat, box, U);
  near(under.att, 1); near(under.lam, 1, 1e-12); near(under.vis, 1); near(under.direct, 1);
  const far = shadeAt({ x: -300, y: 120 }, ground, flat, box, U);
  assert.ok(far.direct < 0.5 * under.direct && far.direct > 0);
  // a slope facing the light is brighter than one facing away
  const toward = shadeAt({ x: 60, y: 120 }, ground + 0.1, { x: 0.002, y: 0 }, box, U);   // rises away from the light = faces it
  const away = shadeAt({ x: 60, y: 120 }, ground + 0.1, { x: -0.002, y: 0 }, box, U);
  assert.ok(toward.lam > away.lam);
});

t("shadows: a box shades the floor behind it, not in front; the shadow is short and ends", () => {
  const front = shadeAt({ x: 80, y: 120 }, ground, flat, box, U);
  const behind = shadeAt({ x: 150, y: 120 }, ground, flat, box, U);
  const farBehind = shadeAt({ x: 260, y: 120 }, ground, flat, box, U);
  assert.equal(front.vis, 1, "lit in front of the box");
  assert.ok(behind.vis < 0.2, `in shadow just behind it (${behind.vis})`);
  assert.ok(farBehind.vis > 0.9, `the shadow ends (${farBehind.vis})`);
  // the box's own top is lit
  near(shadeAt({ x: 120, y: 120 }, 0.6, flat, box, U).vis, 1);
  // a higher light -> a shorter shadow
  const hi = { ...U, lz: 900 };
  let lenLo = 0, lenHi = 0;
  for (let x = 141; x < 400; x++) {
    if (shadeAt({ x, y: 120 }, ground, flat, box, U).vis < 0.5) lenLo = x - 140;
    if (shadeAt({ x, y: 120 }, ground, flat, box, hi).vis < 0.5) lenHi = x - 140;
  }
  assert.ok(lenLo > 0 && lenHi > 0 && lenHi < lenLo, `${lenHi} < ${lenLo}`);
  // geometry: shadow ≈ D * hb / (Lh - hb) from the box edge (D = distance light->edge, heights in px)
  const hb = (0.6 - ground) * U.zr, expect = 140 * hb / (U.lz - hb);
  assert.ok(Math.abs(lenLo - expect) < 0.35 * expect, `${lenLo} vs ${expect.toFixed(1)}`);
});

t("floor shading does not depend on the camera (the floor never swims under the light)", () => {
  // the same flat map point gives the same light wherever the screen is, as long as point and light move together
  const a = shadeAt({ x: 50, y: 60 }, ground, flat, box, U);
  const sh = { x: 37, y: -12 }, boxS = (q) => box({ x: q.x - sh.x, y: q.y - sh.y });
  const b = shadeAt({ x: 50 + sh.x, y: 60 + sh.y }, ground, flat, boxS, { ...U, lx: U.lx + sh.x, ly: U.ly + sh.y });
  near(a.direct, b.direct, 1e-12);
});

t("colour: faded light = the map untouched; shade darkens outside; clamped", () => {
  const L = cleanLight({ light: true, lightShade: 0.4, lightColor: "#ffffff" });
  assert.deepEqual(litColor([0.5, 0.4, 0.3], 1, lightUniforms(L, 100, 1, 0)), [0.5, 0.4, 0.3]);
  const u = lightUniforms(L, 100, 1, 1);
  litColor([0.5, 0.5, 0.5], 0, u).forEach((v) => near(v, 0.3, 1e-12));
  assert.ok(litColor([0.9, 0.9, 0.9], 1, u).every((v) => v <= 1));
  // roll-off: monotonic, continuous at the knee, below 1, never below the unlit colour
  near(rolloff(KNEE, 0.2), KNEE, 1e-12); near(rolloff(KNEE + 1e-6, 0.2), KNEE, 1e-5);
  let prev = 0; for (let x = 0; x < 4; x += 0.01) { const y = rolloff(x, 0.5); assert.ok(y >= prev && y < 1); prev = y; }
  near(rolloff(0.9, 0.9), 0.9, 1e-12, "the map's own colour is never compressed");
  const lit = litColor([0.8, 0.8, 0.8], 1, u)[0], lit2 = litColor([0.85, 0.85, 0.85], 1, u)[0];
  assert.ok(lit2 > lit && lit2 < 1, "bright surfaces keep their differences under the light");
});

t("decide: light is its own switch; reduced motion keeps it; video stops both", () => {
  const both = { world: true, flag: { enabled: true, light: true } };
  let d = decide(both);
  assert.ok(d.on && d.parallax && d.light);
  d = decide({ ...both, reducedMotion: true });
  assert.ok(d.on && !d.parallax && d.light, "reduced motion: parallax off, light on");
  d = decide({ world: true, flag: { light: true } });
  assert.ok(d.on && !d.parallax && d.light, "light without parallax");
  d = decide({ ...both, lightOff: true });
  assert.ok(d.on && d.parallax && !d.light);
  d = decide({ world: true, flag: { light: true }, lightOff: true });
  assert.ok(!d.on); assert.equal(d.why, "scene");
  d = decide({ ...both, world: false });
  assert.ok(d.on && !d.parallax && d.light, "world parallax switch off: light only");
  d = decide({ ...both, worldLight: false });
  assert.ok(d.on && d.parallax && !d.light, "world light switch off: parallax only");
  d = decide({ ...both, world: false, worldLight: false }); assert.ok(!d.on); assert.equal(d.why, "world");
  d = decide({ ...both, clientOff: true });
  assert.ok(d.on && !d.parallax && d.light, "player turns parallax off for themselves: light only");
  d = decide({ world: true, worldLight: false, flag: { light: true } }); assert.ok(!d.on); assert.equal(d.why, "scene");
  d = decide({ ...both, video: true }); assert.ok(!d.on && !d.light && !d.parallax); assert.equal(d.why, "video");
  d = decide({ world: true, flag: { enabled: true, strength: 0, light: true } });
  assert.ok(d.on && !d.parallax && d.light, "strength 0 keeps the light");
  assert.equal(decide({ world: true, flag: { enabled: true } }).light, false, "light is off by default");
});

t("light only: live switching and zero displacement", () => {
  const lightOnly = decide({ world: true, flag: { light: true } }), both = decide({ world: true, flag: { enabled: true, light: true } });
  const parOnly = decide({ world: true, flag: { enabled: true } }), none = decide({ world: true, flag: {} });
  assert.equal(needsRestart(lightOnly, both), false, "parallax on while the light runs: live");
  assert.equal(needsRestart(both, lightOnly), false, "parallax off while the light runs: live");
  assert.equal(needsRestart(both, parOnly), true, "the light changes: another program");
  assert.equal(needsRestart(none, lightOnly), true, "nothing ran before");
  assert.equal(needsRestart(lightOnly, none), true, "nothing runs now: stop");
  assert.equal(needsRestart(null, both), true);
  // the ramp: 1 s each way, smooth, exactly 0 / 1 at the ends
  let l = 0;
  for (let i = 0; i < 30; i++) l = rampParallax(l, true, 1000 / 60);
  near(l, 0.5, 1e-9); near(easeRamp(l), 0.5, 1e-9);
  for (let i = 0; i < 100; i++) l = rampParallax(l, true, 1000 / 60);
  assert.equal(l, 1); assert.equal(easeRamp(1), 1);
  for (let i = 0; i < 100; i++) l = rampParallax(l, false, 1000 / 60);
  assert.equal(l, 0); assert.equal(easeRamp(0), 0);
  assert.equal(rampParallax(0.4, false, 1e9), 0); assert.equal(rampParallax(0.4, true, NaN), 0.4);
  // ramp 0 = k 0 and cap 0: every pixel at every height shows itself (the map does not move at any pan / zoom)
  const k = kFor(0.5, 100, 0 * easeRamp(0)), cap = capPx(0.06, 1920, 1080) * 0;
  for (const zoom of [0.3, 1, 3]) for (const s of [{ x: 0, y: 0 }, { x: 1920, y: 1080 }, { x: 400, y: 900 }]) {
    const L = leanAt(s, { x: 960, y: 540 }, k, zoom, cap);
    for (const h of [0, 0.3, 1]) { const sh = shiftOf(L, h, 0.3); assert.equal(Math.abs(sh.x) + Math.abs(sh.y), 0); }
  }
});

t("world light switch: worlds from before it keep their behaviour", () => {
  assert.equal(worldLightOf({}), true, "fresh world: on");
  assert.equal(worldLightOf({ enabledStored: true, enabled: false }), false, "old master switch off: the light was off too");
  assert.equal(worldLightOf({ enabledStored: true, enabled: true }), true);
  assert.equal(worldLightOf({ lightStored: true, light: true, enabledStored: true, enabled: false }), true, "stored light wins: light only");
  assert.equal(worldLightOf({ lightStored: true, light: false }), false);
});

console.log(`test-light: ${n} passed`);
