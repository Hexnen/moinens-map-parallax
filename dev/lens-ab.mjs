// "Lens under the cursor" A/B (owner report 2026-12-03): what moves when only the cursor moves. On a lane GM page:
//   const A = await import("/modules/moinens-map-parallax/dev/lens-ab.mjs")
// `A.set({detail, light, parallax, src})`: the map filter of this view with the surface texture's term removed (detail false), the
//   light zeroed (light false), the lean zeroed (parallax false) or another program source (src: `A.variant(...)`); `A.reset()`.
// `await A.shot(name, {lx, ly})`: the light parked at (lx, ly) screen px, camera still, frames stepped until the follow settled,
//   the canvas read back and uploaded as PNG to the lane's Data/mm-rec/lens (dev/lens-ab.py compares them).
// `A.rec` / `A.pointer` / `A.live`: surface-detail-rec.mjs's.
import { rec, pointer, live } from "./surface-detail-rec.mjs";
import { fragmentSource, VS } from "../scripts/filter.mjs";
export { rec, pointer, live };

const FP = () => foundry.applications.apps.FilePicker.implementation;
const filterOf = () => canvas.primary?.background?.filters?.find((f) => f.constructor?.name === "MapParallaxFilter") ?? null;
const ATT_LINE = /\n[^\n]*att \*= [^\n]*DETAIL_LIGHT[^\n]*/;
const DETAIL_LINE = ATT_LINE;   // (detail false: the texture read but unused - the light program's look without it)
let saved = null;
/** The light's screen position forced by shot() (a real mouse over the page would otherwise move it). */
let lightAt = null;

const LAM = "  float lam = dot(nrm, Lv) * inversesqrt(dot(nrm, nrm) * dot(Lv, Lv));";
const NRM = "  vec3 nrm = vec3(-sl, 1.0);";
/**
 * Candidate shaders of the background light program (the surface texture's term only; everything else byte-identical):
 *   fixed   as shipped since the fix: the texture lit from DETAIL_LIGHT inside the spot (brightness only, no radial pattern)
 *   old     0.2.6: the texture's slope in the light's normal (relief ~ att x r / |Lv| along the direction to the cursor)
 *   centre  like old, but the relief peaks under the cursor and fades with the spot (direction still towards the cursor)
 * `steady` (q > 0): plus a weak relief everywhere from DETAIL_LIGHT (the spot is then not the only textured place).
 */
export function variant(name, { g = 0.6, c = 0.25, steady = 0 } = {}) {
  const f = filterOf(), base = fragmentSource(true, false, f?.detail ?? true);
  let s = base;
  if (name !== "fixed") s = s.replace(ATT_LINE, "");
  if (name === "old") s = s.replace(NRM, "  vec3 nrm = vec3(-(sl + sd), 1.0);");
  else if (name === "centre") s = s.replace(LAM, `${LAM}
  lam *= max(0.0, 1.0 - ${g.toFixed(3)} * dot(sd, v) * inversesqrt(dd + ${(c * c).toFixed(4)} * uLightZ * uLightZ)) * inversesqrt(1.0 + dot(sd, sd));`);
  if (steady > 0) {
    const q = steady.toFixed(3);
    s = s.replace("  vec3 a = c.a > 0.0 ? c.rgb / c.a : vec3(0.0);",
      `  vec2 sd0 = (textureLod(uDetail, uvOf(d), 0.0).rg * 255.0 - 128.0) * (uDetailK / 127.0);
  float sf = max(0.0, 1.0 - ${q} * dot(sd0, vec2(-0.7071, -0.7071))) * inversesqrt(1.0 + ${q} * dot(sd0, sd0));
  vec3 a = (c.a > 0.0 ? c.rgb / c.a : vec3(0.0)) * mix(1.0, sf, uAmb < 1.0 ? 1.0 : 0.0);`);
  }
  return s;
}

/** Swap the background filter's program / state (dev only; reset() restores). */
export function set({ detail = true, light = true, parallax = true, src = null } = {}) {
  const f = filterOf();
  if (!f) return { error: "no filter" };
  saved ??= { program: f.program, state: f.frameState };
  let s = src ?? fragmentSource(true, false, f.detail);
  if (!detail) s = s.replace(DETAIL_LINE, "");
  f.program = PIXI.Program.from(VS, s, `mmpx-lens-ab-${detail}-${s.length}`);
  const st = saved.state;
  f.frameState = () => {
    const x = st();
    if (!x) return x;
    const l = !light ? null : lightAt && x.light ? { ...x.light, x: lightAt.x, y: lightAt.y } : x.light;
    return { ...x, light: l, ...(parallax ? null : { kz: 0, cap: 0 }) };
  };
  return { detail: f.detail, replaced: !detail ? !DETAIL_LINE.test(s) : null };
}

/** Force the light to (x, y) screen px (null: follow the pointer again); for rec() paths. */
export function at(x, y = 0) { lightAt = x === null ? null : { x, y }; if (!saved && x !== null) set(); }

export function reset() {
  lightAt = null;
  const f = filterOf();
  if (f && saved) { f.program = saved.program; f.frameState = saved.state; }
  saved = null;
}

/** Step frames (fixed 60 Hz) with the pointer at (lx, ly), then read the canvas back; upload `name`.png. */
export async function shot(name, { lx, ly, frames = 40 } = {}) {
  const T = canvas.app.ticker, mf = T.maxFPS, st = T.started, V = canvas.app.view;
  T.maxFPS = 0; T.stop();
  let pt = performance.now();
  const C = Object.assign(document.createElement("canvas"), { width: V.width, height: V.height });
  try {
    lightAt = { x: lx, y: ly };
    if (!saved) set();
    for (let i = 0; i < frames; i++) { pointer(lx, ly); pt += 1000 / 60; T.update(pt); }
    C.getContext("2d").drawImage(V, 0, 0);
  } finally { T.maxFPS = mf; if (st) T.start(); }
  const blob = await new Promise((r) => C.toBlob(r, "image/png"));
  const file = new File([blob], `${name}.png`, { type: "image/png" });
  try { await FP().createDirectory("data", "mm-rec"); } catch { /* there */ }
  try { await FP().createDirectory("data", "mm-rec/lens"); } catch { /* there */ }
  const r = await FP().upload("data", "mm-rec/lens", file, {}, { notify: false });
  return { path: r?.path, bytes: file.size };
}
