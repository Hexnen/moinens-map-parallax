// The light's surface texture of TILES (owner 2026-12-03, dev/surface-detail.md): each tile picture baked once (the same worker bake
// as the map's, depth-io.mjs "tileDetail"), cached per picture and bake size, uploaded in strips (≤ uploadBytes a frame), one RG8
// texture shared by every tile showing that picture. Pictures no tile uses any more stay a while (undo, a re-placed tile) within
// a bound (IDLE_BYTES / IDLE_COUNT); all of them go with the view (tiles-live.mjs detachTiles: scene switch, restart, light off).
import { depthBaseTexture, stripResource, uploadStep } from "./filter.mjs";
import { detailSigma, tileDetailSize } from "./light.mjs";

/** Unused pictures kept at most (bytes of their textures / count); the oldest unused go first. */
export const IDLE_BYTES = 32 << 20;
export const IDLE_COUNT = 24;

/**
 * The idle entries to free now ({users: Set, idleAt, bytes}[] in any order): the oldest unused ones over IDLE_BYTES / IDLE_COUNT.
 * Entries in use are never chosen. Pure.
 */
export function evictable(entries, maxBytes = IDLE_BYTES, maxCount = IDLE_COUNT) {
  const idle = entries.filter((e) => !e.users.size).sort((a, b) => a.idleAt - b.idleAt);
  let bytes = idle.reduce((s, e) => s + (e.bytes || 0), 0), n = idle.length;
  const out = [];
  for (const e of idle) {
    if (bytes <= maxBytes && n <= maxCount) break;
    out.push(e); bytes -= e.bytes || 0; n--;
  }
  return out;
}

/**
 * The bake job of a tile (its document and mesh), or null: a video, no picture, no size. {key, src, w, h, sigma}.
 * `grid` = scene px per grid square.
 */
export function tileDetailJob(doc, mesh, grid) {
  const src = doc?.texture?.src, bt = mesh?.texture?.baseTexture;
  if (!src || !bt || bt.resource?.source?.tagName === "VIDEO") return null;
  const size = tileDetailSize(bt.realWidth || bt.width, bt.realHeight || bt.height, Math.abs(Number(doc.width) || 0) / Math.max(1, grid));
  if (!size) return null;
  const sigma = Math.round(detailSigma(size.texPerSquare) * 100) / 100;
  return { key: `${src}|${size.w}x${size.h}|${sigma}`, src, w: size.w, h: size.h, sigma };
}

/** deps = { runJob(kind, job), urlOf(path), uploadBytes }. One per view. */
export function createTileDetails({ runJob, urlOf, uploadBytes }) {
  const entries = new Map();   // key -> {key, job, state: "queued" | "baking" | "upload" | "ready" | "error", base, tex, users, idleAt, bytes}
  const byTile = new Map();    // tile id -> {sig, key}
  let busy = false, dead = false;

  function use(e, id) { e.users.add(id); }
  function unuse(key, id) {
    const e = entries.get(key);
    if (!e) return;
    e.users.delete(id);
    if (!e.users.size) e.idleAt = performance.now();
  }

  /** The ready texture of tile `id` (doc, mesh), asking for its bake on first sight; null until it is on the GPU. */
  function forTile(id, doc, mesh, grid) {
    const bt = mesh?.texture?.baseTexture, src = doc?.texture?.src, rw = bt?.realWidth, rh = bt?.realHeight, dw = doc?.width;
    let t = byTile.get(id);
    // (per frame: compared field by field, no garbage)
    if (!t || t.src !== src || t.rw !== rw || t.rh !== rh || t.dw !== dw || t.grid !== grid) {
      const job = tileDetailJob(doc, mesh, grid);
      if (t?.key && t.key !== job?.key) unuse(t.key, id);
      const had = t?.key === job?.key && !!job;
      t = { src, rw, rh, dw, grid, key: job?.key ?? null };
      byTile.set(id, t);
      if (job && !had) {
        let e = entries.get(job.key);
        if (!e) { e = { key: job.key, job, state: "queued", base: null, tex: null, users: new Set(), idleAt: 0, bytes: job.w * job.h * 2 }; entries.set(job.key, e); }
        use(e, id);
      }
    }
    const e = t.key ? entries.get(t.key) : null;
    return e?.state === "ready" ? e.tex : null;
  }

  /** Tile `id` is gone (deleted / left the scene). */
  function release(id) {
    const t = byTile.get(id);
    if (t?.key) unuse(t.key, id);
    byTile.delete(id);
  }

  function bake(e) {
    busy = true; e.state = "baking";
    runJob("tileDetail", { url: urlOf(e.job.src), w: e.job.w, h: e.job.h, sigma: e.job.sigma }).then((r) => {
      if (dead || entries.get(e.key) !== e) return;
      e.base = depthBaseTexture(stripResource(r.dt, r.w, r.h, 2));
      e.ms = r.ms;
      e.state = "upload";
    }).catch((err) => {
      if (dead) return;
      e.state = "error";
      console.warn(`moinens-map-parallax | tile surface texture ${e.job.src}: ${err?.message ?? err}`);
    }).finally(() => { busy = false; });
  }

  /** Once a frame (before the tiles): the next bake, the next strip of an upload, the oldest unused pictures over the bound. */
  function step(renderer) {
    if (dead) return;
    let up = null, next = null;
    for (const e of entries.values()) {
      if (e.state === "upload" && !up) up = e;
      else if (e.state === "queued" && !next && e.users.size) next = e;
    }
    if (!busy && next) bake(next);
    if (up) {
      uploadStep(renderer, up.base, uploadBytes);
      if (up.base.resource.done) { up.tex = new PIXI.Texture(up.base); up.state = "ready"; }
    }
    if (entries.size > 1) for (const e of evictable([...entries.values()].filter((x) => x.state !== "baking"))) free(e);
  }

  function free(e) {
    entries.delete(e.key);
    try { e.tex?.destroy(false); } catch { /* gone */ }
    try { e.base?.destroy(); } catch { /* gone */ }
    e.tex = e.base = null;
  }

  function destroy() {
    dead = true;
    for (const e of entries.values()) free(e);
    entries.clear(); byTile.clear();
  }

  /** For status(): pictures (ready / all), their bytes, bake ms. */
  function status() {
    let ready = 0, bytes = 0, ms = 0;
    for (const e of entries.values()) { if (e.state === "ready") { ready++; bytes += e.bytes; } ms += e.ms ?? 0; }
    return { pictures: entries.size, ready, bytes, bakeMs: Math.round(ms) };
  }

  return { forTile, release, step, destroy, status };
}
