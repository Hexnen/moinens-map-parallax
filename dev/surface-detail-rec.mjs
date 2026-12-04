// Surface texture (dev/surface-detail.md): cost and clips on a lane GM page.
//   const R = await import("/modules/moinens-map-parallax/dev/surface-detail-rec.mjs")
// `await R.mode("off" | "light")`: off = no surface texture; light = the texture in the cursor light; waits until the view is live
//   again and faded in.
// `await R.cost({n})`: GPU time of the map's filter pass (its own timer query, the batch flushed around it) and of the whole frame,
//   medians over n stepped frames, the light parked at `light` (screen px) and the camera still.
// `await R.rec(name, {ms, path})`: a webm of a camera pan + a moving cursor light, frames stepped (fixed dt), uploaded to the lane's
//   Data/mm-rec. `path(t)` (t 0..1) -> {x, y, scale, lx, ly} (scene px of the view centre, zoom, light in screen px).
// `await R.setDPR(r)`: the renderer at device pixel ratio r.
const MOD = "moinens-map-parallax";
const FP = () => foundry.applications.apps.FilePicker.implementation;
// (timers, not a MessageChannel per tick: that spin made enough garbage for major GCs inside measured windows)
const wait = async (ms) => { const end = performance.now() + ms; while (performance.now() < end) await new Promise((r) => setTimeout(r, Math.min(16, Math.max(1, end - performance.now())))); };
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const r3 = (x) => Math.round(x * 1000) / 1000;
const api = () => game.modules.get(MOD).api;

export async function setDPR(r) {
  Object.defineProperty(window, "devicePixelRatio", { get: () => r, configurable: true });
  const R = canvas.app.renderer;
  R.resolution = r; R.resize(innerWidth, innerHeight); window.dispatchEvent(new Event("resize"));
  await wait(800);
  return { dpr: R.resolution, css: [R.screen.width, R.screen.height], backing: [R.view.width, R.view.height] };
}

/** The pointer (and so the cursor light) at screen px (x, y) of the board. */
export function pointer(x, y) {
  const b = canvas.app.view.getBoundingClientRect();
  window.dispatchEvent(new PointerEvent("pointermove", { clientX: b.left + x, clientY: b.top + y, bubbles: true }));
}

/** Wait until the view is live and faded in (at most `ms`). */
export async function live(ms = 30000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    const s = api().status();
    if (s.phase === "live" && s.fade >= 1 && s.attached) return s;
    await wait(100);
  }
  return api().status();
}

export async function mode(m, { strength = null } = {}) {
  await game.settings.set(MOD, "detail", m !== "off");
  if (strength !== null) await game.settings.set(MOD, "detailStrength", strength);
  api().refresh();
  await wait(300);
  const s = await live();
  return { phase: s.phase, light: s.light, times: s.times };
}

const filterOf = () => canvas.primary?.background?.filters?.find((f) => f.constructor?.name === "MapParallaxFilter") ?? null;

/** Step n frames (fixed 60 Hz) rendering each; `each(i)` before each. */
function run(n, each = null) {
  const T = canvas.app.ticker, gl = canvas.app.renderer.gl, mf = T.maxFPS, st = T.started;
  T.maxFPS = 0; T.stop();
  let pt = performance.now();
  try { for (let i = 0; i < n; i++) { each?.(i); pt += 1000 / 60; T.update(pt); gl.finish(); } }
  finally { T.maxFPS = mf; if (st) T.start(); }
}

async function ready(gl, list) {
  const end = performance.now() + 5000;
  while (performance.now() < end && list.some((q) => !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE))) await wait(20);
}

/** The tile filters on screen now (tiles: every tile's; drape: moinen-maps' layers). */
export function tileFilters(which = "tiles") {
  const out = new Set();
  const add = (o) => { for (const f of o?.filters ?? []) if (f.constructor?.name === "MapParallaxTileFilter" && (which === "drape") === !!f.container) out.add(f); };
  if (which === "drape") { const walk = (c) => { add(c); for (const ch of c.children ?? []) walk(ch); }; walk(canvas.stage); }
  else for (const t of canvas.tiles?.placeables ?? []) add(t.mesh);
  return [...out];
}

/**
 * GPU ms of the filter passes and of the whole frame (medians over n frames), the light at `light` screen px. `which`: "map" (the
 * background's filter), "tiles" (all tile filters together per frame), "drape" (moinen-maps' layers together) or a function giving the
 * filters to time (the tilt-shift: dev/tiltshift-rec.mjs).
 */
export async function cost({ n = 120, warm = 30, light = null, which = "map" } = {}) {
  const R = canvas.app.renderer, gl = R.gl, ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  const fs = typeof which === "function" ? which().filter(Boolean) : which === "map" ? [filterOf()].filter(Boolean) : tileFilters(which);
  if (!ext || !fs.length) return { error: !ext ? "no timer query" : "no filter" };
  const at = light ?? { x: R.screen.width / 2, y: R.screen.height / 2 };
  const each = () => pointer(at.x, at.y);
  run(warm, each);
  // one query per frame around each pass; summed per frame
  const pass = [], perFrame = [];
  let cur = null;
  for (const f of fs) {
    const orig = f.apply;
    f.apply = function (...a) {
      R.batch.flush(); const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      try { return orig.call(this, ...a); } finally { R.batch.flush(); gl.endQuery(ext.TIME_ELAPSED_EXT); cur?.push(q); }
    };
  }
  try { run(n, (i) => { cur = []; perFrame.push(cur); each(i); }); } finally { for (const f of fs) delete f.apply; cur = null; }
  await ready(gl, perFrame.flat());
  for (const l of perFrame) {
    let t = 0, ok = l.length > 0;
    for (const q of l) { if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) t += gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; else ok = false; gl.deleteQuery(q); }
    if (ok) pass.push(t);
  }
  const T = canvas.app.ticker, frame = [], mf = T.maxFPS, st = T.started;
  T.maxFPS = 0; T.stop();
  let pt = performance.now();
  try {
    for (let i = 0; i < n; i++) {
      each(); pt += 1000 / 60;
      const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); T.update(pt); gl.endQuery(ext.TIME_ELAPSED_EXT); frame.push(q); gl.finish();
    }
  } finally { T.maxFPS = mf; if (st) T.start(); }
  await ready(gl, frame);
  const read = (l) => { const o = []; for (const q of l) { if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) o.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); } return o; };
  const p = pass, fr = read(frame);
  return { which: typeof which === "function" ? "custom" : which, filters: fs.length, pass: r3(med(p)), passMean: r3(p.reduce((a, b) => a + b, 0) / Math.max(1, p.length)), frame: r3(med(fr)), n: p.length, dpr: R.resolution };
}

/** Record a camera / light path (see the header) as `name` (webm, 60 fps), uploaded to the lane's Data/mm-rec. */
// keep: not uploaded (a player may not upload): the webm stays in window.__recBlob for the harness to pull (recChunk)
export async function rec(name, { ms = 6000, fps = 60, pace = 25, path, keep = false } = {}) {
  const V = canvas.app.view, C = Object.assign(document.createElement("canvas"), { width: V.width, height: V.height }), g2 = C.getContext("2d");
  const st = C.captureStream(0), tr = st.getVideoTracks()[0], T = canvas.app.ticker, mf = T.maxFPS, started = T.started;
  const rc = new MediaRecorder(st, { mimeType: "video/webm;codecs=vp9", videoBitsPerSecond: 14e6 }), parts = [];
  rc.ondataavailable = (e) => parts.push(e.data);
  const n = Math.round((ms / 1000) * fps), dt = 1000 / fps;
  T.maxFPS = 0; T.stop();
  let pt = performance.now(), long = 0;
  const p0 = path(0);
  canvas.pan({ x: p0.x, y: p0.y, scale: p0.scale }); pointer(p0.lx, p0.ly);
  for (let i = 0; i < 20; i++) { pt += dt; T.update(pt); }   // (the light settles on its start)
  rc.start();
  try {
    for (let i = 0; i < n; i++) {
      const p = path(i / Math.max(1, n - 1));
      canvas.pan({ x: p.x, y: p.y, scale: p.scale }); pointer(p.lx, p.ly);
      const t0 = performance.now(); pt += dt; T.update(pt); long = Math.max(long, performance.now() - t0);
      g2.drawImage(V, 0, 0); tr.requestFrame();
      await wait(pace);
    }
  } finally { T.maxFPS = mf; if (started) T.start(); }
  rc.stop(); await new Promise((r) => { rc.onstop = r; });
  const file = new File(parts, name, { type: "video/webm" });
  if (keep) { window.__recBlob = new Uint8Array(await file.arrayBuffer()); return { bytes: file.size, kept: true, frames: n, longestStepMs: r3(long) }; }
  try { await FP().createDirectory("data", "mm-rec"); } catch { /* there */ }
  const r = await FP().upload("data", "mm-rec", file, {}, { notify: false });
  return { bytes: file.size, path: r?.path, frames: n, longestStepMs: r3(long) };
}

/** Base64 of bytes [i, i + n) of the last kept recording (rec keep: true). */
export function recChunk(i, n = 2 << 20) {
  const a = window.__recBlob?.subarray(i, i + n);
  if (!a) return "";
  let s = "";
  for (let k = 0; k < a.length; k += 0x8000) s += String.fromCharCode.apply(null, a.subarray(k, k + 0x8000));
  return btoa(s);
}

/** A straight pan from a to b (scene px) at `scale`, the light circling around the screen centre (radius `lr` screen px). */
export function panPath(a, b, scale, lr = 220) {
  return (t) => {
    const e = t * t * (3 - 2 * t), sw = canvas.app.renderer.screen.width, sh = canvas.app.renderer.screen.height;
    return { x: a[0] + (b[0] - a[0]) * e, y: a[1] + (b[1] - a[1]) * e, scale, lx: sw / 2 + lr * Math.cos(t * Math.PI * 2.5), ly: sh / 2 + lr * 0.6 * Math.sin(t * Math.PI * 2.5) };
  };
}

/** Long tasks (> 50 ms) on the page from now until `stop()` is called: {stop: () => [ms...]}. */
export function longTasks() {
  const out = [];
  const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) out.push(Math.round(e.duration)); });
  try { po.observe({ type: "longtask", buffered: false }); } catch { /* none */ }
  return { stop: () => { po.disconnect(); return out; } };
}
