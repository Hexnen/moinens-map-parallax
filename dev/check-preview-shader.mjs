// node dev/check-preview-shader.mjs — the depth preview's shader (scripts/depth-view.mjs VS / FS) compiled and drawn with plain
// WebGL2 in chrome-headless-shell (GPU, ANGLE D3D11): a depth strip 0..255 left to right, ground 51, top 204; each mode is read
// back and compared with what it must show (the JS twins of depth-view-core.mjs for the ramps). No Foundry, no PIXI.
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";
import { VS, FS } from "../scripts/depth-view.mjs";
import { turbo, viridis } from "../scripts/depth-view-core.mjs";

const PAGE = async (VS, FS) => {
  const W = 256, H = 4;
  const cv = new OffscreenCanvas(W, H), gl = cv.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  gl.useProgram(p);
  const buf = (name, data) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); const l = gl.getAttribLocation(p, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0); };
  buf("aVertexPosition", [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
  buf("aUvs", [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  gl.uniformMatrix3fv(gl.getUniformLocation(p, "projectionMatrix"), false, I);
  gl.uniformMatrix3fv(gl.getUniformLocation(p, "translationMatrix"), false, I);
  // the depth: one texel per byte value, NEAREST so each column reads exactly its byte
  const d = new Uint8Array(W); for (let i = 0; i < W; i++) d[i] = i;
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, 1, 0, gl.RED, gl.UNSIGNED_BYTE, d);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const U = (n) => gl.getUniformLocation(p, n);
  gl.uniform1i(U("uDepth"), 0);
  const out = {};
  for (const [name, mode, ramp, blend, step] of [["gray", 1, 0, 1, 0.1], ["turbo", 2, 0, 1, 0.1], ["viridis", 2, 1, 1, 0.1], ["band", 4, 0, 1, 0.1], ["contours", 3, 0, 0, 20 / 255], ["half", 1, 0, 0.5, 0.1]]) {
    gl.uniform1i(U("uMode"), mode); gl.uniform1i(U("uRamp"), ramp); gl.uniform1f(U("uBlend"), blend);
    gl.uniform1f(U("uGround"), 51 / 255); gl.uniform1f(U("uHMax"), 204 / 255); gl.uniform1f(U("uStep"), step);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    const px = new Uint8Array(W * 4); gl.readPixels(0, 1, W, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    out[name] = Array.from(px);
  }
  // a flat map on the ground (and a flat roof on a level): contours mode must draw nothing there
  for (const [name, v] of [["flatGround", 51], ["flatLevel", 71]]) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(W).fill(v));
    gl.uniform1i(U("uMode"), 3); gl.uniform1f(U("uBlend"), 0); gl.uniform1f(U("uStep"), 20 / 255);
    gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 6);
    const px = new Uint8Array(W * 4); gl.readPixels(0, 1, W, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    out[name] = Array.from(px);
  }
  return out;
};

const { b, port } = await startHeadless({ kind: "mmpx-shader", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "about:blank"] });
let fail = 0;
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  const r = await s.send("Runtime.evaluate", { expression: `(${PAGE.toString()})(${JSON.stringify(VS)}, ${JSON.stringify(FS)})`, awaitPromise: true, returnByValue: true });
  s.close();
  const o = r.result?.result?.value;
  if (!o) { console.error("shader failed:", r.result?.exceptionDetails?.exception?.description ?? JSON.stringify(r.result)); process.exit(1); }
  const px = (name, i) => o[name].slice(i * 4, i * 4 + 4);
  const ok = (cond, msg) => { if (!cond) { fail++; console.error("FAIL", msg); } else console.log("ok  ", msg); };
  const near = (a, b, e = 3) => a.every((x, i) => Math.abs(x - b[i]) <= e);
  const T = (b) => Math.min(1, Math.max(0, (b - 51) / (204 - 51)));
  ok(near(px("gray", 51), [0, 0, 0, 255]) && near(px("gray", 204), [255, 255, 255, 255]) && near(px("gray", 128), [128, 128, 128, 255], 3), "gray: ground black, top white, linear between");
  ok(px("gray", 20)[2] > px("gray", 20)[0] + 60, "gray: below the ground tinted blue (pits)");
  for (const [name, f] of [["turbo", turbo], ["viridis", viridis]]) {
    const worst = Math.max(...[60, 90, 128, 170, 200].map((i) => Math.max(...f(T(i)).map((c, k) => Math.abs(c * 255 - px(name, i)[k])))));
    ok(worst <= 3, `${name}: GLSL = JS twin (worst ${worst.toFixed(1)} / 255)`);
  }
  ok(near(px("band", 51), [41, 184, 77, 255], 3), "band: the ground exactly green");
  ok(near(px("band", 60), [255, 209, 26, 255], 3) && near(px("band", 76), [255, 209, 26, 255], 3), "band: 0.03..0.10 above the ground yellow");
  ok(near(px("band", 40), [38, 102, 255, 255], 3), "band: below the ground blue");
  ok(px("band", 120)[0] === px("band", 120)[1], "band: above the floor band grey");
  // contours over the map (blend 0): transparent except the lines (every 20 bytes from the ground, every 5th orange)
  const a = o.contours.filter((_, i) => i % 4 === 3);
  const lit = a.map((x, i) => (x > 64 ? i : -1)).filter((i) => i >= 0);
  ok(lit.length > 0 && lit.every((i) => [11, 31, 51, 71, 91, 111, 131, 151, 171, 191, 211, 231, 251].some((L) => Math.abs(i - L) <= 2)), `contours: lines only at the levels (${lit.join(",")})`);
  ok(o.flatGround.every((x, i) => i % 4 !== 3 || x === 0) && o.flatLevel.every((x, i) => i % 4 !== 3 || x === 0), "contours: no line over flat ground or a flat roof on a level");
  ok(px("contours", 151)[0] > 200 && px("contours", 151)[2] < 80, "contours: every 5th line orange");
  ok(near(px("half", 204), [128, 128, 128, 128], 2), "blend 0.5: premultiplied half white");
} finally { await closeBrowser(b, { port }); }
console.log(fail ? `check-preview-shader: ${fail} FAILED` : "check-preview-shader: all ok");
process.exit(fail ? 1 : 0);
