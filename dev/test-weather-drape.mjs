// node dev/test-weather-drape.mjs — moinen-maps' weather ground layer x parallax (drape.mjs syncWeather, filter.mjs uLinear,
// surface.mjs gpu()). Runs the REAL drape.mjs / surface.mjs on stubbed Foundry and PIXI globals: the weather link (api.weather.
// depthLink v1) is read every frame when present; its ground container gets ONE linear tile filter in container mode over the scene
// rect on screen, none when everything in view is flat (parallax only) or the layer is empty; none and nothing read without the link.
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import { weatherLinkUsable, linkUsable } from "../scripts/drape-core.mjs";
import { fragmentSource } from "../scripts/filter.mjs";
import { blockMax } from "../scripts/tiles.mjs";
import { hByte } from "../scripts/core.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

// ---------------------------------------------------------------- stubs
globalThis.Hooks = { on() {}, once() {}, callAll() {} };
class Rect { constructor() { this.x = 0; this.y = 0; this.width = 0; this.height = 0; } }
globalThis.PIXI = { Rectangle: Rect, Texture: { EMPTY: {}, WHITE: {} } };
const screen = { width: 1600, height: 900 };
const stage = { pivot: { x: 800, y: 450 }, scale: { x: 1 }, position: { x: 800, y: 450 } };
globalThis.canvas = { app: { renderer: { screen } }, stage, dimensions: { size: 100, sceneRect: { x: 0, y: 0, width: 4000, height: 3000 } }, scene: { grid: { size: 100 } } };
globalThis.CONFIG = {};
const mm = { active: true, api: { destruction: { depthLink: { v: 1, layers: () => null, bounds: () => null, entering: () => false, holes: () => null } } } };
globalThis.game = { modules: new Map([["moinen-maps", mm]]) };

class Filt { constructor(depth, info, state, slope) { this.slope = slope; this.enabled = true; this.blendMode = 0; this.destroyed = false; } destroy() { this.destroyed = true; } }
// a 4000 x 3000 map, depth 400 x 300 at ground 0.2, one raised block (a building) at scene (3000..3400, 2000..2400)
const W = 400, H = 300, ground = 0.2, q = new Uint8Array(W * H).fill(hByte(ground, 0));
for (let y = 200; y < 240; y++) for (let x = 300; x < 340; x++) q[y * W + x] = hByte(0.6, 0);
const v = { phase: "live", filter: {}, hold: false, tileLinked: true, d: { parallax: true, light: false, cap: 0.06 }, parLin: 1, info: { w: W, h: H, ground, lo: 0, hMin: ground, hMax: 0.6 },
  blocks: blockMax(q, W, H), depthRev: 0, depthTex: {}, slopeTex: null };
const host = { v, frameState: () => ({}), tileFilterClass: () => Filt, runJob: async () => ({}), uploadRect() {}, warmTiles() {}, mapRect: () => ({ x: 0, y: 0, w: 4000, h: 3000 }) };

const { createDrape } = await import("../scripts/drape.mjs");
const D = createDrape(host);
assert.ok(D, "the drape exists with moinen-maps' destruction link");

const ground_ = { destroyed: false, filters: null, filterArea: null };
let shown = true, layersCalls = 0;
const wlink = { v: 1, layers: () => { layersCalls++; return shown ? { ground: ground_ } : null; }, bounds: () => ({ x: 0, y: 0, w: 4000, h: 3000 }), blend: 31 };

t("link check: v1 with layers(); the destruction link's own check is unchanged", () => {
  assert.equal(weatherLinkUsable(wlink), true);
  assert.equal(weatherLinkUsable({ v: 2, layers: () => null }), false);
  assert.equal(weatherLinkUsable({ v: 1 }), false);
  assert.equal(weatherLinkUsable(null), false);
  assert.equal(linkUsable(mm.api.destruction.depthLink), true);
});

t("no weather link (an older moinen-maps): nothing attached, nothing read", () => {
  D.sync();
  assert.equal(ground_.filters, null);
  assert.equal(D.status().weather.on, false);
  assert.equal(D.status().weather.link, false);
});

mm.api.weather = { depthLink: wlink };

t("view over flat ground only (parallax, no light): no filter (zero cost)", () => {
  // the view (800 x 450 around (800, 450) at zoom 1) is far from the building
  D.sync();
  assert.ok(layersCalls > 0, "the link is read");
  assert.equal(ground_.filters, null);
  const s = D.status().weather;
  assert.equal(s.on, false); assert.equal(s.flat, true);
});

t("a building in view: ONE linear tile filter in container mode over the scene rect on screen, the link's blend", () => {
  stage.pivot.x = 3200; stage.pivot.y = 2200;
  D.sync();
  assert.equal(ground_.filters?.length, 1);
  const f = ground_.filters[0];
  assert.ok(f instanceof Filt);
  assert.equal(f.container, true, "container mode");
  assert.equal(f.linear, true, "linear (add, 1 - k)");
  assert.equal(f.blendMode, 31, "laid over with the link's blend");
  assert.ok(ground_.filterArea, "a filter area (no bounds walk)");
  const a = ground_.filterArea;
  // the scene rect on screen, clipped to the screen
  assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= screen.width && a.y + a.height <= screen.height, JSON.stringify(a));
  assert.equal(D.status().weather.on, true);
});

t("the scene rect partly in view: the area is clipped to it (+ the lean's padding)", () => {
  stage.pivot.x = 3900; stage.pivot.y = 2900;   // the scene's corner 100 px right of / below the screen centre
  D.sync();
  const a = ground_.filterArea, pad = Math.ceil(0.06 * 900) + 2;
  assert.deepEqual([a.x, a.y, a.width, a.height], [0, 0, 800 + 100 + pad, 450 + 100 + pad], JSON.stringify(a));
});

t("the light on: filtered even over flat ground (the light darkens and lights the layer like the map)", () => {
  stage.pivot.x = 800; stage.pivot.y = 450;
  D.sync(); assert.equal(ground_.filters, null);
  v.d.light = true; D.sync();
  assert.equal(ground_.filters?.length, 1);
  v.d.light = false; D.sync();
  assert.equal(ground_.filters, null, "off again");
});

t("the layer empty this frame (link gives null): detached; hold / not live: detached", () => {
  stage.pivot.x = 3200; stage.pivot.y = 2200;
  D.sync(); assert.equal(ground_.filters?.length, 1);
  shown = false; D.sync(); assert.equal(ground_.filters, null);
  shown = true; D.sync(); assert.equal(ground_.filters?.length, 1);
  v.hold = true; D.sync(); assert.equal(ground_.filters, null);
  v.hold = false; D.sync(); assert.equal(ground_.filters?.length, 1);
  CONFIG.moinensMapParallax = { noWeatherDrape: true }; D.sync(); assert.equal(ground_.filters, null, "test switch");
  CONFIG.moinensMapParallax = {}; D.sync(); assert.equal(ground_.filters?.length, 1);
});

t("a filter the container had before stays; ours goes first and leaves cleanly; destroy frees it", () => {
  const other = { other: true };
  ground_.filters = [ground_.filters[0], other];
  D.sync();
  assert.equal(ground_.filters.length, 2);
  shown = false; D.sync();
  assert.deepEqual(ground_.filters, [other]);
  shown = true; ground_.filters = null; ground_.filterArea = null;
  D.sync();
  const f = ground_.filters[0];
  D.destroy();
  assert.equal(ground_.filters, null); assert.equal(ground_.filterArea, null);
  assert.equal(f.destroyed, true, "the filter is destroyed with the drape");
});

t("filter.mjs: uLinear only in the tile programs; the map program unchanged; a linear pixel keeps its add; the light is linear", () => {
  for (const light of [false, true]) {
    const bg = fragmentSource(light, false), tile = fragmentSource(light, true);
    assert.ok(!bg.includes("uLinear"), "the background program has no linear mode");
    assert.ok(tile.includes("uniform float uLinear;"));
    assert.ok(tile.includes("if (c.a <= 0.004 && (uLinear < 0.5 || max(c.r, max(c.g, c.b)) <= 0.004))"), "the march keeps an additive pixel");
    assert.ok(tile.includes("if (c.a <= 0.0 && (uLinear < 0.5 || max(c.r, max(c.g, c.b)) <= 0.0))"), "main keeps an additive pixel");
    assert.equal(tile.includes("if (uLinear > 0.5) { fragColor = vec4(c.rgb * (uAmb"), light, "the linear light only in the light program");
  }
});

// ---------------------------------------------------------------- surface.gpu()
const { createSurface } = await import("../scripts/surface.mjs");
t("surface.gpu(): the frame's lean and the depth while drawn, null otherwise; one reused object", () => {
  let fs = { kz: 0.09, cap: 54, cx: 800, cy: 450 };
  const view = { phase: "live", filter: {}, info: { w: W, h: H, ground, lo: -0.1, hMin: 0.1, hMax: 0.6 }, hold: false, depthTex: { tex: 1 } };
  let cur = view;
  const S = createSurface({ view: () => cur, frameState: () => fs, mapRect: () => ({ x: 10, y: 20, w: 4000, h: 3000 }), stage: () => ({ zoom: 1, px: 0, py: 0, ox: 0, oy: 0 }), grid: () => 100 });
  const g = S.api.gpu();
  assert.ok(g);
  assert.equal(g.depth, view.depthTex);
  assert.deepEqual(g.map, [10, 20, 4000, 3000]);
  assert.deepEqual([g.lo, g.ground, g.hMin, g.hMax, g.cx, g.cy, g.kz, g.cap], [-0.1, ground, 0.1, 0.6, 800, 450, 0.09, 54]);
  assert.ok(Math.abs(g.perSquare - 1 / 2.2) < 1e-12, "height units per square (RELIEF_SQUARES 2.2)");
  assert.equal(S.api.gpu(), g, "the same object");
  fs = { kz: 0, cap: 0, cx: 800, cy: 450 };
  assert.equal(S.api.gpu(), null, "no lean (light only / faded out): null");
  fs = { kz: 0.09, cap: 54, cx: 800, cy: 450 };
  view.hold = true; assert.equal(S.api.gpu(), null, "held"); view.hold = false;
  cur = null; assert.equal(S.api.gpu(), null, "no view");
});

console.log(`test-weather-drape: ${n} passed`);
