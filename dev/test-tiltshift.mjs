// node dev/test-tiltshift.mjs — the tilt-shift's pure parts (scripts/tiltshift-core.mjs) and its language keys.
// The shader against its JS twin (cocAt): dev/check-tiltshift-shader.mjs (needs a GPU browser).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  softHeight, softAt, SOURCES, SOURCE_IDS, STRENGTHS, STRENGTH_IDS, LEGACY, LEGACY_IDS, WORLD_CHOICES, SCENE_CHOICES, SCENE_STRENGTHS, NUMERIC, QUALITY, MAX_TAPS, TILT_FLAG,
  TILT_STRENGTH_FLAG, TILT_DEFAULT, TILT_STRENGTH_DEFAULT, decideTilt, sceneChoice, worldChoice, migrateWorld, migrateSceneFlag, lookId, paramsOf, neutralOf,
  mixParams, cocAt, axisOf, sigmaMax, BLUR_SHARE, handoverTarget, TRANS_MS
} from "../scripts/tiltshift-core.mjs";
import { follow } from "../scripts/light.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

/** Every look: each source x each strength. */
const LOOKS = SOURCE_IDS.flatMap((src) => STRENGTH_IDS.map((str) => [src, str]));

t("sources and strengths: complete, distinct ids, sane ranges; every look's numbers", () => {
  assert.deepEqual([...SOURCE_IDS], ["camera", "mouse", "token"]);
  assert.deepEqual([...STRENGTH_IDS], ["minimal", "gentle", "medium", "strong", "cinematic"]);
  for (const id of SOURCE_IDS) {
    const s = SOURCES[id];
    assert.ok(["centre", "cursor", "token"].includes(s.follow) && (s.spot === 0 || s.spot === 1) && (s.fh === 0 || s.fh === 1), id);
    assert.ok(s.tau >= 0 && s.aspect > 0 && s.bandK > 0 && s.rampK > 0, id);
  }
  assert.deepEqual(SOURCE_IDS.map((id) => SOURCES[id].follow), ["centre", "cursor", "token"], "one source per follow");
  for (const [src, str] of LOOKS) {
    const p = paramsOf(src, str);
    for (const k of NUMERIC) assert.ok(Number.isFinite(p[k]), `${src}.${str}.${k}`);
    assert.ok(p.band > 0 && p.band < 0.5 && p.ramp > 0 && p.blur > 0 && p.aniso > 0 && p.aspect > 0, `${src}.${str}`);
    assert.equal(p.spot, SOURCES[src].spot); assert.equal(p.fh, SOURCES[src].fh); assert.equal(p.tau, SOURCES[src].tau);
    near(p.band, STRENGTHS[str].band * SOURCES[src].bandK, 1e-12); near(p.blur, STRENGTHS[str].blur, 1e-12); near(p.vig, STRENGTHS[str].vig, 1e-12);
  }
  // the strengths grow: band narrows, blur grows (Cinematic: Strong's blur, its own look)
  const G = STRENGTHS.gentle, M = STRENGTHS.medium, S = STRENGTHS.strong;
  const m = STRENGTHS.minimal;
  assert.ok(m.blur === G.blur / 2 && m.depth === G.depth / 2 && m.band === G.band && m.ramp === G.ramp, "minimal: half of gentle");
  assert.ok(G.band > M.band && M.band > S.band && G.blur < M.blur && M.blur < S.blur, "gentle < medium < strong");
  assert.ok(STRENGTHS.cinematic.vig > S.vig && STRENGTHS.cinematic.angle !== 0, "cinematic: vignette, slanted band");
  assert.deepEqual(WORLD_CHOICES, ["off", ...SOURCE_IDS]);
  assert.deepEqual(SCENE_CHOICES, ["world", "off", ...SOURCE_IDS]);
  assert.deepEqual(SCENE_STRENGTHS, ["world", ...STRENGTH_IDS]);
  for (const q of Object.values(QUALITY)) assert.ok(q.taps <= MAX_TAPS && q.scale > 0 && q.scale <= 1);
  assert.equal(paramsOf("camera", "nope"), null); assert.equal(paramsOf("nope", "gentle"), null);
});

t("the old presets: each is the source + strength closest to it (Kursor: Medium, its band 0.07 -> 0.1 H; Token: its oval kept)", () => {
  assert.deepEqual([...LEGACY_IDS], ["miniature", "gentle", "cursor", "token", "cinematic"]);
  const old = {   // the presets of before 2026-12-06 (tiltshift-core.mjs at edb5279)
    miniature: { band: 0.06, ramp: 0.36, blur: 1.0, sat: 1.32, vig: 0.1, follow: "centre", spot: 0 },
    gentle: { band: 0.16, ramp: 0.4, blur: 0.45, sat: 1.04, vig: 0, follow: "centre", spot: 0 },
    cursor: { band: 0.07, ramp: 0.34, blur: 0.8, sat: 1.12, vig: 0.05, follow: "cursor", spot: 0 },
    token: { band: 0.13, ramp: 0.4, blur: 0.85, sat: 1.1, vig: 0.18, follow: "token", spot: 1 },
    cinematic: { band: 0.05, ramp: 0.3, blur: 1.0, sat: 0.92, vig: 0.32, follow: "centre", spot: 0 }
  };
  for (const id of LEGACY_IDS) {
    const { source, strength } = LEGACY[id], p = paramsOf(id), o = old[id];
    assert.deepEqual(p, paramsOf(source, strength), `${id}: paramsOf(old id) = its look`);
    assert.equal(SOURCES[source].follow, o.follow, id); assert.equal(p.spot, o.spot, id);
    for (const k of ["band", "ramp", "blur"]) assert.ok(Math.abs(p[k] - o[k]) <= 0.45 * o[k], `${id}.${k} ${p[k]} vs ${o[k]}`);
  }
  // unchanged: the default (Gentle), Miniature = Strong, Cinematic
  for (const id of ["gentle", "miniature", "cinematic"]) for (const k of ["band", "ramp", "blur", "sat", "vig"]) near(paramsOf(id)[k], old[id][k], 1e-12, `${id}.${k}`);
  near(paramsOf("token").band, old.token.band, 1e-9, "token: the oval as big as before");
});

t("decision: world default, the scene's source and strength each win, off for me only when allowed (GM always)", () => {
  assert.deepEqual(decideTilt({}), { id: null, source: "off", strength: "gentle", why: "world" });
  assert.equal(decideTilt({ world: TILT_DEFAULT, strength: TILT_STRENGTH_DEFAULT }).id, "camera.gentle", "the world default = the old Gentle");
  assert.deepEqual(decideTilt({ world: "mouse", strength: "strong" }), { id: "mouse.strong", source: "mouse", strength: "strong", why: "" });
  assert.deepEqual(decideTilt({ world: "camera", flag: { [TILT_FLAG]: "off" } }), { id: null, source: "off", strength: "gentle", why: "scene" });
  assert.equal(decideTilt({ world: "off", flag: { [TILT_FLAG]: "token", [TILT_STRENGTH_FLAG]: "world" } }).id, "token.gentle");
  assert.equal(decideTilt({ world: "mouse", strength: "medium", flag: { [TILT_FLAG]: "world", [TILT_STRENGTH_FLAG]: "cinematic" } }).id, "mouse.cinematic", "scene strength only");
  assert.equal(decideTilt({ world: "mouse", strength: "medium", flag: { [TILT_FLAG]: "token", [TILT_STRENGTH_FLAG]: "world" } }).id, "token.medium", "scene source only");
  assert.deepEqual(decideTilt({ world: "junk" }).id, null, "junk world value = off");
  assert.equal(decideTilt({ world: "camera", strength: "junk" }).id, "camera.gentle", "junk strength = the default");
  assert.deepEqual(sceneChoice({ [TILT_FLAG]: "junk", [TILT_STRENGTH_FLAG]: "junk" }), { source: "world", strength: "world" }, "junk scene values = as the world");
  assert.deepEqual(sceneChoice(null), { source: "world", strength: "world" });
  assert.equal(lookId("token", "strong"), "token.strong");
  // a player's "off for me": only when the world lets players opt out; a GM's always
  assert.equal(decideTilt({ world: "mouse", clientOff: true, optOut: true }).why, "client");
  assert.equal(decideTilt({ world: "mouse", clientOff: true, optOut: false }).id, "mouse.gentle");
  assert.equal(decideTilt({ world: "mouse", clientOff: true, optOut: false, isGM: true }).why, "client");
});

t("old stored values: read as their look everywhere, rewritten once (world strength always written, scenes with an old preset)", () => {
  // world: an old world has only the source setting (a preset id) and no stored strength
  for (const id of LEGACY_IDS) {
    assert.deepEqual(worldChoice(id, "gentle", false), LEGACY[id], `world ${id} (no strength stored)`);
    assert.equal(decideTilt({ world: id, strength: "gentle", strengthStored: false }).id, lookId(LEGACY[id].source, LEGACY[id].strength), id);
    assert.deepEqual(migrateWorld(id, false), LEGACY[id], `migrate world ${id}`);
  }
  // "token" is a source too: once a strength is stored it is the Token source with that strength
  assert.equal(decideTilt({ world: "token", strength: "strong", strengthStored: true }).id, "token.strong");
  assert.equal(migrateWorld("token", true), null);
  // the other old ids are never sources: still read as the old look (a stored strength does not change them)
  assert.equal(decideTilt({ world: "miniature", strength: "gentle", strengthStored: true }).id, "camera.strong");
  assert.deepEqual(migrateWorld("cursor", true), LEGACY.cursor);
  // a new world (nothing stored): the strength is written once with the default, the source left
  assert.deepEqual(migrateWorld("camera", false), { source: "camera", strength: "gentle" });
  assert.deepEqual(migrateWorld("off", false), { source: "off", strength: "gentle" });
  assert.equal(migrateWorld("mouse", true), null);
  // scenes: an old preset (no strength flag next to it) = both, and wins over the world like before
  for (const id of LEGACY_IDS) {
    assert.deepEqual(sceneChoice({ [TILT_FLAG]: id }), LEGACY[id], `scene ${id}`);
    assert.equal(decideTilt({ world: "mouse", strength: "gentle", flag: { [TILT_FLAG]: id } }).id, lookId(LEGACY[id].source, LEGACY[id].strength));
    assert.deepEqual(migrateSceneFlag({ [TILT_FLAG]: id, other: 1 }), { [TILT_FLAG]: LEGACY[id].source, [TILT_STRENGTH_FLAG]: LEGACY[id].strength });
  }
  assert.deepEqual(sceneChoice({ [TILT_FLAG]: "token", [TILT_STRENGTH_FLAG]: "world" }), { source: "token", strength: "world" }, "new token flag");
  for (const fl of [null, {}, { [TILT_FLAG]: "world" }, { [TILT_FLAG]: "off" }, { [TILT_FLAG]: "token", [TILT_STRENGTH_FLAG]: "world" }, { [TILT_FLAG]: "mouse" }]) {
    assert.equal(migrateSceneFlag(fl), null, JSON.stringify(fl));
  }
  // after the rewrite every old value reads the same as before it
  for (const id of LEGACY_IDS) {
    const m = migrateSceneFlag({ [TILT_FLAG]: id });
    assert.equal(decideTilt({ world: "camera", flag: m }).id, decideTilt({ world: "camera", flag: { [TILT_FLAG]: id } }).id, id);
    const w = migrateWorld(id, false);
    assert.equal(decideTilt({ world: w.source, strength: w.strength }).id, decideTilt({ world: id, strengthStored: false }).id, id);
  }
});

t("hand-over: mixParams eases every number, ends exactly on the target; neutral blurs nothing", () => {
  const a = paramsOf("camera", "strong"), b = paramsOf("token", "medium");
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
  for (const [src, str] of LOOKS) {
    const p = paramsOf(src, str), id = lookId(src, str);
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
  const H = 1080, f = { x: 960, y: 540 }, p = paramsOf("camera", "strong");
  const inBand = { x: 960, y: 540 }, near_ = { x: 960, y: 540 + 0.2 * H }, far = { x: 960, y: 540 - 0.2 * H };
  assert.ok(cocAt(inBand, f, p, H, 0.8, 0) > cocAt(inBand, f, p, H, 0, 0), "a tall thing in the band blurs");
  assert.ok(cocAt(near_, f, p, H, 0.6, 0) > cocAt(near_, f, p, H, 0, 0), "near side: raised = more blur");
  assert.ok(cocAt(far, f, p, H, 0.6, 0) < cocAt(far, f, p, H, 0, 0), "far side: raised = less blur");
  // rack focus: the focal plane at the roof's height keeps that roof sharp
  const s = paramsOf("token", "medium");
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
  const H = 1000, f = { x: 500, y: 500 }, tilted = { ...paramsOf("camera", "cinematic"), angle: 90 };
  // a band turned by 90 degrees: sharp along the vertical line, blurred left / right
  assert.equal(cocAt({ x: 500, y: 100 }, f, tilted, H), 0);
  assert.ok(cocAt({ x: 100, y: 500 }, f, tilted, H) > 0.5);
  // the spot is an ellipse `aspect` times wider than high
  const s = paramsOf("token", "strong"), d = 0.25 * H;
  assert.ok(cocAt({ x: 500 + d, y: 500 }, f, s, H) < cocAt({ x: 500, y: 500 + d }, f, s, H));
});

t("lang: every key the tilt-shift uses exists in en and pl; the old preset keys are gone", () => {
  const load = (l) => JSON.parse(readFileSync(new URL(`../lang/${l}.json`, import.meta.url), "utf8"));
  const en = load("en"), pl = load("pl");
  const src = readFileSync(new URL("../scripts/tiltshift.mjs", import.meta.url), "utf8");
  const keys = new Set([...src.matchAll(/"(MMPX\.[A-Za-z.]+[A-Za-z])"/g)].map((m) => m[1]));
  for (const m of src.matchAll(/T\("([A-Za-z]+)"\)/g)) keys.add(`MMPX.Tilt.${m[1]}`);
  for (const k of SCENE_CHOICES) keys.add(`MMPX.Tilt.Source.${k}`);
  for (const k of SCENE_STRENGTHS) keys.add(`MMPX.Tilt.Strength.${k}`);
  for (const k of SOURCE_IDS) keys.add(`MMPX.Tilt.AboutSource.${k}`);
  for (const k of STRENGTH_IDS) keys.add(`MMPX.Tilt.AboutStrength.${k}`);
  for (const k of keys) { assert.ok(k in en, `en ${k}`); assert.ok(k in pl, `pl ${k}`); }
  for (const o of [en, pl]) for (const k of Object.keys(o)) assert.ok(!/^MMPX\.Tilt\.(Preset|About)\.|^MMPX\.Tilt\.Scene$/.test(k), `stale ${k}`);
  // a key that is a string must not also be a parent of others (Foundry expands the dotted keys into objects)
  for (const o of [en, pl]) for (const k of Object.keys(o)) if (k.startsWith("MMPX.Tilt")) assert.ok(!Object.keys(o).some((x) => x.startsWith(`${k}.`)), `${k} is a parent`);
  // the Polish names (owner: closest word, fewer words)
  assert.deepEqual(SOURCE_IDS.map((k) => pl[`MMPX.Tilt.Source.${k}`]), ["Kamera", "Mysz", "Token"]);
  assert.deepEqual(STRENGTH_IDS.map((k) => pl[`MMPX.Tilt.Strength.${k}`]), ["Minimalna", "Łagodna", "Średnia", "Mocna", "Kinowa"]);
  assert.equal(pl["MMPX.Tilt.SourceLabel"], "Źródło"); assert.equal(pl["MMPX.Tilt.StrengthLabel"], "Siła");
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
  const from = (LEGACY[fromId] ? paramsOf(fromId) : paramsOf(...fromId.split("."))), to = (LEGACY[toId] ? paramsOf(toId) : paramsOf(...toId.split("."))), centre = { x: 640, y: 360, h: null }, far = { x: 1100, y: 600, h: 0.6 };
  const kindOf = (id) => SOURCES[LEGACY[id]?.source ?? id.split(".")[0]].follow, tgOf = (k) => (k === "centre" ? centre : far);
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
t("hand-over: the focus point glides (no jump) when the source changes, whatever the strength does meanwhile", () => {
  const dist = Math.hypot(1100 - 640, 600 - 360);
  const eased = (a, b, t) => handoverTarget(a, b, t, 0.3);
  // the bug (2026-12-04): aiming straight at the new target with the eased tau ~0 at the start = the whole way in one frame
  assert.ok(handoverSteps("miniature", "cursor", (a, b) => b).maxStep > 0.9 * dist, "old behaviour jumped");
  const pairs = [["miniature", "cursor"], ["gentle", "token"], ["cursor", "cinematic"], ["token", "miniature"], ["cursor", "token"]];
  // every source change with the strength kept, and with it changed at the same time
  for (const a of SOURCE_IDS) for (const b of SOURCE_IDS) if (a !== b) for (const [sa, sb] of [["gentle", "gentle"], ["strong", "strong"], ["gentle", "cinematic"], ["cinematic", "medium"]]) pairs.push([lookId(a, sa), lookId(b, sb)]);
  for (const [x, y] of pairs) {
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
  assert.match(src, /const followKind = \(st\.off \? null : SOURCES\[st\.source\]\?\.follow\) \?\? "centre";/);
});

// ------------------------------------------------------------------ the zoom (owner 2026-12-04: artistic curves per preset)

const Z = await import("../scripts/tiltshift-core.mjs");
const { ZOOM_ROWS, ZOOM_CURVES, ZOOM_NUMERIC, ZOOM_TAU, TILT_ZOOM_FLAG, TILT_FLAGS, zoomRows, zoomScale, decideZoom, zoomChoice } = Z;
// (a strength's curve: the same for every source; read through the Camera source)
const zAt = (id, rows, w = 1) => zoomScale(paramsOf("camera", id), Math.log(rows), w);

t("zoom: rows normalise the camera (Foundry's max zoom = 3 rows on any grid), bad input = play", () => {
  // board.mjs: max scale = min(W / gx, H / gy) / 3 -> on a landscape screen H / (scale x grid) = 3
  for (const [g, H] of [[100, 1080], [350, 1080], [50, 2160], [140, 720]]) near(zoomRows((H / g) / 3, g, H), 3, 1e-9, `grid ${g}`);
  near(zoomRows(1, 100, 1080), 10.8, 1e-9);
  near(zoomRows(-0.5, 100, 1000), 20, 1e-9, "a mirrored stage: |scale|");
  for (const bad of [[0, 100, 1080], [NaN, 100, 1080], [1, 0, 1080], [1, undefined, 1080]]) assert.equal(zoomRows(...bad), ZOOM_ROWS[2], String(bad));
});

t("zoom: every strength has a curve (every source the same); play (12 rows) is the strength as drawn; the ends clamp", () => {
  assert.deepEqual(Object.keys(ZOOM_CURVES).sort(), [...STRENGTH_IDS].sort());
  for (const [src, str] of LOOKS) assert.deepEqual(zoomScale(paramsOf(src, str), Math.log(5)), zAt(str, 5), `${src}.${str}`);
  for (const id of STRENGTH_IDS) {
    for (const part of ["band", "ramp", "blur"]) {
      const c = ZOOM_CURVES[id][part];
      assert.equal(c.length, ZOOM_ROWS.length, `${id}.${part}`);
      assert.ok(c.every((v) => v > 0), `${id}.${part} > 0`);
      assert.equal(c[2], 1, `${id}.${part}: x 1 at play`);
    }
    const p = zAt(id, 12);
    for (const part of ["band", "ramp", "blur"]) near(p[part], 1, 1e-12, `${id}.${part} at 12 rows`);
    // anchors are hit, the curve is flat past both ends
    ZOOM_ROWS.forEach((r, i) => { const s = zAt(id, r); near(s.band, ZOOM_CURVES[id].band[i], 1e-12); near(s.blur, ZOOM_CURVES[id].blur[i], 1e-12); });
    assert.deepEqual(zAt(id, 1), zAt(id, 3), `${id}: closer than max zoom = max zoom`);
    assert.deepEqual(zAt(id, 200), zAt(id, 24), `${id}: farther than the overview = the overview`);
  }
});

t("zoom: the artistic shape - far = stronger miniature, close = wide band and almost no blur (Kinowa: gentle)", () => {
  for (const id of ["gentle", "medium", "strong"]) {
    const close = zAt(id, 3), far = zAt(id, 24);
    assert.ok(close.band >= 2 && close.blur <= 0.2, `${id} close: ${JSON.stringify(close)}`);
    assert.ok(far.band < 1 && far.blur > 1, `${id} far: ${JSON.stringify(far)}`);
    // the absolute look at max zoom: the sharp zone at least ~ a third of the screen height, the blur sigma at most ~2 px at 1080
    for (const src of SOURCE_IDS) {
      const P = paramsOf(src, id);
      assert.ok(2 * P.band * close.band >= 0.3, `${src}.${id}: sharp zone at max zoom ${(2 * P.band * close.band).toFixed(2)} H`);
      assert.ok(P.blur * close.blur * BLUR_SHARE * 1080 <= 2, `${src}.${id}: sigma at max zoom`);
    }
  }
  // far, the stronger strength stays the stronger one (narrower band, more blur)
  const farOf = (id) => ({ band: STRENGTHS[id].band * zAt(id, 24).band, blur: STRENGTHS[id].blur * zAt(id, 24).blur });
  assert.ok(farOf("strong").band < farOf("medium").band && farOf("medium").band < farOf("gentle").band, "far: bands");
  assert.ok(farOf("strong").blur > farOf("medium").blur && farOf("medium").blur > farOf("gentle").blur, "far: blur");
  // and at every zoom in between (the curves never cross the ladder)
  for (let r = 3; r <= 30; r *= 1.1) {
    const at = (id) => ({ band: STRENGTHS[id].band * zAt(id, r).band, blur: STRENGTHS[id].blur * zAt(id, r).blur });
    assert.ok(at("strong").band <= at("medium").band && at("medium").band <= at("gentle").band, `bands at ${r.toFixed(1)} rows`);
    assert.ok(at("strong").blur >= at("medium").blur - 1e-9 && at("medium").blur >= at("gentle").blur - 1e-9, `blur at ${r.toFixed(1)} rows`);
  }
  const k = ZOOM_CURVES.cinematic;
  for (const part of ["band", "ramp", "blur"]) for (const v of k[part]) assert.ok(v >= 0.7 && v <= 1.45, `cinematic ${part} ${v}`);
});

t("zoom: smooth and monotone over the whole range (no step, no bump through an anchor)", () => {
  for (const id of STRENGTH_IDS) for (const part of ["band", "ramp", "blur"]) {
    const c = ZOOM_CURVES[id][part], inc = c[3] >= c[0];
    let prev = null, prevD = null, maxJump = 0, maxKink = 0;
    // 1% zoom steps from 2 to 60 rows: a 5% wheel step is 5 of them
    for (let lr = Math.log(2); lr <= Math.log(60); lr += 0.01) {
      const v = zoomScale(paramsOf("camera", id), lr)[part];
      if (prev !== null) {
        const d = v - prev;
        assert.ok(inc ? d >= -1e-12 : d <= 1e-12, `${id}.${part} not monotone at ${Math.exp(lr).toFixed(2)} rows`);
        maxJump = Math.max(maxJump, Math.abs(d));
        if (prevD !== null) maxKink = Math.max(maxKink, Math.abs(d - prevD));
        prevD = d;
      }
      prev = v;
    }
    const span = Math.max(...c) - Math.min(...c);
    assert.ok(maxJump <= 0.035 * Math.max(span, 0.01) + 1e-9, `${id}.${part}: a 1% zoom step moves ${maxJump.toFixed(4)} (span ${span})`);
    // C1: the slope never changes abruptly between two 1% steps
    assert.ok(maxKink <= 0.004 * Math.max(span, 0.01) + 1e-9, `${id}.${part}: kink ${maxKink.toFixed(5)}`);
  }
});

t("zoom: the GM's switch weighs the curve (0 = as drawn), a hand-over eases one curve into the next", () => {
  for (const id of STRENGTH_IDS) {
    const s0 = zAt(id, 3, 0), s5 = zAt(id, 3, 0.5), s1 = zAt(id, 3, 1);
    for (const part of ["band", "ramp", "blur"]) { near(s0[part], 1, 1e-12); near(s5[part], (1 + s1[part]) / 2, 1e-12); }
  }
  assert.deepEqual(zoomScale(null, Math.log(3)), { band: 1, ramp: 1, blur: 1 }, "no parameters: as drawn");
  assert.deepEqual(zoomScale(paramsOf("camera", "strong"), NaN), { band: 1, ramp: 1, blur: 1 }, "no zoom: as drawn");
  // paramsOf carries the curves as eased numbers; neutralOf keeps them (only the strength fades)
  const a = paramsOf("camera", "strong"), b = paramsOf("token", "cinematic");
  for (const k of ZOOM_NUMERIC) { assert.ok(Number.isFinite(a[k]) && Number.isFinite(b[k]), k); assert.equal(neutralOf(a)[k], a[k], k); }
  const mid = mixParams(a, b, 0.5), e = Z.ease(0.5);
  near(zoomScale(mid, Math.log(3)).band, ZOOM_CURVES.strong.band[0] + (ZOOM_CURVES.cinematic.band[0] - ZOOM_CURVES.strong.band[0]) * e, 1e-12, "anchor eased");
  assert.ok(ZOOM_TAU > 0 && ZOOM_TAU < 0.5);
});

t("zoom: the decision - world switch (default on), the scene's on / off wins, junk = as the world", () => {
  assert.equal(decideZoom({}), true);
  assert.equal(decideZoom({ world: false }), false);
  assert.equal(decideZoom({ world: false, flag: { [TILT_ZOOM_FLAG]: "on" } }), true);
  assert.equal(decideZoom({ world: true, flag: { [TILT_ZOOM_FLAG]: "off" } }), false);
  assert.equal(decideZoom({ world: true, flag: { [TILT_ZOOM_FLAG]: "world" } }), true);
  assert.equal(zoomChoice({ [TILT_ZOOM_FLAG]: "junk" }), "world");
  assert.equal(zoomChoice(null), "world");
  assert.ok(TILT_FLAGS.includes(TILT_FLAG) && TILT_FLAGS.includes(TILT_STRENGTH_FLAG) && TILT_FLAGS.includes(TILT_ZOOM_FLAG));
});

t("zoom: frame() scales band, ramp and blur by the followed zoom; main.mjs leaves both tilt flags alone; lang keys", () => {
  const src = readFileSync(new URL("../scripts/tiltshift.mjs", import.meta.url), "utf8");
  assert.match(src, /follow\(\{ x: st\.zl, y: 0 \}, \{ x: lr, y: 0 \}, dt, ZOOM_TAU\)/);
  assert.match(src, /const sigma = sigmaMax\(c, H\) \* zs\.blur/);
  assert.match(src, /c\.band \* zs\.band \* H/);
  assert.match(src, /c\.ramp \* zs\.ramp \* H/);
  const main = readFileSync(new URL("../scripts/main.mjs", import.meta.url), "utf8");
  assert.match(main, /!TILT_FLAGS\.includes\(k\)/);
  for (const l of ["en", "pl"]) {
    const o = JSON.parse(readFileSync(new URL(`../lang/${l}.json`, import.meta.url), "utf8"));
    for (const k of ["MMPX.Settings.TiltZoom.Name", "MMPX.Settings.TiltZoom.Hint", "MMPX.Tilt.Zoom", "MMPX.Tilt.ZoomHint", ...Z.ZOOM_CHOICES.map((c) => `MMPX.Tilt.ZoomChoice.${c}`)]) assert.ok(o[k], `${l} ${k}`);
  }
});

t("softened height: thin walls fade, a large roof keeps its height, the same uv", () => {
  const w = 400, h = 200, q = new Uint8Array(w * h).fill(60);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x >= 100 && x < 106) q[y * w + x] = 240; else if (x >= 200) q[y * w + x] = 200;
  const s = softHeight(q, w, h, 40);
  assert.deepEqual([s.w, s.h], [10, 5]);
  assert.ok(softAt(s, 103 / w, 0.5) < 90, "a 6 texel wall barely raises it");
  assert.equal(Math.round(softAt(s, 320 / w, 0.5)), 200);
  assert.equal(softAt(s, 1.01, 0.5), null);
  // no step between neighbouring texels
  for (let x = 1; x < w; x++) assert.ok(Math.abs(softAt(s, (x + 0.5) / w, 0.5) - softAt(s, (x - 0.5) / w, 0.5)) <= 3, `step at ${x}`);
});

t("canvas edge: pass 2 premultiplies each texel before mixing where a tap is partly covered (pixels: check-tiltshift-shader)", () => {
  const src = readFileSync(new URL("../scripts/tiltshift.mjs", import.meta.url), "utf8");
  assert.match(src, /vec4 pm\(ivec2 i\)\{ vec4 c = texelFetch\(uSampler,[^\n]*vec4\(c\.rgb \* c\.a, c\.a\); \}/);
  assert.match(src, /mix\(mix\(pm\(i\), pm\(i \+ ivec2\(1, 0\)\), f\.x\), mix\(pm\(i \+ ivec2\(0, 1\)\), pm\(i \+ ivec2\(1, 1\)\), f\.x\), f\.y\)/);
});

console.log(`test-tiltshift: ${n} ok`);
