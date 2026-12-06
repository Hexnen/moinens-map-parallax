// node dev/test-maps.mjs — moinen-maps' map elements x this module (scripts/maps-core.mjs, scripts/maps.mjs, the blend swap of
// scripts/filter-slot.mjs). The blend math of the two swaps is checked against the flat picture (a premultiplied GL blend simulated per
// channel); then the REAL maps.mjs runs on stubbed Foundry / PIXI globals with a fake parallaxLink: drapes get one container-mode tile
// filter over their area (none on flat ground with the parallax only, none off screen, none for an empty container), a "multiply"
// drape is unlit and laid with its own MULTIPLY index, an "add" drape is linear and swaps ADD; a pin (stand) is moved by exactly the
// shift the surface at its point is drawn with (surface.mjs sceneShift), a token's thing (follow) by its token's shift; everything goes
// back when the view stops, for an A/B switch, and for an entry that left the link.
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import { linkUsable, drapeLook, clipRect, cleanRect, SWAPS, OUT_MULTIPLY, pointKey } from "../scripts/maps-core.mjs";
import { blockMax } from "../scripts/tiles.mjs";
import { hByte } from "../scripts/core.mjs";
import { sceneShift } from "../scripts/surface.mjs";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

// ---------------------------------------------------------------- pure
await t("link: v1 with rev / drapes / stands / follows", () => {
  const ok = { v: 1, rev: () => 0, drapes: () => new Map(), stands: () => new Map(), follows: () => new Map() };
  assert.equal(linkUsable(ok), true);
  assert.equal(linkUsable({ ...ok, v: 2 }), false);
  assert.equal(linkUsable({ ...ok, follows: null }), false);
  assert.equal(linkUsable(null), false);
});
await t("look: plain = lit over; add = lit, linear, ADD swapped; multiply = unlit, MULTIPLY swapped, laid with multiply", () => {
  assert.deepEqual(drapeLook(null), { swap: null, linear: false, lit: true, out: null });
  assert.deepEqual(drapeLook("add"), { swap: "add", linear: true, lit: true, out: null });
  assert.deepEqual(drapeLook("multiply"), { swap: "multiply", linear: false, lit: false, out: "multiply" });
  assert.deepEqual(drapeLook("add", true), { swap: "add", linear: true, lit: false, out: null }, "glowing: not shaded");
  assert.deepEqual(drapeLook(null, true), { swap: null, linear: false, lit: false, out: null });
});
await t("rects: common part, clean", () => {
  assert.deepEqual(clipRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }), { x: 5, y: 5, w: 5, h: 5 });
  assert.equal(clipRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }), null);
  assert.deepEqual(cleanRect({ x: 1, y: 2, width: 3, height: 4 }), { x: 1, y: 2, w: 3, h: 4 });
  assert.equal(cleanRect({ x: 1, y: 2, w: 0, h: 4 }), null);
  assert.equal(cleanRect({ x: NaN, y: 2, w: 1, h: 4 }), null);
  assert.equal(pointKey(10.1, 20.2, 3), pointKey(10.1, 20.2, 3));
  assert.notEqual(pointKey(10, 20, 3), pointKey(10, 20, 4));
});

// one channel of GL blending: [src, dst] or [srcRGB, dstRGB, srcA, dstA]; s, d = {c, a} premultiplied
const F = { ZERO: "ZERO", ONE: "ONE", SRC_ALPHA: "SRC_ALPHA", ONE_MINUS_SRC_ALPHA: "ONE_MINUS_SRC_ALPHA", DST_COLOR: "DST_COLOR" };
const fac = (k, s, d, alpha) => ({ ZERO: 0, ONE: 1, SRC_ALPHA: s.a, ONE_MINUS_SRC_ALPHA: 1 - s.a, DST_COLOR: alpha ? d.a : d.c })[k];
function blend(m, s, d) {
  const [sc, dc, sa, da] = m.length === 2 ? [m[0], m[1], m[0], m[1]] : m;
  return { c: s.c * fac(sc, s, d, false) + d.c * fac(dc, s, d, false), a: s.a * fac(sa, s, d, true) + d.a * fac(da, s, d, true) };
}
const NORMAL = ["ONE", "ONE_MINUS_SRC_ALPHA"], ADD = ["ONE", "ONE"], MULTIPLY = ["DST_COLOR", "ONE_MINUS_SRC_ALPHA"];
const close = (x, y, msg) => assert.ok(Math.abs(x - y) < 1e-9, `${msg}: ${x} vs ${y}`);
await t("add swap: (normal, light) drawn into the filter's texture and laid over = the flat picture; unswapped ADD darkens the map", () => {
  for (const map of [0, 0.3, 0.8, 1]) for (const [n, light] of [[{ c: 0.2, a: 0.4 }, { c: 0.3, a: 0.5 }], [{ c: 0, a: 0 }, { c: 0.6, a: 0.8 }], [{ c: 0.5, a: 1 }, { c: 0.1, a: 0.1 }]]) {
    const d = { c: map, a: 1 };
    const flat = blend(ADD, light, blend(NORMAL, n, d));
    let rt = blend(NORMAL, n, { c: 0, a: 0 });
    rt = blend(SWAPS.add.ADD, light, rt);
    close(blend(NORMAL, rt, d).c, flat.c, `map ${map}`);
    // the other order: light first, a normal child over it
    const flat2 = blend(NORMAL, n, blend(ADD, light, d));
    const rt2 = blend(NORMAL, n, blend(SWAPS.add.ADD, light, { c: 0, a: 0 }));
    close(blend(NORMAL, rt2, d).c, flat2.c, `map ${map} (light under)`);
  }
  const d = { c: 0.8, a: 1 }, light = { c: 0.3, a: 0.6 };
  const bad = blend(NORMAL, blend(ADD, light, { c: 0, a: 0 }), d).c, good = blend(ADD, light, d).c;
  assert.ok(bad < good - 0.1, "without the swap the light's alpha darkens the map");
});
await t("multiply swap: a factor drawn NORMAL into the texture and laid with OUT_MULTIPLY = the flat multiply", () => {
  for (const map of [0, 0.3, 0.8, 1]) for (const k of [{ c: 0.5, a: 1 }, { c: 0.2, a: 0.6 }, { c: 0, a: 0 }]) {
    const d = { c: map, a: 1 };
    const flat = blend(MULTIPLY, k, d);
    const rt = blend(SWAPS.multiply.MULTIPLY, k, { c: 0, a: 0 });
    close(blend(OUT_MULTIPLY, rt, d).c, flat.c, `map ${map}`);
    // unswapped: a multiply into the empty texture is nothing (the bed would vanish)
    assert.equal(blend(MULTIPLY, k, { c: 0, a: 0 }).a, 0);
  }
});

// ---------------------------------------------------------------- stubs
class Emitter { constructor() { this._ev = {}; } on(k, fn) { (this._ev[k] ??= []).push(fn); return this; } once(k, fn) { return this.on(k, fn); } emit(k, ...a) { for (const f of this._ev[k] ?? []) f(...a); } }
class Pt { constructor() { this.x = 0; this.y = 0; this.sets = 0; } set(x, y) { this.x = x; this.y = y; this.sets++; } }
class Container extends Emitter {
  constructor() { super(); this.children = []; this.parent = null; this.destroyed = false; this.filters = null; this.filterArea = null; this.visible = true; this.renderable = true; this.pivot = new Pt(); this.rotation = 0; this.scale = { x: 1, y: 1 }; }
  addChild(c) { c.parent = this; this.children.push(c); return c; }
  destroy() { this.destroyed = true; this.emit("destroyed"); }
  render(r) { this.rendered = (this.rendered ?? 0) + 1; this.seen = r.state.blendModes.map((m) => m.join()); }
}
class Rect { constructor() { this.x = 0; this.y = 0; this.width = 0; this.height = 0; } }
const BM = { NORMAL: 0, ADD: 1, MULTIPLY: 2, ADD_NPM: 18 };
globalThis.PIXI = { Rectangle: Rect, Container, BLEND_MODES: { ...BM }, utils: { premultiplyBlendMode: [[], []] } };
const gl = { ZERO: "ZERO", ONE: "ONE", SRC_ALPHA: "SRC_ALPHA", ONE_MINUS_SRC_ALPHA: "ONE_MINUS_SRC_ALPHA", DST_COLOR: "DST_COLOR" };
const modes = []; modes[0] = NORMAL; modes[1] = ADD; modes[2] = MULTIPLY; modes[18] = ["SRC_ALPHA", "ONE", "ONE", "ONE"];
for (let i = 0; i < 19; i++) modes[i] ??= ["ONE", "ZERO"];
let flushes = 0;
const renderer = { gl, screen: { width: 1600, height: 900 }, state: { blendModes: modes, blendMode: 0 }, batch: { flush() { flushes++; } } };
const stage = { pivot: { x: 800, y: 450 }, scale: { x: 1 }, position: { x: 800, y: 450 } };
const tokens = new Map();
globalThis.canvas = { ready: true, app: { renderer }, stage, tokens: { get: (id) => tokens.get(id) }, dimensions: { size: 100 } };
globalThis.CONFIG = {};

// the link (moinen-maps parallax-link.mjs shape)
const D = new Map(), S = new Map(), Fo = new Map();
let rev = 0;
const link = { v: 1, rev: () => rev, drapes: () => D, stands: () => S, follows: () => Fo };
const mm = { active: true, api: { parallaxLink: link } };
globalThis.game = { modules: new Map([["moinen-maps", mm]]) };

class Filt { constructor(depth, info, state, slope, detail, mode) { this.slope = slope; this.mode = mode; this.destroyed = false; this.blendMode = 0; } destroy() { this.destroyed = true; } }
const W = 400, Hh = 300, ground = 0.2, q = new Uint8Array(W * Hh).fill(hByte(ground, 0));
for (let y = 200; y < 240; y++) for (let x = 300; x < 340; x++) q[y * W + x] = hByte(0.6, 0);   // a building at scene (3000..3400, 2000..2400)
const map = { x: 0, y: 0, w: 4000, h: 3000 };
const fs = { kz: 0.2, cap: 60, cx: 800, cy: 450 };
const v = { phase: "live", filter: {}, hold: false, tileLinked: true, d: { parallax: true, light: false, cap: 0.06 }, parLin: 1,
  info: { w: W, h: Hh, ground, lo: 0, hMin: ground, hMax: 0.6 }, blocks: blockMax(q, W, Hh), depthRev: 0, depthTex: {}, slopeTex: { slope: 1 }, tokSt: new Map() };
const heightAt = (x, y) => { const tx = Math.floor((x / map.w) * W), ty = Math.floor((y / map.h) * Hh); return tx >= 300 && tx < 340 && ty >= 200 && ty < 240 ? 0.6 : ground; };
let warmed = 0;
const host = { MODULE_ID: "moinens-map-parallax", frameState: () => fs, tileFilterClass: () => Filt, warmTiles() { warmed++; }, mapRect: () => map, heightAt };
const { createMaps } = await import("../scripts/maps.mjs");
const { attachSlot, detachSlot, newSlot } = await import("../scripts/filter-slot.mjs");
const M = createMaps(host);

const layer = (kids = 1) => { const c = new Container(); c.parent = {}; for (let i = 0; i < kids; i++) c.addChild(new Container()); return c; };
const roads = layer(), fireBed = layer(), cars = layer(), empty = layer(0), roof = layer();
D.set(roads, { id: "roads", bounds: null, screen: false, rev: null, blend: null });
D.set(fireBed, { id: "fire-bed", bounds: null, screen: true, rev: null, blend: "multiply" });
D.set(cars, { id: "cars", bounds: null, screen: true, rev: null, blend: "add" });
D.set(empty, { id: "empty", bounds: null, screen: false, rev: null, blend: null });
// a district lying only on flat ground near the screen centre
const flatDistrict = layer();
D.set(flatDistrict, { id: "flat", bounds: () => ({ x: 700, y: 400, w: 100, h: 50 }), screen: false, rev: null, blend: null });
D.set(roof, { id: "roof", bounds: () => ({ x: 3050, y: 2050, w: 100, h: 100 }), screen: false, rev: () => "r1", blend: null });

await t("drapes on the centre view (flat ground in view, parallax only): screen-wide ones filtered, scene-bounded flat ones not", () => {
  M.sync(v);
  assert.equal(roads.filters, null, "the scene rect in view is flat");
  assert.equal(flatDistrict.filters, null);
  assert.equal(empty.filters, null, "draws nothing");
  assert.equal(roof.filters, null, "off screen");
  assert.equal(cars.filters?.length, 1); assert.equal(cars.filters[0].mode, "map"); assert.equal(cars.filters[0].linear, true);
  assert.equal(fireBed.filters?.length, 1); assert.equal(fireBed.filters[0].slope, null, "a multiply factor is not lit");
  assert.ok(fireBed.filters[0].blendMode > 18, "laid with its own MULTIPLY index");
  assert.deepEqual(modes[fireBed.filters[0].blendMode], OUT_MULTIPLY);
  assert.deepEqual({ x: cars.filterArea.x, y: cars.filterArea.y, w: cars.filterArea.width, h: cars.filterArea.height }, { x: 0, y: 0, w: 1600, h: 900 });
});
await t("over the building: the roads and the roof district are draped; the light drapes the flat ones too", () => {
  stage.pivot.x = 3100; stage.pivot.y = 2100; M.sync(v);
  assert.equal(roads.filters?.length, 1); assert.equal(roof.filters?.length, 1); assert.equal(roads.filters[0].linear, false);
  stage.pivot.x = 800; stage.pivot.y = 450; v.d.light = true; M.sync(v);
  assert.equal(flatDistrict.filters?.length, 1, "lit like the map");
  v.d.light = false; M.sync(v);
  assert.equal(flatDistrict.filters, null);
});
await t("blend swap: while an add drape renders, ADD keeps the alpha; given back after, the state forgets its cached mode", () => {
  renderer.state.blendMode = 1; const f0 = flushes;
  cars.render(renderer);
  assert.ok(cars.seen[1] === SWAPS.add.ADD.join() && cars.seen[18] === SWAPS.add.ADD_NPM.join());
  assert.deepEqual(modes[1], ADD); assert.equal(renderer.state.blendMode, -1); assert.ok(flushes >= f0 + 2);
  fireBed.render(renderer);
  assert.equal(fireBed.seen[2], SWAPS.multiply.MULTIPLY.join()); assert.deepEqual(modes[2], MULTIPLY);
  roads.render(renderer);
  assert.equal(roads.seen[1], ADD.join(), "no swap for a plain drape");
});
await t("a pin stands: pivot = minus the shift of the surface at its point (on the roof it leans, on the street it does not)", () => {
  const pin = new Container(), street = new Container();
  S.set(pin, { id: "pin", at: () => ({ x: 3100, y: 2100 }) });
  S.set(street, { id: "pin", at: () => ({ x: 900, y: 500 }) });
  stage.pivot.x = 2500; stage.pivot.y = 1800; M.sync(v);
  const st = { zoom: 1, px: 2500, py: 1800, ox: 800, oy: 450 };
  const s = sceneShift(3100, 2100, 0.6, ground, fs, st);
  assert.ok(Math.abs(s.x) > 1 && Math.abs(s.y) > 1, JSON.stringify(s));
  assert.ok(Math.abs(pin.pivot.x + s.x) < 1e-9 && Math.abs(pin.pivot.y + s.y) < 1e-9);
  assert.equal(street.pivot.x, 0); assert.equal(street.pivot.y, 0);
  const sets = pin.pivot.sets; M.sync(v); assert.equal(pin.pivot.sets, sets, "camera still: nothing written");
  assert.equal(M.status().stands, 2); assert.equal(M.status().standsMoved, 1);
});
await t("a stand that turns and scales by itself (a LETR comic word) keeps exactly the surface shift at its ground point, frame by frame", () => {
  // the word's own pose (engine: rotation / scale every frame) changes the pivot that gives the shift: written again, camera still
  const word = new Container(); word.rotation = 0.3; word.scale = { x: 1.7, y: 1.4 };
  S.set(word, { id: "letr-word", at: () => ({ x: 3150, y: 2150 }) });
  M.sync(v);
  const st = { zoom: 1, px: stage.pivot.x, py: stage.pivot.y, ox: 800, oy: 450 };
  const s = sceneShift(3150, 2150, 0.6, ground, fs, st);
  // the scene displacement a pivot gives: -(R S pivot)
  const moved = (o) => { const c = Math.cos(o.rotation), n = Math.sin(o.rotation), px = o.pivot.x * o.scale.x, py = o.pivot.y * o.scale.y; return { x: -(c * px - n * py), y: -(n * px + c * py) }; };
  const near = (m) => Math.abs(m.x - s.x) < 1e-9 && Math.abs(m.y - s.y) < 1e-9;
  assert.ok(Math.abs(s.x) > 1 && near(moved(word)), JSON.stringify([s, moved(word)]));
  word.rotation = -0.2; word.scale = { x: 0.8, y: 0.9 }; M.sync(v);
  assert.ok(near(moved(word)), "turned and scaled again: still the same shift");
  const sets = word.pivot.sets; M.sync(v); assert.equal(word.pivot.sets, sets, "pose and camera still: nothing written");
  S.delete(word); M.sync(v); assert.equal(word.pivot.x, 0, "gone from the link: put back");
});
await t("a token's thing follows its token's shift", () => {
  const tok = { id: "T1" }; tokens.set("T1", tok); v.tokSt.set(tok, { sx: 4, sy: -3 });
  const shadow = new Container(); Fo.set(shadow, { id: "shadow", token: "T1" });
  M.sync(v);
  assert.equal(shadow.pivot.x, -4); assert.equal(shadow.pivot.y, 3);
  v.tokSt.get(tok).sx = 0; v.tokSt.get(tok).sy = 0; M.sync(v);
  assert.equal(shadow.pivot.x, 0);
});
await t("A/B switches, an entry leaving the link, the view held / stopped: everything back", () => {
  const pin = [...S.keys()][0];
  CONFIG.moinensMapParallax = { maps: { stand: false, drape: false } }; M.sync(v);
  assert.equal(pin.pivot.x, 0); assert.equal(cars.filters, null);
  CONFIG.moinensMapParallax = {}; M.sync(v);
  assert.notEqual(pin.pivot.x, 0); assert.equal(cars.filters?.length, 1);
  S.delete(pin); M.sync(v); assert.equal(pin.pivot.x, 0, "left the link: put back");
  v.hold = true; M.sync(v); assert.equal(cars.filters, null);
  v.hold = false; M.sync(v); assert.equal(cars.filters?.length, 1);
  const f = cars.filters[0]; M.stop(); assert.equal(cars.filters, null); assert.ok(f.destroyed);
});
await t("tiles' program not linked yet: warmed, nothing attached; no link: nothing", () => {
  v.tileLinked = false; const w0 = warmed; M.sync(v); assert.equal(warmed, w0 + 1); assert.equal(cars.filters, null);
  v.tileLinked = true; mm.active = false; M.sync(v); assert.equal(cars.filters, null); mm.active = true; M.sync(v); assert.equal(cars.filters?.length, 1);
});
await t("filter-slot: a slot without a swap leaves render alone; detach drops the swap and gives the filterArea back", () => {
  const c = new Container(), own = new Rect(); c.filterArea = own;
  const sl = newSlot(); sl.filter = new Filt();
  attachSlot(sl, sl.filter, c, { x: 1, y: 2, w: 3, h: 4 });
  assert.equal(Object.hasOwn(c, "render"), false);
  detachSlot(sl); assert.equal(c.filterArea, own); assert.equal(c.filters, null);
  sl.swap = [[1, ["ZERO", "ONE"]]]; attachSlot(sl, sl.filter, c, { x: 1, y: 2, w: 3, h: 4 });
  c.render(renderer); assert.equal(c.seen[1], "ZERO,ONE");
  detachSlot(sl); c.render(renderer); assert.equal(c.seen[1], ADD.join(), "detached: no swap");
});

console.log(`test-maps: ${n} passed`);
