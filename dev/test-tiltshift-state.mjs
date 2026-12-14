// node dev/test-tiltshift-state.mjs — scripts/tiltshift.mjs's switching on a fake canvas (no GPU): attach, fade, detach, and the
// switch-off that comes before the first frame of a switch-on (live 2026-12-04: preview("miniature") + preview("off") in one tick left
// the filter on with nothing to fade from; the per-frame mix threw inside the renderer's prerender and the canvas stopped drawing).
import assert from "node:assert/strict";
import { TRANS_MS, LEGACY, lookId } from "../scripts/tiltshift-core.mjs";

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
class Geometry { addAttribute() { return this; } addIndex() { return this; } }
class Container {
  constructor(name) { this.name = name; this.children = []; this.zIndex = 0; }
  getChildIndex(c) { const i = this.children.indexOf(c); if (i < 0) throw new Error("not a child"); return i; }
  addChildAt(c, i) { c.parent?.removeChild(c); this.children.splice(i, 0, c); c.parent = this; return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parent = null; return c; }
}
class Mesh { constructor(g, shader) { this.shader = shader; this.state = {}; this.parent = null; this.zIndex = 0; } }
globalThis.PIXI = { Filter, Matrix, Geometry, Mesh, Shader: { from: (v, f, u) => ({ uniforms: u }) }, BLEND_MODES: { MULTIPLY: 2 }, Texture: { EMPTY: {} },
  Program: { from: () => ({}) }, CLEAR_MODES: { CLEAR: 1 } };
// the rendered group: the environment (primary inside), the visibility (fog), another module's layer over the fog, the interface
const rendered = new Container("rendered"), ui = new Container("interface");
for (const c of [new Container("environment"), new Container("visibility"), new Container("edge-glow-B"), ui]) rendered.addChildAt(c, rendered.children.length);
const renderer = Object.assign(new Emitter(), { screen: { width: 1280, height: 800 } });   // (no gl: the warm-up answers "ready" at once)
const primary = { filters: [], destroyed: false };
let clock = 1000;
globalThis.performance = { now: () => clock };
const settings = { tiltShift: "off", tiltShiftStrength: "gentle", tiltShiftOptOut: true, tiltShiftOff: false, quality: "full" };
// the world's stored settings (Foundry's WorldSettings: getSetting(id) -> the document or undefined); set() as Foundry: value, then onChange
const stored = new Set(["moinens-map-parallax.tiltShift", "moinens-map-parallax.tiltShiftStrength"]), registered = new Map(), setCalls = [];
const scenes = [], sceneUpdates = [];
const readyHooks = [];
globalThis.game = { user: { isGM: true }, users: { activeGM: { isSelf: true } }, i18n: { localize: (k) => k },
  settings: {
    get: (ns, k) => settings[k],
    register: (ns, k, cfg) => registered.set(k, cfg),
    storage: { get: (scope) => (scope === "world" ? { getSetting: (id) => (stored.has(id) ? { key: id } : undefined) } : null) },
    set: async (ns, k, v) => { setCalls.push([k, v]); settings[k] = v; stored.add(`${ns}.${k}`); registered.get(k)?.onChange?.(v); return v; }
  },
  scenes };
globalThis.Hooks = { on() {}, once: (h, fn) => { if (h === "ready") readyHooks.push(fn); } };
globalThis.foundry = { data: { fields: { StringField: class { constructor(o) { Object.assign(this, o); } }, BooleanField: class { constructor(o) { Object.assign(this, o); } } } } };
globalThis.CONFIG = { Scene: { documentClass: { updateDocuments: async (u) => { sceneUpdates.push(...u); return u; } } } };
globalThis.canvas = {
  ready: true, scene: { flags: {} }, primary, app: { renderer }, stage: { worldTransform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, scale: { x: 1, y: 1 }, pivot: { x: 640, y: 400 }, position: { x: 640, y: 400 } },
  mousePosition: { x: 0, y: 0 }, tokens: { controlled: [], placeables: [] }, interface: ui
};
const { createTiltShift } = await import("../scripts/tiltshift.mjs");
const ts = createTiltShift({
  MODULE_ID: "moinens-map-parallax", view: () => null, background: () => null, frameState: () => null,
  heightAt: () => null, tokenHeight: () => null, tokenShift: () => null, rawFlag: (sc) => sc?.flags?.["moinens-map-parallax"] ?? null, depthNeed() {}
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
    assert.equal(A.status().preset, last === "off" ? null : lookId(LEGACY[last].source, LEGACY[last].strength));
  }
  A.preview("off"); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(ours(), 0); assert.equal(renderer.count("prerender"), 0);
});

await t("the vignette darkens the whole screen: a multiply quad right under the interface (over the fog and other modules' layers), once", async () => {
  const vigQ = () => rendered.children.filter((c) => c instanceof Mesh);
  A.preview("cinematic"); await flush(); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(vigQ().length, 1);
  const q = vigQ()[0], names = rendered.children.map((c) => c.name ?? "vignette");
  assert.deepEqual(names, ["environment", "visibility", "edge-glow-B", "moinens-map-parallax-vignette", "interface"]);
  assert.equal(q.state.blendMode, PIXI.BLEND_MODES.MULTIPLY);
  assert.ok(Math.abs(q.shader.uniforms.uVig - 0.32) < 1e-9); assert.deepEqual([...q.shader.uniforms.uScreen], [1280, 800]);
  assert.equal(primary.filters[0].uniforms.uVig, undefined, "primary's filter has no vignette (no double darkening)");
  // another module re-inserting its layer over the fog keeps us between it and the interface, never twice
  rendered.addChildAt(rendered.children[2], 3); frames(1);
  assert.deepEqual(rendered.children.map((c) => c.name), ["environment", "visibility", "edge-glow-B", "moinens-map-parallax-vignette", "interface"]);
  A.preview("gentle"); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(vigQ().length, 0, "a preset without a vignette: no quad");
  A.preview("token"); frames(5); assert.equal(vigQ().length, 1);
  A.preview("off"); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(vigQ().length, 0);
});


await t("source and strength apart: each change one eased hand-over from what is shown; a preview of one keeps the other", async () => {
  settings.tiltShift = "camera"; settings.tiltShiftStrength = "gentle";
  A.preview(null); await flush(); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(A.status().preset, "camera.gentle", "the world's two settings");
  // the strength alone: the numbers ease (no jump at the first frame), the source (follow) is kept
  const s0 = A.status().sigma;
  settings.tiltShiftStrength = "strong"; ts.update(); frames(1);
  const s1 = A.status().sigma;
  assert.ok(s1 > s0 && s1 - s0 < 0.05 * s0 + 0.1, `eased: ${s0} -> ${s1}`);
  frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(A.status().preset, "camera.strong"); assert.equal(A.status().fading, false);
  // the source alone (the world's): Token, the strength stays Strong
  settings.tiltShift = "token"; ts.update(); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.deepEqual([A.status().source, A.status().strength], ["token", "strong"]);
  // a scene with its own strength: wins over the world's; "world" source keeps the world's
  canvas.scene.flags = { "moinens-map-parallax": { tiltShift: "world", tiltStrength: "cinematic" } };
  ts.update(); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(A.status().preset, "token.cinematic");
  canvas.scene.flags = {};
  // preview of one choice: the other as the world has it
  A.preview({ source: "mouse" }); frames(2); assert.equal(A.status().preset, "mouse.strong");
  A.preview({ strength: "medium" }); frames(2); assert.equal(A.status().preset, "token.medium");
  A.preview("camera", "gentle"); frames(2); assert.equal(A.status().preset, "camera.gentle");
  A.preview("miniature"); frames(2); assert.equal(A.status().preset, "camera.strong", "an old preset id");
  A.preview("off"); frames(Math.ceil(TRANS_MS / 16) + 2); assert.equal(ours(), 0);
  A.preview(null); await flush(); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(A.status().preset, "token.strong", "back to the world");
  settings.tiltShift = "off"; ts.update(); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(ours(), 0);
});

await t("settings and migration: two world settings; the old preset in the world setting and scene flags rewritten once by the GM", async () => {
  ts.register();
  assert.ok(registered.has("tiltShift") && registered.has("tiltShiftStrength"));
  assert.deepEqual(Object.keys(registered.get("tiltShift").type.choices), ["off", "camera", "mouse", "token"]);
  assert.deepEqual(Object.keys(registered.get("tiltShiftStrength").type.choices), ["minimal", "gentle", "medium", "strong", "cinematic"]);
  assert.equal(registered.get("tiltShift").type.initial, "camera"); assert.equal(registered.get("tiltShiftStrength").type.initial, "gentle");
  // an old world: only the source setting stored, holding "cursor"; scenes with old presets and new values
  stored.delete("moinens-map-parallax.tiltShiftStrength"); settings.tiltShiftStrength = "gentle"; settings.tiltShift = "cursor";
  scenes.push({ id: "s1", flags: { "moinens-map-parallax": { tiltShift: "miniature" } } }, { id: "s2", flags: { "moinens-map-parallax": { tiltShift: "token" } } },
    { id: "s3", flags: { "moinens-map-parallax": { tiltShift: "token", tiltStrength: "world" } } }, { id: "s4", flags: {} });
  // before the GM's migration the old value already reads as its look
  ts.update(); await flush(); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(A.status().preset, "mouse.medium");
  const attaches = A.status().stats.attaches, from = A.status().sigma;
  for (const fn of readyHooks) await fn();
  await flush();
  assert.deepEqual(setCalls.slice(-2), [["tiltShiftStrength", "medium"], ["tiltShift", "mouse"]], "the strength first, then the source");
  assert.deepEqual(sceneUpdates, [
    { _id: "s1", "flags.moinens-map-parallax.tiltShift": "camera", "flags.moinens-map-parallax.tiltStrength": "strong" },
    { _id: "s2", "flags.moinens-map-parallax.tiltShift": "token", "flags.moinens-map-parallax.tiltStrength": "medium" }
  ]);
  frames(3);
  assert.equal(A.status().preset, "mouse.medium", "the same look after the rewrite");
  assert.equal(A.status().fading, false, "no hand-over"); assert.ok(Math.abs(A.status().sigma - from) < 1e-9);
  assert.equal(A.status().stats.attaches, attaches, "no switch off / on");
  // a second ready (another GM, a reload): nothing more to write
  const n0 = setCalls.length, u0 = sceneUpdates.length;
  scenes[0].flags["moinens-map-parallax"] = { tiltShift: "camera", tiltStrength: "strong" }; scenes[1].flags["moinens-map-parallax"] = { tiltShift: "token", tiltStrength: "medium" };
  for (const fn of readyHooks) await fn();
  assert.equal(setCalls.length, n0); assert.equal(sceneUpdates.length, u0);
  // a player (and a GM who is not the active one) never writes
  stored.delete("moinens-map-parallax.tiltShiftStrength"); settings.tiltShift = "gentle";
  game.user.isGM = false; for (const fn of readyHooks) await fn();
  game.user.isGM = true; game.users.activeGM = { isSelf: false }; for (const fn of readyHooks) await fn();
  assert.equal(setCalls.length, n0);
  game.users.activeGM = { isSelf: true };
  settings.tiltShift = "off"; stored.add("moinens-map-parallax.tiltShiftStrength"); ts.update(); frames(Math.ceil(TRANS_MS / 16) + 2);
  assert.equal(ours(), 0);
});

console.log(`test-tiltshift-state: ${n} ok`);
