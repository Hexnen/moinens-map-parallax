// Foundry's lights in relief (dev/scene-lights.md): helpers on a lane page, loaded by dev/lamps-lane.mjs (or by hand):
//   const L = await import("/modules/moinens-map-parallax/dev/lamps-rec.mjs")
// `L.st()`: the view's and the scene lights' status. `await L.live()`: wait until the view is live and faded in.
// `L.compileAll()`: every light animation's shader classes patched and compiled (the GLSL of Foundry's lights + our block).
// `await L.cost({n})`: GPU ms of the four light layers' passes (their containers' render, the batch flushed around it) and of the frame.
// `await L.rec(name, {ms, path, keep})`, `L.recChunk`, `L.pointer`, `L.setDPR`, `L.longTasks`: surface-detail-rec.mjs.
import { rec, recChunk, pointer, setDPR, longTasks, live } from "./surface-detail-rec.mjs";
import { patchFragment, plainSource, LAMP_KINDS } from "../scripts/scene-lights-core.mjs";
export { rec, recChunk, pointer, setDPR, longTasks, live };

const MOD = "moinens-map-parallax";
const r3 = (x) => Math.round(x * 1000) / 1000;
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const wait = async (ms) => { const end = performance.now() + ms; while (performance.now() < end) await new Promise((r) => setTimeout(r, Math.min(16, Math.max(1, end - performance.now())))); };
export const api = () => game.modules.get(MOD).api;

export function st() {
  const s = api().status();
  return { status: s.status, phase: s.phase, fade: s.fade, sceneLights: s.sceneLights, lightSources: canvas.effects.lightSources.size, scene: canvas.scene?.name };
}

/**
 * Patch and compile every light shader class Foundry has (CONFIG.Canvas.lightAnimations + the defaults), illumination / coloration /
 * background, with plain WebGL (no PIXI): {kinds, ok, unpatched (null from patchFragment: stays Foundry's), failed: [{name, kind, log}]}.
 */
export function compileAll() {
  const gl = canvas.app.renderer.gl, out = { ok: 0, unpatched: [], failed: [] };
  const classes = new Map();
  const S = foundry.canvas.rendering.shaders;
  const add = (kind, C) => { if (C && !classes.has(`${kind}:${C.name}`)) classes.set(`${kind}:${C.name}`, { kind, C }); };
  add("illumination", S.AdaptiveIlluminationShader); add("coloration", S.AdaptiveColorationShader); add("background", S.AdaptiveBackgroundShader);
  for (const a of Object.values(CONFIG.Canvas.lightAnimations ?? {})) {
    add("illumination", a.illuminationShader); add("coloration", a.colorationShader); add("background", a.backgroundShader);
  }
  for (const { kind, C } of classes.values()) {
    let sh;
    try { sh = C.create(); } catch (e) { out.failed.push({ name: C.name, kind, log: "create: " + e.message }); continue; }
    const p = sh.program, frag = patchFragment(plainSource(p.fragmentSrc), kind);
    if (!frag) { out.unpatched.push(`${kind}:${C.name}`); sh.destroy?.(); continue; }
    const vs = plainSource(p.vertexSrc), pre = "precision highp float;\n";
    const mk = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
    const v = mk(gl.VERTEX_SHADER, pre + vs), f = mk(gl.FRAGMENT_SHADER, pre + frag), prog = gl.createProgram();
    gl.attachShader(prog, v); gl.attachShader(prog, f); gl.linkProgram(prog);
    if (gl.getProgramParameter(prog, gl.LINK_STATUS)) out.ok++;
    else out.failed.push({ name: C.name, kind, log: (gl.getShaderInfoLog(f) || gl.getProgramInfoLog(prog) || "").slice(0, 400) });
    gl.deleteProgram(prog); gl.deleteShader(v); gl.deleteShader(f);
    sh.destroy?.();
  }
  out.classes = classes.size;
  return out;
}

/** Step n frames (fixed 60 Hz) rendering each (surface-detail-rec.mjs run). */
export function step(n, each = null) {
  const T = canvas.app.ticker, gl = canvas.app.renderer.gl, mf = T.maxFPS, st0 = T.started;
  T.maxFPS = 0; T.stop();
  let pt = performance.now();
  try { for (let i = 0; i < n; i++) { each?.(i); pt += 1000 / 60; T.update(pt); gl.finish(); } }
  finally { T.maxFPS = mf; if (st0) T.start(); }
}

async function ready(gl, list) {
  const end = performance.now() + 5000;
  while (performance.now() < end && list.some((q) => !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE))) await wait(20);
}

/**
 * GPU ms of the lighting (the four effect layers: illumination, coloration, background.lighting, darkness; each container's render with
 * its filters, timed around) and of the whole frame, medians over n stepped frames, the camera still.
 */
export async function cost({ n = 90, warm = 20 } = {}) {
  const R = canvas.app.renderer, gl = R.gl, ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  if (!ext) return { error: "no timer query" };
  const fx = canvas.effects, layers = [fx.illumination, fx.coloration, fx.background?.lighting, fx.darkness].filter(Boolean);
  step(warm);
  const per = [], byLayer = layers.map(() => []);
  let cur = null;
  layers.forEach((c, li) => {
    const orig = c.render;
    c.render = function (...a) {
      R.batch.flush(); const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      try { return orig.call(this, ...a); } finally { R.batch.flush(); gl.endQuery(ext.TIME_ELAPSED_EXT); q.li = li; cur?.push(q); }
    };
  });
  try { step(n, () => { cur = []; per.push(cur); }); } finally { for (const c of layers) delete c.render; cur = null; }
  await ready(gl, per.flat());
  const pass = [];
  for (const l of per) {
    let t = 0, ok = l.length > 0;
    for (const q of l) { if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) { const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; t += ms; byLayer[q.li].push(ms); } else ok = false; gl.deleteQuery(q); }
    if (ok) pass.push(t);
  }
  const T = canvas.app.ticker, frame = [], mf = T.maxFPS, st0 = T.started;
  T.maxFPS = 0; T.stop();
  let pt = performance.now();
  try {
    for (let i = 0; i < n; i++) {
      pt += 1000 / 60;
      const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); T.update(pt); gl.endQuery(ext.TIME_ELAPSED_EXT); frame.push(q); gl.finish();
    }
  } finally { T.maxFPS = mf; if (st0) T.start(); }
  await ready(gl, frame);
  const fr = [];
  for (const q of frame) { if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) fr.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); }
  const names = ["illumination", "coloration", "background", "darkness"];
  return { layers: Object.fromEntries(byLayer.map((a, i) => [names[i], r3(med(a) * (a.length / Math.max(1, per.length)))])), lighting: r3(med(pass)), frame: r3(med(fr)), n: pass.length, dpr: R.resolution, lights: canvas.effects.lightSources.size, sl: api().status().sceneLights };
}

/** Set the world / scene / client choices (undefined: unchanged); waits for the view to settle. */
export async function choose({ world, height, scene, sceneHeight, off } = {}) {
  if (world !== undefined) await game.settings.set(MOD, "sceneLights", world);
  if (height !== undefined) await game.settings.set(MOD, "sceneLightsHeight", height);
  if (off !== undefined) await game.settings.set(MOD, "sceneLightsOff", off);
  if (scene !== undefined) await canvas.scene.update({ [`flags.${MOD}.lamps`]: scene, ...(sceneHeight !== undefined ? { [`flags.${MOD}.lampHeight`]: sceneHeight } : {}) });
  await wait(600);
  await live();
  await wait(600);
  return st();
}

export { LAMP_KINDS, wait };

/** The board alone (no UI) as base64 PNG, rendered now: `{pngs: {[file]: await L.snap()}}` from a lamps-lane command writes it. */
export async function snap() {
  canvas.app.renderer.render(canvas.app.stage);
  const V = canvas.app.view, C = Object.assign(document.createElement("canvas"), { width: V.width, height: V.height });
  C.getContext("2d").drawImage(V, 0, 0);
  return C.toDataURL("image/png").split(",")[1];
}

/** View scene `name` (activate: also for the player and after reloads) and wait until the view is live. */
export async function go(name, { activate = false } = {}) {
  for (let i = 0; i < 400 && !canvas.ready; i++) await wait(100);
  const s = game.scenes.getName(name);
  if (activate && !s.active) await s.activate();
  if (canvas.scene?.id !== s.id) await s.view();
  for (let i = 0; i < 400 && !(canvas.ready && canvas.scene?.id === s.id); i++) await wait(50);
  await live(30000); await wait(800);
  return st();
}

/**
 * The cost table (dev/scene-lights.md): for each light count n, n ambient lights (5 squares, coloured) around `at` replace the scene's
 * (put back after), the token lights dark; GPU ms with Foundry's lights in relief and with "off for me", at DPR `dpr`.
 */
export async function costTable({ ns = [1, 5, 20], dpr = 2, at = null, n = 90 } = {}) {
  const sc = canvas.scene, D = sc.grid.distance, g = sc.grid.size;
  const saved = sc.lights.map((l) => l.toObject());
  const toks = sc.tokens.filter((t) => t.light.dim > 0 || t.light.bright > 0).map((t) => [t, t.light.toObject()]);
  for (const [t] of toks) await t.update({ "light.dim": 0, "light.bright": 0 });
  const c = at ?? { x: sc.dimensions.sceneRect.x + sc.dimensions.sceneRect.width / 2, y: sc.dimensions.sceneRect.y + sc.dimensions.sceneRect.height / 2, scale: 0.25 };
  await setDPR(dpr);
  const out = {};
  try {
    for (const k of ns) {
      await sc.deleteEmbeddedDocuments("AmbientLight", sc.lights.map((l) => l.id));
      const ls = [];
      for (let i = 0; i < k; i++) { const a = (i / k) * Math.PI * 2, r = k === 1 ? 0 : g * (2.5 + 1.5 * (i % 3)); ls.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a), config: { dim: 5 * D, bright: 2 * D, color: "#ffc27a", alpha: 0.5, luminosity: 0.5 } }); }
      await sc.createEmbeddedDocuments("AmbientLight", ls); await wait(1500);
      canvas.pan(c); await wait(800);
      const on = await cost({ n });
      await choose({ off: true }); canvas.pan(c); await wait(800);
      const off = await cost({ n });
      await choose({ off: false }); canvas.pan(c); await wait(1500);
      out[k] = { on: { layers: on.layers, lighting: on.lighting, frame: on.frame }, off: { layers: off.layers, lighting: off.lighting, frame: off.frame }, extraFrame: r3(on.frame - off.frame) };
    }
  } finally {
    await sc.deleteEmbeddedDocuments("AmbientLight", sc.lights.map((l) => l.id));
    await sc.createEmbeddedDocuments("AmbientLight", saved.map((o) => { delete o._id; return o; }));
    for (const [t, l] of toks) await t.update({ light: l });
    await setDPR(1);
  }
  return out;
}
