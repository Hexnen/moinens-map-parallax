// node dev/check-centre-shader.mjs [--shots <dir>] — the map program (scripts/filter.mjs VS + fragmentSource(light), with the
// ray search of ai-gen's parallax-march.mjs as the page gets it) drawn with plain WebGL2 in chrome-headless-shell (GPU, ANGLE
// D3D11) over a synthetic flat floor, the cursor light at the viewport centre. No Foundry, no PIXI.
//
// The bug it guards (owner 2026-12-02, "Warehouse Interior"): a circle at the viewport centre - with the light a pale dot and
// ring in a checkerboard disc, without it a slight shift. Cause: the floor sat at the auto ground (9 / 255) while a crater pit
// had taken the march range down to 0; near the camera axis the march takes few steps, so the floor is met only at the LAST
// step, which the GPU (top - range * n / n through a rounded 1 / n) put a hair below 0, and the march's `hit < 0` read that
// hit as "no hit": those pixels got height 0 (under the floor) - shifted by L * ground, and in their own shadow (the per-texel
// dither of the shadow march = the checkerboard) - in rings of the step counts that are not powers of two.
//
// On a flat floor the parallax moves nothing and the light must look exactly as without the parallax, at every pixel. Two
// contrasting settings per zoom: the trigger (auto-like ground 9 / 255, range bottom 0 = a pit somewhere) and the control
// (range bottom = the floor, as without craters); zoom 3 (the owner's closest) and 0.5. And the signed code of a scene whose crater
// pits dent below 0 (owner 2026-12-02, dev/destruction.md §11): the floor's byte in the code (core.mjs hByte / drape-core pitCode),
// uLo < 0 and the range bottom at the code's bottom (-0.5): the floor must stay exactly still there too.
import "./aigen-libs.mjs";
import fs from "node:fs";
import path from "node:path";
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";
import { VS, fragmentSource } from "../scripts/filter.mjs";
import { MAX_STEPS, kFor, capPx, CAP_DEFAULT, hByte } from "../scripts/core.mjs";
import { pitCode } from "../scripts/drape-core.mjs";
import { lightUniforms, cleanLight, nightLift, nightAmbient } from "../scripts/light.mjs";

const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const W = 640, H = 480, TW = 256, TH = 256, GRID = 46, STRENGTH = 0.3, FLOOR = 9;
// the night lift (night-light.mjs): Foundry's default darkness colour at full darkness, white daylight
const NIGHT = { day: [1, 1, 1], dark: nightAmbient(1, [0x24 / 255, 0x24 / 255, 0x48 / 255], [1, 1, 1]) };

// the per-case uniforms, as main.mjs filterState / filter.mjs apply compute them for this camera (the map centred, `zoom`)
function uniformsFor({ zoom, hMin, parallax, lo = 0 }) {
  const L = lightUniforms(cleanLight({ light: true, lightStrength: 0.6, lightShade: 0 }), GRID, zoom);
  return {
    uS2U: [1 / (zoom * TW), 0, 0, 1 / (zoom * TH)], uCenter: [W / 2, H / 2], uTexPerPx: 1 / zoom, uMaxSteps: MAX_STEPS, uEdge: 1,
    uKZ: parallax ? kFor(STRENGTH, GRID) * zoom : 0, uCap: parallax ? capPx(CAP_DEFAULT, W, H) : 0,
    uGround: FLOOR / 255, uHMin: hMin, uHMax: 1, uLo: lo,
    uDepthSize: [TW, TH], uLightS: [W / 2, H / 2], uLightR: L.radius, uLightZ: L.lz, uZR: L.zr, uLightCol: L.col, uAmb: L.amb,
    uDark: NIGHT.dark, uDay: NIGHT.day,   // (the night lift's program only)
    // otherMatrix: input uv -> map uv (column-major)
    otherMatrix: [W / (zoom * TW), 0, 0, 0, H / (zoom * TH), 0, 0.5 - W / (2 * zoom * TW), 0.5 - H / (2 * zoom * TH), 1]
  };
}

const PAGE = async (VS, FS, W, H, TW, TH, FLOOR, cases) => {
  const cv = new OffscreenCanvas(W, H), gl = cv.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(p, 0, "aVertexPosition"); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const tex = (w, h, ifmt, fmt, data) => {
    // (on a spare unit: the units 0..3 hold the program's samplers)
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  // a textured floor (a shift shows), the input = that texture as the screen sees it; flat depth (the floor), flat slopes
  const map = new Uint8Array(TW * TH * 4);
  for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) {
    const i = (y * TW + x) * 4, v = 150 + 60 * Math.sin(x * 0.9) * Math.cos(y * 0.7);
    map[i] = v; map[i + 1] = 0.9 * v; map[i + 2] = 0.75 * v; map[i + 3] = 255;
  }
  const tMap = tex(TW, TH, gl.RGBA8, gl.RGBA, map);
  const depths = new Map(), depthOf = (b) => { if (!depths.has(b)) depths.set(b, tex(TW, TH, gl.R8, gl.RED, new Uint8Array(TW * TH).fill(b))); return depths.get(b); };
  const tSlope = tex(TW, TH, gl.RG8, gl.RG, new Uint8Array(TW * TH * 2).fill(128));
  const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.useProgram(p);
  const U = (n) => gl.getUniformLocation(p, n);
  gl.uniformMatrix3fv(U("projectionMatrix"), false, [2 / W, 0, 0, 0, 2 / H, 0, -1, -1, 1]);
  gl.uniform4f(U("inputSize"), W, H, 1 / W, 1 / H); gl.uniform4f(U("outputFrame"), 0, 0, W, H);
  gl.uniform4f(U("inputClamp"), 0.5 / W, 0.5 / H, 1 - 0.5 / W, 1 - 0.5 / H);
  [["uDepth", depthOf(FLOOR)], ["uMap", tMap], ["uSlope", tSlope]].forEach(([n, t], i) => { gl.activeTexture(gl.TEXTURE1 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(U(n), 1 + i); });
  // the input (the floor as drawn on screen): drawn by the same camera into a W x H texture
  const tIn = tex(W, H, gl.RGBA8, gl.RGBA, null);
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tIn, 0);
  const tOut = tex(W, H, gl.RGBA8, gl.RGBA, null);
  const fbOut = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbOut); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tOut, 0);
  const blit = (() => {
    const q = gl.createProgram();
    gl.attachShader(q, sh(gl.VERTEX_SHADER, `#version 300 es
in vec2 aVertexPosition; uniform mat3 M; out vec2 v; void main(){ v = (M * vec3(aVertexPosition, 1.0)).xy; gl_Position = vec4(aVertexPosition * 2.0 - 1.0, 0.0, 1.0); }`));
    gl.attachShader(q, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float; in vec2 v; uniform sampler2D T; out vec4 o; void main(){ o = (v.x < 0.0 || v.y < 0.0 || v.x > 1.0 || v.y > 1.0) ? vec4(0.0) : texture(T, v); }`));
    gl.bindAttribLocation(q, 0, "aVertexPosition"); gl.linkProgram(q); return q;
  })();
  const out = {};
  for (const c of cases) {
    const u = c.u;
    gl.viewport(0, 0, W, H);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.useProgram(blit);
    gl.uniformMatrix3fv(gl.getUniformLocation(blit, "M"), false, u.otherMatrix);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tMap); gl.uniform1i(gl.getUniformLocation(blit, "T"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbOut); gl.useProgram(p);
    const tD = depthOf(c.depth);   // (made first: tex() binds on its own unit)
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tD);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tIn); gl.uniform1i(U("uSampler"), 0);
    for (const [k, v] of Object.entries(u)) {
      const l = U(k); if (!l) continue;
      if (k === "otherMatrix") gl.uniformMatrix3fv(l, false, v);
      else if (!Array.isArray(v)) gl.uniform1f(l, v);
      else gl[`uniform${v.length}fv`](l, v);
    }
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let bin = "";
    for (let i = 0; i < px.length; i += 8192) bin += String.fromCharCode.apply(null, px.subarray(i, i + 8192));
    out[c.name] = btoa(bin);
  }
  return out;
};

const cases = [];
const LO = pitCode(FLOOR / 255);
for (const zoom of [3, 0.5]) for (const [set, hMin, lo] of [["pit", 0, 0], ["noPit", FLOOR / 255, 0], ["neg", LO, LO]]) for (const parallax of [true, false]) {
  cases.push({ name: `z${zoom}-${set}-${parallax ? "par" : "flat"}`, zoom, set, parallax, depth: hByte(FLOOR / 255, lo), u: uniformsFor({ zoom, hMin, parallax, lo }) });
}
const { b, port } = await startHeadless({ kind: "mmpx-shader", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "about:blank"] });
let fail = 0;
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  const r = await s.send("Runtime.evaluate", {
    expression: `(${PAGE.toString()})(${JSON.stringify(VS)}, ${JSON.stringify(fragmentSource(true))}, ${W}, ${H}, ${TW}, ${TH}, ${FLOOR}, ${JSON.stringify(cases.map(({ name, u, depth }) => ({ name, u, depth })))})`,
    awaitPromise: true, returnByValue: true
  });
  // the night lift's program on the same cases (filter.mjs fragmentSource glow)
  const rg = await s.send("Runtime.evaluate", {
    expression: `(${PAGE.toString()})(${JSON.stringify(VS)}, ${JSON.stringify(fragmentSource(true, false, false, true))}, ${W}, ${H}, ${TW}, ${TH}, ${FLOOR}, ${JSON.stringify(cases.map(({ name, u, depth }) => ({ name, u, depth })))})`,
    awaitPromise: true, returnByValue: true
  });
  s.close();
  const og = rg.result?.result?.value;
  if (!og) { console.error("night lift shader failed:", rg.result?.exceptionDetails?.exception?.description ?? JSON.stringify(rg.result)); process.exit(1); }
  const o = r.result?.result?.value;
  if (!o) { console.error("shader failed:", r.result?.exceptionDetails?.exception?.description ?? JSON.stringify(r.result)); process.exit(1); }
  const px = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Buffer.from(v, "base64")]));
  const ok = (cond, msg) => { if (!cond) { fail++; console.error("FAIL", msg); } else console.log("ok  ", msg); };
  // the parallax over a flat floor: every pixel within the light's radius equals the same view without the parallax
  const R = Math.min(W, H) / 2 - 2;
  const cmp = (a, b) => {
    let bad = 0, worst = 0, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if ((x - W / 2) ** 2 + (y - H / 2) ** 2 > R * R) continue;
      const i = (y * W + x) * 4, d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
      n++; if (d > 2) bad++; if (d > worst) worst = d;
    }
    return { bad, worst, n };
  };
  const what = { pit: "range bottom 0 (a crater pit), floor at the auto ground 9/255", noPit: "range bottom = the floor", neg: `signed code (uLo ${LO.toFixed(4)}, floor byte ${hByte(FLOOR / 255, LO)}), range bottom ${LO.toFixed(4)} (pits below 0)` };
  for (const zoom of [3, 0.5]) for (const set of ["pit", "noPit", "neg"]) {
    const c = cmp(px[`z${zoom}-${set}-par`], px[`z${zoom}-${set}-flat`]);
    ok(c.bad === 0, `zoom ${zoom}, ${what[set]}: parallax + light = light alone on a flat floor around the centre (${c.bad} / ${c.n} px differ by > 2, worst ${c.worst})`);
  }
  // the signed code shows the same floor as the plain one (the same light, the same picture)
  for (const zoom of [3, 0.5]) {
    const c = cmp(px[`z${zoom}-neg-par`], px[`z${zoom}-noPit-par`]);
    ok(c.bad === 0, `zoom ${zoom}: the floor in the signed code = the floor in the plain code (${c.bad} / ${c.n} px differ by > 2, worst ${c.worst})`);
  }
  // the night lift: on a flat floor straight under the light (att = Lambert = shadow = 1) it is light.mjs nightLift(direct 1); beyond
  // the spot's cut nothing (MAX keeps Foundry's illumination); with the parallax = without it (the same surface)
  const gx = Object.fromEntries(Object.entries(og).map(([k, v]) => [k, Buffer.from(v, "base64")]));
  const at = (buf, x, y) => { const i = (y * W + x) * 4; return [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]; };
  for (const c of cases.filter((q) => q.set === "noPit")) {
    const g = gx[c.name], want = nightLift(c.u.uAmb, 1, c.u.uLightCol, NIGHT.dark, NIGHT.day).map((v) => Math.round(v * 255));
    const got = at(g, W / 2, H / 2), err = Math.max(...want.map((v, i) => Math.abs(v - got[i])));
    ok(err <= 2 && got[3] === 255, `${c.name}: night lift under the light = nightLift (${got.slice(0, 3)} vs ${want}, err ${err})`);
    const far = c.u.uLightR * 2.5, fx = Math.round(W / 2 + far), fy = Math.round(H / 2 + far);
    if (fx < W && fy < H) { const f = at(g, fx, fy); ok(f.every((v) => v === 0), `${c.name}: night lift beyond the spot = 0 (${f})`); }
  }
  for (const zoom of [3, 0.5]) {
    const cg = cmp(gx[`z${zoom}-noPit-par`], gx[`z${zoom}-noPit-flat`]);
    ok(cg.bad === 0, `zoom ${zoom}: night lift with the parallax = without it on a flat floor (${cg.bad} / ${cg.n} px differ by > 2, worst ${cg.worst})`);
  }
  const dir = arg("shots", null);
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    // (raw RGBA -> PPM, rows bottom-up in GL)
    for (const [k, v] of Object.entries(px)) {
      const rows = []; for (let y = H - 1; y >= 0; y--) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; rows.push(v[i], v[i + 1], v[i + 2]); }
      fs.writeFileSync(path.join(dir, `centre-${k}.ppm`), Buffer.concat([Buffer.from(`P6 ${W} ${H} 255\n`), Buffer.from(rows)]));
    }
    console.log("shots:", dir);
  }
} finally { await closeBrowser(b, { port }); }
console.log(fail ? `check-centre-shader: ${fail} FAILED` : "check-centre-shader: all ok");
process.exit(fail ? 1 : 0);
