// node dev/test-virtual-cursor.mjs — scripts/virtual-cursor-core.mjs (the camera client's hand) and the tilt-shift's subject floor
// (tiltshift-core.mjs subjectBandPx), on a simulated 60 fps camera: shot changes, animated pans, cuts, zooms.
import assert from "node:assert/strict";
import {
  apply, unapply, invert, mulMat, cameraNow, stageMatrix, carry, clampToScreen, cleanSubject, newHand, stepHand, HAND_MS, HAND_TAU, EDGE_SHARE
} from "../scripts/virtual-cursor-core.mjs";
import { paramsOf, subjectBandPx, SUBJECT_CAP, handoverTarget, cocAt } from "../scripts/tiltshift-core.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);
const W = 1280, H = 720;
/** Foundry's camera: the view centre (scene px) and the zoom -> the stage transform */
const cam = (x, y, z) => stageMatrix({ scale: { x: z, y: z }, pivot: { x, y }, position: { x: W / 2, y: H / 2 } });
const E = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

t("matrices: apply / unapply round trip, stageMatrix", () => {
  const m = cam(500, 300, 2);
  const s = apply(m, 520, 310); assert.deepEqual(s, { x: W / 2 + 40, y: H / 2 + 20 });
  const b = unapply(m, s.x, s.y); near(b.x, 520, 1e-9); near(b.y, 310, 1e-9);
  assert.equal(unapply({ a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 }, 1, 1), null);
});

// ROOT CAUSE (2026-12-06, the owner: an ugly bright effect at the map's edge while the view pans AND zooms, tilt-shift on): in the
// renderer's "prerender" Foundry's canvas.pan has already brought canvas.stage.worldTransform to the new camera (measured live on
// every moved frame), while the map mesh's worldTransform is still the last frame's. The old rebase(mesh.worldTransform,
// stage.worldTransform, now) assumed both were the last frame's, so it returned the stale transform unchanged: the depth under the
// tilt-shift (and main.mjs bgMapping's screen -> map uv, cached for the frame by frameState) trailed the camera by one frame.
t("cameraNow: a child's transform under the camera of THIS frame, whatever its (stale) worldTransform and the stage's say", () => {
  const mk = (x, y, sx, sy, px = 0, py = 0) => ({ position: { x, y }, scale: { x: sx, y: sy }, pivot: { x: px, y: py } });
  const was = { cx: 500, cy: 300, z: 0.6 }, now = { cx: 620, cy: 260, z: 0.9 };   // (a pan AND a zoom in one frame)
  const stage = { ...mk(W / 2, H / 2, now.z, now.z, now.cx, now.cy), parent: null };
  const local = (a, d, tx, ty) => ({ localTransform: { a, b: 0, c: 0, d, tx, ty }, updateLocalTransform() { this.called = (this.called ?? 0) + 1; } });
  const primary = { parent: stage, transform: local(1, 1, 0, 0) };
  const mesh = { parent: primary, transform: local(3, 3, 40, 25) };   // (the map: 3x its texture, at scene 40, 25)
  const camWas = cam(was.cx, was.cy, was.z), camNow = cam(now.cx, now.cy, now.z);
  // what PIXI holds in "prerender": the stage already updated by canvas.pan, the mesh the last frame's
  stage.worldTransform = camNow;
  mesh.worldTransform = mulMat(camWas, mesh.transform.localTransform, {});
  const want = mulMat(camNow, mesh.transform.localTransform, {});
  const got = cameraNow(mesh, stage, {});
  for (const k of ["a", "b", "c", "d", "tx", "ty"]) near(got[k], want[k], 1e-9, k);
  assert.ok(mesh.transform.called >= 1, "the local transform is made current");
  // the old way: "rebased" from the stage's worldTransform it stays the last frame's (a pan + zoom of 0.3 = ~100 px off at the edge)
  const old = mulMat(camNow, mulMat(invert(stage.worldTransform), mesh.worldTransform, {}), {});
  const edgeOld = apply(old, 0, 0), edgeNow = apply(want, 0, 0);
  assert.ok(Math.hypot(edgeOld.x - edgeNow.x, edgeOld.y - edgeNow.y) > 50, "the old rebase trailed the camera");
  // not under the stage: its own worldTransform
  const loose = { parent: null, transform: local(1, 1, 0, 0), worldTransform: { a: 2, b: 0, c: 0, d: 2, tx: 5, ty: 6 } };
  assert.deepEqual(cameraNow(loose, stage, {}), { a: 2, b: 0, c: 0, d: 2, tx: 5, ty: 6 });
});

t("carry: a map point stays on its map point through a pan / zoom; k 0 stays on the screen; a cut is not carried", () => {
  const a = cam(500, 300, 1), b = cam(530, 290, 1.2), p = apply(a, 450, 330);
  const q = carry({ ...p }, a, b, 1); const want = apply(b, 450, 330);
  near(q.x, want.x, 1e-9); near(q.y, want.y, 1e-9);
  assert.deepEqual(carry({ ...p }, a, b, 0), p);
  const half = carry({ ...p }, a, b, 0.5); near(half.x, (p.x + want.x) / 2, 1e-9);
  assert.deepEqual(carry({ ...p }, a, cam(5000, 300, 1), 1, 0.35 * H), p, "cut");
});

t("clampToScreen and cleanSubject", () => {
  assert.deepEqual(clampToScreen({ x: -50, y: 900 }, W, H, 10), { x: 10, y: H - 10 });
  assert.equal(cleanSubject(null), null); assert.equal(cleanSubject({ x: NaN, y: 1 }), null);
  assert.deepEqual(cleanSubject({ key: "k", x: 1, y: 2, w: -3, tokens: ["a", 3] }), { key: "k", x: 1, y: 2, w: 0, h: 0, tokens: ["a"] });
});

// a simulated Kamera: 60 fps, the subject and the camera as functions of time (ms) -> the hand per frame
function run(ms, subjAt, camAt, hgtAt = () => null) {
  const s = newHand(), out = [];
  for (let now = 1000; now <= 1000 + ms; now += 1000 / 60) {
    const m = camAt(now - 1000), subj = subjAt(now - 1000);
    const o = stepHand(s, { now, m, W, H, subj, hgt: hgtAt(now - 1000), ground: 0 });
    out.push({ t: now - 1000, x: o.x, y: o.y, w: o.w, h: o.h, hgt: o.hgt, key: o.key, m, subj });
  }
  return out;
}
const steps = (rows, from = 0, to = Infinity) => {
  let max = 0;
  for (let i = 1; i < rows.length; i++) if (rows[i].t > from && rows[i].t <= to) max = Math.max(max, Math.hypot(rows[i].x - rows[i - 1].x, rows[i].y - rows[i - 1].y));
  return max;
};

t("a shot change: the hand travels smoothly (starts at rest, no frame jumps), arrives, eases size and height", () => {
  const A = cleanSubject({ key: "a", x: 300, y: 200, w: 100, h: 100 }), B = cleanSubject({ key: "b", x: 700, y: 420, w: 300, h: 100 });
  const rows = run(3000, (ms) => (ms < 1000 ? A : B), () => cam(500, 300, 1), (ms) => (ms < 1000 ? 0.2 : 0.8));
  const sA = apply(cam(500, 300, 1), 300, 200), sB = apply(cam(500, 300, 1), 700, 420), d = Math.hypot(sB.x - sA.x, sB.y - sA.y);
  const at = (ms) => rows.find((r) => r.t >= ms);
  near(at(990).x, sA.x, 1e-6, "on A before the change");
  // smoothstep over HAND_MS at most 1.5 d / (HAND_MS / 16.7) per frame (plus nothing: the follow only smooths it)
  assert.ok(steps(rows, 1000, 3000) < 1.5 * d / (HAND_MS / (1000 / 60)) + 0.5, `max step ${steps(rows, 1000, 3000)}`);
  assert.ok(Math.hypot(at(1017).x - sA.x, at(1017).y - sA.y) < 1, "the first frame after the change barely moves");
  const end = at(1000 + HAND_MS + 6 * HAND_TAU * 1000);
  near(end.x, sB.x, 0.5, "arrived x"); near(end.y, sB.y, 0.5, "arrived y");
  near(end.w, 300, 1e-6); near(end.hgt, 0.8, 1e-6);
  near(at(1000 + HAND_MS / 2).w, 200, 1e-6, "w eased (half way)"); near(at(1000 + HAND_MS / 2).hgt, 0.5, 1e-6, "height eased");
});

t("an animated pan to the new subject: the hand rides on the map (no lag behind the subject while the camera moves)", () => {
  const A = cleanSubject({ key: "a", x: 300, y: 300 }), B = cleanSubject({ key: "b", x: 1400, y: 500 });
  // the camera: on A, then 0.3 s later a 3 s eased pan (+ zoom 1 -> 1.4) to B; the subject change at 0.3 s
  const camAt = (ms) => { const u = E((ms - 300) / 3000); return cam(300 + 1100 * u, 300 + 200 * u, 1 + 0.4 * u); };
  const rows = run(4000, (ms) => (ms < 300 ? A : B), camAt);
  // after the hand's travel (HAND_MS + lag) it sits on B although the camera is still panning
  const during = rows.filter((x) => x.t > 300 + HAND_MS + 5 * HAND_TAU * 1000 && x.t < 3200);
  assert.ok(during.length > 60, "frames while the camera still pans");
  for (const r of during) {
    const s = apply(r.m, 1400, 500), e = clampToScreen({ ...s }, W, H, EDGE_SHARE * H);
    assert.ok(Math.hypot(r.x - e.x, r.y - e.y) < 3, `t ${r.t.toFixed(0)}: ${Math.hypot(r.x - e.x, r.y - e.y).toFixed(1)} px off`);
  }
  // a subject that stays put while the camera pans: the hand is carried exactly (zero lag)
  const still = run(2000, () => A, (ms) => cam(300 + 0.5 * ms, 300, 1 + ms / 4000));
  for (const r of still.slice(5)) { const s = apply(r.m, 300, 300); if (s.x > EDGE_SHARE * H) near(r.x, s.x, 1e-6, `carried at ${r.t}`); }
  // the same for the screen's motion during the pan: no step is bigger than the camera's own motion of that point
  assert.ok(steps(rows) < 40, `max step ${steps(rows).toFixed(1)}`);
});

t("a cut: the hand keeps its place on the screen and travels from there (never flies in from off the screen)", () => {
  const A = cleanSubject({ key: "a", x: 300, y: 300 }), B = cleanSubject({ key: "b", x: 9000, y: 300 });
  const rows = run(2500, (ms) => (ms < 500 ? A : B), (ms) => (ms < 500 ? cam(300, 300, 1) : cam(9000, 300, 1)));
  const before = rows.filter((r) => r.t < 500).at(-1), after = rows.find((r) => r.t >= 500);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 1, "no jump at the cut");
  assert.ok(steps(rows) < 25, `max step ${steps(rows).toFixed(1)}`);
  near(rows.at(-1).x, W / 2, 0.5); near(rows.at(-1).y, H / 2, 0.5);
});

t("no subject (planner held): the hand travels to the screen centre and stays on the screen as the camera moves", () => {
  const A = cleanSubject({ key: "a", x: 100, y: 100 });
  const rows = run(2500, (ms) => (ms < 300 ? A : null), (ms) => cam(500 + ms * 0.2, 300, 1));
  assert.equal(rows.at(-1).key, "centre");
  near(rows.at(-1).x, W / 2, 0.5); near(rows.at(-1).y, H / 2, 0.5);
  assert.ok(steps(rows) < 20, `max step ${steps(rows).toFixed(1)}`);
});

t("a subject off the screen: the hand waits at the edge", () => {
  const rows = run(2000, () => cleanSubject({ key: "far", x: 5000, y: 300 }), () => cam(300, 300, 1));
  near(rows.at(-1).x, W - EDGE_SHARE * H, 0.5);
});

t("subjectBandPx: a token at zoom 3 is inside the sharp spot / band; capped for a wide shot; 0 without a subject", () => {
  const tok = paramsOf("token", "medium"), cur = paramsOf("mouse", "medium"), sq = 100 * 3;
  const r = subjectBandPx(tok, sq, sq, 1080);
  assert.ok(r > tok.band * 1080, "the token's own radius is larger than the preset's at zoom 3");
  // every corner of the token is sharp (cocAt 0) with band = max(preset, floor)
  const p = { ...tok, band: Math.max(tok.band, r / 1080) };
  for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) assert.equal(cocAt({ x: 500 + dx * sq / 2, y: 500 + dy * sq / 2 }, { x: 500, y: 500 }, p, 1080), 0);
  near(subjectBandPx(cur, 400, 300, 1080), 1.15 * 150, 1e-9, "band: the half height");
  assert.equal(subjectBandPx(tok, 5000, 5000, 1080), SUBJECT_CAP * 1080);
  assert.equal(subjectBandPx(tok, 0, 0, 1080), 0);
});

t("handoverTarget eases the extra numbers (k, sw, sh) too; absent ones stay absent", () => {
  const o = handoverTarget({ x: 0, y: 0, h: null, k: 0, sw: 0 }, { x: 10, y: 0, h: null, k: 1, sw: 100 }, 0.5);
  near(o.k, 0.5, 1e-9); near(o.sw, 50, 1e-9); assert.equal("sh" in o, false);
});

console.log(`test-virtual-cursor: ${n} ok`);
