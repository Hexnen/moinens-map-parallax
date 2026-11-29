// node dev/bench-paint.mjs — phase 0 of dev/depth-paint.md (§7): the main-thread JS cost of one brush dab and of the worker's
// slope job, on PROTOTYPE kernels (phase 2 builds the real ones in depth-stack.mjs; these follow the design: 16-bit base B,
// soft round profile, then B -> q (8 bit) in the dirty rect + the incremental 256-bin histogram of q; the slope job = blur3 +
// central differences + encodeSlope over the rect grown by slopeReach). Prints JSON; the numbers go to dev/depth-paint-phase0.md.
import { blur3, encodeSlope, slopeSigma } from "../scripts/light.mjs";
import { slopeReach } from "../scripts/drape-core.mjs";

const W = 3840, H = 2160;               // a 7680 x 4320 map at "full" quality (1/2 side): the big case
const TEX_PER_SQUARE = 50;              // 100 px squares at half resolution
const B = new Uint16Array(W * H).fill(Math.round(0.2 * 65535));
const q = new Uint8Array(W * H).fill(51);
const hist = new Uint32Array(256); hist[51] = W * H;

/** One "raise" dab (airbrush step): B += strength * profile(d / r), profile = 1 inside (1 - soft) r, smooth to 0 at r. */
function dab(cx, cy, r, strength = 0.01, soft = 0.5) {
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(W - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(H - 1, Math.ceil(cy + r));
  const inner = r * (1 - soft), span = Math.max(1e-6, r - inner), add = strength * 65535, r2 = r * r;
  let n = 0;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy, row = y * W;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx, d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      const d = Math.sqrt(d2);
      let p = 1;
      if (d > inner) { const t = (d - inner) / span; p = 1 - t * t * (3 - 2 * t); }
      const i = row + x, v = B[i] + add * p;
      B[i] = v > 65535 ? 65535 : v;
      n++;
    }
  }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, n };
}

/** B -> q in rect r, histogram kept incrementally (old byte out, new byte in). */
function toQ(r) {
  for (let y = r.y; y < r.y + r.h; y++) {
    const row = y * W;
    for (let x = r.x; x < r.x + r.w; x++) {
      const i = row + x, nq = (B[i] * 255 + 32767) / 65535 | 0, o = q[i];
      if (nq !== o) { hist[o]--; hist[nq]++; q[i] = nq; }
    }
  }
}

/** The worker's slope job over rect r grown by slopeReach: float copy, blur3, central differences, RG bytes. */
function slopeJob(r, sigma) {
  const m = slopeReach(sigma);
  const x0 = Math.max(0, r.x - m), y0 = Math.max(0, r.y - m), x1 = Math.min(W, r.x + r.w + m), y1 = Math.min(H, r.y + r.h + m);
  const rw = x1 - x0, rh = y1 - y0, S = new Float32Array(rw * rh);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) S[y * rw + x] = B[(y + y0) * W + x + x0] / 65535;
  const Bl = blur3(S, rw, rh, sigma), out = new Uint8Array(rw * rh * 2);
  for (let y = 0; y < rh; y++) {
    const ya = y > 0 ? y - 1 : 0, yb = y < rh - 1 ? y + 1 : rh - 1, dy = yb - ya || 1;
    for (let x = 0; x < rw; x++) {
      const xa = x > 0 ? x - 1 : 0, xb = x < rw - 1 ? x + 1 : rw - 1, dx = xb - xa || 1, i = y * rw + x;
      out[i * 2] = encodeSlope((Bl[y * rw + xb] - Bl[y * rw + xa]) / dx);
      out[i * 2 + 1] = encodeSlope((Bl[yb * rw + x] - Bl[ya * rw + x]) / dy);
    }
  }
  return rw * rh;
}

const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const time = (fn, reps) => { const t = []; for (let i = 0; i < reps; i++) { const t0 = performance.now(); fn(i); t.push(performance.now() - t0); } return med(t); };

// warm the JIT
for (let i = 0; i < 200; i++) toQ(dab(500 + i, 500, 30));

const sigma = slopeSigma(W, H);
const rows = [];
for (const sq of [0.5, 1, 2, 5, 10, 20]) {
  const r = sq * TEX_PER_SQUARE;
  const reps = r > 300 ? 8 : 40;
  let rect = null;
  const dabMs = time((i) => { rect = dab(1920 + (i % 7), 1080, r); }, reps);
  const qMs = time(() => toQ(rect), reps);
  const slopeMs = time(() => slopeJob(rect, sigma), Math.max(4, reps / 4));
  rows.push({
    squares: sq, radiusTex: r, texels: rect.n, rect: `${rect.w}x${rect.h}`,
    dabMs: +dabMs.toFixed(3), nsPerTexel: +(dabMs * 1e6 / rect.n).toFixed(2), toQMs: +qMs.toFixed(3),
    uploadBytes: rect.w * rect.h, slopeJobMs: +slopeMs.toFixed(2)
  });
}
// the per-frame texel budget of §5.1 p. 2 (250 000 texels): what it costs at the measured ns per texel of a big dab
const big = rows.find((x) => x.squares === 10);
console.log(JSON.stringify({ node: process.version, depth: `${W}x${H}`, sigma: +sigma.toFixed(2), reach: slopeReach(sigma), rows,
  budget250k: +((250000 * big.nsPerTexel) / 1e6).toFixed(3) }, null, 1));
