// Destruction layer x parallax (dev/destruction.md), pure parts (no PIXI, no Foundry; Node tests dev/test-drape.mjs).
// moinen-maps' damage layers are draped on the scene's depth with the tile filter (one pass per layer), so damage rides with the
// roof it lies on and is lit like the map. Craters of the kinds that take a building down (level 3 blast / collapse / flood) are
// flattened in the depth: the ruin stops leaning and casting light shadows. These helpers: which mask bytes are holes, mask cells
// -> depth texels, the changed rectangle between two hole sets, the depth / slope patch of a rectangle, and the screen rectangle
// of the layer's filter.
import { blur3, decodeSlope, encodeSlope } from "./light.mjs";
import { sceneToScreenRect } from "./tiles.mjs";

/** The contract version of moinen-maps' api.destruction.depthLink this module reads. */
export const LINK_VERSION = 1;
/** Damage types (moinen-maps model.mjs TYPES, bits 2-4 of a mask byte) whose crater flattens the depth (owner decision 1). */
export const FLAT_TYPES = Object.freeze(["blast", "collapse", "flood"]);
const FLAT_BITS = 0b1011;   // type indices 0 (blast), 1 (collapse), 3 (flood)

/** Does a moinen-maps mask byte flatten the depth? Level (bits 0-1) 3 = crater, of a FLAT_TYPES type. */
export const isHoleByte = (b) => (b & 3) === 3 && ((FLAT_BITS >> ((b >> 2) & 7)) & 1) === 1;

/** Mask bytes -> hole flags (1 byte per cell). */
export function holeCells(mask) {
  const out = new Uint8Array(mask?.length ?? 0);
  for (let i = 0; i < out.length; i++) out[i] = isHoleByte(mask[i]) ? 1 : 0;
  return out;
}

/**
 * The cells whose hole flag differs between `a` and `b` (same size, mw wide; a missing set = no holes), as a cell rect
 * {x0, y0, x1, y1} (inclusive), and whether any cell was added (a hole in b, not in a) / removed. null when equal.
 */
export function holeDiff(a, b, mw) {
  const n = Math.max(a?.length ?? 0, b?.length ?? 0);
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, added = false, removed = false;
  for (let i = 0; i < n; i++) {
    const pa = a ? a[i] | 0 : 0, pb = b ? b[i] | 0 : 0;
    if (pa === pb) continue;
    if (pb) added = true; else removed = true;
    const x = i % mw, y = (i / mw) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x0, y0, x1, y1, added, removed };
}

/** Hole flags kept only where both sets have them (the removals of b applied to a, its additions not yet). */
export function holesBoth(a, b) {
  const out = new Uint8Array(b?.length ?? 0);
  if (a && b) for (let i = 0; i < out.length; i++) out[i] = a[i] & b[i];
  return out;
}

/**
 * Cell rect (inclusive) -> depth texel rect {x, y, w, h}, clipped to the texture. `g` = {mpx, ox, oy} (scene px per cell and the
 * mask's scene origin), `map` = the map's scene rect {x, y, w, h} that the depth (tw x th texels) covers.
 */
export function cellsToTexels(c, g, map, tw, th) {
  const sx = tw / map.w, sy = th / map.h;
  const x0 = Math.floor((g.ox + c.x0 * g.mpx - map.x) * sx), x1 = Math.ceil((g.ox + (c.x1 + 1) * g.mpx - map.x) * sx);
  const y0 = Math.floor((g.oy + c.y0 * g.mpx - map.y) * sy), y1 = Math.ceil((g.oy + (c.y1 + 1) * g.mpx - map.y) * sy);
  return clipRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, tw, th);
}

/** A rect grown by `m` on every side and clipped to [0, w) x [0, h); w or h 0 when nothing is left. */
export const growRect = (r, m, w, h) => clipRect({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m }, w, h);
function clipRect(r, w, h) {
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y), x1 = Math.min(w, r.x + r.w), y1 = Math.min(h, r.y + r.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/**
 * Hole flags per depth texel inside texel rect `r` (r.w x r.h, row major): the cell under each texel's centre. `cells` mw x mh
 * hole flags; `g`, `map`, tw, th as in cellsToTexels.
 */
export function holeTexels(cells, mw, mh, g, map, tw, th, r) {
  const out = new Uint8Array(r.w * r.h);
  if (!cells) return out;
  const kx = map.w / tw, ky = map.h / th;
  const cx = new Int32Array(r.w);
  for (let x = 0; x < r.w; x++) cx[x] = Math.floor((map.x + (r.x + x + 0.5) * kx - g.ox) / g.mpx);
  for (let y = 0; y < r.h; y++) {
    const cy = Math.floor((map.y + (r.y + y + 0.5) * ky - g.oy) / g.mpx);
    if (cy < 0 || cy >= mh) continue;
    const row = cy * mw, o = y * r.w;
    for (let x = 0; x < r.w; x++) { const c = cx[x]; if (c >= 0 && c < mw && cells[row + c]) out[o + x] = 1; }
  }
  return out;
}

/** Box radius of the slope map's blur (light.mjs blur3) for `sigma`. */
export const blurRadius = (sigma) => (sigma > 0.3 ? Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2)) : 0);
/** Texels around a changed height that the slope map changes (three box passes + the central difference) and that it reads. */
export const slopeReach = (sigma) => 3 * blurRadius(sigma) + 2;

/**
 * The depth (and slope) of a rectangle with its holes flattened, from the UNTOUCHED values: heights h = min(h, ground) where a
 * hole is; the slope map gets the slopes of the change added (the blur is linear: slope(blur(S + D)) = slope(blur(S)) +
 * slope(blur(D)), D = the height change), so texels far from a hole keep their bytes exactly and the worker's smooth slopes are
 * not replaced by ones made from 8-bit heights.
 * job = {q0: R8 (rw x rh), g0: RG8 or null, flags (rw x rh), rw, rh, groundQ, sigma, out: {x, y, w, h} inside the rect}.
 * @returns {{q: Uint8Array, g: Uint8Array|null, holes: number}} the `out` rect's new bytes (out.w x out.h, and x2 for g)
 */
export function patchRegion({ q0, g0 = null, flags, rw, rh, groundQ, sigma, out }) {
  const q = new Uint8Array(out.w * out.h), g = g0 ? new Uint8Array(out.w * out.h * 2) : null;
  let holes = 0, D = null;
  for (let i = 0; i < flags.length; i++) {
    if (!flags[i] || q0[i] <= groundQ) continue;
    holes++;
    if (g0) (D ??= new Float32Array(rw * rh))[i] = (groundQ - q0[i]) / 255;
  }
  for (let y = 0; y < out.h; y++) {
    const s = (out.y + y) * rw + out.x, o = y * out.w;
    for (let x = 0; x < out.w; x++) q[o + x] = flags[s + x] && q0[s + x] > groundQ ? groundQ : q0[s + x];
  }
  if (!g0) return { q, g, holes };
  if (!D) { for (let y = 0; y < out.h; y++) g.set(g0.subarray(((out.y + y) * rw + out.x) * 2, ((out.y + y) * rw + out.x + out.w) * 2), y * out.w * 2); return { q, g, holes }; }
  const B = blur3(D, rw, rh, sigma);
  for (let y = 0; y < out.h; y++) {
    const yy = out.y + y, ya = yy > 0 ? yy - 1 : 0, yb = yy < rh - 1 ? yy + 1 : rh - 1, dy = yb - ya || 1;
    for (let x = 0; x < out.w; x++) {
      const xx = out.x + x, xa = xx > 0 ? xx - 1 : 0, xb = xx < rw - 1 ? xx + 1 : rw - 1, dx = xb - xa || 1;
      const i = yy * rw + xx, j = (y * out.w + x) * 2;
      const ex = (B[yy * rw + xb] - B[yy * rw + xa]) / dx, ey = (B[yb * rw + xx] - B[ya * rw + xx]) / dy;
      g[j] = ex === 0 ? g0[i * 2] : encodeSlope(decodeSlope(g0[i * 2] / 255) + ex);
      g[j + 1] = ey === 0 ? g0[i * 2 + 1] : encodeSlope(decodeSlope(g0[i * 2 + 1] / 255) + ey);
    }
  }
  return { q, g, holes };
}

/** Copy rect `r` of a row-major array (w wide, `ch` bytes per texel) out of / into `data`. */
export function readRect(data, w, r, ch = 1) {
  const o = new Uint8Array(r.w * r.h * ch);
  for (let y = 0; y < r.h; y++) o.set(data.subarray(((r.y + y) * w + r.x) * ch, ((r.y + y) * w + r.x + r.w) * ch), y * r.w * ch);
  return o;
}
export function writeRect(data, w, r, src, ch = 1) {
  for (let y = 0; y < r.h; y++) data.set(src.subarray(y * r.w * ch, (y + 1) * r.w * ch), ((r.y + y) * w + r.x) * ch);
}

/**
 * The whole job of one patch: texel rect `write` (what changes: the changed cells' texels grown by the slope reach) of a depth
 * tw x th, read from the untouched arrays over `write` grown by the reach again. `cells` = the target hole set.
 * @returns {{write, read, job}} job = patchRegion's input (q0 / g0 / flags of `read`, out = `write` inside it)
 */
export function patchJob({ q, g = null, tw, th, cells, mw, mh, geo, map, change, groundQ, sigma }) {
  const reach = slopeReach(g ? sigma : 0);
  const write = growRect(cellsToTexels(change, geo, map, tw, th), g ? reach : 0, tw, th);
  const read = growRect(write, g ? reach : 0, tw, th);
  const flags = holeTexels(cells, mw, mh, geo, map, tw, th, read);
  return {
    write, read,
    job: { q0: readRect(q, tw, read), g0: g ? readRect(g, tw, read, 2) : null, flags, rw: read.w, rh: read.h, groundQ, sigma,
      out: { x: write.x - read.x, y: write.y - read.y, w: write.w, h: write.h } }
  };
}

/** Update the coarse max grid (tiles.mjs blockMax) over texel rect `r` of heights q (tw wide). */
export function updateBlocks(grid, q, tw, th, r, B = 8) {
  if (!grid?.m || !(r.w > 0) || !(r.h > 0)) return;
  const bx0 = Math.floor(r.x / B), bx1 = Math.floor((r.x + r.w - 1) / B), by0 = Math.floor(r.y / B), by1 = Math.floor((r.y + r.h - 1) / B);
  for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) {
    let m = 0;
    for (let y = by * B, ye = Math.min(th, y + B); y < ye; y++) for (let x = bx * B, xe = Math.min(tw, x + B); x < xe; x++) if (q[y * tw + x] > m) m = q[y * tw + x];
    grid.m[by * grid.mw + bx] = m;
  }
}

/**
 * The filter's area (screen px) for the damage in scene rect `b` {x, y, w, h}: through the stage's view (tiles.mjs
 * sceneToScreenRect), grown by `pad` and clipped to the screen; null when it misses the screen. The filter clips to this rect, so
 * `b` must hold everything the layer draws (moinen-maps' cull rects already have room for flying pieces).
 */
export function screenArea(b, view, screen, pad = 0) {
  if (!(b?.w > 0 && b?.h > 0)) return null;
  const s = sceneToScreenRect(b, view);
  const x0 = Math.max(0, Math.floor(s.x - pad)), y0 = Math.max(0, Math.floor(s.y - pad));
  const x1 = Math.min(screen.w, Math.ceil(s.x + s.w + pad)), y1 = Math.min(screen.h, Math.ceil(s.y + s.h + pad));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** The scene rect the screen shows (the stage's view inverted), grown by `m` scene px: what moinen-maps' bounds() is asked for. */
export function viewScene(view, screen, m = 0) {
  const z = Number(view?.zoom) > 0 ? Number(view.zoom) : 1;
  const x = (0 - (view?.posX ?? 0)) / z + (view?.pivotX ?? 0), y = (0 - (view?.posY ?? 0)) / z + (view?.pivotY ?? 0);
  return { x: x - m, y: y - m, w: screen.w / z + 2 * m, h: screen.h / z + 2 * m };
}

/** Is a depthLink from moinen-maps one this module understands? */
export const linkUsable = (link) => !!link && link.v === LINK_VERSION && typeof link.layers === "function" && typeof link.bounds === "function";
