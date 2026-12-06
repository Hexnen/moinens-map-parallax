// Splatter x parallax / tilt-shift / destruction (scripts/splatter.mjs) on a lane GM page, for clips and checks:
//   const P = await import("/modules/moinens-map-parallax/dev/splatter-rec.mjs")
// Run through the lamps-lane command loop (dev/lamps-lane.mjs: a <n>.gm.js file is an async body with `L` = lamps-rec.mjs; import this
// there), pulls with {"file": "../splatter/<name>.webm"} land in dev/shots/splatter/.
// `P.st()`: the view, the tilt-shift and api.splatter.status(). `P.hurt(t, n)`: the token's actor loses n Health (Splatter reacts on
// every seat, after its own delay). `P.splat(t)`: Splatter's own splat (its API). `P.crater(x, y, r)`: moinen-maps paints a blast
// crater (GM). `P.at(path, [{t, fn}])`: a rec() path that also runs each fn once when the clip's time t (0..1) is reached.
// `P.rec(...)`, `P.live()`, `P.pointer()`: surface-detail-rec.mjs.
import { rec, recChunk, pointer, live, panPath } from "./surface-detail-rec.mjs";
export { rec, recChunk, pointer, live, panPath };

const MOD = "moinens-map-parallax";
export const api = () => game.modules.get(MOD).api;
const tok = (t) => (typeof t === "string" ? canvas.tokens.get(t) ?? canvas.tokens.placeables.find((p) => p.name === t) : t);

export function st() {
  const s = api().status(), ts = api().tiltShift?.status?.();
  return {
    scene: canvas.scene?.name, phase: s.phase, fade: s.fade, parallax: s.parallax, light: !!s.light, drape: s.drape ? { objs: s.drape.objs, holes: s.drape.holes } : null,
    tilt: ts ? { preset: ts.preset, why: ts.why, sigma: ts.sigma } : null, splatter: api().splatter?.status?.() ?? null,
    splatterModule: !!game.modules.get("splatter")?.active, rsa: !!game.modules.get("ripper-system-abstraction")?.active
  };
}

/** Health of a token's actor now, and its share as Splatter sees it (through RSA). */
export function health(t) {
  const a = tok(t)?.actor, rsa = game.modules.get("ripper-system-abstraction")?.API;
  return a ? { value: a.system?.derived?.health?.value, max: a.system?.derived?.health?.max, rsa: rsa?.health?.getPercent?.(a, { temporary: false }) ?? null } : null;
}

export async function hurt(t, n = 1) {
  const a = tok(t)?.actor;
  if (!a) return null;
  const v = Number(a.system.derived.health.value) || 0;
  await a.update({ "system.derived.health.value": Math.max(0, v - n) });
  return health(t);
}

export async function heal(t) {
  const a = tok(t)?.actor;
  if (!a) return null;
  await a.update({ "system.derived.health.value": a.system.derived.health.max });
  return health(t);
}

export const splat = (t, o = {}) => CONFIG.Splatter?.splat(tok(t), o);
export const clear = () => CONFIG.Splatter?.clearAll();

export function crater(x, y, r, o = {}) {
  return game.modules.get("moinen-maps")?.api?.destruction?.paint(x, y, r, { level: 3, type: "blast", ...o }) ?? null;
}

/** A rec() path that runs each `fn` once when t reaches its `t`. */
export function at(path, events) {
  const left = [...events].sort((a, b) => a.t - b.t);
  return (t) => {
    while (left.length && t >= left[0].t) { const e = left.shift(); try { Promise.resolve(e.fn()).catch((x) => console.warn("splatter-rec", x)); } catch (x) { console.warn("splatter-rec", x); } }
    return path(t);
  };
}

/** A still camera at scene (x, y), zoom `scale`, the light at the screen centre. */
export const still = (x, y, scale) => () => ({ x, y, scale, lx: canvas.app.renderer.screen.width / 2, ly: canvas.app.renderer.screen.height / 2 });
