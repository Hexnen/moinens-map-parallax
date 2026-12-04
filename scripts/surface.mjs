// A small read-only API for other modules that draw things on the map and must ride its parallax like the tokens do
// (moinen-pixel-vfx effects: its dev/parallax-integration.md). Exposed as api.surface (version 1). Additive: nothing in the
// parallax changes; without a subscriber it costs one Set-size check per render.
//
//   surface.version            1
//   surface.active()           is the parallax drawn on this client this frame (live, not held, k > 0)
//   surface.ground()           the depth's ground height (0..1 units), or null without a loaded depth
//   surface.heightAt(x, y, s)  the map's height at scene point (x, y): the median over an s x s scene px square (default half a
//                              grid square), the same reader tokens use; null without a loaded depth
//   surface.tokenHeight(t)     the height a token's picture is drawn at now (map, elevation, its height settings, ai-gen's coin, eased), or null when this
//                              client does not shift it (tokens off, parallax off, not tracked yet)
//   surface.tokenFoot(t)       (optional in v1, 2026-12-04) the height the token stands at: tokenHeight minus the thickness of ai-gen's
//                              coin under its picture (ai-gen's coinApi.liftSquares; the same as tokenHeight without coins), or null
//   surface.tokenShift(t)      the rigid shift (scene px) the token is drawn with now ({x, y}; 0 when none)
//   surface.shiftAt(x, y, h)   the rigid shift (scene px) of something at scene point (x, y) standing at height h (default: the
//                              map's height there), this frame: exactly the formula tokens use (tokens.mjs rigidShift)
//   surface.liftHeight(sq)     height units of a lift of `sq` grid squares (RELIEF_SQUARES squares per unit, as elevation)
//   surface.rev()              changes whenever the depth under things may have changed (painted, crater, new scene / load)
//   surface.onFrame(fn)        fn(surface) before each render while the parallax is drawn, AFTER the tokens were shifted; fn(null)
//                              once when it stops (off, held, flat, scene change). Returns the unsubscribe function.
//   surface.gpu()              (optional in v1, 2026-12-03; moinen-maps' weather: its falling weather leans and hides, its puddles
//                              reflect what stands next to them by marching this depth) what a shader needs to lean and hide things
//                              itself, this frame, or null while the parallax is not drawn. Call it from onFrame (it reads the
//                              frame's lean). One object, reused every call (copy what you keep):
//                                depth      the depth texture (PIXI.Texture, R8, linear; height = mix(lo, 1, byte))
//                                map        [x, y, w, h] the scene px rect the depth covers (uv = (scene - xy) / wh)
//                                lo, ground, hMin, hMax   the byte code's bottom, the ground and the height range (units)
//                                cx, cy, kz, cap          screen centre (screen px), k x zoom, the lean cap (screen px): a thing at
//                                           screen s and height h is drawn L (h - ground) away from its flat place,
//                                           L = kz (s - c) capped at cap (core.mjs leanAt; the map itself is drawn so)
//                                perSquare  height units per grid square of height (as tokens' elevation, liftHeight)
import { footHeight, rigidShift, SHIFT_EPS } from "./tokens.mjs";
import { RELIEF_SQUARES } from "./light.mjs";

export const SURFACE_VERSION = 1;
/** A point's height: the median over this share of a grid square around it (an edge or a noisy texel does not lift it). */
export const POINT_SQUARES = 0.5;
/** At most this many depth reads per point height. */
export const POINT_BUDGET = 64;

/**
 * The rigid shift (scene px) of a thing at scene point (x, y) at height h: `fr` = the frame's {kz, cap, cx, cy}, `st` = the stage
 * {zoom, px, py, ox, oy} (scene -> screen: (x - px) * zoom + ox). Zero below SHIFT_EPS, for no parallax and at the ground.
 */
export function sceneShift(x, y, h, ground, fr, st) {
  if (!fr || !(fr.kz > 0) || !st || !Number.isFinite(h) || !Number.isFinite(ground) || h === ground) return { x: 0, y: 0 };
  const z = st.zoom || 1;
  const s = rigidShift({ x: (x - st.px) * z + st.ox, y: (y - st.py) * z + st.oy }, { x: fr.cx, y: fr.cy }, fr.kz, fr.cap, h, ground);
  let dx = s.x / z, dy = s.y / z;
  if (Math.abs(dx) < SHIFT_EPS && Math.abs(dy) < SHIFT_EPS) dx = dy = 0;
  return { x: dx, y: dy };
}

const ZERO = Object.freeze({ x: 0, y: 0 });
const tokenOf = (t) => (typeof t === "string" ? globalThis.canvas?.tokens?.get(t) : t?.object ?? t);

/**
 * deps: view() = the live view (main.mjs), frameState() = the frame's filter state ({kz, cap, cx, cy}, cached per frame),
 * mapRect() = the map's scene rect, stage() = {zoom, px, py, ox, oy} now, grid() = px per square.
 */
export function createSurface({ view, frameState, mapRect, stage, grid }) {
  const subs = new Set();
  let was = false;
  const gpuOut = { depth: null, map: [0, 0, 1, 1], lo: 0, ground: 0, hMin: 0, hMax: 1, cx: 0, cy: 0, kz: 0, cap: 0, perSquare: 1 / RELIEF_SQUARES };
  const live = () => {
    const v = view();
    return v && v.phase === "live" && v.filter && v.info && !v.hold ? v : null;
  };
  const fr = () => { const v = live(); if (!v) return null; const f = frameState(); return f && f.kz > 0 ? f : null; };
  const heightAt = (x, y, size = null) => {
    const v = view(), q = v?.base?.resource?.data;
    if (!v?.info || !q || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const s = Number(size) > 0 ? Number(size) : (grid() || 100) * POINT_SQUARES;
    return footHeight(q, v.info.w, v.info.h, x, y, s, s, mapRect(), v.info.ground, 1, POINT_BUDGET, 0.5, v.info.lo);
  };
  const api = {
    version: SURFACE_VERSION,
    active: () => !!fr(),
    ground: () => { const g = view()?.info?.ground; return Number.isFinite(g) ? g : null; },
    heightAt,
    tokenHeight(token) {
      const v = live(), e = v?.tokSt?.get(tokenOf(token));
      return e && Number.isFinite(e.h) ? e.h + (Number.isFinite(e.c) ? e.c : 0) : null;
    },
    tokenFoot(token) {
      const v = live(), e = v?.tokSt?.get(tokenOf(token));
      return e && Number.isFinite(e.h) ? e.h : null;
    },
    tokenShift(token) {
      const e = live()?.tokSt?.get(tokenOf(token));
      return e ? { x: e.sx || 0, y: e.sy || 0 } : ZERO;
    },
    shiftAt(x, y, h = undefined) {
      const f = fr();
      if (!f) return ZERO;
      const v = view(), hh = h ?? heightAt(x, y);
      return sceneShift(x, y, hh, v.info.ground, f, stage());
    },
    liftHeight: (sq) => (Number(sq) || 0) / RELIEF_SQUARES,
    gpu() {
      const f = fr(), v = f ? view() : null;
      if (!v?.depthTex || !v.info) return null;
      const m = mapRect(), G = gpuOut;
      G.depth = v.depthTex; G.map[0] = m.x; G.map[1] = m.y; G.map[2] = m.w; G.map[3] = m.h;
      G.lo = v.info.lo ?? 0; G.ground = v.info.ground; G.hMin = v.info.hMin; G.hMax = v.info.hMax;
      G.cx = f.cx; G.cy = f.cy; G.kz = f.kz; G.cap = f.cap;
      return G;
    },
    rev() { const v = view(); return v ? `${v.my ?? 0}:${v.depthRev | 0}` : ""; },
    onFrame(fn) {
      if (typeof fn !== "function") return () => {};
      subs.add(fn);
      return () => subs.delete(fn);
    }
  };
  const emit = (arg) => {
    for (const fn of subs) {
      try { fn(arg); } catch (e) { subs.delete(fn); console.warn("moinens-map-parallax | api.surface onFrame listener removed after an error", e); }
    }
  };
  return {
    api,
    /** Before each render (main.mjs prerender, after the tokens). */
    frame() {
      if (!subs.size) { was = false; return; }
      const on = !!fr();
      if (on) { was = true; emit(api); }
      else if (was) { was = false; emit(null); }
    },
    /** The view stops (scene change, reload of the depth): listeners put their things back. */
    reset() { if (was) { was = false; emit(null); } }
  };
}
