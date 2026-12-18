// node dev/test-dialog-swap.mjs — bughunt 9 (BH9-MPX1): a hot swap of the edit layer (another page saved) while "Clear all",
// "Bake" or the versions dialog is up drops the paint session; the answer went to the dead one (the click was lost, a bake
// wrote the depth without the other page's edits, a restore took the version next to the picked one).
// Runs the REAL depth-layer.mjs on stubbed Foundry globals.
import assert from "node:assert/strict";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

const MOD = "moinens-map-parallax";
// ---------------------------------------------------------------- the fake moinen-sync handle (index.mjs takes a pre-built one)
const leases = new Map();   // scene id -> fake lease
function fakeLease(sceneId) {
  const l = {
    sceneId, rec: null, claims: 0, releases: 0,
    current() { return { rec: this.rec, live: !!this.rec }; },
    async claim() { this.claims++; this.rec = { page: "pg1", user: "gm1" }; return true; },
    async renew() { return !!this.rec; },
    async release() { this.releases++; const had = !!this.rec; this.rec = null; return had; }
  };
  return l;
}
const handle = {
  page: { id: "pg1" },
  role: { has: () => true, define() {}, duty: () => ({ stop() {} }), isMineNow: () => true, isMine: async () => true },
  docWrite: { diff: () => ({}), options: () => ({}) },
  lease: (doc) => { let l = leases.get(doc.id); if (!l) leases.set(doc.id, (l = fakeLease(doc.id))); return l; }
};
globalThis.MoinenSync = { copies: [], handles: new Map([[MOD, handle]]), page: null, io: null, build: null };

// ---------------------------------------------------------------- Foundry stubs (only what depth-layer touches here)
const settings = {};
globalThis.game = {
  socket: {}, user: { id: "gm1", isGM: true }, users: { get: () => ({ name: "GM" }), contents: [] },
  settings: { register() {}, get: (ns, k) => { if (k in settings) return settings[k]; throw new Error("unset"); }, set: async (ns, k, v) => { settings[k] = v; } },
  keybindings: { register() {}, bindings: new Map() }, i18n: { localize: (k) => k, format: (k) => k }, world: { id: "w" }
};
globalThis.foundry = {
  utils: { mergeObject: (a, b) => ({ ...a, ...b }) },
  canvas: { layers: { InteractionLayer: class { static get layerOptions() { return {}; } } } },
  applications: {}
};
globalThis.CONFIG = { Canvas: { layers: {} } };
globalThis.ui = { notifications: { warn() {}, info() {} }, controls: null };
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.requestAnimationFrame = () => 1;
const sceneA = { id: "A", flags: {} }, sceneB = { id: "B", flags: {} };
globalThis.canvas = { ready: true, scene: sceneA };

const { initSync } = await import("../scripts/sync/lib.mjs");
initSync(MOD);
const { registerDepthLayer, LAYER } = await import("../scripts/depth-layer.mjs");

const calls = [];
const session = (name) => ({
  name, draft: null, phase: "ready", stroking: false, save: async () => true, up() {}, cancel() {}, wantDiff() {}, status: () => ({}),
  clearAll: () => { calls.push(`${name} clear`); return true; }, bake: () => { calls.push(`${name} bake`); return true; },
  restore: (v) => { calls.push(`${name} restore ${v.rev}`); return true; }
});
const view = { phase: "live", scene: sceneA, mapKey: "m", paint: null, preview: { set() {}, destroy() {}, status: () => ({}) }, d: {}, cacheKey: "k" };
const host = { view: () => view, refresh() {}, hideDamage() {}, depthNeed: () => false, hasDamage: () => false };
const warn = console.warn; console.warn = () => {};
const ctl = registerDepthLayer(MOD, host);
const Layer = CONFIG.Canvas.layers[LAYER].layerClass, layer = new Layer();
layer._activate();

let meanwhile = () => {};
foundry.applications.api = { DialogV2: {
  confirm: async () => { meanwhile(); return true; },
  wait: async () => { meanwhile(); return "1"; }
} };
const swap = () => { view.paint = session("new"); };

for (const [name, run] of [["clear", () => ctl.clearAll()], ["bake", () => ctl.bake()]]) {
  await t(`${name}: the session swapped in during the question acts`, async () => {
    canvas.scene = view.scene = sceneA; view.paint = session("old"); calls.length = 0; meanwhile = swap;
    await run();
    assert.deepEqual(calls, [`new ${name}`]);
  });
  await t(`${name}: another scene during the question: nothing happens`, async () => {
    canvas.scene = view.scene = sceneA; view.paint = session("old"); calls.length = 0;
    meanwhile = () => { canvas.scene = view.scene = sceneB; view.paint = session("new"); };
    assert.equal(await run(), false);
    assert.deepEqual(calls, []);
  });
}
await t("versions: a save meanwhile does not move the picked version", async () => {
  canvas.scene = view.scene = sceneA; view.paint = session("old"); calls.length = 0;
  const entry = (rev, history) => ({ path: `v${rev}.png`, rev, at: rev, by: "gm1", slot: 0, w: 4, h: 4, history });
  const h = (rev) => ({ path: `v${rev}.png`, rev, at: rev, by: "gm1" });
  sceneA.flags = { [MOD]: { edits: { m: entry(20, [h(10)]) } } };
  meanwhile = () => { sceneA.flags = { [MOD]: { edits: { m: entry(30, [h(20), h(10)]) } } }; swap(); };
  await ctl.versionsDialog();
  assert.deepEqual(calls, ["new restore 10"]);
});

await t("versions: a picked version that fell out of the history does nothing", async () => {
  view.paint = session("old"); calls.length = 0;
  sceneA.flags = { [MOD]: { edits: { m: { path: "a.png", rev: 20, slot: 0, w: 4, h: 4, history: [{ path: "b.png", rev: 10 }] } } } };
  meanwhile = () => { sceneA.flags = { [MOD]: { edits: { m: { path: "c.png", rev: 90, slot: 0, w: 4, h: 4, history: [{ path: "d.png", rev: 80 }] } } } }; swap(); };
  await ctl.versionsDialog();
  assert.deepEqual(calls, []);
});

console.warn = warn;
console.log(`test-dialog-swap: ${n} ok`);
process.exit(0);
