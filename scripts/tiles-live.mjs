// Tiles on the live view (tiles.mjs): before each render, the tiles that need it carry their own tile filter. C7 (2026-11-30):
// split out of main.mjs (its "tiles" section; the prerender hook, mapRect and the moinen-maps link stay there).
import { MODULE_ID } from "./main.mjs";
import { capPx } from "./core.mjs";
import { program, tileFilterClass } from "./filter.mjs";
import { tileOptedOut, tileSceneRect, tileWanted, tilePadding, isRaised, raisedHeight, flatUnder } from "./tiles.mjs";
import { warmProgram } from "./gl-warm.mjs";

/** deps = { current(v): is `v` the live view, live(v): is `v` still the view of the current start, frameState() }. */
export function createTilesLive({ current, live, frameState }) {
  /** Link the tile program in the background (once per view); tile filters wait for it. */
  function warmTiles(v) {
    if (v.tileLinkP) return;
    const isLive = () => live(v), t0 = performance.now();
    v.tileLinkP = warmProgram(canvas.app.renderer, program(v.d.light, true), isLive).catch(() => false)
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
    const flatSkip = !v.d.light && v.blocks, margin = cap / Math.max(1e-3, viewT.zoom) + 2, groundQ = Math.round(v.info.ground * 255);
    const seen = v.tileSeen ??= new Set(), present = v.tilePresent ??= new Set();
    seen.clear(); present.clear();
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
      if (!e) { e = { filter: new (tileFilterClass())(v.depthTex, v.info, frameState, v.slopeTex), mesh: null }; tiles.set(id, e); }
      seen.add(id);
      e.filter.padding = pad;
      // raised tiles (above the level's floor, e.g. roofs) move as one rigid plane at the highest map point under them
      const key = `${rect.x},${rect.y},${rect.w},${rect.h},${doc?.elevation}`;
      if (e.key !== key) {
        e.key = key;
        e.filter.tileH = isRaised(doc?.elevation, canvas.level?.elevation?.bottom ?? 0)
          ? raisedHeight(v.base.resource.data, v.info.w, v.info.h, rect, mapR, v.info.ground) : -1;
      }
      if (e.mesh !== mesh || !mesh.filters?.includes(e.filter)) attachTile(e, mesh);
      n++;
    }
    // tiles that went away (deleted, or no longer in the list)
    if (tiles.size > n) {
      for (const [id, e] of tiles) {
        if (seen.has(id)) continue;
        if (e.mesh) detachTile(e);
        if (!present.has(id)) { try { e.filter.destroy(); } catch { /* gone */ } tiles.delete(id); }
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
  }

  return { warmTiles, syncTiles, attachTile, detachTile, detachTiles };
}
