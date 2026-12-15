// node dev/test-lock-leave.mjs — bughunt 6 (BH6-MPX2): leaving the Depth layer saves the edits first and lets the painters' lock
// go after that save (depth-layer.mjs setLayer(false) -> release). release() looked the lease up only THEN, on canvas.scene: a
// scene change leaves the layer (Canvas#tearDown deactivates every layer) while the save of the old scene's edits is still
// uploading, so the late release hit the NEW scene's lease (not ours: nothing, or worse a lock this page had claimed there
// meanwhile) and the old scene stayed "locked by <GM>" for every other painter for LOCK_STALE_MS (90 s).
// Runs the REAL depth-layer.mjs on stubbed Foundry globals; the moinen-sync handle (sync/lib.mjs leaseOf) is a fake with one
// recording lease per scene.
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

// one live view with a paint session whose save the test holds open
let saveDone = null;
const session = {
  draft: null, phase: "ready", stroking: false,
  save: () => new Promise((r) => { saveDone = r; }), up() {}, cancel() {}, wantDiff() {}, status: () => ({})
};
const view = { phase: "live", paint: session, preview: { set() {}, destroy() {}, status: () => ({}) }, d: {}, cacheKey: "k" };
const host = { view: () => view, refresh() {}, hideDamage() {}, depthNeed: () => false, hasDamage: () => false };
// (the bar is a DOM thing; its import failing is caught and only warned)
const warn = console.warn; console.warn = () => {};
const ctl = registerDepthLayer(MOD, host);
const Layer = CONFIG.Canvas.layers[LAYER].layerClass, layer = new Layer();
const settle = () => new Promise((r) => setImmediate(r));

await t("a scene change while the leave's save uploads: the OLD scene's lock is released, the new scene's is not touched", async () => {
  layer._activate();
  assert.equal(ctl.mayPaint(), true);            // the first edit claims scene A's lock
  await settle();
  const A = leases.get("A");
  assert.equal(A.claims, 1);
  assert.equal(ctl.lockInfo().state, "mine");
  layer._deactivate();                           // Canvas#tearDown: the layer goes, the save of A's edits starts
  canvas.scene = sceneB;                         // ... and the board moves on to scene B before the upload is done
  saveDone(true);
  await settle(); await settle();
  const B = leases.get("B");
  assert.equal(A.releases, 1, "scene A's lock is let go");
  assert.equal(A.rec, null);
  assert.equal(B?.releases ?? 0, 0, "scene B's lease is not touched");
});

await t("a lock claimed on the new scene before the old save lands stays held (and kept fresh)", async () => {
  // (sync/lib.mjs keeps one handle per scene: the counts go on from the first test)
  canvas.scene = sceneA;
  layer._activate();
  ctl.mayPaint();
  await settle();
  const A = leases.get("A"), a0 = A.releases;
  layer._deactivate();
  canvas.scene = sceneB;
  layer._activate();                             // the GM paints on scene B at once
  ctl.mayPaint();
  await settle();
  const B = leases.get("B"), b0 = B.releases;
  assert.equal(B.claims, 1);
  saveDone(true);                                // scene A's save lands now
  await settle(); await settle();
  assert.equal(A.releases - a0, 1, "scene A's lock is let go");
  assert.equal(B.releases - b0, 0, "scene B's lock (this page's, just claimed) is kept");
  assert.equal(ctl.lockInfo().state, "mine");
  layer._deactivate();
  saveDone(true);
  await settle(); await settle();
  assert.equal(B.releases - b0, 1, "and let go when this layer is left");
});

await t("back on the same scene's layer and painting before the leave's save is in: the lock is kept, not released under the GM", async () => {
  canvas.scene = sceneA;
  layer._activate();
  ctl.mayPaint();
  await settle();
  const A = leases.get("A"), a0 = A.releases;
  layer._deactivate();
  layer._activate();
  ctl.mayPaint();                                // (still "mine" on the server: no new claim needed)
  await settle();
  saveDone(true);
  await settle(); await settle();
  assert.equal(A.releases - a0, 0, "kept while this page paints");
  assert.equal(ctl.lockInfo().state, "mine");
  layer._deactivate();
  saveDone(true);
  await settle(); await settle();
  assert.equal(A.releases - a0, 1, "let go when the layer is left for good");
});

console.warn = warn;
console.log(`test-lock-leave: ${n} ok`);
process.exit(0);   // (the layer's 600 ms settings save timer)
