// node dev/test-splatter.mjs — Splatter's blood x this module (scripts/splatter-core.mjs, scripts/splatter.mjs). Runs the REAL
// splatter.mjs on stubbed Foundry and PIXI globals: the ground blood containers get one container-mode tile filter over their splats
// on screen (none when everything under them is flat with the parallax only, none when the view is not live), blood of a flying
// token goes to the floor's container, a splat whose ground breaks away after it was spilled is hidden and comes back on undo.
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import { splatRadius, splatBounds, corePoints, levelsAt, buried, floorOf, SPLAT_PX, BURY_SHARE } from "../scripts/splatter-core.mjs";
import { blockMax } from "../scripts/tiles.mjs";
import { hByte } from "../scripts/core.mjs";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------------------------------------------------------------- pure
await t("radius: half the diagonal of the largest sprite; Splatter's 288 px until the texture is loaded", () => {
  assert.equal(splatRadius([]), 0);
  assert.ok(Math.abs(splatRadius([{ scale: 0.5, size: 0 }]) - (0.5 * SPLAT_PX * Math.SQRT2) / 2) < 1e-9);
  assert.ok(Math.abs(splatRadius([{ scale: 0.2, size: 100 }, { scale: -1, size: 50 }]) - (50 * Math.SQRT2) / 2) < 1e-9);
});
await t("bounds: the union of the splats' discs, null without one", () => {
  assert.equal(splatBounds([]), null);
  assert.equal(splatBounds([{ x: 0, y: 0, r: 0 }]), null);
  assert.deepEqual(splatBounds([{ x: 100, y: 100, r: 10 }, { x: 200, y: 150, r: 20 }]), { x: 90, y: 90, w: 130, h: 80 });
});
await t("core points: inside the core disc, symmetric, the centre alone for r = 0", () => {
  assert.deepEqual(corePoints(5, 6, 0), [5, 6]);
  const p = corePoints(100, 100, 100);
  assert.ok(p.length / 2 >= 30);
  for (let i = 0; i < p.length; i += 2) assert.ok(Math.hypot(p[i] - 100, p[i + 1] - 100) <= 55 + 1e-9);
});
const H = (cells, mw = 10, mh = 10) => { const mask = new Uint8Array(mw * mh); for (const [x, y, b] of cells) mask[y * mw + x] = b; return { mask, mw, mh, mpx: 10, ox: 0, oy: 0 }; };
await t("levels: the mask's level bits under each point, 0 outside or without a mask", () => {
  const h = H([[1, 1, 3 | (0 << 2)], [2, 1, 1 | (4 << 2)]]);
  assert.deepEqual([...levelsAt([15, 15, 25, 15, 35, 15, -5, 0, 500, 5], h)], [3, 1, 0, 0, 0]);
  assert.deepEqual([...levelsAt([15, 15], null)], [0]);
});
await t("buried: only ground that broke away AFTER the spill, at least BURY_SHARE of the core", () => {
  const z = new Uint8Array(10);
  const now = Uint8Array.from([3, 3, 3, 3, 0, 0, 0, 0, 0, 0]);
  assert.equal(buried(z, now), 4 / 10 >= BURY_SHARE);
  assert.equal(buried(z, Uint8Array.from([1, 1, 1, 1, 1, 1, 1, 1, 1, 1])), false, "cracks keep the blood");
  assert.equal(buried(Uint8Array.from([3, 3, 3, 3, 3, 3, 3, 3, 3, 3]), Uint8Array.from([3, 3, 3, 3, 3, 3, 3, 3, 3, 3])), false, "spilled into a crater: stays");
  assert.equal(buried(z, Uint8Array.from([2, 2, 2, 2, 2, 2, 2, 2, 2, 2])), true, "broken ground takes it");
  assert.equal(buried(z, new Uint8Array(3)), false, "mismatched sizes: never");
});
await t("floor: flying within the viewed level goes to its floor; the floor itself, below it, the Levels module and NaN stay", () => {
  assert.equal(floorOf(30, null), 0);
  assert.equal(floorOf(0, null), null);
  assert.equal(floorOf(-5, null), null);
  assert.equal(floorOf(NaN, null), null);
  assert.equal(floorOf(30, null, true), null);
  assert.equal(floorOf(25, { bottom: 20, top: 40 }), 20);
  assert.equal(floorOf(45, { bottom: 20, top: 40 }), null);
});

// ---------------------------------------------------------------- stubs
const hooks = {};
globalThis.Hooks = { on(k, fn) { (hooks[k] ??= []).push(fn); }, once() {}, callAll(k, ...a) { for (const f of hooks[k] ?? []) f(...a); } };
class Emitter {
  constructor() { this._ev = {}; }
  on(k, fn) { (this._ev[k] ??= []).push(fn); return this; }
  once(k, fn) { return this.on(k, fn); }
  emit(k, ...a) { for (const f of this._ev[k] ?? []) f(...a); }
}
class Container extends Emitter {
  constructor() { super(); this.children = []; this.parent = null; this.destroyed = false; this.filters = null; this.filterArea = null; this.x = 0; this.y = 0; this.visible = true; }
  addChild(c) { if (c.parent) c.parent.removeChild(c); c.parent = this; this.children.push(c); this.emit("childAdded", c, this, this.children.length - 1); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parent = null; return c; }
  destroy() { this.destroyed = true; this.emit("destroyed"); }
}
class Sprite extends Container { constructor(scale) { super(); this.scale = { x: scale, y: scale }; this.texture = { valid: true, orig: { width: 288, height: 288 } }; } }
class Rect { constructor() { this.x = 0; this.y = 0; this.width = 0; this.height = 0; } }
globalThis.PIXI = { Rectangle: Rect, Sprite, Container, Texture: { EMPTY: {}, WHITE: {} } };
const screen = { width: 1600, height: 900 };
const stage = { pivot: { x: 800, y: 450 }, scale: { x: 1 }, position: { x: 800, y: 450 } };
const primary = new Container();
globalThis.canvas = { ready: true, primary, app: { renderer: { screen } }, stage, dimensions: { size: 100, sceneRect: { x: 0, y: 0, width: 4000, height: 3000 } }, level: null };
globalThis.CONFIG = {};
let holes = null;
const mm = { active: true, api: { destruction: { depthLink: { v: 1, layers: () => null, bounds: () => null, entering: () => false, holes: () => holes } } } };
const mod = { api: {} };
globalThis.game = { modules: new Map([["moinen-maps", mm], ["moinens-map-parallax", mod]]) };

// Splatter's container manager, as BloodSplatter.js builds it
const manager = {
  containers: [],
  getContainer(e) { return this.containers.find((c) => c.elevation == e) ?? this.createContainer(e); },
  createContainer(e) { const c = new Container(); primary.addChild(c); c.elevation = e; this.containers.push(c); return c; }
};
const splat = (cont, x, y, scale = 0.5) => { const s = new Container(); s.x = x; s.y = y; s.addChild(new Sprite(scale)); s.addChild(new Sprite(scale * 0.8)); cont.addChild(s); return s; };

class Filt { constructor(depth, info, state, slope, detail, mode) { this.mode = mode; this.destroyed = false; } destroy() { this.destroyed = true; } }
const W = 400, Hh = 300, ground = 0.2, q = new Uint8Array(W * Hh).fill(hByte(ground, 0));
for (let y = 200; y < 240; y++) for (let x = 300; x < 340; x++) q[y * W + x] = hByte(0.6, 0);   // a building at scene (3000..3400, 2000..2400)
const v = { phase: "live", filter: {}, hold: false, tileLinked: true, d: { parallax: true, light: false, cap: 0.06 }, parLin: 1,
  info: { w: W, h: Hh, ground, lo: 0, hMin: ground, hMax: 0.6 }, blocks: blockMax(q, W, Hh), depthRev: 0, depthTex: {}, slopeTex: null };
let warmed = 0;
const host = { MODULE_ID: "moinens-map-parallax", frameState: () => ({}), tileFilterClass: () => Filt, warmTiles() { warmed++; }, mapRect: () => ({ x: 0, y: 0, w: 4000, h: 3000 }) };

const { createSplatter } = await import("../scripts/splatter.mjs");
const S = createSplatter(host);
assert.equal(typeof mod.api.splatter?.status, "function", "api.splatter is published");

await t("nothing of Splatter yet: sync does nothing", () => { S.sync(v); assert.equal(S.status().containers, 0); });

primary.BloodSplatter = { containerManager: manager };
const g0 = manager.getContainer(0);
await tick();
const flatSplat = splat(g0, 800, 450);
await tick();
await t("a splat on flat ground, parallax only: no filter (nothing would move)", () => {
  S.sync(v);
  const st = S.status();
  assert.equal(st.containers, 1); assert.equal(st.splats, 1); assert.equal(st.draped, 0); assert.equal(st.flat, 1);
  assert.equal(g0.filters, null);
});
await t("with the cursor light: the same splat is draped (its light), one map-detail filter over its screen rect", () => {
  v.d.light = true; S.sync(v);
  assert.equal(g0.filters?.length, 1); assert.equal(g0.filters[0].mode, "map");
  const a = S.status().areas[0];
  assert.ok(a.x <= 800 - 100 && a.x + a.w >= 800 + 100 && a.y <= 450 - 100, JSON.stringify(a));
  v.d.light = false;
});
const roof = splat(g0, 3200, 2200);
await tick();
await t("a splat on the building: draped with the parallax only; the bounds grow to hold it", () => {
  stage.pivot.x = 3000; stage.pivot.y = 2000; S.sync(v);
  assert.equal(g0.filters?.length, 1);
  assert.equal(S.status().draped, 1);
});
await t("view not live / held / A/B switch: the filter comes off; back on when live", () => {
  v.hold = true; S.sync(v); assert.equal(g0.filters, null);
  v.hold = false; S.sync(v); assert.equal(g0.filters?.length, 1);
  CONFIG.moinensMapParallax = { splatter: { drape: false } }; S.sync(v); assert.equal(g0.filters, null);
  CONFIG.moinensMapParallax = {}; S.sync(v); assert.equal(g0.filters?.length, 1);
});
await t("tiles' program not linked yet: warmed, nothing attached", () => {
  S.stop(); v.tileLinked = false; const w0 = warmed; S.sync(v); assert.equal(warmed, w0 + 1); assert.equal(g0.filters, null);
  v.tileLinked = true; S.sync(v); assert.equal(g0.filters?.length, 1);
});
await t("a new view: the old view's filter is destroyed and a new one made", () => {
  const f = g0.filters[0]; const v2 = { ...v }; S.sync(v2); assert.ok(f.destroyed); assert.ok(g0.filters?.[0] && g0.filters[0] !== f);
  S.stop(); assert.equal(g0.filters, null); S.sync(v);
});

await t("a flying token's blood goes to the floor's container", async () => {
  const air = manager.getContainer(30);
  await tick();
  const s = splat(air, 1000, 500);
  await tick();
  assert.equal(s.parent, g0); assert.equal(air.children.length, 0);
  assert.equal(S.status().moved, 1);
  CONFIG.moinensMapParallax = { splatter: { floor: false } };
  const s2 = splat(air, 1100, 500); await tick();
  assert.equal(s2.parent, air, "A/B: left where Splatter put it");
  CONFIG.moinensMapParallax = {};
  air.removeChild(s2);
});

await t("burial: ground blasted away under a splat hides it, undo brings it back; blood spilled into the crater stays", async () => {
  // the mask: 400 x 300 cells of 10 scene px; a crater (level 3, blast) over the flat splat at (800, 450)
  const mw = 400, mh = 300, mask = new Uint8Array(mw * mh);
  const paint = (cx, cy, rad, b) => { for (let y = cy - rad; y <= cy + rad; y++) for (let x = cx - rad; x <= cx + rad; x++) mask[y * mw + x] = b; };
  holes = { mask, mw, mh, mpx: 10, ox: 0, oy: 0, rev: 1, start: 0 };
  paint(80, 45, 12, 3);
  Hooks.callAll("moinenMapsDepthLink", "shown");
  assert.equal(flatSplat.visible, false, "buried");
  assert.equal(roof.visible, true, "elsewhere: untouched");
  const inCrater = splat(g0, 800, 450); await tick();
  Hooks.callAll("moinenMapsDepthLink", "shown");
  assert.equal(inCrater.visible, true, "spilled into the crater: stays");
  paint(80, 45, 12, 0);
  Hooks.callAll("moinenMapsDestruction", "gone");
  assert.equal(flatSplat.visible, true, "undone: back");
  paint(80, 45, 12, 1);
  Hooks.callAll("moinenMapsDepthLink", "shown");
  assert.equal(flatSplat.visible, true, "cracks keep it");
  paint(80, 45, 12, 3);
  CONFIG.moinensMapParallax = { splatter: { bury: false } };
  Hooks.callAll("moinenMapsDepthLink", "shown");
  assert.equal(flatSplat.visible, true, "A/B: never buried");
  CONFIG.moinensMapParallax = {};
  holes.start = performance.now() + 60000;
  Hooks.callAll("moinenMapsDepthLink", "shown");
  assert.equal(flatSplat.visible, true, "a crater whose entry has not started: not yet");
  holes.start = 0;
  Hooks.callAll("moinenMapsDepthLink", "shown");
  assert.equal(flatSplat.visible, false);
  assert.ok(S.status().buried >= 1);
});

await t("a destroyed container is forgotten and its filter destroyed", () => {
  S.sync(v); const f = g0.filters?.[0]; g0.destroy();
  assert.equal(S.status().containers, manager.containers.filter((c) => !c.destroyed).length);
  if (f) assert.ok(f.destroyed);
});

await t("a new scene (canvasReady): everything forgotten", () => {
  Hooks.callAll("canvasReady");
  assert.equal(S.status().containers, 0);
});

console.log(`test-splatter: ${n} passed`);
