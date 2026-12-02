// 16-bit greyscale PNG, written and read without a canvas (dev/depth-paint.md §3.3 "bake", phase 3). A canvas decodes PNG16 to 8
// bits, so a baked depth (B, the generated depth with the GM's edits, 16 bit) is read here to keep its 16 bits: the baked map
// then loads with the heights the GM painted (since D270 rounded to 12 bits, max 8/65535 off). zlib through the platform's (De)CompressionStream("deflate") (browsers,
// workers, Node 18+). Pure, no DOM: tested in Node (dev/test-depth-shape.mjs).

// CRC-32, zlib (de)compression and the PNG writer: moinens-ai-gen's scripts/img/png.mjs, vendored byte-identical (cleanup MPX-2,
// dev/sync-aigen-img.mjs --check). The 16-bit reader below stays ours (greyscale 16 only, any row filter).
import { crc32, deflateZlib as deflate, inflateZlib, encodePng, PNG_FILTER } from "./vendor/aigen-img/png.mjs";
export { crc32 };
const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const inflate = (b) => inflateZlib(b);

/**
 * D270 (owner, 2026-12-02; = moinens-ai-gen D230/D231): a bake keeps 12 bits of precision inside the unchanged 16-bit greyscale
 * PNG, rounded with bit replication so the values still span 0..65535 (0 -> 0, 4095 -> 65535), rows written with the "Up"
 * filter. The reader and `d = v / 65535` stay as they are, so bakes from before D270 (16 bit, filter "Sub") load exactly as
 * before. Error max 8/65535 of the depth range (half a 12-bit step), far below the 8-bit byte the GPU gets (LUT, 1/255).
 */
export const DEPTH_BITS = 12;
export const DEPTH_PNG_FILTER = PNG_FILTER.up;

/**
 * 16-bit samples (0..65535) rounded to `bits` bits, replicated back onto 0..65535 (idempotent). In place; returns `q`.
 * D271: a copy of moinens-ai-gen scripts/depth/post.mjs quantizeDepth16 (that file is not vendorable: it imports ai-gen's
 * constants); dev/test-depth-shape.mjs checks it gives the same values as ai-gen's when that checkout is next to this one.
 */
export function quantizeDepth16(q, bits = DEPTH_BITS) {
  if (!(bits >= 1 && bits < 16)) return q;
  const m = (1 << bits) - 1;
  for (let i = 0; i < q.length; i++) q[i] = Math.round((Math.round((q[i] * m) / 65535) * 65535) / m);
  return q;
}

/**
 * Uint16Array heights (w x h, row major) -> PNG bytes (greyscale, 16 bit). `v` is not changed. Default D270: 12 bits in the
 * 16-bit container, filter "Up" (vendored encodePng); `{ bits: 16, filter: PNG_FILTER.sub }` = the bytes' content before D270.
 */
export async function encodePng16(v, w, h, { bits = DEPTH_BITS, filter = DEPTH_PNG_FILTER } = {}) {
  const q = quantizeDepth16(Uint16Array.from(v), bits), raw = new Uint8Array(w * h * 2);
  for (let i = 0; i < q.length; i++) { raw[2 * i] = q[i] >> 8; raw[2 * i + 1] = q[i] & 0xff; }
  return encodePng({ width: w, height: h, colorType: 0, bitDepth: 16, raw }, deflate, { filter });
}

const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };

/**
 * PNG bytes -> {w, h, v: Uint16Array} for a non-interlaced greyscale image of 16 bits (any of the five row filters); null for any
 * other kind (the caller falls back to the canvas).
 */
export async function decodePng16(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 33 || SIG.some((x, i) => b[i] !== x)) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 8, w = 0, h = 0, ok = false;
  const idat = [];
  while (o + 8 <= b.length) {
    const len = dv.getUint32(o), type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]), data = b.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") { w = dv.getUint32(o + 8); h = dv.getUint32(o + 12); ok = data[8] === 16 && data[9] === 0 && data[12] === 0; }
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    o += 12 + len;
  }
  if (!ok || !(w > 0 && h > 0) || !idat.length) return null;
  const z = new Uint8Array(idat.reduce((a, p) => a + p.length, 0));
  let k = 0;
  for (const p of idat) { z.set(p, k); k += p.length; }
  const raw = await inflate(z), row = w * 2, v = new Uint16Array(w * h);
  if (raw.length < (row + 1) * h) return null;
  let prev = new Uint8Array(row), cur = new Uint8Array(row);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)], s = raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1));
    for (let x = 0; x < row; x++) {
      const a = x >= 2 ? cur[x - 2] : 0, up = prev[x], c = x >= 2 ? prev[x - 2] : 0;
      cur[x] = (s[x] + (f === 1 ? a : f === 2 ? up : f === 3 ? (a + up) >> 1 : f === 4 ? paeth(a, up, c) : 0)) & 255;
    }
    for (let x = 0; x < w; x++) v[y * w + x] = (cur[x * 2] << 8) | cur[x * 2 + 1];
    const t = prev; prev = cur; cur = t;
  }
  return { w, h, v };
}

/** 16-bit heights (sw x sh) -> Float32 0..1 at w x h (area average when smaller, nearest when larger; equal size: exact). */
export function resample16(v, sw, sh, w, h) {
  const out = new Float32Array(w * h);
  if (sw === w && sh === h) { for (let i = 0; i < out.length; i++) out[i] = v[i] / 65535; return out; }
  for (let y = 0; y < h; y++) {
    const ya = Math.floor((y * sh) / h), yb = Math.max(ya + 1, Math.floor(((y + 1) * sh) / h));
    for (let x = 0; x < w; x++) {
      const xa = Math.floor((x * sw) / w), xb = Math.max(xa + 1, Math.floor(((x + 1) * sw) / w));
      let s = 0, n = 0;
      for (let yy = ya; yy < Math.min(sh, yb); yy++) for (let xx = xa; xx < Math.min(sw, xb); xx++) { s += v[yy * sw + xx]; n++; }
      out[y * w + x] = n ? s / n / 65535 : 0;
    }
  }
  return out;
}
