// Tokens ride the map's parallax (owner request 2026-11-29), pure parts (no PIXI, no Foundry; Node tests dev/test-tokens.mjs).
// "Tak jak na tile działa paralaksa tak na tokeny powinna działać, ale nie powinna ich zniekształcać, ale powinny wyglądać jakby
// respektowały wysokość." A token has no depth of its own here and is never warped: the whole token (picture, border, bars,
// nameplate, effects, hit area) moves as ONE rigid piece by the shift the background gives the map surface it stands on, so a
// token on a roof moves with the roof and a token on the street stays with the street. ai-gen's own token tilt (a filter on the
// token picture) runs inside that moved picture: the two compose. No filter, no GPU pass: a pivot per token per frame.

import { leanAt, clamp } from "./core.mjs";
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
 * sinks with it). Off the map = `ground`.
 */
export function footHeight(q, w, h, cx, cy, sw, sh, mapRect, ground = 0, share = FOOT_SHARE, budget = FOOT_BUDGET) {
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
  const half = (n - 1) / 2;
  let acc = 0;
  for (let b = 0; b < 256; b++) { acc += hist[b]; if (acc > half) return b / 255; }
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
