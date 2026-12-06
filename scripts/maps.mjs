// moinen-maps' map elements x this module (owner 2026-12-06 "integrate every moinen-maps element with the parallax: pins, zones,
// districts, ..."; the per-element decisions and their reasons: dev/maps-elements.md). Loaded by main.mjs only when moinen-maps is
// active; it reads moinen-maps' read-only api.parallaxLink v1 (moinen-maps scripts/parallax-link.mjs), which lists what moinen-maps
// draws in three kinds. Neither module needs the other: without the link nothing here runs, without this module nobody reads it.
//
//   DRAPE   things lying flat on the map (districts, roads, water, reflections, ripples, window lights, cars, the fire's bed / flames /
//           smoke, the zones and their highlights, preset effects, the Orbit sky): each container carries ONE container-mode tile
//           filter (filter.mjs, the slot handling of filter-slot.mjs: the same as the damage and the weather ground in drape.mjs and
//           Splatter's blood in splatter.mjs) over its screen rect: what it drew at a ground point is drawn where the map shows that
//           point, so it rides a roof with the roof, a higher roof hides it, the cursor light shades it like the map, the tilt-shift
//           (one filter on the primary group) blurs it at the height of the surface it lies on. Blends (maps-core SWAPS): additive
//           children keep their light exactly ("add"), a container of MULTIPLY children is laid with MULTIPLY ("multiply", the
//           fire's bed). No filter when it draws nothing, when its area is off screen, or (parallax only) when everything under it
//           in view is flat ground.
//   STAND   things standing at one ground point (the pins: Note placeables): moved rigidly by the shift the map surface at that point
//           is drawn with (surface.mjs sceneShift, the tokens' formula, tokens.mjs rigidShift) through their pivot, like a token. The
//           height under the point is read again only when the point or the depth changes. LETR's comic words on the map stand too
//           (moinen-maps letters-ride.mjs: at the effect they letter); they turn and scale every frame, so a stand's pivot is
//           written again when its own rotation / scale changes (poseKey).
//   FOLLOW  things that belong to a token (its drop shadow and ghost, carry dust, death styles, submerge veil, board pill): the same
//           shift as that token this frame (tokens-live.mjs, read after the tokens were shifted), through their pivot.
// Per frame (prerender, after the tokens): one pass over the link's three lists; a drape's area and flat test are computed again only
// when the camera or the entry's bounds change; the rides write a pivot only when it changes. Nothing when the link has no entries.
//
// Switches for A/B checks (this page only): CONFIG.moinensMapParallax.maps = { drape: false, stand: false, follow: false }.
import { newSlot, attachSlot, detachSlot } from "./filter-slot.mjs";
import { capPx, hByte } from "./core.mjs";
import { tilePadding, flatUnder } from "./tiles.mjs";
import { screenArea, viewScene } from "./drape-core.mjs";
import { sceneShift } from "./surface.mjs";
import { rideAlong, unride } from "./tokens.mjs";
import { linkUsable, SWAPS, OUT_MULTIPLY, drapeLook, clipRect, cleanRect, pointKey } from "./maps-core.mjs";

export const MM_ID = "moinen-maps";
const OUT_KEY = "MP_MAPS_MULTIPLY";

const opt = (k) => globalThis.CONFIG?.moinensMapParallax?.maps?.[k] !== false;

/** moinen-maps' parallax link (api.parallaxLink v1), or null. */
export function linkOf() {
  const m = game.modules.get(MM_ID);
  const l = m?.active ? m.api?.parallaxLink : null;
  return linkUsable(l) ? l : null;
}

/** The blend index the "multiply" drapes' filters lay their texture with (OUT_MULTIPLY; its own index: the swap replaces MULTIPLY). */
function outMultiply(renderer) {
  const gl = renderer.gl, modes = renderer.state.blendModes, f = OUT_MULTIPLY.map((k) => gl[k]);
  let i = PIXI.BLEND_MODES[OUT_KEY];
  if (i === undefined || !modes[i] || modes[i][0] !== f[0] || modes[i][1] !== f[1]) {
    i = modes.push(f) - 1;
    PIXI.BLEND_MODES[OUT_KEY] = i; PIXI.BLEND_MODES[i] = OUT_KEY;
    const pm = PIXI.utils?.premultiplyBlendMode;
    if (pm?.[0] && pm?.[1]) { pm[0][i] = i; pm[1][i] = i; }
  }
  return i;
}

/** A SWAPS entry as [[blend index, GL factors]] for this renderer (null for none). */
function swapOf(renderer, kind) {
  const S = kind ? SWAPS[kind] : null, gl = renderer?.gl;
  if (!S || !gl) return null;
  const out = [];
  for (const [mode, names] of Object.entries(S)) {
    const i = PIXI.BLEND_MODES[mode];
    if (Number.isInteger(i)) out.push([i, names.map((k) => gl[k])]);
  }
  return out.length ? out : null;
}

/** The object's own turn and scale: the pivot that gives a scene shift depends on them (tokens.mjs pivotFor), so a stand that turns or
    scales by itself (a LETR comic word: its pose changes every frame) is written again when they change; a pin never does. */
const poseKey = (o) => `${o.rotation ?? 0},${o.scale?.x ?? 1},${o.scale?.y ?? 1}`;

/** Does `o` draw anything now (cheap: no walk)? */
const shown = (o) => !!o && !o.destroyed && !!o.parent && o.visible !== false && o.renderable !== false
  && (o.geometry !== undefined || o.texture !== undefined || !o.children || o.children.length > 0);   // (a mesh / graphics / sprite draws itself)

/** host = { MODULE_ID, frameState, tileFilterClass, warmTiles(v), mapRect(), heightAt(x, y) } (main.mjs). */
export function createMaps(host) {
  const slots = new Map();   // drape obj -> its filter slot (filter-slot.mjs) + area cache
  const stood = new Map();   // stand obj -> { pk, h, fk }
  const rode = new Set();    // follow objs moved by this page
  let slotView = null;
  const stats = { frames: 0, cpuMs: 0, attaches: 0 };

  function dropSlot(sl) { detachSlot(sl); try { sl.filter?.destroy(); } catch { /* gone */ } sl.filter = null; sl.key = ""; }
  /** Filters made on another view's depth go (a new view, the view stopped). */
  function dropSlots() { for (const sl of slots.values()) dropSlot(sl); slots.clear(); slotView = null; }
  function resetRides() {
    for (const o of stood.keys()) unride(o);
    stood.clear();
    for (const o of rode) unride(o);
    rode.clear();
  }
  function stop() { dropSlots(); resetRides(); }

  function filterOf(sl, v) {
    if (!sl.filter) {
      const F = host.tileFilterClass(), look = sl.look;
      // lit like the map (its surface texture under it: a thin layer of paint on the map), or not (a multiply factor)
      sl.filter = look.lit ? new F(v.depthTex, v.info, host.frameState, v.slopeTex, v.detailTex ?? null, "map") : new F(v.depthTex, v.info, host.frameState, null, null, null);
      sl.filter.container = true;
      sl.filter.padding = 0;
      sl.filter.linear = look.linear;
      if (look.out === "multiply") sl.filter.blendMode = outMultiply(canvas.app.renderer);
    }
    return sl.filter;
  }

  // ---------------------------------------------------------------- drapes

  function drapes(L, v) {
    slotView = v;
    const r = canvas.app.renderer, sw = r.screen.width, sh = r.screen.height, st = canvas.stage, screen = { w: sw, h: sh };
    const viewT = { pivotX: st.pivot.x, pivotY: st.pivot.y, zoom: st.scale.x, posX: st.position.x, posY: st.position.y };
    const par = v.d.parallax || v.parLin > 0, cap = par ? capPx(v.d.cap, sw, sh) : 0, pad = tilePadding(cap), zoom = Math.max(1e-3, viewT.zoom);
    const vk = `${viewT.pivotX},${viewT.pivotY},${viewT.zoom},${viewT.posX},${viewT.posY},${sw},${sh},${pad},${v.d.light},${v.depthRev | 0}`;
    const D = L.drapes(), on = opt("drape");
    for (const [o, e] of D) {
      let sl = slots.get(o);
      if (!on || !shown(o)) { if (sl) detachSlot(sl); continue; }
      if (!sl) {
        const look = drapeLook(e.blend, e.glow);
        slots.set(o, (sl = newSlot({ key: "", areaR: null, flat: false, look, id: e.id })));
        sl.swap = swapOf(r, look.swap);
      }
      const ek = e.screen ? vk : `${vk}|${e.rev ? e.rev() : ""}`;
      if (ek !== sl.key) {
        sl.key = ek;
        if (e.screen) { sl.areaR = { x: 0, y: 0, w: sw, h: sh }; sl.flat = false; }
        else {
          let B = null;
          try { B = e.bounds ? cleanRect(e.bounds()) : host.mapRect(); } catch { B = null; }
          sl.areaR = B ? screenArea(B, viewT, screen, pad) : null;
          // parallax only: nothing raised (or dug) under the part of it in view (and the lean's reach around it)
          const vis = B ? clipRect(B, viewScene(viewT, screen, 0)) : null;
          sl.flat = !vis || (!v.d.light && !!v.blocks && flatUnder(v.blocks, v.info.w, v.info.h, vis, host.mapRect(), cap / zoom + 2, hByte(v.info.ground, v.info.lo)));
        }
      }
      if (sl.areaR && !sl.flat) { if (!sl.on) stats.attaches++; attachSlot(sl, filterOf(sl, v), o, sl.areaR); }
      else detachSlot(sl);
    }
    if (slots.size > D.size) for (const [o, sl] of slots) if (!D.has(o)) { dropSlot(sl); slots.delete(o); }
  }

  // ---------------------------------------------------------------- stands and follows

  function rides(L, v) {
    const f = host.frameState(), fr = f && f.kz > 0 ? f : null, ground = v.info.ground, rev = v.depthRev | 0;
    const st = canvas.stage, stT = { zoom: st.scale.x || 1, px: st.pivot.x, py: st.pivot.y, ox: st.position.x, oy: st.position.y };
    const fk = fr ? `${stT.zoom},${stT.px},${stT.py},${stT.ox},${stT.oy},${fr.kz},${fr.cap},${fr.cx},${fr.cy}` : "";
    const S = L.stands(), standOn = opt("stand");
    for (const [o, e] of S) {
      let r = stood.get(o);
      if (!r) stood.set(o, (r = { pk: "", h: ground, fk: "", ok: "" }));
      let p = null;
      try { p = standOn && fr ? e.at?.() : null; } catch { p = null; }
      const x = Number(p?.x), y = Number(p?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) { if (r.fk) { rideAlong(o, 0, 0); r.fk = ""; r.pk = ""; r.ok = ""; } continue; }
      const pk = pointKey(x, y, rev), ok = poseKey(o);
      if (pk === r.pk && fk === r.fk && ok === r.ok) continue;
      if (pk !== r.pk) { r.pk = pk; r.h = host.heightAt(x, y) ?? ground; }
      r.fk = fk; r.ok = ok;
      const s = sceneShift(x, y, r.h, ground, fr, stT);
      rideAlong(o, s.x, s.y);
    }
    if (stood.size > S.size) for (const o of stood.keys()) if (!S.has(o)) { unride(o); stood.delete(o); }
    const F = L.follows(), followOn = opt("follow"), tokSt = v.tokSt, toks = canvas.tokens;
    for (const [o, e] of F) {
      const t = followOn && e.token ? toks?.get?.(e.token) : null, te = t ? tokSt?.get(t) : null;
      rideAlong(o, te?.sx || 0, te?.sy || 0);
      rode.add(o);
    }
    if (rode.size > F.size) for (const o of rode) if (!F.has(o)) { unride(o); rode.delete(o); }
  }

  /** Before each render of a live view (main.mjs prerender, after the tokens and the surface listeners). */
  function sync(v) {
    if (slotView && slotView !== v) dropSlots();
    const L = linkOf();
    const live = !!L && v && v.phase === "live" && v.filter && !v.hold && v.depthTex && v.info;
    if (!live) { if (slots.size) for (const sl of slots.values()) detachSlot(sl); if (stood.size || rode.size) resetRides(); return; }
    const t0 = performance.now();
    rides(L, v);
    if (v.tileLinked) drapes(L, v);
    else if (L.drapes().size) host.warmTiles(v);
    stats.frames++;
    stats.cpuMs += performance.now() - t0;
  }

  function status() {
    const L = linkOf();
    return {
      link: !!L, rev: L?.rev() ?? null,
      drapes: [...slots.entries()].map(([o, sl]) => ({ id: sl.id, on: !!sl.on, flat: sl.flat, blend: sl.look.swap, area: sl.on ? { x: sl.area.x, y: sl.area.y, w: sl.area.width, h: sl.area.height } : null, swapped: !!sl.swap })),
      stands: stood.size, standsMoved: [...stood.keys()].filter((o) => o.pivot && (o.pivot.x || o.pivot.y)).length,
      follows: rode.size, ...stats
    };
  }

  return { sync, stop, status };
}
