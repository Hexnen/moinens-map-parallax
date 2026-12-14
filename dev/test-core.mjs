// node dev/test-core.mjs — the pure math of the map parallax (scripts/core.mjs): lean, cap, shift, ground, steps, the march,
// depth size, alignment transform, switches.
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import {
  leanAt, leanFor, sourceAt, shiftOf, kFor, capPx, stepsFor, marchHeight, groundMode, snapFloor, quantize, depthSize, cleanAlign,
  drawTransform, mapToDepth, cornerError, fadeAt, cleanFlag, decide, depthCandidates, cleanNumber, K_PER_STRENGTH, MAX_STEPS, MIN_STEPS,
  STRENGTH_RANGE, mapKey, autoEntryOf, pickAlign, foreignSidecar, sceneMapSrc, cleanViewpoint, leanCentre
} from "../scripts/core.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

t("lean: zero at the centre, grows away from it, k*zoom*(s-c)", () => {
  const c = { x: 960, y: 540 };
  assert.deepEqual(leanAt(c, c, 0.09, 1, 1e9), { x: 0, y: 0 });
  const l = leanAt({ x: 1060, y: 540 }, c, 0.09, 2, 1e9);
  near(l.x, 0.09 * 2 * 100); near(l.y, 0);
  const l2 = leanAt({ x: 860, y: 440 }, c, 0.1, 1, 1e9);
  near(l2.x, -10); near(l2.y, -10);
});

t("cap: the lean never exceeds the cap, direction kept", () => {
  const c = { x: 0, y: 0 };
  const l = leanAt({ x: 3000, y: 4000 }, c, 0.1, 1, 65);
  near(Math.hypot(l.x, l.y), 65, 1e-9); near(l.x / l.y, 3 / 4, 1e-12);
  const small = leanAt({ x: 30, y: 40 }, c, 0.1, 1, 65);
  near(Math.hypot(small.x, small.y), 5);
  assert.deepEqual(leanAt({ x: 5, y: 5 }, c, 0.1, 1, 0), { x: 0, y: 0 });
  near(capPx(0.06, 1920, 1080), 64.8); near(capPx(0.06, 2560, 1440), 86.4);
});

t("ground never moves; higher leans outward, pits inward", () => {
  const s = { x: 1500, y: 300 }, c = { x: 960, y: 540 }, lean = leanAt(s, c, 0.09, 1, 64.8);
  const src = sourceAt(s, lean, 0.33, 0.33), sh0 = shiftOf(lean, 0.33, 0.33);
  assert.ok(src.x === s.x && src.y === s.y && sh0.x === 0 && sh0.y === 0);
  const up = shiftOf(lean, 0.8, 0.33), down = shiftOf(lean, 0.1, 0.33);
  assert.ok(up.x > 0 && up.y < 0, "roof leans away from the centre (right-up of centre -> right-up)");
  assert.ok(down.x < 0 && down.y > 0, "a pit moves towards the centre");
  near(Math.hypot(up.x, up.y), Math.hypot(lean.x, lean.y) * 0.47, 1e-9);
});

t("k: strength, grid scale, fade", () => {
  near(kFor(0.5), 0.09); near(kFor(1, 200), 2 * K_PER_STRENGTH); near(kFor(0.5, 100, 0.5), 0.045); near(kFor(2), K_PER_STRENGTH);
  assert.equal(kFor(0.5, 100, 0), 0);
});

t("lean of a frame: linear over the whole screen, never clamped per pixel (no lens in the middle, owner 2026-12-06)", () => {
  const sw = 1920, sh = 1080, c = { x: sw / 2, y: sh / 2 }, base = { strength: 0.5, grid: 100, capShare: 0.06, sw, sh };
  // far out: k * zoom as before (the corner leans less than the cap)
  const far = leanFor({ ...base, zoom: 0.5 });
  near(far.kz, 0.045); near(far.cap, 64.8);
  for (const zoom of [1, 2, 3, 5]) {
    const f = leanFor({ ...base, zoom });
    assert.ok(f.kz <= kFor(0.5, 100) * zoom + 1e-12, `zoom ${zoom}: never stronger than k * zoom`);
    // every pixel of the screen: |L| / |s - c| is one number (the magnification of a raised plane is the same everywhere)
    for (const s of [{ x: c.x + 50, y: c.y }, { x: c.x + 300, y: c.y - 200 }, { x: 0, y: 0 }, { x: sw, y: sh }, { x: 0, y: sh / 2 }]) {
      const L = leanAt(s, c, f.kz, 1, f.cap), r = Math.hypot(s.x - c.x, s.y - c.y);
      near(Math.hypot(L.x, L.y) / r, f.kz, 1e-9, `zoom ${zoom} at ${s.x},${s.y}`);
    }
    near(f.kz * Math.hypot(sw, sh) / 2, Math.min(f.cap, kFor(0.5, 100) * zoom * Math.hypot(sw, sh) / 2), 1e-9, "the corner reaches the cap at most");
  }
  // the fade / ramp scales both; 0 = nothing
  const h = leanFor({ ...base, zoom: 3, amount: 0.5 }), one = leanFor({ ...base, zoom: 3 });
  near(h.kz, one.kz / 2); near(h.cap, one.cap / 2);
  assert.deepEqual(leanFor({ ...base, zoom: 3, amount: 0 }), { kz: 0, cap: 0 });
  assert.equal(leanFor({ ...base, zoom: 3, capShare: 0 }).kz, 0);
  // the same aspect at another resolution: the same kz (a 1440p screen leans like a 1080p one)
  near(leanFor({ ...base, zoom: 3, sw: 2560, sh: 1440 }).kz, one.kz, 1e-12);
});

t("viewpoint: the lean centre takes the dot's relative place; the middle is exactly as before; the cap still holds", () => {
  for (const raw of [null, undefined, {}, "x", { x: 0.5, y: 0.5 }, { x: "0.2", y: 0.7 }, { x: NaN, y: 0.2 }]) assert.equal(cleanViewpoint(raw), null);
  assert.deepEqual(cleanViewpoint({ x: -1, y: 0.7 }), { x: 0, y: 0.7 });
  for (const [sw, sh] of [[1920, 1080], [1280, 800], [1366, 657], [801, 1333]]) {
    const base = { strength: 0.5, grid: 100, capShare: 0.06, sw, sh }, mid = leanCentre(null, sw, sh);
    assert.deepEqual(mid, { x: sw / 2, y: sh / 2 });
    for (const zoom of [0.2, 0.7, 1, 3]) assert.deepEqual(leanFor({ ...base, zoom, centre: mid }), leanFor({ ...base, zoom }));
    const c = leanCentre({ x: 0.3, y: 0.8 }, sw, sh);
    assert.deepEqual(c, { x: sw * 0.3, y: sh * 0.8 });
    for (const zoom of [0.2, 1, 3]) {
      const f = leanFor({ ...base, zoom, centre: c });
      // no pixel is clamped (L linear over the whole screen), and no corner leans more than the cap
      for (const s of [{ x: 0, y: 0 }, { x: sw, y: 0 }, { x: 0, y: sh }, { x: sw, y: sh }]) assert.ok(f.kz * Math.hypot(s.x - c.x, s.y - c.y) <= f.cap + 1e-9);
      // what the viewpoint adds is one and the same tilt everywhere: -kz (c - middle)
      for (const s of [{ x: 0, y: 0 }, { x: sw * 0.9, y: sh * 0.4 }]) {
        const a = leanAt(s, c, f.kz, 1, f.cap), m = leanAt(s, mid, f.kz, 1, 1e9);
        near(a.x - m.x, -f.kz * (c.x - mid.x)); near(a.y - m.y, -f.kz * (c.y - mid.y));
      }
    }
  }
  // a dot below the middle: a roof in the middle of the screen leans up
  const c = leanCentre({ x: 0.5, y: 0.7 }, 1920, 1080), L = leanAt({ x: 960, y: 540 }, c, 0.05, 1, 100);
  assert.ok(L.x === 0 && L.y < 0);
});

t("steps: none for sub-pixel travel, ~1 per 1.5 texels, bounded", () => {
  assert.equal(stepsFor(0.01, 0, 1, 1), 0);
  assert.equal(stepsFor(17, 0.2, 0.8, 1), Math.ceil(10.2 / 1.5) + MIN_STEPS);
  assert.equal(stepsFor(1000, 0, 1, 1), MAX_STEPS);
  assert.equal(stepsFor(0.2, 0.3, 0.31, 1), 0);
  assert.ok(stepsFor(64.8, 0.22, 0.85, 0.5) <= stepsFor(64.8, 0.22, 0.85, 1));
});

t("march: flat ground returns the ground exactly; a roof is found at its height", () => {
  const g = 0.3;
  const flat = () => g;
  const s = { x: 100, y: 100 }, lean = { x: 40, y: 0 };
  const n = stepsFor(40, 0.3, 0.9, 1);
  near(marchHeight(flat, s, lean, g, 0.3, 0.9, n), g, 0.6 / n / 32, "flat");
  // roof of height 0.8 on x in [80, 120]
  const H = (p) => (p.x >= 80 && p.x <= 120 ? 0.8 : g);
  const h = marchHeight(H, s, lean, g, 0.3, 0.8, stepsFor(40, 0.3, 0.8, 1));
  near(h, 0.8, 1e-9, "on the roof (centre of the roof reads the roof)");
  // a ground pixel beside the roof, on the side the roof leans INTO: the lean is +x, so the roof's content shows up to
  // 0.5*40 = 20 px further right: x = 130 reads x = 130 - 40*(0.8-0.3) = 110 -> roof
  const h2 = marchHeight(H, { x: 130, y: 100 }, lean, g, 0.3, 0.8, stepsFor(40, 0.3, 0.8, 1));
  near(h2, 0.8, 1e-9, "covered by the leaning roof");
  // far from the roof: ground
  const h3 = marchHeight(H, { x: 300, y: 100 }, lean, g, 0.3, 0.8, stepsFor(40, 0.3, 0.8, 1));
  near(h3, g, 0.02, "open ground");
  const src = sourceAt({ x: 300, y: 100 }, lean, h3, g);
  assert.ok(Math.abs(src.x - 300) < 1, "open ground reads within a pixel of itself");
});

t("ground: histogram mode; floor snap pulls only the floor band", () => {
  const v = new Float32Array(1000);
  for (let i = 0; i < 1000; i++) v[i] = i < 600 ? 0.333 : (i % 7) / 7;
  near(groundMode(v), (Math.floor(0.333 * 128) + 0.5) / 128, 1e-9);
  near(snapFloor(0.32, 0.3), 0.3); near(snapFloor(0.3, 0.3), 0.3);
  near(snapFloor(0.7, 0.3), 0.7); near(snapFloor(0.12, 0.3), 0.12);
  const mid = snapFloor(0.365, 0.3);
  assert.ok(mid > 0.3 && mid < 0.365, "ramp between the bands");
  // monotonic in d
  let prev = -1;
  for (let d = 0; d <= 1; d += 0.001) { const s = snapFloor(d, 0.3); assert.ok(s >= prev - 1e-12); prev = s; }
  assert.equal(quantize(1.2), 255); assert.equal(quantize(-1), 0);
});

t("depth size: small maps full, big ones half, cap 4096, light = quarter", () => {
  assert.deepEqual(depthSize(561, 1000), { w: 561, h: 1000, f: 1 });
  assert.deepEqual(depthSize(4320, 7680), { w: 2160, h: 3840, f: 0.5 });
  const big = depthSize(10000, 12000);
  assert.ok(Math.max(big.w, big.h) <= 4096);
  assert.deepEqual(depthSize(4320, 7680, "light"), { w: 1080, h: 1920, f: 0.25 });
  assert.deepEqual(depthSize(736, 1308, "light"), { w: 368, h: 654, f: 0.5 });
  assert.ok(Math.max(...Object.values(depthSize(4320, 7680, "full", 2048)).slice(0, 2)) <= 2048);
});

t("alignment: drawTransform is the inverse of the map->depth convention", () => {
  const W = 561, H = 1000, dw = 939, dh = 1675, tw = 561, th = 1000;
  const al = { sx: 1.033, sy: 1.0065, tx: 10, ty: 2.5 };
  const [a, , , d, e, f] = drawTransform(W, H, dw, dh, tw, th, al);
  for (const [x, y] of [[0, 0], [280, 500], [561, 1000], [17, 900]]) {
    const p = mapToDepth(x, y, W, H, dw, dh, al);       // depth px read at map px (x, y)
    near(a * p.x + e, x * tw / W, 1e-6); near(d * p.y + f, y * th / H, 1e-6);
  }
  const plain = drawTransform(W, H, dw, dh, tw, th, null);
  near(plain[0], tw / dw); near(plain[4], 0, 1e-9);
  const ce = cornerError(al, W, H); near(ce.x, 19.2565, 1e-3); near(ce.y, 5.75, 1e-9);
  assert.equal(cleanAlign({ sx: 5 }), null); assert.equal(cleanAlign(null), null);
  assert.deepEqual(cleanAlign({ sx: "1.01", sy: 0.99, tx: -3 }), { sx: 1.01, sy: 0.99, tx: -3, ty: 0 });
});

t("fade, flags, decisions", () => {
  assert.equal(fadeAt(0), 0); assert.equal(fadeAt(1000), 1); near(fadeAt(500), 0.5);
  const f = cleanFlag({ enabled: true, ground: "", strength: "0.73", cap: 0.5, clean: false, depth: " a/b_depth.webp " });
  assert.equal(f.ground, null); near(f.strength, 0.75); near(f.cap, 0.12); assert.equal(f.clean, false); assert.equal(f.depth, "a/b_depth.webp");
  assert.equal(cleanFlag(null).enabled, false); assert.equal(cleanFlag({}).clean, true);
  const on = { world: true, flag: { enabled: true } };
  assert.equal(decide(on).on, true);
  assert.equal(decide({ ...on, world: false }).why, "world");
  assert.equal(decide({ ...on, flag: {} }).why, "scene");
  assert.equal(decide({ ...on, clientOff: true }).why, "client");
  assert.equal(decide({ ...on, reducedMotion: true }).why, "reducedMotion");
  assert.equal(decide({ ...on, video: true }).why, "video");
  assert.equal(decide({ ...on, flag: { enabled: true, strength: 0 } }).why, "strength");
  near(decide({ ...on, worldStrength: 0.3 }).strength, 0.3); near(decide({ ...on, flag: { enabled: true, cap: 0.08 }, worldCap: 0.03 }).cap, 0.08);
  assert.equal(cleanNumber("x", STRENGTH_RANGE, 0.5), 0.5);
});

t("depth file candidates", () => {
  assert.deepEqual(depthCandidates("worlds/w/maps/industrial-yard.webp"), ["webp", "png", "jpg", "jpeg"].map((e) => `worlds/w/maps/industrial-yard_depth.${e}`));
  assert.deepEqual(depthCandidates("a/b_depth.png"), []);
  assert.deepEqual(depthCandidates(""), []);
  assert.deepEqual(depthCandidates("data:image/png;base64,xx"), []);
  assert.equal(depthCandidates("a/b.webp?x=1")[0], "a/b_depth.webp");
});

t("bughunt r4: auto depth and alignment are per map (levels, a swapped background)", () => {
  const k1 = mapKey("maps/floor1.webp"), k2 = mapKey("maps/floor2.webp");
  assert.match(k1, /^m[0-9a-z]+$/); assert.notEqual(k1, k2); assert.equal(mapKey("maps/floor1.webp?v=3"), k1);
  const A1 = { sx: 1.01, sy: 1, tx: -3, ty: 2, score: 0.5, base: 0.4, auto: true, depth: "maps/floor1_depth.webp" };
  const raw = { align: { sx: 1.2, sy: 1.2, tx: 9, ty: 9 }, auto: { [k1]: { map: "maps/floor1.webp", depth: "maps/floor1_depth.webp", align: A1 } } };
  assert.equal(autoEntryOf(raw, "maps/floor1.webp").depth, "maps/floor1_depth.webp");
  assert.equal(autoEntryOf(raw, "maps/floor2.webp").depth, "", "the other level has its own (none yet)");
  assert.deepEqual(pickAlign(raw, "maps/floor1.webp", "maps/floor1_depth.webp"), { align: { sx: 1.01, sy: 1, tx: -3, ty: 2 }, needsAlign: false });
  // another depth file for the same map (picked in the scene config): measured again; the older scene-wide value meanwhile
  assert.deepEqual(pickAlign(raw, "maps/floor1.webp", "d/floor1_moge3.png"), { align: { sx: 1.2, sy: 1.2, tx: 9, ty: 9 }, needsAlign: true });
  assert.deepEqual(pickAlign(raw, "maps/floor2.webp", "maps/floor2_depth.webp").needsAlign, true);
  assert.deepEqual(pickAlign({}, "maps/floor2.webp", "x.webp"), { align: null, needsAlign: true });
  // a key collision (another map stored under the same key) is not used
  assert.equal(autoEntryOf({ auto: { [k1]: { map: "other.webp", depth: "o_depth.webp" } } }, "maps/floor1.webp").depth, "");
  for (const bad of [null, 3, { auto: "x" }, { auto: { [k1]: 5 } }]) assert.equal(autoEntryOf(bad, "maps/floor1.webp").depth, "");
  // the scene-wide path of older versions: another map's sidecar is stale for this map; a hand-picked file is not
  assert.equal(foreignSidecar("maps/floor1_depth.webp", "maps/floor2.webp"), true);
  assert.equal(foreignSidecar("maps/floor2_depth.png", "maps/floor2.webp"), false);
  assert.equal(foreignSidecar("depth/floor2_moge3.png", "maps/floor2.webp"), false);
  assert.equal(foreignSidecar("", "maps/floor2.webp"), false);
});

t("scene map path: v14 reads the level, never the deprecated Scene#background; v13 the scene's own", () => {
  // a v14 scene: Scene#background is a deprecated shim (warns), so reading it fails here
  const lv = (src) => ({ background: { src } });
  const v14 = (levels, initial) => {
    const s = { levels: new Map(levels.map((l, i) => [`L${i}`, l])) };
    Object.defineProperty(s, "firstLevel", { get() { return this.levels.values().next()?.value; } });
    Object.defineProperty(s, "initialLevel", { get() { return initial ?? this.firstLevel; } });
    Object.defineProperty(s, "background", { get() { throw new Error("Scene#background read"); } });
    return s;
  };
  const a = lv("maps/a.webp"), b = lv("maps/b.webp");
  assert.equal(sceneMapSrc(v14([a, b])), "maps/a.webp", "the first level when no initial one is set");
  assert.equal(sceneMapSrc(v14([a, b], b)), "maps/b.webp", "the initial level");
  assert.equal(sceneMapSrc(v14([a, b], b), a), "maps/a.webp", "the level on the board wins");
  assert.equal(sceneMapSrc(v14([lv(undefined)])), "", "a level without a map");
  assert.equal(sceneMapSrc(v14([])), "", "no levels");
  // v13: no levels, the scene's own background
  assert.equal(sceneMapSrc({ background: { src: "maps/old.webp" } }), "maps/old.webp");
  assert.equal(sceneMapSrc({}), "");
  assert.equal(sceneMapSrc(null), "");
});

console.log(`test-core: ${n} passed`);
