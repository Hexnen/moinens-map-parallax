// node dev/test-surface.mjs — api.surface (scripts/surface.mjs): heights, shifts, the per-frame hook other modules ride on.
import assert from "node:assert/strict";
import { sceneShift, createSurface, SURFACE_VERSION } from "../scripts/surface.mjs";
import { rigidShift, footHeight } from "../scripts/tokens.mjs";
import { RELIEF_SQUARES } from "../scripts/light.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

// 100 x 100 texels over a 1000 x 1000 scene px map: ground 0.2, a roof 0.8 on x/y 400..699
const W = 100, H = 100, G = Math.round(0.2 * 255), R = Math.round(0.8 * 255);
const q = new Uint8Array(W * H).fill(G);
for (let y = 40; y < 70; y++) for (let x = 40; x < 70; x++) q[y * W + x] = R;
const g = G / 255, r = R / 255;
const fr = { kz: 0.02, cap: 40, cx: 400, cy: 300 };
const st = { zoom: 0.5, px: 600, py: 500, ox: 400, oy: 300 };   // scene (600, 500) at the screen centre

t("sceneShift = the token formula (screen rigidShift / zoom), zero at the ground and without parallax", () => {
  const x = 900, y = 800, z = st.zoom;
  const p = { x: (x - st.px) * z + st.ox, y: (y - st.py) * z + st.oy };
  const s = rigidShift(p, { x: fr.cx, y: fr.cy }, fr.kz, fr.cap, r, g);
  const d = sceneShift(x, y, r, g, fr, st);
  near(d.x, s.x / z); near(d.y, s.y / z);
  assert.ok(d.x > 0 && d.y > 0, "a raised thing right-below the centre leans right-down");
  assert.deepEqual(sceneShift(x, y, g, g, fr, st), { x: 0, y: 0 });
  assert.deepEqual(sceneShift(x, y, r, g, { ...fr, kz: 0 }, st), { x: 0, y: 0 });
  assert.deepEqual(sceneShift(x, y, NaN, g, fr, st), { x: 0, y: 0 });
  // at the screen centre nothing leans
  const c = sceneShift(600, 500, r, g, fr, st);
  near(c.x, 0); near(c.y, 0);
  // a pit moves the other way
  const pit = sceneShift(x, y, g - 0.3, g, fr, st);
  assert.ok(pit.x < 0 && pit.y < 0);
});

function fake({ live = true, kz = 0.02, hold = false } = {}) {
  const tok = { id: "T" };
  const v = { phase: live ? "live" : "loading", filter: {}, info: { w: W, h: H, ground: g }, hold, base: { resource: { data: q } }, my: 3, depthRev: 1,
    tokSt: new Map([[tok, { h: r, sx: 1.5, sy: -2 }]]) };
  const s = createSurface({ view: () => v, frameState: () => ({ ...fr, kz }), mapRect: () => ({ x: 0, y: 0, w: 1000, h: 1000 }), stage: () => st, grid: () => 100 });
  return { s, v, tok };
}

t("api: version, heights, token height / shift, lift units, rev", () => {
  const { s, v, tok } = fake();
  const a = s.api;
  assert.equal(a.version, SURFACE_VERSION);
  assert.equal(a.active(), true);
  near(a.ground(), g);
  near(a.heightAt(550, 550), r);
  near(a.heightAt(150, 150), g);
  near(a.heightAt(550, 550), footHeight(q, W, H, 550, 550, 50, 50, { x: 0, y: 0, w: 1000, h: 1000 }, g, 1, 64));
  near(a.tokenHeight(tok), r);
  near(a.tokenFoot(tok), r, 0, "no coin: the foot is the drawn height");
  // ai-gen's coin (owner 2026-12-04): the picture is drawn one coin thickness (c) above the foot; the foot stays where it stands
  v.tokSt.get(tok).c = 0.01;
  near(a.tokenHeight(tok), r + 0.01); near(a.tokenFoot(tok), r);
  v.tokSt.get(tok).c = NaN;
  near(a.tokenHeight(tok), r);
  assert.equal(a.tokenFoot({ id: "other" }), null);
  assert.deepEqual(a.tokenShift(tok), { x: 1.5, y: -2 });
  assert.equal(a.tokenHeight({ id: "other" }), null);
  assert.deepEqual(a.tokenShift({ id: "other" }), { x: 0, y: 0 });
  // default height = the map's at the point; an explicit height wins
  const d0 = a.shiftAt(550, 550), d1 = sceneShift(550, 550, r, g, fr, st);
  near(d0.x, d1.x); near(d0.y, d1.y);
  assert.deepEqual(a.shiftAt(150, 150), { x: 0, y: 0 });
  assert.ok(a.shiftAt(150, 150, r).x !== 0);
  near(a.liftHeight(RELIEF_SQUARES), 1);
  const r0 = a.rev(); v.depthRev++;
  assert.notEqual(a.rev(), r0);
});

t("api: nothing while not live, held, or flat", () => {
  for (const o of [{ live: false }, { hold: true }, { kz: 0 }]) {
    const { s, tok } = fake(o);
    assert.equal(s.api.active(), false);
    assert.deepEqual(s.api.shiftAt(900, 800, r), { x: 0, y: 0 });
    if (!o.kz && o.kz !== 0) assert.equal(s.api.tokenHeight(tok), null);
  }
});

t("onFrame: frames while active, null once when it stops, reset, unsubscribe, a throwing listener is dropped", () => {
  const { s, v } = fake();
  const got = [];
  const off = s.api.onFrame((x) => got.push(x));
  s.frame(); s.frame();
  assert.equal(got.length, 2); assert.equal(got[0], s.api);
  v.hold = true; s.frame(); s.frame();
  assert.deepEqual(got.slice(2), [null]);
  v.hold = false; s.frame(); s.reset(); s.reset();
  assert.equal(got.length, 5); assert.equal(got[4], null);
  off(); s.frame();
  assert.equal(got.length, 5);
  const bad = () => { throw new Error("boom"); };
  const warn = console.warn; console.warn = () => {};
  s.api.onFrame(bad); s.frame(); s.frame();
  console.warn = warn;
  // no subscriber: frame() is a size check only
  s.frame();
});

console.log(`test-surface: ${n} ok`);
