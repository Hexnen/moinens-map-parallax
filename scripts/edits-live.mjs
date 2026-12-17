// The hand-painted depth on the live view (dev/depth-paint.md §3, §5). C7 (2026-11-30): split out of main.mjs (its "edits"
// section); main.mjs creates it once with the live view and its loaders, and passes writeBase / writeSlope / baseQ on to the
// Depth layer as before.
import { MODULE_ID } from "./main.mjs";
import { uploadRect } from "./filter.mjs";
import { slopeSigma } from "./light.mjs";
import { writeRect, updateBlocks, slopeReach, growRect } from "./drape-core.mjs";
import { cleanEntry } from "./depth-edit-core.mjs";
import { codeLut } from "./core.mjs";

/**
 * deps = { view(): the live view or null, depth(): the Depth layer's controller or null, urlOf(path, rev), refresh(why),
 * runJob(kind, data), uploadBytes }.
 */
export function createEditsLive({ view, depth, urlOf, refresh, runJob, uploadBytes }) {
  /** The scene's saved edit layer of map key `key` (clean), or null. */
  const editsEntry = (scene, key) => cleanEntry(scene?.flags?.[MODULE_ID]?.edits?.[key]);
  /** What the worker reads: the entry's file at the canonical size, else nothing (a resized map: the edits no longer fit). */
  function editsJob(entry, canon) {
    if (!entry || entry.empty) return null;   // (phase 3: every edit cleared, the history kept)
    if (entry.w !== canon.w || entry.h !== canon.h) {
      console.warn(`${MODULE_ID} | depth edits of ${entry.w}x${entry.h} do not fit this map's ${canon.w}x${canon.h}: not shown`);
      return null;
    }
    return { url: urlOf(entry.path, entry.rev), w: entry.w, h: entry.h };
  }

  /** The base bytes (B in 8 bits, before craters): drape.mjs' untouched copy while moinen-maps' craters are on the depth, else the live ones. */
  const baseQ = (v) => v.drape?.pristine?.()?.q ?? v.base.resource.data;
  function copyRect(src, dst, w, r, ch) {
    for (let y = 0; y < r.h; y++) { const a = ((r.y + y) * w + r.x) * ch; dst.set(src.subarray(a, a + r.w * ch), a); }
  }
  /** copyRect of plain base bytes into live bytes of code `lo` (core.mjs byteH; 0 = a plain copy). */
  function liveRect(src, dst, w, r, lo) {
    if (!lo) { copyRect(src, dst, w, r, 1); return; }
    const lut = codeLut(lo);
    for (let y = 0; y < r.h; y++) for (let i = (r.y + y) * w + r.x, e = i + r.w; i < e; i++) dst[i] = lut[src[i]];
  }

  /**
   * The tower's only writer of the live depth (design §3.1, risk 6): texel rect `r` of the base bytes changed (`q` = its new
   * bytes, or null when they already are in baseQ). Craters in the rect: drape.mjs patches it from the base (its worker job);
   * otherwise the base bytes go live. Then the GPU, the flat-ground grid of the tiles, raised tiles and tokens (depthRev).
   */
  function writeBase(v, r, q = null) {
    const tw = v.info.w, live = v.base.resource.data, pr = v.drape?.pristine?.() ?? null, src = pr?.q ?? live;
    if (q) writeRect(src, tw, r, q);
    if (pr && v.drape.holesIn(r)) { v.drape.repatch(r); return; }
    // a patch in flight was made from the base before this write and lands over its whole (grown) rect: patch this rect again
    // after it (live 2026-11-29: the last rows of a stroke next to a crater came back 1-5 bytes stale until the next load)
    if (pr && v.drape.inFlight()) v.drape.repatch(r);
    if (src !== live) liveRect(src, live, tw, r, v.info.lo ?? 0);
    uploadRect(canvas.app.renderer, v.base, r);
    updateBlocks(v.blocks, live, tw, v.info.h, r);
    for (const e of v.tiles?.values() ?? []) e.key = "";   // (raised tiles read their height again)
    v.depthRev = (v.depthRev | 0) + 1;                     // (tokens read the height under them again)
  }
  /** The light's slopes of texel rect `r` (RG bytes `g`), like writeBase. */
  function writeSlope(v, r, g) {
    if (!v.slopeBase || !g) return;
    const tw = v.info.w, live = v.slopeBase.resource.data, pr = v.drape?.pristine?.() ?? null, src = pr?.g ?? live;
    writeRect(src, tw, r, g, 2);
    // (a crater's slopes reach this far around it: such a rect is patched with them added)
    if (pr?.g && v.drape.holesIn(growRect(r, slopeReach(slopeSigma(tw, v.info.h)), tw, v.info.h))) { v.drape.repatch(r); return; }
    if (pr?.g && v.drape.inFlight()) v.drape.repatch(r);   // (as writeBase)
    if (src !== live) copyRect(src, live, tw, r, 2);
    uploadRect(canvas.app.renderer, v.slopeBase, r);
  }

  /**
   * A new save of the edit layer reached this client (updateScene; design §3.5 "hot swap"): the worker patches the changed tiles
   * into its kept depth and sends their bytes back; they go up in the next frames (at most UPLOAD_BYTES a frame). Nothing fades,
   * nothing reloads. A GM with unsaved strokes of their own reloads instead (their strokes cannot be merged; they were saved
   * first by the flush of the old view).
   */
  function editsChanged(scene) {
    const v = view();
    if (!v || v.scene !== scene || !v.mapKey) return;   // (still finding / loading the depth: the load reads the flag)
    const entry = editsEntry(scene, v.mapKey), rev = entry?.rev ?? 0;
    if (rev === v.editsRev) return;                     // this client's own save, or another map's entry
    v.editsRev = rev;
    if (v.paint?.unsaved) { ui.notifications?.warn(game.i18n.localize("MMPX.Depth.ForeignSave")); refresh("edits"); return; }
    if (v.phase !== "live" || !v.cacheKey) { if (v.phase !== "off") refresh("edits"); return; }
    if (v.paint) { try { v.paint.destroy(); } catch { /* gone */ } v.paint = null; }
    const edits = editsJob(entry, v.canon);
    // (one re-edit at a time, in order: each one is the difference to the one before in the worker)
    v.swapP = (v.swapP ?? Promise.resolve()).then(() => runJob("reedit", { key: v.cacheKey, edits })).then((r) => {
      if (view() !== v) return;
      if (r.miss) { refresh("edits"); return; }
      (v.swapQ ??= []).push(...r.rects);
      v.swapRange = { hMin: r.hMin, hMax: r.hMax };
      // the range grows at once (nothing is cut off while the new bytes go up); it shrinks once they are all up
      v.info.hMin = Math.min(v.info.hMin, r.hMin); v.info.hMax = Math.max(v.info.hMax, r.hMax);
      v.swaps = (v.swaps | 0) + 1;
      v.lastSwap = { tiles: r.tiles, rects: r.rects.length, at: Date.now() };
      depth()?.apply();
    }).catch((e) => { console.warn(`${MODULE_ID} | depth edits`, e); if (view() === v) refresh("edits"); });
  }

  /** Before each render while a hot swap has bytes to send: a few rects (<= UPLOAD_BYTES), then the final range. */
  function swapStep(v) {
    if (v.phase !== "live") return;
    let bytes = 0;
    while (v.swapQ.length && bytes < uploadBytes) {
      const e = v.swapQ.shift();
      writeBase(v, e.rect, e.q);
      if (e.g) writeSlope(v, e.grect, e.g);
      bytes += e.q.length + (e.g?.length ?? 0);
    }
    if (!v.swapQ.length && v.swapRange) { v.info.hMin = Math.min(v.swapRange.hMin, v.pitLow ?? 1); v.info.hMax = v.swapRange.hMax; v.swapRange = null; }
    // (no paint session is made while bytes wait, depth-layer.mjs ensureSession: the one editsChanged dropped comes back now)
    if (!v.swapQ.length) depth()?.apply();
  }

  return { editsEntry, editsJob, baseQ, writeBase, writeSlope, editsChanged, swapStep };
}
