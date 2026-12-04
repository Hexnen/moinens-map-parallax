// Tilt-shift: clips, cost and leak counts on a lane page. Loaded by dev/tiltshift-lane.mjs (or by hand):
//   const T = await import("/modules/moinens-map-parallax/dev/tiltshift-rec.mjs")
// `await T.preset(id | "off" | null)`: this client shows preset `id` (api.tiltShift.preview: never saved), waits until the hand-over ended.
// `T.cursorAt(x, y)`: the pointer (cursor light) AND Foundry's canvas.mousePosition (the cursor preset) at screen px (x, y).
// `await T.cost({n})`: GPU ms of the tilt-shift's three passes (its own timer query) and of the whole frame (surface-detail-rec.mjs cost).
// `await T.rec(name, {ms, path})`: surface-detail-rec.mjs rec; a path made by `T.withCursor(path)` also moves canvas.mousePosition.
// `T.counts()`: the leak counters (filters on the primary group, prerender listeners, pooled filter textures, PIXI textures / programs).
import { rec, recChunk, pointer, setDPR, longTasks, live, cost as costOf } from "./surface-detail-rec.mjs";
export { rec, recChunk, pointer, setDPR, longTasks, live };

const MOD = "moinens-map-parallax";
// (timers, not a MessageChannel per tick: that spin made enough garbage for a 140 ms major GC inside a measured preset switch)
const wait = async (ms) => { const end = performance.now() + ms; while (performance.now() < end) await new Promise((r) => setTimeout(r, Math.min(16, Math.max(1, end - performance.now())))); };
const api = () => game.modules.get(MOD).api.tiltShift;
export const tiltFilter = () => canvas.primary?.filters?.find((f) => f.constructor?.name === "MapTiltShiftFilter") ?? null;

/** The pointer and canvas.mousePosition at screen px (x, y) (the camera as it is now). */
export function cursorAt(x, y) {
  pointer(x, y);
  const p = canvas.stage.worldTransform.applyInverse(new PIXI.Point(x, y));
  canvas.mousePosition.set(p.x, p.y);
}

/** A rec() path whose lx / ly also move canvas.mousePosition (computed from the path's own camera: no lag of one frame). */
export function withCursor(path) {
  return (t) => {
    const p = path(t), r = canvas.app.renderer;
    canvas.mousePosition.set(p.x + (p.lx - r.screen.width / 2) / p.scale, p.y + (p.ly - r.screen.height / 2) / p.scale);
    p.at?.(t);
    return p;
  };
}

/** Show preset `id` ("off" / null as named) on this client; resolves once the hand-over is over (frames run meanwhile). */
export async function preset(id, ms = 8000) {
  api().preview(id);
  const end = performance.now() + ms;
  await wait(50);
  while (performance.now() < end) {
    const s = api().status();
    if (!s.fading && (id === "off" ? !s.attached : id === null || s.attached)) return s;
    await wait(50);
  }
  return api().status();
}

/** GPU cost of the tilt-shift's passes (and the frame; when it is off: the frame and the map's pass), the cursor parked at `at` screen px. */
export async function cost({ n = 90, warm = 20, at = null } = {}) {
  if (at) cursorAt(at.x, at.y);
  // (tilt-shift off: the frame only, timed around the map's own filter pass)
  const f = tiltFilter();
  return costOf({ n, warm, light: at, which: f ? () => [f] : "map" });
}

/** Leak counters of this page. */
export function counts() {
  const r = canvas.app.renderer, pool = r.filter?.texturePool?.texturePool ?? {};
  let pooled = 0;
  for (const k of Object.keys(pool)) pooled += pool[k]?.length ?? 0;
  return {
    tiltFilters: (canvas.primary?.filters ?? []).filter((f) => f.constructor?.name === "MapTiltShiftFilter").length,
    primaryFilters: canvas.primary?.filters?.length ?? 0,
    prerender: r.listenerCount?.("prerender") ?? null,
    pooled,
    glTextures: r.texture?.managedTextures?.length ?? null,
    programs: Object.keys(PIXI.utils?.ProgramCache ?? {}).length,
    tickers: canvas.app.ticker.count ?? null,
    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    status: api().status()
  };
}

/**
 * Real time (the ticker running as Foundry runs it, not stepped): `each(t)` (t 0..1) every animation frame for `ms`; -> the frame
 * intervals (median, p95, max, frames over 25 / 50 ms) and the long tasks meanwhile.
 */
export async function realtime({ ms = 3000, each = null } = {}) {
  const lt = longTasks(), gaps = [];
  await new Promise((res) => {
    let t0 = 0, last = 0;
    const loop = (t) => {
      if (!t0) t0 = t;
      if (last) gaps.push(t - last);
      last = t;
      const k = Math.min(1, (t - t0) / ms);
      try { each?.(k); } catch (e) { console.warn(e); }
      if (k < 1) requestAnimationFrame(loop); else res();
    };
    requestAnimationFrame(loop);
  });
  const s = [...gaps].sort((a, b) => a - b), q = (f) => Math.round((s[Math.min(s.length - 1, Math.floor(s.length * f))] ?? 0) * 10) / 10;
  return { frames: gaps.length, p50: q(0.5), p95: q(0.95), max: q(1), over25: gaps.filter((g) => g > 25).length, over50: gaps.filter((g) => g > 50).length, longTasks: lt.stop() };
}

/** Long tasks with their start (performance.now ms) from now until `stop()`: {stop: () => [{start, ms}]}. */
export function longTasksAt() {
  const out = [];
  const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) out.push({ start: Math.round(e.startTime), ms: Math.round(e.duration) }); });
  try { po.observe({ type: "longtask", buffered: false }); } catch { /* none */ }
  return { stop: () => { po.disconnect(); return out; } };
}

/** A 3 ms busy wait named for the CPU profile: its first sample marks performance.now() = the returned value (profile alignment). */
export function profileMark() {
  const t = performance.now();
  (function __tsProfileMark() { const e = performance.now() + 8; while (performance.now() < e) { /* busy */ } })();
  return t;
}

/**
 * Where the layers are drawn: every display object whose class or name matches `re`, with its chain of canvas groups and whether it
 * is inside canvas.primary (= under the tilt-shift's filter). -> [{what, chain, blurred, visible}] (one row per distinct what + chain).
 */
export function layers(re = /weather|cloud|rain|lens|puddle|ground|damage|destr|rubble|letter|word|lettr|pvfx|pixel|sequencer|glow|edge|light|fog|vision|storm|tornado|steam|fire|smoke|dust|debris|ring|flash/i) {
  const rows = new Map();
  const groupName = (o) => o === canvas.stage ? "stage" : (o.constructor?.groupName ?? (Object.entries(canvas).find(([, v]) => v === o)?.[0]) ?? null);
  const walk = (o, chain, inPrimary, depth) => {
    if (!o || depth > 14) return;
    const g = groupName(o);
    const ch = g ? [...chain, g] : chain;
    const ip = inPrimary || o === canvas.primary;
    const what = `${o.constructor?.name ?? "?"}${o.name ? `:${o.name}` : ""}`;
    if (re.test(what)) {
      const k = `${what}|${ch.join(">")}`;
      if (!rows.has(k)) rows.set(k, { what, chain: ch.join(">"), blurred: ip, visible: !!o.worldVisible, n: 0 });
      rows.get(k).n++;
    }
    for (const c of o.children ?? []) walk(c, ch, ip, depth + 1);
  };
  walk(canvas.stage, [], false, 0);
  return [...rows.values()];
}

/** The direct children (class:name, visible) of the stage, the rendered groups and the primary group. */
export function tree() {
  const nm = (o) => `${o.constructor?.name ?? "?"}${o.name ? `:${o.name}` : ""}${o.worldVisible ? "" : " (hidden)"}`;
  const kids = (o) => (o?.children ?? []).map(nm);
  return { stage: kids(canvas.stage), rendered: kids(canvas.rendered), environment: kids(canvas.environment), primary: kids(canvas.primary).filter((x) => !/^Primary(SpriteMesh|Graphics)/.test(x) || /background|foreground/.test(x)).slice(0, 60),
    primaryN: canvas.primary.children.length, effects: kids(canvas.effects), interface: kids(canvas.interface), overlay: kids(canvas.overlay) };
}
