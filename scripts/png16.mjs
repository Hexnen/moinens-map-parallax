// 16-bit greyscale PNG, written and read without a canvas (dev/depth-paint.md §3.3 "bake", phase 3). A canvas decodes PNG16 to 8
// bits, so a baked depth (B, the generated depth with the GM's edits, 16 bit) is read here to keep its 16 bits: the baked map
// then loads with exactly the heights the GM painted. zlib through the platform's (De)CompressionStream("deflate") (browsers,
// workers, Node 18+). Pure, no DOM: tested in Node (dev/test-depth-shape.mjs).

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(bytes, crc = 0xffffffff) {
  for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return crc;
}
const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

async function pump(stream, bytes) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
const deflate = (b) => pump(new CompressionStream("deflate"), b);
const inflate = (b) => pump(new DecompressionStream("deflate"), b);

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, (crc32(out.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0);
  return out;
}

/** Uint16Array heights (w x h, row major) -> PNG bytes (greyscale, 16 bit, filter "Sub" on every row). */
export async function encodePng16(v, w, h) {
  const row = w * 2 + 1, raw = new Uint8Array(row * h);
  for (let y = 0; y < h; y++) {
    const o = y * row;
    raw[o] = 1;   // Sub: each byte minus the one 2 bytes (one sample) to its left
    let ph = 0, pl = 0;
    for (let x = 0; x < w; x++) {
      const s = v[y * w + x], hi = s >> 8, lo = s & 255;
      raw[o + 1 + x * 2] = (hi - ph) & 255; raw[o + 2 + x * 2] = (lo - pl) & 255;
      ph = hi; pl = lo;
    }
  }
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 16; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [Uint8Array.from(SIG), chunk("IHDR", ihdr), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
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
