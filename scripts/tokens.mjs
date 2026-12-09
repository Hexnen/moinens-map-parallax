// Tokens ride the map's parallax (owner request 2026-11-29), pure parts (no PIXI, no Foundry; Node tests dev/test-tokens.mjs).
// "Tak jak na tile działa paralaksa tak na tokeny powinna działać, ale nie powinna ich zniekształcać, ale powinny wyglądać jakby
// respektowały wysokość." A token has no depth of its own here and is never warped: the whole token (picture, border, bars,
// nameplate, effects, hit area) moves as ONE rigid piece by the shift the background gives the map surface it stands on, so a
// token on a roof moves with the roof and a token on the street stays with the street. ai-gen's own token tilt (a filter on the
// token picture) runs inside that moved picture: the two compose. No filter, no GPU pass: a pivot per token per frame.

import { leanAt, clamp, byteH } from "./core.mjs";
import { RELIEF_SQUARES } from "./light.mjs";

/** Share of the token's side (centred) whose heights decide where it stands (the median of them: an edge or a noisy texel does not lift it). */
export const FOOT_SHARE = 0.5;
/** At most this many depth reads per height sample (sub-sampled; runs when the token moves, not every frame). */
export const FOOT_BUDGET = 256;
/** Time constant (ms) of the height a token shows: stepping from the street onto a roof rises over ~0.2 s, no pop. */
export const TOKEN_TAU_MS = 70;
/** A flying token's elevation counts up to this many height units above the ground (1 unit = RELIEF_SQUARES squares). */
export const ELEV_MAX_UNITS = 1.5;
/** Shifts below this (scene px) are written as 0 (no pivot churn for tokens on flat ground). */
export const SHIFT_EPS = 0.01;

/**
 * Where does a token stand: the median height (0..1) of the R8 heights `q` (w x h texels over the map's scene rect `mapRect`)
 * inside the central FOOT_SHARE of its footprint (centre cx, cy and size sw x sh, scene px). Pits count (a token in a crater
 * sinks with it). Off the map = `ground`. `quant` = the quantile taken (0.5 = the median; per-token "top" mode: TOP_QUANT).
 */
export function footHeight(q, w, h, cx, cy, sw, sh, mapRect, ground = 0, share = FOOT_SHARE, budget = FOOT_BUDGET, quant = 0.5, lo = 0) {
  if (!q || !(w > 0) || !(h > 0) || !(mapRect?.w > 0) || !(mapRect?.h > 0)) return ground;
  const tx = w / mapRect.w, ty = h / mapRect.h;
  const hw = Math.max(0, (Number(sw) || 0) * share / 2), hh = Math.max(0, (Number(sh) || 0) * share / 2);
  let x0 = Math.floor((cx - hw - mapRect.x) * tx), x1 = Math.floor((cx + hw - mapRect.x) * tx);
  let y0 = Math.floor((cy - hh - mapRect.y) * ty), y1 = Math.floor((cy + hh - mapRect.y) * ty);
  if (x1 < 0 || y1 < 0 || x0 > w - 1 || y0 > h - 1) return ground;
  x0 = clamp(x0, 0, w - 1); x1 = clamp(x1, 0, w - 1); y0 = clamp(y0, 0, h - 1); y1 = clamp(y1, 0, h - 1);
  const step = Math.max(1, Math.ceil(Math.sqrt(((x1 - x0 + 1) * (y1 - y0 + 1)) / Math.max(1, budget))));
  const hist = footHeight.hist ??= new Uint16Array(256);
  hist.fill(0);
  let n = 0;
  for (let y = y0; y <= y1; y += step) for (let x = x0; x <= x1; x += step) { hist[q[y * w + x]]++; n++; }
  if (!n) return ground;
  const half = (n - 1) * quant;
  let acc = 0;
  for (let b = 0; b < 256; b++) { acc += hist[b]; if (acc > half) return byteH(b, lo); }
  return ground;
}

/**
 * The height (0..1 units over the depth's scale) of a token's own elevation above the floor of its level: elevation in grid
 * units (ft), `distance` grid units per square; RELIEF_SQUARES squares per height unit; capped at ELEV_MAX_UNITS above ground.
 */
export function elevHeight(elevation, levelBottom, distance, ground = 0, maxUnits = ELEV_MAX_UNITS) {
  const e = (Number(elevation) || 0) - (Number(levelBottom) || 0), d = Number(distance) > 0 ? Number(distance) : 5;
  if (!(e > 0)) return ground;
  return ground + Math.min(maxUnits, e / d / RELIEF_SQUARES);
}

/**
 * The height a token shows: the map under it, or its own elevation when that is higher (a flyer over the street, not over a
 * tower). A token without elevation (elevH = ground) stands on the map, also below the ground: in a pit (a crater, a painted
 * canal) it sinks with it (live 2026-11-29: max(pit, ground) kept it on the ground).
 */
export const tokenHeight = (mapH, elevH, ground = -Infinity) => {
  const m = Number(mapH) || 0, e = Number(elevH) || 0;
  return e > ground ? Math.max(m, e) : m;
};

/**
 * The rigid shift (screen px) of a token whose flat centre is at screen point `p`, standing at height `h`: the shift the
 * background gives the map surface at that height there. The background shows at screen s the surface from s - L(s)(h - g),
 * so the surface of flat point p is drawn at s = p + L(s)(h - g): solved by a few fixed-point steps (L changes slowly). `kz` =
 * the frame's k x zoom (0 = no parallax), `cap` = the lean cap (screen px), `c` = the screen centre.
 */
export function rigidShift(p, c, kz, cap, h, ground, iters = 4) {
  const dh = h - ground;
  if (!(kz > 0) || !dh) return { x: 0, y: 0 };
  let s = { x: p.x, y: p.y };
  for (let i = 0; i < iters; i++) {
    const L = leanAt(s, c, kz, 1, cap);
    s = { x: p.x + L.x * dh, y: p.y + L.y * dh };
  }
  return { x: s.x - p.x, y: s.y - p.y };
}

/** One frame of the shown height easing towards the target (exponential, time constant `tau` ms). dt <= 0 or a first frame snaps. */
export function easeHeight(cur, target, dtMs, tau = TOKEN_TAU_MS) {
  if (!Number.isFinite(cur) || !(dtMs > 0) || !(tau > 0)) return target;
  const a = 1 - Math.exp(-Math.min(dtMs, 250) / tau);
  const v = cur + (target - cur) * a;
  return Math.abs(target - v) < 1e-4 ? target : v;
}

/**
 * The pivot that moves an object by `d` (in its parent's px) without touching its position: PIXI's local transform is
 * tx = position - M * pivot (M = rotation x scale, no skew), so pivot = -M^-1 d. {x: 0, y: 0} when M is singular.
 */
export function pivotFor(d, rotation = 0, scaleX = 1, scaleY = 1) {
  const cs = Math.cos(rotation), sn = Math.sin(rotation);
  const a = cs * scaleX, b = sn * scaleX, c = -sn * scaleY, dd = cs * scaleY;
  const det = a * dd - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return { x: 0, y: 0 };
  // M = [a c; b dd]; M^-1 = [dd -c; -b a] / det
  return { x: -(dd * d.x - c * d.y) / det, y: -(-b * d.x + a * d.y) / det };
}

/** Set a point only when it changes (each write invalidates the object's transform). */
export function setPt(pt, x, y) { if (pt.x !== x || pt.y !== y) pt.set(x, y); }

/**
 * Move display object `o` by (dx, dy) in its parent's px through its pivot (pivotFor: its own rotation and scale), leaving its position
 * to whoever sets it: a token's halo, moinen-maps' pins and token-attached things (maps.mjs). (0, 0) puts it back.
 */
export function rideAlong(o, dx, dy) {
  const p = (dx || dy) ? pivotFor({ x: dx, y: dy }, o.rotation ?? 0, o.scale?.x ?? 1, o.scale?.y ?? 1) : { x: 0, y: 0 };
  setPt(o.pivot, p.x, p.y);
}
/** `o` back where its owner put it (no throw for a destroyed one). */
export function unride(o) { try { if (o && !o.destroyed && o.pivot) setPt(o.pivot, 0, 0); } catch { /* gone */ } }

/** A cache key of what decides where a token stands (moves, resizes, elevation, level). */
export const footKey = (cx, cy, sw, sh, elevation, levelBottom) => `${Math.round(cx * 4)},${Math.round(cy * 4)},${sw},${sh},${elevation},${levelBottom}`;

/**
 * The camera's lean at screen point `s` as a vector in the unit disc (for other modules that draw a token's sides, e.g.
 * ai-gen's thick tokens: the side shows on the side opposite to it): the lean at s (kz, the frame's cap) over the FULL cap
 * (`full`, the cap at amount 1), so it grows with the fade-in / parallax ramp and reaches 1 where the lean is capped.
 */
export function leanUnit(s, c, kz, cap, full) {
  if (!(kz > 0) || !(full > 0)) return { x: 0, y: 0 };
  const L = leanAt(s, c, kz, 1, cap);
  const x = L.x / full, y = L.y / full, m = Math.hypot(x, y);
  return m > 1 ? { x: x / m, y: y / m } : { x, y };
}

/**
 * The camera's tilt at screen point `s` (2026-12-09, for ai-gen's cut-out tokens: "tokeny defaultowo mają wychylenie mapy"): how far
 * one screen px of height leans there, as a screen vector (px per px, a slope; away from the screen centre). The map draws a thing
 * `dh` height units up L(s) dh px away (leanAt), one unit being RELIEF_SQUARES grid squares (`sqPx` = one square in screen px), so
 * a thing H screen px tall leans H x this. Unlike leanUnit it is not normalised by the cap: it is the map's own camera, so something
 * leaning by it stays in step with the map when the scene's strength, the zoom or the cap change. {0, 0} without a lean.
 */
export function leanTilt(s, c, kz, cap, sqPx) {
  if (!(kz > 0) || !(sqPx > 0)) return { x: 0, y: 0 };
  const L = leanAt(s, c, kz, 1, cap), k = 1 / (RELIEF_SQUARES * sqPx);
  return { x: L.x * k, y: L.y * k };
}

// ------------------------------------------------------------------ per-token height settings (dev/light.md "Wysokość tokenu")
// Token flags `flags.<module>.heightMode / heightElev / heightOffset`, set in the token's (and prototype token's) configuration,
// own "Parallax" tab. Missing = today's behaviour: stands on the map (median), elevation counts when higher, no offset.

/** Where a token stands: the map under it (median, pits included), the highest thing under it, the scene's ground, or not at all. */
export const HEIGHT_MODES = ["map", "top", "ground", "off"];
/** What the token's own elevation does: lifts it when higher than where it stands, adds on top of it, or nothing. */
export const ELEV_MODES = ["higher", "add", "ignore"];
/** The default settings (today's behaviour). */
export const HEIGHT_DEFAULT = Object.freeze({ mode: "map", elev: "higher", offset: 0 });
/** "top": the share of the footprint read and the quantile taken (0.9: one noisy texel does not lift it). */
export const TOP_SHARE = 0.9, TOP_QUANT = 0.9;

/** The token's height settings from its module flags (any junk = the default); offset in grid units (ft), finite. */
export function cleanTokenHeight(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const mode = HEIGHT_MODES.includes(r.heightMode) ? r.heightMode : HEIGHT_DEFAULT.mode;
  const elev = ELEV_MODES.includes(r.heightElev) ? r.heightElev : HEIGHT_DEFAULT.elev;
  const o = r.heightOffset === "" || r.heightOffset === null || r.heightOffset === undefined ? 0 : Number(r.heightOffset);
  return { mode, elev, offset: Number.isFinite(o) ? o : 0 };
}

/** Is it the default (nothing to store)? */
export const isDefaultHeight = (c) => c.mode === HEIGHT_DEFAULT.mode && c.elev === HEIGHT_DEFAULT.elev && !c.offset;

/** The offset slider's half range in grid units: as far as a flyer can rise (ELEV_MAX_UNITS), rounded up; step a tenth of a square. */
export function offsetRange(distance) {
  const d = Number(distance) > 0 ? Number(distance) : 5;
  return { max: Math.ceil(ELEV_MAX_UNITS * RELIEF_SQUARES * d), step: d / 10 };
}

/**
 * The height (depth units) a token with settings `cfg` shows: `mapH` = the map under it (median or "top" pick, by the caller),
 * `elevH` = elevHeight() of its elevation (ground when none), `ground` the scene's ground, `distance` grid units per square.
 * map / top: the map; ground: the ground (no roofs, no pits); off: the ground and nothing else (the token never moves).
 * Elevation: higher = max(base, elevation) (today), add = base + elevation over ground, ignore. The offset (grid units) is
 * added last; the result stays within ELEV_MAX_UNITS of the base (a typo cannot throw a token across the screen).
 */
export function heightFor(cfg, mapH, elevH, ground, distance = 5) {
  const c = cfg ?? HEIGHT_DEFAULT, g = Number(ground) || 0;
  if (c.mode === "off") return g;
  const base = c.mode === "ground" ? g : (Number(mapH) || 0);
  const e = Number(elevH) || 0;
  let h = c.elev === "add" ? base + Math.max(0, e - g) : c.elev === "ignore" ? base : tokenHeight(base, e, g);
  const d = Number(distance) > 0 ? Number(distance) : 5;
  if (c.offset) h += c.offset / d / RELIEF_SQUARES;
  return clamp(h, Math.min(base, g) - ELEV_MAX_UNITS, Math.max(base, g) + ELEV_MAX_UNITS);
}
