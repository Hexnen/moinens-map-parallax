// node dev/tiltshift-motion.mjs [clip ...] — the tilt-shift IN MOTION, offline (no Foundry server): short VP9 clips of every look
// (source x strength) and of the hand-overs between them, rendered with the module's own three passes (scripts/tiltshift.mjs FRAG_BLUR / FRAG_MIX,
// filter.mjs VS) in chrome-headless-shell (GPU, ANGLE D3D11) over a real map and its depth, like dev/tiltshift-preview.mjs.
//
// Deterministic: every frame is rendered at a fixed time step (1 / FPS s), never from the wall clock, so a clip has exactly
// FPS frames per second, none dropped or doubled. The per-frame state is a twin of tiltshift.mjs update() / frame(): the
// look's numbers eased over TRANS_MS (tiltshift-core mixParams), the focus point and the focal height following with light.mjs
// follow() (the target eased across a hand-over: tiltshift-core handoverTarget) and RACK_TAU (read from tiltshift.mjs). Camera pans and the cursor / token
// paths are eased (no instant starts or stops).
//
// Output: <OUT>/motion-<clip>.webm (1280 x 720, 30 fps; OUT = dev/shots/tiltshift, or TM_OUT), stills of every 15th frame and of
// every hand-over in <OUT>/frames/<clip>/, and <OUT>/frames/<clip>/trace.json: per frame the state (focus, focal height, band, sigma,
// ...) and the mean luma difference to the previous frame (for spotting jumps); the summary line adds the largest per-frame step of
// the focus point, the sharp zone and the blur. The vignette is drawn as tiltshift.mjs VIG_FRAG does (a multiply over the picture).
// Needs ffmpeg on PATH.
// Clips (default: all): miniature gentle cursor token cinematic switch zoom-<old preset> (the five old presets, as before);
// source-camera source-mouse source-token (each source at the default strength), sources (Camera -> Mouse -> Token -> Camera at the
// default strength), strengths (Gentle -> Medium -> Strong -> Cinematic -> Gentle, the source kept: Camera, then Mouse), both (source
// and strength changed together). zoom-<id>: max zoom (3 grid rows over the screen) -> the overview -> back, the look following the
// zoom (tiltshift-core ZOOM_CURVES; GRID map px a square).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";
import { VS } from "../scripts/filter.mjs";
import { FRAG_BLUR, FRAG_MIX } from "../scripts/tiltshift.mjs";
import { follow } from "../scripts/light.mjs";
import * as core from "../scripts/tiltshift-core.mjs";
const { SOURCES, LEGACY, TILT_STRENGTH_DEFAULT, paramsOf, neutralOf, mixParams, sigmaMax, axisOf, handoverTarget, DEPTH_SHARE, QUALITY, TRANS_MS, ZOOM_TAU, ZOOM_ROWS, zoomRows, zoomScale } = core;
/** A clip's look: an old preset id or "source.strength" -> {source, strength}; null = off. */
const lookOf = (id) => (id ? LEGACY[id] ?? (([source, strength]) => ({ source, strength }))(id.split(".")) : null);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const W0 = path.resolve(HERE, "../../../worlds/invincible/maps");
// (TM_MAP / TM_DEP: another map and its depth, e.g. a large one for the zoom clips: dev/proto/warehouse_src.png + warehouse_depth16.png)
const MAP = process.env.TM_MAP ? path.resolve(process.env.TM_MAP) : path.join(W0, "industrial-yard.webp");
const DEP = process.env.TM_DEP ? path.resolve(process.env.TM_DEP) : path.join(W0, "industrial-yard_depth.webp");
const OUT = process.env.TM_OUT ? path.resolve(process.env.TM_OUT) : path.join(HERE, "shots", "tiltshift");
const W = 1280, H = 720, FPS = 30, DT = 1 / FPS, ZOOM = 2.4, BATCH = 15, STILL_EVERY = 15;
// map px a grid square (for the zoom: grid rows over the screen height, tiltshift-core zoomRows): ZOOM 2.4 = 12 rows, play
const GRID = Number(process.env.TM_GRID) || H / (ZOOM * ZOOM_ROWS[2]);   // (TM_GRID: another map's own grid)

// the two private constants of tiltshift.mjs (not exported: read from its source so the clips follow any change)
const TS_SRC = fs.readFileSync(path.join(HERE, "../scripts/tiltshift.mjs"), "utf8");
const constOf = (n) => { const m = TS_SRC.match(new RegExp(`const ${n} = ([0-9.]+);`)); if (!m) throw new Error(`${n} not found in tiltshift.mjs`); return Number(m[1]); };
const RACK_TAU = constOf("RACK_TAU"), DILATE = constOf("DILATE");
// the Polish names (lang/pl.json): "Źródło · Siła"
const PL = JSON.parse(fs.readFileSync(path.join(HERE, "../lang/pl.json"), "utf8"));
const nameOf = (id) => { const l = lookOf(id); return l ? `${PL[`MMPX.Tilt.Source.${l.source}`]} · ${PL[`MMPX.Tilt.Strength.${l.strength}`]}` : PL["MMPX.Tilt.Source.off"]; };
const dataUrl = (f) => `data:image/${path.extname(f).slice(1)};base64,${fs.readFileSync(f).toString("base64")}`;

// ------------------------------------------------------------------ the page: GL set-up once, then render(frames) -> jpegs

const PAGE_INIT = async (VS, FB, FM, mapUrl, depUrl, W, H, quality) => {
  const img = async (u) => createImageBitmap(await (await fetch(u)).blob());
  const map = await img(mapUrl), dep = await img(depUrl);
  const dc = new OffscreenCanvas(dep.width, dep.height), dx = dc.getContext("2d"); dx.drawImage(dep, 0, 0);
  const dd = dx.getImageData(0, 0, dep.width, dep.height).data, D = new Uint8Array(dep.width * dep.height), hist = new Array(256).fill(0);
  for (let i = 0; i < D.length; i++) { D[i] = dd[i * 4]; hist[D[i]]++; }
  const ground = hist.indexOf(Math.max(...hist)) / 255;
  const cv = new OffscreenCanvas(W, H), gl = cv.getContext("webgl2", { antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true });
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const prog = (fs) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
  const PB = prog(FB), PM = prog(FM);
  const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
  const tex = (w, h, ifmt, fmt, data) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, data); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
  const fbo = (t) => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return f; };
  const input = tex(W, H, gl.RGBA8, gl.RGBA, null), depth = tex(dep.width, dep.height, gl.R8, gl.RED, D);
  const q = quality, bw = Math.round(W * q.scale), bh = Math.round(H * q.scale);
  const t1 = tex(bw, bh, gl.RGBA8, gl.RGBA, null), t2 = tex(bw, bh, gl.RGBA8, gl.RGBA, null), f1 = fbo(t1), f2 = fbo(t2);
  const common = (p) => {
    gl.useProgram(p);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad); const al = gl.getAttribLocation(p, "aVertexPosition"); gl.enableVertexAttribArray(al); gl.vertexAttribPointer(al, 2, gl.FLOAT, false, 0, 0);
    const U = (n) => gl.getUniformLocation(p, n);
    gl.uniformMatrix3fv(U("projectionMatrix"), false, [2 / W, 0, 0, 0, -2 / H, 0, -1, 1, 1]);
    gl.uniform4f(U("inputSize"), W, H, 1 / W, 1 / H); gl.uniform4f(U("outputFrame"), 0, 0, W, H);
    gl.uniformMatrix3fv(U("otherMatrix"), false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    return U;
  };
  // the picture as drawn (map + token: both in canvas.primary, so both go through the filter) and the result + UI on top
  const sc = new OffscreenCanvas(W, H), sx = sc.getContext("2d"); sx.imageSmoothingQuality = "high";
  const oc = new OffscreenCanvas(W, H), ox = oc.getContext("2d");
  const dcv = new OffscreenCanvas(320, 180), dcx = dcv.getContext("2d", { willReadFrequently: true });
  let prevL = null;
  const lumaDiff = () => {
    dcx.drawImage(oc, 0, 0, 320, 180);
    const d = dcx.getImageData(0, 0, 320, 180).data, L = new Float32Array(320 * 180);
    for (let i = 0; i < L.length; i++) L[i] = 0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2];
    let s = 0; if (prevL) for (let i = 0; i < L.length; i++) s += Math.abs(L[i] - prevL[i]);
    const r = prevL ? s / L.length : 0; prevL = L; return r;
  };
  const pointer = (x, y) => {   // a plain arrow pointer, tip at (x, y)
    ox.save(); ox.translate(Math.round(x) + 0.5, Math.round(y) + 0.5); ox.beginPath();
    ox.moveTo(0, 0); ox.lineTo(0, 21); ox.lineTo(5, 16); ox.lineTo(9, 25); ox.lineTo(12, 23.5); ox.lineTo(8, 15); ox.lineTo(15, 15); ox.closePath();
    ox.fillStyle = "#fff"; ox.strokeStyle = "#000"; ox.lineWidth = 1.5; ox.fill(); ox.stroke(); ox.restore();
  };
  const label = (text, sub) => {
    ox.save(); ox.font = "600 26px 'Segoe UI', sans-serif"; const w = ox.measureText(text).width;
    ox.font = "400 15px 'Segoe UI', sans-serif"; const w2 = ox.measureText(sub).width;
    ox.fillStyle = "rgba(10,12,16,0.62)"; ox.beginPath(); ox.roundRect(20, H - 86, Math.max(w, w2) + 32, 66, 8); ox.fill();
    ox.fillStyle = "rgba(255,255,255,0.7)"; ox.fillText(sub, 36, H - 62);
    ox.font = "600 26px 'Segoe UI', sans-serif"; ox.fillStyle = "#fff"; ox.fillText(text, 36, H - 32); ox.restore();
  };
  const render = async (c) => {
    // the input: the map at this view (fractional source rect: sub-pixel pans), the token disc on it
    const vw = W / c.zoom, vh = H / c.zoom;
    sx.fillStyle = "#111"; sx.fillRect(0, 0, W, H);
    sx.drawImage(map, c.vx, c.vy, vw, vh, 0, 0, W, H);
    if (c.token) {
      const x = (c.token.x - c.vx) * c.zoom, y = (c.token.y - c.vy) * c.zoom, r = c.token.r * c.zoom;
      sx.save(); sx.shadowColor = "rgba(0,0,0,0.55)"; sx.shadowBlur = 10; sx.shadowOffsetY = 3;
      sx.beginPath(); sx.arc(x, y, r, 0, Math.PI * 2); sx.fillStyle = "#c8323c"; sx.fill(); sx.restore();
      sx.beginPath(); sx.arc(x, y, r - 2, 0, Math.PI * 2); sx.lineWidth = 4; sx.strokeStyle = "#f2e6c8"; sx.stroke();
      sx.beginPath(); sx.arc(x, y, r * 0.35, 0, Math.PI * 2); sx.fillStyle = "#f2e6c8"; sx.fill();
    }
    gl.bindTexture(gl.TEXTURE_2D, input); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, sc);
    if (!c.on) { ox.drawImage(sc, 0, 0); }
    else {
      let U = common(PB);
      const bind = (unit, t, name) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(U(name), unit); };
      bind(1, depth, "uDepth");
      gl.uniformMatrix3fv(U("uS2M"), false, [1 / (c.zoom * map.width), 0, 0, 0, 1 / (c.zoom * map.height), 0, c.vx / map.width, c.vy / map.height, 1]);
      gl.uniform1f(U("uLo"), 0); gl.uniform1f(U("uGround"), ground); gl.uniform1f(U("uKZ"), 0); gl.uniform1f(U("uCap"), 0);
      gl.uniform2f(U("uLeanC"), W / 2, H / 2); gl.uniform1f(U("uDil"), c.dil);
      gl.uniform2f(U("uFocus"), c.fx, c.fy); gl.uniform2f(U("uAxis"), c.ax, c.ay); gl.uniform1f(U("uBandPx"), c.band); gl.uniform1f(U("uRampPx"), c.ramp);
      gl.uniform1f(U("uSpot"), c.spot); gl.uniform1f(U("uAspect"), c.aspect); gl.uniform1f(U("uDepthK"), c.depthK); gl.uniform1f(U("uFocusH"), c.fh);
      gl.uniform1f(U("uTaps"), q.taps); gl.uniform1f(U("uBokeh"), c.bokeh); gl.uniform4f(U("uClampUv"), 0.5 / W, 0.5 / H, 1 - 0.5 / W, 1 - 0.5 / H); gl.uniform2f(U("uTc"), 1, 1);
      bind(0, input, "uSampler"); gl.bindFramebuffer(gl.FRAMEBUFFER, f1); gl.viewport(0, 0, bw, bh); gl.disable(gl.BLEND);
      gl.uniform1f(U("uFirst"), 1); gl.uniform2f(U("uPx"), 1 / W, 0); gl.uniform1f(U("uSigma"), c.sigma * c.aniso); gl.drawArrays(gl.TRIANGLES, 0, 6);
      bind(0, t1, "uSampler"); gl.bindFramebuffer(gl.FRAMEBUFFER, f2);
      gl.uniform1f(U("uFirst"), 0); gl.uniform2f(U("uPx"), 0, 1 / H); gl.uniform1f(U("uSigma"), c.sigma / c.aniso);
      gl.uniform4f(U("uClampUv"), 0.5 / bw, 0.5 / bh, 1 - 0.5 / bw, 1 - 0.5 / bh); gl.drawArrays(gl.TRIANGLES, 0, 6);
      U = common(PM);
      bind(0, input, "uSampler"); bind(2, t2, "uBlur");
      gl.uniform2f(U("uBlurTc"), 1, 1); gl.uniform4f(U("uBlurClamp"), 0.5 / bw, 0.5 / bh, 1 - 0.5 / bw, 1 - 0.5 / bh); gl.uniform2f(U("uBlurTexel"), 0.5 / bw, 0.5 / bh);
      gl.uniform1f(U("uSigma"), c.sigma); gl.uniform1f(U("uTexelPx"), 1 / q.scale);
      gl.uniform1f(U("uSat"), c.sat); gl.uniform1f(U("uCon"), c.con);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.drawArrays(gl.TRIANGLES, 0, 6);
      ox.drawImage(cv, 0, 0);
    }
    // the vignette (tiltshift.mjs VIG_FRAG): 1 - vig x smoothstep(0.35, 1, r / half diagonal), multiplied over the whole picture
    if (c.on && c.vig > 1e-4) {
      const dg = Math.hypot(W, H) / 2, g = ox.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, dg);
      for (let i = 0; i <= 24; i++) {
        const x = i / 24, u = Math.max(0, Math.min(1, (x - 0.35) / 0.65)), v = Math.round(255 * (1 - c.vig * u * u * (3 - 2 * u)));
        g.addColorStop(x, `rgb(${v},${v},${v})`);
      }
      ox.save(); ox.globalCompositeOperation = "multiply"; ox.fillStyle = g; ox.fillRect(0, 0, W, H); ox.restore();
    }
    if (c.cursor) pointer(c.cursor.x, c.cursor.y);
    if (c.label) label(c.label, c.sub ?? "");
    const diff = lumaDiff();
    const u8 = new Uint8Array(await (await oc.convertToBlob({ type: "image/jpeg", quality: 0.95 })).arrayBuffer());
    let bin = ""; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return { jpg: btoa(bin), diff };
  };
  globalThis.__tilt = {
    reset: () => { prevL = null; },
    render: async (frames) => { const r = []; for (const c of frames) r.push(await render(c)); return r; }
  };
  // the depth's bytes for the node side's height lookups (focal height under the cursor / token)
  let bin = ""; for (let i = 0; i < D.length; i += 0x8000) bin += String.fromCharCode(...D.subarray(i, i + 0x8000));
  return { ground, mapW: map.width, mapH: map.height, depW: dep.width, depH: dep.height, depth: btoa(bin) };
};

// ------------------------------------------------------------------ the module's per-frame state (twin of tiltshift.mjs)

/**
 * tiltshift.mjs update() + frame() at a fixed step: setPreset(id: old preset | "source.strength" | null) at time `now` (ms), step(now, target) once per frame. target(kind) ->
 * {x, y, h} in screen px / depth units (h null = the ground). Returns the shader inputs, or {on: false} while detached.
 */
function makeTilt(ground) {
  const st = { id: null, source: null, cur: null, from: null, to: null, t0: 0, off: false, kind: "centre", fromKind: "centre", focus: null, fh: null, lastT: 0, attached: false, zl: null, zs: {} };
  return {
    st,
    setPreset(id, now) {
      if (id === st.id) return;
      const look = lookOf(id), to = look ? paramsOf(look.source, look.strength) : null;
      const shown = st.cur ? { ...st.cur } : to ? neutralOf(to) : null;
      st.id = id;
      if (to) st.source = look.source;
      st.fromKind = st.attached ? st.kind : ((to ? SOURCES[look.source].follow : null) ?? "centre");
      if (!to) {
        if (!st.attached) { st.cur = null; return; }
        st.from = shown; st.to = neutralOf(shown); st.t0 = now; st.off = true;
        return;
      }
      st.from = shown; st.to = to; st.t0 = now; st.off = false;
      st.attached = true;
    },
    step(now, targetOf, zoom = ZOOM) {
      if (!st.attached) return { on: false };
      const dt = st.lastT ? Math.min(0.25, (now - st.lastT) / 1000) : 0;
      st.lastT = now;
      const t = (now - st.t0) / TRANS_MS;
      st.cur = mixParams(st.from, st.to, t, st.cur ?? {});
      if (t >= 1 && st.off) { st.attached = false; st.cur = null; st.off = false; return { on: false }; }
      const c = st.cur;
      const kind = (st.off ? null : SOURCES[st.source]?.follow) ?? "centre";
      st.kind = kind;
      let tg = targetOf(kind);
      if (t < 1 && st.fromKind !== kind) tg = handoverTarget(targetOf(st.fromKind), tg, t, ground);
      const tau = c.tau;
      st.focus = st.focus ? follow(st.focus, tg, dt, tau) : { x: tg.x, y: tg.y };
      const fhTarget = ground + (tg.h !== null && Number.isFinite(tg.h) ? (tg.h - ground) * c.fh : 0);
      st.fh = st.fh === null ? fhTarget : follow({ x: st.fh, y: 0 }, { x: fhTarget, y: 0 }, dt, RACK_TAU).x;
      // the zoom (tiltshift.mjs frame(): rows followed over ZOOM_TAU; the GM's switch is always on here)
      const lr = Math.log(zoomRows(zoom, GRID, H));
      st.zl = st.zl === null ? lr : follow({ x: st.zl, y: 0 }, { x: lr, y: 0 }, dt, ZOOM_TAU).x;
      const zs = zoomScale(c, st.zl, 1, st.zs);
      const sigma = sigmaMax(c, H) * zs.blur, ax = axisOf(c.angle);
      return {
        on: true, fx: st.focus.x, fy: st.focus.y, ax: ax.x, ay: ax.y, band: c.band * zs.band * H, ramp: c.ramp * zs.ramp * H, spot: c.spot, aspect: c.aspect, rows: Math.exp(st.zl),
        depthK: c.depth * DEPTH_SHARE * H, fh: st.fh, dil: DILATE * sigma, sigma, aniso: Math.max(0.25, c.aniso), bokeh: Math.max(0, c.bokeh),
        sat: c.sat, con: c.con, vig: c.vig, tau, fhTarget, kind
      };
    }
  };
}

// ------------------------------------------------------------------ eased motion helpers (the clips' own: camera, cursor, token)

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const inOut = (x) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(x));                 // sine in-out: no instant start or stop
const lerp = (a, b, t) => a + (b - a) * t;
/** Eased moves between waypoints with dwells: pts [{x, y}], move s per leg, dwell s on each point; bow = sideways bulge (share of the leg). */
function legsPath(pts, move, dwell, bow = 0.12, lead = dwell) {
  return (tSec) => {
    let t = tSec - lead;
    if (t <= 0) return { ...pts[0] };
    for (let i = 0; i < pts.length - 1; i++) {
      if (t < move) {
        const a = pts[i], b = pts[i + 1], e = inOut(t / move), dx = b.x - a.x, dy = b.y - a.y, s = Math.sin(Math.PI * e) * bow * (i % 2 ? -1 : 1);
        return { x: lerp(a.x, b.x, e) - dy * s, y: lerp(a.y, b.y, e) + dx * s };
      }
      t -= move;
      if (t < dwell) return { ...pts[i + 1] };
      t -= dwell;
    }
    return { ...pts[pts.length - 1] };
  };
}
/** A token's walk: constant speed along a polyline, eased in at the start and out at the end (arc-length parameter). */
function walkPath(pts, t0, t1) {
  const L = [0]; for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = L[L.length - 1];
  // speed profile: ramps of `r` share at both ends (sine), flat between; s(u) = distance share
  const r = 0.18, area = 1 - r;   // integral of the profile over [0, 1] with sine ramps of width r: 1 - r
  const prof = (u) => {
    if (u <= r) return (u - (r / Math.PI) * Math.sin(Math.PI * u / r)) / 2;
    if (u >= 1 - r) return area - prof(1 - u);
    return r / 2 + (u - r);
  };
  return (tSec) => {
    const u = clamp01((tSec - t0) / (t1 - t0)), d = prof(u) / area * total;
    let i = 1; while (i < L.length - 1 && L[i] < d) i++;
    const k = (d - L[i - 1]) / Math.max(1e-9, L[i] - L[i - 1]);
    // (a soft corner: blend towards a Catmull-Rom spline through the points)
    const p0 = pts[Math.max(0, i - 2)], p1 = pts[i - 1], p2 = pts[i], p3 = pts[Math.min(pts.length - 1, i + 1)];
    const cr = (a, b, c, e, t) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - e) * t * t + (-a + 3 * b - 3 * c + e) * t * t * t);
    return { x: cr(p0.x, p1.x, p2.x, p3.x, k), y: cr(p0.y, p1.y, p2.y, p3.y, k) };
  };
}

// ------------------------------------------------------------------ the clips

/** A clip: seconds, view(t) -> {vx, vy}, schedule [[t s (< 0: before the first frame), presetId|null]], cursor(t) / token(t) in MAP px (or null). */
function clips(info) {
  const vxMax = info.mapW - W / ZOOM, vyMax = info.mapH - H / ZOOM;
  const pan = (secs, a, b) => (t) => { const e = inOut(t / secs); return { vx: lerp(a.vx, b.vx, e), vy: lerp(a.vy, b.vy, e) }; };
  const fixed = (vx, vy) => () => ({ vx, vy });
  const C = {};
  C.miniature = { secs: 9, view: pan(9, { vx: 6, vy: 20 }, { vx: 22, vy: Math.min(vyMax, 640) }), schedule: [[-1, "miniature"]], sub: "Tilt-shift: przesuwanie kamery" };
  C.gentle = { secs: 8, view: pan(8, { vx: 24, vy: 660 }, { vx: 4, vy: 160 }), schedule: [[-1, "gentle"]], sub: "Tilt-shift: przesuwanie kamery" };
  C.cinematic = { secs: 9, view: pan(9, { vx: 0, vy: 80 }, { vx: vxMax, vy: 600 }), schedule: [[-1, "cinematic"]], sub: "Tilt-shift: przesuwanie kamery" };
  // the cursor: ground -> roof -> ground -> crates -> ground -> container -> road (map px), dwelling on each
  const cur = legsPath([{ x: 290, y: 205 }, { x: 150, y: 215 }, { x: 265, y: 330 }, { x: 395, y: 298 }, { x: 330, y: 230 }, { x: 105, y: 322 }, { x: 300, y: 405 }], 0.9, 0.55, 0.12, 0.5);
  C.cursor = { secs: 10, view: fixed(14, 150), schedule: [[-1, "cursor"]], cursor: cur, sub: "Tilt-shift: ostrość za kursorem" };
  // the token: a walk on the yard's ground
  const tok = walkPath([{ x: 240, y: 520 }, { x: 285, y: 580 }, { x: 320, y: 640 }, { x: 292, y: 700 }, { x: 222, y: 712 }, { x: 178, y: 672 }, { x: 186, y: 600 }], 0.6, 9.2);
  C.token = { secs: 10, view: fixed(14, 470), schedule: [[-1, "token"]], token: tok, sub: "Tilt-shift: ostrość za tokenem" };
  // the hand-over: off -> every preset -> off; the cursor and the token move all the time (slowly), the camera stays
  const ids = ["miniature", "gentle", "cursor", "token", "cinematic"], hold = 1.6, first = 0.8;
  const sched = [[0, null], ...ids.map((id, i) => [first + i * hold, id]), [first + ids.length * hold, null]];
  const curS = legsPath([{ x: 210, y: 250 }, { x: 150, y: 205 }, { x: 300, y: 320 }, { x: 395, y: 300 }, { x: 260, y: 380 }, { x: 120, y: 330 }, { x: 300, y: 230 }], 1.1, 0.45, 0.12, 0.3);
  const tokS = walkPath([{ x: 330, y: 215 }, { x: 305, y: 260 }, { x: 275, y: 310 }, { x: 255, y: 360 }, { x: 240, y: 395 }], 0.2, 10.4);
  C.switch = { secs: first + ids.length * hold + 1.4, view: fixed(14, 150), schedule: sched, cursor: curS, token: tokS, sub: "Tilt-shift: zmiana presetu (700 ms)" };
  // the zoom (tiltshift-core ZOOM_CURVES): every preset, a slow zoom from Foundry's max zoom (3 rows) out to the overview (the whole
  // map, at most 40 rows) and back, centred on the map's middle; the cursor / token sit there (the token walks a little)
  const zClose = H / (ZOOM_ROWS[0] * GRID), zFar = Math.max(H / (40 * GRID), W / info.mapW, H / info.mapH);
  const mc = { x: info.mapW * 0.5, y: info.mapH * 0.5 }, zHold = 1, zLeg = 5;
  const zoomAt = (t) => {   // log-linear between the ends, sine in-out: a steady feel of distance
    const u = t < zHold ? 0 : t < zHold + zLeg ? inOut((t - zHold) / zLeg) : t < 2 * zHold + zLeg ? 1 : 1 - inOut((t - 2 * zHold - zLeg) / zLeg);
    return Math.exp(lerp(Math.log(zClose), Math.log(zFar), u));
  };
  const zView = (t) => { const z = zoomAt(t), vw = W / z, vh = H / z;
    return { zoom: z, vx: Math.max(0, Math.min(info.mapW - vw, mc.x - vw / 2)), vy: Math.max(0, Math.min(info.mapH - vh, mc.y - vh / 2)) }; };
  const zSecs = 3 * zHold + 2 * zLeg;
  const zSub = (u) => `Tilt-shift: przybliżenie, ${u.rows?.toFixed(1) ?? "-"} rzędów siatki`;
  for (const id of ["miniature", "gentle", "cursor", "token", "cinematic"]) {
    C[`zoom-${id}`] = { secs: zSecs, view: zView, schedule: [[-1, id]], subOf: zSub,
      cursor: id === "cursor" ? () => ({ x: mc.x + GRID * 0.6, y: mc.y - GRID * 0.4 }) : null,
      token: id === "token" ? walkPath([{ x: mc.x - GRID, y: mc.y }, { x: mc.x + GRID, y: mc.y + GRID * 0.5 }], 1, zSecs - 1) : null };
  }
  // the two choices apart (owner 2026-12-06): each source at the default strength; source switching; strength switching; both at once
  const D = TILT_STRENGTH_DEFAULT, L = (src, str = D) => `${src}.${str}`;
  C["source-camera"] = { secs: 8, view: pan(8, { vx: 24, vy: 660 }, { vx: 4, vy: 160 }), schedule: [[-1, L("camera")]], sub: "Źródło Kamera: przesuwanie kamery" };
  C["source-mouse"] = { secs: 10, view: fixed(14, 150), schedule: [[-1, L("mouse")]], cursor: cur, sub: "Źródło Mysz: ostrość za kursorem" };
  C["source-token"] = { secs: 10, view: fixed(14, 470), schedule: [[-1, L("token")]], token: tok, sub: "Źródło Token: ostrość za tokenem" };
  // the cursor and the token both move all the time, slowly, the camera stays; each choice held 2 s (the 0.7 s hand-over, then 1.3 s still)
  const step = 2.0, lead = 0.8, both = (ids) => [[-1, ids[0]], ...ids.slice(1).map((id, i) => [lead + i * step, id])];
  const curB = legsPath([{ x: 210, y: 250 }, { x: 150, y: 205 }, { x: 300, y: 320 }, { x: 395, y: 300 }, { x: 260, y: 380 }, { x: 120, y: 330 }, { x: 300, y: 230 }, { x: 200, y: 280 }], 1.3, 0.5, 0.12, 0.3);
  const tokB = walkPath([{ x: 330, y: 215 }, { x: 305, y: 260 }, { x: 275, y: 310 }, { x: 255, y: 360 }, { x: 240, y: 395 }, { x: 215, y: 360 }], 0.2, 12.5);
  const srcIds = [L("camera"), L("mouse"), L("token"), L("camera"), L("token"), L("mouse"), L("camera")];
  C.sources = { secs: lead + (srcIds.length - 1) * step + 1.2, view: fixed(14, 150), schedule: both(srcIds), cursor: curB, token: tokB, sub: "Zmiana źródła (siła Łagodna, 700 ms)" };
  const strIds = ["gentle", "medium", "strong", "cinematic", "gentle"];
  const strSched = [...strIds.map((x) => L("camera", x)), ...strIds.slice(1).map((x) => L("mouse", x))];
  C.strengths = { secs: lead + (strSched.length - 1) * step + 1.2, view: fixed(14, 150), schedule: both(strSched), cursor: curB, token: tokB, sub: "Zmiana siły (źródło: Kamera, potem Mysz; 700 ms)" };
  const bothIds = [L("camera", "gentle"), L("mouse", "strong"), L("token", "cinematic"), L("camera", "medium"), L("token", "gentle"), L("mouse", "cinematic"), L("camera", "gentle")];
  C.both = { secs: lead + (bothIds.length - 1) * step + 1.2, view: fixed(14, 150), schedule: [[0, null], ...both(bothIds).map(([t, id], i) => [i ? t : 0.4, id]), [lead + (bothIds.length - 1) * step + 0.3, null]],
    cursor: curB, token: tokB, sub: "Źródło i siła naraz, włącz / wyłącz (700 ms)" };
  return C;
}

// ------------------------------------------------------------------ run

const want = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const { b, port } = await startHeadless({ kind: "mmpx-tilt-motion", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "about:blank"] });
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  const ev = async (expr, ms = 600000) => {
    const r = await s.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, undefined, ms);
    const v = r.result?.result?.value;
    if (v === undefined) throw new Error(r.result?.exceptionDetails?.exception?.description ?? JSON.stringify(r.result).slice(0, 500));
    return v;
  };
  const args = [VS, FRAG_BLUR, FRAG_MIX, dataUrl(MAP), dataUrl(DEP), W, H, QUALITY.full].map((x) => JSON.stringify(x)).join(", ");
  const info = await ev(`(${PAGE_INIT.toString()})(${args})`, 120000);
  const D = Buffer.from(info.depth, "base64");
  // height (depth units, lo = 0) at map px (bilinear, like the depth texture)
  const heightAt = (mx, my) => {
    const u = Math.max(0, Math.min(info.depW - 1, mx / info.mapW * info.depW - 0.5)), v = Math.max(0, Math.min(info.depH - 1, my / info.mapH * info.depH - 0.5));
    const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(info.depW - 1, x0 + 1), y1 = Math.min(info.depH - 1, y0 + 1), fx = u - x0, fy = v - y0;
    const g = (x, y) => D[y * info.depW + x] / 255;
    return lerp(lerp(g(x0, y0), g(x1, y0), fx), lerp(g(x0, y1), g(x1, y1), fx), fy);
  };
  console.log(`ground ${info.ground.toFixed(3)}, map ${info.mapW}x${info.mapH}, depth ${info.depW}x${info.depH}, RACK_TAU ${RACK_TAU}, DILATE ${DILATE}`);
  const all = clips(info);
  for (const [name, clip] of Object.entries(all)) {
    if (want.length && !want.includes(name)) continue;
    const dir = path.join(OUT, "frames", name); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    const file = path.join(OUT, `motion-${name}.webm`);
    const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
      "-vf", "scale=in_range=pc:out_range=tv,format=yuv420p", "-color_range", "tv", "-colorspace", "smpte170m", "-c:v", "libvpx-vp9", "-crf", "26", "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "2", "-r", String(FPS), file],
      { stdio: ["pipe", "inherit", "inherit"] });
    const ffDone = new Promise((res, rej) => ff.on("close", (c) => (c === 0 ? res() : rej(new Error(`ffmpeg ${c}`)))));
    await ev("__tilt.reset(), 1");
    const tilt = makeTilt(info.ground), n = Math.round(clip.secs * FPS), trace = [], switches = new Set();
    let si = 0, batch = [];
    const flush = async () => {
      if (!batch.length) return;
      const out = await ev(`__tilt.render(${JSON.stringify(batch.map((x) => x.c))})`);
      for (let k = 0; k < out.length; k++) {
        const i = batch[k].i, buf = Buffer.from(out[k].jpg, "base64");
        if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));
        trace[i].diff = out[k].diff;
        if (i % STILL_EVERY === 0 || switches.has(i)) fs.writeFileSync(path.join(dir, `f${String(i).padStart(4, "0")}.jpg`), buf);
      }
      batch = [];
    };
    for (let i = 0; i < n; i++) {
      const tSec = i * DT, now = i * 1000 / FPS;
      while (si < clip.schedule.length && clip.schedule[si][0] <= tSec + 1e-9) {
        tilt.setPreset(clip.schedule[si][1], clip.schedule[si][0] * 1000);   // (a preset clip: switched on 1 s before its first frame, so it starts fully on)
        // stills through every hand-over: its start, 1/4, 1/2, 3/4, end
        if (clip.schedule[si][0] > 0) for (const f of [0, 0.25, 0.5, 0.75, 1]) switches.add(i + Math.round(f * TRANS_MS / 1000 * FPS));
        si++;
      }
      const view = clip.view(tSec), zoom = view.zoom ?? ZOOM, toScr = (p) => ({ x: (p.x - view.vx) * zoom, y: (p.y - view.vy) * zoom });
      const curM = clip.cursor ? clip.cursor(tSec) : null, tokM = clip.token ? clip.token(tSec) : null;
      const targetOf = (kind) => {
        if (kind === "cursor" && curM) return { ...toScr(curM), h: heightAt(curM.x, curM.y) };
        if (kind === "token" && tokM) return { ...toScr(tokM), h: heightAt(tokM.x, tokM.y) };
        return { x: W / 2, y: H / 2, h: null };
      };
      const u = tilt.step(now, targetOf, zoom);
      const c = { ...u, vx: view.vx, vy: view.vy, zoom, cursor: curM ? toScr(curM) : null, token: tokM ? { ...tokM, r: 11 } : null,
        label: nameOf(tilt.st.id), sub: clip.subOf ? clip.subOf(u) : clip.sub };
      trace.push({ i, t: +tSec.toFixed(4), id: tilt.st.id, on: u.on, vig: u.vig, fx: u.fx, fy: u.fy, fh: u.fh, fhT: u.fhTarget, band: u.band, ramp: u.ramp, sigma: u.sigma, rows: u.rows, zoom, spot: u.spot, tau: u.tau,
        vx: view.vx, vy: view.vy, cx: c.cursor?.x, cy: c.cursor?.y });
      batch.push({ i, c });
      if (batch.length >= BATCH) await flush();
    }
    await flush();
    ff.stdin.end();
    await ffDone;
    fs.writeFileSync(path.join(dir, "trace.json"), JSON.stringify(trace));
    // jumps: a frame whose luma change is far above its neighbours' (median of +-5 frames)
    const d = trace.map((x) => x.diff), jumps = [];
    for (let i = 2; i < d.length; i++) {
      const nb = d.slice(Math.max(1, i - 5), i).concat(d.slice(i + 1, i + 6)).sort((a, z) => a - z), med = nb[nb.length >> 1] ?? 0;
      if (d[i] > Math.max(1.0, 2.5 * med)) jumps.push(`${i}: ${d[i].toFixed(2)} (neighbours ${med.toFixed(2)})`);
    }
    const mx = Math.max(...d.slice(1));
    // the largest per-frame step of the focus point (px), the sharp zone (px) and the blur (sigma px), and of the vignette, while on
    const stepOf = (k) => Math.max(0, ...trace.slice(1).map((x, j) => (x.on && trace[j].on && Number.isFinite(x[k]) && Number.isFinite(trace[j][k]) ? Math.abs(x[k] - trace[j][k]) : 0)));
    const fStep = Math.max(0, ...trace.slice(1).map((x, j) => (x.on && trace[j].on ? Math.hypot(x.fx - trace[j].fx, x.fy - trace[j].fy) : 0)));
    console.log(`${name} steps per frame: focus ${fStep.toFixed(1)} px, band ${stepOf("band").toFixed(1)} px, sigma ${stepOf("sigma").toFixed(2)} px, vignette ${stepOf("vig").toFixed(3)}`);
    console.log(`${name}: ${n} frames -> ${path.relative(HERE, file)} (${(fs.statSync(file).size / 1e6).toFixed(2)} MB); luma diff mean ${(d.slice(1).reduce((a, z) => a + z, 0) / (n - 1)).toFixed(2)} max ${mx.toFixed(2)}; jumps: ${jumps.length ? jumps.join(", ") : "none"}`);
  }
  s.close();
} finally { await closeBrowser(b, { port }); }
