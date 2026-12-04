// node dev/test-tiltshift-state.mjs — scripts/tiltshift.mjs's switching on a fake canvas (no GPU): attach, fade, detach, and the
// switch-off that comes before the first frame of a switch-on (live 2026-12-04: preview("miniature") + preview("off") in one tick left
// the filter on with nothing to fade from; the per-frame mix threw inside the renderer's prerender and the canvas stopped drawing).
import assert from "node:assert/strict";
import { TRANS_MS } from "../scripts/tiltshift-core.mjs";

// ---------------------------------------------------------------- fakes: just what tiltshift.mjs touches
class Emitter {
  constructor() { this.l = new Map(); }
  on(e, f) { (this.l.get(e) ?? this.l.set(e, []).get(e)).push(f); }
  off(e, f) { const a = this.l.get(e) ?? []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); }
  emit(e) { for (const f of [...(this.l.get(e) ?? [])]) f(); }
  count(e) { return (this.l.get(e) ?? []).length; }
}
class Matrix { set() { return this; } }
class Filter { constructor(vs, fs, u) { this.uniforms = u; } }
globalThis.PIXI = { Filter, Matrix, Texture: { EMPTY: {} }, Program: { from: () => ({}) }, CLEAR_MODES: { CLEAR: 1 } };
const renderer = Object.assign(new Emitter(), { screen: { width: 1280, height: 800 } });   // (no gl: the warm-up answers "ready" at once)
const primary = { filters: [], destroyed: false };
let clock = 1000;
globalThis.performance = { now: () => clock };
const settings = { tiltShift: "off", tiltShiftOptOut: true, tiltShiftOff: false, quality: "full" };
globalThis.game = { user: { isGM: true }, settings: { get: (ns, k) => settings[k] }, i18n: { localize: (k) => k } };
globalThis.Hooks = { on() {} };
globalThis.canvas = {
  ready: true, scene: { flags: {} }, primary, app: { renderer }, stage: { worldTransform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } },
  mousePosition: { x: 0, y: 0 }, tokens: { controlled: [], placeables: [] }
};
const { createTiltShift } = await import("../scripts/tiltshift.mjs");
const ts = createTiltShift({
  MODULE_ID: "moinens-map-parallax", view: () => null, refresh() {}, background: () => null, frameState: () => null,
  heightAt: () => null, tokenHeight: () => null, tokenShift: () => null, rawFlag: () => null, depthWanted: () => false
});
const A = ts.api;
const ours = () => primary.filters.filter((f) => f.constructor?.name === "MapTiltShiftFilter").length;
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
/** n frames of `ms` each: the renderer's prerender, as PIXI emits it (a throw here would stop the real canvas) */
const frames = (n, ms = 16) => { for (let i = 0; i < n; i++) { clock += ms; renderer.emit("prerender"); } };

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

await t("on: linked in the background, then attached; frames run; off fades out and detaches", async () => {
  A.preview("miniature"); await flush();
  assert.equal(ours(), 1); assert.equal(renderer.count("prerender"), 1);
  frames(10);
  assert.ok(A.status().sigma > 0);
  A.preview("off");
  frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(ours(), 0); assert.equal(renderer.count("prerender"), 0); assert.equal(A.status().attached, false);
});

await t("on + off before the first frame (programs linked): removed at once, no throw in prerender, on again works", async () => {
  A.preview("miniature"); A.preview("off");
  assert.doesNotThrow(() => frames(3));
  assert.equal(ours(), 0); assert.equal(renderer.count("prerender"), 0);
  const s = A.status(); assert.equal(s.attached, false); assert.equal(s.off, false); assert.equal(s.preset, null);
  A.preview("cursor"); await flush(); frames(5);
  assert.equal(ours(), 1); assert.ok(A.status().sigma > 0);
  A.preview("off"); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(ours(), 0);
});

await t("many on / off / switches in one tick: never throws, ends in the last one asked", async () => {
  for (const seq of [["miniature", "off", "token"], ["gentle", "off"], ["cinematic", "token", "off"], ["off", "miniature"]]) {
    for (const id of seq) A.preview(id);
    await flush();
    assert.doesNotThrow(() => frames(Math.ceil(TRANS_MS / 16) + 2));
    const last = seq[seq.length - 1];
    assert.equal(ours(), last === "off" ? 0 : 1, seq.join(">"));
    assert.equal(A.status().preset, last === "off" ? null : last);
  }
  A.preview("off"); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(ours(), 0); assert.equal(renderer.count("prerender"), 0);
});

console.log(`test-tiltshift-state: ${n} ok`);
