// node dev/test-save-flush.mjs — bughunt 7 (BH7-MPX1): edits painted while a save is still uploading were lost when the view
// went away (scene change, reload of the depth): flush() -> save() only flagged "save again" and handed back the running save,
// destroy() then dropped that repeat. save() must resolve only once the later edits are written too, dead session or not
// (unbake / bake await it before they rewrite the same flag).
// BH7-MPX2: a change made while the bake encodes and uploads (seconds on a big map) was not in the baked file, and the bake's
// update then deleted the edit layer that held it (or the reload saved the whole layer again over the baked depth: applied
// twice). The session takes no change while it bakes.
// Runs the REAL depth-paint.mjs createSession on stubbed Foundry globals; the upload is held open by the test.
import assert from "node:assert/strict";

const MOD = "moinens-map-parallax";
const handle = {
  page: { id: "pg1" },
  role: { has: () => true, define() {}, duty: () => ({ stop() {} }), isMineNow: () => true, isMine: async () => true },
  docWrite: { diff: (prefix, cur, next) => ({ [prefix]: next }), options: () => ({}) },
  lease: () => null
};
globalThis.MoinenSync = { copies: [], handles: new Map([[MOD, handle]]), page: null, io: null, build: null };

const uploads = [];   // {release()} per started upload
globalThis.foundry = {
  applications: { apps: { FilePicker: { implementation: {
    createDirectory: async () => {},
    upload: (src, dir, file) => new Promise((res) => uploads.push({ release: () => res({ status: "success", path: `${dir}/${file.name}` }) }))
  } } } },
  utils: { deepClone: (o) => structuredClone(o) }
};
globalThis.game = { socket: {}, user: { id: "gm1", isGM: true }, world: { id: "w" }, i18n: { localize: (k) => k, format: (k) => k } };
globalThis.ui = { notifications: { warn() {}, info() {}, error(m) { throw new Error(m); } } };

const { initSync } = await import("../scripts/sync/lib.mjs");
initSync(MOD);
const { createSession } = await import("../scripts/depth-paint.mjs");
const { TILE_N, BIAS } = await import("../scripts/depth-edit-core.mjs");

const w = 128, h = 128;
const writes = [];   // every entry written to the scene flag
const scene = {
  id: "A", flags: { [MOD]: { edits: {} } },
  async update(changes) {
    for (const [k, v] of Object.entries(changes)) {
      if (!k.startsWith(`flags.${MOD}.edits.`)) continue;
      this.flags[MOD].edits[k.split(".").pop()] = v;
      writes.push(v);
    }
  }
};
const v = { scene, mapKey: "m1", cacheKey: "c", phase: "live", depth: { path: "d.webp" }, info: { w, h, hMin: 0, hMax: 1 } };
const q = new Uint8Array(w * h).fill(128);
const hist = new Uint32Array(256); hist[128] = w * h;
const tile = (i) => ({ i, v: new Uint16Array(TILE_N).fill(BIAS + 100), w: new Uint8Array(TILE_N) });
let versionTiles = [];
let encodeBake = null;   // releases the bake's encode job
const encoded = [];   // tile numbers of each save
const host = {
  MODULE_ID: MOD, view: () => v, urlOf: (p) => p, writeBase() {}, writeSlope() {}, baseQ: () => q,
  async runJob(kind, job) {
    if (kind === "paintPrep") return { w, h, G: new Uint16Array(w * h).fill(32768), B: new Uint16Array(w * h).fill(32768), hist, ground: 0.5, tiles: [] };
    if (kind === "readEdits") return { w, h, tiles: versionTiles };
    if (kind === "encodePng16") return new Promise((res) => { encodeBake = () => res({ png: new Uint8Array([1]) }); });
    if (kind === "encodeEdits") { encoded.push(job.tiles.map((t) => t.i).sort()); return { png: new Uint8Array([1]) }; }
    throw new Error(kind);
  }
};
const tick = () => new Promise((r) => setTimeout(r, 5));

const s = createSession(host, v, { brush: () => ({ autosave: false }), changed() {}, setBrush() {} });
await tick();
assert.equal(s.phase, "ready");

// first change: applied by sync(), which starts its save; the upload stays open
versionTiles = [tile(0)];
assert.equal(await s.restore({ path: "v1.png", rev: 1 }), true);
s.sync();
await tick();
assert.equal(uploads.length, 1, "the first save is uploading");

// a second change while that upload runs, then the view goes (scene change)
versionTiles = [tile(0), tile(1)];
assert.equal(await s.restore({ path: "v2.png", rev: 2 }), true);
s.sync();
let done = false;
const p = s.flush().then((ok) => { done = true; return ok; });

uploads[0].release();
await tick();
assert.equal(uploads.length, 2, "the later edits are saved after the running save, though the session is gone");
assert.equal(done, false, "flush() resolves only once the later edits are written");
uploads[1].release();
assert.equal(await p, true);
assert.deepEqual(encoded, [[0], [0, 1]]);
assert.equal(writes.length, 2);
assert.equal(s.unsaved, false);

// ---------------------------------------------------------------- BH7-MPX2: no change while baking
const s2 = createSession(host, v, { brush: () => ({ autosave: false }), changed() {}, setBrush() {} });
await tick();
versionTiles = [tile(0)];
assert.equal(await s2.restore({ path: "v1.png", rev: 1 }), true);
s2.sync();
await tick();
uploads.at(-1).release();
await tick();
const baked = s2.bake();
await tick();
assert.equal(typeof encodeBake, "function", "the bake is encoding");
versionTiles = [tile(1)];
assert.equal(await s2.restore({ path: "v2.png", rev: 2 }), false, "restore while baking");
assert.equal(s2.clearAll(), false, "clear all while baking");
assert.equal(s2.undo(), false, "undo while baking");
assert.equal(s2.unsaved, false, "nothing to save on top of the baked depth");
encodeBake();
await tick();
uploads.at(-1).release();
assert.equal(await baked, true);
assert.equal(s2.undo(), true, "after the bake the session takes changes again");

console.log("test-save-flush: ok");
