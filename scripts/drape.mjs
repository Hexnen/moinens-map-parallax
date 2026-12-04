// Destruction layer x parallax (dev/destruction.md): loaded only when moinen-maps is active and offers
// api.destruction.depthLink v1 (main.mjs). Neither module needs the other: without this file nothing here exists, without our
// module nobody reads the link.
//
// - Drape: the damage layer (`objs`) carries ONE tile filter in container mode (filter.mjs, uTileH = -1) over the scene depth:
//   damage rides with the roof it lies on, is darkened outside the cursor light and lit / shadowed inside it like the map. The
//   effects layer (`fx`) carries one only while an entry plays (flash, ring, dust land on the crater), over the whole screen.
//   The filter's area is the screen rect of the damage in view (the link's bounds(), asked again only when the view or the
//   damage changes), so PIXI never walks thousands of shards for bounds. No filter when nothing is in view, or (parallax only)
//   when everything in view lies on flat ground.
// - Flatten and pits (owner decision 1, changed 2026-11-29, dev/destruction.md §10): damage of type blast / collapse / flood at
//   level 2 brings the depth down to the ground, at level 3 (crater) brings it down to the ground and digs a pit below it
//   (drape-core holeKind / holeHeight: shallow at the rim, DENT_DEPTH below the ground in the middle, rimTexels to full depth): the ruin stops leaning, the
//   crater is a hole. Pits lower the march range (v.pitLow, kept until the next load) and, reaching below 0, need the signed code
//   of the live bytes (v.info.lo, core.mjs byteH; owner 2026-12-02, dev/destruction.md §11): the first pit of a scene recodes the
//   whole live depth once (from the untouched copy, in the frame its patch lands), kept until the next load. Applied at the
//   scene load in the worker (before the upload),
//   then per change of the shown hole set: a new crater when its entry starts, an undone / erased one at once (decision 3).
//   Each change patches only the changed rectangle (worker job "patch", a texSubImage2D of it); the untouched bytes are kept
//   (copied once, on scenes with holes) to restore from.
// - The hand-painted depth (dev/depth-paint.md §3.1 "the tower"): the untouched bytes are the BASE (generated depth + the GM's
//   edits), not the generated file. main.mjs writeBase writes painted / hot-swapped bytes into that copy (pristine()) and asks
//   for a re-patch of the rect when craters lie in it (holesIn / repatch): a ruin on a raised roof stays flat, an undone crater
//   gives back the painted height. moinen-maps' depthLink v1 contract is unchanged (only its mask is read).
// - The weather's ground (dev/weather.md): moinen-maps' api.weather.depthLink v1 (optional, read every frame when present) hands
//   out ONE container with its ground-level weather (wet ground, puddles, snow cover, sand drifts, wind combing, rain splashes,
//   cloud shadows). It carries the same tile filter in container mode, LINEAR (filter.mjs uLinear: the layer draws (add, 1 - k),
//   so additive pixels survive and the light is linear), over the scene rect on screen; none when the layer is empty, or (parallax
//   only) when everything in view lies on flat ground. moinen-maps switches the layer's own blending while it is filtered (it
//   sees the filter on its container); without this module nothing there changes.
// - Hide while painting (owner 2026-11-29, depth-paint.md §13): a GM on the Depth layer may hide the destruction on THIS client
//   (host.hidden()): the depth shows no craters / pits (patched back to the base, as an undone crater; a load skips them) and the
//   two containers depthLink v1 layers() hands out are set invisible (moinen-maps itself never touches their `visible`). Leaving
//   the layer or the toggle shows everything again. Nothing is written; other clients and the saved data never change.
// - The shape (owner 2026-12-02): with depthLink.shape (optional in v1) a patch takes its hole kinds from the damage as drawn
//   (drape-core.mjs shapeTexels: the torn outline, plates that stay at the surface, the crater's heaved lip), asked for once per
//   patch over its read rect; the write rect grows by holes().reach (how far an outline leaves its cells). An area whose outline
//   becomes known later ("shaped") is patched again. Nothing per frame.
import {
  linkUsable, weatherLinkUsable, holeCells, holeDiff, holesBoth, patchJob, patchRects, texelsToScene, writeRect, updateBlocks, screenArea, viewScene, rimTexels,
  hasPit, pitCode, rubbleTexels, ART_PER_MASK
} from "./drape-core.mjs";
import { capPx, hByte, codeLut } from "./core.mjs";
import { tilePadding, flatUnder } from "./tiles.mjs";
import { slopeSigma } from "./light.mjs";

const MM_ID = "moinen-maps";
/** The effects layer keeps its filter this long after the last entry ended (its dust settles on the crater). */
const FX_TAIL_MS = 600;

let current = null;
// (moinen-maps tells a change of what is on screen on its own hook, so its other listeners see no new calls)
Hooks.on("moinenMapsDepthLink", (kind, rect) => { if (kind === "shown") current?.changed(); else if (kind === "shaped") current?.shaped(rect); });
Hooks.on("moinenMapsDestruction", (kind) => { if (kind === "loaded" || kind === "gone") current?.changed(); });

/** moinen-maps' weather link (api.weather.depthLink v1, optional: an older moinen-maps has none), or null. */
export const weatherLinkOf = () => {
  const m = game.modules.get(MM_ID);
  const l = m?.active ? m.api?.weather?.depthLink : null;
  return weatherLinkUsable(l) ? l : null;
};

export const linkOf = () => {
  const m = game.modules.get(MM_ID);
  const l = m?.active ? m.api?.destruction?.depthLink : null;
  return linkUsable(l) ? l : null;
};

/**
 * One view's drape. `host` = { v (main.mjs view), frameState, tileFilterClass, runJob, uploadRect, warmTiles, mapRect() }.
 */
export function createDrape(host) {
  const v = host.v, link = linkOf();
  if (!link) return null;
  const objs = { filter: null, on: null, area: new PIXI.Rectangle(), prevArea: null };
  const fx = { filter: null, on: null, area: new PIXI.Rectangle(), prevArea: null, until: 0 };
  const wx = { filter: null, on: null, area: new PIXI.Rectangle(), prevArea: null, key: "", last: null, flat: false, areaR: null, frames: 0 };
  let key = "", bounds = null, rev = 0, flat = false, cpuMs = 0;
  // flatten state: the hole cells the depth holds now, their geometry, the untouched bytes
  let applied = null, geo = null, pristine = null, busy = false, again = false, timer = 0, patches = 0, patchMs = 0, lastPatch = null;
  let pending = null;   // a texel rect whose base changed under craters (main.mjs writeBase), patched after the current job
  let hid = null;       // the containers this client made invisible ({objs, fx}) while the destruction is hidden
  let reach = 0;        // scene px a drawn outline may reach past its painted cells (holes().reach; only grows)
  const hidden = () => !!host.hidden?.();
  const live = () => current === api && v.phase === "live" && !!v.filter;
  const gridPx = () => canvas?.dimensions?.size ?? canvas?.scene?.grid?.size;
  const rimOf = (tw) => rimTexels(gridPx(), host.mapRect().w, tw);
  const rubbleOf = (tw) => rubbleTexels(gridPx(), host.mapRect().w, tw);
  // (scene px per art px of moinen-maps' drawing: its mask cell is ART_PER_MASK art px; the damage's own relief steps one of them)
  let artPx = 0;
  const artOf = (H) => { if (H?.mpx > 0) artPx = H.mpx / ART_PER_MASK; };
  artOf(link.holes?.());
  /** The drawn shape of a scene px rect (depthLink.shape), or null (an older moinen-maps, or CONFIG.moinensMapParallax.noShape for A/B: the cells). */
  const shapeOf = (r) => (typeof link.shape === "function" && !globalThis.CONFIG?.moinensMapParallax?.noShape ? link.shape(r) : null);
  const reachOf = (H) => (reach = Math.max(reach, Number(H?.reach) || 0));

  function filterOf(slot) {
    if (!slot.filter) {
      // the light's surface texture (dev/surface-detail.md): the weather's ground lies on the map and reads the map's texture under
      // it (one fetch, no texture of its own); the damage does not (its rubble hides that ground: the hidden map's seams and curbs
      // came through it as ghost relief), nor the effects layer (fire, smoke: no surface)
      // the damage (owner 2026-12-03): a relief of its own instead, from its drawn rubble's luminance (filter.mjs "self", lighting
      // only; with the texture on): crater edges, plates and chips catch the light, the hidden map's seams do not (quietDetail)
      const dt = slot === wx ? v.detailTex ?? null : null, own = slot === objs && !!v.detailTex;
      slot.filter = new (host.tileFilterClass())(v.depthTex, v.info, host.frameState, v.slopeTex, dt, own ? "self" : "map");
      slot.filter.container = true;
      slot.filter.padding = 0;
    }
    return slot.filter;
  }
  function attach(slot, cont, rect) {
    const f = filterOf(slot);
    if (slot.on && slot.on !== cont) detach(slot);
    if (slot.on !== cont || !cont.filters?.includes(f)) {
      if (slot.on !== cont) slot.prevArea = cont.filterArea ?? null;
      slot.on = cont;
      cont.filters = [f, ...(cont.filters ?? []).filter((x) => x !== f)];
    }
    slot.area.x = rect.x; slot.area.y = rect.y; slot.area.width = rect.w; slot.area.height = rect.h;
    cont.filterArea = slot.area;
  }
  function detach(slot) {
    const c = slot.on;
    slot.on = null;
    if (!c || c.destroyed) return;
    if (c.filters?.includes(slot.filter)) { const rest = c.filters.filter((x) => x !== slot.filter); c.filters = rest.length ? rest : null; }
    if (c.filterArea === slot.area) c.filterArea = slot.prevArea;
    slot.prevArea = null;
  }
  const detachAll = () => { detach(objs); detach(fx); detach(wx); };

  /** The damage drawing invisible on this client (on) or back as it was (off). */
  function hideDrawing(on) {
    if (on) {
      const L = link.layers();
      if (hid && hid.objs === L?.objs && hid.fx === L?.fx) return;
      showDrawing();
      if (!L?.objs || L.objs.destroyed) return;
      hid = { objs: L.objs, fx: L.fx ?? null };
      for (const c of [hid.objs, hid.fx]) if (c && !c.destroyed) c.visible = false;
    } else showDrawing();
  }
  function showDrawing() {
    if (!hid) return;
    for (const c of [hid.objs, hid.fx]) if (c && !c.destroyed) c.visible = true;
    hid = null;
  }

  /** Before each render (main.mjs prerender, after the tiles). */
  function sync() {
    if (hidden()) { detachAll(); hideDrawing(true); return; }
    if (hid) showDrawing();
    if (!live() || v.hold || globalThis.CONFIG?.moinensMapParallax?.noDrape) { detachAll(); return; }
    if (!v.tileLinked) { host.warmTiles(v); return; }
    const t0 = performance.now();
    const r = canvas.app.renderer, sw = r.screen.width, sh = r.screen.height, st = canvas.stage;
    const viewT = { pivotX: st.pivot.x, pivotY: st.pivot.y, zoom: st.scale.x, posX: st.position.x, posY: st.position.y };
    const par = v.d.parallax || v.parLin > 0, cap = par ? capPx(v.d.cap, sw, sh) : 0, pad = tilePadding(cap);
    syncWeather(viewT, sw, sh, cap, pad);
    const L = link.layers();
    if (!L?.objs || L.objs.destroyed) { detach(objs); detach(fx); key = ""; cpuMs += performance.now() - t0; return; }
    const k = `${viewT.pivotX},${viewT.pivotY},${viewT.zoom},${viewT.posX},${viewT.posY},${sw},${sh},${pad},${rev},${v.d.light}`;
    if (objs.filter?.detail === "self") objs.filter.artPx = artPx * Math.max(1e-3, viewT.zoom);
    if (k !== key || L.objs !== objs.on) {
      key = k;
      const zoom = Math.max(1e-3, viewT.zoom);
      bounds = link.bounds(viewScene(viewT, { w: sw, h: sh }, pad / zoom)) ?? null;
      const area = bounds ? screenArea(bounds, viewT, { w: sw, h: sh }, pad) : null;
      // parallax only: damage on flat ground (and that far around) would not change at all
      const map = host.mapRect();
      flat = !!area && !v.d.light && !!v.blocks && flatUnder(v.blocks, v.info.w, v.info.h, bounds, map, cap / zoom + 2, hByte(v.info.ground, v.info.lo));
      if (area && !flat) attach(objs, L.objs, area); else detach(objs);
    }
    // the effects layer: only while an entry plays (and a moment after), over the whole screen
    const now = performance.now();
    if (L.fx && !L.fx.destroyed && link.entering?.()) fx.until = now + FX_TAIL_MS;
    if (L.fx && !L.fx.destroyed && now < fx.until) attach(fx, L.fx, { x: 0, y: 0, w: sw, h: sh });
    else detach(fx);
    cpuMs += performance.now() - t0;
  }

  /** The weather's ground layer (moinen-maps api.weather.depthLink v1): draped over the scene rect in view unless all of it is flat. */
  function syncWeather(viewT, sw, sh, cap, pad) {
    const W = globalThis.CONFIG?.moinensMapParallax?.noWeatherDrape ? null : weatherLinkOf();
    const G = W?.layers()?.ground ?? null;
    if (!G || G.destroyed) { detach(wx); wx.key = ""; return; }
    const B = (typeof W.bounds === "function" ? W.bounds() : null) ?? host.mapRect();
    const k = `${viewT.pivotX},${viewT.pivotY},${viewT.zoom},${viewT.posX},${viewT.posY},${sw},${sh},${pad},${v.d.light},${B.x},${B.y},${B.w},${B.h},${v.depthRev | 0}`;
    if (k !== wx.key || G !== wx.last) {
      wx.key = k; wx.last = G;
      const zoom = Math.max(1e-3, viewT.zoom), screen = { w: sw, h: sh };
      wx.areaR = screenArea(B, viewT, screen, pad);
      // parallax only: nothing raised (or dug) under the part of the scene in view (and the lean's reach around it)
      const vs = viewScene(viewT, screen, 0), x0 = Math.max(vs.x, B.x), y0 = Math.max(vs.y, B.y);
      const r = { x: x0, y: y0, w: Math.min(vs.x + vs.w, B.x + B.w) - x0, h: Math.min(vs.y + vs.h, B.y + B.h) - y0 };
      wx.flat = !wx.areaR || !(r.w > 0 && r.h > 0) || (!v.d.light && !!v.blocks && flatUnder(v.blocks, v.info.w, v.info.h, r, host.mapRect(), cap / zoom + 2, hByte(v.info.ground, v.info.lo)));
    }
    if (wx.areaR && !wx.flat) {
      attach(wx, G, wx.areaR);
      wx.filter.linear = true;
      if (Number.isInteger(W.blend)) wx.filter.blendMode = W.blend;
      wx.frames++;
    } else detach(wx);
  }

  // ---------------------------------------------------------------- flatten

  /** The hole set to send with the load job (null: none / no link). Remembered as applied once the load comes back. */
  function holesForLoad(w, h) {
    if (hidden()) return null;
    const H = link.holes?.();
    if (!H?.mask?.length) return null;
    const cells = holeCells(H.mask);
    if (!cells.some((x) => x)) return null;
    const geo = { mpx: H.mpx, ox: H.ox, oy: H.oy }, map = host.mapRect(), sigma = slopeSigma(w, h), rim = rimOf(w), rch = reachOf(H), rubble = rubbleOf(w);
    artOf(H);
    // the drawn shape over the rect the worker's patch reads (with the slope's reach: the light may be on)
    const t0 = performance.now();
    const { read } = patchRects({ tw: w, th: h, geo, map, change: holeDiff(null, cells, H.mw), sigma, rim, slope: true, reach: rch, rubble });
    const shape = read.w > 0 && read.h > 0 ? shapeOf(texelsToScene(read, map, w, h)) : null;
    loadShapeMs = performance.now() - t0;
    return { cells, mw: H.mw, mh: H.mh, geo, map, sigma, rim, rubble, reach: rch, shape };
  }
  let loadShapeMs = 0;
  /** The load job came back (main.mjs load): what it flattened is what the depth holds. */
  function loaded(job, r) {
    pristine = r.pristine ?? null;
    applied = job ? job.cells : null;
    geo = job ? { mw: job.mw, mh: job.mh, ...job.geo } : null;
    lastPatch = r.holeMs !== undefined ? { ms: r.holeMs, texels: r.holeTexels ?? 0, at: "load", shapeMs: loadShapeMs, shape: !!job?.shape } : null;
  }

  function changed() {
    rev++;
    check();
  }

  /** Compare the shown holes with what the depth holds; patch now, or when the new crater's entry starts. */
  async function check() {
    if (!live()) return;
    if (busy) { again = true; return; }
    clearTimeout(timer); timer = 0;
    const H = link.holes?.();
    reachOf(H); artOf(H);
    const target = H?.mask?.length && !hidden() ? holeCells(H.mask) : null;
    const g2 = H ? { mw: H.mw, mh: H.mh, mpx: H.mpx, ox: H.ox, oy: H.oy } : geo;
    const sameGeo = !geo || !g2 || (geo.mw === g2.mw && geo.mh === g2.mh && geo.mpx === g2.mpx && geo.ox === g2.ox && geo.oy === g2.oy);
    let from = applied;
    if (!sameGeo && applied) {
      // the mask grid itself changed (scene resized): give back everything, then flatten on the new grid
      await apply(null, { x0: 0, y0: 0, x1: geo.mw - 1, y1: geo.mh - 1 }, geo);
      from = null;
      if (!live()) return;
    }
    const diff = holeDiff(from, target, g2?.mw ?? 1);
    if (!diff) return;
    const now = performance.now(), start = Number(H?.start) || 0;
    if (diff.added && start > now + 16) {
      // a crater that has not started its entry yet: it flattens with its flash, not while it was painted / baked
      if (diff.removed) { const keep = holesBoth(from, target), d2 = holeDiff(from, keep, g2.mw); if (d2) await apply(keep, d2, g2); }
      if (live()) timer = setTimeout(check, Math.min(15000, start - performance.now()));
      return;
    }
    await apply(target, diff, g2);
  }

  /** Patch the depth (and slope) over the changed cells `change` to show hole set `cells` (null = none) on grid `g`. */
  async function apply(cells, change, g) {
    busy = true;
    try {
      const t0 = performance.now(), base = v.base, slope = v.slopeBase, detail = v.detailBase ?? null, tw = v.info.w, th = v.info.h;
      pristine ??= { q: base.resource.data.slice(), g: slope ? slope.resource.data.slice() : null, dt: detail ? detail.resource.data.slice() : null };
      // the first pit of this depth: every live byte goes to the signed code (from the untouched copy, which has no holes: the
      // patch then covers every hole of `cells`)
      const lo0 = v.info.lo ?? 0, lo = hasPit(cells) ? Math.min(lo0, pitCode(v.info.ground)) : lo0, recode = lo < lo0;
      if (recode) change = holeDiff(null, cells, g.mw);
      const P = patchJob({
        q: pristine.q, g: slope ? pristine.g : null, dt: detail ? pristine.dt : null, tw, th, cells, mw: g.mw, mh: g.mh, geo: g, map: host.mapRect(), change,
        ground: v.info.ground, hi: v.info.hMax ?? 1, lo, sigma: slopeSigma(tw, th), rim: rimOf(tw), rubble: rubbleOf(tw), reach,
        shapeOf: cells ? shapeOf : null
      });
      if (!(P.write.w > 0 && P.write.h > 0)) { applied = cells; geo = g; return; }
      const r = await host.runJob("patch", P.job);
      if (current !== api || v.base !== base || (v.info.lo ?? 0) !== lo0) return;
      const all = { x: 0, y: 0, w: tw, h: th };
      if (recode) {
        const lut = codeLut(lo), q = base.resource.data, q0 = pristine.q;
        for (let i = 0; i < q.length; i++) q[i] = lut[q0[i]];
        if (slope && pristine.g) slope.resource.data.set(pristine.g);
        v.info.lo = lo;
      }
      writeRect(base.resource.data, tw, P.write, r.q);
      host.uploadRect(canvas.app.renderer, base, recode ? all : P.write);
      if (slope && r.g) { writeRect(slope.resource.data, tw, P.write, r.g, 2); host.uploadRect(canvas.app.renderer, slope, recode ? all : P.write); }
      if (detail && r.dt && v.detailBase === detail) { writeRect(detail.resource.data, tw, P.write, r.dt, 2); host.uploadRect(canvas.app.renderer, detail, P.write); }
      updateBlocks(v.blocks, base.resource.data, tw, th, recode ? all : P.write);
      // a pit below everything so far: the march range reaches it at once (and keeps it: v.pitLow, until the next load)
      if (r.low !== null) { const h = r.low; if (!(v.pitLow <= h)) v.pitLow = h; if (h < v.info.hMin) v.info.hMin = h; }
      for (const e of v.tiles?.values() ?? []) e.key = "";   // (raised tiles: their height is read again)
      v.depthRev = (v.depthRev | 0) + 1;                     // (tokens standing still: the height under them is read again)
      applied = cells; geo = g;
      patches++; patchMs += performance.now() - t0;
      lastPatch = { ms: performance.now() - t0, texels: r.holes, rect: P.write, at: "live", shapeMs: P.shapeMs, shape: !!cells && typeof link.shape === "function" && !globalThis.CONFIG?.moinensMapParallax?.noShape };
    } catch (e) {
      console.warn("moinens-map-parallax | flatten", e);
    } finally {
      busy = false;
      if (again) { again = false; queueMicrotask(check); }
      else if (pending) queueMicrotask(flushPending);
    }
  }

  // ---------------------------------------------------------------- the tower (main.mjs writeBase / writeSlope)

  /** The base bytes kept under the craters ({q, g}), or null when no crater ever flattened this depth. */
  const pristineOf = () => pristine;
  /** Texel rect -> the mask cells it covers (inclusive, clipped), or null. */
  function cellsOf(r) {
    if (!geo) return null;
    const map = host.mapRect(), kx = map.w / v.info.w, ky = map.h / v.info.h;
    const c = (sx, n) => Math.min(n - 1, Math.max(0, Math.floor(sx)));
    const x0 = c((map.x + r.x * kx - geo.ox) / geo.mpx, geo.mw), x1 = c((map.x + (r.x + r.w) * kx - geo.ox) / geo.mpx, geo.mw);
    const y0 = c((map.y + r.y * ky - geo.oy) / geo.mpx, geo.mh), y1 = c((map.y + (r.y + r.h) * ky - geo.oy) / geo.mpx, geo.mh);
    return { x0, y0, x1, y1 };
  }
  /** Does a crater the depth holds now lie in texel rect r? */
  function holesIn(r) {
    if (!applied || !geo) return false;
    const c = cellsOf(r);
    if (!c) return false;
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (applied[y * geo.mw + x]) return true;
    return false;
  }
  /** The base changed in texel rect r under craters: patch it again from the base (after the job in flight). */
  function repatch(r) {
    pending = pending ? { x: Math.min(pending.x, r.x), y: Math.min(pending.y, r.y), w: Math.max(pending.x + pending.w, r.x + r.w) - Math.min(pending.x, r.x), h: Math.max(pending.y + pending.h, r.y + r.h) - Math.min(pending.y, r.y) } : { ...r };
    if (!busy) flushPending();
  }
  function flushPending() {
    if (!pending || busy || !live()) return;
    const c = cellsOf(pending);
    pending = null;
    if (c && applied && geo) apply(applied, c, { mw: geo.mw, mh: geo.mh, mpx: geo.mpx, ox: geo.ox, oy: geo.oy });
  }

  /** An area's drawn outline became known after it was patched (moinen-maps "shaped", scene px rect): patch it again. */
  function shaped(rect) {
    if (!live() || !rect || !applied) return;
    const map = host.mapRect(), tw = v.info.w, th = v.info.h, kx = tw / map.w, ky = th / map.h;
    const x0 = Math.max(0, Math.floor((rect.x - map.x) * kx)), y0 = Math.max(0, Math.floor((rect.y - map.y) * ky));
    const x1 = Math.min(tw, Math.ceil((rect.x + rect.w - map.x) * kx)), y1 = Math.min(th, Math.ceil((rect.y + rect.h - map.y) * ky));
    const r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    if (r.w > 0 && r.h > 0 && holesIn(r)) repatch(r);
  }

  /** The view went live: holes that changed while the depth was loading. */
  function wentLive() { check(); }

  function destroy() {
    clearTimeout(timer);
    detachAll();
    showDrawing();
    for (const s of [objs, fx, wx]) { try { s.filter?.destroy(); } catch { /* gone */ } s.filter = null; }
    if (current === api) current = null;
  }

  function status() {
    let n = 0;
    if (applied) for (let i = 0; i < applied.length; i++) n += applied[i];
    return {
      objs: !!objs.on, fx: !!fx.on,
      weather: { on: !!wx.on, flat: wx.flat, area: wx.on ? { x: wx.area.x, y: wx.area.y, w: wx.area.width, h: wx.area.height } : null, frames: wx.frames, link: !!weatherLinkOf() }, area: objs.on ? { x: objs.area.x, y: objs.area.y, w: objs.area.width, h: objs.area.height } : null,
      bounds, flat, holes: n, patches, patchMs, lastPatch, pristine: !!pristine, cpuMs, applies: (objs.filter?.applies ?? 0) + (fx.filter?.applies ?? 0) + (wx.filter?.applies ?? 0),
      hidden: hidden(), drawingHidden: !!hid
    };
  }

  /** A patch job is in flight: its result (from the base as it was) lands over its whole rect later (main.mjs writeBase). */
  const inFlight = () => busy;
  const api = { sync, holesForLoad, loaded, changed, shaped, wentLive, detachAll, destroy, status, pristine: pristineOf, holesIn, repatch, inFlight };
  current = api;
  return api;
}
