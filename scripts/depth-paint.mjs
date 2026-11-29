// Depth painting on the map (dev/depth-paint.md §2, §3, §5; phase 2 "MVP-b"). Loaded only when a GM picks a brush on the Depth
// layer (or the "difference" preview): one paint session per live view (main.mjs `v.paint`), gone with the view.
//
// The session holds the tower of the canonical grid (depth-edit-core): G and B in 16 bits, the sparse edit layer E, the byte
// histogram of B (the shader's march range). A stroke turns pointer moves into dabs (every 1/4 radius of the way, plus one per
// TICK_MS while the button is held: an airbrush); the dabs are stamped before each render (main.mjs prerender) within a texel
// budget, straight into B, E and the base bytes, and the changed rect goes to the GPU through main.mjs writeBase (the only
// writer of the live depth: with moinen-maps' craters on it, drape.mjs patches the rect from these base bytes). The light's
// slopes of the changed rects are made in the worker (one job in flight). Undo / redo: copies of the tiles a stroke touched.
// Saving: the edit layer as a PNG in the world folder, its path in the scene flag (players patch it in: main.mjs hot swap).
//
// Phase 3 hooks (not built): shapes / gradient / uploaded stamps are more dab kinds in `run()` (ops of their own, stamped
// within the same budget); versions / bake / multi-GM lock sit next to save().
import {
  EditLayer, BRUSHES, BUDGET, BUDGET_START, BUDGET_MIN, WORK_HIGH_MS, WORK_LOW_MS, TICK_MS, AUTOSAVE_MS, DIFF_SPAN, H16, TILE,
  dabRect, dabAmount, dabsAlong, discMedian16, blurRect16, stampRows, restoreTile, trimUndo, rangeOf, unionRect, growRect,
  editPath, editDir, nextEntry, nextSlot, isBlank
} from "./depth-edit-core.mjs";
import { hitSurface, sampleLinear } from "./depth-view-core.mjs";
import { screenToUv, applyMat } from "./tiles.mjs";
import { slopeSigma } from "./light.mjs";
import { slopeReach } from "./drape-core.mjs";
import { stripResource, depthBaseTexture, uploadStep, uploadRect } from "./filter.mjs";

/**
 * host (main.mjs via depth-layer.mjs) = { MODULE_ID, view(), runJob, writeBase(v, rect), writeSlope(v, rect, g), baseQ(v),
 * background(), frameState(), requestFull(), refresh(why) }; ctl = the layer (brush() options, changed() after a state change).
 */
export function createSession(host, v, ctl) {
  const MODULE_ID = host.MODULE_ID;
  let phase = "prep", error = "", dead = false;
  let G16 = null, B16 = null, E = null, hist = null, w = 0, h = 0, ground = 0, reach = 0, sigma = 1;
  const ops = [];
  let stroke = null;
  const undo = [], redo = [];
  let editSeq = 0, savedSeq = 0, saving = null, saveAgain = false, saveTimer = 0, lastSave = null, dirsMade = false;
  let budget = BUDGET_START, slopeDirty = null, slopeBusy = false, shrink = false;
  const stats = { frames: 0, workMs: 0, maxMs: 0, texels: 0, dabs: 0, strokes: 0, slopeJobs: 0, lastMs: 0 };
  const diff = { on: false, data: null, base: null, tex: null, row: 0, ready: false };
  const t0 = performance.now();

  host.runJob("paintPrep", { key: v.cacheKey }).then((r) => {
    if (dead) return;
    if (r.wrongSize) { phase = "reload"; host.requestFull(); return; }
    if (r.miss || r.w !== v.info?.w || r.h !== v.info?.h) { phase = "error"; error = "miss"; ctl.changed(); return; }
    G16 = r.G; B16 = r.B; hist = r.hist; w = r.w; h = r.h; ground = r.ground;
    E = EditLayer.fromList(w, h, r.tiles);
    sigma = slopeSigma(w, h); reach = slopeReach(sigma);
    phase = "ready";
    stats.prepMs = performance.now() - t0;
    ctl.changed();
  }).catch((e) => { if (!dead) { phase = "error"; error = String(e?.message ?? e); ctl.changed(); } });

  // ---------------------------------------------------------------- pointer -> texels

  /** The background mesh's screen -> map uv matrix and texels per screen px now (null: no map). */
  function mapping() {
    const m = host.background(), o = m?._texture?.orig;
    if (!m || m.destroyed || !o?.width) return null;
    const wt = m.worldTransform, M = screenToUv(wt, o.width, o.height, m.anchor?.x ?? 0, m.anchor?.y ?? 0);
    if (!M) return null;
    const screenW = Math.hypot(wt.a, wt.b) * o.width;
    return { M, texPerPx: screenW > 0 ? w / screenW : 1 };
  }
  const screenOf = (ev) => { const r = canvas.app.view.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
  /** Texel (canonical grid) under screen point s shifted by the stroke's anchor. */
  function texelAt(s, anchor, mp) {
    const uv = applyMat(mp.M, s.x + anchor.x, s.y + anchor.y);
    return { x: uv.x * w, y: uv.y * h };
  }
  /**
   * The anchor of a stroke (design §2.3): where the surface the GM sees under the cursor lies on the flat map (the shader's own
   * ray search on the live bytes), kept for the whole stroke so a roof being raised does not run away from the brush.
   */
  function anchorAt(s, mp) {
    const fs = host.frameState(), q = v.base?.resource?.data, info = v.info;
    if (!fs || !(fs.kz > 0) || !q) return { x: 0, y: 0 };
    const heightAt = (p) => { const uv = applyMat(mp.M, p.x, p.y); return sampleLinear(q, info.w, info.h, uv.x, uv.y); };
    const hit = hitSurface(s, fs, heightAt, { ground: info.ground, hMin: info.hMin, hMax: info.hMax, texPerPx: mp.texPerPx });
    return { x: hit.src.x - s.x, y: hit.src.y - s.y };
  }
  /** Brush radius in texels from the size in grid squares. */
  function radiusTex(size, mp) {
    const zoom = canvas.stage?.scale?.x ?? 1, grid = canvas.dimensions?.size ?? 100;
    return Math.max(0.75, size * grid * zoom * mp.texPerPx);
  }

  // ---------------------------------------------------------------- strokes

  /** Pointer down with a brush tool. `pick` = the eyedropper. Returns true when the session took the event. */
  function down(ev, tool) {
    if (phase !== "ready" || stroke) return phase === "prep";
    const mp = mapping();
    if (!mp) return false;
    const s = screenOf(ev), anchor = anchorAt(s, mp), p = texelAt(s, anchor, mp), o = ctl.brush();
    if (tool === "pick") { pick(p); return true; }
    if (!BRUSHES.includes(tool)) return false;
    const r = radiusTex(o.size, mp);
    const target = tool === "level" ? discMedian16(B16, w, h, p.x, p.y, Math.max(1, r * 0.5)) ?? ground
      : ground + o.target;
    stroke = {
      tool, r, soft: o.soft, a: dabAmount(tool, o.strength), dir: ev.shiftKey ? -1 : 1, target, anchor, s, p, last: null,
      held: true, ending: false, cancel: false, before: new Map(), lastDab: 0, rect: null
    };
    stats.strokes++;
    addDabs(p);
    return true;
  }
  function move(ev) {
    if (!stroke?.held) return;
    const mp = mapping();
    if (!mp) return;
    stroke.s = screenOf(ev);
    stroke.p = texelAt(stroke.s, stroke.anchor, mp);
    addDabs(stroke.p);
  }
  function up() { if (stroke) { stroke.held = false; stroke.ending = true; } }
  /** Escape: the stroke stops and is taken back. */
  function cancel() { if (stroke) { stroke.held = false; stroke.ending = true; stroke.cancel = true; ops.length = 0; } }
  function addDabs(p) {
    const st = stroke, { points, last } = dabsAlong(st.last, p, Math.max(1, st.r / 4));
    st.last = last;
    for (const q of points) push(q);
  }
  function push(p) {
    const st = stroke, d = { tool: st.tool, x: p.x, y: p.y, r: st.r, soft: st.soft, a: st.a, dir: st.dir, target: st.target };
    const rect = dabRect(d, w, h);
    if (!(rect.w > 0 && rect.h > 0)) return;
    ops.push({ kind: "dab", d, rect, y: rect.y });
    st.lastDab = performance.now();
    stats.dabs++;
  }
  function touch(i) {
    if (!stroke || stroke.before.has(i)) return;
    const t = E.tiles.get(i);
    stroke.before.set(i, t ? { v: t.v.slice(), w: t.w.slice() } : null);
  }
  function endStroke() {
    const st = stroke;
    stroke = null;
    shrink = true;
    if (!st.before.size) return;
    if (st.cancel) { ops.push({ kind: "tiles", list: [...st.before], k: 0 }); return; }
    const after = new Map();
    for (const i of st.before.keys()) { const t = E.tiles.get(i); after.set(i, t && !isBlank(t) ? { v: t.v.slice(), w: t.w.slice() } : null); }
    undo.push({ before: st.before, after });
    trimUndo(undo);
    redo.length = 0;
    edited();
  }
  function edited() {
    editSeq++;
    clearTimeout(saveTimer);
    if (ctl.brush().autosave) saveTimer = setTimeout(() => save("auto"), AUTOSAVE_MS);
    ctl.changed();
  }

  /** The eyedropper: the median height of a small disc becomes the target height (design §2.2). */
  function pick(p) {
    const H = discMedian16(B16, w, h, p.x, p.y, 2);
    if (H === null) return null;
    ctl.setBrush({ target: H - ground });
    return H;
  }

  function undoStep() {
    if (phase !== "ready" || stroke || !undo.length) return false;
    const s = undo.pop();
    redo.push(s);
    ops.push({ kind: "tiles", list: [...s.before], k: 0 });
    shrink = true;
    edited();
    return true;
  }
  function redoStep() {
    if (phase !== "ready" || stroke || !redo.length) return false;
    const s = redo.pop();
    undo.push(s);
    ops.push({ kind: "tiles", list: [...s.after], k: 0 });
    shrink = true;
    edited();
    return true;
  }

  // ---------------------------------------------------------------- per frame

  /** Before each render (main.mjs prerender): dabs within the budget, the changed rect to the GPU, slopes, the diff texture. */
  function sync() {
    if (dead || phase !== "ready") return;
    if (host.view() !== v || v.phase !== "live") return;
    const now = performance.now();
    if (stroke?.held && !ops.length && now - stroke.lastDab >= TICK_MS) push(stroke.p);
    if (!ops.length && !slopeDirty && !(diff.on && !diff.ready) && !shrink && !stroke) return;
    const ta = performance.now();
    let left = budget, dirty = null, spent = 0;
    const ctx = { E, G16, B16, q: host.baseQ(v), w, h, ground, hist, touch, rect: null, blur: null };
    while (ops.length && left > 0) {
      const op = ops[0];
      if (op.kind === "dab") {
        // (rows by the budget over the disc's share of the rect, pi / 4)
        const R = op.rect, rows = Math.max(1, Math.floor(left / (R.w * 0.79))), y1 = Math.min(R.y + R.h, op.y + rows);
        ctx.rect = { x: R.x, y: op.y, w: R.w, h: y1 - op.y };
        // smooth: the blur of the whole dab once (before its first rows; coarse for big brushes, blurRect16), charged by its area
        let extra = 0;
        if (op.d.tool === "smooth" && !op.blur) { op.blur = blurRect16(B16, w, h, R, Math.max(1, Math.round(op.d.r / 4))); extra = (R.w * R.h) >> 4; }
        ctx.blur = op.blur ?? null; ctx.blurRect = R;
        const res = stampRows(ctx, op.d, op.y, y1);
        const cost = res.n * (ctx.blur ? 2 : 1) + extra;
        left -= cost; spent += res.n;
        if (res.rect) dirty = unionRect(dirty, res.rect);
        op.y = y1;
        if (op.y >= R.y + R.h) ops.shift();
      } else if (op.kind === "tiles") {
        while (op.k < op.list.length && left > 0) {
          const [i, state] = op.list[op.k++];
          const r = restoreTile(ctx, i, state);
          if (r) dirty = unionRect(dirty, r);
          left -= TILE * TILE; spent += TILE * TILE;
        }
        if (op.k >= op.list.length) ops.shift();
      } else ops.shift();
    }
    if (dirty) commit(dirty);
    if (stroke?.ending && !ops.length) endStroke();
    if (shrink && !stroke && !ops.length) {
      shrink = false;
      const rg = rangeOf(hist, ground);
      v.info.hMax = rg.hMax; v.info.hMin = Math.min(rg.hMin, v.pitLow ?? 1);   // (crater pits stay reached: drape.mjs)
    }
    slopeJob();
    if (diff.on) diffStep(dirty);
    const ms = performance.now() - ta;
    stats.frames++; stats.workMs += ms; stats.lastMs = ms; stats.texels += spent;
    if (ms > stats.maxMs) stats.maxMs = ms;
    // the guard (design §5.3): long work halves the budget, short work lets it grow back
    if (ms > WORK_HIGH_MS) budget = Math.max(BUDGET_MIN, budget >> 1);
    else if (ms < WORK_LOW_MS && spent >= budget * 0.9) budget = Math.min(BUDGET, Math.round(budget * 1.25));
  }

  /** The changed base rect: to the GPU (via the tower's writer), the range grows at once (it shrinks when the stroke ends). */
  function commit(r) {
    host.writeBase(v, r);
    const rg = rangeOf(hist, ground);
    if (rg.hMax > v.info.hMax) v.info.hMax = rg.hMax;
    if (rg.hMin < v.info.hMin) v.info.hMin = rg.hMin;
    if (v.slopeBase) slopeDirty = unionRect(slopeDirty, r);
    if (diff.on) diff.dirty = unionRect(diff.dirty, r);
  }

  /** The light's slopes of what changed since the last job (one job in flight; the worker blurs B). */
  function slopeJob() {
    if (!slopeDirty || slopeBusy || !v.slopeBase) return;
    const write = growRect(slopeDirty, reach, w, h), read = growRect(write, reach, w, h);
    slopeDirty = null;
    const b = new Uint16Array(read.w * read.h);
    for (let y = 0; y < read.h; y++) b.set(B16.subarray((read.y + y) * w + read.x, (read.y + y) * w + read.x + read.w), y * read.w);
    slopeBusy = true;
    stats.slopeJobs++;
    host.runJob("slope", { b, rw: read.w, rh: read.h, sigma, out: { x: write.x - read.x, y: write.y - read.y, w: write.w, h: write.h } })
      .then((r) => { if (!dead && host.view() === v && v.phase === "live") host.writeSlope(v, write, r.g); })
      .catch((e) => console.warn(`${MODULE_ID} | depth paint slopes`, e))
      .finally(() => { slopeBusy = false; });
  }

  // ---------------------------------------------------------------- difference preview (design §4.1 "diff")

  const diffByte = (j) => {
    const d = (B16[j] - G16[j]) / H16 / DIFF_SPAN;
    return 128 + Math.max(-127, Math.min(127, Math.round(d * 127)));
  };
  function wantDiff(on) {
    diff.on = !!on;
    if (!on || diff.data || phase !== "ready") return;
    diff.data = new Uint8Array(w * h);
    diff.row = 0; diff.ready = false; diff.dirty = null;
  }
  function diffStep(dirty) {
    if (!diff.data) { if (phase === "ready") wantDiff(true); return; }
    const r = canvas.app.renderer;
    if (diff.row < h) {
      // built in rows over a few frames, then sent in strips
      const rows = Math.max(1, Math.floor(BUDGET / w)), y1 = Math.min(h, diff.row + rows);
      for (let j = diff.row * w, je = y1 * w; j < je; j++) diff.data[j] = diffByte(j);
      diff.row = y1;
      if (diff.row >= h) { diff.base = depthBaseTexture(stripResource(diff.data, w, h)); diff.tex = new PIXI.Texture(diff.base); diff.dirty = null; }
      return;
    }
    if (!diff.base.resource.done) { uploadStep(r, diff.base, 1 << 20); diff.ready = diff.base.resource.done; return; }
    const dr = diff.dirty;
    diff.dirty = null;
    if (dr) {
      for (let y = dr.y; y < dr.y + dr.h; y++) for (let j = y * w + dr.x, je = j + dr.w; j < je; j++) diff.data[j] = diffByte(j);
      uploadRect(r, diff.base, dr);
    }
  }
  const diffTexture = () => (diff.ready ? diff.tex : null);

  // ---------------------------------------------------------------- saving (design §3.3, §3.5)

  const FP = () => foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker?.implementation ?? globalThis.FilePicker;
  async function upload(path, png) {
    const fp = FP();
    if (!dirsMade) {
      for (const d of editDir(game.world.id)) { try { await fp.createDirectory("data", d); } catch { /* exists */ } }
      dirsMade = true;
    }
    const cut = path.lastIndexOf("/");
    const res = await fp.upload("data", path.slice(0, cut), new File([png], path.slice(cut + 1), { type: "image/png" }), {}, { notify: false });
    if (!res || res.status === "error" || !res.path) throw new Error(res?.message ?? "upload failed");
  }

  /** Save the edit layer now (autosave, the bar's button, leaving the layer / the scene). Resolves when written. */
  function save(why = "manual") {
    clearTimeout(saveTimer);
    if (phase !== "ready" || editSeq === savedSeq) return saving ?? Promise.resolve(false);
    if (saving) { saveAgain = true; return saving; }
    const seq = editSeq, scene = v.scene, key = v.mapKey, ts = performance.now();
    E.prune();
    const list = E.toList();
    ctl.changed();
    saving = (async () => {
      const prev = scene.flags?.[MODULE_ID]?.edits?.[key] ?? null;
      if (!list.length) {
        v.editsRev = 0;
        if (prev) await scene.update({ flags: { [MODULE_ID]: { edits: { [key]: _del } } } });
        await host.runJob("encodeEdits", { w, h, tiles: [], key: v.cacheKey }).catch(() => null);   // (the worker's kept layer)
      } else {
        const { png } = await host.runJob("encodeEdits", { w, h, tiles: list, key: v.cacheKey });
        const slot = nextSlot(prev), path = editPath(game.world.id, scene.id, key, slot), rev = Date.now();
        await upload(path, png);
        const entry = nextEntry(prev, { path, rev, slot, w, h, gen: { path: v.depth?.path ?? "", rev: v.depth?.rev ?? null }, by: game.user.id, at: rev });
        v.editsRev = rev;   // (our own update below is not another client's save)
        await scene.update({ [`flags.${MODULE_ID}.edits.${key}`]: entry });
        lastSave = { why, bytes: png.byteLength, tiles: list.length, ms: performance.now() - ts, path, rev };
      }
      savedSeq = Math.max(savedSeq, seq);
      return true;
    })().catch((e) => {
      console.warn(`${MODULE_ID} | depth edits save`, e);
      ui.notifications?.error(game.i18n.format("MMPX.Depth.SaveFailed", { error: String(e?.message ?? e) }));
      return false;
    }).finally(() => {
      saving = null;
      ctl.changed();
      if (saveAgain && !dead) { saveAgain = false; save(why); }
    });
    return saving;
  }

  /** The view goes away (scene change, reload of the depth): unsaved edits are saved first, then everything is let go. */
  function flush() {
    const p = editSeq !== savedSeq ? save("leave") : Promise.resolve(false);
    destroy();
    return p;
  }
  function destroy() {
    dead = true;
    clearTimeout(saveTimer);
    try { diff.tex?.destroy(); diff.base?.destroy(); } catch { /* gone */ }
  }

  const unsaved = () => editSeq !== savedSeq;
  function status() {
    return {
      phase, error, w, h, tiles: E?.tiles.size ?? 0, editBytes: E?.bytes ?? 0, undo: undo.length, redo: redo.length, ops: ops.length,
      stroke: stroke ? { tool: stroke.tool, r: stroke.r, anchor: stroke.anchor, before: stroke.before.size } : null,
      unsaved: unsaved(), saving: !!saving, lastSave, budget, diff: { on: diff.on, ready: diff.ready }, range: v.info ? { hMin: v.info.hMin, hMax: v.info.hMax } : null,
      stats: { ...stats, avgMs: stats.frames ? stats.workMs / stats.frames : 0 }
    };
  }

  return {
    down, move, up, cancel, sync, undo: undoStep, redo: redoStep, save, flush, destroy, status, wantDiff, diffTexture, pick,
    get phase() { return phase; }, get stroking() { return !!stroke; }, get unsaved() { return unsaved(); }, get saving() { return !!saving; },
    get canUndo() { return !stroke && undo.length > 0; }, get canRedo() { return !stroke && redo.length > 0; },
    /** The stroke's anchor in screen px (the cursor draws where it paints) or null. */
    get anchor() { return stroke?.anchor ?? null; },
    /** Height (0..1) under texel p of the canonical grid (16 bit), for the probe. */
    heightAt: (p) => (phase === "ready" ? discMedian16(B16, w, h, p.x, p.y, 2) : null),
    generatedAt: (p) => (phase === "ready" ? discMedian16(G16, w, h, p.x, p.y, 2) : null),
    mapping, texelAt, anchorAt, radiusTex
  };
}
