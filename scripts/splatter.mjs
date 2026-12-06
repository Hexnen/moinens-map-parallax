// Splatter (theripper93's module "splatter", GPL-3.0) x this module (and moinen-maps' destruction). Loaded by main.mjs only when
// Splatter is active; nothing here edits Splatter: it reads Splatter's own objects and adapts what this module draws around them.
// Without Splatter this file is never imported; without moinen-maps the burial below simply never finds damage.
//
// How Splatter draws (splatter 7.1.2, scripts/BloodSplatter.js, TokenBlood.js):
//   - GROUND blood: canvas.primary.BloodSplatter.containerManager.containers, plain PIXI containers added straight to the primary
//     group (sortLayer TILES + 1, sort 1e100, `elevation` = the bleeding token's elevation: one container per elevation, for the
//     Levels module's floors). A splat is a child container at the token's centre (scene px) holding `violence` blood sprites (288 px
//     SVGs, anchor 0.5, random rotation and scale) and, with "walls block blood", a wall-sight mask. Not saved: a scene change clears it.
//   - TOKEN blood: an overlay container added as a CHILD of token.mesh (drawn with the token's picture, masked by its alpha).
//
// What this file does (the owner's request 2026-12-06, "blood as part of our world"):
//   1. DRAPE (per client, per frame, like moinen-maps' weather ground in drape.mjs): each container of ground blood carries ONE tile
//      filter in container mode (filter.mjs, the shared slot handling in filter-slot.mjs) over the screen rect of its splats. A splat
//      on a roof leans with the roof, a roof that leans over the street hides the blood under it, the cursor light shades it like the
//      map; the tilt-shift (one filter on the whole primary group) then blurs it at the height of the surface it lies on. No filter
//      when no splat is in view, or (parallax only) when everything under them is flat ground. Token blood needs nothing: it is a
//      child of the token's mesh, so it rides the token's parallax shift and lift (tokens-live.mjs sets the mesh pivot).
//   2. FLOOR: blood of a token flying within the viewed level (elevation above the level's floor) is moved into the floor's container
//      (Splatter's own getContainer): it fell onto the surface under the token. Left alone when the Levels module is active.
//   3. BURIAL (moinen-maps' destruction, read-only api.destruction.depthLink v1 holes()): each splat remembers the damage levels under
//      its core when it was spilled. When at least BURY_SHARE of that core then lies on ground that broke away (level 2 broken or 3
//      crater: blast, collapse, flood, any damage that replaced the ground) the splat goes with its ground (hidden, not deleted);
//      undone or erased damage gives it back. Blood spilled onto damage that is already there stays (it lies on the rubble, draped into
//      the pit). A crater whose entry has not started yet takes the blood with its flash, not before (holes().start). Cracks (level 1)
//      keep the blood. Hidden splats stay in Splatter's lists (its clean-up and "save blood to tile" still see them).
//
// Switches for A/B checks (this page only): CONFIG.moinensMapParallax.splatter = { drape: false, floor: false, bury: false }.
import { splatRadius, splatBounds, corePoints, levelsAt, buried, floorOf } from "./splatter-core.mjs";
import { newSlot, attachSlot, detachSlot } from "./filter-slot.mjs";
import { capPx, hByte } from "./core.mjs";
import { tilePadding, flatUnder } from "./tiles.mjs";
import { screenArea, viewScene } from "./drape-core.mjs";
import { linkOf } from "./drape.mjs";

export const SPLATTER_ID = "splatter";
const HOOKED = Symbol.for("moinens-map-parallax.splatterHooked");
const BORN = Symbol.for("moinens-map-parallax.splatBorn");
const BURIED = Symbol.for("moinens-map-parallax.splatBuried");
/** A crater's entry this far ahead (ms) is waited for before its blood is buried (as drape.mjs check). */
const AHEAD_MS = 16;

const opt = (k) => globalThis.CONFIG?.moinensMapParallax?.splatter?.[k] !== false;

/**
 * host = { MODULE_ID, frameState, tileFilterClass, warmTiles(v), mapRect() } (main.mjs). Returns { sync(v) before each render of a
 * live view, stop() when the view stops, status() }.
 */
export function createSplatter(host) {
  const watched = new Set();   // Splatter's containers this page listens to
  const slots = new Map();     // container -> its filter slot (filter-slot.mjs) + bounds / area cache
  let slotView = null, timer = 0;
  const stats = { moved: 0, buried: 0, unburied: 0, checks: 0, cpuMs: 0, frames: 0 };

  const manager = () => globalThis.canvas?.primary?.BloodSplatter?.containerManager ?? null;
  const isSplatter = (c) => !!manager()?.containers?.includes(c);
  const levelsModule = () => !!game.modules.get("levels")?.active;
  const level = () => { const e = canvas?.level?.elevation; return e ? { bottom: Number(e.bottom), top: Number(e.top) } : null; };

  /** A splat's place and radius (scene px): its own position, its blood sprites' sizes (splatter-core splatRadius). */
  function geomOf(s) {
    const b = s[BORN];
    if (b) return b;
    const sprites = [];
    for (const ch of s.children ?? []) {
      if (ch.isMask || !(ch instanceof PIXI.Sprite)) continue;
      const o = ch.texture?.valid ? ch.texture.orig : null;
      sprites.push({ scale: Math.max(Math.abs(ch.scale.x), Math.abs(ch.scale.y)), size: o ? Math.max(o.width, o.height) : 0 });
    }
    return { x: s.x, y: s.y, r: splatRadius(sprites) };
  }

  // ---------------------------------------------------------------- watching Splatter's containers

  function hookPrimary() {
    const p = globalThis.canvas?.primary;
    if (!p || p[HOOKED]) return;
    p[HOOKED] = true;
    // (Splatter sets the container's elevation and pushes it to its list right after addChild: read them a microtask later)
    p.on("childAdded", (c) => queueMicrotask(() => { if (isSplatter(c)) adopt(c); }));
  }
  function adopt(c) {
    if (watched.has(c) || c.destroyed) return;
    watched.add(c);
    c.on("childAdded", (s) => queueMicrotask(() => placed(s, c)));
    c.once("destroyed", () => forget(c));
    for (const s of [...c.children]) placed(s, c);
  }
  function forget(c) {
    watched.delete(c);
    const sl = slots.get(c);
    if (sl) { detachSlot(sl); try { sl.filter?.destroy(); } catch { /* gone */ } slots.delete(c); }
  }
  /** A new splat in container `c`: remember the damage under it, then (flying token) down to the floor. */
  function placed(s, c) {
    if (!s || s.destroyed || s.parent !== c || s.isMask) return;
    if (!s[BORN]) {
      const g = geomOf(s), pts = corePoints(g.x, g.y, g.r);
      s[BORN] = { x: g.x, y: g.y, r: g.r, pts, lv: levelsAt(pts, holes()) };
    }
    if (!opt("floor")) return;
    const f = floorOf(c.elevation, level(), levelsModule());
    if (f === null) return;
    const g = manager()?.getContainer?.(f);
    if (g && g !== c && !g.destroyed) { g.addChild(s); stats.moved++; if (!watched.has(g) && isSplatter(g)) adopt(g); }
  }

  // ---------------------------------------------------------------- burial (moinen-maps' destruction)

  const holes = () => { try { return linkOf()?.holes?.() ?? null; } catch { return null; } };

  function check() {
    clearTimeout(timer); timer = 0;
    if (!watched.size) return;
    stats.checks++;
    const on = opt("bury"), H = on ? holes() : null, now = performance.now(), start = Number(H?.start) || 0;
    if (on && start > now + AHEAD_MS) { timer = setTimeout(check, Math.min(15000, start - now)); return; }
    for (const c of watched) {
      if (c.destroyed) continue;
      for (const s of c.children) {
        const b = s[BORN];
        if (!b || s.destroyed) continue;
        const bur = on && buried(b.lv, levelsAt(b.pts, H));
        if (bur === !!s[BURIED]) continue;
        s[BURIED] = bur; s.visible = !bur;
        if (bur) stats.buried++; else stats.unburied++;
      }
    }
  }
  Hooks.on("moinenMapsDepthLink", (kind) => { if (kind === "shown") check(); });
  Hooks.on("moinenMapsDestruction", (kind) => { if (kind === "loaded" || kind === "gone") check(); });
  Hooks.on("canvasReady", () => { dropSlots(); slots.clear(); watched.clear(); clearTimeout(timer); hookPrimary(); });
  if (globalThis.canvas?.ready) hookPrimary();

  // ---------------------------------------------------------------- drape (before each render of a live view)

  function filterOf(sl, v) {
    if (!sl.filter) {
      // (the map's surface texture under it, as the weather's ground: blood is a thin film on the map)
      sl.filter = new (host.tileFilterClass())(v.depthTex, v.info, host.frameState, v.slopeTex, v.detailTex ?? null, "map");
      sl.filter.container = true;
      sl.filter.padding = 0;
    }
    return sl.filter;
  }
  function detachAll() { for (const sl of slots.values()) detachSlot(sl); }
  /** Filters made on another view's depth go (a new view, the view stopped). */
  function dropSlots() {
    for (const sl of slots.values()) { detachSlot(sl); try { sl.filter?.destroy(); } catch { /* gone */ } sl.filter = null; sl.key = ""; }
    slotView = null;
  }

  function sync(v) {
    if (slotView && slotView !== v) dropSlots();
    if (!watched.size) return;
    const live = v && v.phase === "live" && v.filter && !v.hold && v.depthTex && v.info && opt("drape");
    if (!live) { detachAll(); return; }
    if (!v.tileLinked) { host.warmTiles(v); return; }
    const t0 = performance.now();
    slotView = v;
    const r = canvas.app.renderer, sw = r.screen.width, sh = r.screen.height, st = canvas.stage;
    const viewT = { pivotX: st.pivot.x, pivotY: st.pivot.y, zoom: st.scale.x, posX: st.position.x, posY: st.position.y };
    const par = v.d.parallax || v.parLin > 0, cap = par ? capPx(v.d.cap, sw, sh) : 0, pad = tilePadding(cap), zoom = Math.max(1e-3, viewT.zoom);
    const vk = `${viewT.pivotX},${viewT.pivotY},${viewT.zoom},${viewT.posX},${viewT.posY},${sw},${sh},${pad},${v.d.light},${v.depthRev | 0}`;
    for (const c of watched) {
      if (c.destroyed || !c.parent) { forget(c); continue; }
      let sl = slots.get(c);
      if (!sl) slots.set(c, (sl = newSlot({ key: "", bk: "", bounds: null, areaR: null, flat: false })));
      const n = c.children.length, last = c.children[n - 1];
      const bk = n ? `${n}:${last.x},${last.y}:${c.children[0].x},${c.children[0].y}` : "0";
      if (bk !== sl.bk) { sl.bk = bk; sl.bounds = splatBounds(c.children.map(geomOf)); sl.key = ""; }
      if (vk !== sl.key) {
        sl.key = vk;
        sl.areaR = sl.bounds ? screenArea(sl.bounds, viewT, { w: sw, h: sh }, pad) : null;
        // parallax only: blood on flat ground (and that far around) would not change at all
        sl.flat = !!sl.areaR && !v.d.light && !!v.blocks
          && flatUnder(v.blocks, v.info.w, v.info.h, sl.bounds, host.mapRect(), cap / zoom + 2, hByte(v.info.ground, v.info.lo));
      }
      if (sl.areaR && !sl.flat) attachSlot(sl, filterOf(sl, v), c, sl.areaR); else detachSlot(sl);
    }
    stats.frames++;
    stats.cpuMs += performance.now() - t0;
  }

  function status() {
    let splats = 0, hidden = 0;
    for (const c of watched) for (const s of c.children) { splats++; if (s[BURIED]) hidden++; }
    const on = [...slots.values()].filter((sl) => sl.on);
    return {
      containers: watched.size, splats, buried: hidden, draped: on.length,
      areas: on.map((sl) => ({ x: sl.area.x, y: sl.area.y, w: sl.area.width, h: sl.area.height })),
      flat: [...slots.values()].filter((sl) => sl.flat).length, link: !!linkOf(), ...stats
    };
  }

  const api = { sync, stop: dropSlots, status, check };
  const mod = game.modules.get(host.MODULE_ID);
  if (mod?.api) mod.api.splatter = { status, check };
  return api;
}
