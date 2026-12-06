// node dev/tiltshift-preview.mjs [map] [depth] [zoom] — the tilt-shift's three passes (scripts/tiltshift.mjs FRAG_BLUR / FRAG_MIX,
// filter.mjs VS) run with plain WebGL2 in chrome-headless-shell (GPU, ANGLE D3D11) over a real map and its depth, without Foundry: one
// still per preset (focus in the middle, the focal height of the cursor / token presets at the highest point near it) to
// dev/shots/tiltshift/preview-<preset>.png, plus the map as drawn (preview-none.png). For tuning the presets between lane runs; the
// live look (parallax, tokens, motion) is dev/tiltshift-lane.mjs. Default map: the invincible world's industrial yard.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";
import { VS } from "../scripts/filter.mjs";
import { FRAG_BLUR, FRAG_MIX } from "../scripts/tiltshift.mjs";
import { SOURCE_IDS, STRENGTH_IDS, lookId, paramsOf, axisOf, sigmaMax, DEPTH_SHARE, QUALITY } from "../scripts/tiltshift-core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const W0 = path.resolve(HERE, "../../../worlds/invincible/maps");
const [mapF = path.join(W0, "industrial-yard.webp"), depF = path.join(W0, "industrial-yard_depth.webp"), zoomA = "0.6"] = process.argv.slice(2);
const OUT = path.join(HERE, "shots", "tiltshift");
fs.mkdirSync(OUT, { recursive: true });
const dataUrl = (f) => `data:image/${path.extname(f).slice(1)};base64,${fs.readFileSync(f).toString("base64")}`;

const PAGE = async (VS, FB, FM, mapUrl, depUrl, zoom, cases, quality) => {
  const W = 1280, H = 800;
  const img = async (u) => createImageBitmap(await (await fetch(u)).blob());
  const map = await img(mapUrl), dep = await img(depUrl);
  // the depth's bytes (red) and its ground (the most common height)
  const dc = new OffscreenCanvas(dep.width, dep.height), dx = dc.getContext("2d"); dx.drawImage(dep, 0, 0);
  const dd = dx.getImageData(0, 0, dep.width, dep.height).data, D = new Uint8Array(dep.width * dep.height), hist = new Array(256).fill(0);
  for (let i = 0; i < D.length; i++) { D[i] = dd[i * 4]; hist[D[i]]++; }
  const ground = hist.indexOf(Math.max(...hist)) / 255;
  // the view: the map's middle at `zoom` screen px per map px
  const vx = map.width / 2 - W / 2 / zoom, vy = map.height / 2 - H / 2 / zoom;
  const cv = new OffscreenCanvas(W, H), gl = cv.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const prog = (fs) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
  const PB = prog(FB), PM = prog(FM);
  const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
  const tex = (w, h, ifmt, fmt, data, lin = true) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, data); const f = lin ? gl.LINEAR : gl.NEAREST; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
  // the input: the map as drawn at this view (premultiplied, opaque)
  const sc = new OffscreenCanvas(W, H), sx = sc.getContext("2d"); sx.imageSmoothingQuality = "high"; sx.drawImage(map, vx, vy, W / zoom, H / zoom, 0, 0, W, H);
  const input = tex(W, H, gl.RGBA8, gl.RGBA, new Uint8Array(sx.getImageData(0, 0, W, H).data.buffer));
  const depth = tex(dep.width, dep.height, gl.R8, gl.RED, D);
  const fbo = (t) => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return f; };
  const common = (p) => {
    gl.useProgram(p);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad); const al = gl.getAttribLocation(p, "aVertexPosition"); gl.enableVertexAttribArray(al); gl.vertexAttribPointer(al, 2, gl.FLOAT, false, 0, 0);
    const U = (n) => gl.getUniformLocation(p, n);
    gl.uniformMatrix3fv(U("projectionMatrix"), false, [2 / W, 0, 0, 0, -2 / H, 0, -1, 1, 1]);
    gl.uniform4f(U("inputSize"), W, H, 1 / W, 1 / H); gl.uniform4f(U("outputFrame"), 0, 0, W, H);
    gl.uniformMatrix3fv(U("otherMatrix"), false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    return U;
  };
  const shots = {};
  for (const c of cases) {
    const q = quality[c.quality], s = q.scale, bw = Math.round(W * s), bh = Math.round(H * s);
    const t1 = tex(bw, bh, gl.RGBA8, gl.RGBA, null), t2 = tex(bw, bh, gl.RGBA8, gl.RGBA, null), f1 = fbo(t1), f2 = fbo(t2);
    let U = common(PB);
    const bind = (unit, t, name) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(U(name), unit); };
    bind(1, depth, "uDepth");
    // screen px -> depth uv
    gl.uniformMatrix3fv(U("uS2M"), false, [1 / (zoom * map.width), 0, 0, 0, 1 / (zoom * map.height), 0, vx / map.width, vy / map.height, 1]);
    gl.uniform1f(U("uLo"), 0); gl.uniform1f(U("uGround"), ground); gl.uniform1f(U("uKZ"), 0); gl.uniform1f(U("uCap"), 0);
    gl.uniform2f(U("uLeanC"), W / 2, H / 2); gl.uniform1f(U("uDil"), 0.4 * c.sigma);
    gl.uniform2f(U("uFocus"), c.fx, c.fy); gl.uniform2f(U("uAxis"), c.ax, c.ay); gl.uniform1f(U("uBandPx"), c.band); gl.uniform1f(U("uRampPx"), c.ramp);
    gl.uniform1f(U("uSpot"), c.spot); gl.uniform1f(U("uAspect"), c.aspect); gl.uniform1f(U("uDepthK"), c.depthK); gl.uniform1f(U("uFocusH"), c.fh ? ground + 0.25 : ground);
    gl.uniform1f(U("uTaps"), q.taps); gl.uniform1f(U("uBokeh"), c.bokeh); gl.uniform4f(U("uClampUv"), 0.5 / W, 0.5 / H, 1 - 0.5 / W, 1 - 0.5 / H); gl.uniform2f(U("uTc"), 1, 1);
    // pass 1 / 2
    bind(0, input, "uSampler"); gl.bindFramebuffer(gl.FRAMEBUFFER, f1); gl.viewport(0, 0, bw, bh); gl.disable(gl.BLEND);
    gl.uniform1f(U("uFirst"), 1); gl.uniform2f(U("uPx"), 1 / W, 0); gl.uniform1f(U("uSigma"), c.sigma * c.aniso); gl.drawArrays(gl.TRIANGLES, 0, 6);
    bind(0, t1, "uSampler"); gl.bindFramebuffer(gl.FRAMEBUFFER, f2);
    gl.uniform1f(U("uFirst"), 0); gl.uniform2f(U("uPx"), 0, 1 / H); gl.uniform1f(U("uSigma"), c.sigma / c.aniso);
    gl.uniform4f(U("uClampUv"), 0.5 / bw, 0.5 / bh, 1 - 0.5 / bw, 1 - 0.5 / bh); gl.drawArrays(gl.TRIANGLES, 0, 6);
    // pass 3
    U = common(PM);
    bind(0, input, "uSampler"); bind(2, t2, "uBlur");
    gl.uniform2f(U("uBlurTc"), 1, 1); gl.uniform4f(U("uBlurClamp"), 0.5 / bw, 0.5 / bh, 1 - 0.5 / bw, 1 - 0.5 / bh); gl.uniform2f(U("uBlurTexel"), 0.5 / bw, 0.5 / bh);
    gl.uniform1f(U("uSigma"), c.sigma); gl.uniform1f(U("uTexelPx"), 1 / s);
    gl.uniform1f(U("uSat"), c.sat); gl.uniform1f(U("uCon"), c.con); gl.uniform1f(U("uVig"), c.vig); gl.uniform2f(U("uCenter"), W / 2, H / 2); gl.uniform1f(U("uDiag"), Math.hypot(W, H) / 2);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.drawArrays(gl.TRIANGLES, 0, 6);
    const blob = await cv.convertToBlob({ type: "image/png" });
    const u8 = new Uint8Array(await blob.arrayBuffer()); let bin = ""; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    shots[c.name] = btoa(bin);
    gl.deleteTexture(t1); gl.deleteTexture(t2); gl.deleteFramebuffer(f1); gl.deleteFramebuffer(f2);
  }
  return { shots, ground, size: [map.width, map.height, dep.width, dep.height] };
};

const W = 1280, H = 800, zoom = Number(zoomA);
const caseOf = (name, p, quality = "full") => {
  const ax = axisOf(p.angle);
  return { name, quality, fx: W / 2, fy: H / 2, ax: ax.x, ay: ax.y, band: p.band * H, ramp: p.ramp * H, spot: p.spot, aspect: p.aspect,
    depthK: p.depth * DEPTH_SHARE * H, fh: p.fh > 0.5, sigma: sigmaMax(p, H), aniso: p.aniso, bokeh: p.bokeh, sat: p.sat, con: p.con, vig: p.vig };
};
const none = { ...paramsOf("camera", "gentle"), blur: 0, sat: 1, con: 1, vig: 0, bokeh: 0 };
const cases = [caseOf("none", none), ...SOURCE_IDS.flatMap((src) => STRENGTH_IDS.map((str) => caseOf(lookId(src, str), paramsOf(src, str)))),
  caseOf("camera.strong-light", paramsOf("camera", "strong"), "light"), caseOf("camera.strong-flat", { ...paramsOf("camera", "strong"), depth: 0 })];
const { b, port } = await startHeadless({ kind: "mmpx-tilt-preview", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "about:blank"] });
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  const args = [VS, FRAG_BLUR, FRAG_MIX, dataUrl(mapF), dataUrl(depF), zoom, cases, QUALITY].map((x) => JSON.stringify(x)).join(", ");
  const r = await s.send("Runtime.evaluate", { expression: `(${PAGE.toString()})(${args})`, awaitPromise: true, returnByValue: true }, undefined, 120000);
  s.close();
  const o = r.result?.result?.value;
  if (!o) { console.error("preview failed:", r.result?.exceptionDetails?.exception?.description ?? JSON.stringify(r.result).slice(0, 500)); process.exit(1); }
  for (const [k, v] of Object.entries(o.shots)) fs.writeFileSync(path.join(OUT, `preview-${k}.png`), Buffer.from(v, "base64"));
  console.log(`ground ${o.ground.toFixed(3)} map ${o.size.join("x")}: ${Object.keys(o.shots).length} stills in ${OUT}`);
} finally { await closeBrowser(b, { port }); }
