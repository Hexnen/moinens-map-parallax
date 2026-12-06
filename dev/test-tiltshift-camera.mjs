// node dev/test-tiltshift-camera.mjs — scripts/tiltshift.mjs's focus while the camera moves, on a fake canvas (no GPU): Foundry's
// pan / zoom / animatePan (the stage's pivot and scale, which PIXI's worldTransform only catches up with after "prerender"), the
// Token preset on a controlled token, the Cursor preset on PIXI's pointer, and a camera client's virtual cursor (virtual-cursor.mjs).
import assert from "node:assert/strict";
import { TRANS_MS } from "../scripts/tiltshift-core.mjs";
import { HAND_MS } from "../scripts/virtual-cursor-core.mjs";

class Emitter {
  constructor() { this.l = new Map(); }
  on(e, f) { (this.l.get(e) ?? this.l.set(e, []).get(e)).push(f); }
  off(e, f) { const a = this.l.get(e) ?? []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); }
  emit(e) { for (const f of [...(this.l.get(e) ?? [])]) f(); }
}
class Matrix { set() { return this; } }
class Filter { constructor(vs, fs, u) { this.uniforms = u; } }
class Geometry { addAttribute() { return this; } addIndex() { return this; } }
class Mesh { constructor(g, shader) { this.shader = shader; this.state = {}; this.parent = null; } }
globalThis.PIXI = { Filter, Matrix, Geometry, Mesh, Shader: { from: (v, f, u) => ({ uniforms: u }) }, BLEND_MODES: { MULTIPLY: 2 }, Texture: { EMPTY: {} }, Program: { from: () => ({}) }, CLEAR_MODES: { CLEAR: 1 } };
const W = 1280, H = 800;
const pointer = { global: { x: 0, y: 0 } };
const renderer = Object.assign(new Emitter(), { screen: { width: W, height: H }, events: { pointer } });
const ticker = { lastTime: 0 };
let clock = 1000;
globalThis.performance = { now: () => clock };
const settings = { tiltShift: "off", tiltShiftOptOut: true, tiltShiftOff: false, quality: "full" };
globalThis.game = { user: { isGM: true }, settings: { get: (ns, k) => settings[k] }, i18n: { localize: (k) => k } };
globalThis.Hooks = { on() {} };
// the camera: pivot (the view centre, scene px) and zoom; worldTransform lags one frame (PIXI updates it after "prerender")
const stage = { scale: { x: 1, y: 1 }, pivot: { x: 640, y: 400 }, position: { x: W / 2, y: H / 2 }, worldTransform: null };
const wtOf = () => ({ a: stage.scale.x, b: 0, c: 0, d: stage.scale.y, tx: W / 2 - stage.pivot.x * stage.scale.x, ty: H / 2 - stage.pivot.y * stage.scale.y });
stage.worldTransform = wtOf();
const token = { id: "t1", x: 650, y: 350, w: 100, h: 100, destroyed: false };
const token2 = { id: "t2", x: 1500, y: 900, w: 100, h: 100, destroyed: false };
const all = new Map([[token.id, token], [token2.id, token2]]);
globalThis.canvas = {
  ready: true, scene: { flags: {} }, primary: { filters: [], destroyed: false }, app: { renderer, ticker }, stage, mousePosition: { x: 0, y: 0 },
  tokens: { controlled: [], placeables: [token, token2], get: (id) => all.get(id) }
};
const { createTiltShift } = await import("../scripts/tiltshift.mjs");
const { createVirtualCursor } = await import("../scripts/virtual-cursor.mjs");
const hand = createVirtualCursor({ heightAt: () => null, tokenHeight: () => null, ground: () => 0 });
const ts = createTiltShift({
  MODULE_ID: "moinens-map-parallax", view: () => null, background: () => null, frameState: () => null,
  heightAt: () => null, tokenHeight: () => null, tokenShift: () => null, rawFlag: () => null, depthNeed() {}, hand
});
const A = ts.api;
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
/** one 60 fps frame: the camera moves first (Foundry's animatePan on the ticker), then render: prerender, then PIXI's transforms */
const frame = (move) => { clock += 1000 / 60; ticker.lastTime = clock; move?.(); renderer.emit("prerender"); stage.worldTransform = wtOf(); };
const scr = (x, y) => { const m = wtOf(); return { x: m.a * x + m.tx, y: m.d * y + m.ty }; };
const E = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const focus = () => A.status().focus;
let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const settle = (k = 180) => { for (let i = 0; i < k; i++) frame(); };

await t("Token preset: the spot stays on the token through an animated pan + zoom 0.5 -> 3 (no lag, no one-frame offset)", async () => {
  canvas.tokens.controlled = [token];
  A.preview("token"); await flush(); settle();
  const c = () => scr(token.x + 50, token.y + 50);
  assert.ok(Math.hypot(focus().x - c().x, focus().y - c().y) <= 1, "settled on the token");
  let worst = 0;
  for (let i = 0; i <= 90; i++) {
    const u = E(i / 90);
    frame(() => { stage.pivot.x = 640 + 300 * u; stage.pivot.y = 400 - 100 * u; stage.scale.x = stage.scale.y = 0.5 + 2.5 * u; });
    const p = c(), f = focus();
    if (p.x > 64 && p.x < W - 64 && p.y > 64 && p.y < H - 64) worst = Math.max(worst, Math.hypot(f.x - p.x, f.y - p.y));
  }
  assert.ok(worst <= 1.5, `worst ${worst.toFixed(1)} px behind the token`);
  // zoom 3: the sharp spot holds the whole token (300 px square on the screen)
  assert.ok(A.status().band >= Math.hypot(150 / 1.5, 150), `band ${A.status().band}`);
  // the token walks (its drawn position eases along) while the camera pans: the spot stays on it (the follow's lag was ~0.3 s x speed)
  stage.scale.x = stage.scale.y = 1; stage.pivot.x = 900; stage.pivot.y = 400; settle(240);
  worst = 0;
  const x0 = token.x, y0 = token.y;
  for (let i = 0; i <= 60; i++) {
    const u = E(i / 60);
    frame(() => { token.x = x0 + 700 * u; token.y = y0 - 200 * u; stage.pivot.x += 4; });
    const p = c(), f = focus();
    if (p.x > 64 && p.x < W - 64 && p.y > 64 && p.y < H - 64) worst = Math.max(worst, Math.hypot(f.x - p.x, f.y - p.y));
  }
  assert.ok(worst <= 1.5, `walking: worst ${worst.toFixed(1)} px behind the token`);
  // a camera cut (canvas.pan far away and back): the spot stays on the token, it does not glide across the screen
  frame(() => { stage.pivot.x += 600; }); const p1 = c(), f1 = focus();
  assert.ok(Math.hypot(f1.x - p1.x, f1.y - p1.y) <= 1.5, "cut: still on the token");
  // the token put somewhere else in one go (no walk): the spot glides there (no one-frame jump)
  const before = focus(); frame(() => { token.x += 300; }); const after = focus();
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 0.2 * 300, "teleport: glided");
  token.x = x0; token.y = y0; settle(60);
});

await t("Cursor preset: the band stays on the pointer through a keyboard pan and a wheel zoom (the pointer does not move)", async () => {
  canvas.tokens.controlled = [];
  pointer.global.x = 300; pointer.global.y = 220;
  A.preview("cursor"); await flush(); settle();
  near(focus().x, 300, 1); near(focus().y, 220, 1);
  for (let i = 0; i < 60; i++) frame(() => { stage.pivot.x += 12; stage.scale.x = stage.scale.y = Math.max(0.5, stage.scale.x * 0.98); });
  near(focus().x, 300, 1); near(focus().y, 220, 1);
});

function near(a, b, e, m = "") { assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`); }

await t("virtual cursor: the Cursor band and the Token spot go to the subject, never jump at a shot change, ride a pan", async () => {
  stage.pivot.x = 640; stage.pivot.y = 400; stage.scale.x = stage.scale.y = 1;
  let subj = { key: "a", x: 700, y: 400, w: 100, h: 100, tokens: ["t1"] };
  hand.set(() => subj, "test");
  for (const id of ["cursor", "token"]) {
    A.preview(id); await flush(); settle(240);
    near(focus().x, scr(700, 400).x, 1, id); near(focus().y, scr(700, 400).y, 1, id);
    subj = { key: "b", x: 1100, y: 700, w: 300, h: 200, tokens: [] };
    let prev = focus(), max = 0;
    for (let i = 0; i < 150; i++) {
      const u = E(i / 100);
      frame(() => { stage.pivot.x = 640 + 400 * u; stage.pivot.y = 400 + 250 * u; });
      const f = focus(); max = Math.max(max, Math.hypot(f.x - prev.x, f.y - prev.y)); prev = f;
    }
    const d = Math.hypot(400, 300);
    assert.ok(max < 0.06 * d, `${id}: largest frame step ${max.toFixed(1)} px`);
    settle(120);
    near(focus().x, scr(1100, 700).x, 2, `${id} on b`); near(focus().y, scr(1100, 700).y, 2, `${id} on b`);
    subj = { key: "a", x: 700, y: 400, w: 100, h: 100, tokens: ["t1"] }; stage.pivot.x = 640; stage.pivot.y = 400;
  }
  // the Token spot holds the subject's framed size
  subj = { key: "c", x: 700, y: 400, w: 600, h: 100, tokens: [] }; settle(Math.ceil(HAND_MS / 16) + 60);
  assert.ok(A.status().band >= 300 / 1.5, `band ${A.status().band}`);
  // the Camera source on a camera client: the middle of the screen (the shot already frames the subject there), the hand not followed;
  // Mouse and Token (the new names) take the hand like the old Cursor / Token presets
  A.preview("camera", "gentle"); settle(Math.ceil(TRANS_MS / 16) + 30);
  near(focus().x, W / 2, 1, "camera source"); near(focus().y, H / 2, 1, "camera source");
  A.preview("mouse", "strong"); settle(Math.ceil(TRANS_MS / 16) + 60);
  near(focus().x, scr(700, 400).x, 2, "mouse source on the hand"); near(focus().y, scr(700, 400).y, 2, "mouse source on the hand");
  hand.set(null);
  A.preview("off"); for (let i = 0; i < Math.ceil(TRANS_MS / 16) + 2; i++) frame();
});

console.log(`test-tiltshift-camera: ${n} ok`);
