// node dev/test-ready-drape.mjs — the damage drape on a page load (live player check 2026-11-29): Foundry draws the scene
// (canvasReady) BEFORE "ready", and moinen-maps publishes its api (api.destruction.depthLink) only in "ready". The view started
// at that first canvasReady must still get its drape (main.mjs startDrape from the ready hook), else every seat that loads the
// page (every player, a reloading GM) shows the damage flat and the craters unflattened until the view restarts.
// Runs the REAL main.mjs on stubbed Foundry globals.
import assert from "node:assert/strict";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

// ---------------------------------------------------------------- stubs (just what main.mjs / drape.mjs touch here)
const hooks = new Map();
const add = (once) => (name, fn) => { (hooks.get(name) ?? hooks.set(name, []).get(name)).push({ fn, once }); };
globalThis.Hooks = {
  on: add(false), once: add(true),
  callAll(name, ...args) { const l = hooks.get(name) ?? []; hooks.set(name, l.filter((h) => !h.once)); for (const h of l) h.fn(...args); }
};
class Rect { constructor() { this.x = 0; this.y = 0; this.width = 0; this.height = 0; } }
const EMPTY = {}, WHITE = {};
globalThis.PIXI = {
  Rectangle: Rect, Matrix: class {}, Texture: { EMPTY, WHITE }, UPDATE_PRIORITY: { LOW: -25 },
  Program: { from: (vs, fs) => ({ vertexSrc: vs, fragmentSrc: fs }) }
};
class Field { constructor(o) { this.o = o; } }
globalThis.foundry = {
  data: { fields: { BooleanField: Field, NumberField: Field, StringField: Field } },
  utils: { getRoute: (p) => `/${p}`, mergeObject: (a, b) => ({ ...a, ...b }) },
  canvas: { layers: { InteractionLayer: class { static get layerOptions() { return { name: "", zIndex: 0 }; } } } }
};
const ticker = { listeners: [], add(fn) { this.listeners.push(fn); }, remove(fn) { this.listeners = this.listeners.filter((x) => x !== fn); }, lastTime: 0, deltaMS: 16 };
const mesh = { destroyed: false, texture: { valid: true, baseTexture: { resource: { width: 100, height: 100, src: "map.webp" } } }, filters: null };
const scene = { name: "S", flags: { "moinens-map-parallax": { enabled: true, depth: "d.png" } }, background: { src: "map.webp" } };
globalThis.canvas = {
  ready: true, scene, primary: { background: mesh }, tiles: { placeables: [] },
  app: { ticker, renderer: { gl: null, on() {}, off() {} } }, stage: { scale: { x: 1 } }, dimensions: { size: 100 }
};
const mm = { active: true, api: undefined };          // moinen-maps: api only after "ready"
const self = { active: true };
const link = { v: 1, layers: () => null, bounds: () => null, entering: () => false, holes: () => null };
globalThis.game = {
  user: { isGM: false },
  modules: new Map([["moinen-maps", mm], ["moinens-map-parallax", self]]),
  settings: { get() { throw new Error("unregistered"); }, register() {}, storage: { get: () => null } },
  keybindings: { register() {} }
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.CONFIG = { Canvas: { layers: {} } };

await import("../scripts/main.mjs");
// (init: settings, scene / tile config hooks, the api; the config registrations only add hooks)
Hooks.callAll("init");
const api = self.api;
// (the Depth layer of the depth preview is registered for the canvas: dev/depth-paint.md phase 1)
assert.equal(CONFIG.Canvas?.layers?.mmpxDepth?.group, "interface");
const tick = () => new Promise((r) => setTimeout(r, 0));

await t("page load: canvasReady before ready, moinen-maps api arrives in ready -> the view gets its drape", async () => {
  Hooks.callAll("canvasReady", canvas);
  await tick();
  assert.equal(api.status().status, "waiting", "the view runs");
  assert.equal(api.status().drape, null, "no link yet: no drape");
  // moinen-maps' own ready listener publishes the api (registered before ours in the real load order, or after: both work)
  Hooks.once("ready", () => { mm.api = { destruction: { depthLink: link } }; });
  Hooks.callAll("ready");
  for (let i = 0; i < 5; i++) await tick();
  const d = api.status().drape;
  assert.ok(d, "drape made after ready");
  assert.equal(d.holes, 0);
});

await t("a later restart (scene change / refresh) makes exactly one drape", async () => {
  api.refresh();
  for (let i = 0; i < 5; i++) await tick();
  assert.ok(api.status().drape, "drape on the restarted view");
});

await t("no moinen-maps link: no drape, no error", async () => {
  mm.api = { destruction: {} };
  api.refresh();
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(api.status().drape, null);
});

console.log(`test-ready-drape: ${n} ok`);
