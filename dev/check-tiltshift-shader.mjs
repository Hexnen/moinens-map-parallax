// node dev/check-tiltshift-shader.mjs — the tilt-shift's shaders (scripts/tiltshift.mjs FRAG_BLUR / FRAG_MIX with filter.mjs VS) compiled,
// linked and drawn with plain WebGL2 in chrome-headless-shell (GPU, ANGLE D3D11). Pass 2's blur size (its alpha out) is read back and
// compared with the JS twin (tiltshift-core.mjs cocAt) for every preset, flat and over a depth with a raised block (no lean, no
// dilation: uKZ = uDil = 0). The edge: a picture drawn on its right half only (the left empty, as primary past a map without padding),
// blurred by passes 1 and 2: the drawn half keeps its colour up to the edge (no dark seam) and the coverage falls off across it. The
// same with the top half empty, so pass 2 blurs across the edge: no darker band at it.
// No Foundry, no PIXI.
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";
import { VS } from "../scripts/filter.mjs";
import { FRAG_BLUR, FRAG_MIX } from "../scripts/tiltshift.mjs";
import { SOURCE_IDS, STRENGTH_IDS, lookId, paramsOf, cocAt, axisOf, DEPTH_SHARE } from "../scripts/tiltshift-core.mjs";

const W = 160, H = 90, D = 32;   // the target (screen px) and the depth (texels, covering the whole target)
const depthAt = (x, y) => { const tx = Math.floor((x / W) * D), ty = Math.floor((y / H) * D); return tx >= 12 && tx < 20 && ty >= 4 && ty < 28 ? 200 : 51; };

const PAGE = async (VS, FRAG_BLUR, FRAG_MIX, cases, W, H, D, depth) => {
  const cv = new OffscreenCanvas(W, H), gl = cv.getContext("webgl2", { antialias: false });
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const prog = (fs) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
  const mix = prog(FRAG_MIX);   // (compiles and links: enough here)
  const p = prog(FRAG_BLUR);
  gl.useProgram(p);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
  const al = gl.getAttribLocation(p, "aVertexPosition"); gl.enableVertexAttribArray(al); gl.vertexAttribPointer(al, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(p, n);
  // screen px -> clip (rows read back bottom-up = screen y top-down)
  gl.uniformMatrix3fv(U("projectionMatrix"), false, [2 / W, 0, 0, 0, 2 / H, 0, -1, -1, 1]);
  gl.uniform4f(U("inputSize"), W, H, 1 / W, 1 / H); gl.uniform4f(U("outputFrame"), 0, 0, W, H);
  gl.uniformMatrix3fv(U("otherMatrix"), false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  // the input picture: plain grey; the depth: R8, NEAREST; the target: RGBA8
  const tex = (unit, ifmt, fmt, w, h, data) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, data); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); return t; };
  tex(0, gl.RGBA8, gl.RGBA, W, H, new Uint8Array(W * H * 4).fill(128));
  tex(1, gl.R8, gl.RED, D, D, new Uint8Array(depth));
  gl.uniform1i(U("uSampler"), 0); gl.uniform1i(U("uDepth"), 1);
  const out = tex(2, gl.RGBA8, gl.RGBA, W, H, null);
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
  gl.viewport(0, 0, W, H);
  gl.uniform2f(U("uTc"), 1, 1); gl.uniform4f(U("uClampUv"), 0, 0, 1, 1); gl.uniform2f(U("uPx"), 1 / W, 0);
  // (pass 2 writes the blur size: the input is read as straight colour + coverage, a plain grey stays grey)
  gl.uniform1f(U("uSigma"), 4); gl.uniform1f(U("uTaps"), 8); gl.uniform1f(U("uBokeh"), 0); gl.uniform1f(U("uFirst"), 0); gl.uniform1f(U("uEdgeSg"), 2);
  gl.uniformMatrix3fv(U("uS2M"), false, [1 / W, 0, 0, 0, 1 / H, 0, 0, 0, 1]);
  gl.uniform1f(U("uLo"), 0); gl.uniform1f(U("uGround"), 51 / 255); gl.uniform1f(U("uKZ"), 0); gl.uniform1f(U("uCap"), 0); gl.uniform1f(U("uDil"), 0);
  gl.uniform2f(U("uLeanC"), W / 2, H / 2);
  const res = [];
  for (const c of cases) {
    gl.uniform2f(U("uFocus"), c.fx, c.fy); gl.uniform2f(U("uAxis"), c.ax, c.ay); gl.uniform1f(U("uBandPx"), c.band); gl.uniform1f(U("uRampPx"), c.ramp);
    gl.uniform1f(U("uSpot"), c.spot); gl.uniform1f(U("uAspect"), c.aspect); gl.uniform1f(U("uDepthK"), c.depthK); gl.uniform1f(U("uFocusH"), c.fh);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 6);
    const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const a = new Array(W * H); for (let i = 0; i < W * H; i++) a[i] = px[i * 4 + 3];
    res.push({ a, grey: px[((H >> 1) * W + (W >> 1)) * 4] });
  }
  // the edge: x < W / 2 empty (0, 0, 0, 0), else grey 200 opaque; full blur everywhere (band far below 0)
  const half = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = W >> 1; x < W; x++) half.set([200, 200, 200, 255], (y * W + x) * 4);
  tex(0, gl.RGBA8, gl.RGBA, W, H, half);
  gl.activeTexture(gl.TEXTURE0); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.uniform2f(U("uFocus"), W / 2, H / 2); gl.uniform2f(U("uAxis"), 0, -1); gl.uniform1f(U("uBandPx"), -1e4); gl.uniform1f(U("uRampPx"), 1);
  gl.uniform1f(U("uSpot"), 0); gl.uniform1f(U("uDepthK"), 0);
  gl.uniform4f(U("uClampUv"), 0.5 / W, 0.5 / H, 1 - 0.5 / W, 1 - 0.5 / H);   // (texel centres, as the module's clampOf: no wrap)
  gl.uniform1f(U("uFirst"), 1); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 6);
  const e1 = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, e1);
  tex(0, gl.RGBA8, gl.RGBA, W, H, e1);
  gl.activeTexture(gl.TEXTURE0); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.uniform2f(U("uPx"), 0, 1 / H); gl.uniform1f(U("uFirst"), 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 6);
  const e2 = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, e2);
  // the same edge lying the other way (the TOP half empty), so pass 2 blurs ACROSS it, reading pass 1's result between texels as in
  // the module (there its input is half size): the drawn half keeps its colour
  const low = new Uint8Array(W * H * 4);
  for (let y = H >> 1; y < H; y++) for (let x = 0; x < W; x++) low.set([200, 200, 200, 255], (y * W + x) * 4);
  tex(0, gl.RGBA8, gl.RGBA, W, H, low);
  gl.activeTexture(gl.TEXTURE0); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.uniform2f(U("uPx"), 1 / W, 0); gl.uniform1f(U("uFirst"), 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 6);
  const t1 = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, t1);
  tex(0, gl.RGBA8, gl.RGBA, W, H, t1);
  gl.activeTexture(gl.TEXTURE0); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.uniform2f(U("uPx"), 0, 0.9 / H); gl.uniform1f(U("uFirst"), 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 6);
  const t2 = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, t2);
  const across = Array.from({ length: H }, (_, y) => t2[(y * W + (W >> 1)) * 4]);
  const row = (px, ch) => Array.from({ length: W }, (_, x) => px[((H >> 1) * W + x) * 4 + ch]);
  gl.deleteProgram(mix);
  return { res, edge: { rgb1: row(e1, 0), cov1: row(e1, 3), rgb2: row(e2, 0) }, across };
};

const depth = []; for (let y = 0; y < D; y++) for (let x = 0; x < D; x++) depth.push(depthAt((x + 0.5) * W / D, (y + 0.5) * H / D));
const cases = [];
// every look: each source x each strength
for (const src of SOURCE_IDS) for (const str of STRENGTH_IDS) for (const withDepth of [false, true]) {
  const id = lookId(src, str), p = paramsOf(src, str), ax = axisOf(p.angle), fh = withDepth && p.fh ? 200 / 255 : 51 / 255;
  cases.push({ id, withDepth, p, fx: W * 0.45, fy: H * 0.55, ax: ax.x, ay: ax.y, band: p.band * H, ramp: p.ramp * H, spot: p.spot, aspect: p.aspect,
    depthK: withDepth ? p.depth * DEPTH_SHARE * H : 0, fh });
}
const { b, port } = await startHeadless({ kind: "mmpx-tilt-shader", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "about:blank"] });
let fail = 0;
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  const args = [VS, FRAG_BLUR, FRAG_MIX, cases, W, H, D, depth].map((x) => JSON.stringify(x)).join(", ");
  const r = await s.send("Runtime.evaluate", { expression: `(${PAGE.toString()})(${args})`, awaitPromise: true, returnByValue: true });
  s.close();
  const v = r.result?.result?.value, o = v?.res;
  if (!o || !v.edge) { console.error("shader failed:", r.result?.exceptionDetails?.exception?.description ?? JSON.stringify(r.result)); process.exit(1); }
  cases.forEach((c, i) => {
    let worst = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const sx = x + 0.5, sy = y + 0.5;
      const h = c.withDepth ? depthAt(sx, sy) / 255 : null;
      const k = cocAt({ x: sx, y: sy }, { x: c.fx, y: c.fy }, c.p, H, h, c.fh);
      worst = Math.max(worst, Math.abs(k * 255 - o[i].a[y * W + x]));
    }
    const ok = worst <= 2.5 && Math.abs(o[i].grey - 128) <= 1;
    if (!ok) fail++;
    console.log(`${ok ? "ok  " : "FAIL"} ${c.id}${c.withDepth ? " + depth" : ""}: GLSL blur size = JS twin (worst ${worst.toFixed(1)} / 255), grey kept ${o[i].grey}`);
  });
  // the edge: the drawn half (x >= W / 2) keeps 200 in both passes; pass 1's coverage is ~1 deep inside, ~0.5 at the edge, ~0 far left;
  // the colour reaches past the edge (pass 3's tent reads a valid colour there)
  const e = v.edge, H2 = W >> 1;
  const worstIn = Math.max(...e.rgb1.slice(H2).map((c) => Math.abs(c - 200)), ...e.rgb2.slice(H2).map((c) => Math.abs(c - 200)));
  const covOk = e.cov1[W - 1] >= 254 && e.cov1[0] <= 1 && Math.abs(e.cov1[H2] - 128) <= 40;
  const reach = e.rgb1.slice(0, H2).reverse().findIndex((c) => Math.abs(c - 200) > 1);
  const edgeOk = worstIn <= 1 && covOk && (reach < 0 || reach >= 3);
  if (!edgeOk) fail++;
  console.log(`${edgeOk ? "ok  " : "FAIL"} edge: drawn half keeps its colour (worst ${worstIn} / 255), coverage ${e.cov1[0]} .. ${e.cov1[H2]} .. ${e.cov1[W - 1]}, colour reaches ${reach < 0 ? H2 : reach} px past the edge`);
  const dark = Math.max(...v.across.slice((H >> 1) - 3).map((c) => Math.abs(c - 200)));
  if (dark > 1) fail++;
  console.log(`${dark <= 1 ? "ok  " : "FAIL"} edge across pass 2: the colour holds at and just past the edge (worst ${dark} / 255)`);
} finally { await closeBrowser(b, { port }); }
console.log(fail ? `check-tiltshift-shader: ${fail} FAILED` : "check-tiltshift-shader: all ok");
process.exit(fail ? 1 : 0);
