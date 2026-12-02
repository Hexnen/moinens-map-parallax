// Tiles under the module's effects (owner request 2026-11-28), pure parts (no PIXI, no Foundry; Node tests dev/test-tiles.mjs).
// A tile has no depth of its own: it is draped on the scene's depth under it. Its filter (filter.mjs tile program) runs the
// background's own lean and light over the scene depth at every screen pixel, so a tile on the floor stays glued to the floor
// and a tile over a raised object leans and is lit like that object; tile and background share one displacement field (no
// seams, no swimming). These helpers pick which tiles get a filter this frame (visible, not opted out, over the map, on screen)
// and build the screen px -> map uv matrix of the background mesh that the tile program needs.
import { byteH } from "./core.mjs";

/** The per-tile opt-out flag (tile configuration, Appearance tab). */
export const TILE_OFF_KEY = "tileOff";
/** Extra screen px around the screen inside which tiles keep their filter (a tile panned in is filtered on its first frame). */
export const TILE_MARGIN_PX = 64;

/** Has this tile been opted out (flags of the module on the tile document)? Only a real `true` counts. */
export const tileOptedOut = (moduleFlags) => !!moduleFlags && typeof moduleFlags === "object" && moduleFlags[TILE_OFF_KEY] === true;

/**
 * Axis-aligned bounds (scene px) of a tile document {x, y, width, height, rotation (deg), texture: {anchorX, anchorY}}. In v14
 * (x, y) is the tile's anchor point (default the centre: texture.anchorX / anchorY 0.5) and the tile turns about it. Negative
 * sizes count by their magnitude. @returns {{x, y, w, h}}
 */
export function tileSceneRect(doc) {
  const w = Math.abs(Number(doc?.width) || 0), h = Math.abs(Number(doc?.height) || 0);
  const px = Number(doc?.x) || 0, py = Number(doc?.y) || 0;
  const ax = Number.isFinite(Number(doc?.texture?.anchorX)) ? Number(doc.texture.anchorX) : 0.5;
  const ay = Number.isFinite(Number(doc?.texture?.anchorY)) ? Number(doc.texture.anchorY) : 0.5;
  const r = ((Number(doc?.rotation) || 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const lx = (u - ax) * w, ly = (v - ay) * h;
    const x = px + lx * c - ly * s, y = py + lx * s + ly * c;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Scene rect -> screen rect through the stage's view {pivotX, pivotY, zoom, posX, posY}: screen = (scene - pivot) zoom + pos
 * (Foundry's stage: position = the screen centre, pivot = the view centre).
 */
export function sceneToScreenRect(r, v) {
  const z = Number(v?.zoom) > 0 ? Number(v.zoom) : 1;
  return { x: (r.x - (v?.pivotX ?? 0)) * z + (v?.posX ?? 0), y: (r.y - (v?.pivotY ?? 0)) * z + (v?.posY ?? 0), w: r.w * z, h: r.h * z };
}

/** Do two rects {x, y, w, h} overlap (each grown by `margin`)? Touching edges do not count; empty rects never overlap. */
export function overlaps(a, b, margin = 0) {
  if (!(a?.w > 0 && a?.h > 0 && b?.w > 0 && b?.h > 0)) return false;
  return a.x - margin < b.x + b.w && b.x - margin < a.x + a.w && a.y - margin < b.y + b.h && b.y - margin < a.y + a.h;
}

/**
 * Should this tile carry the filter this frame? `tile` = {visible, optOut, sceneRect}; `map` = the scene's map rect (scene px);
 * `screen` = {w, h}; `view` = sceneToScreenRect's view. Off-map tiles have no depth under them (nothing to react to).
 */
export function tileWanted(tile, map, screen, view, margin = TILE_MARGIN_PX) {
  if (!tile?.visible || tile.optOut) return false;
  if (!overlaps(tile.sceneRect, map)) return false;
  return overlaps(sceneToScreenRect(tile.sceneRect, view), { x: 0, y: 0, w: screen.w, h: screen.h }, margin);
}

/**
 * Screen px -> texture uv of a sprite: the inverse of its world transform {a, b, c, d, tx, ty}, divided by the texture's
 * original size, plus the anchor (PIXI 7 calculateSpriteMatrix without the filter frame). For the background mesh this is
 * screen px -> map uv, the same uv at which the depth is read by the background filter. null when not invertible.
 */
export function screenToUv(wt, origW, origH, anchorX = 0, anchorY = 0) {
  const det = wt.a * wt.d - wt.b * wt.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12 || !(origW > 0) || !(origH > 0)) return null;
  const ia = wt.d / det, ib = -wt.b / det, ic = -wt.c / det, id = wt.a / det;
  const itx = (wt.c * wt.ty - wt.d * wt.tx) / det, ity = (wt.b * wt.tx - wt.a * wt.ty) / det;
  // u = (ia x + ic y + itx) / W + ax, v = (ib x + id y + ity) / H + ay
  return { a: ia / origW, b: ib / origH, c: ic / origW, d: id / origH, tx: itx / origW + anchorX, ty: ity / origH + anchorY };
}

/** Apply a {a, b, c, d, tx, ty} matrix to a point (PIXI convention: x' = a x + c y + tx, y' = b x + d y + ty). */
export const applyMat = (m, x, y) => ({ x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty });

/** Filter padding (screen px) for tile filters: the lean cap now (a displaced tile pixel lands at most this far out) + 2. */
export const tilePadding = (capPx) => (capPx > 0 ? Math.ceil(capPx) + 2 : 0);

/**
 * Is the tile raised (provisional owner decision): above the floor of its level (elevation > the level's bottom), like a roof
 * or an overhead tile. A raised tile is not draped: it moves and is lit as one rigid flat plane at the highest point of the
 * map under it (raisedHeight), so a roof never bends over the walls and floor below it. Tiles on the floor are draped.
 */
export const isRaised = (elevation, levelBottom = 0) => Number(elevation) > (Number.isFinite(Number(levelBottom)) ? Number(levelBottom) : 0);

/**
 * Highest depth (0..1) of the R8 heights `q` (w x h, map uv; live code `lo`, core.mjs byteH) inside a scene rect, given the map's scene rect; never below
 * `ground`. Sub-sampled to at most ~`budget` reads (the depth is smooth at that scale; runs once per tile and placement).
 */
export function raisedHeight(q, w, h, rect, mapRect, ground = 0, budget = 4096, lo = 0) {
  if (!q || !(w > 0) || !(h > 0) || !(mapRect?.w > 0) || !(mapRect?.h > 0)) return ground;
  const u0 = (rect.x - mapRect.x) / mapRect.w, v0 = (rect.y - mapRect.y) / mapRect.h;
  const u1 = (rect.x + rect.w - mapRect.x) / mapRect.w, v1 = (rect.y + rect.h - mapRect.y) / mapRect.h;
  const x0 = Math.max(0, Math.floor(u0 * w)), x1 = Math.min(w - 1, Math.ceil(u1 * w) - 1);
  const y0 = Math.max(0, Math.floor(v0 * h)), y1 = Math.min(h - 1, Math.ceil(v1 * h) - 1);
  if (x1 < x0 || y1 < y0) return ground;
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0 + 1) * (y1 - y0 + 1)) / budget)));
  let m = 0;
  for (let y = y0; y <= y1; y += step) for (let x = x0; x <= x1; x += step) if (q[y * w + x] > m) m = q[y * w + x];
  return Math.max(ground, byteH(m, lo));
}

/** Block size (depth texels) of the coarse max grid the worker bakes for the flat-floor test. */
export const BLOCK = 8;

/** Coarse max grid of R8 heights: each cell = the highest value in its BLOCK x BLOCK texels. @returns {{m: Uint8Array, mw, mh}} */
export function blockMax(q, w, h, B = BLOCK) {
  const mw = Math.ceil(w / B), mh = Math.ceil(h / B), m = new Uint8Array(mw * mh), n = new Uint8Array(mw * mh).fill(255);
  for (let y = 0; y < h; y++) {
    const row = (y / B | 0) * mw, o = y * w;
    for (let x = 0; x < w; x++) { const v = q[o + x], i = row + (x / B | 0); if (v > m[i]) m[i] = v; if (v < n[i]) n[i] = v; }
  }
  // m = the highest byte of each block, n = the lowest (pits below the ground lean too: painted ones, crater pits)
  return { m, n, mw, mh };
}

/**
 * Parallax only: is the map flat ground everywhere under a tile and `margin` scene px around it (the farthest a lean reads)?
 * Then the tile filter changes nothing (every shift is 0) and the tile needs none. Conservative: any raised (or sunk) texel in a
 * touched block counts (below the ground: more than one byte; a byte of floor noise moves < 0.2 px). `grid` = blockMax of the depth (w x h texels over the map's scene rect), `groundQ` = the ground byte.
 */
export function flatUnder(grid, w, h, rect, mapRect, margin, groundQ, B = BLOCK) {
  if (!grid?.m || !(mapRect?.w > 0) || !(mapRect?.h > 0)) return false;
  const tx = w / mapRect.w, ty = h / mapRect.h;
  const bx0 = Math.max(0, Math.floor(((rect.x - margin - mapRect.x) * tx) / B)), bx1 = Math.min(grid.mw - 1, Math.floor(((rect.x + rect.w + margin - mapRect.x) * tx) / B));
  const by0 = Math.max(0, Math.floor(((rect.y - margin - mapRect.y) * ty) / B)), by1 = Math.min(grid.mh - 1, Math.floor(((rect.y + rect.h + margin - mapRect.y) * ty) / B));
  for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) { const i = y * grid.mw + x; if (grid.m[i] > groundQ || (grid.n && grid.n[i] < groundQ - 1)) return false; }
  return true;
}
