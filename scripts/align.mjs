// Pure auto-alignment of a depth map to its map (proposal §5.4, port of proto/align2.py): generator depth maps drift inside the
// image (scale 1-3 % off, shifted by up to ~20 px). Model: map px (x, y) reads depth px ((x - W/2) sx + W/2 + tx) * dw / W (and
// the same in y; core.mjs mapToDepth). Score: normalised cross-correlation of the edge strength (blurred gradient magnitude) of
// the map's luminance and of the warped depth. Search: coarse to fine over three sizes, coordinate descent over (sx, tx) and
// (sy, ty) (no rotation: x and y are nearly independent), a 5 x 5 grid per pair. Runs in the depth worker; Node tests
// dev/test-align.mjs.

/** Box-downscale a grey image to fit `maxSide` (integer-free: area average over the source footprint). */
export function downscale(src, w, h, maxSide) {
  const f = Math.max(w, h) / maxSide;
  if (f <= 1) return { a: src, w, h };
  const W = Math.max(1, Math.round(w / f)), H = Math.max(1, Math.round(h / f));
  const out = new Float32Array(W * H);
  const fx = w / W, fy = h / H;
  for (let Y = 0; Y < H; Y++) {
    const y0 = Math.floor(Y * fy), y1 = Math.max(y0 + 1, Math.floor((Y + 1) * fy));
    for (let X = 0; X < W; X++) {
      const x0 = Math.floor(X * fx), x1 = Math.max(x0 + 1, Math.floor((X + 1) * fx));
      let s = 0, n = 0;
      for (let y = y0; y < y1 && y < h; y++) for (let x = x0; x < x1 && x < w; x++) { s += src[y * w + x]; n++; }
      out[Y * W + X] = n ? s / n : 0;
    }
  }
  return { a: out, w: W, h: H };
}

/** Separable gaussian blur (sigma px), clamped edges. */
export function blur(a, w, h, sigma) {
  if (!(sigma > 0)) return a;
  const r = Math.max(1, Math.ceil(sigma * 3)), k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let i = -r; i <= r; i++) v += k[i + r] * a[y * w + Math.min(w - 1, Math.max(0, x + i))];
    t[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let i = -r; i <= r; i++) v += k[i + r] * t[Math.min(h - 1, Math.max(0, y + i)) * w + x];
    o[y * w + x] = v;
  }
  return o;
}

/** Gradient magnitude (Sobel), clamped edges. */
export function gradMag(a, w, h) {
  const o = new Float32Array(a.length);
  const at = (x, y) => a[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
    const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
    o[y * w + x] = Math.hypot(gx, gy);
  }
  return o;
}

/** Edge strength as the score sees it (proto gm: gaussian 1.2, then Sobel magnitude). */
export const edges = (a, w, h, sigma = 1.2) => gradMag(blur(a, w, h, sigma), w, h);

/** Bilinear sample with clamped edges. */
function bilin(a, w, h, x, y) {
  x = Math.min(w - 1, Math.max(0, x)); y = Math.min(h - 1, Math.max(0, y));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = x - x0, fy = y - y0;
  const r0 = a[y0 * w + x0] * (1 - fx) + a[y0 * w + x1] * fx, r1 = a[y1 * w + x0] * (1 - fx) + a[y1 * w + x1] * fx;
  return r0 * (1 - fy) + r1 * fy;
}

/** The depth warped onto the map's grid (W x H) under {sx, sy, tx, ty} (tx / ty in px of THIS grid). */
export function warp(dep, dw, dh, W, H, p) {
  const o = new Float32Array(W * H), kx = dw / W, ky = dh / H;
  for (let y = 0; y < H; y++) {
    const Y = ((y - H / 2) * p.sy + H / 2 + p.ty) * ky;
    for (let x = 0; x < W; x++) o[y * W + x] = bilin(dep, dw, dh, ((x - W / 2) * p.sx + W / 2 + p.tx) * kx, Y);
  }
  return o;
}

/** Normalised cross-correlation of two equal-size images inside a margin. */
export function ncc(a, b, w, h, m = 0) {
  let sa = 0, sb = 0, n = 0;
  for (let y = m; y < h - m; y++) for (let x = m; x < w - m; x++) { sa += a[y * w + x]; sb += b[y * w + x]; n++; }
  if (!n) return 0;
  const ma = sa / n, mb = sb / n;
  let ab = 0, aa = 0, bb = 0;
  for (let y = m; y < h - m; y++) for (let x = m; x < w - m; x++) {
    const p = a[y * w + x] - ma, q = b[y * w + x] - mb;
    ab += p * q; aa += p * p; bb += q * q;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/**
 * Find the alignment. `col` = map luminance (W x H, any size), `dep` = depth heights (dw x dh). Returns {sx, sy, tx, ty} with
 * tx / ty in px of the full map grid (W x H), plus `score` (ncc after) and `base` (ncc of the plain stretch).
 * Stages: longer side 256 / 512 / 1024 (never above the map's own), steps (scale, shift as a share of the longer side).
 */
/** Relative ncc gain below which the plain stretch is kept. */
export const MIN_GAIN = 0.06;

export function findAlignment(col, W, H, dep, dw, dh, { sizes = [384, 768, 1024], rounds = 2 } = {}) {
  const long = Math.max(W, H);
  // (stage 1 is a wide joint grid over each pair: scale and shift trade off against each other, a narrow grid got stuck on the
  // owner's yard map at 0.397 while the true fit scores 0.423)
  const stages = [
    { side: sizes[0], ds: 0.01, dt: 0.004, span: 4 },
    { side: sizes[1], ds: 0.003, dt: 0.0012, span: 2 },
    { side: sizes[2], ds: 0.001, dt: 0.0004, span: 2 }
  ];
  let best = { sx: 1, sy: 1, tx: 0, ty: 0 }; // tx / ty as a share of the longer side
  let base = 0, score = 0;
  stages.forEach((st, si) => {
    const c = downscale(col, W, H, Math.min(st.side, long));
    const d = downscale(dep, dw, dh, Math.min(st.side * 1.25, Math.max(dw, dh)));
    const gc = edges(c.a, c.w, c.h), L = Math.max(c.w, c.h), m = Math.max(2, Math.round(L * 0.02));
    const sc = (p) => ncc(gc, edges(warp(d.a, d.w, d.h, c.w, c.h, { sx: p.sx, sy: p.sy, tx: p.tx * L, ty: p.ty * L }), c.w, c.h), c.w, c.h, m);
    let cur = sc(best);
    for (let r = 0; r < rounds; r++) {
      for (const [ks, kt] of [["sx", "tx"], ["sy", "ty"]]) {
        const b0 = best, s0 = b0[ks], t0 = b0[kt];
        for (let i = -st.span; i <= st.span; i++) for (let j = -st.span; j <= st.span; j++) {
          if (!i && !j) continue;
          const p = { ...b0, [ks]: s0 + i * st.ds, [kt]: t0 + j * st.dt };
          const v = sc(p);
          if (v > cur) { cur = v; best = p; }
        }
      }
    }
    score = cur;
    if (si === stages.length - 1) base = sc({ sx: 1, sy: 1, tx: 0, ty: 0 });   // (the plain stretch at the same size)
  });
  // a depth map made from this very image (MoGe / DA3 / DP2 on the map) is already aligned: a tiny gain there is edge noise,
  // so keep the plain stretch unless the fit is clearly better (the owner's clay renders gain far more than this)
  if (score - base < MIN_GAIN * Math.max(base, 0.05)) return { sx: 1, sy: 1, tx: 0, ty: 0, score: base, base, kept: true };
  return { sx: best.sx, sy: best.sy, tx: best.tx * long, ty: best.ty * long, score, base };
}
