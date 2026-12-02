// node dev/test-edge.mjs — steep edges (scripts/edge-core.mjs): the switch and the shader's modes, the wall / ground geometry of
// the shader's JS twin on a sharp step and a gentle slope, the picture test (wall unless the picture shows no edge and the wall
// would be a block), and the shader carrying it in every program variant.
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import { readFileSync } from "node:fs";
import {
  edgeStep, pictureAgrees, edgeModeFor, EDGES_DEFAULT, EDGES_KEY, OLD_EDGE_KEYS, EDGE_OFF, EDGE_AUTO, EDGE_GROUND, WALL_TOP, WALL_FOOT,
  GROUND_SHADE
} from "../scripts/edge-core.mjs";
import { fragmentSource } from "../scripts/filter.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);

t("one switch, on by default; the map / tiles run auto, destruction containers the ground; off is off everywhere", () => {
  assert.equal(EDGES_DEFAULT, true);
  assert.equal(EDGES_KEY, "edges");
  assert.deepEqual([...OLD_EDGE_KEYS], ["edgeMode", "edgeStrength"]);
  assert.equal(edgeModeFor(true), EDGE_AUTO);
  assert.equal(edgeModeFor(true, false), EDGE_AUTO);
  assert.equal(edgeModeFor(true, true), EDGE_GROUND);
  assert.equal(edgeModeFor(false), EDGE_OFF);
  assert.equal(edgeModeFor(false, true), EDGE_OFF);
  assert.equal(edgeModeFor(undefined), EDGE_AUTO, "anything but an explicit false is on");
  assert.deepEqual([EDGE_OFF, EDGE_AUTO, EDGE_GROUND], [0, 1, 2]);
});

// a wall: roof 0.8, ground 0.2, lean 100 px per height unit, probes 2 px; the pixel's ray hit the side at 0.5 (halfway down)
const wall = { hit: 0.5, hitTop: 0.8, ahead: 0.8, behind: 0.2, m: 100, kpx: 2 };

t("wall: the roof folded down (read as far behind the edge as the pixel lies below the top), darker halfway", () => {
  const r = edgeStep(wall);
  near(r.w, 1);
  near(r.wallOff, 30);                              // 0.3 height units below the top * 100 px
  near(r.wallTone, WALL_TOP + (WALL_FOOT - WALL_TOP) * 0.5);
  const foot = edgeStep({ ...wall, hit: 0.2 + 1e-3 });
  assert.ok(foot.wallTone < r.wallTone && foot.wallTone >= WALL_FOOT - 1e-9, "darkest at the foot");
});

t("ground: the ground in front of the foot mirrored (as far in front as the pixel is above the foot), shade under the roof", () => {
  const r = edgeStep(wall);
  near(r.groundOff, -30);                           // 0.3 above the foot * 100 px, in front (-u)
  near(r.groundTone, 1 - GROUND_SHADE * 0.5);
  assert.ok(edgeStep({ ...wall, hit: 0.79 }).groundTone < r.groundTone, "darker right under the roof edge");
});

t("the roof top itself and a gentle slope stay as they are", () => {
  assert.equal(edgeStep({ ...wall, hit: 0.8 }).w, 0, "on the roof: not below the top");
  // a slope of 0.002 per texel seen with 100 px lean: 0.4 px of height change over 4 px of probes
  assert.equal(edgeStep({ hit: 0.5, hitTop: 0.502, ahead: 0.504, behind: 0.496, m: 100, kpx: 2 }).w, 0);
});

t("the weight fades in over the first px below the top (no seam at the roof edge)", () => {
  const a = edgeStep({ ...wall, hit: 0.8 - 0.006 }).w, b = edgeStep({ ...wall, hit: 0.8 - 0.012 }).w;
  assert.ok(a > 0 && a < b && b < 1, `${a} ${b}`);
});

// colours (RGB 0..1)
const cream = [0.97, 0.93, 0.8], cream2 = [0.95, 0.92, 0.79], darkWall = [0.2, 0.2, 0.22], white = [0.85, 0.85, 0.86];
const gravel = [0.35, 0.34, 0.3], gravel2 = [0.3, 0.31, 0.28], navy = [0.08, 0.09, 0.12];

t("picture test: a light patch whose depth says 'wall' (rim = floor colour, wall a dark block) gets the ground", () => {
  near(pictureAgrees({ rim: cream, g1: cream2, g2: cream, wall: darkWall }), 0, 1e-6);
});

t("picture test: a real container / building edge (rim unlike the ground) stays a wall, however dark", () => {
  near(pictureAgrees({ rim: white, g1: gravel, g2: gravel2, wall: navy }), 1);
  near(pictureAgrees({ rim: white, g1: navy, g2: gravel, wall: navy }), 1);
});

t("picture test: rim like the ground but the wall like the rim too (dark yard, dark wall) stays a wall", () => {
  near(pictureAgrees({ rim: gravel, g1: gravel2, g2: gravel, wall: [0.3, 0.29, 0.26] }), 1);
});

t("picture test: smooth in between (no hard switch at a threshold)", () => {
  // (rim-to-ground RGB distance 0 .. 0.15 in steps of 0.01)
  const v = Array.from({ length: 16 }, (_, i) => pictureAgrees({ rim: cream, g1: cream.map((x) => x - (i * 0.01) / Math.sqrt(3)), g2: cream, wall: darkWall }));
  for (let i = 1; i < v.length; i++) assert.ok(v[i] >= v[i - 1] - 1e-12 && v[i] - v[i - 1] < 0.25, v.join(" "));
  assert.ok(v[0] < 0.01 && v[v.length - 1] > 0.99, v.join(" "));
});

t("the shader carries the edge step and the picture test in every program variant, with the twin's numbers", () => {
  for (const light of [false, true]) for (const tile of [false, true]) {
    const s = fragmentSource(light, tile);
    assert.ok(s.includes("uniform float uEdge;") && s.includes("uEdge > 0.5 && hit >= uHMin") && s.includes("if (uEdge < 1.5)"), `${light} ${tile}`);
    assert.ok(s.includes("smoothstep(0.050, 0.120,") && s.includes("smoothstep(0.150, 0.300,") && s.includes("(2.0 * kpx)") && s.includes("(4.0 * kpx)"));
    assert.ok(!s.includes("uEdgeStr"), "no strength uniform");
    assert.ok(!/\$\{|undefined|[(,=] *NaN/.test(s), "no unexpanded template");
  }
});

t("both filters set uEdge from the switch (tile filter: the ground for destruction containers); the settings register one key", () => {
  const src = readFileSync(new URL("../scripts/filter.mjs", import.meta.url), "utf8");
  assert.equal((src.match(/u\.uEdge = edgeModeFor\(edgeLook\.on\);/g) ?? []).length, 1);
  assert.equal((src.match(/u\.uEdge = edgeModeFor\(edgeLook\.on, this\.container\);/g) ?? []).length, 1);
  assert.ok(!/register\(moduleId, "edge(Mode|Strength)"/.test(src), "the prototype's settings are not registered any more");
  assert.ok(src.includes("removeItem?.(`${moduleId}.${k}`)"), "their stored values are removed");
});

console.log(`test-edge: ${n} passed`);
