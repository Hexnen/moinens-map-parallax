// The damage's own relief, rubble heaps and the quiet map texture under the damage (dev/surface-detail.md "Zniszczenia"): live
// checks on a lane GM page. Builds on surface-detail-rec.mjs (cost, rec, setDPR, pointer, live: no copies).
//   const D = await import("/modules/moinens-map-parallax/dev/damage-relief-rec.mjs")
// `await D.landing([x, y])` fires moinen-maps' "landing" preset (a crater with plates, no fire) at scene px; -> its firing id.
// `D.undo(id)`.
// `D.selfOff(on)`: the damage filter's own relief zeroed (on) or back (off), same frame: an A/B of the relief alone.
// `D.heights(x, y, r)`: the live depth bytes around scene px (x, y), r texels: [min, max, mean] (rubble raised?).
// `D.detailAt(x, y, r)`: the map texture's mean |byte - 128| around scene px (x, y): quiet under the damage?
// `D.snap(name)`: the board as a PNG uploaded to the lane's Data/mm-rec.
export * from "./surface-detail-rec.mjs";

const FP = () => foundry.applications.apps.FilePicker.implementation;
const mm = () => game.modules.get("moinen-maps").api;

export async function landing(a, def = "landing") {
  const r = await mm().presets.fire(def, { a });
  return r?.id ?? r;
}
export const undo = (id) => mm().presets.undo(id);

/** The damage layer's tile filter (container mode, "self"), or null. */
export function damageFilter() {
  const L = mm().destruction?.depthLink?.layers?.();
  return L?.objs?.filters?.find((f) => f.constructor?.name === "MapParallaxTileFilter" && f.container) ?? null;
}

let saved = null;
export function selfOff(on) {
  const f = damageFilter();
  if (!f) return "no damage filter";
  if (on && !saved) {
    saved = f.detail;
    f.detail = "none";
    f.uniforms.uSelf[0] = 0;
  } else if (!on && saved) { f.detail = saved; saved = null; }
  return f.detail;
}

/** The background's filter: its depth / texture bytes and info (no view handle in the api). */
const bg = () => canvas.primary?.background?.filters?.find((f) => f.constructor?.name === "MapParallaxFilter") ?? null;

/** scene px -> depth texel (live view; the map's scene rect = the scene rect). */
function texelOf(x, y) {
  const f = bg(), info = f.info, m = canvas.dimensions.sceneRect;
  return { f, info, tx: Math.floor(((x - m.x) / m.width) * info.w), ty: Math.floor(((y - m.y) / m.height) * info.h) };
}

export function heights(x, y, r = 6) {
  const { f, info, tx, ty } = texelOf(x, y), q = f.uniforms.uDepth.baseTexture.resource.data, w = info.w, v = { info };
  let lo = 255, hi = 0, s = 0, n = 0;
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const b = q[(ty + j) * w + tx + i]; lo = Math.min(lo, b); hi = Math.max(hi, b); s += b; n++; }
  return { min: lo, max: hi, mean: Math.round(s / n), ground: Math.round(v.info.ground * 255), lo: v.info.lo };
}

export function detailAt(x, y, r = 6) {
  const { f, info, tx, ty } = texelOf(x, y), dt = f.uniforms.uDetail?.baseTexture?.resource?.data, w = info.w;
  if (!dt) return null;
  let s = 0, n = 0;
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const k = ((ty + j) * w + tx + i) * 2; s += Math.abs(dt[k] - 128) + Math.abs(dt[k + 1] - 128); n++; }
  return Math.round((s / n) * 100) / 100;
}

export async function snap(name) {
  canvas.app.renderer.render(canvas.app.stage);
  const blob = await new Promise((r) => canvas.app.view.toBlob(r, "image/png"));
  const file = new File([blob], name, { type: "image/png" });
  try { await FP().createDirectory("data", "mm-rec"); } catch { /* there */ }
  return (await FP().upload("data", "mm-rec", file, {}, { notify: false }))?.path;
}
