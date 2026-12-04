// node dev/test-depth-readers.mjs — who keeps a depth-only view (main.mjs start / depthNeed): the GM's depth preview
// (depth-layer.mjs), the tilt-shift (tiltshift.mjs) and Foundry's lights in relief (scene-lights.mjs) all read the depth on a scene
// whose parallax and cursor light are off. Before 2026-12-04 each reader decided on its own when to give the view back, and the
// depth preview's check knew only the tilt-shift: a depth-only view loaded for the lamps went live -> depth.viewLive -> apply()
// -> "nobody wants it" -> refresh -> start loaded it again for the lamps -> live -> ... (a depth restart loop on every seat with
// the parallax off and the lamps on; the reporter's workaround was the scene's `enabled` on). One decision now (core.mjs
// depthOnlyMove + main.mjs depthReaders): a view that serves its readers is never restarted, a depth already loaded is reused.
// Runs the REAL main.mjs on stubbed Foundry globals (as test-ready-drape.mjs) with a fake depth worker that counts loads.
import assert from "node:assert/strict";
import { depthOnlyMove, PREVIEW_ONLY_WHY } from "../scripts/core.mjs";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

// ---------------------------------------------------------------- the pure decision: every combination is a fixed point
await t("depthOnlyMove: start / stop / keep, and what start() makes is never moved again", () => {
  const whys = ["", ...PREVIEW_ONLY_WHY, "noBackground", "video"];
  for (const why of whys) {
    for (const readers of [false, true]) {
      const d = { on: !why, why, depthOnly: false };
      const mv = depthOnlyMove(d, readers);
      assert.equal(mv, !d.on && PREVIEW_ONLY_WHY.has(why) && readers ? "start" : null, `${why} ${readers}`);
      // start() turns "start" into a depth-only view: that one stays while a reader stays, and goes once none does
      if (mv === "start") {
        const v = { on: true, why: "", depthOnly: true };
        assert.equal(depthOnlyMove(v, true), null);
        assert.equal(depthOnlyMove(v, false), "stop");
      }
    }
  }
  assert.equal(depthOnlyMove(null, true), null);
});

// ---------------------------------------------------------------- stubs (just what main.mjs and its parts touch here)
const hooks = new Map();
const add = (once) => (name, fn) => { (hooks.get(name) ?? hooks.set(name, []).get(name)).push({ fn, once }); };
let hookId = 0;
globalThis.Hooks = {
  on: (name, fn) => { add(false)(name, fn); return (fn.__id = ++hookId); }, once: add(true),
  off: (name, id) => { hooks.set(name, (hooks.get(name) ?? []).filter((h) => h.fn.__id !== id)); },
  callAll(name, ...args) { const l = hooks.get(name) ?? []; hooks.set(name, l.filter((h) => !h.once)); for (const h of l) h.fn(...args); }
};
class Rect { constructor() { this.x = 0; this.y = 0; this.width = 0; this.height = 0; } }
class Resource { constructor(w, h) { this.width = w; this.height = h; } }
class BaseTexture { constructor(res) { this.resource = res; } update() {} destroy() { this.destroyed = true; } }
class Texture { constructor(base) { this.baseTexture = base; } }
Texture.EMPTY = {}; Texture.WHITE = {};
const K = new Proxy({}, { get: (o, k) => k });
class Filter { constructor(vs, fs, u) { this.uniforms = u ?? {}; } destroy() {} }
class Geometry { addAttribute() { return this; } addIndex() { return this; } }
class Mesh { constructor(g, shader) { this.shader = shader; this.state = {}; this.parent = null; } }
globalThis.PIXI = {
  Rectangle: Rect, Matrix: class { set() { return this; } copyFrom() { return this; } }, Texture, BaseTexture, Resource, UPDATE_PRIORITY: { LOW: -25 },
  Filter, Geometry, Mesh, Shader: { from: (v, f, u) => ({ uniforms: u }) }, BLEND_MODES: { MULTIPLY: 2 }, CLEAR_MODES: { CLEAR: 1 },
  FORMATS: K, TYPES: K, SCALE_MODES: K, MIPMAP_MODES: K, WRAP_MODES: K, ALPHA_MODES: K,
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
const MOD = "moinens-map-parallax";
const scene = { id: "s1", name: "S", flags: { [MOD]: { enabled: false, depth: "d.png" } }, background: { src: "map.webp" } };
// (the strips "upload" at once: a bind sends every row)
const renderer = { gl: null, on() {}, off() {}, texture: { bind: (b) => { b.resource.rows = b.resource.height; } }, screen: { width: 800, height: 600 } };
globalThis.canvas = {
  ready: true, scene, primary: { background: mesh, filters: [] }, tiles: { placeables: [] },
  app: { ticker, renderer, view: {} }, stage: { scale: { x: 1 } }, dimensions: { size: 100 }
};
const self = { active: true };
const AG = new URL("../../moinens-ai-gen/scripts/", import.meta.url);
// the depth worker: answers every load at once and counts them (a load = the depth fetched, decoded and uploaded again)
const jobs = [];
const workerClient = () => ({
  worker: () => ({}),
  call: async ({ kind, job }) => {
    jobs.push(kind);
    if (kind === "align") return { score: 0.5, base: 0.5, sx: 1, sy: 1, tx: 0, ty: 0, mapW: 100, mapH: 100 };   // (a GM's first look)
    if (kind !== "load") throw new Error(`unexpected job ${kind}`);
    return { w: 4, h: 4, q: new Uint8Array(16), g: job.light ? new Uint8Array(32) : null, ground: 0.5, hMin: 0, hMax: 1, cacheKey: "k", ms: 1 };
  }
});
const realImg = await import(new URL("img/img-lib.mjs", AG));
const libs = {
  parallax: Object.freeze({ ...(await import(new URL("parallax/parallax-march.mjs", AG))), ...(await import(new URL("parallax/gl-warm.mjs", AG))) }),
  img: { ...realImg, workerClient }
};
const aiApi = {
  parallaxLib: { version: 2, load: async () => libs.parallax },
  imgLib: { version: 1, url: realImg.IMG_LIB_URL ?? "img.mjs", load: async () => libs.img },
  depthMaps: { lookup: async () => null }
};
const ai = { active: true, version: "0.1.12", api: aiApi };
// settings: what a test sets, else "unregistered" (every getter falls back to its default)
const store = {}, onChange = {};
/** A setting changed as Foundry does it: the value, then the setting's own onChange (lamps.read + updateLook, tilt.update, ...). */
const setSetting = (k, v) => { store[k] = v; onChange[k]?.(v); };
globalThis.game = {
  user: { isGM: false, id: "p1" }, users: [], ready: true,
  modules: new Map([["moinen-maps", { active: false }], [MOD, self], ["moinens-ai-gen", ai]]),
  settings: { get(ns, k) { if (k in store) return store[k]; throw new Error("unregistered"); }, register(ns, k, cfg) { if (cfg?.onChange) onChange[k] = cfg.onChange; }, storage: { get: () => null } },
  keybindings: { register() {} }, i18n: { localize: (k) => k, format: (k) => k }
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { href: "http://localhost/" } };
globalThis.CONFIG = { Canvas: { layers: {} } };

await import("../scripts/main.mjs");
Hooks.callAll("init");
const api = self.api;
const tick = () => new Promise((r) => setImmediate(r));   // (setTimeout 0 is ~15 ms on Windows)
/** `frames` frames of the canvas ticker, the promises in between (the fake worker answers in a microtask). */
async function run(frames = 60) {
  for (let i = 0; i < frames; i++) { for (const f of [...ticker.listeners]) f(); await tick(); }
}
const loads = () => jobs.filter((k) => k === "load").length;
/** A scene (re)load: canvasTearDown + canvasReady, then the frames to live and well past it. */
async function sceneLoad(frames = 120) {
  Hooks.callAll("canvasTearDown", canvas);
  jobs.length = 0;
  Hooks.callAll("canvasReady", canvas);
  await run(frames);
}
const flagSet = (patch) => {
  const f = scene.flags[MOD] = { ...scene.flags[MOD], ...patch };
  for (const k of Object.keys(f)) if (f[k] === undefined) delete f[k];
  Hooks.callAll("updateScene", scene, { flags: { [MOD]: patch } });
};

// ---------------------------------------------------------------- the reported loop: parallax off, the lamps on
for (const isGM of [false, true]) {
  const who = isGM ? "GM" : "player";
  await t(`${who}: parallax off + lamps on -> one depth-only view, loaded once, stays (no restart loop)`, async () => {
    game.user.isGM = isGM;
    for (const k of Object.keys(store)) delete store[k];
    scene.flags[MOD] = { enabled: false, depth: "d.png" };
    await sceneLoad(200);
    const s = api.status();
    assert.equal(s.phase, "live", `live (${s.status})`);
    assert.equal(s.decision.depthOnly, true);
    assert.equal(loads(), 1, `the depth loaded once, not ${loads()} times`);
    assert.ok(s.sceneLights.on);
  });
}

// ---------------------------------------------------------------- every combination: one load at most, then stable
const combos = [];
for (const parallax of [false, true]) for (const light of [false, true]) for (const lamps of ["world", "off"]) for (const lampsOff of [false, true])
  for (const tilt of ["off", "miniature"]) for (const isGM of [false, true]) combos.push({ parallax, light, lamps, lampsOff, tilt, isGM });
await t(`all ${combos.length} combinations (parallax, cursor light, scene lamps, lamps "off for me", tilt-shift, GM / player): at most one load, no restart`, async () => {
  for (const c of combos) {
    const tag = JSON.stringify(c);
    game.user.isGM = c.isGM;
    for (const k of Object.keys(store)) delete store[k];
    store.sceneLightsOff = c.lampsOff; store.tiltShift = c.tilt; store.tiltShiftOff = false;
    scene.flags[MOD] = { enabled: c.parallax, light: c.light, lamps: c.lamps, depth: "d.png" };
    await sceneLoad(150);
    const s = api.status();
    const readers = (c.lamps !== "off" && !c.lampsOff) || c.tilt !== "off";
    const shown = c.parallax || c.light;
    if (shown || readers) {
      assert.equal(s.phase, "live", `${tag}: live (${s.status})`);
      assert.equal(!!s.decision.depthOnly, !shown, `${tag}: depth-only`);
      assert.equal(loads(), 1, `${tag}: loaded ${loads()} times`);
    } else {
      assert.equal(s.phase, "off", `${tag}: off`);
      assert.equal(loads(), 0, `${tag}: nothing loaded`);
    }
  }
});

// ---------------------------------------------------------------- readers coming and going on a live depth-only view
await t("a reader leaving while another stays never reloads; the last one leaving gives the view back once", async () => {
  game.user.isGM = false;
  for (const k of Object.keys(store)) delete store[k];
  store.tiltShift = "miniature"; store.tiltShiftOff = false; store.sceneLightsOff = false;
  scene.flags[MOD] = { enabled: false, depth: "d.png" };
  await sceneLoad(150);
  assert.equal(api.status().decision.depthOnly, true);
  assert.equal(loads(), 1);
  // the tilt-shift goes (the lamps still read it): kept, not reloaded
  setSetting("tiltShift", "off");
  await run(100);
  assert.equal(api.status().phase, "live"); assert.equal(loads(), 1, "kept for the lamps");
  // the lamps go on this client ("off for me"): nobody reads it -> stopped once, nothing loaded again
  setSetting("sceneLightsOff", true);
  await run(100);
  assert.equal(api.status().phase, "off"); assert.equal(loads(), 1, "given back, not reloaded");
  // back on: one load
  setSetting("sceneLightsOff", false);
  await run(150);
  assert.equal(api.status().phase, "live"); assert.equal(loads(), 2);
  // the tilt-shift comes back and goes again while the lamps read it: the loaded depth is reused both times
  setSetting("tiltShift", "miniature"); await run(100);
  setSetting("tiltShift", "off"); await run(100);
  assert.equal(api.status().phase, "live"); assert.equal(loads(), 2, "reused");
  // the scene's lamps off by its flag (updateScene -> updateLook): given back once
  flagSet({ lamps: "off" });
  await run(100);
  assert.equal(api.status().phase, "off"); assert.equal(loads(), 2);
  // on again by the flag, then the parallax switched on: one load each (the full view needs its program), then stable
  flagSet({ lamps: "world" });
  await run(150);
  assert.equal(loads(), 3);
  flagSet({ enabled: true });
  await run(150);
  assert.equal(api.status().decision.depthOnly ?? false, false); assert.equal(loads(), 4);
  await run(200);
  assert.equal(loads(), 4, "stable");
});

console.log(`test-depth-readers: ${n} ok`);
