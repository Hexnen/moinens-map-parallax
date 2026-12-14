// Pure depth preparation (runs in the depth worker; Node tests dev/test-prep.mjs): RGBA pixels of the aligned, resized depth
// image -> heights 0..1 -> ground (mode) -> the gentle clean-up of the prototype (prep_real.py: floor snap, grey closing with a
// small window, 3x3 median) plus a fitted local floor (tilted / bulging floors of depth models) -> 8-bit heights + range. No DOM.
// 2026-12-06 ("map 3d": tokens floated, the map looked empty): ai-gen's relief tools (api.imgLib levelMap / reliefOf, no copy)
// run first: a map with no relief at all (one value, or only a slope) stays FLAT at the ground (nothing moves, no token is lifted);
// with the clean-up on, a map drawn from an oblique camera loses its sloping floor before the local floor fit (that fit follows
// gentle tilts only: on a slope over the whole range it lifted half the map as one slab).
import { groundMode, snapFloor, quantize, clamp } from "./core.mjs";
import { lib } from "./aigen.mjs";

/**
 * Heights from RGBA bytes (the R channel: grey maps have R = G = B, ai-gen's png-rg16 keeps the high byte in R). Pixels the
 * aligned image did not cover (alpha 0: the depth image ends before the map does) take the nearest covered pixel of their row /
 * column (the covered area is a rectangle: the alignment is a scale + shift).
 */
export function heightsFromRgba(rgba, w, h) {
  const D = new Float32Array(w * h);
  let x0 = w, x1 = -1, y0 = h, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const j = (y * w + x) * 4;
      if (rgba[j + 3] >= 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) return D;   // nothing covered: flat
  for (let y = 0; y < h; y++) {
    const yy = clamp(y, y0, y1);
    for (let x = 0; x < w; x++) {
      // getImageData is NOT premultiplied: a partly covered rim pixel (smoothing, a < 255) already holds the true height, so
      // no division by alpha (that raised the rim, and every uncovered column copied from it, by 255 / a; bughunt r4)
      const xx = clamp(x, x0, x1), j = (yy * w + xx) * 4;
      D[y * w + x] = rgba[j] / 255;
    }
  }
  return D;
}

/** 1D running max (or min) over a window of radius r, in place over a strided line (van Herk / Gil-Werman, O(n)). */
function runLine(src, dst, off, stride, n, r, isMax, g, hbuf) {
  if (r <= 0) { for (let i = 0; i < n; i++) dst[off + i * stride] = src[off + i * stride]; return; }
  const k = 2 * r + 1, m = n + 2 * r;
  const pad = isMax ? -Infinity : Infinity;
  const op = isMax ? Math.max : Math.min;
  const at = (i) => { const t = i - r; return t < 0 || t >= n ? pad : src[off + t * stride]; };
  for (let i = 0; i < m; i++) g[i] = i % k === 0 ? at(i) : op(g[i - 1], at(i));
  for (let i = m - 1; i >= 0; i--) hbuf[i] = (i === m - 1 || (i + 1) % k === 0) ? at(i) : op(hbuf[i + 1], at(i));
  for (let i = 0; i < n; i++) dst[off + i * stride] = op(hbuf[i], g[i + 2 * r]);
}

/** Grey dilation (max) or erosion (min) with a square window of radius r (separable). */
export function morph(D, w, h, r, isMax) {
  const T = new Float32Array(D.length), O = new Float32Array(D.length);
  const g = new Float32Array(Math.max(w, h) + 2 * r + 1), hb = new Float32Array(Math.max(w, h) + 2 * r + 1);
  for (let y = 0; y < h; y++) runLine(D, T, y * w, 1, w, r, isMax, g, hb);
  for (let x = 0; x < w; x++) runLine(T, O, x, w, h, r, isMax, g, hb);
  return O;
}

/** Grey closing (dilate, then erode): fills grooves and thin dark rims narrower than the window. */
export const closing = (D, w, h, r) => (r > 0 ? morph(morph(D, w, h, r, true), w, h, r, false) : D);

/** 3x3 median (edges: clamped neighbours). */
export function median3(D, w, h) {
  const O = new Float32Array(D.length), v = new Float32Array(9);
  for (let y = 0; y < h; y++) {
    const ya = y > 0 ? y - 1 : 0, yb = y < h - 1 ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const xa = x > 0 ? x - 1 : 0, xb = x < w - 1 ? x + 1 : w - 1;
      v[0] = D[ya * w + xa]; v[1] = D[ya * w + x]; v[2] = D[ya * w + xb];
      v[3] = D[y * w + xa]; v[4] = D[y * w + x]; v[5] = D[y * w + xb];
      v[6] = D[yb * w + xa]; v[7] = D[yb * w + x]; v[8] = D[yb * w + xb];
      // partial insertion sort: the 5th smallest
      for (let i = 1; i < 9; i++) { const t = v[i]; let j = i - 1; while (j >= 0 && v[j] > t) { v[j + 1] = v[j]; j--; } v[j + 1] = t; }
      O[y * w + x] = v[4];
    }
  }
  return O;
}

/** Separable box blur of radius r, in place-safe (returns a new array), edges clamped. */
function boxBlur(A, w, h, r) {
  const T = new Float32Array(A.length), O = new Float32Array(A.length), k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += A[y * w + clamp(i, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      T[y * w + x] = acc / k;
      acc += A[y * w + clamp(x + r + 1, 0, w - 1)] - A[y * w + clamp(x - r, 0, w - 1)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += T[clamp(i, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      O[y * w + x] = acc / k;
      acc += T[clamp(y + r + 1, 0, h - 1) * w + x] - T[clamp(y - r, 0, h - 1) * w + x];
    }
  }
  return O;
}

/** Floor band: texels this close above the local floor count as floor while fitting it. */
export const FLOOR_BAND = 0.05;
/** Longer side of the coarse grid the floor surface is fitted on. */
export const FLOOR_GRID = 192;

/**
 * The local floor under every texel. Depth models read a top-down map with a gently tilted or bulging floor (MoGe-3 on the
 * yard: floor values spread over 0.04..0.12), so one ground value leaves parts of the floor above or below it and they move.
 * Fit a smooth floor surface instead: on a coarse grid, the mean of the low texels of each block, then a few rounds of a
 * normalised wide blur over the texels within FLOOR_BAND of the current surface (objects drop out, floor between them stays).
 * Where no floor is near (inside a big roof) the surface falls back towards `g`. Returns the surface at full size.
 */
export function floorSurface(D, w, h, g) {
  const s = Math.max(1, Math.ceil(Math.max(w, h) / FLOOR_GRID)), lw = Math.ceil(w / s), lh = Math.ceil(h / s);
  const low = new Float32Array(lw * lh);
  for (let by = 0; by < lh; by++) for (let bx = 0; bx < lw; bx++) {
    const x0 = bx * s, y0 = by * s, x1 = Math.min(w, x0 + s), y1 = Math.min(h, y0 + s);
    let mn = Infinity;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mn = Math.min(mn, D[y * w + x]);
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = D[y * w + x]; if (v <= mn + 0.02) { sum += v; n++; } }
    low[by * lw + bx] = sum / n;
  }
  const r = Math.max(2, Math.round(Math.min(lw, lh) * 0.05));
  let F = new Float32Array(low.length).fill(g);
  const M = new Float32Array(low.length), V = new Float32Array(low.length);
  for (let it = 0; it < 4; it++) {
    for (let i = 0; i < low.length; i++) { const m = low[i] < F[i] + FLOOR_BAND ? 1 : 0; M[i] = m; V[i] = m * low[i]; }
    let bm = M, bv = V;
    for (let p = 0; p < 3; p++) { bm = boxBlur(bm, lw, lh, r); bv = boxBlur(bv, lw, lh, r); }
    const eps = 0.02;
    for (let i = 0; i < F.length; i++) F[i] = (bv[i] + eps * g) / (bm[i] + eps);
  }
  // bilinear up to the full size
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = clamp((y + 0.5) / s - 0.5, 0, lh - 1), y0 = Math.floor(fy), y1 = Math.min(lh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = clamp((x + 0.5) / s - 0.5, 0, lw - 1), x0 = Math.floor(fx), x1 = Math.min(lw - 1, x0 + 1), tx = fx - x0;
      const a = F[y0 * lw + x0] + (F[y0 * lw + x1] - F[y0 * lw + x0]) * tx;
      const b = F[y1 * lw + x0] + (F[y1 * lw + x1] - F[y1 * lw + x0]) * tx;
      out[y * w + x] = a + (b - a) * ty;
    }
  }
  return out;
}

/** Heights over the local floor, rebased on `g`; nothing goes below the floor (no pits in phase 1). */
export function flattenFloor(D, w, h, g) {
  const F = floorSurface(D, w, h, g), O = new Float32Array(D.length);
  for (let i = 0; i < D.length; i++) O[i] = clamp(g + Math.max(0, D[i] - F[i]), 0, 1);
  return O;
}

/** Closing window radius: 0.4 % of the shorter side of the MAP, in depth px (prep_real.py), at least 1. */
export const closingRadius = (w, h, mapScale = 1) => Math.max(1, Math.round(Math.min(w, h) * 0.004));

/**
 * The whole preparation. `D` heights 0..1 at the target size. `ground` = the scene's own (0..1) or null (= mode, measured
 * BEFORE the clean-up). `clean` = the gentle clean-up. Returns 8-bit heights and their range / ground as the shader sees them
 * (quantised, so ground texels equal the ground uniform exactly).
 * `keep` also returns the float heights as `S`.
 * @returns {{q: Uint8Array, ground: number, groundAuto: number, hMin: number, hMax: number, S?: Float32Array}}
 */
export function prepareHeights(D, w, h, { ground = null, clean = true, level = true, keep = false } = {}) {
  const img = lib("img");
  if (!level) D = fillBlank(D);   // only image-model maps are not levelled (wantsLevel)
  const relief = img.reliefOf(D, w, h);
  if (relief.flat) return flatHeights(D, w, h, ground, relief, keep);
  let leveled = 0;
  if (clean && level) { const L = img.levelMap(D, w, h); if (L.leveled) { D = L.D; leveled = L.tilt; } }
  const groundAuto = groundMode(D);
  const g = ground ?? groundAuto;
  let S = D;
  if (clean) {
    // an image-model map (not levelled): its floor is flat already, and the local fit would raise whatever lies next to
    // something lower (a balcony); only nothing goes below the floor
    const L = level ? flattenFloor(D, w, h, g) : D.map((v) => (v > g ? v : g));
    S = new Float32Array(D.length);
    for (let i = 0; i < D.length; i++) S[i] = snapFloor(L[i], g);
    S = median3(closing(S, w, h, closingRadius(w, h)), w, h);
    // the closing / median must not lift the ground back off itself: re-snap the floor band once
    for (let i = 0; i < S.length; i++) S[i] = snapFloor(S[i], g);
  }
  const q = new Uint8Array(S.length);
  let mn = 255, mx = 0;
  for (let i = 0; i < S.length; i++) { const v = quantize(S[i]); q[i] = v; if (v < mn) mn = v; if (v > mx) mx = v; }
  const gq = quantize(g) / 255;
  const r = { q, ground: gq, groundAuto, hMin: Math.min(mn / 255, gq), hMax: Math.max(mx / 255, gq), flat: false, leveled };
  if (keep) r.S = S;   // the float heights before quantising (the cursor light's slope map is made from them)
  return r;
}

/**
 * Does this depth file want its "sloping floor" taken away? Not a map an image model drew (ai-gen "generative-" files): it is
 * drawn straight from above, and the floor fit reads a tilt into it that bends every wall (2026-12-14, "nowa mapa").
 */
export const wantsLevel = (url) => !/\.generative-[^/]*_depth\.\w+(\?|$)/i.test(String(url ?? ""));

/**
 * An image model draws "nothing there" (the black outside a building) as no depth, saved as 0: left alone it becomes the
 * ground and the whole floor stands up from it. Such a map (a real share of zeros with a clear gap above them) takes its
 * floor's height there instead. A map whose floor IS 0 has no gap and stays as it is.
 */
export function fillBlank(D, { minShare = 0.05, gapShare = 0.03 } = {}) {
  let blank = 0, gap = 0, n = 0;
  for (let i = 0; i < D.length; i++) { if (D[i] <= 0.02) blank++; else if (D[i] <= 0.2) gap++; }
  if (!(blank >= minShare * D.length) || gap > gapShare * D.length) return D;
  const rest = new Float32Array(D.length - blank - gap);
  for (let i = 0; i < D.length; i++) if (D[i] > 0.2) rest[n++] = D[i];
  if (!n) return D;
  const floor = groundMode(rest);
  return D.map((v) => (v <= 0.02 ? floor : v));
}

/** A depth with no relief: every texel at the ground (the scene's own, else the mode), so nothing leans and no token rises. */
function flatHeights(D, w, h, ground, relief, keep) {
  const groundAuto = groundMode(D), g = ground ?? groundAuto, b = quantize(g), gq = b / 255;
  const r = { q: new Uint8Array(w * h).fill(b), ground: gq, groundAuto, hMin: gq, hMax: gq, flat: relief.why || "uniform", leveled: 0 };
  if (keep) r.S = new Float32Array(w * h).fill(gq);
  return r;
}
