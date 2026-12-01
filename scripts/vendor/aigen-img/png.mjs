// Shared PNG code of ai-gen (cleanup AIG-12, 2026-11-30): the lossless writer (was in depth/post.mjs) and the decoder
// with its size limits (was in parallax/parallax-core.mjs), moved here unchanged; both old files re-export these names,
// so every importer (Talking Heads included) keeps working. Pure, no imports, no Foundry, no DOM: node tests run it.
// moinens-map-parallax vendors this file byte-identical (its scripts/vendor/aigen-img/; `node dev/sync-aigen-img.mjs --check`
// there): edit it HERE only, then run `node dev/sync-aigen-img.mjs` in map-parallax.

// ---------- lossless PNG encoding ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32(bytes, crc = 0xffffffff) {
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}

/** zlib deflate (RFC 1950) through CompressionStream("deflate"); works in browsers and Node ≥ 18. */
export async function deflateZlib(bytes) {
  const cs = new CompressionStream("deflate");
  const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };

/**
 * Minimal PNG writer. `raw` = unfiltered pixel bytes (big-endian for 16 bit), rows top to bottom. Every row uses the same
 * filter: `filter` (third argument) = PNG_FILTER.paeth by default (every caller before D230 gets the very same bytes),
 * PNG_FILTER.up for depth maps (D230: 12-bit depth in a 16-bit file packs ~10 % smaller with "Up" than with Paeth).
 * colorType 0 = grey, 2 = RGB, 4 = grey + alpha, 6 = RGBA (straight, not premultiplied: a pixel with alpha 0
 * keeps its RGB, which canvas 2D cannot promise; used by Talking Heads for lossless cutouts). @returns {Promise<Uint8Array>}
 */
export const PNG_CHANNELS = Object.freeze({ 0: 1, 2: 3, 4: 2, 6: 4 });
/** PNG row filter types (spec §9.2). */
export const PNG_FILTER = Object.freeze({ none: 0, sub: 1, up: 2, average: 3, paeth: 4 });
export async function encodePng({ width, height, colorType, bitDepth, raw }, deflate = deflateZlib, { filter = PNG_FILTER.paeth } = {}) {
  const ch = PNG_CHANNELS[colorType];
  if (!ch) throw new Error(`PNG: colour type ${colorType} is not supported`);
  if (![0, 1, 2, 3, 4].includes(filter)) throw new Error(`PNG: filter ${filter} is not supported`);
  const bpp = ch * (bitDepth / 8);
  const stride = width * bpp;
  if (raw.length !== stride * height) throw new Error(`PNG: ${raw.length} bytes for ${width}×${height}×${bpp}`);
  const filtered = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1), r = y * stride;
    filtered[o] = filter;
    if (filter === 4) {
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? raw[r + x - bpp] : 0, b = y ? raw[r - stride + x] : 0, c = x >= bpp && y ? raw[r - stride + x - bpp] : 0;
        filtered[o + 1 + x] = (raw[r + x] - paeth(a, b, c)) & 0xff;
      }
    } else {
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? raw[r + x - bpp] : 0, b = y ? raw[r - stride + x] : 0;
        const p = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : (a + b) >> 1;
        filtered[o + 1 + x] = (raw[r + x] - p) & 0xff;
      }
    }
  }
  const idat = await deflate(filtered);
  const chunks = [];
  const chunk = (type, data) => {
    const b = new Uint8Array(12 + data.length);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
    b.set(data, 8);
    dv.setUint32(8 + data.length, (crc32(b.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0);
    chunks.push(b);
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, height);
  ihdr.set([bitDepth, colorType, 0, 0, 0], 8);
  chunk("IHDR", ihdr);
  chunk("IDAT", idat);
  chunk("IEND", new Uint8Array(0));
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const out = new Uint8Array(sig.length + chunks.reduce((s, c) => s + c.length, 0));
  out.set(sig, 0);
  let o = sig.length;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// PNG decoding (all colour types, bit depths 1..16, filters 0..4, Adam7 interlace). Inflate is injectable: the browser
// uses DecompressionStream("deflate"), the Node tests zlib.inflateSync.
// ---------------------------------------------------------------------------------------------------------------

export const PNG_SIGNATURE = Object.freeze([137, 80, 78, 71, 13, 10, 26, 10]);
export const isPng = (bytes) => bytes?.length > 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);

/**
 * zlib inflate (RFC 1950) through DecompressionStream; browsers, workers and Node ≥ 18. `bytes` = one Uint8Array or a
 * list of them (the IDAT chunks, fed in order without concatenating). W6-T: STREAMED with a hard output cap: reading
 * stops as soon as `maxBytes` bytes are out (the rest of the stream is cancelled, never inflated), so a deflate bomb
 * (1 MB -> 1 GB) costs at most `maxBytes`. `maxBytes` = Infinity keeps the old unbounded behaviour.
 */
export async function inflateZlib(bytes, { maxBytes = Infinity } = {}) {
  const parts = Array.isArray(bytes) ? bytes : [bytes];
  const ds = new DecompressionStream("deflate");
  const writer = ds.writable.getWriter();
  // written concurrently with the reads below (backpressure); a cancelled read makes these writes reject: ignored
  const writing = (async () => { for (const p of parts) await writer.write(p); await writer.close(); })();
  writing.catch(() => {});
  const reader = ds.readable.getReader();
  const cap = Number.isFinite(maxBytes) && maxBytes >= 0 ? Math.floor(maxBytes) : Infinity;
  const fixed = cap !== Infinity ? new Uint8Array(cap) : null;
  const list = [];
  let n = 0;
  try {
    for (;;) {
      if (fixed && n >= cap) { await reader.cancel().catch(() => {}); break; }
      const { value, done } = await reader.read();
      if (done) break;
      if (fixed) {
        const take = Math.min(value.length, cap - n);
        fixed.set(take === value.length ? value : value.subarray(0, take), n);
        n += take;
      } else { list.push(value); n += value.length; }
    }
  } finally { try { reader.releaseLock(); } catch { /* cancelled */ } }
  if (fixed) return n === cap ? fixed : fixed.subarray(0, n);
  const out = new Uint8Array(n);
  let p = 0;
  for (const c of list) { out.set(c, p); p += c.length; }
  return out;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** An error that says the file is over a size limit (`code: "too-large"`), so callers can tell it from a broken file. */
export function tooLarge(msg) { return Object.assign(new Error(msg), { code: "too-large" }); }

/**
 * W6-T: decode limits. `map` = sheet portraits / tokens / api.depthMaps.load (they need ≤ 1024-2048 px: anything up to
 * 4096² is decoded and box-downscaled at once, larger is refused); `window` = the W6-L comparison window (bigger
 * reference maps), still far below the old 64 MP x 16-bit RGBA (≈ 512 MB per buffer).
 * maxFileBytes = download size, maxPixels = declared width × height, maxRawBytes = inflated PNG scanlines.
 */
export const MiB = 1024 * 1024;
export const DEPTH_LIMITS = Object.freeze({
  map: Object.freeze({ maxFileBytes: 64 * MiB, maxPixels: 4096 * 4096, maxRawBytes: 64 * MiB }),
  window: Object.freeze({ maxFileBytes: 160 * MiB, maxPixels: 40e6, maxRawBytes: 160 * MiB })
});

/** IHDR of a PNG (the first chunk by the spec) without touching the image data, or null. */
export function pngInfo(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  if (!isPng(b) || b.length < 33) return null;
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { w: dv.getUint32(16), h: dv.getUint32(20), bitDepth: b[24], colorType: b[25], interlace: b[28] };
}

/** Adam7 / plain passes: [x0, y0, dx, dy]. */
const passesOf = (interlace) => (interlace === 1
  ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
  : [[0, 0, 1, 1]]);

/** Exact size of the inflated scanlines (filter byte + stride per row, every pass) of a PNG header. */
export function pngRawSize({ w, h, bitDepth, colorType, interlace }) {
  const bitsPP = (CHANNELS[colorType] ?? 4) * bitDepth;
  let total = 0;
  for (const [x0, y0, dx, dy] of passesOf(interlace)) {
    const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    total += ph * (1 + Math.ceil((pw * bitsPP) / 8));
  }
  return total;
}

/**
 * W6-T: width / height from the header of a PNG, JPEG, WebP (VP8 / VP8L / VP8X) or GIF without decoding, or null.
 * Lets a loader refuse a huge non-PNG map BEFORE the browser decodes it.
 */
export function imageSize(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  const p = pngInfo(b);
  if (p) return { w: p.w, h: p.h, type: "png" };
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8), type: "gif" };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) { o++; continue; }
      const m = b[o + 1];
      if (m === 0xff) { o++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
      const len = (b[o + 2] << 8) | b[o + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[o + 5] << 8) | b[o + 6], w: (b[o + 7] << 8) | b[o + 8], type: "jpeg" };
      if (len < 2) return null;
      o += 2 + len;
    }
    return null;
  }
  const tag = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length >= 30 && tag(0) === "RIFF" && tag(8) === "WEBP") {
    const kind = tag(12);
    if (kind === "VP8X") return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)), type: "webp" };
    if (kind === "VP8 ") return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff, type: "webp" };
    if (kind === "VP8L") {
      const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1, type: "webp" };
    }
  }
  return null;
}

/**
 * Decode a PNG. @returns {Promise<{w:number, h:number, bitDepth:number, colorType:number, channels:number,
 *   data:Uint8Array|Uint16Array, palette?:Uint8Array, trns?:Uint8Array}>}  `data` = samples row-major, `channels` per
 *   pixel (palette images: 1 index channel, expanded by `pngToRGBA`). 16-bit samples are 0..65535, others 0..2^bd-1.
 */
export async function decodePng(bytes, inflate = inflateZlib, { maxPixels = DEPTH_LIMITS.window.maxPixels, maxRawBytes = DEPTH_LIMITS.window.maxRawBytes } = {}) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!isPng(b)) throw new Error("Not a PNG file.");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 8, ihdr = null, palette = null, trns = null;
  const idat = [];
  while (o + 8 <= b.length) {
    const len = dv.getUint32(o);
    const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
    const data = b.subarray(o + 8, o + 8 + len);
    if (o + 12 + len > b.length) throw new Error("PNG: truncated chunk " + type);
    if (type === "IHDR") {
      const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
      ihdr = { w: d.getUint32(0), h: d.getUint32(4), bitDepth: data[8], colorType: data[9], interlace: data[12] };
      // W6-T: the size is checked from the header BEFORE any image data is touched
      checkPngHeader(ihdr, maxPixels, maxRawBytes);
    } else if (type === "PLTE") palette = data.slice();
    else if (type === "tRNS") trns = data.slice();
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    o += 12 + len;
  }
  if (!ihdr) throw new Error("PNG: no IHDR.");
  const { w, h, bitDepth, colorType, interlace } = ihdr;
  const channels = CHANNELS[colorType];
  // W6-T: inflate only as many bytes as the scanlines can hold (filter byte + stride per row); a bomb stops there
  const expected = pngRawSize(ihdr);
  let raw = inflate === inflateZlib ? await inflateZlib(idat, { maxBytes: expected }) : await inflate(concatBytes(idat), { maxBytes: expected });
  if (raw.length > expected) raw = raw.subarray(0, expected);
  const out = bitDepth === 16 ? new Uint16Array(w * h * channels) : new Uint8Array(w * h * channels);
  const bitsPP = channels * bitDepth;
  const bpp = Math.max(1, bitsPP >> 3);
  let pos = 0;
  const passes = passesOf(interlace);
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil((pw * bitsPP) / 8);
    let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
    for (let y = 0; y < ph; y++) {
      if (pos + 1 + stride > raw.length) throw new Error("PNG: image data too short.");
      const f = raw[pos++];
      for (let i = 0; i < stride; i++) {
        const x = raw[pos + i], a = i >= bpp ? cur[i - bpp] : 0, up = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let v;
        switch (f) {
          case 0: v = x; break;
          case 1: v = x + a; break;
          case 2: v = x + up; break;
          case 3: v = x + ((a + up) >> 1); break;
          case 4: { const q = a + up - c, pa = Math.abs(q - a), pb = Math.abs(q - up), pc = Math.abs(q - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c); break; }
          default: throw new Error(`PNG: bad filter ${f}.`);
        }
        cur[i] = v & 0xff;
      }
      pos += stride;
      const oy = y0 + y * dy;
      for (let xi = 0; xi < pw; xi++) {
        const ox = x0 + xi * dx;
        const dst = (oy * w + ox) * channels;
        for (let ch = 0; ch < channels; ch++) {
          const s = xi * channels + ch;
          if (bitDepth === 16) out[dst + ch] = (cur[2 * s] << 8) | cur[2 * s + 1];
          else if (bitDepth === 8) out[dst + ch] = cur[s];
          else {
            const bit = s * bitDepth, byte = cur[bit >> 3], shift = 8 - bitDepth - (bit & 7);
            out[dst + ch] = (byte >> shift) & ((1 << bitDepth) - 1);
          }
        }
      }
      [prev, cur] = [cur, prev];
    }
  }
  return { w, h, bitDepth, colorType, channels, data: out, ...(palette ? { palette } : {}), ...(trns ? { trns } : {}) };
}

function concatBytes(list) {
  const out = new Uint8Array(list.reduce((s, c) => s + c.length, 0));
  let p = 0;
  for (const c of list) { out.set(c, p); p += c.length; }
  return out;
}

/** W6-T: refuse a PNG header that is unsupported or over the limits (declared pixels, inflated bytes). */
export function checkPngHeader(ihdr, maxPixels, maxRawBytes) {
  const { w, h, bitDepth, colorType } = ihdr;
  const channels = CHANNELS[colorType];
  if (!channels || ![1, 2, 4, 8, 16].includes(bitDepth)) throw new Error(`PNG: unsupported colour type ${colorType} / ${bitDepth} bit.`);
  if (!(w > 0 && h > 0)) throw new Error(`PNG: bad size ${w}×${h}.`);
  if (w * h > maxPixels) throw tooLarge(`PNG: ${w}×${h} is over the limit of ${Math.round(maxPixels / 1e6 * 10) / 10} MP.`);
  const raw = pngRawSize(ihdr);
  if (raw > maxRawBytes) throw tooLarge(`PNG: ${w}×${h} × ${channels * bitDepth} bit needs ${Math.round(raw / MiB)} MB, over the limit of ${Math.round(maxRawBytes / MiB)} MB.`);
}

/** Max sample value of a decoded PNG. */
export const sampleMax = (png) => (1 << png.bitDepth) - 1;
