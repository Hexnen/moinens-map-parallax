// Tilt-shift: clips, cost and leak counts on a lane page. Loaded by dev/tiltshift-lane.mjs (or by hand):
//   const T = await import("/modules/moinens-map-parallax/dev/tiltshift-rec.mjs")
// `await T.preset(id | "off" | null)`: this client shows preset `id` (api.tiltShift.preview: never saved), waits until the hand-over ended.
// `T.cursorAt(x, y)`: the pointer (cursor light) AND Foundry's canvas.mousePosition (the cursor preset) at screen px (x, y).
// `await T.cost({n})`: GPU ms of the tilt-shift's three passes (its own timer query) and of the whole frame (surface-detail-rec.mjs cost).
// `await T.rec(name, {ms, path})`: surface-detail-rec.mjs rec; a path made by `T.withCursor(path)` also moves canvas.mousePosition.
// `T.counts()`: the leak counters (filters on the primary group, prerender listeners, pooled filter textures, PIXI textures / programs).
import { rec, pointer, setDPR, longTasks, live, cost as costOf } from "./surface-detail-rec.mjs";
export { rec, pointer, setDPR, longTasks, live };

const MOD = "moinens-map-parallax";
const tick_ = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
const wait = async (ms) => { const end = performance.now() + ms; while (performance.now() < end) await tick_(); };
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
    status: api().status()
  };
}
