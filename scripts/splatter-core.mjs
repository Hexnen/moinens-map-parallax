// Splatter (theripper93's module "splatter") x this module, the PURE part (no Foundry, no PIXI; node checks: dev/test-splatter.mjs).
// The Foundry part, the reasons and the rules: splatter.mjs.

/** Splatter's blood pictures (modules/splatter/bloodsplats/blood<n>.svg) are this many px square; a sprite's own texture wins once loaded. */
export const SPLAT_PX = 288;
/** The share of a splat's radius (half its picture's diagonal) that its blood really covers: the burial test samples inside it. */
export const CORE_SHARE = 0.55;
/** Sample points across a splat's core (a SAMPLE_N x SAMPLE_N grid clipped to the disc). */
export const SAMPLE_N = 7;
/** A splat is buried when at least this share of its core lies on ground that broke away after it was spilled. */
export const BURY_SHARE = 0.4;
/** moinen-maps' damage level from which the ground a splat lies on is gone (model.mjs: 1 cracked, 2 broken, 3 crater). */
export const GONE_LEVEL = 2;

/**
 * The radius (scene px) of one splat: Splatter's splat is a container at the token's centre with a few blood sprites (anchor 0.5,
 * random rotation, scale) and maybe its wall mask. `sprites` = [{ scale, size }] (size: the sprite texture's larger side, 0 when not
 * loaded yet). Half the diagonal of the largest one; 0 without sprites.
 */
export function splatRadius(sprites) {
  let r = 0;
  for (const s of sprites ?? []) {
    const k = Math.abs(Number(s?.scale) || 0), px = Number(s?.size) > 1 ? Number(s.size) : SPLAT_PX;
    r = Math.max(r, (k * px * Math.SQRT2) / 2);
  }
  return r;
}

/** The scene rect around splats [{x, y, r}] (r > 0 only), or null. */
export function splatBounds(splats) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of splats ?? []) {
    if (!(s?.r > 0) || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
    x0 = Math.min(x0, s.x - s.r); y0 = Math.min(y0, s.y - s.r); x1 = Math.max(x1, s.x + s.r); y1 = Math.max(y1, s.y + s.r);
  }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** Sample points (scene px, flat [x0, y0, x1, y1, ...]) over the core of a splat at (x, y) with radius r. */
export function corePoints(x, y, r, n = SAMPLE_N) {
  const out = [], c = r * CORE_SHARE;
  if (!(c > 0)) return [x, y];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u = ((i + 0.5) / n) * 2 - 1, w = ((j + 0.5) / n) * 2 - 1;
    if (u * u + w * w <= 1) out.push(x + u * c, y + w * c);
  }
  return out;
}

/**
 * The damage level (0..3) under each point of `pts` in moinen-maps' shown mask `H` ({mask, mw, mh, mpx, ox, oy}: depthLink.holes()),
 * as a Uint8Array; all 0 without a mask (no damage on screen) or outside it.
 */
export function levelsAt(pts, H) {
  const n = pts.length >> 1, out = new Uint8Array(n);
  if (!H?.mask?.length || !(H.mpx > 0)) return out;
  for (let i = 0; i < n; i++) {
    const cx = Math.floor((pts[2 * i] - H.ox) / H.mpx), cy = Math.floor((pts[2 * i + 1] - H.oy) / H.mpx);
    if (cx < 0 || cy < 0 || cx >= H.mw || cy >= H.mh) continue;
    out[i] = H.mask[cy * H.mw + cx] & 3;
  }
  return out;
}

/**
 * Is a splat buried now? `born` = the levels under its core when it was spilled, `now` = the levels now (levelsAt, same points).
 * Buried when at least BURY_SHARE of the core lies where the ground broke away (GONE_LEVEL or more) AFTER the splat was spilled: blood
 * spilled into a crater stays (it lies on the rubble), blood whose ground was blasted, collapsed or flooded away goes with it, and
 * comes back when that damage is undone or erased (its ground is back).
 */
export function buried(born, now, share = BURY_SHARE) {
  const n = now?.length ?? 0;
  if (!n || born?.length !== n) return false;
  let k = 0;
  for (let i = 0; i < n; i++) if (now[i] >= GONE_LEVEL && born[i] < GONE_LEVEL) k++;
  return k / n >= share;
}

/**
 * The elevation a container of Splatter's ground blood at elevation `e` is moved down to, or null to leave it. Splatter keeps one
 * container per token elevation (for the Levels module's floors), so blood from a FLYING token (elevation 30) sat at 30 in the primary
 * group, drawn over every token below 30 that walks over it. On this module's maps blood falls onto the surface under it (draped on
 * the relief), so blood above the floor of the viewed level and below its top goes to that floor. `level` = {bottom, top} of the level
 * on the canvas (null: one level from 0 up); `levelsModule`: the Levels module is active (its floors are elevations: leave all).
 */
export function floorOf(e, level = null, levelsModule = false) {
  if (levelsModule || !Number.isFinite(e)) return null;
  const bottom = Number.isFinite(level?.bottom) ? level.bottom : 0, top = Number.isFinite(level?.top) ? level.top : Infinity;
  return e > bottom && e < top ? bottom : null;
}
