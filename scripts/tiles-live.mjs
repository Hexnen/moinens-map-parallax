// Tiles on the live view (tiles.mjs): before each render, the tiles that need it carry their own tile filter. C7 (2026-11-30):
// split out of main.mjs (its "tiles" section; the prerender hook, mapRect and the moinen-maps link stay there).
import { MODULE_ID } from "./main.mjs";
import { capPx, hByte } from "./core.mjs";
import { program, tileFilterClass, warmProgram } from "./filter.mjs";
import { tileOptedOut, tileSceneRect, tileWanted, tilePadding, isRaised, raisedHeight, flatUnder } from "./tiles.mjs";
import { createTileDetails } from "./tile-detail.mjs";

/**
 * deps = { current(v): is `v` the live view, live(v): is `v` still the view of the current start, needed(v): `v` wants its
 * programs in PIXI now (main.mjs needsPrograms), frameState(), detailOn(): the
 * light's surface texture is on (main.mjs detailLook), runJob, urlOf, uploadBytes (tile-detail.mjs) }.
 */
export function createTilesLive({ current, live, needed, frameState, detailOn, runJob, urlOf, uploadBytes }) {
  /** The light's surface texture on tiles and on moinen-maps' layers (the map's) for view `v`. */
  const detailFor = (v) => !!(v.d.light && detailOn());

  /** Link the tile program(s) in the background (once per view); tile filters (and the drape's) wait for them. */
  function warmTiles(v) {
    if (v.tileLinkP) return;
    const isLive = () => live(v), t0 = performance.now(), r = canvas.app.renderer;
    // (the surface texture: the tiles' own, the map's under moinen-maps' weather ground, the damage's own relief; off: only the plain
    // tile program, as before)
    // (and with the light on, the unlit one too: moinen-maps' map elements that are not lit - a multiply drape, maps.mjs - draw with it;
    // left out, PIXI compiled it in their first frame, 80-105 ms on a fresh profile, cold stall 2026-12-06)
    const ps = [program(v.d.light, true), ...(v.d.light ? [program(false, true)] : []),
      ...(detailFor(v) ? [program(true, true, "tile"), program(true, true, "map"), program(true, true, "self")] : [])];
    // (PIXI takes them over with the map's program, once the depth is on the GPU: filter.mjs warmProgram)
    const ready = () => needed(v);
    v.tileLinkP = Promise.all(ps.map((p) => warmProgram(r, p, isLive, { ready }).catch(() => false)))
      .finally(() => { v.tileLinked = true; v.times.tileLink = performance.now() - t0; });
  }

  const isTileOff = (tile) => tileOptedOut(tile?.document?.flags?.[MODULE_ID]);

  /**
   * Before each render: tiles that are visible, not opted out, over the map and on screen carry their own tile filter; the rest
   * have none (a tile off screen or opted out costs nothing). The tile filters read the frame's shared state (frameState).
   */
  function syncTiles(v) {
    if (!current(v) || v.phase !== "live" || !v.filter || v.hold) return;
    const placeables = canvas.tiles?.placeables ?? [];
    const tiles = v.tiles;
    if (!placeables.length && !tiles.size) return;
    if (!v.tileLinked) { warmTiles(v); return; }
    const t0 = performance.now();
    const r = canvas.app.renderer, sw = r.screen.width, sh = r.screen.height, st = canvas.stage;
    const viewT = { pivotX: st.pivot.x, pivotY: st.pivot.y, zoom: st.scale.x, posX: st.position.x, posY: st.position.y };
    const dims = canvas.dimensions, map = dims?.sceneRect ?? { x: 0, y: 0, width: dims?.width ?? 0, height: dims?.height ?? 0 };
    const mapR = { x: map.x, y: map.y, w: map.width, h: map.height };
    // (padding from the settings, not frameState: that is read in the filters' apply, after the transforms of this frame)
    const cap = v.d.parallax || v.parLin > 0 ? capPx(v.d.cap, sw, sh) : 0, pad = tilePadding(cap);
    // parallax only: a tile on flat ground (and that far around) would not change at all; it gets no filter
    const flatSkip = !v.d.light && v.blocks, margin = cap / Math.max(1e-3, viewT.zoom) + 2, groundQ = hByte(v.info.ground, v.info.lo);
    const seen = v.tileSeen ??= new Set(), present = v.tilePresent ??= new Set();
    seen.clear(); present.clear();
    // the tiles' own surface texture (tile-detail.mjs): only with the light and the switch on, only once a tile asks for it
    const details = detailFor(v) && v.slopeTex ? (v.tileDetails ??= createTileDetails({ runJob, urlOf, uploadBytes })) : null;
    const grid = dims?.size ?? 100;
    details?.step(r);
    let n = 0;
    for (const tile of placeables) {
      const mesh = tile.mesh;
      if (!mesh || mesh.destroyed) { present.add(tile.document?.id ?? tile.id); continue; }
      const vis = mesh.visible && mesh.renderable !== false && tile.visible !== false;
      const doc = tile.document, rect = tileSceneRect(doc);
      const want = tileWanted({ visible: vis, optOut: isTileOff(tile), sceneRect: rect }, mapR, { w: sw, h: sh }, viewT)
        && !(flatSkip && !isRaised(doc?.elevation, canvas.level?.elevation?.bottom ?? 0) && flatUnder(v.blocks, v.info.w, v.info.h, rect, mapR, margin, groundQ));
      const id = tile.document?.id ?? tile.id;
      present.add(id);
      let e = tiles.get(id);
      if (!want) { if (e?.mesh) detachTile(e); continue; }
      const dTex = details ? details.forTile(id, doc, mesh, grid) : null;
      if (e && e.dTex !== dTex) {
        // (its picture's texture arrived or changed: the same tile with the other program)
        if (e.mesh) detachTile(e);
        try { e.filter.destroy(); } catch { /* gone */ }
        e = null; tiles.delete(id);
      }
      if (!e) { e = { filter: new (tileFilterClass())(v.depthTex, v.info, frameState, v.slopeTex, dTex, "tile"), mesh: null, dTex }; tiles.set(id, e); }
      seen.add(id);
      e.filter.padding = pad;
      // raised tiles (above the level's floor, e.g. roofs) move as one rigid plane at the highest map point under them
      const key = `${rect.x},${rect.y},${rect.w},${rect.h},${doc?.elevation}`;
      if (e.key !== key) {
        e.key = key;
        e.filter.tileH = isRaised(doc?.elevation, canvas.level?.elevation?.bottom ?? 0)
          ? raisedHeight(v.base.resource.data, v.info.w, v.info.h, rect, mapR, v.info.ground, undefined, v.info.lo) : -1;
      }
      if (e.mesh !== mesh || !mesh.filters?.includes(e.filter)) attachTile(e, mesh);
      n++;
    }
    // tiles that went away (deleted, or no longer in the list)
    if (tiles.size > n) {
      for (const [id, e] of tiles) {
        if (seen.has(id)) continue;
        if (e.mesh) detachTile(e);
        if (!present.has(id)) { try { e.filter.destroy(); } catch { /* gone */ } tiles.delete(id); v.tileDetails?.release(id); }
      }
    }
    v.tileCount = n;
    v.tileCpuMs = (v.tileCpuMs ?? 0) + performance.now() - t0;
  }

  function attachTile(e, mesh) {
    if (e.mesh && e.mesh !== mesh) detachTile(e);
    e.mesh = mesh;
    e.filter.mesh = mesh;
    const list = (mesh.filters ?? []).filter((f) => f !== e.filter);
    mesh.filters = [e.filter, ...list];
  }

  function detachTile(e) {
    const mesh = e.mesh;
    if (mesh && !mesh.destroyed && mesh.filters?.includes(e.filter)) {
      const rest = mesh.filters.filter((f) => f !== e.filter);
      mesh.filters = rest.length ? rest : null;
    }
    e.mesh = null;
    e.filter.mesh = null;
  }

  function detachTiles(v) {
    if (!v?.tiles) return;
    for (const e of v.tiles.values()) { detachTile(e); try { e.filter.destroy(); } catch { /* gone */ } }
    v.tiles.clear();
    v.tileDetails?.destroy();
    v.tileDetails = null;
  }

  return { warmTiles, syncTiles, attachTile, detachTile, detachTiles };
}
