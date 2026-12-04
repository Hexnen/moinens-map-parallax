// Destruction layer x parallax (dev/destruction.md), pure parts (no PIXI, no Foundry; Node tests dev/test-drape.mjs).
// moinen-maps' damage layers are draped on the scene's depth with the tile filter (one pass per layer), so damage rides with the
// roof it lies on and is lit like the map. Damage of the kinds that take a building down (blast / collapse / flood) changes the
// depth (owner 2026-11-29, dev/destruction.md §10): level 2 (smashed) flattens it to the ground, level 3 (crater) flattens it to
// the ground too and digs a pit below that (owner 2026-12-02, §11: DENT_DEPTH below the scene's ground in the middle, shallow at
// the rim; a roof is flattened first, never dented; below 0 where the ground is low, so the live bytes of such a scene use a
// signed code, core.mjs byteH / codeLo). These helpers: which mask bytes are holes of which kind, mask cells
// -> depth texels, the changed rectangle between two hole sets, the depth / slope patch of a rectangle, and the screen rectangle
// of the layer's filter.
// The SHAPE (owner 2026-12-02 "it should respect the shape"): when moinen-maps offers depthLink.shape, the holes are read from the
// damage AS DRAWN (its torn outline at art px, the plates that stay at the surface, the heaved plates of a crater's lip), not from the
// painted mask cells; the cells still tell what changed and when. Without it (an older moinen-maps) the cells as before.
import { blur3, decodeSlope, encodeSlope } from "./light.mjs";
import { sceneToScreenRect } from "./tiles.mjs";
import { hByte, codeLo, codeLut } from "./core.mjs";

/** The contract version of moinen-maps' api.destruction.depthLink this module reads. */
export const LINK_VERSION = 1;
/** Damage types (moinen-maps model.mjs TYPES, bits 2-4 of a mask byte) that change the depth (owner decision 1). */
export const FLAT_TYPES = Object.freeze(["blast", "collapse", "flood"]);
/**
 * Hole kinds per cell (1 byte): 0 none, FLAT = level 2 of a FLAT_TYPES type (down to the ground), BLAST / COLLAPSE / FLOOD =
 * level 3 of that type (a pit: its surface dented, DENT_DEPTH deep in the middle).
 */
export const HOLE = Object.freeze({ NONE: 0, FLAT: 1, BLAST: 2, COLLAPSE: 3, FLOOD: 4, LIP: 5, RIDGE: 6, PLATE: 7 });
/** The drawn rubble (shape only): a plate that stays at the surface over a hole (PLATE) or a heaved one (LIP / RIDGE). */
export const isRubble = (k) => k === HOLE.PLATE || k === HOLE.LIP || k === HOLE.RIDGE;
/**
 * Rubble heaps (owner 2026-12-03 "the debris should raise the depth too"): the drawn plates stand up as mounds, at most RUBBLE_RISE
 * depth units above what their kind leaves (agent's choice: ~0.15 squares, a knee-high heap: it leans a few px with the parallax
 * and its slopes catch the cursor light), where the plates lie dense (their share in a blur of RUBBLE_SQ squares, full at
 * RUBBLE_FULL: lone chips stay low, a heap of plates is a heap). The gaps between the plates keep the hole's own height (the pit /
 * the ground), so the cracks between them stay low.
 */
export const RUBBLE_RISE = 0.07;
export const RUBBLE_SQ = 0.12;
export const RUBBLE_FULL = 0.6;
/** Depth texels of the rubble blur's sigma for a scene grid of `gridPx` scene px, a map `mapW` scene px wide shown by `tw` texels. */
export const rubbleTexels = (gridPx, mapW, tw) => Math.max(1, Math.min(32, (RUBBLE_SQ * (Number(gridPx) || 100) * tw) / Math.max(1, mapW)));
/** A pit kind (a bowl below the ground)? LIP / RIDGE (the shape's heaved plates) are not. */
export const isPit = (k) => k >= HOLE.BLAST && k <= HOLE.FLOOD;
/**
 * A heaved plate of a crater's lip (shape only): LIP_RISE depth units above the ground (agent's choice: about the lift moinen-maps
 * gives those plates, z0 0.5-1.9 art px of 32 a square, made readable), never above the depth's top (hMax). In a hole (LIP) the
 * ruin is that high whatever stood there; on intact ground (RIDGE) a higher roof keeps its height.
 */
export const LIP_RISE = 0.03;
/** moinen-maps depthLink.shape raster bits above the mask byte. */
export const SHAPE_BITS = Object.freeze({ PLATE: 32, LIP: 64 });
/**
 * Depth of a crater's pit in the middle, depth units below the scene's GROUND (owner 2026-12-02, dev/destruction.md §11: "-0.5",
 * the same for every kind; whatever stands there is flattened to the ground first, as before, then the pit goes below it: a
 * crater on a roof ends at ground - 0.5, never roof - 0.5; 0.5 units = 1.1 squares). The lowest live height is then
 * ground - DENT_DEPTH >= -DENT_DEPTH: the code of a scene with pits, core.mjs codeLo.
 */
export const DENT_DEPTH = 0.5;
/**
 * The dent's profile: smoothstep of the distance to the pit's rim over this many grid squares (at most PIT_RIM_MAX depth texels),
 * so the edges stay shallow (the first tenth of a square sinks ~0.015) and the full depth is reached only that far inside: the
 * middle of a crater about two squares across.
 */
export const PIT_RIM_SQ = 1;
export const PIT_RIM_MAX = 128;
/** The code (core.mjs codeLo) of live bytes that hold pits, for a scene ground. */
export const pitCode = (ground) => codeLo(ground, -DENT_DEPTH);
const TYPE_PIT = [HOLE.BLAST, HOLE.COLLAPSE, 0, HOLE.FLOOD];   // type index 0 blast, 1 collapse, 3 flood (2 = other)

/** The hole kind of a moinen-maps mask byte (level = bits 0-1, type = bits 2-4). */
export function holeKind(b) {
  const lvl = b & 3, t = (b >> 2) & 7, pit = t < 4 ? TYPE_PIT[t] : 0;
  if (lvl < 2 || !pit) return HOLE.NONE;
  return lvl === 2 ? HOLE.FLAT : pit;
}
/** Does a moinen-maps mask byte change the depth? */
export const isHoleByte = (b) => holeKind(b) !== HOLE.NONE;
/** How deep a hole kind goes (none < flat < a pit): a deeper kind is an "addition" (waits for its entry). */
const rankOf = (k) => (!k ? 0 : isPit(k) ? 2 : 1);
/** Does a hole set hold a pit (then its live bytes need the signed code, pitCode)? */
export function hasPit(cells) {
  if (cells) for (let i = 0; i < cells.length; i++) if (isPit(cells[i])) return true;
  return false;
}

/**
 * The hole kind of a shape raster byte (depthLink.shape): the mask byte's kind; a plate that stays at the surface over a hole is
 * PLATE (rubble on the ground, not sunk with the pit); a heaved plate is the lip (LIP in a hole, RIDGE on intact ground).
 */
export function shapeKind(b) {
  const k = holeKind(b & 31);
  if (b & SHAPE_BITS.LIP) return k ? HOLE.LIP : HOLE.RIDGE;
  return k && b & SHAPE_BITS.PLATE ? HOLE.PLATE : k;
}

/** Mask bytes -> hole kinds (1 byte per cell). */
export function holeCells(mask) {
  const out = new Uint8Array(mask?.length ?? 0);
  for (let i = 0; i < out.length; i++) out[i] = holeKind(mask[i]);
  return out;
}

/** Art px of moinen-maps' drawing per mask cell (its model.mjs K: the art grid is twice as fine as the mask): ap = holes().mpx / 2. */
export const ART_PER_MASK = 2;

/** Depth texels of a pit's rim slope for a scene grid of `gridPx` scene px, a map `mapW` scene px wide shown by `tw` texels. */
export const rimTexels = (gridPx, mapW, tw) =>
  Math.max(2, Math.min(PIT_RIM_MAX, Math.round((PIT_RIM_SQ * (Number(gridPx) || 100) * tw) / Math.max(1, mapW))));

/**
 * The cells whose hole kind differs between `a` and `b` (same size, mw wide; a missing set = no holes), as a cell rect
 * {x0, y0, x1, y1} (inclusive), and whether any cell was added (deeper in b than in a) / removed (shallower). null when equal.
 */
export function holeDiff(a, b, mw) {
  const n = Math.max(a?.length ?? 0, b?.length ?? 0);
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, added = false, removed = false;
  for (let i = 0; i < n; i++) {
    const pa = a ? a[i] | 0 : 0, pb = b ? b[i] | 0 : 0;
    if (pa === pb) continue;
    if (rankOf(pb) > rankOf(pa)) added = true; else removed = true;
    const x = i % mw, y = (i / mw) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x0, y0, x1, y1, added, removed };
}

/** The removals of b applied to a, its additions not yet: a cell b makes deeper keeps a's kind, any other cell takes b's. */
export function holesBoth(a, b) {
  const out = new Uint8Array(b?.length ?? 0);
  for (let i = 0; i < out.length; i++) { const pa = a ? a[i] : 0, pb = b[i]; out[i] = rankOf(pb) > rankOf(pa) ? pa : pb; }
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
 * Hole kinds per depth texel inside texel rect `r` (r.w x r.h, row major): the cell under each texel's centre. `cells` mw x mh
 * hole kinds; `g`, `map`, tw, th as in cellsToTexels.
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
    for (let x = 0; x < r.w; x++) { const c = cx[x]; if (c >= 0 && c < mw && cells[row + c]) out[o + x] = cells[row + c]; }
  }
  return out;
}

/** Box radius of the slope map's blur (light.mjs blur3) for `sigma`. */
export const blurRadius = (sigma) => (sigma > 0.3 ? Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2)) : 0);
/** Texels around a changed height that the slope map changes (three box passes + the central difference) and that it reads. */
export const slopeReach = (sigma) => 3 * blurRadius(sigma) + 2;

/**
 * Chamfer (3-4) distance of each pit texel (isPit) of a w x h rect to the nearest texel that is no pit, in texels, at
 * most `cap`. Exact for every texel at least `cap` inside the rect (its shortest path never leaves the rect), so a patch read
 * with that margin gives the same bytes as the whole map would.
 */
export function pitDistance(flags, w, h, cap) {
  const C = Math.min(65535, Math.ceil(cap) * 3), d = new Uint16Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = isPit(flags[i]) ? C : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    let v = d[i];
    if (!v) continue;
    if (x > 0 && d[i - 1] + 3 < v) v = d[i - 1] + 3;
    if (y > 0) {
      if (d[i - w] + 3 < v) v = d[i - w] + 3;
      if (x > 0 && d[i - w - 1] + 4 < v) v = d[i - w - 1] + 4;
      if (x < w - 1 && d[i - w + 1] + 4 < v) v = d[i - w + 1] + 4;
    }
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    let v = d[i];
    if (!v) continue;
    if (x < w - 1 && d[i + 1] + 3 < v) v = d[i + 1] + 3;
    if (y < h - 1) {
      if (d[i + w] + 3 < v) v = d[i + w] + 3;
      if (x < w - 1 && d[i + w + 1] + 4 < v) v = d[i + w + 1] + 4;
      if (x > 0 && d[i + w - 1] + 4 < v) v = d[i + w - 1] + 4;
    }
    d[i] = v;
  }
  const out = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) out[i] = Math.min(cap, d[i] / 3);
  return out;
}

/**
 * The height (depth units) a hole of kind `k` leaves at a texel of base height `h` (`s` = 0 at the pit's rim .. 1 at full depth).
 * Flat: min(h, ground). Pit: min(h, ground - DENT_DEPTH * smoothstep(s)): flattened to the ground, then dug below it (owner
 * 2026-12-02); a roof falls into the pit, a painted canal deeper than the pit keeps its depth. Lip: ground + LIP_RISE (at most
 * `hi`, the depth's top); ridge: at least that. A plate (PLATE: one that stays at the surface over a hole): the ground. All three
 * plus `rise` (their heap, patchRegion). None raises a texel below the ground (a painted canal stays).
 */
export function holeHeight(k, h, ground, s = 1, hi = 1, rise = 0) {
  if (!k) return h;
  if (isRubble(k)) {
    // (a plate: the ground + its heap's rise; a heaved plate: the lip's rise under that; never above the depth's top)
    if (h < ground) return h;
    const t = Math.max(ground, Math.min(hi, ground + (k === HOLE.PLATE ? 0 : LIP_RISE) + rise));
    return k === HOLE.RIDGE ? Math.max(h, t) : t;
  }
  let t = ground;
  if (isPit(k)) { const e = s <= 0 ? 0 : s >= 1 ? 1 : s * s * (3 - 2 * s); t = ground - DENT_DEPTH * e; }
  return h < t ? h : t;
}

/**
 * The depth (and slope) of a rectangle with its holes applied, from the UNTOUCHED (plain) bytes (holeHeight; pits shaped by the
 * distance to their rim, `rim` texels to full depth), written in the live code `lo` (core.mjs hByte; 0 = plain); the slope map
 * gets the slopes of the change added (the blur is linear: slope(blur(S + D)) = slope(blur(S)) + slope(blur(D)), D = the height
 * change), so texels far from a hole keep their bytes exactly and the worker's smooth slopes are not replaced by ones made from
 * 8-bit heights.
 * Rubble (the shape's plates, isRubble) stands up as heaps: RUBBLE_RISE x its plate share (rubbleShare, sigma `rubble` texels; 0 =
 * none). With dt0 (the map's surface texture, untouched) its bytes come back with the damage's ground quieted (quietDetail).
 * job = {q0: R8 plain (rw x rh), g0: RG8 or null, dt0: RG8 or null, flags (rw x rh hole kinds), rw, rh, ground, hi (the depth's
 * top), lo, sigma, rim, rubble, out: {x, y, w, h} inside the rect}. The rect must reach `rim` / the rubble reach (+ the slope reach
 * with g0) beyond `out` (patchJob).
 * @returns {{q: Uint8Array, g: Uint8Array|null, dt: Uint8Array|null, holes: number, low: number|null}} the `out` rect's new live
 *   bytes (out.w x out.h, and x2 for g / dt), the changed texels, the lowest new height in `out` (null when none changed)
 */
export function patchRegion({ q0, g0 = null, dt0 = null, flags, rw, rh, ground, hi = 1, lo = 0, sigma, rim = 0, rubble = 0, out }) {
  const q = new Uint8Array(out.w * out.h), g = g0 ? new Uint8Array(out.w * out.h * 2) : null, lut = codeLut(lo);
  let holes = 0, D = null, low = null;
  const dist = rim > 0 && hasPit(flags) ? pitDistance(flags, rw, rh, rim) : null;
  const heap = rubble > 0 ? rubbleShare(flags, rw, rh, rubble) : null;
  const nh = new Float32Array(rw * rh).fill(NaN);   // (the new height of each changed texel; NaN = untouched)
  for (let i = 0; i < flags.length; i++) {
    const k = flags[i];
    if (!k) continue;
    const rise = heap && isRubble(k) ? RUBBLE_RISE * Math.min(1, heap[i] / RUBBLE_FULL) : 0;
    const h0 = q0[i] / 255, t = holeHeight(k, h0, ground, dist ? dist[i] / rim : 1, hi, rise);
    if (hByte(t, lo) === lut[q0[i]]) continue;
    nh[i] = t;
    holes++;
    if (g0) (D ??= new Float32Array(rw * rh))[i] = t - h0;
  }
  for (let y = 0; y < out.h; y++) {
    const s = (out.y + y) * rw + out.x, o = y * out.w;
    for (let x = 0; x < out.w; x++) {
      const t = nh[s + x];
      if (t !== t) { q[o + x] = lut[q0[s + x]]; continue; }
      q[o + x] = hByte(t, lo);
      if (low === null || t < low) low = t;
    }
  }
  const dt = dt0 ? quietDetail(dt0, flags, rw, rh, out) : null;
  if (!g0) return { q, g, dt, holes, low };
  if (!D) { for (let y = 0; y < out.h; y++) g.set(g0.subarray(((out.y + y) * rw + out.x) * 2, ((out.y + y) * rw + out.x + out.w) * 2), y * out.w * 2); return { q, g, dt, holes, low }; }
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
  return { q, g, dt, holes, low };
}

/**
 * The plates' share around each texel (rw x rh): the rubble kinds (isRubble) blurred with sigma `s` texels (light.mjs blur3).
 * patchRects reads rubbleReach(s) beyond the written rect, so a patch gives the same heaps as the whole map would.
 */
export function rubbleShare(flags, rw, rh, s) {
  const P = new Float32Array(rw * rh);
  let any = false;
  for (let i = 0; i < P.length; i++) if (isRubble(flags[i])) { P[i] = 1; any = true; }
  return any ? blur3(P, rw, rh, s) : P;
}
/** Texels the rubble blur of sigma `s` reads around a texel (three box passes). */
export const rubbleReach = (s) => (s > 0 ? 3 * blurRadius(s) + 1 : 0);

/**
 * The light's surface texture (light.mjs detailMap: RG bytes of the MAP picture) of the `out` rect with the damage's ground taken
 * out (dev/surface-detail.md "Zniszczenia"): where a hole or its drawn rubble lies (any hole kind) the map under it is hidden, so
 * its bricks / cobbles / curbs must not light up through what lies on it (the weather's ground over a crater reads this texture):
 * flat (128) there, faded over one texel at the edge (a 3x3 share), the map's own bytes elsewhere. dt0 = the untouched texture
 * over the read rect (rw x rh x 2); `out` inside it.
 */
export function quietDetail(dt0, flags, rw, rh, out) {
  const dt = new Uint8Array(out.w * out.h * 2);
  for (let y = 0; y < out.h; y++) {
    const yy = out.y + y, ya = Math.max(0, yy - 1), yb = Math.min(rh - 1, yy + 1);
    for (let x = 0; x < out.w; x++) {
      const xx = out.x + x, xa = Math.max(0, xx - 1), xb = Math.min(rw - 1, xx + 1), i = (yy * rw + xx) * 2, j = (y * out.w + x) * 2;
      let n = 0, c = 0;
      for (let v = ya; v <= yb; v++) for (let u = xa; u <= xb; u++) { n++; if (flags[v * rw + u]) c++; }
      if (!c) { dt[j] = dt0[i]; dt[j + 1] = dt0[i + 1]; continue; }
      const k = 1 - c / n;
      dt[j] = 128 + Math.round((dt0[i] - 128) * k); dt[j + 1] = 128 + Math.round((dt0[i + 1] - 128) * k);
    }
  }
  return dt;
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
 * The rects of one patch: texel rect `write` (what changes: the changed cells' texels grown by how far a drawn outline reaches
 * past its cells - `reach` scene px, depthLink holes().reach - by the pit rim `rim`, since a pit's depth follows the distance to its
 * rim, and by the slope reach when there is a slope map) of a depth tw x th, and `read` = `write` grown by the slope reach and the
 * rim again (what patchRegion reads).
 */
export function patchRects({ tw, th, geo, map, change, sigma, rim = 0, slope = false, reach = 0, rubble = 0 }) {
  const s = slope ? slopeReach(sigma) : 0, ext = reach > 0 ? Math.ceil((reach * tw) / Math.max(1, map.w)) + 1 : 0;
  // (a heap's rise depends on the plates within the rubble blur's reach; the quiet surface texture on a 3x3 share)
  const m = Math.max(rim, rubbleReach(rubble), 1);
  const write = growRect(cellsToTexels(change, geo, map, tw, th), ext + m + s, tw, th);
  return { write, read: growRect(write, s + m, tw, th) };
}

/** The scene px rect that texel rect `r` of a depth tw x th over the map's scene rect `map` covers. */
export const texelsToScene = (r, map, tw, th) =>
  ({ x: map.x + (r.x * map.w) / tw, y: map.y + (r.y * map.h) / th, w: (r.w * map.w) / tw, h: (r.h * map.h) / th });

/**
 * Hole kinds per depth texel inside texel rect `r` from a depthLink.shape raster (`shape` {data, x, y, w, h, ap, ox, oy}): the art
 * px under each texel's centre (shapeKind); a texel outside the raster takes `fallback` (the cells' kinds, same rect) or none.
 */
export function shapeTexels(shape, map, tw, th, r, fallback = null) {
  const out = new Uint8Array(r.w * r.h), kx = map.w / tw, ky = map.h / th, { data, x: sx0, y: sy0, w: SW, h: SH, ap, ox, oy } = shape;
  const ax = new Int32Array(r.w);
  for (let x = 0; x < r.w; x++) ax[x] = Math.floor((map.x + (r.x + x + 0.5) * kx - ox) / ap) - sx0;
  for (let y = 0; y < r.h; y++) {
    const ay = Math.floor((map.y + (r.y + y + 0.5) * ky - oy) / ap) - sy0, o = y * r.w;
    for (let x = 0; x < r.w; x++) {
      const c = ax[x];
      if (ay >= 0 && ay < SH && c >= 0 && c < SW) { const b = data[ay * SW + c]; if (b) out[o + x] = shapeKind(b); }
      else if (fallback) out[o + x] = fallback[o + x];
    }
  }
  return out;
}

/**
 * The whole job of one patch (patchRects): the depth tw x th read from the untouched (plain) arrays over `read`, written in code
 * `lo`; the hole kinds from the
 * drawn shape when there is one (`shape`: a depthLink.shape raster over `read`, or `shapeOf(sceneRect)` that gives it), else from
 * `cells` = the target hole set.
 * @returns {{write, read, job, shapeMs}} job = patchRegion's input (q0 / g0 / flags of `read`, out = `write` inside it); shapeMs =
 *   the time the hole kinds took (the shape asked for and sampled)
 */
export function patchJob({ q, g = null, dt = null, tw, th, cells, mw, mh, geo, map, change, ground, hi = 1, lo = 0, sigma, rim = 0, rubble = 0, reach = 0, shape = null, shapeOf = null }) {
  const { write, read } = patchRects({ tw, th, geo, map, change, sigma, rim, slope: !!g, reach, rubble });
  const t0 = performance.now();
  shape ??= shapeOf?.(texelsToScene(read, map, tw, th)) ?? null;
  const cellFlags = holeTexels(cells, mw, mh, geo, map, tw, th, read);
  const flags = shape?.data ? shapeTexels(shape, map, tw, th, read, cellFlags) : cellFlags;
  return {
    write, read, shapeMs: performance.now() - t0,
    job: { q0: readRect(q, tw, read), g0: g ? readRect(g, tw, read, 2) : null, dt0: dt ? readRect(dt, tw, read, 2) : null, flags, rw: read.w, rh: read.h, ground, hi, lo, sigma, rim, rubble,
      out: { x: write.x - read.x, y: write.y - read.y, w: write.w, h: write.h } }
  };
}

/** Update the coarse max / min grid (tiles.mjs blockMax) over texel rect `r` of heights q (tw wide). */
export function updateBlocks(grid, q, tw, th, r, B = 8) {
  if (!grid?.m || !(r.w > 0) || !(r.h > 0)) return;
  const bx0 = Math.floor(r.x / B), bx1 = Math.floor((r.x + r.w - 1) / B), by0 = Math.floor(r.y / B), by1 = Math.floor((r.y + r.h - 1) / B);
  for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) {
    let m = 0, n = 255;
    for (let y = by * B, ye = Math.min(th, y + B); y < ye; y++) for (let x = bx * B, xe = Math.min(tw, x + B); x < xe; x++) {
      const v = q[y * tw + x];
      if (v > m) m = v;
      if (v < n) n = v;
    }
    grid.m[by * grid.mw + bx] = m;
    if (grid.n) grid.n[by * grid.mw + bx] = n;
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
/** Is moinen-maps' weather link (api.weather.depthLink) one this module understands? (v1: layers() -> {ground} | null) */
export const weatherLinkUsable = (link) => !!link && link.v === LINK_VERSION && typeof link.layers === "function";

export const linkUsable = (link) => !!link && link.v === LINK_VERSION && typeof link.layers === "function" && typeof link.bounds === "function";
