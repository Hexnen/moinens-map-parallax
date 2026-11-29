// Depth painting, pure parts (dev/depth-paint.md §3, §5; phase 2 "MVP-b"). No PIXI, no Foundry: shared by the main thread
// (depth-paint.mjs), the depth worker (depth-io.mjs) and the Node tests (dev/test-depth-edit.mjs).
//
// The "tower" (§3.1): G = the generated depth after the clean-up (16 bit), E = the GM's edit layer (sparse 64 x 64 tiles), B = G
// with E on top (16 bit), Q = B in 8 bits with moinen-maps' craters (the GPU's R8 texture; drape.mjs keeps B's bytes as its
// "pristine" copy when there are craters). Per texel E holds one 16-bit value v and one 8-bit weight w:
//   w = 0: an offset,  B = G + (v - BIAS) / DSCALE                      (raise / lower / smooth on untouched ground)
//   w > 0: a target,   B = lerp(G, ground + (v - BIAS) / DSCALE, w / 255) (set height / level: a roof stays a roof when the
//                                                                          model is run again or the ground changes)
// v = BIAS, w = 0 is "no edit". E lives on the canonical grid (depthSize(.., "full")), whatever the client's quality.
import { clamp } from "./core.mjs";

export const TILE = 64;
export const TILE_N = TILE * TILE;
export const BIAS = 32768;
export const DSCALE = 16384;
export const H16 = 65535;
/** Owner decision P9: the brush may go this far below the ground (canals, cellars, craters). */
export const PIT_MAX = 0.3;
export const EDIT_V = 1;
/** Versions kept in the scene flag (design §3.3) and the files they rotate through (current + KEEP older + the next one). */
export const KEEP = 5;
export const SLOTS = KEEP + 2;   // (the next write never touches a file the flag still names)
/** Undo: steps and bytes (whichever comes first; design §3.4). */
export const UNDO_STEPS = 100;
export const UNDO_BYTES = 64 << 20;
/**
 * Texels stamped per frame (design §5.3): the session starts at BUDGET_START (the first strokes run before the JIT has warmed
 * the brush loop: measured live 12.8 ms for 200 000 cold texels, ~30 ns / texel warm) and moves between BUDGET_MIN and BUDGET.
 */
export const BUDGET = 300000;
export const BUDGET_START = 15000;
export const BUDGET_MIN = 15000;
/**
 * Main-thread ms of painting work per frame above which the texel budget halves, below LOW it grows by 25 %. The rest of a
 * painting frame measured ~1.7 ms (render + gl.finish, 1600 x 900), so HIGH keeps the whole frame well under 6.06 ms (165 Hz).
 */
export const WORK_HIGH_MS = 3;
export const WORK_LOW_MS = 2;
/** Airbrush: a dab every TICK_MS while the button is held (independent of the frame rate). */
export const TICK_MS = 16;
/** Raise / lower: depth units per second at strength 1 (0.5 unit = 1.1 squares of height). */
export const RAISE_RATE = 0.5;
/** Set height / level / erase / smooth: the share of the way to the goal per dab at strength 1 (just below 1: a hard set). */
export const PULL_RATE = 0.35;
export const AUTOSAVE_MS = 5000;
/** The diff preview: +-DIFF_SPAN depth units is full red / blue. */
export const DIFF_SPAN = 0.25;
/** Brush tools of the Depth layer ("pick" = the eyedropper; "inspect" = preview only). */
export const BRUSHES = Object.freeze(["raise", "set", "level", "smooth", "erase"]);
/** Phase 3 shape tools (depth-shape-core.mjs): footprints at a height, a ramp between two points, a stamp. */
export const SHAPES = Object.freeze(["rect", "poly", "ramp", "stamp"]);
export const TOOLS = Object.freeze(["inspect", ...BRUSHES, ...SHAPES, "pick"]);
export const ROOFS = Object.freeze(["flat", "gable", "hip"]);
export const CURVES = Object.freeze(["linear", "smooth", "steps"]);
/** Roof rise above the eave and a stamp's white above its base (depth units). */
export const RISE_RANGE = Object.freeze([0, 1]);
/** Soft edge of a footprint, grid squares. */
export const EDGE_RANGE = Object.freeze([0, 5]);
export const BUILTIN_STAMPS = Object.freeze(["dome", "cone", "pyramid"]);
export const BUILTIN = "builtin:";
export const SIZE_RANGE = Object.freeze([0.1, 20]);
export const TARGET_RANGE = Object.freeze([-PIT_MAX, 1]);

export const to16 = (v) => Math.round(clamp(v, 0, 1) * H16);
/** 16-bit height -> the 8-bit byte the GPU gets (= core.mjs quantize of the same height). */
export const LUT = (() => { const l = new Uint8Array(65536); for (let i = 0; i < 65536; i++) l[i] = Math.round((i * 255) / H16); return l; })();
export const lowOf = (ground) => Math.max(0, ground - PIT_MAX);
const clampV = (x) => (x < 0 ? 0 : x > H16 ? H16 : Math.round(x));

/** B (0..1) of a texel with generated height G, edit (v, w), ground g; clamped to [min(lo, G), 1]. */
export function editedHeight(G, v, w, g, lo = lowOf(g)) {
  const t = (v - BIAS) / DSCALE;
  const B = w ? G + (w / 255) * (g + t - G) : G + t;
  const m = Math.min(lo, G);
  return B < m ? m : B > 1 ? 1 : B;
}

// ------------------------------------------------------------------ the edit layer

export class EditLayer {
  constructor(w, h) {
    this.w = w; this.h = h;
    this.tw = Math.ceil(w / TILE); this.th = Math.ceil(h / TILE);
    /** tile index (ty * tw + tx) -> {v: Uint16Array, w: Uint8Array} (TILE x TILE, row major) */
    this.tiles = new Map();
  }
  static blank() { return { v: new Uint16Array(TILE_N).fill(BIAS), w: new Uint8Array(TILE_N) }; }
  ensure(i) { let t = this.tiles.get(i); if (!t) { t = EditLayer.blank(); this.tiles.set(i, t); } return t; }
  /** Texel rect {x, y, w, h} of tile i (clipped to the layer). */
  tileRect(i) {
    const x = (i % this.tw) * TILE, y = Math.floor(i / this.tw) * TILE;
    return { x, y, w: Math.min(TILE, this.w - x), h: Math.min(TILE, this.h - y) };
  }
  /** Drop tiles that hold no edit. */
  prune() { for (const [i, t] of this.tiles) if (isBlank(t)) this.tiles.delete(i); return this; }
  get bytes() { return this.tiles.size * TILE_N * 3; }
  /** Copies of every tile: [{i, v, w}] (for the worker, the undo history, the save). */
  toList() { return [...this.tiles].map(([i, t]) => ({ i, v: t.v.slice(), w: t.w.slice() })); }
  static fromList(w, h, list) {
    const E = new EditLayer(w, h);
    for (const t of list ?? []) if (t && t.v?.length === TILE_N && t.w?.length === TILE_N) E.tiles.set(t.i, { v: t.v, w: t.w });
    return E;
  }
}
export function isBlank(t) {
  for (let k = 0; k < TILE_N; k++) if (t.w[k] || t.v[k] !== BIAS) return false;
  return true;
}
const sameTile = (a, b) => {
  if (!a || !b) return !a && !b ? true : isBlank(a ?? b);
  for (let k = 0; k < TILE_N; k++) if (a.v[k] !== b.v[k] || a.w[k] !== b.w[k]) return false;
  return true;
};

/** The layer as PNG pixels (design §3.3): R = high byte of v, G = low byte, B = w, A = 255 (no premultiplication). */
export function encodeRGBA(E) {
  const out = new Uint8ClampedArray(E.w * E.h * 4);
  // every texel "no edit" (128, 0, 0, 255) first, then the tiles
  new Uint32Array(out.buffer).fill(new Uint32Array(Uint8Array.of(BIAS >> 8, 0, 0, 255).buffer)[0]);
  for (const [i, t] of E.tiles) {
    const r = E.tileRect(i);
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const k = y * TILE + x, o = ((r.y + y) * E.w + r.x + x) * 4;
      out[o] = t.v[k] >> 8; out[o + 1] = t.v[k] & 255; out[o + 2] = t.w[k];
    }
  }
  return out;
}

/** PNG pixels (w x h RGBA) -> the layer (tiles without an edit are not kept). */
export function decodeRGBA(rgba, w, h) {
  const E = new EditLayer(w, h);
  for (let ty = 0; ty < E.th; ty++) for (let tx = 0; tx < E.tw; tx++) {
    const i = ty * E.tw + tx, r = E.tileRect(i);
    let t = null;
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const o = ((r.y + y) * w + r.x + x) * 4, v = (rgba[o] << 8) | rgba[o + 1], wt = rgba[o + 2];
      if (v === BIAS && !wt) continue;
      t ??= E.ensure(i);
      t.v[y * TILE + x] = v; t.w[y * TILE + x] = wt;
    }
  }
  return E;
}

// ------------------------------------------------------------------ composition (worker: load, hot swap; main: undo)

/** Column / row lookup of a grid of n texels into the canonical grid of `cn` (the client may be smaller: "light" quality). */
export function canonMap(n, cn) {
  const m = new Int32Array(n);
  for (let x = 0; x < n; x++) m[x] = Math.min(cn - 1, Math.floor(((x + 0.5) * cn) / n));
  return m;
}

/** The texel rect of grid w x h that canonical rect `r` (of E) covers. */
export function toGrid(r, E, w, h) {
  const x0 = Math.floor((r.x * w) / E.w), y0 = Math.floor((r.y * h) / E.h);
  const x1 = Math.ceil(((r.x + r.w) * w) / E.w), y1 = Math.ceil(((r.y + r.h) * h) / E.h);
  return clipRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, w, h);
}

/**
 * Apply E in place to float heights S (w x h, grid possibly smaller than E's: nearest canonical texel). Only texels under
 * an edit change. `q` (optional) gets the new bytes of those texels. `G16` (optional): G read from it (exactly as composeRect
 * and the brush read it), not from S's float32. @returns {number} texels changed
 */
export function applyEdits(S, w, h, E, ground, q = null, G16 = null) {
  if (!E?.tiles.size) return 0;
  const cx = canonMap(w, E.w), cy = canonMap(h, E.h), lo = lowOf(ground);
  let n = 0;
  for (const [i, t] of E.tiles) {
    const r = toGrid(E.tileRect(i), E, w, h), tr = E.tileRect(i);
    for (let y = r.y; y < r.y + r.h; y++) {
      const ey = cy[y] - tr.y;
      if (ey < 0 || ey >= tr.h) continue;
      for (let x = r.x; x < r.x + r.w; x++) {
        const ex = cx[x] - tr.x;
        if (ex < 0 || ex >= tr.w) continue;
        const k = ey * TILE + ex, v = t.v[k], wt = t.w[k];
        if (v === BIAS && !wt) continue;
        // (B in 16 bits, then its byte: the very bytes painting and the hot swap make, LUT[to16(B)])
        const j = y * w + x, B16 = to16(editedHeight(G16 ? G16[j] / H16 : S[j], v, wt, ground, lo));
        S[j] = B16 / H16; n++;
        if (q) q[j] = LUT[B16];
      }
    }
  }
  return n;
}

/** Heights (0..1 in 16-bit steps, Float32 r.w x r.h) of rect `r` of grid w x h: G (16 bit, w x h) with E on top. */
export function composeRect(G16, w, h, E, r, ground) {
  const out = new Float32Array(r.w * r.h), lo = lowOf(ground);
  const cx = E && E.w !== w ? canonMap(w, E.w) : null, cy = E && E.h !== h ? canonMap(h, E.h) : null;
  let ti = -1, t = null;
  for (let y = 0; y < r.h; y++) {
    const yy = r.y + y, ey = cy ? cy[yy] : yy;
    for (let x = 0; x < r.w; x++) {
      const xx = r.x + x, G = G16[yy * w + xx] / H16;
      let B = G;
      if (E?.tiles.size) {
        const ex = cx ? cx[xx] : xx, i = (ey >> 6) * E.tw + (ex >> 6);
        if (i !== ti) { ti = i; t = E.tiles.get(i) ?? null; }
        if (t) { const k = ((ey & 63) << 6) | (ex & 63); if (t.w[k] || t.v[k] !== BIAS) B = editedHeight(G, t.v[k], t.w[k], ground, lo); }
      }
      out[y * r.w + x] = to16(B) / H16;   // (16-bit steps, as the load and the painting keep B)
    }
  }
  return out;
}

/** Tile indices whose content differs between two layers (same size; null = empty). */
export function changedTiles(a, b) {
  const out = [], seen = new Set();
  for (const L of [a, b]) for (const i of L?.tiles.keys() ?? []) {
    if (seen.has(i)) continue;
    seen.add(i);
    if (!sameTile(a?.tiles.get(i), b?.tiles.get(i))) out.push(i);
  }
  return out.sort((x, y) => x - y);
}

// ------------------------------------------------------------------ rects

export function clipRect(r, w, h) {
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y), x1 = Math.min(w, r.x + r.w), y1 = Math.min(h, r.y + r.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}
export const growRect = (r, m, w, h) => clipRect({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m }, w, h);
export function unionRect(a, b) {
  if (!a || !(a.w > 0 && a.h > 0)) return b && b.w > 0 && b.h > 0 ? { ...b } : null;
  if (!b || !(b.w > 0 && b.h > 0)) return { ...a };
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  return { x: x0, y: y0, w: Math.max(a.x + a.w, b.x + b.w) - x0, h: Math.max(a.y + a.h, b.y + b.h) - y0 };
}
export const intersects = (a, b) => !!a && !!b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Merge rects until at most `max` are left (greedy: the pair whose union adds the least area). */
export function mergeRects(rects, max = 16) {
  const R = rects.filter((r) => r && r.w > 0 && r.h > 0).map((r) => ({ ...r }));
  const area = (r) => r.w * r.h;
  // overlapping or touching rects first, then the cheapest pairs
  for (;;) {
    let best = null, cost = Infinity;
    for (let a = 0; a < R.length; a++) for (let b = a + 1; b < R.length; b++) {
      const u = unionRect(R[a], R[b]), c = area(u) - area(R[a]) - area(R[b]);
      const touch = R[a].x <= R[b].x + R[b].w && R[b].x <= R[a].x + R[a].w && R[a].y <= R[b].y + R[b].h && R[b].y <= R[a].y + R[a].h;
      const k = touch && c <= 0 ? -1 : c;
      if (k < cost) { cost = k; best = [a, b, u]; }
    }
    if (!best || (R.length <= max && cost > 0)) break;
    R[best[0]] = best[2]; R.splice(best[1], 1);
  }
  return R;
}

// ------------------------------------------------------------------ range

export function histOf(q) { const h = new Uint32Array(256); for (let i = 0; i < q.length; i++) h[q[i]]++; return h; }
/** The shader's march range from a histogram of the bytes, never without the ground. */
export function rangeOf(hist, ground) {
  let lo = 0, hi = 255;
  while (lo < 255 && !hist[lo]) lo++;
  while (hi > 0 && !hist[hi]) hi--;
  if (hi < lo) return { hMin: ground, hMax: ground };
  return { hMin: Math.min(lo / 255, ground), hMax: Math.max(hi / 255, ground) };
}

// ------------------------------------------------------------------ brush

/** 1 inside the hard core ((1 - soft) x r), smoothstep down to 0 at r. */
export function falloff(d, r, soft) {
  if (!(d < r)) return 0;
  const r0 = (1 - clamp(soft, 0, 1)) * r;
  if (d <= r0) return 1;
  const t = (d - r0) / Math.max(1e-6, r - r0);
  return 1 - t * t * (3 - 2 * t);
}

/** The texel rect a dab at (x, y) with radius r touches (clipped). */
export const dabRect = (d, w, h) => clipRect({ x: Math.floor(d.x - d.r), y: Math.floor(d.y - d.r), w: Math.ceil(d.x + d.r) - Math.floor(d.x - d.r), h: Math.ceil(d.y + d.r) - Math.floor(d.y - d.r) }, w, h);

/** Per-dab amount of a tool at `strength` (raise: depth units; the others: a share of the way to the goal). */
export function dabAmount(tool, strength) {
  const s = clamp(Number(strength) || 0, 0, 1);
  if (tool === "raise") return (RAISE_RATE * s * TICK_MS) / 1000;
  return s >= 0.999 ? 1 : s * PULL_RATE;
}

/** Points every `spacing` texels from `last` towards `p` (both {x, y}); `last` null = start at p. @returns {{points, last}} */
export function dabsAlong(last, p, spacing) {
  if (!last) return { points: [{ x: p.x, y: p.y }], last: { x: p.x, y: p.y } };
  const dx = p.x - last.x, dy = p.y - last.y, d = Math.hypot(dx, dy), s = Math.max(0.5, spacing);
  if (d < s) return { points: [], last };
  const n = Math.floor(d / s), points = [];
  for (let k = 1; k <= n; k++) points.push({ x: last.x + (dx * k * s) / d, y: last.y + (dy * k * s) / d });
  return { points, last: points[points.length - 1] };
}

/** Median of 16-bit heights over a disc (at most ~maxN samples, strided), 0..1; null off the grid. */
export function discMedian16(B16, w, h, cx, cy, r, maxN = 4096) {
  if (!(cx >= 0 && cy >= 0 && cx < w && cy < h)) return null;
  const R = Math.max(0.5, r), st = Math.max(1, Math.ceil(Math.sqrt((Math.PI * R * R) / maxN))), vals = [];
  for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(h - 1, Math.ceil(cy + R)); y += st) {
    for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(w - 1, Math.ceil(cx + R)); x += st) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= R * R + 0.5) vals.push(B16[y * w + x]);
    }
  }
  if (!vals.length) vals.push(B16[Math.floor(cy) * w + Math.floor(cx)]);
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1] / H16;
}

/**
 * Box-blurred heights (two box passes per axis, radius rb; ~Gaussian) of rect `r` of B16 (w x h), read with a margin and
 * clamped at the grid's edges. Float32 r.w x r.h, 0..1. A wide blur (rb > 3) runs on a grid `step` = rb / 3 times coarser
 * (sampled block means, blurred, then bilinear back): a big smoothing brush costs ~1 / step^2 of the full work (live: 900 x 900 texels
 * per dab at full resolution took > 6 ms).
 */
export function blurRect16(B16, w, h, r, rb) {
  const step = rb > 3 ? Math.floor(rb / 3) : 1;
  if (step > 1) return blurCoarse(B16, w, h, r, rb, step);
  const m = 2 * rb, R = clipRect({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m }, w, h);
  let A = new Float32Array(R.w * R.h), T = new Float32Array(R.w * R.h);
  for (let y = 0; y < R.h; y++) for (let x = 0; x < R.w; x++) A[y * R.w + x] = B16[(R.y + y) * w + R.x + x] / H16;
  const k = 2 * rb + 1;
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < R.h; y++) {
      const o = y * R.w; let s = 0;
      for (let i = -rb; i <= rb; i++) s += A[o + clamp(i, 0, R.w - 1)];
      for (let x = 0; x < R.w; x++) { T[o + x] = s / k; s += A[o + clamp(x + rb + 1, 0, R.w - 1)] - A[o + clamp(x - rb, 0, R.w - 1)]; }
    }
    for (let x = 0; x < R.w; x++) {
      let s = 0;
      for (let i = -rb; i <= rb; i++) s += T[clamp(i, 0, R.h - 1) * R.w + x];
      for (let y = 0; y < R.h; y++) { A[y * R.w + x] = s / k; s += T[clamp(y + rb + 1, 0, R.h - 1) * R.w + x] - T[clamp(y - rb, 0, R.h - 1) * R.w + x]; }
    }
  }
  const out = new Float32Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) out[y * r.w + x] = A[(r.y - R.y + y) * R.w + r.x - R.x + x];
  return out;
}

/** Two box passes per axis (radius rb, edges clamped) over a Float32 grid gw x gh, in place (T = scratch of the same size). */
function boxBlur2(A, T, gw, gh, rb) {
  const k = 2 * rb + 1;
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < gh; y++) {
      const o = y * gw; let s = 0;
      for (let i = -rb; i <= rb; i++) s += A[o + clamp(i, 0, gw - 1)];
      for (let x = 0; x < gw; x++) { T[o + x] = s / k; s += A[o + clamp(x + rb + 1, 0, gw - 1)] - A[o + clamp(x - rb, 0, gw - 1)]; }
    }
    for (let x = 0; x < gw; x++) {
      let s = 0;
      for (let i = -rb; i <= rb; i++) s += T[clamp(i, 0, gh - 1) * gw + x];
      for (let y = 0; y < gh; y++) { A[y * gw + x] = s / k; s += T[clamp(y + rb + 1, 0, gh - 1) * gw + x] - T[clamp(y - rb, 0, gh - 1) * gw + x]; }
    }
  }
}

/** blurRect16 on a grid `step` times coarser (block means over rect r grown by 2 rb, clipped), sampled back bilinearly. */
function blurCoarse(B16, w, h, r, rb, step) {
  const m = 2 * rb, R = clipRect({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m }, w, h);
  const gw = Math.ceil(R.w / step), gh = Math.ceil(R.h / step), A = new Float32Array(gw * gh), T = new Float32Array(gw * gh);
  // block means from a 4 x 4-ish lattice of samples per block (the blur that follows is ~3 blocks wide: no visible aliasing)
  const ss = Math.max(1, Math.floor(step / 4)), o = ss >> 1;
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const x0 = R.x + gx * step, y0 = R.y + gy * step, x1 = Math.min(R.x + R.w, x0 + step), y1 = Math.min(R.y + R.h, y0 + step);
    let s = 0, n = 0;
    for (let y = Math.min(y1 - 1, y0 + o); y < y1; y += ss) for (let x = Math.min(x1 - 1, x0 + o), j = y * w + x; x < x1; x += ss, j += ss) { s += B16[j]; n++; }
    A[gy * gw + gx] = s / (n * H16);
  }
  boxBlur2(A, T, gw, gh, Math.max(1, Math.round(rb / step)));
  // bilinear back: the column lerp of each output row first (one coarse row pair per output row), then along x
  const out = new Float32Array(r.w * r.h), X0 = new Int32Array(r.w), TX = new Float32Array(r.w), C = new Float32Array(gw);
  for (let x = 0; x < r.w; x++) { const fx = clamp((r.x + x + 0.5 - R.x) / step - 0.5, 0, gw - 1); X0[x] = Math.min(gw - 2, Math.floor(fx)); TX[x] = fx - X0[x]; }
  for (let y = 0; y < r.h; y++) {
    const fy = clamp((r.y + y + 0.5 - R.y) / step - 0.5, 0, gh - 1), y0 = Math.min(Math.max(0, gh - 2), Math.floor(fy)), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
    for (let gx = 0; gx < gw; gx++) C[gx] = A[y0 * gw + gx] + (A[y1 * gw + gx] - A[y0 * gw + gx]) * ty;
    const o = y * r.w;
    if (gw < 2) { out.fill(C[0], o, o + r.w); continue; }
    for (let x = 0; x < r.w; x++) { const i = X0[x]; out[o + x] = C[i] + (C[i + 1] - C[i]) * TX[x]; }
  }
  return out;
}

/** v for a texel of weight w so that B = `want` (offset: w = 0; target: the same weight, a new target). */
function vFor(w, G, want, g) {
  return w ? clampV(BIAS + ((want - G) / (w / 255) + G - g) * DSCALE) : clampV(BIAS + (want - G) * DSCALE);
}

const OUT = new Int32Array(2);
const ret = (v, w) => { OUT[0] = v; OUT[1] = w; return OUT; };
/**
 * The new edit (v, w) of one texel under one dab. G, B = generated / current height (0..1); f = the brush profile there;
 * `blur` = the smoothed height (smooth only). Returns [v, w] in a shared Int32Array(2) (no garbage per texel: read it at once). Pure (tested per tool).
 */
export function texelEdit(tool, v, w, G, B, f, d, g, blur = 0) {
  const a = Math.min(1, d.a * f), lo = lowOf(g), m = Math.min(lo, G);
  if (!(a > 0)) return ret(v, w);
  switch (tool) {
    case "raise": return ret(vFor(w, G, clamp(B + d.dir * a, m, 1), g), w);
    case "smooth": return ret(vFor(w, G, clamp(B + a * (blur - B), m, 1), g), w);
    case "erase": {
      if (w) { let w2 = Math.floor(w * (1 - a)); if (w2 === w && a > 0.004) w2 = w - 1; return w2 > 0 ? ret(v, w2) : ret(BIAS, 0); }
      const v2 = BIAS + Math.trunc((v - BIAS) * (1 - a));
      return ret(Math.abs(v2 - BIAS) <= 1 && a > 0.004 ? BIAS : v2, 0);
    }
    case "set": case "level": {
      // the target stays exactly the asked height above the ground; the weight carries how far the texel has got there
      const target = clamp(d.target, m, 1), want = B + a * (target - B), T = target - g, den = target - G;
      const tv = clampV(BIAS + T * DSCALE);
      let W = Math.abs(den) > 1e-5 ? (want - G) / den : (w ? w / 255 : a);
      if (!(W >= 0 && W <= 1.0001)) return ret(clampV(BIAS + (want - g) * DSCALE), 255);   // (an offset texel past the target: pinned)
      let wq = Math.round(Math.min(1, W) * 255);
      if (w && v === tv && wq <= w && a > 0.004) wq = Math.min(255, w + 1);
      if (!wq) return ret(v, w);
      return ret(tv, wq);
    }
    default: return ret(v, w);
  }
}

/**
 * Stamp rows [y0, y1) of dab `d` = {tool, x, y, r, soft, a, dir, target} (texels of the canonical grid) into the tower.
 * ctx = {E, G16, B16, q (base bytes, 8 bit), w, h, ground, hist (Uint32Array 256 or null), touch(i) (before tile i changes:
 * the undo copy), rect (the rows' rect), blur (smooth only: Float32 over blurRect, default `rect`)}.
 * @returns {{n: number, changed: number, rect: {x, y, w, h}|null}} texels visited (inside the disc), texels changed and their rect
 */
export function stampRows(ctx, d, y0, y1) {
  const { E, G16, B16, q, w, ground, hist } = ctx, R = ctx.rect, BR = ctx.blurRect ?? R, lo = lowOf(ground);
  let n = 0, changed = 0, x0c = Infinity, x1c = -1, y0c = Infinity, y1c = -1, lastI = -1, t = null, touchedI = -1;
  for (let y = y0; y < y1; y++) {
    const dy = y + 0.5 - d.y, hw = d.r * d.r - dy * dy;
    if (!(hw > 0)) continue;
    // only the row's span inside the disc (texel centres): the corners of the dab rect cost nothing
    const s = Math.sqrt(hw), xa = Math.max(R.x, Math.ceil(d.x - s - 0.5)), xb = Math.min(R.x + R.w, Math.floor(d.x + s - 0.5) + 1);
    for (let x = xa; x < xb; x++) {
      n++;
      const dx = x + 0.5 - d.x, f = falloff(Math.sqrt(dx * dx + dy * dy), d.r, d.soft);
      if (!f) continue;
      const j = y * w + x, i = (y >> 6) * E.tw + (x >> 6), k = ((y & 63) << 6) | (x & 63);
      if (i !== lastI) { lastI = i; t = E.tiles.get(i) ?? null; }
      const v = t ? t.v[k] : BIAS, wt = t ? t.w[k] : 0, G = G16[j] / H16;
      const o = texelEdit(d.tool, v, wt, G, B16[j] / H16, f, d, ground, ctx.blur ? ctx.blur[(y - BR.y) * BR.w + x - BR.x] : 0);
      const v2 = o[0], w2 = o[1];
      if (v2 === v && w2 === wt) continue;
      if (touchedI !== i) { touchedI = i; ctx.touch?.(i); }
      t ??= E.ensure(i);
      t.v[k] = v2; t.w[k] = w2;
      const b = to16(editedHeight(G, v2, w2, ground, lo));
      B16[j] = b;
      const nq = LUT[b];
      if (q[j] !== nq) { if (hist) { hist[q[j]]--; hist[nq]++; } q[j] = nq; }
      changed++;
      if (x < x0c) x0c = x; if (x > x1c) x1c = x; if (y < y0c) y0c = y; if (y > y1c) y1c = y;
    }
  }
  return { n, changed, rect: x1c < 0 ? null : { x: x0c, y: y0c, w: x1c - x0c + 1, h: y1c - y0c + 1 } };
}

/**
 * Put tile i of E back to `state` (a {v, w} copy, or null = no edits), recomputing B16 / q of the texels whose edit changes.
 * @returns {{x, y, w, h}|null} the rect that changed
 */
export function restoreTile(ctx, i, state) {
  const { E, G16, B16, q, w, ground, hist } = ctx, lo = lowOf(ground), r = E.tileRect(i), cur = E.tiles.get(i) ?? null;
  let any = false;
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const k = y * TILE + x;
    const v0 = cur ? cur.v[k] : BIAS, w0 = cur ? cur.w[k] : 0, v1 = state ? state.v[k] : BIAS, w1 = state ? state.w[k] : 0;
    if (v0 === v1 && w0 === w1) continue;
    const j = (r.y + y) * w + r.x + x, b = to16(editedHeight(G16[j] / H16, v1, w1, ground, lo));
    B16[j] = b;
    const nq = LUT[b];
    if (q[j] !== nq) { if (hist) { hist[q[j]]--; hist[nq]++; } q[j] = nq; }
    any = true;
  }
  if (state && !isBlank(state)) E.tiles.set(i, { v: state.v.slice(), w: state.w.slice() }); else E.tiles.delete(i);
  return any ? r : null;
}

// ------------------------------------------------------------------ undo

/** Bytes an undo step holds. */
export const stepBytes = (s) => (s.before.size + (s.after?.size ?? 0)) * TILE_N * 3;
/** Drop the oldest steps beyond UNDO_STEPS / UNDO_BYTES. */
export function trimUndo(list, steps = UNDO_STEPS, bytes = UNDO_BYTES) {
  let total = list.reduce((a, s) => a + stepBytes(s), 0);
  while (list.length > steps || (list.length > 1 && total > bytes)) total -= stepBytes(list.shift());
  return list;
}

// ------------------------------------------------------------------ options, files, flag

/** The brush options of this client (any shape -> clean). target = height above the ground in depth units. */
export function cleanBrush(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const num = (v, a, b, d) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : clamp(Number(v), a, b));
  return {
    size: Math.round(num(o.size, SIZE_RANGE[0], SIZE_RANGE[1], 2) * 100) / 100,
    strength: Math.round(num(o.strength, 0, 1, 0.5) * 100) / 100,
    soft: Math.round(num(o.soft, 0, 1, 0.5) * 100) / 100,
    target: num(o.target, TARGET_RANGE[0], TARGET_RANGE[1], 0.2),
    autosave: o.autosave !== false,
    flat: o.flat === true,
    // phase 3: the shapes' roof, the ridge / stamp rise (depth units), the footprint's soft edge (squares), the ramp's profile,
    // the stamp (a data path or builtin:<name>) and its turn (degrees)
    roof: ROOFS.includes(o.roof) ? o.roof : "flat",
    rise: Math.round(num(o.rise, RISE_RANGE[0], RISE_RANGE[1], 0.1) * 10000) / 10000,
    edge: Math.round(num(o.edge, EDGE_RANGE[0], EDGE_RANGE[1], 0) * 100) / 100,
    curve: CURVES.includes(o.curve) ? o.curve : "linear",
    stamp: typeof o.stamp === "string" && o.stamp.trim() ? o.stamp.trim() : `${BUILTIN}dome`,
    angle: Math.round(num(o.angle, -360, 360, 0))
  };
}
/** Brush size one step smaller / larger (x 1.25, two decimals). */
export const sizeStep = (size, dir) => Math.round(clamp(size * 1.25 ** Math.sign(dir || 0), SIZE_RANGE[0], SIZE_RANGE[1]) * 100) / 100;
export const strengthStep = (s, dir) => Math.round(clamp(s + 0.1 * Math.sign(dir || 0), 0.05, 1) * 100) / 100;

/** The data path of one saved edit layer (slot = 0..SLOTS-1, rotating: no file is ever read while it is written). */
export const editPath = (worldId, sceneId, key, slot) => `worlds/${worldId}/moinens-map-parallax/edits/${sceneId}-${key}.${slot}.png`;
export const editDir = (worldId) => [`worlds/${worldId}/moinens-map-parallax`, `worlds/${worldId}/moinens-map-parallax/edits`];

/**
 * A stored flag entry (flags.<module>.edits.<mapKey>, any shape) -> clean, or null. Phase 3: an entry may be `empty` (every edit
 * cleared: no file, path ""), so clearing keeps the version history; its slot is the last file's (the rotation goes on).
 */
export function cleanEntry(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.path !== "string") return null;
  if (!raw.path && raw.empty !== true) return null;
  const empty = !raw.path;
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const w = Math.round(n(raw.w)), h = Math.round(n(raw.h));
  if (!(w > 0 && h > 0)) return null;
  return {
    path: raw.path, empty, rev: n(raw.rev), slot: clamp(Math.round(n(raw.slot)), 0, SLOTS - 1), w, h, v: n(raw.v) || EDIT_V,
    gen: raw.gen && typeof raw.gen === "object" ? { path: String(raw.gen.path ?? ""), rev: raw.gen.rev ?? null } : null,
    by: String(raw.by ?? ""), at: n(raw.at),
    history: Array.isArray(raw.history) ? raw.history.filter((x) => x && typeof x.path === "string").slice(0, KEEP)
      .map((x) => ({ path: x.path, rev: n(x.rev), at: n(x.at), by: String(x.by ?? "") })) : []
  };
}
/** The next entry after a save: the previous current version goes to the front of the history (at most KEEP). */
export function nextEntry(prev, cur) {
  const p = cleanEntry(prev);
  const history = p ? [{ path: p.path, rev: p.rev, at: p.at, by: p.by }, ...p.history].slice(0, KEEP) : [];
  return { ...cur, empty: !cur.path, v: EDIT_V, history };
}
export const nextSlot = (prev) => { const p = cleanEntry(prev); return p ? (p.slot + 1) % SLOTS : 0; };
/** The slot an empty entry keeps: the last written file's (no file is written; the next save goes on from it). */
export const emptySlot = (prev) => { const p = cleanEntry(prev); return p ? p.slot : SLOTS - 1; };
