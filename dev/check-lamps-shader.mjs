// node dev/check-lamps-shader.mjs — the GLSL ES 1.00 block injected into Foundry's light shaders (scene-lights-core.mjs lampBlock, with
// shade-glsl.mjs) compiled, linked and drawn with plain WebGL2 in chrome-headless-shell (GPU, ANGLE D3D11): the factor of a light over a
// depth with a raised box (relief from its slope map, the shadow behind it, the fade) read back and compared with the JS twin
// (light.mjs lampFactor with ditherAt). Also the forward position mmpxSeen against seenAt. No Foundry, no PIXI.
import "./aigen-libs.mjs";
import { VS_TILE, warpSource } from "../scripts/filter.mjs";
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";
import { lampBlock, lampHeight, seenAt } from "../scripts/scene-lights-core.mjs";
import { lampFactor, slopeMap, decodeSlope, ditherAt, RELIEF_SQUARES } from "../scripts/light.mjs";

const W = 192, H = 128;                         // screen px = depth texels (s2m = 1 / size)
const G = 0.2, TOP = 0.6;
const boxAt = (x, y) => (x >= 90 && x < 120 && y >= 50 && y < 80 ? TOP : (x >= 30 && x < 60 && y >= 90 && y < 110 ? 0.35 : G));
const heights = new Float32Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) heights[y * W + x] = boxAt(x, y);
const depth = Array.from(heights, (h) => Math.round(h * 255));
const hq = depth.map((b) => b / 255);           // what the GPU reads back (byte code, lo = 0)
const slope = Array.from(slopeMap(hq, W, H));

const VS = `attribute vec2 aPos; varying vec2 vSamplerUvs; void main(){ vSamplerUvs = aPos; gl_Position = vec4(aPos * 2.0 - 1.0, 0.0, 1.0); }`;
const FS = `precision highp float;
uniform vec2 screenDimensions;
varying vec2 vSamplerUvs;
${lampBlock()}
uniform float uMode;
void main(){
  vec2 q = vSamplerUvs * screenDimensions;
  if (uMode < 0.5) { gl_FragColor = vec4(mmpxF(q) / 2.0, 0.0, 0.0, 1.0); return; }
  vec2 s = mmpxSeen(vSamplerUvs, screenDimensions) * screenDimensions - q;   // the forward shift (px), +-64 -> 0..1
  gl_FragColor = vec4(s / 128.0 + 0.5, 0.0, 1.0);
}`;

const zr = RELIEF_SQUARES * 40, lh = lampHeight(G, 2);
const cases = [
  { lx: 60, ly: 64, lh, amount: 1 }, { lx: 150, ly: 20, lh: lampHeight(G, 4), amount: 1 }, { lx: 60, ly: 64, lh, amount: 0.5 },
  { lx: 105, ly: 65, lh: lampHeight(TOP, 1), amount: 1 }   // on the box's roof
];
const lean = { kz: 0.004, cap: 12, cx: W / 2, cy: H / 2 };

const PAGE = async (VS, FS, cases, W, H, depth, slope, zr, G, lean, WVS, WFS) => {
  const cv = new OffscreenCanvas(W, H), gl = cv.getContext("webgl2", { antialias: false });
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  // the lighting warp (filter.mjs warpSource): compiles and links (its look is checked live)
  const wp = gl.createProgram(); gl.attachShader(wp, sh(gl.VERTEX_SHADER, WVS)); gl.attachShader(wp, sh(gl.FRAGMENT_SHADER, WFS)); gl.linkProgram(wp);
  if (!gl.getProgramParameter(wp, gl.LINK_STATUS)) throw new Error("warp: " + gl.getProgramInfoLog(wp));
  const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  gl.useProgram(p);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
  const al = gl.getAttribLocation(p, "aPos"); gl.enableVertexAttribArray(al); gl.vertexAttribPointer(al, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(p, n);
  const tex = (unit, ifmt, fmt, w, h, data) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, data); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
  // (the texture rows go up in GL: row 0 = the bottom; the quad's uv 0 = the bottom too, so screen y here grows upwards - the twin
  // reads the same arrays with the same rows, y = row)
  tex(0, gl.R8, gl.RED, W, H, new Uint8Array(depth));
  tex(1, gl.RG8, gl.RG, W, H, new Uint8Array(slope));
  tex(2, gl.RG8, gl.RG, 1, 1, new Uint8Array([128, 128]));
  gl.uniform1i(U("mmpxDepth"), 0); gl.uniform1i(U("mmpxSlope"), 1); gl.uniform1i(U("mmpxDetail"), 2);
  gl.uniform2f(U("screenDimensions"), W, H);
  gl.uniformMatrix3fv(U("mmpxS2M"), false, [1 / W, 0, 0, 0, 1 / H, 0, 0, 0, 1]);
  gl.uniform4f(U("mmpxH"), 0, G, 0.6, zr); gl.uniform4f(U("mmpxK"), 1, 0, W, H); gl.uniform1f(U("mmpxOn"), 1);
  gl.uniform4f(U("mmpxC"), lean.cx, lean.cy, lean.kz, lean.cap);
  const out = tex(3, gl.RGBA8, gl.RGBA, W, H, null);
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
  gl.viewport(0, 0, W, H);
  const read = () => { const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); return Array.from(px); };
  const res = [];
  gl.uniform1f(U("uMode"), 0);
  for (const c of cases) {
    gl.uniform4f(U("mmpxLight"), c.lx, c.ly, c.lh, c.amount);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    res.push(read().filter((_, i) => i % 4 === 0));
  }
  gl.uniform1f(U("uMode"), 1); gl.drawArrays(gl.TRIANGLES, 0, 6);
  const seen = read();
  return { res, seen };
};

const { b, port } = await startHeadless({ kind: "mmpx-lamps-shader", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "about:blank"] });
let fail = 0;
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  const args = [VS, FS, cases, W, H, depth, slope, zr, G, lean, VS_TILE, warpSource()].map((x) => JSON.stringify(x)).join(", ");
  const r = await s.send("Runtime.evaluate", { expression: `(${PAGE.toString()})(${args})`, awaitPromise: true, returnByValue: true });
  s.close();
  const o = r.result?.result?.value;
  if (!o || r.result?.exceptionDetails) { console.error("shader failed:", r.result?.exceptionDetails?.exception?.description ?? JSON.stringify(r.result)); process.exit(1); }
  const Hs = (q) => hq[Math.min(H - 1, Math.max(0, Math.floor(q.y))) * W + Math.min(W - 1, Math.max(0, Math.floor(q.x)))];
  cases.forEach((c, i) => {
    const errs = [];
    let dark = 0, bright = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const P = { x: x + 0.5, y: y + 0.5 }, k = y * W + x;
      const sl = { x: decodeSlope(slope[k * 2] / 255), y: decodeSlope(slope[k * 2 + 1] / 255) };
      const f = lampFactor(P, hq[k], sl, Hs, { lx: c.lx, ly: c.ly, lh: c.lh, ground: G, hMax: 0.6, zr, texPerPx: 1, amount: c.amount, j: ditherAt(x, y) }).factor;
      const g = (o.res[i][k] / 255) * 2;
      errs.push(Math.abs(f - g));
      if (g < 0.3) dark++;
      if (g > 1.05) bright++;
    }
    errs.sort((a, b2) => a - b2);
    const p99 = errs[Math.floor(errs.length * 0.99)], mean = errs.reduce((a, b2) => a + b2, 0) / errs.length;
    const ok = mean < 0.01 && p99 < 0.05;
    if (!ok) fail++;
    console.log(`${ok ? "ok  " : "FAIL"} light ${i} (${c.lx}, ${c.ly}, h ${c.lh.toFixed(2)}, amount ${c.amount}): GLSL factor = JS twin, mean ${mean.toFixed(4)}, p99 ${p99.toFixed(4)}, max ${errs[errs.length - 1].toFixed(3)}; shadowed px ${dark}, brightened ${bright}`);
  });
  console.log("ok   the lighting warp (filter.mjs warpSource) compiles and links");
  let worst = 0;
  for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) {
    const k = y * W + x, q = { x: x + 0.5, y: y + 0.5 }, e = seenAt(q, hq[k], G, lean);
    const gx = (o.seen[k * 4] / 255 - 0.5) * 128, gy = (o.seen[k * 4 + 1] / 255 - 0.5) * 128;
    worst = Math.max(worst, Math.hypot(gx - (e.x - q.x), gy - (e.y - q.y)));
  }
  const ok = worst < 0.75;
  if (!ok) fail++;
  console.log(`${ok ? "ok  " : "FAIL"} mmpxSeen = seenAt (worst ${worst.toFixed(2)} px; readback step 0.5 px)`);
} finally { await closeBrowser(b, { port }); }
console.log(fail ? `check-lamps-shader: ${fail} FAILED` : "check-lamps-shader: all ok");
process.exit(fail ? 1 : 0);
