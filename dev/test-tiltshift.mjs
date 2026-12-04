// node dev/test-tiltshift.mjs — the tilt-shift's pure parts (scripts/tiltshift-core.mjs) and its language keys.
// The shader against its JS twin (cocAt): dev/check-tiltshift-shader.mjs (needs a GPU browser).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PRESETS, PRESET_IDS, WORLD_CHOICES, SCENE_CHOICES, NUMERIC, QUALITY, MAX_TAPS, TILT_FLAG, decideTilt, sceneChoice, paramsOf, neutralOf, mixParams,
  cocAt, axisOf, sigmaMax, BLUR_SHARE, handoverTarget, TRANS_MS
} from "../scripts/tiltshift-core.mjs";
import { follow } from "../scripts/light.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

t("presets: every one complete, distinct ids, sane ranges", () => {
  assert.ok(PRESET_IDS.length >= 4);
  for (const id of PRESET_IDS) {
    const p = PRESETS[id];
    assert.ok(["band", "spot"].includes(p.shape), id);
    assert.ok(["centre", "cursor", "token"].includes(p.follow), id);
    for (const k of NUMERIC) assert.ok(Number.isFinite(p[k]), `${id}.${k}`);
    assert.ok(p.band > 0 && p.band < 0.5 && p.ramp > 0 && p.blur > 0 && p.aniso > 0 && p.aspect > 0, id);
  }
  assert.deepEqual(WORLD_CHOICES, ["off", ...PRESET_IDS]);
  assert.deepEqual(SCENE_CHOICES, ["world", "off", ...PRESET_IDS]);
  for (const q of Object.values(QUALITY)) assert.ok(q.taps <= MAX_TAPS && q.scale > 0 && q.scale <= 1);
});

t("decision: world default, scene override, off for me only when allowed (GM always)", () => {
  assert.deepEqual(decideTilt({}), { id: null, why: "world" });
  assert.deepEqual(decideTilt({ world: "gentle" }), { id: "gentle", why: "" });
  assert.deepEqual(decideTilt({ world: "gentle", flag: { [TILT_FLAG]: "off" } }), { id: null, why: "scene" });
  assert.deepEqual(decideTilt({ world: "off", flag: { [TILT_FLAG]: "token" } }), { id: "token", why: "" });
  assert.deepEqual(decideTilt({ world: "miniature", flag: { [TILT_FLAG]: "world" } }), { id: "miniature", why: "" });
  assert.deepEqual(decideTilt({ world: "junk" }), { id: null, why: "world" }, "junk world value = off");
  assert.equal(sceneChoice({ [TILT_FLAG]: "junk" }), "world", "junk scene value = as the world");
  assert.equal(sceneChoice(null), "world");
  // a player's "off for me": only when the world lets players opt out; a GM's always
  assert.deepEqual(decideTilt({ world: "cursor", clientOff: true, optOut: true }), { id: null, why: "client" });
  assert.deepEqual(decideTilt({ world: "cursor", clientOff: true, optOut: false }), { id: "cursor", why: "" });
  assert.deepEqual(decideTilt({ world: "cursor", clientOff: true, optOut: false, isGM: true }), { id: null, why: "client" });
});

t("hand-over: mixParams eases every number, ends exactly on the target; neutral blurs nothing", () => {
  const a = paramsOf("miniature"), b = paramsOf("token");
  assert.deepEqual(mixParams(a, b, 0), { ...a });
  assert.deepEqual(mixParams(a, b, 1), { ...b });
  assert.deepEqual(mixParams(a, b, 7), { ...b }, "clamped");
  const m = mixParams(a, b, 0.5);
  near(m.spot, 0.5); near(m.blur, (a.blur + b.blur) / 2);
  const z = neutralOf(a);
  assert.equal(z.blur, 0); assert.equal(z.sat, 1); assert.equal(z.con, 1); assert.equal(z.vig, 0);
  near(sigmaMax(z, 1080), 0);
  near(sigmaMax(a, 1080), a.blur * BLUR_SHARE * 1080);
  assert.equal(paramsOf("nope"), null);
});

t("blur size: zero in the band, full at the edge, grows monotonically", () => {
  const H = 1080, f = { x: 960, y: 540 };
  for (const id of PRESET_IDS) {
    const p = paramsOf(id);
    assert.equal(cocAt(f, f, p, H), 0, `${id}: the focus point is sharp`);
    let prev = -1;
    for (let d = 0; d <= 540; d += 20) {
      const k = cocAt({ x: 960, y: 540 - d }, f, p, H);
      assert.ok(k >= prev - 1e-12 && k >= 0 && k <= 1, `${id} at ${d}`);
      prev = k;
    }
    assert.ok(prev > 0.6, `${id}: well blurred at the top of the screen (${prev})`);
  }
});

t("depth: raised things blur on the near side and in the band, come into focus on the far side", () => {
  const H = 1080, f = { x: 960, y: 540 }, p = paramsOf("miniature");
  const inBand = { x: 960, y: 540 }, near_ = { x: 960, y: 540 + 0.2 * H }, far = { x: 960, y: 540 - 0.2 * H };
  assert.ok(cocAt(inBand, f, p, H, 0.8, 0) > cocAt(inBand, f, p, H, 0, 0), "a tall thing in the band blurs");
  assert.ok(cocAt(near_, f, p, H, 0.6, 0) > cocAt(near_, f, p, H, 0, 0), "near side: raised = more blur");
  assert.ok(cocAt(far, f, p, H, 0.6, 0) < cocAt(far, f, p, H, 0, 0), "far side: raised = less blur");
  // rack focus: the focal plane at the roof's height keeps that roof sharp
  const s = paramsOf("token");
  assert.equal(cocAt(f, f, s, H, 0.5, 0.5), 0);
  assert.ok(cocAt(f, f, s, H, 0, 1) > 0, "the ground far below a focused roof blurs");
  assert.ok(cocAt({ x: 500, y: 700 }, f, s, H, 0, 0.6) > cocAt({ x: 500, y: 700 }, f, s, H, 0.6, 0.6), "off the focal height: more blur");
  // no depth weight: heights change nothing
  const flat = { ...p, depth: 0 };
  near(cocAt(near_, f, flat, H, 0.9, 0), cocAt(near_, f, flat, H, 0, 0));
});

t("band angle and spot shape", () => {
  const a = axisOf(0); near(a.x, 0); near(a.y, -1);
  const r = axisOf(90); near(r.x, 1); near(r.y, 0, 1e-12);
  const H = 1000, f = { x: 500, y: 500 }, tilted = { ...paramsOf("cinematic"), angle: 90 };
  // a band turned by 90 degrees: sharp along the vertical line, blurred left / right
  assert.equal(cocAt({ x: 500, y: 100 }, f, tilted, H), 0);
  assert.ok(cocAt({ x: 100, y: 500 }, f, tilted, H) > 0.5);
  // the spot is an ellipse `aspect` times wider than high
  const s = paramsOf("token"), d = 0.25 * H;
  assert.ok(cocAt({ x: 500 + d, y: 500 }, f, s, H) < cocAt({ x: 500, y: 500 + d }, f, s, H));
});

t("lang: every key the tilt-shift uses exists in en and pl", () => {
  const load = (l) => JSON.parse(readFileSync(new URL(`../lang/${l}.json`, import.meta.url), "utf8"));
  const en = load("en"), pl = load("pl");
  const src = readFileSync(new URL("../scripts/tiltshift.mjs", import.meta.url), "utf8");
  const keys = new Set([...src.matchAll(/"(MMPX\.[A-Za-z.]+[A-Za-z])"/g)].map((m) => m[1]));
  for (const m of src.matchAll(/T\("([A-Za-z]+)"\)/g)) keys.add(`MMPX.Tilt.${m[1]}`);
  for (const k of SCENE_CHOICES) keys.add(`MMPX.Tilt.Preset.${k}`);
  for (const k of PRESET_IDS) keys.add(`MMPX.Tilt.About.${k}`);
  for (const k of keys) { assert.ok(k in en, `en ${k}`); assert.ok(k in pl, `pl ${k}`); }
});

t("hand-over target: eased from the old follow's target to the new one, ground for a missing height", () => {
  const a = { x: 0, y: 0, h: null }, b = { x: 100, y: 50, h: 0.8 };
  assert.deepEqual(handoverTarget(a, b, 0, 0.3), { x: 0, y: 0, h: 0.3 });
  assert.deepEqual(handoverTarget(a, b, 1, 0.3), { x: 100, y: 50, h: 0.8 });
  near(handoverTarget(a, b, 0.5, 0.3).x, 50, 1e-9);
  assert.equal(handoverTarget(a, { x: 1, y: 1, h: null }, 0.5).h, null, "both on the ground: null");
  assert.deepEqual(handoverTarget(a, b, -1, 0.3), handoverTarget(a, b, 0, 0.3), "clamped below");
  assert.deepEqual(handoverTarget(a, b, 7, 0.3), handoverTarget(a, b, 1, 0.3), "clamped above");
});

// tiltshift.mjs frame()'s focus point over a hand-over at a fixed 60 fps: the per-frame step of the focus point
function handoverSteps(fromId, toId, aim) {
  const from = paramsOf(fromId), to = paramsOf(toId), centre = { x: 640, y: 360, h: null }, far = { x: 1100, y: 600, h: 0.6 };
  const kindOf = (id) => PRESETS[id].follow, tgOf = (k) => (k === "centre" ? centre : far);
  let focus = { x: tgOf(kindOf(fromId)).x, y: tgOf(kindOf(fromId)).y }, maxStep = 0, last = 0;
  const dt = 1 / 60, c = {};
  for (let i = 1; i <= 120; i++) {
    const t = i * dt * 1000 / TRANS_MS;
    mixParams(from, to, t, c);
    const tg = aim(tgOf(kindOf(fromId)), tgOf(kindOf(toId)), t);
    const nf = follow(focus, tg, dt, c.tau);
    const step = Math.hypot(nf.x - focus.x, nf.y - focus.y);
    maxStep = Math.max(maxStep, step); last = step; focus = nf;
  }
  return { maxStep, last, focus };
}
t("hand-over: the focus point glides (no jump) from a fixed preset to a following one and back", () => {
  const dist = Math.hypot(1100 - 640, 600 - 360);
  const eased = (a, b, t) => handoverTarget(a, b, t, 0.3);
  // the bug (2026-12-04): aiming straight at the new target with the eased tau ~0 at the start = the whole way in one frame
  assert.ok(handoverSteps("miniature", "cursor", (a, b) => b).maxStep > 0.9 * dist, "old behaviour jumped");
  for (const [x, y] of [["miniature", "cursor"], ["gentle", "token"], ["cursor", "cinematic"], ["token", "miniature"], ["cursor", "token"]]) {
    const r = handoverSteps(x, y, eased);
    // smoothstep over TRANS_MS at 60 fps moves at most 1.5 x dist / 42 frames per frame; allow the follow's catch-up
    assert.ok(r.maxStep < 0.08 * dist, `${x} -> ${y}: step ${r.maxStep.toFixed(1)} px of ${dist.toFixed(0)}`);
    assert.ok(r.last < 0.5, `${x} -> ${y}: at rest at the end (${r.last.toFixed(2)})`);
  }
});

t("hand-over: frame() aims at handoverTarget while the follow kind changes", () => {
  const src = readFileSync(new URL("../scripts/tiltshift.mjs", import.meta.url), "utf8");
  assert.match(src, /if \(t < 1 && st\.fromKind !== followKind\) tg = handoverTarget\(target\(st\.fromKind, W, H\), tg, t, ground\);/);
  assert.match(src, /st\.fromKind = st\.attached \? st\.kind :/);
});

console.log(`test-tiltshift: ${n} ok`);
