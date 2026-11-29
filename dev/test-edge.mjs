// node dev/test-edge.mjs — steep edges (scripts/edge-core.mjs): modes, the wall / ground step of the shader's JS twin on a sharp
// step and a gentle slope, and the march twin (core.mjs marchHeight) feeding it on a 1D wall.
import assert from "node:assert/strict";
import { edgeStep, edgeModeIndex, EDGE_MODES, EDGE_DEFAULT, WALL_TOP, WALL_FOOT, GROUND_SHADE } from "../scripts/edge-core.mjs";
import { fragmentSource } from "../scripts/filter.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);

t("modes: off by default, shader numbers, junk = off", () => {
  assert.equal(EDGE_DEFAULT, "off");
  assert.deepEqual(EDGE_MODES.map(edgeModeIndex), [0, 1, 2]);
  assert.equal(edgeModeIndex("nonsense"), 0);
  assert.equal(edgeModeIndex(undefined), 0);
});

// a wall: roof 0.8, ground 0.2, lean 100 px per height unit, probes 2 px; the pixel's ray hit the side at 0.5 (halfway down)
const wall = { hit: 0.5, hitTop: 0.8, ahead: 0.8, behind: 0.2, m: 100, kpx: 2 };

t("off: nothing changes", () => {
  assert.deepEqual(edgeStep({ ...wall, mode: 0 }), { w: 0, off: 0, tone: 1 });
});

t("walls: the roof folded down (read as far behind the edge as the pixel lies below the top), darker halfway", () => {
  const r = edgeStep({ ...wall, mode: 1 });
  near(r.w, 1);
  near(r.off, 30);                                  // 0.3 height units below the top * 100 px
  near(r.tone, WALL_TOP + (WALL_FOOT - WALL_TOP) * 0.5);
  const foot = edgeStep({ ...wall, hit: 0.2 + 1e-3, mode: 1 });
  assert.ok(foot.tone < r.tone && foot.tone >= WALL_FOOT - 1e-9, "darkest at the foot");
});

t("ground: the ground in front of the foot mirrored (as far in front as the pixel is above the foot), shade under the roof", () => {
  const r = edgeStep({ ...wall, mode: 2 });
  near(r.w, 1);
  near(r.off, -30);                                 // 0.3 above the foot * 100 px, in front (-u)
  near(r.tone, 1 - GROUND_SHADE * 0.5);
  const nearRoof = edgeStep({ ...wall, hit: 0.79, mode: 2 });
  assert.ok(nearRoof.tone < r.tone, "darker right under the roof edge");
});

t("the roof top itself and a gentle slope stay as they are", () => {
  assert.equal(edgeStep({ ...wall, hit: 0.8, mode: 1 }).w, 0, "on the roof: not below the top");
  // a slope of 0.002 per texel seen with 100 px lean: 0.4 px of height change over 4 px of probes
  const slope = { hit: 0.5, hitTop: 0.502, ahead: 0.504, behind: 0.496, m: 100, kpx: 2 };
  assert.equal(edgeStep({ ...slope, mode: 1 }).w, 0);
  assert.equal(edgeStep({ ...slope, mode: 2 }).w, 0);
});

t("the weight fades in over the first px below the top (no seam at the roof edge)", () => {
  const a = edgeStep({ ...wall, hit: 0.8 - 0.006, mode: 1 }).w, b = edgeStep({ ...wall, hit: 0.8 - 0.012, mode: 1 }).w;
  assert.ok(a > 0 && a < b && b < 1, `${a} ${b}`);
});

t("the shader carries the edge step in every program variant", () => {
  for (const light of [false, true]) for (const tile of [false, true]) {
    const s = fragmentSource(light, tile);
    assert.ok(s.includes("uniform float uEdge;") && s.includes("uEdge > 0.5 && hit >= 0.0") && s.includes("vec4 src(vec2 d"), `${light} ${tile}`);
    assert.ok(!/\$\{|undefined|[(,=] *NaN/.test(s), "no unexpanded template");
  }
});

console.log(`test-edge: ${n} passed`);
