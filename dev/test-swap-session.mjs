// node dev/test-swap-session.mjs — bughunt 8 (BH8M-1): another page's save of the edit layer drops this GM's paint session and
// hot swaps the depth (edits-live.mjs editsChanged). The Depth layer makes no session while swap bytes are queued
// (depth-layer.mjs ensureSession), and the one apply() it got came right then: the session (brush, "difference" preview) stayed
// gone until the next click, which was swallowed. apply() must come again once the queue is drained.
// Runs the REAL edits-live.mjs on stubbed Foundry / PIXI globals.
import assert from "node:assert/strict";

globalThis.Hooks = { once() {}, on() {}, off() {}, callAll() {} };
globalThis.PIXI = {
  Filter: class {}, Rectangle: class {}, Matrix: class {}, Program: { from: () => ({}) }, BaseTexture: class {}, Texture: class {},
  Resource: class {}, BufferResource: class {}
};
globalThis.game = { i18n: { localize: (k) => k }, modules: { get: () => null } };
globalThis.ui = { notifications: { warn() {} } };
globalThis.foundry = { utils: {}, applications: {} };
globalThis.canvas = { app: { renderer: { texture: { managedTextures: [] }, gl: null } } };

const { createEditsLive } = await import("../scripts/edits-live.mjs");

const MOD = "moinens-map-parallax";
const scene = { flags: { [MOD]: {} } };
const w = 4, h = 4;
const v = {
  scene, phase: "live", cacheKey: "k", mapKey: "m", editsRev: 1, canon: { w, h }, info: { w, h, hMin: 0, hMax: 1, lo: 0 },
  base: { resource: { data: new Uint8Array(w * h), done: false } }, paint: { unsaved: false, destroy() {} }
};
let sessions = 0;
// the Depth layer's apply(): a session only when there is none and no swap bytes wait (ensureSession)
const depth = { apply() { if (!v.paint && !v.swapQ?.length) { v.paint = { unsaved: false, destroy() {} }; sessions++; } } };
const live = createEditsLive({
  view: () => v, depth: () => depth, urlOf: (p) => p, refresh() { assert.fail("no reload"); }, uploadBytes: 1 << 20,
  runJob: async () => ({ rects: [{ rect: { x: 0, y: 0, w: 2, h: 2 }, q: new Uint8Array(4).fill(9), g: null, grect: null }], hMin: 0, hMax: 1, tiles: 1 })
});
live.editsChanged(scene);   // (the scene's entry is gone: every edit cleared elsewhere, rev 0)
await v.swapP;
assert.equal(v.swapQ.length, 1, "bytes queued");
live.swapStep(v);           // the next frame sends them
assert.equal(v.swapQ.length, 0);
assert.equal(v.base.resource.data[0], 9);
assert.equal(sessions, 1, "the paint session is back once the bytes are up");
console.log("test-swap-session: 1 ok");
