// node dev/bench-paint-browser.mjs [chs|edge] — phase 0 of dev/depth-paint.md (§7), the browser half (no Foundry needed):
//   1. uploadRect: texSubImage2D of a rect of an R8 texture (3840 x 2160, UNPACK_ROW_LENGTH + SKIP_PIXELS as filter.mjs
//      uploadRect) for 1 kB .. 4 MB: CPU time of the call and the time until the GPU is done (gl.finish + 1 px readPixels).
//   2. the edit layer's PNG (RGBA8, A = 255, §3.3): encode (canvas convertToBlob vs. own writer with CompressionStream) and
//      decode back with createImageBitmap({premultiplyAlpha: "none", colorSpaceConversion: "none"}) read by 2D getImageData
//      and by a WebGL upload + readPixels: are all bytes exact? Sizes: an untouched layer, a 10 % painted layer, random bytes.
// Runs in chrome-headless-shell (default; GPU WebGL2 via ANGLE D3D11) or Edge. Prints JSON.
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";

const PAGE = async () => {
  const out = { ua: navigator.userAgent };
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  // ---------------------------------------------------------------- 1. uploadRect
  const cv = new OffscreenCanvas(64, 64), gl = cv.getContext("webgl2");
  out.renderer = gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  const W = 3840, H = 2160, data = new Uint8Array(W * H);
  for (let i = 0; i < data.length; i++) data[i] = (i * 2654435761) >>> 24;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, H, 0, gl.RED, gl.UNSIGNED_BYTE, data);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const px = new Uint8Array(4);
  const sync = () => { gl.finish(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
  sync();
  out.upload = [];
  for (const side of [32, 64, 128, 256, 512, 1024, 2048]) {
    const cpu = [], all = [];
    for (let k = 0; k < 25; k++) {
      const x = (k * 97) % (W - side), y = (k * 53) % (H - side);
      data[y * W + x] ^= 1;   // (new bytes every time)
      const t0 = performance.now();
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, W);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, side, side, gl.RED, gl.UNSIGNED_BYTE, data.subarray(y * W, (y + side) * W));
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      const t1 = performance.now();
      sync();
      cpu.push(t1 - t0); all.push(performance.now() - t0);
    }
    out.upload.push({ rect: `${side}x${side}`, kB: +(side * side / 1024).toFixed(1), cpuMs: +med(cpu).toFixed(3), doneMs: +med(all).toFixed(3) });
  }
  // ---------------------------------------------------------------- 2. PNG RGBA8 round trip
  const crcT = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const deflate = async (b) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  async function ownPng(rgba, w, h) {
    const raw = new Uint8Array(h * (w * 4 + 1));
    for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1); }
    const z = await deflate(raw);
    const chunk = (type, d) => {
      const c = new Uint8Array(12 + d.length), dv = new DataView(c.buffer);
      dv.setUint32(0, d.length); c.set(new TextEncoder().encode(type), 4); c.set(d, 8); dv.setUint32(8 + d.length, crc(c.subarray(4, 8 + d.length)));
      return c;
    };
    const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
    dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 6;
    return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", z), chunk("IEND", new Uint8Array(0))], { type: "image/png" });
  }
  async function canvasPng(rgba, w, h) {
    const c = new OffscreenCanvas(w, h), x = c.getContext("2d");
    x.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer.slice(0)), w, h), 0, 0);
    return c.convertToBlob({ type: "image/png" });
  }
  async function decode2d(blob, w, h) {
    const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const c = new OffscreenCanvas(w, h), x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(bmp, 0, 0); bmp.close();
    return new Uint8Array(x.getImageData(0, 0, w, h).data.buffer);
  }
  async function decodeGl(blob, w, h) {
    const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    bmp.close();
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const o = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, o);
    gl.deleteTexture(t);
    return o;
  }
  const diff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };
  // the edit layer of §3.2 at the canonical size of a 7680 x 4320 map: R/G = 16-bit value (D + 32768 or T), B = weight, A = 255
  const PW = 3840, PH = 2160;
  const layer = (kind) => {
    const a = new Uint8Array(PW * PH * 4);
    for (let i = 0; i < PW * PH; i++) { a[i * 4] = 128; a[i * 4 + 1] = 0; a[i * 4 + 2] = 0; a[i * 4 + 3] = 255; }
    if (kind === "painted") {
      // ~10 % of the map: soft offsets (raise/lower) and two flat roofs (targets, weight ramps at the edges)
      for (let y = 300; y < 900; y++) for (let x = 400; x < 1000; x++) {
        const d = Math.round(3000 * Math.sin(x / 70) * Math.cos(y / 55)) + 32768, i = (y * PW + x) * 4;
        a[i] = d >> 8; a[i + 1] = d & 255;
      }
      for (let y = 1200; y < 1700; y++) for (let x = 2000; x < 2600; x++) {
        const i = (y * PW + x) * 4, e = Math.min(x - 2000, 2599 - x, y - 1200, 1699 - y);
        a[i] = 0x2a; a[i + 1] = 0x10; a[i + 2] = Math.min(255, e * 16);
      }
    } else if (kind === "random") { for (let i = 0; i < a.length; i++) a[i] = i % 4 === 3 ? 255 : (i * 2654435761 >>> 13) & 255; }
    return a;
  };
  out.png = [];
  for (const kind of ["empty", "painted", "random"]) {
    const src = layer(kind);
    for (const enc of ["own", "canvas"]) {
      const t0 = performance.now();
      const blob = enc === "own" ? await ownPng(src, PW, PH) : await canvasPng(src, PW, PH);
      const encMs = performance.now() - t0;
      const t1 = performance.now();
      const d2 = await decode2d(blob, PW, PH);
      const decMs = performance.now() - t1;
      const t2 = performance.now();
      const dg = await decodeGl(blob, PW, PH);
      const glMs = performance.now() - t2;
      out.png.push({ kind, enc, kB: Math.round(blob.size / 1024), encMs: Math.round(encMs), decode2dMs: Math.round(decMs), decodeGlMs: Math.round(glMs),
        bytesWrong2d: diff(src, d2), bytesWrongGl: diff(src, dg) });
    }
  }
  return out;
};

const exe = exeOf(process.argv[2] ?? "chs");
const { b, port } = await startHeadless({ kind: "mmpx-bench", exe, args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--window-size=800,600", "about:blank"] });
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  const r = await s.send("Runtime.evaluate", { expression: `(${PAGE.toString()})()`, awaitPromise: true, returnByValue: true, timeout: 600000 });
  console.log(JSON.stringify(r.result?.result?.value ?? r.result, null, 1));
  s.close();
} finally { await closeBrowser(b, { port }); }
