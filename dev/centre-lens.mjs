// node dev/centre-lens.mjs [--map warehouse-interior|industrial-yard] [--zooms 1,2,3] [--shots <dir>] [--W 1920 --H 1080]
//   [--scale 2 (scene px per map px)] [--grid 100] [--at 0.5,0.5 (camera centre, map uv)]
//   [--film <dir> --zoom 2.5 --from 0.2,0.25 --to 0.8,0.25 --frames 60]: a pan, each frame drawn flat, with the per-pixel clamp
//   of the lean as it was until 2026-12-06 ("old": k * zoom, every pixel capped on its own) and as now (core.mjs leanFor)
//
// "The middle of the screen gives a lens and lifts the ground with the parallax" (owner 2026-12-06). The map program
// (scripts/filter.mjs VS + fragmentSource, the ray search of ai-gen as the page gets it) drawn with plain WebGL2 in
// chrome-headless-shell (GPU, ANGLE D3D11) over a real map + its depth (prepared as the depth worker does: depth-prep.mjs), the
// uniforms as main.mjs filterState gives them (core.mjs leanFor). No Foundry, no PIXI, no tilt-shift, no tokens.
//
// Measured per zoom:
//   - plane: a synthetic depth, the whole map one plane `a` above the ground: the visible shift (screen px) and the radial
//     magnification of that plane per ring of screen radius (the lens: where the magnification changes with the radius);
//   - real: the real depth: per ring, the share of pixels that move (> 0.5 px), their median shift, the median magnification
//     of the raised surfaces (smooth parts only) and the floor's own shift (must be 0);
//   - the depth: the share of texels at the ground, just above it (floor residue) and clearly raised.
// --shots: the map as drawn with and without the parallax (PNG) and a difference picture.
import "./aigen-libs.mjs";
import fs from "node:fs";
import path from "node:path";
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";
import { VS, fragmentSource } from "../scripts/filter.mjs";
import { MAX_STEPS, CAP_DEFAULT, STRENGTH_DEFAULT, depthSize, leanFor, kFor, capPx } from "../scripts/core.mjs";
import { heightsFromRgba, prepareHeights } from "../scripts/depth-prep.mjs";

const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const MAP = arg("map", "warehouse-interior");
const ZOOMS = arg("zooms", "1,2,3").split(",").map(Number);
const W = Number(arg("W", 1920)), H = Number(arg("H", 1080)), SCALE = Number(arg("scale", 2)), GRID = Number(arg("grid", 100));
const [AU, AV] = arg("at", "0.5,0.5").split(",").map(Number);
const PLANE_A = 0.3;
const RINGS = 12;
const DIR = path.resolve(import.meta.dirname, "../../../worlds/invincible/maps");

// ---------------------------------------------------------------- the page (decode / render / measure)
const DECODE = async (mapB64, depB64, TW, TH) => {
  const bmp = async (b64) => createImageBitmap(await (await fetch(`data:image/webp;base64,${b64}`)).blob());
  const m = await bmp(mapB64), d = await bmp(depB64);
  const cv = new OffscreenCanvas(TW, TH), cx = cv.getContext("2d");
  cx.drawImage(d, 0, 0, TW, TH);
  const px = cx.getImageData(0, 0, TW, TH).data;
  let bin = ""; for (let i = 0; i < px.length; i += 8192) bin += String.fromCharCode.apply(null, px.subarray(i, i + 8192));
  return { mw: m.width, mh: m.height, rgba: btoa(bin) };
};

const PAGE = async (VS, FS, FSL, W, H, mapB64, TW, TH, depths, cases, RINGS) => {
  const cv = new OffscreenCanvas(W, H), gl = cv.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
  if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("no EXT_color_buffer_float");
  const floatLinear = !!gl.getExtension("OES_texture_float_linear");
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const prog = (vs, fs) => {
    const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, "aVertexPosition"); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  };
  const P = { plain: prog(VS, FS), light: prog(VS, FSL) };
  const tex = (w, h, ifmt, fmt, type, data, lin = true) => {
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data);
    const f = lin ? gl.LINEAR : gl.NEAREST;
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, f], [gl.TEXTURE_MAG_FILTER, f], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  // the map picture and a coordinate "map" (each texel its own uv: the output then says where every pixel reads the map)
  const img = await createImageBitmap(await (await fetch(`data:image/webp;base64,${mapB64}`)).blob());
  const tMap = (() => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t; })();
  const CN = floatLinear ? 256 : 4096, cd = new Float32Array(CN * CN * 4);
  for (let y = 0; y < CN; y++) for (let x = 0; x < CN; x++) { const i = (y * CN + x) * 4; cd[i] = (x + 0.5) / CN; cd[i + 1] = (y + 0.5) / CN; cd[i + 3] = 1; }
  const tCoord = tex(CN, CN, gl.RGBA32F, gl.RGBA, gl.FLOAT, cd, floatLinear);
  const tDepth = {};
  for (const [k, b64] of Object.entries(depths)) { const s = atob(b64), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); tDepth[k] = tex(TW, TH, gl.R8, gl.RED, gl.UNSIGNED_BYTE, a); }
  const tSlope = tex(TW, TH, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, new Uint8Array(TW * TH * 2).fill(128));
  const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const fbo = (float) => { const t = tex(W, H, float ? gl.RGBA32F : gl.RGBA8, gl.RGBA, float ? gl.FLOAT : gl.UNSIGNED_BYTE, null, !float || floatLinear);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return { t, f }; };
  const IN = { c: fbo(false), f: fbo(true) }, OUT = { c: fbo(false), f: fbo(true) };
  const blit = prog(`#version 300 es
in vec2 aVertexPosition; uniform mat3 M; out vec2 v; void main(){ v = (M * vec3(aVertexPosition, 1.0)).xy; gl_Position = vec4(aVertexPosition * 2.0 - 1.0, 0.0, 1.0); }`, `#version 300 es
precision highp float; in vec2 v; uniform sampler2D T; out vec4 o; void main(){ o = (v.x < 0.0 || v.y < 0.0 || v.x > 1.0 || v.y > 1.0) ? vec4(0.0) : texture(T, v); }`);
  const draw = (c, float) => {
    const u = c.u, p = c.light ? P.light : P.plain, src = float ? tCoord : tMap, io = float ? "f" : "c";
    gl.viewport(0, 0, W, H);
    gl.bindFramebuffer(gl.FRAMEBUFFER, IN[io].f); gl.useProgram(blit);
    gl.uniformMatrix3fv(gl.getUniformLocation(blit, "M"), false, u.otherMatrix);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src); gl.uniform1i(gl.getUniformLocation(blit, "T"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, OUT[io].f); gl.useProgram(p);
    const U = (n) => gl.getUniformLocation(p, n);
    gl.uniformMatrix3fv(U("projectionMatrix"), false, [2 / W, 0, 0, 0, 2 / H, 0, -1, -1, 1]);
    gl.uniform4f(U("inputSize"), W, H, 1 / W, 1 / H); gl.uniform4f(U("outputFrame"), 0, 0, W, H);
    gl.uniform4f(U("inputClamp"), 0.5 / W, 0.5 / H, 1 - 0.5 / W, 1 - 0.5 / H);
    [["uDepth", tDepth[c.depth]], ["uMap", src], ["uSlope", tSlope]].forEach(([n, t], i) => { gl.activeTexture(gl.TEXTURE1 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(U(n), 1 + i); });
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, IN[io].t); gl.uniform1i(U("uSampler"), 0);
    for (const [k, v] of Object.entries({ ...u, uEdge: float ? 0 : u.uEdge })) {
      const l = U(k); if (!l) continue;
      if (k === "otherMatrix") gl.uniformMatrix3fv(l, false, v);
      else if (!Array.isArray(v)) gl.uniform1f(l, v);
      else gl[`uniform${v.length}fv`](l, v);
    }
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (float) { const px = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px); return px; }
    const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); return px;
  };
  const b64 = (a) => { let s = ""; const u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
  const out = {};
  for (const c of cases) {
    const r = { name: c.name };
    if (c.measure) {
      // the visible shift of the content at every pixel: the pixel shows the flat map point s + d, so content moves by -d
      const f = draw(c, true), u = c.u, sx = u.uS2U[0], sy = u.uS2U[3];
      const own = (x, y) => [u.otherMatrix[0] * ((x + 0.5) / W) + u.otherMatrix[6], u.otherMatrix[4] * ((y + 0.5) / H) + u.otherMatrix[7]];
      const D = new Float32Array(W * H * 2);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x, [ou, ov] = own(x, y);
        D[i * 2] = (f[i * 4] - ou) / sx; D[i * 2 + 1] = (f[i * 4 + 1] - ov) / sy;   // d (screen px; GL rows bottom-up, symmetric)
      }
      const rMax = Math.hypot(W / 2, H / 2), ring = (x, y) => Math.min(RINGS - 1, Math.floor(Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2) / rMax * RINGS));
      const acc = Array.from({ length: RINGS }, () => ({ n: 0, moving: 0, shift: [], radial: [], mag: [] }));
      for (let y = 1; y < H - 1; y += 2) for (let x = 1; x < W - 1; x += 2) {
        const i = y * W + x, dx = D[i * 2], dy = D[i * 2 + 1], a = acc[ring(x, y)];
        const rx = x + 0.5 - W / 2, ry = y + 0.5 - H / 2, rl = Math.hypot(rx, ry) || 1;
        a.n++;
        const m = Math.hypot(dx, dy);
        if (m > 0.5) { a.moving++; a.shift.push(m); a.radial.push(-(dx * rx + dy * ry) / rl); }
        // the local magnification of what is shown: 1 / det of the source map's Jacobian (source = s + d), smooth parts only
        const ix = i + 1, iy = i + W;
        const j11 = 1 + D[ix * 2] - dx, j12 = D[iy * 2] - dx, j21 = D[ix * 2 + 1] - dy, j22 = 1 + D[iy * 2 + 1] - dy;
        const det = j11 * j22 - j12 * j21;
        if (m > 0.5 && det > 0.5 && det < 2) {
          // radial magnification: 1 / (radial derivative of the source's radius)
          const ux = rx / rl, uy = ry / rl, jr = (ux * (j11 * ux + j12 * uy) + uy * (j21 * ux + j22 * uy));
          if (jr > 0.3) a.mag.push(1 / jr);
        }
      }
      const med = (v) => { if (!v.length) return 0; v.sort((p, q) => p - q); return v[Math.floor(v.length / 2)]; };
      const p95 = (v) => { if (!v.length) return 0; v.sort((p, q) => p - q); return v[Math.floor(v.length * 0.95)]; };
      r.rings = acc.map((a, k) => ({ r0: Math.round(k * rMax / RINGS), r1: Math.round((k + 1) * rMax / RINGS), moving: a.n ? a.moving / a.n : 0,
        shift: med(a.shift), shift95: p95(a.shift), radial: med(a.radial), mag: med(a.mag), magN: a.mag.length }));
    }
    if (c.color) r.png = await (async () => {
      const px = draw(c, false), cv2 = new OffscreenCanvas(W, H), c2 = cv2.getContext("2d"), id = c2.createImageData(W, H);
      for (let y = 0; y < H; y++) id.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
      c2.putImageData(id, 0, 0);
      const bl = await cv2.convertToBlob({ type: "image/png" });
      return b64(new Uint8Array(await bl.arrayBuffer()));
    })();
    out[c.name] = r;
  }
  return out;
};

// ---------------------------------------------------------------- node side
const mapB64 = fs.readFileSync(path.join(DIR, `${MAP}.webp`)).toString("base64");
const depB64 = fs.readFileSync(path.join(DIR, `${MAP}_depth.webp`)).toString("base64");
const { b, port } = await startHeadless({ kind: "mmpx-lens", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "about:blank"] });
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  const ev = async (fn, ...a) => {
    const r = await s.send("Runtime.evaluate", { expression: `(${fn.toString()})(${a.map((x) => JSON.stringify(x)).join(",")})`, awaitPromise: true, returnByValue: true });
    const v = r.result?.result?.value;
    if (!v) throw new Error(r.result?.exceptionDetails?.exception?.description ?? JSON.stringify(r.result));
    return v;
  };
  // the map's size first (the depth texture's size follows it), then the depth at that size, prepared as the worker does
  const probe = await ev(DECODE, mapB64, depB64, 4, 4);
  const { w: TW, h: TH } = depthSize(probe.mw, probe.mh);
  const dec = await ev(DECODE, mapB64, depB64, TW, TH);
  const prep = prepareHeights(heightsFromRgba(Buffer.from(dec.rgba, "base64"), TW, TH), TW, TH, { clean: true });
  const g = prep.ground, step = 1 / 255;
  let at = 0, res = 0, mid = 0, hi = 0;
  for (const v of prep.q) { const x = v / 255 - g; if (Math.abs(x) < step / 2) at++; else if (x < 0.05) res++; else if (x < 0.15) mid++; else hi++; }
  const N = prep.q.length, pc = (x) => `${(100 * x / N).toFixed(1)} %`;
  console.log(`${MAP}: map ${probe.mw} x ${probe.mh}, depth ${TW} x ${TH}, ground ${g.toFixed(4)} (auto ${prep.groundAuto.toFixed(4)}), range ${prep.hMin.toFixed(3)}..${prep.hMax.toFixed(3)}`);
  console.log(`  depth texels: at the ground ${pc(at)}, (g, g+0.05) ${pc(res)}, [g+0.05, g+0.15) ${pc(mid)}, >= g+0.15 ${pc(hi)}`);
  const planeQ = new Uint8Array(TW * TH).fill(Math.round((g + PLANE_A) * 255));
  const depths = { real: Buffer.from(prep.q).toString("base64"), plane: Buffer.from(planeQ).toString("base64") };
  const MW = probe.mw * SCALE, MH = probe.mh * SCALE;   // the map in scene px
  const uniformsFor = (zoom, { parallax = true, old = false, au = AU, av = AV } = {}) => {
    const sw = zoom * MW, shh = zoom * MH;   // the map's size on screen
    const lean = !parallax ? { kz: 0, cap: 0 } : old ? { kz: kFor(STRENGTH_DEFAULT, GRID) * zoom, cap: capPx(CAP_DEFAULT, W, H) }
      : leanFor({ strength: STRENGTH_DEFAULT, grid: GRID, zoom, capShare: CAP_DEFAULT, sw: W, sh: H });
    return {
      uS2U: [1 / sw, 0, 0, 1 / shh], uCenter: [W / 2, H / 2], uTexPerPx: TW / sw, uMaxSteps: MAX_STEPS, uEdge: 1,
      uKZ: lean.kz, uCap: lean.cap, uGround: g, uHMin: prep.hMin, uHMax: prep.hMax, uLo: 0, uDepthSize: [TW, TH],
      otherMatrix: [W / sw, 0, 0, 0, H / shh, 0, au - W / (2 * sw), av - H / (2 * shh), 1], lean
    };
  };
  const strip = (c) => ({ ...c, u: (({ lean: _l, ...x }) => x)(c.u) });
  const film = arg("film", null);
  if (film) {
    // the pan: frames old | new | flat, written as PNG for ffmpeg (dev/shots is gitignored)
    const zoom = Number(arg("zoom", 2.5)), N = Number(arg("frames", 60));
    const [u0, v0] = arg("from", "0.2,0.25").split(",").map(Number), [u1, v1] = arg("to", "0.8,0.25").split(",").map(Number);
    for (const k of ["old", "new", "flat"]) fs.mkdirSync(path.join(film, k), { recursive: true });
    for (let i = 0; i < N; i++) {
      const t = N > 1 ? i / (N - 1) : 0, at = { au: u0 + (u1 - u0) * t, av: v0 + (v1 - v0) * t };
      const fc = [["old", { old: true }], ["new", {}], ["flat", { parallax: false }]].map(([k, o]) => ({ name: k, depth: "real", color: true, u: uniformsFor(zoom, { ...o, ...at }) }));
      const o = await ev(PAGE, VS, fragmentSource(false), fragmentSource(true), W, H, mapB64, TW, TH, { real: depths.real }, fc.map(strip), RINGS);
      for (const k of ["old", "new", "flat"]) fs.writeFileSync(path.join(film, k, `f${String(i).padStart(3, "0")}.png`), Buffer.from(o[k].png, "base64"));
    }
    const lo = uniformsFor(zoom, { old: true }).lean, ln = uniformsFor(zoom).lean;
    console.log(`film: ${N} frames, zoom ${zoom}: old kz ${lo.kz.toFixed(4)} (clamped beyond r ${(lo.cap / lo.kz).toFixed(0)} px), new kz ${ln.kz.toFixed(4)}; ${film}`);
    s.close();
    process.exit(0);
  }
  const cases = [];
  for (const zoom of ZOOMS) {
    const u = uniformsFor(zoom);
    cases.push({ name: `plane-z${zoom}`, depth: "plane", measure: true, u: { ...u, uHMin: g, uHMax: g + PLANE_A + 0.01 } });
    cases.push({ name: `real-z${zoom}`, depth: "real", measure: true, color: !!arg("shots", null), u });
    if (arg("shots", null)) cases.push({ name: `flat-z${zoom}`, depth: "real", color: true, u: uniformsFor(zoom, { parallax: false }) });
  }
  const o = await ev(PAGE, VS, fragmentSource(false), fragmentSource(true), W, H, mapB64, TW, TH, depths, cases.map(strip), RINGS);
  s.close();
  const f1 = (x) => x.toFixed(1).padStart(6), f3 = (x) => x.toFixed(3).padStart(6);
  for (const zoom of ZOOMS) {
    const { lean } = uniformsFor(zoom);
    console.log(`\nzoom ${zoom}: kz ${lean.kz.toFixed(4)}, cap ${lean.cap.toFixed(1)} px -> the cap is reached at screen radius ${lean.kz > 0 ? (lean.cap / lean.kz).toFixed(0) : "-"} px (screen half-diagonal ${Math.hypot(W / 2, H / 2).toFixed(0)})`);
    console.log(`  ring (px)   | plane ${PLANE_A}: shift  radial-mag | real: moving  shift  p95   mag(raised)`);
    const P = o[`plane-z${zoom}`].rings, R = o[`real-z${zoom}`].rings;
    for (let k = 0; k < RINGS; k++) {
      console.log(`  ${String(P[k].r0).padStart(4)}-${String(P[k].r1).padEnd(5)}  |        ${f1(P[k].radial)} ${f3(P[k].mag)}     | ${(100 * R[k].moving).toFixed(0).padStart(5)} % ${f1(R[k].shift)} ${f1(R[k].shift95)} ${f3(R[k].mag)} (${R[k].magN})`);
    }
  }
  const dir = arg("shots", null);
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [k, v] of Object.entries(o)) if (v.png) fs.writeFileSync(path.join(dir, `${MAP}-${k}.png`), Buffer.from(v.png, "base64"));
    fs.writeFileSync(path.join(dir, `${MAP}-numbers.json`), JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.rings ?? null])), null, 1));
    console.log("\nshots:", dir);
  }
} finally { await closeBrowser(b, { port }); }
