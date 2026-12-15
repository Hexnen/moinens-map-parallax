// Pure parts of the map parallax (no PIXI, no Foundry): the camera lean, its cap, the ray search that the shader runs (its CPU
// twin, ai-gen's firstSurface through aigen.mjs: depth picking, tests), step counts, the ground level, the gentle floor clean-up, the depth size, the alignment transform and the
// switches. Tested in Node: dev/test-core.mjs.
//
// The model (proposal §2 A, §4): a camera above the map. A pixel at screen position s that shows something at height h (depth
// value, 0..1, 1 = near) shows the map content from
//     s - L(s) * (h - ground)          L(s) = k * zoom * (s - c)   (screen px per unit of height), |L| <= cap
// where c is the lean centre: the screen centre, or, for a scene with a viewpoint (a map picture not drawn from straight above its
// middle), the screen point at the same relative place as the viewpoint on the map (leanCentre). Ground pixels (h = ground)
// never move; higher things lean away from c, more
// towards the edges and when zooming in, like a real camera; the cap keeps the lean at the screen edge in check: it lowers k * zoom
// for the whole screen (leanFor), so L stays linear in s (a per-pixel clamp made a lens in the middle of the screen, 2026-12-06).

import { cleanLight } from "./light.mjs";
import { lib } from "./aigen.mjs";

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** k per unit of the strength setting (strength 0.5 = the prototype's K 0.09). */
export const K_PER_STRENGTH = 0.18;
export const STRENGTH_DEFAULT = 0.5;
export const STRENGTH_RANGE = Object.freeze([0, 1, 0.05]);
/** Lean cap as a share of the screen's shorter side (proposal §2: 6 %). */
export const CAP_DEFAULT = 0.06;
export const CAP_RANGE = Object.freeze([0.01, 0.12, 0.01]);
/** Fade-in of the effect once the depth is on the GPU (no jump from the flat map to a leaning one). */
export const FADE_MS = 1000;
/** Linear search steps of the shader: one per ~1.5 depth texels of travel, plus a floor, at most this. */
export const MAX_STEPS = 64;
export const MIN_STEPS = 3;
export const BISECT = 6;
/** Depth texture: small maps at their own size, bigger ones at half the map's side, never above this. */
export const DEPTH_MAX_SIDE = 4096;
export const FULL_RES_UP_TO = 2048;

/** Normalise a number setting into [min, max] on its step; junk = the default. */
export function cleanNumber(v, [min, max, step], dflt) {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return dflt;
  const c = clamp(n, min, max);
  return Math.round((Math.round((c - min) / step) * step + min) * 1e6) / 1e6;
}

/**
 * The lean vector at screen point s (screen px per unit of height): k * zoom * (s - c), its length capped at `cap` (screen px).
 * `k` already includes the strength, the grid scale and the fade.
 */
export function leanAt(s, c, k, zoom, cap) {
  let x = k * zoom * (s.x - c.x), y = k * zoom * (s.y - c.y);
  const m = Math.hypot(x, y);
  if (cap >= 0 && m > cap) { const f = m > 0 ? cap / m : 0; x *= f; y *= f; }
  return { x, y };
}

/** Where pixel s reads the map when the surface there has height h: s - L(s) * (h - ground). */
export function sourceAt(s, lean, h, ground) {
  return { x: s.x - lean.x * (h - ground), y: s.y - lean.y * (h - ground) };
}

/** The visible shift of a surface at height h (screen px): +L(s) * (h - ground). Ground = 0, pits move the other way. */
export function shiftOf(lean, h, ground) {
  return { x: lean.x * (h - ground), y: lean.y * (h - ground) };
}

/**
 * The effective k for a scene: strength * K_PER_STRENGTH, scaled by the grid (a building is a few squares tall whatever the
 * map's size: 100 px squares = the prototype), times the fade amount 0..1.
 */
export function kFor(strength, gridSize = 100, amount = 1) {
  const g = Number(gridSize) > 0 ? Number(gridSize) / 100 : 1;
  return clamp(Number(strength) || 0, 0, 1) * K_PER_STRENGTH * g * clamp(amount, 0, 1);
}

/** Cap in screen px: a share of the screen's shorter side. */
export const capPx = (capShare, screenW, screenH) => Math.max(0, Number(capShare) || 0) * Math.max(0, Math.min(screenW, screenH));

/** A viewpoint closer to the middle than this (share of the map, each axis) is the middle: nothing is stored. */
const VIEWPOINT_EPS = 1e-4;

/**
 * The scene's viewpoint (flag `viewpoint`, any shape): where on the map its picture was drawn from, {x, y} as shares of the map
 * (0..1 from its left / top), or null = the middle (nothing stored, junk, or the middle itself).
 */
export function cleanViewpoint(raw) {
  if (!Number.isFinite(raw?.x) || !Number.isFinite(raw?.y)) return null;
  const x = clamp(raw.x, 0, 1), y = clamp(raw.y, 0, 1);
  return Math.abs(x - 0.5) < VIEWPOINT_EPS && Math.abs(y - 0.5) < VIEWPOINT_EPS ? null : { x, y };
}

/**
 * The lean centre (screen px) of a viewpoint: the same relative place on the screen as the viewpoint has on the map; null = the
 * screen centre. It does not depend on the camera, so the lean follows pans and zooms as it does from the middle: what the
 * viewpoint adds is the same tilt everywhere, -kz (c - middle) per unit of height.
 */
export const leanCentre = (viewpoint, sw, sh) => ({ x: sw * (viewpoint?.x ?? 0.5), y: sh * (viewpoint?.y ?? 0.5) });

/**
 * The lean of one frame, as every shader of the module gets it (uKZ, uCap): kz = k * zoom, cap in screen px; `amount` = the
 * fade-in times the parallax ramp (0 = no lean at all). sw / sh = the screen (px).
 *
 * The cap holds for the WHOLE screen, not per pixel: kz is lowered until the screen's corner farthest from the lean centre
 * `centre` (leanCentre; default the screen centre: half the diagonal) leans exactly `cap`, so L(s) stays linear in s everywhere and no pixel is ever clamped. (Until 2026-12-06 each pixel's lean was
 * clamped on its own: inside the radius cap / kz - 720 / 360 / 240 px at zoom 1 / 2 / 3 on a 1080p screen - raised surfaces were
 * magnified around the centre by 1 / (1 - kz (h - ground)), outside it only shifted by the cap; a lens in the middle of the screen
 * with a ring at its edge, the only part of the screen where the map leaned like a camera. Owner report 2026-12-06,
 * dev/centre-lens.mjs.) Zooming in strengthens the lean until the corner reaches the cap; from there it holds (a camera that
 * zooms its lens instead of coming closer).
 */
export function leanFor({ strength, grid, zoom, capShare, sw, sh, amount = 1, centre = leanCentre(null, sw, sh) }) {
  if (!(amount > 0)) return { kz: 0, cap: 0 };
  const cap = capPx(capShare, sw, sh), reach = Math.hypot(Math.max(centre.x, sw - centre.x), Math.max(centre.y, sh - centre.y));
  const kz = Math.min(kFor(strength, grid) * (Number(zoom) > 0 ? Number(zoom) : 0), reach > 0 ? cap / reach : 0);
  return { kz: kz * clamp(amount, 0, 1), cap: cap * amount };
}

/**
 * Linear search steps for a lean of `leanPx` screen px over the height range [hMin, hMax], with `texPerPx` depth texels per
 * screen px: the ray travels leanPx * (hMax - hMin) screen px; one step per 1.5 texels of it, plus MIN_STEPS, at most MAX_STEPS.
 * 0 = nothing to search (the pixel does not move by a visible amount).
 */
export function stepsFor(leanPx, hMin, hMax, texPerPx, maxSteps = MAX_STEPS) {
  const travelPx = Math.abs(leanPx) * Math.max(0, hMax - hMin);
  if (!(travelPx >= 0.05)) return 0;
  const texels = travelPx * Math.max(texPerPx, 1e-6);
  return clamp(Math.ceil(texels / 1.5) + MIN_STEPS, MIN_STEPS, maxSteps);
}

/**
 * CPU twin of the shader's ray search for one pixel (ai-gen's firstSurface, api.parallaxLib): `H(p)` = height at screen point p
 * (the depth map as the shader samples it). From hMax down in n linear steps, the first height h with H(s - L (h - g)) >= h,
 * then BISECT bisections between it and the previous step. Returns the height found (hMin when nothing was hit; the ground when
 * there is nothing to search).
 */
export function marchHeight(H, s, lean, ground, hMin, hMax, n, bisect = BISECT) {
  if (!(n > 0)) return ground;
  return lib("parallax").firstSurface((h) => H(sourceAt(s, lean, h, ground)), hMax, hMin, n, bisect).h;
}

/** Values exactly at 0 or 1 are left out of the ground's histogram while they are fewer than this share: the clip piles of a
 *  percentile-normalised map (ai-gen clips the lowest and highest 1 %). A real floor painted at exactly 0 is far more. */
export const CLIP_PILE_SHARE = 0.03;

/**
 * Ground level: the most common height (mode of a `bins`-bin histogram of 0..1 values), the centre of that bin. 2026-12-06 ("map
 * 3d"): the clip piles at exactly 0 / 1 do not count while they are small; on a map whose heights spread evenly (a slope) the
 * top pile was the mode, the ground went to 0.996 and the floor clean-up lifted the whole map onto it (nothing left to move).
 */
export function groundMode(values, bins = 128) {
  const hist = new Uint32Array(bins);
  let n = 0, at0 = 0, at1 = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!(v >= 0 && v <= 1)) continue;
    if (v === 0) at0++; else if (v === 1) at1++;
    hist[Math.min(bins - 1, Math.floor(v * bins))]++; n++;
  }
  if (!n) return 0;
  if (at0 < n * CLIP_PILE_SHARE) hist[0] -= at0;
  if (at1 < n * CLIP_PILE_SHARE) hist[bins - 1] -= at1;
  let best = 0;
  for (let b = 1; b < bins; b++) if (hist[b] > hist[best]) best = b;
  return (best + 0.5) / bins;
}

/**
 * The gentle floor clean-up (proposal §5.4, proto prep_real.py): heights within `lo` of the ground are pulled onto it, with a
 * smooth ramp up to `hi` (no blotches); everything further away is untouched. Ground pixels then never move.
 */
export function snapFloor(d, ground, lo = 0.03, hi = 0.10) {
  const x = d - ground;
  return ground + x * smooth(lo, hi, Math.abs(x));
}

/** 8-bit storage of a height (the shader's ground uses the same quantised value, so ground texels are exactly the ground). */
export const quantize = (v) => Math.round(clamp(v, 0, 1) * 255);

/**
 * The LIVE depth's byte code (dev/destruction.md §11): height = lo + byte * (1 - lo) / 255 (the shader: mix(lo, 1, r)). lo = 0 is
 * the plain code (byte / 255 = quantize): every scene without crater pits. A crater pit digs below the ground, below 0 on a low ground
 * (drape-core.mjs DENT_DEPTH), so a scene with pits gets lo = codeLo(ground, -DENT_DEPTH) < 0 for its live bytes, once, kept until
 * the next load. The base bytes (the paint tower's B, drape.mjs' untouched copy) stay plain; only the live R8 texture and the
 * readers of it (the shaders' uLo, info.lo on the CPU) use the code.
 */
export const byteH = (b, lo = 0) => (lo ? lo + (b * (1 - lo)) / 255 : b / 255);
/** A height -> its byte in code lo (lo = 0: quantize). */
export const hByte = (h, lo = 0) => Math.round(clamp((h - lo) / (1 - lo), 0, 1) * 255);
/**
 * The code that reaches down to `low` (< 0; else 0, the plain code) with the ground on a byte exactly (flat floor texels decode
 * to the ground itself: nothing on the floor moves): at most `low`, by less than one byte step.
 */
export function codeLo(ground, low) {
  if (!(low < 0) || !(ground < 1)) return 0;
  const g = Math.ceil(((ground - low) / (1 - low)) * 255 - 1e-9);
  return (ground - g / 255) / (1 - g / 255);
}
const luts = new Map();
/** Plain byte -> byte in code lo (256 entries; one per code, kept). */
export function codeLut(lo) {
  let t = luts.get(lo);
  if (!t) { t = new Uint8Array(256); for (let b = 0; b < 256; b++) t[b] = hByte(b / 255, lo); luts.set(lo, t); }
  return t;
}

/**
 * Size of the depth texture for a map of mapW x mapH px. "full": small maps (longer side <= FULL_RES_UP_TO) at their own size,
 * bigger ones at half the side; "light": half of that again. Never above DEPTH_MAX_SIDE on the longer side, never above the
 * GPU's MAX_TEXTURE_SIZE (`maxTex`), at least 1 px.
 */
export function depthSize(mapW, mapH, quality = "full", maxTex = 16384) {
  const W = Math.max(1, Math.round(mapW || 1)), H = Math.max(1, Math.round(mapH || 1));
  const long = Math.max(W, H);
  let f = long <= FULL_RES_UP_TO ? 1 : 0.5;
  if (quality === "light") f *= 0.5;
  const lim = Math.min(DEPTH_MAX_SIDE, Math.max(1, maxTex || DEPTH_MAX_SIDE));
  if (long * f > lim) f = lim / long;
  return { w: Math.max(1, Math.round(W * f)), h: Math.max(1, Math.round(H * f)), f };
}

/** A stored alignment (any shape) -> {sx, sy, tx, ty} with sane ranges, or null (= plain stretch). tx / ty in map px. */
export function cleanAlign(a) {
  if (!a || typeof a !== "object") return null;
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const sx = n(a.sx, 1), sy = n(a.sy, 1), tx = n(a.tx, 0), ty = n(a.ty, 0);
  if (!(sx > 0.5 && sx < 2 && sy > 0.5 && sy < 2)) return null;
  return { sx, sy, tx, ty };
}

/**
 * The 2D transform that draws the depth image (dw x dh) onto a target of tw x th laid over the map (W x H map px), so that map
 * px (x, y) reads depth px ((x - W/2) sx + W/2 + tx) * dw / W (and the same in y): the prototype's convention (align2.py).
 * Returns canvas setTransform arguments [a, b, c, d, e, f] (depth px -> target px).
 */
export function drawTransform(W, H, dw, dh, tw, th, align = null) {
  const { sx, sy, tx, ty } = cleanAlign(align) ?? { sx: 1, sy: 1, tx: 0, ty: 0 };
  // target T = x * tw / W, x = (X W / dw - W/2 - tx) / sx + W/2
  const a = tw / (dw * sx), d = th / (dh * sy);
  const e = (W / 2 - (tx + W / 2) / sx) * (tw / W), f = (H / 2 - (ty + H / 2) / sy) * (th / H);
  return [a, 0, 0, d, e, f];
}

/** Map px -> depth px under an alignment (the forward form of drawTransform; tests). */
export function mapToDepth(x, y, W, H, dw, dh, align = null) {
  const { sx, sy, tx, ty } = cleanAlign(align) ?? { sx: 1, sy: 1, tx: 0, ty: 0 };
  return { x: ((x - W / 2) * sx + W / 2 + tx) * (dw / W), y: ((y - H / 2) * sy + H / 2 + ty) * (dh / H) };
}

/** Worst misfit (map px) of an alignment vs a plain stretch: at the corners. */
export function cornerError(align, W, H) {
  const a = cleanAlign(align);
  if (!a) return { x: 0, y: 0 };
  return { x: Math.abs((a.sx - 1) * W / 2) + Math.abs(a.tx), y: Math.abs((a.sy - 1) * H / 2) + Math.abs(a.ty) };
}

/** Fade amount 0..1 at `ms` after the start (smoothstep over `dur`). */
export const fadeAt = (ms, dur = FADE_MS) => smooth(0, Math.max(1, dur), ms);

/**
 * The scene flag (any shape) -> clean settings of one scene. `enabled` (GM switch, default off), `depth` (Data path or "" =
 * find it), `ground` (0..1 or null = the mode), `strength` / `cap` (null = the world's), `clean` (gentle floor clean-up, default
 * on), `align` ({sx, sy, tx, ty} or null).
 */
export function cleanFlag(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  const num01 = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : clamp(Number(v), 0, 1));
  return {
    enabled: f.enabled === true,
    depth: typeof f.depth === "string" ? f.depth.trim() : "",
    ground: num01(f.ground),
    strength: f.strength === null || f.strength === undefined || f.strength === "" ? null : cleanNumber(f.strength, STRENGTH_RANGE, null),
    cap: f.cap === null || f.cap === undefined || f.cap === "" ? null : cleanNumber(f.cap, CAP_RANGE, null),
    clean: f.clean !== false,
    align: cleanAlign(f.align)
  };
}

/**
 * What runs for this client and scene, and why not. Two effects share the depth map: the parallax (the scene's `enabled`) and
 * the cursor light (the scene's `light`, light.mjs). Each has its own switch at every level, so "light only" (the map never
 * moves, the light still relights it) works per scene, per world and per client:
 *   parallax: world `world` (setting "enabled") + scene `enabled` + client `clientOff` + reduced motion (owner decision §13.8);
 *   light:    world `worldLight` + scene `light` + client `lightOff` (reduced motion keeps it).
 * A video background or none turns both off. `why` = the reason nothing runs ("" when something does).
 * @returns {{on: boolean, why: string, parallax: boolean, light: boolean, strength: number, cap: number, lightSet: object}}
 */
export function decide({ world = true, worldLight = true, flag = {}, clientOff = false, lightOff = false, reducedMotion = false,
  hasBackground = true, video = false, worldStrength = STRENGTH_DEFAULT, worldCap = CAP_DEFAULT } = {}) {
  const f = cleanFlag(flag), lightSet = cleanLight(flag);
  const strength = f.strength ?? cleanNumber(worldStrength, STRENGTH_RANGE, STRENGTH_DEFAULT);
  const cap = f.cap ?? cleanNumber(worldCap, CAP_RANGE, CAP_DEFAULT);
  let why = "";
  const pWhy = !world ? "world" : !f.enabled ? "scene" : clientOff ? "client" : reducedMotion ? "reducedMotion" : "";
  const lWhy = !worldLight ? "worldLight" : !lightSet.on ? "scene" : lightOff ? "lightClient" : "";
  let parallax = !pWhy, light = !lWhy;
  if (!parallax && !light) why = pWhy;   // (both world switches off: "world")
  else if (!hasBackground) why = "noBackground";
  else if (video) why = "video";
  else if (parallax && !(strength > 0)) { parallax = false; if (!light) why = "strength"; }
  if (why) { parallax = false; light = false; }
  return { on: !why, why, parallax, light, strength, cap, lightSet };
}

/**
 * Does a new decision need a restart (reload the depth, maybe another program), or can the live view just take it? Only the
 * light needs its own program and slope map; the parallax is uniforms only (it fades in / out on the live filter), so a change
 * that keeps the view running and keeps the light as it was is taken live.
 */
export const needsRestart = (prev, next) => !prev?.on || !next?.on || !!prev.light !== !!next.light;

/** Reasons a scene shows no effect that a depth reader may still load the depth for (switches only; not video / no map). */
export const PREVIEW_ONLY_WHY = new Set(["world", "scene", "client", "reducedMotion", "worldLight", "lightClient", "strength"]);

/**
 * The depth-only view (main.mjs start): the depth loaded with nothing of the parallax drawn, for the readers of a scene whose
 * parallax and cursor light are off by their switches (the GM's depth preview, the tilt-shift, Foundry's lights in relief).
 * ONE decision for all of them (main.mjs depthNeed; before 2026-12-04 each reader gave the view back on its own and the depth
 * preview's check knew only the tilt-shift: a view the lamps read was stopped on going live and loaded again, in a loop).
 * `d` = the running view's decision, `readers` = does any reader want the depth now.
 * @returns {"start" | "stop" | null} start: load a depth-only view; stop: give it back; null: the running view already serves
 */
export function depthOnlyMove(d, readers) {
  if (!d) return null;
  if (d.depthOnly) return readers ? null : "stop";
  return !d.on && PREVIEW_ONLY_WHY.has(d.why) && readers ? "start" : null;
}

/**
 * The parallax ramp on a live view: `lin` 0..1 moves towards 1 (parallax on) or 0 (off) by dtMs / dur; returns the new value.
 * The lean uses smoothstep(lin). 0 is exact: no lean at all (light only = the map does not move).
 */
export function rampParallax(lin, on, dtMs, dur = FADE_MS) {
  const step = Math.max(0, Number(dtMs) || 0) / Math.max(1, dur);
  const l = clamp(Number(lin) || 0, 0, 1);
  return on ? Math.min(1, l + step) : Math.max(0, l - step);
}
export const easeRamp = (lin) => smooth(0, 1, lin);

/**
 * The world switch of the cursor light ("worldLight", added 2026-11-28). Before it, the world switch "enabled" turned BOTH
 * effects off; now it is the parallax only. A world that has never stored "worldLight" keeps its old behaviour: the light
 * follows the stored "enabled" (a GM client then stores it once, see main.mjs). `stored*` = the world has the value saved.
 */
export function worldLightOf({ lightStored = false, light = true, enabledStored = false, enabled = true } = {}) {
  if (lightStored) return light !== false;
  if (enabledStored) return enabled !== false;
  return true;
}

/** Depth file names tried next to a map: <base>_depth.<ext>. */
export const DEPTH_EXTS = Object.freeze(["webp", "png", "jpg", "jpeg"]);
/** A map path without query / hash (what the auto values are keyed by). */
const mapPath = (src) => String(src ?? "").split(/[?#]/)[0];

/**
 * A short, flag-safe key of a map path (FNV-1a 32, base 36). The depth file a GM found next to a map and the alignment it
 * measured are stored per map (flags.<module>.auto[key] = {map, depth, align}): each v14 level shows its own background,
 * and a scene's background can be swapped, so one scene-wide value was wrong for the other map (bughunt r4).
 */
export function mapKey(src) {
  const s = mapPath(src);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `m${h.toString(36)}`;
}

/**
 * The map path of a scene without Scene#background (deprecated in v14, warns): in v14 every Level has its own background,
 * so the given level (the one on the board), else the scene's initial level, else its first; v13 (no levels) the scene's own.
 */
export function sceneMapSrc(scene, level = null) {
  if (!scene) return "";
  if (scene.levels !== undefined) return (level ?? scene.initialLevel ?? scene.firstLevel)?.background?.src ?? "";
  return scene.background?.src ?? "";
}

/** The stored auto values of one map: {depth, align, alignDepth} (align: measured for the depth file alignDepth). */
export function autoEntryOf(raw, src) {
  const none = { depth: "", align: null, alignDepth: "" };
  const all = raw?.auto;
  const e = all && typeof all === "object" ? all[mapKey(src)] : null;
  if (!e || typeof e !== "object" || (typeof e.map === "string" && e.map !== mapPath(src))) return none;   // (a key collision)
  return {
    depth: typeof e.depth === "string" ? e.depth.trim() : "",
    align: cleanAlign(e.align),
    alignDepth: typeof e.align?.depth === "string" ? e.align.depth : ""
  };
}

/**
 * The alignment for (map, depth file): the one measured for exactly this pair, else the scene-wide one stored before per-map
 * values existed (a best guess until a GM measures the pair), else none. needsAlign = a GM should measure this pair.
 */
export function pickAlign(raw, src, depthPath) {
  const e = autoEntryOf(raw, src);
  if (e.align && e.alignDepth === depthPath) return { align: e.align, needsAlign: false };
  return { align: cleanAlign(raw?.align), needsAlign: true };
}

/**
 * "Align again" (the scene tab's button, api.realign): the flagPatch entries that forget every stored alignment and auto-found
 * depth (per map, and the older scene-wide alignment) of the scene's flag `raw`. A map's BAKE lives in the same per-map entry
 * (auto.<map>.baked, depth-paint.mjs: its edits stashed in baked.prev) and is kept, with its map: a baked depth needs no alignment,
 * and dropping it lost the bake and the edits it holds (BH6-MPX3; before, the whole `auto` went).
 */
export function forgetAutoPatch(raw) {
  const out = { align: undefined };
  const all = raw?.auto;
  if (!all || typeof all !== "object") { out.auto = undefined; return out; }
  for (const [k, e] of Object.entries(all)) {
    if (e && typeof e === "object" && e.baked && typeof e.baked === "object") { out[`auto.${k}.depth`] = undefined; out[`auto.${k}.align`] = undefined; }
    else out[`auto.${k}`] = undefined;
  }
  return out;
}

/**
 * Is the scene's depth path another map's sidecar (<other map>_depth.<ext>)? Before per-map values a GM stored the sidecar
 * it found for the map / level it then saw as the scene's path; for another map that is a stale value, so the search runs
 * for the current map first (and falls back to the stored path when it finds nothing).
 */
export function foreignSidecar(depthPath, src) {
  const p = mapPath(depthPath);
  if (!/_depth\.[a-z0-9]+$/i.test(p)) return false;
  return !depthCandidates(src).includes(p);
}

export function depthCandidates(src) {
  const s = String(src ?? "").split(/[?#]/)[0];
  if (!s || /^(data|blob):/i.test(s)) return [];
  const m = s.match(/^(.*)\.([a-z0-9]+)$/i);
  if (!m || /_depth$/i.test(m[1])) return [];
  return DEPTH_EXTS.map((e) => `${m[1]}_depth.${e}`);
}
