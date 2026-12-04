// node dev/test-damage-relief.mjs — the damage layer's own relief (filter.mjs "self", light.mjs selfDetailU; dev/surface-detail.md).
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import { fragmentSource, detailOf } from "../scripts/filter.mjs";
import { selfDetailU, SELF_GAIN, SELF_CLIP } from "../scripts/light.mjs";
import { readFileSync } from "node:fs";
import { plainLight } from "./shader-strip.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

t("program: only a lit tile program takes \"self\"; it reads the layer's own input, no texture; off = as before", () => {
  assert.equal(detailOf(true, true, "self"), "self"); assert.equal(detailOf(false, true, "self"), false); assert.equal(detailOf(true, false, "self"), true);
  assert.equal(fragmentSource(false, true, "self"), fragmentSource(false, true), "no light: nothing");
  const s = fragmentSource(true, true, "self");
  assert.ok(s.includes("uniform vec3 uSelf") && !s.includes("uDetail"), "no texture of its own");
  // (one relief per pixel, also outside the spot: the steady relief, owner 2026-12-04; lit like the map's texture)
  const f0 = s.indexOf("vec2 detailSlope("), f1 = s.indexOf("\n}", f0);
  assert.equal((s.slice(f0, f1).match(/selfLum\(/g) ?? []).length, 4, "four neighbours");
  assert.ok(s.slice(f0, f1).includes("return sg * (uSelf.x") && s.includes("att *= relief(sd);") && s.includes("float amb = uAmb * relief(uSteady * sd);"), "lit like the map's texture (fixed direction, no lens)");
  assert.equal(plainLight(s), fragmentSource(true, true), "removing the inserted pieces gives the plain tile program back");
});

t("uniforms: per art px, at least one device px, strength scales the gain, the clip is constant", () => {
  const u = (s, sq, a, r) => [...selfDetailU(new Float32Array(3), s, sq, a, r)];
  const [g, st, c] = u(1, 64, 2, 2);
  assert.ok(Math.abs(g - SELF_GAIN) < 1e-6 && st === 2 && c === SELF_CLIP);
  assert.ok(Math.abs(u(0.5, 64, 2, 2)[0] - SELF_GAIN / 2) < 1e-6);
  const z = u(1, 8, 0.25, 2);   // (an art px under a device px: the step is one device px, the gain per art px)
  assert.equal(z[1], 0.5); assert.ok(Math.abs(z[0] - SELF_GAIN * 0.5) < 1e-6);
  assert.ok(Math.abs(u(1, 64, 0, 1)[1] - 2) < 1e-6, "unknown art px: a 32nd of a square");
  assert.equal(u(0, 64, 2, 1)[0], 0); assert.equal(u(1, 0, 0, 1)[0], 0);
});

t("wiring: the damage filter takes \"self\" with the texture on; the weather's ground keeps the map's; the warm path links it", () => {
  const src = (f) => readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8");
  assert.match(src("drape.mjs"), /own = slot === objs && !!v\.detailTex/);
  assert.match(src("drape.mjs"), /own \? "self" : "map"/);
  assert.match(src("tiles-live.mjs"), /program\(true, true, "self"\)/);
  assert.match(src("depth-io.mjs"), /if \(out\.dt\) writeRect\(r\.dt/);
});

console.log(`test-damage-relief: ${n} passed`);
