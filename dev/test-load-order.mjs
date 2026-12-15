// node dev/test-load-order.mjs — bughunt 6 (BH6-MPX1): the depth worker keeps ONE depth (depth-io.mjs `cache`: the paint session's
// G / B, the hot swap's base, the painting's normal slopes). Loads run concurrently in the worker (its onmessage is async: a
// fetch / decode in flight does not hold the next job back). A superseded load (scene switch, a restart by a setting or the scene
// tab's preview) that finished AFTER the newer one put its depth in the cache: the live view's key then missed (paintPrep "miss":
// the GM could not paint; every hot swap "miss": a full reload) or, with the same key, the old depth's edits / normals were kept.
// Now the newest load STARTED owns the cache; an older one that finishes later returns its bytes but leaves the cache alone.
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import { handle, testHooks } from "../scripts/depth-io.mjs";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

const W = 16, H = 16;
// two 16-bit depth files (the bake's format: no canvas needed in node), a ramp and a bump
const ramp = new Uint16Array(W * H).map((_, i) => (i % W) * 4000);
const bump = new Uint16Array(W * H).map((_, i) => ((i % W) > 4 && (i % W) < 11 ? 50000 : 10000));
const files = new Map([
  ["http://x/a.png", (await handle("encodePng16", { b: ramp, w: W, h: H })).png],
  ["http://x/b.png", (await handle("encodePng16", { b: bump, w: W, h: H })).png]
]);
// fetch with a gate per url, taken by the first fetch of it: the test decides which answer comes first
const gates = new Map();
globalThis.fetch = async (url) => {
  const g = gates.get(url);
  gates.delete(url);
  if (g) await g.promise;
  const bytes = files.get(url);
  return { ok: !!bytes, status: bytes ? 200 : 404, arrayBuffer: async () => (bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) };
};
const gate = (url) => { let open; const promise = new Promise((r) => { open = r; }); gates.set(url, { promise }); return () => open(); };
const job = (url) => ({ url, mapW: W, mapH: H, w: W, h: H, align: null, ground: null, clean: false, png16: true, light: false, canon: { w: W, h: H } });

await t("a superseded load that finishes last does not take the kept depth from the newer one", async () => {
  testHooks.set(null);
  const openA = gate("http://x/a.png");
  const pA = handle("load", job("http://x/a.png"));     // the old view's load (its file is slow)
  const rB = await handle("load", job("http://x/b.png"));  // the new view's load, done first
  assert.equal(testHooks.get().key, rB.cacheKey);
  openA();
  const rA = await pA;                                   // the old one lands late
  assert.ok(rA.q?.length === W * H, "the old load still answers (its caller drops it)");
  assert.equal(testHooks.get().key, rB.cacheKey, "the kept depth is still the newest load's");
  assert.equal((await handle("paintPrep", { key: rB.cacheKey })).miss, undefined, "the live view can paint");
  assert.deepEqual(await handle("reedit", { key: rB.cacheKey, edits: null }).then((r) => !!r.miss), false, "a hot swap finds its depth");
});

await t("the same key: the newest load's depth (and its light) is kept, not an older one of the same file", async () => {
  testHooks.set(null);
  const openA = gate("http://x/a.png");
  const pOld = handle("load", { ...job("http://x/a.png"), light: true });   // a restart switched the light off meanwhile
  const rNew = await handle("load", job("http://x/a.png"));                 // (the gate holds only the first fetch)
  openA();
  await pOld;
  assert.equal(testHooks.get().key, rNew.cacheKey);
  assert.equal(testHooks.get().light, false, "the newest load's kept depth");
});

await t("one load at a time: it is kept as before", async () => {
  testHooks.set(null);
  const r = await handle("load", job("http://x/b.png"));
  assert.equal(testHooks.get().key, r.cacheKey);
  assert.equal(testHooks.get().G16.length, W * H);
});

console.log(`test-load-order: ${n} ok`);
