// node dev/test-night-light.mjs — the cursor light at night (scripts/night-light.mjs, light.mjs nightLift / nightAmbient / isNight,
// filter.mjs fragmentSource glow; dev/scene-lights.md "Cursor light at night"). The GLSL on the GPU: dev/check-centre-shader.mjs.
import "./aigen-libs.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { nightLift, nightAmbient, isNight, NIGHT_EPS, GAIN, lightUniforms, cleanLight } from "../scripts/light.mjs";
import { fragmentSource } from "../scripts/filter.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);
const DAY = [1, 1, 1], DARK = [0x24 / 255, 0x24 / 255, 0x48 / 255];

t("baseline: Foundry's mix(daylight, darkness, level); night only when darker than daylight", () => {
  assert.deepEqual(nightAmbient(0, DARK, DAY), DAY);
  nightAmbient(1, DARK, DAY).forEach((v, i) => near(v, DARK[i], 1e-12));
  near(nightAmbient(0.5, DARK, DAY)[2], (1 + DARK[2]) / 2);
  nightAmbient(7, DARK, DAY).forEach((v, i) => near(v, DARK[i], 1e-12, "level clamped"));
  assert.equal(isNight(nightAmbient(0, DARK, DAY), DAY), false, "day: nothing drawn");
  assert.equal(isNight(nightAmbient(1, DARK, DAY), DAY), true);
  assert.equal(isNight(DAY.map((v) => v - NIGHT_EPS / 2), DAY), false, "below one 8-bit step: nothing");
  // a tinted daylight (token vision) at level 0: the baseline IS the daylight: nothing drawn, the day look unchanged
  const tint = [0.93, 0.93, 0.93];
  assert.equal(isNight(nightAmbient(0, DARK, tint), tint), false);
});

t("lift: the map lit by day x the lift = the light's own part as by day, the ambient as dark as the night", () => {
  const L = cleanLight({ light: true, lightStrength: 0.8, lightShade: 0.35, lightColor: "#ffe4c0" });
  const u = lightUniforms(L, 100, 1, 1);
  for (const level of [0.3, 0.7, 1]) {
    const D = nightAmbient(level, DARK, DAY);
    for (const k of [0.05, 0.4, 1]) {
      const I = nightLift(u.amb, k, u.col, D, DAY);
      for (let i = 0; i < 3; i++) {
        const w = GAIN * u.col[i] * k, a = 0.6;
        near(a * (u.amb + w) * I[i], a * (u.amb * D[i] + DAY[i] * w), 1e-12, `level ${level} k ${k} ch ${i}`);
        assert.ok(I[i] >= D[i] - 1e-12 && I[i] <= 1 + 1e-12, "between the night and the day");
      }
    }
  }
  assert.equal(nightLift(u.amb, 0, u.col, DARK, DAY), null, "no direct light (shadow, outside the spot): nothing drawn");
  assert.equal(nightLift(u.amb, -1, u.col, DARK, DAY), null);
  // by day (D = daylight) the lift is the daylight itself: MAX leaves Foundry's illumination as it is
  const I = nightLift(u.amb, 1, u.col, DAY, DAY);
  for (const v of I) near(v, 1, 1e-12);
  // the light's colour comes through once (the map filter already tints by it: I x (amb + w) holds it once)
  const red = lightUniforms(cleanLight({ light: true, lightStrength: 1, lightColor: "#ff0000", lightShade: 0 }), 100, 1, 1);
  const Ir = nightLift(red.amb, 1, red.col, DARK, DAY);
  near(Ir[1], DARK[1], 1e-12, "green: no light in it, the night"); assert.ok(Ir[0] > 0.5, "red lifted");
});

t("glow program: the map's light terms shared, its own output; the map's programs unchanged", () => {
  for (const d of [false, true]) {
    const g = fragmentSource(true, false, d, true), m = fragmentSource(true, false, d);
    assert.ok(g.includes("uniform vec3 uDark;") && g.includes("uniform vec3 uDay;"));
    assert.ok(g.includes("if (k <= 0.0) { fragColor = vec4(0.0); return; }"));
    assert.ok(!m.includes("uDark"), "the map's program has no night uniforms");
    // the same light terms as the map's main (one source)
    const terms = m.slice(m.indexOf("  float k = ") - (d ? 200 : 0)).split("\n").find((l) => l.startsWith("  float k = "));
    assert.ok(g.includes(terms), "k line shared");
    // its colour reads: the map texture only (no picture as input)
    assert.ok(/vec4 src\(vec2 d, vec2 gx, vec2 gy\)\{\n  vec2 tc = [^\n]*\n  \/\/ \(the night lift[^\n]*\n  return textureGrad\(uMap/.test(g));
  }
  assert.equal(fragmentSource(true, true, "tile", true), fragmentSource(true, true, "tile"), "tiles: no glow variant");
  assert.equal(fragmentSource(false, false, false, true), fragmentSource(false), "no light: no glow variant");
});

{
  // the map's programs byte-equal to the base commit d80b439 (the day look unchanged)
  const dir = fileURLToPath(new URL("../scripts/", import.meta.url)), tmp = `${dir}_night_base_filter.mjs`;
  writeFileSync(tmp, execFileSync("git", ["show", "d80b439:scripts/filter.mjs"], { cwd: dir, encoding: "utf8" }));
  try {
    const B = await import(pathToFileURL(tmp).href);
    for (const l of [false, true]) for (const tl of [false, true]) for (const d of [false, true, "tile", "map", "self"]) {
      assert.equal(fragmentSource(l, tl, d), B.fragmentSource(l, tl, d), `base: light ${l} tile ${tl} detail ${d}`);
    }
    n++;
  } finally { rmSync(tmp, { force: true }); }
}
console.log(`test-night-light: ${n} ok`);
