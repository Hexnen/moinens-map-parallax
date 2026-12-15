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
// Phase 3 ("shapes and order", design §13): the shape tools (rect / poly footprints with roofs, a ramp, a stamp) are drafted
// here from the pointer (texels of the canonical grid, the anchor of the first point), then stamped as one "field" op within
// the same texel budget as the brush and undone like a stroke. Whole-layer changes (clear all, remove offsets, restore a
// version) are "tiles" ops with an undo step of their own, saved at once when they are in. The bake writes B as a 16-bit PNG.
import {
  EditLayer, BRUSHES, SHAPES, BUDGET, BUDGET_START, BUDGET_MIN, WORK_HIGH_MS, WORK_LOW_MS, TICK_MS, AUTOSAVE_MS, DIFF_SPAN, H16, TILE,
  dabRect, dabAmount, dabsAlong, discMedian16, blurRect16, stampRows, restoreTile, trimUndo, rangeOf, unionRect, growRect,
  editPath, editDir, nextEntry, nextSlot, emptySlot, isBlank, BUILTIN
} from "./depth-edit-core.mjs";
import {
  rectField, polyField, rampField, stampField, stampFieldRows, withoutOffsets, bakePath, bakeNormalsPath, bakeDir, editFileKey, builtinStamp, stampFromRgba,
  stampSize
} from "./depth-shape-core.mjs";
import { hitSurface, sampleLinear } from "./depth-view-core.mjs";
import { screenToUv, applyMat } from "./tiles.mjs";
import { slopeSigma } from "./light.mjs";
import { slopeReach } from "./drape-core.mjs";
import { stripResource, depthBaseTexture, uploadStep, uploadRect } from "./filter.mjs";
import { flagPatch } from "./sync/lib.mjs";
import { uploadPng } from "./util.mjs";

/** Stamp pictures read once per page (id -> Promise<{w, h, lum, alpha}>). */
const stamps = new Map();
export function stampImage(id, urlOf) {
  if (stamps.has(id)) return stamps.get(id);
  const p = (async () => {
    if (String(id).startsWith(BUILTIN)) return builtinStamp(id.slice(BUILTIN.length));
    const res = await fetch(urlOf(id));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: "none" });
    try {
      const s = stampSize(bmp.width, bmp.height), c = new OffscreenCanvas(s.w, s.h), ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bmp, 0, 0, s.w, s.h);
      return stampFromRgba(ctx.getImageData(0, 0, s.w, s.h).data, s.w, s.h);
    } finally { bmp.close?.(); }
  })();
  p.catch(() => stamps.delete(id));
  stamps.set(id, p);
  return p;
}

/**
 * host (main.mjs via depth-layer.mjs) = { MODULE_ID, view(), runJob, writeBase(v, rect), writeSlope(v, rect, g), baseQ(v),
 * background(), frameState(), requestFull(), refresh(why), urlOf(path, rev) }; ctl = the layer (brush() options, changed() after a
 * state change).
 */
export function createSession(host, v, ctl) {
  const MODULE_ID = host.MODULE_ID;
  let phase = "prep", error = "", dead = false;
  let G16 = null, B16 = null, E = null, hist = null, w = 0, h = 0, ground = 0, reach = 0, sigma = 1;
  const ops = [];
  let stroke = null;
  const undo = [], redo = [];
  let editSeq = 0, savedSeq = 0, saving = null, again = null, saveTimer = 0, lastSave = null;
  let budget = BUDGET_START, slopeDirty = null, slopeBusy = false, shrink = false;
  let draft = null, saveAfter = null, lastBulk = null, baking = false;
  const stats = { frames: 0, workMs: 0, maxMs: 0, texels: 0, dabs: 0, strokes: 0, slopeJobs: 0, lastMs: 0, shapes: 0 };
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
    const heightAt = (p) => { const uv = applyMat(mp.M, p.x, p.y); return sampleLinear(q, info.w, info.h, uv.x, uv.y, info.lo); };
    const hit = hitSurface(s, fs, heightAt, { ground: info.ground, hMin: info.hMin, hMax: info.hMax, texPerPx: mp.texPerPx });
    return { x: hit.src.x - s.x, y: hit.src.y - s.y };
  }
  /** Brush radius in texels from the size in grid squares. */
  function radiusTex(size, mp) {
    const zoom = canvas.stage?.scale?.x ?? 1, grid = canvas.dimensions?.size ?? 100;
    return Math.max(0.75, size * grid * zoom * mp.texPerPx);
  }
  /** Texels per grid square (the canonical grid over the scene's map rect). */
  function texPerSquare() {
    const m = host.background(), o = m?._texture?.orig, wt = m?.worldTransform, zoom = canvas.stage?.scale?.x || 1;
    if (!o?.width || !wt) return 1;
    const sceneW = (Math.hypot(wt.a, wt.b) * o.width) / zoom;
    return sceneW > 0 ? ((canvas.dimensions?.size ?? 100) * w) / sceneW : 1;
  }
  /** Screen px of texel p (the flat map), shifted back by `anchor`: where the GM sees what lands at p (drafts' outlines). */
  function screenOfTexel(p, anchor = null) {
    const m = host.background(), o = m?._texture?.orig;
    if (!m || m.destroyed || !o?.width || !w) return null;
    const ax = m.anchor?.x ?? 0, ay = m.anchor?.y ?? 0, wt = m.worldTransform;
    const lx = (p.x / w - ax) * o.width, ly = (p.y / h - ay) * o.height;
    return { x: wt.a * lx + wt.c * ly + wt.tx - (anchor?.x ?? 0), y: wt.b * lx + wt.d * ly + wt.ty - (anchor?.y ?? 0) };
  }

  // ---------------------------------------------------------------- strokes

  /** Pointer down with a brush tool. `pick` = the eyedropper. Returns true when the session took the event. */
  function down(ev, tool) {
    if (phase !== "ready" || stroke) return phase === "prep";
    // BH7-MPX2: nothing changes while baking (the file holds the edits as they were; its update deletes the edit layer)
    if (baking && tool !== "pick") return false;
    const mp = mapping();
    if (!mp) return false;
    if (SHAPES.includes(tool)) return shapeDown(screenOf(ev), tool, mp);
    draft = null;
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
    if (draft) {
      const mp = mapping();
      if (mp) { draft.s = screenOf(ev); draft.cur = texelAt(draft.s, draft.anchor, mp); }
      return;
    }
    if (!stroke?.held) return;
    const mp = mapping();
    if (!mp) return;
    stroke.s = screenOf(ev);
    stroke.p = texelAt(stroke.s, stroke.anchor, mp);
    addDabs(stroke.p);
  }
  function up() {
    if (draft?.drag) {
      const d = draft;
      draft = null;
      if (Math.hypot(d.cur.x - d.pts[0].x, d.cur.y - d.pts[0].y) >= 2) commitShape({ tool: d.tool, pts: [d.pts[0], d.cur], ha: d.ha });
      ctl.changed();
      return;
    }
    if (stroke) { stroke.held = false; stroke.ending = true; }
  }
  /** Escape: the stroke stops and is taken back (a shape being drafted is dropped). */
  function cancel() {
    if (draft) { draft = null; ctl.changed(); return; }
    if (stroke) { stroke.held = false; stroke.ending = true; stroke.cancel = true; ops.length = 0; }
  }

  // ---------------------------------------------------------------- shapes (phase 3)

  /**
   * A shape tool's press: rect / ramp start a drag (the release ends it); poly adds a corner per click and closes on a click at
   * its first corner or a double click (at least 3 corners); stamp is placed at once. The anchor of the first point holds for
   * the whole shape (like a stroke's).
   */
  function shapeDown(s, tool, mp) {
    if (draft?.tool === "poly" && tool === "poly") {
      const p = texelAt(s, draft.anchor, mp), first = screenOfTexel(draft.pts[0], draft.anchor);
      const dbl = performance.now() - draft.t < 400 && Math.hypot(s.x - draft.lastS.x, s.y - draft.lastS.y) < 6;
      const onFirst = first && Math.hypot(s.x - first.x, s.y - first.y) < 10;
      if (draft.pts.length >= 3 && (dbl || onFirst)) {
        const pts = draft.pts;
        draft = null;
        commitShape({ tool: "poly", pts });
        ctl.changed();
        return true;
      }
      if (!dbl) draft.pts.push(p);
      draft.t = performance.now(); draft.lastS = s; draft.cur = p;
      ctl.changed();
      return true;
    }
    draft = null;
    const anchor = anchorAt(s, mp), p = texelAt(s, anchor, mp);
    if (tool === "stamp") { commitShape({ tool, pts: [p] }); return true; }
    draft = { tool, anchor, pts: [p], cur: p, s, drag: tool !== "poly", t: performance.now(), lastS: s };
    if (tool === "ramp") draft.ha = discMedian16(B16, w, h, p.x, p.y, Math.max(1, radiusTex(ctl.brush().size, mp) * 0.25)) ?? ground;
    ctl.changed();
    return true;
  }

  /**
   * Build a shape's field from the brush options and queue it (one undo step). spec = {tool, pts (texels), ha?, hb?}: rect = two
   * corners, poly = the corners, ramp = its two ends (heights from the map there unless given), stamp = its centre.
   */
  async function commitShape(spec) {
    if (phase !== "ready" || stroke || !Array.isArray(spec?.pts) || !spec.pts.length) return false;
    const o = ctl.brush(), sq = texPerSquare(), eave = Math.min(1, ground + o.target), pts = spec.pts;
    let F = null;
    if (spec.tool === "rect" && pts.length >= 2) F = rectField(pts[0], pts[1], { roof: o.roof, eave, rise: o.rise, feather: o.edge * sq, w, h });
    else if (spec.tool === "poly") F = polyField({ pts, roof: o.roof, eave, rise: o.rise, feather: o.edge * sq, w, h });
    else if (spec.tool === "ramp" && pts.length >= 2) {
      const r = Math.max(1, o.size * sq), at = (p) => discMedian16(B16, w, h, p.x, p.y, Math.max(1, r * 0.25)) ?? ground;
      const len = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      F = rampField({ a: pts[0], b: pts[1], ha: spec.ha ?? at(pts[0]), hb: spec.hb ?? at(pts[1]), r, soft: o.soft, curve: o.curve, steps: Math.max(2, Math.round(len / sq)), w, h });
    } else if (spec.tool === "stamp") {
      let img = null;
      try { img = await stampImage(o.stamp, host.urlOf); } catch (e) {
        ui.notifications?.warn(game.i18n.format("MMPX.Depth.StampFailed", { error: String(e?.message ?? e) }));
        return false;
      }
      F = stampField({ img, c: pts[0], R: Math.max(1, o.size * sq), angle: o.angle, base: eave, rise: o.rise, w, h });
    }
    if (!F || dead || baking || phase !== "ready" || stroke) return false;
    stroke = { tool: spec.tool, r: 0, before: new Map(), held: false, ending: true, cancel: false, lastDab: 0, anchor: { x: 0, y: 0 } };
    ops.push({ kind: "field", F, y: F.rect.y });
    stats.shapes++;
    ctl.changed();
    return true;
  }

  /**
   * A change of whole tiles as one undo step (clear all, remove offsets, restore a version): targets = Map(tile -> {v, w} | null),
   * saved as soon as it is in (why = the save's reason). @returns false when nothing would change.
   */
  function bulk(targets, why) {
    if (phase !== "ready" || stroke || ops.length || baking) return false;
    const before = new Map(), after = new Map();
    for (const [i, st] of targets) {
      const t = E.tiles.get(i), b = t && !isBlank(t) ? { v: t.v.slice(), w: t.w.slice() } : null;
      if (!b && !st) continue;
      before.set(i, b); after.set(i, st);
    }
    lastBulk = { why, tiles: before.size };
    if (!before.size) return false;
    ops.push({ kind: "tiles", list: [...after], k: 0 });
    undo.push({ before, after });
    trimUndo(undo);
    redo.length = 0;
    editSeq++;
    clearTimeout(saveTimer);
    saveAfter = why;
    shrink = true;
    ctl.changed();
    return true;
  }
  /** Every edit of this map goes (undo and the versions bring it back). */
  const clearAll = () => bulk(new Map([...E.tiles.keys()].map((i) => [i, null])), "clear");
  /** The offsets go, the target heights stay (after the depth was generated again: design §3.3). */
  const removeOffsets = () => bulk(new Map([...E.tiles].map(([i, t]) => [i, withoutOffsets(t)])), "offsets");
  /** Restore a saved version ({path, rev, empty}): its layer becomes the current one (one undo step, saved as a new version). */
  async function restore(ver) {
    if (phase !== "ready" || stroke || ops.length) return false;
    let list = [];
    if (ver?.path && !ver.empty) {
      const r = await host.runJob("readEdits", { url: host.urlOf(ver.path, ver.rev), w, h });
      if (r.w !== w || r.h !== h) throw new Error(`version ${r.w}x${r.h}, map ${w}x${h}`);
      list = r.tiles;
    }
    if (dead) return false;
    const targets = new Map([...E.tiles.keys()].map((i) => [i, null]));
    for (const t of list) targets.set(t.i, { v: t.v, w: t.w });
    return bulk(targets, "restore");
  }

  /**
   * Bake (design §3.3, P11 left open: a separate, explicit action): B (the generated depth with every edit, 16 bit) becomes a
   * 16-bit PNG of this map in the world folder; the map loads it from then on (no clean-up, the same ground, no alignment) and
   * its edit layer starts empty. The edits entry and any earlier bake are kept in the bake's `prev` ("undo bake").
   * 2026-12-09: a map whose light has surface normals (ai-gen's NB3, or an earlier bake's) keeps them: bakeNormals.
   */
  async function bake() {
    if (phase !== "ready" || stroke || ops.length || baking) return false;
    baking = true;
    ctl.changed();
    try {
      if (unsaved()) await save("bake");
      const scene = v.scene, key = v.mapKey, at = Date.now(), tag = at.toString(36), ts = performance.now();
      const { png } = await host.runJob("encodePng16", { b: B16.slice(), w, h });
      const path = bakePath(game.world.id, scene.id, key, tag);
      await upload(path, png, bakeDir(game.world.id));
      const normals = await bakeNormals(path);
      const raw = scene.flags?.[MODULE_ID] ?? {}, prevEdits = raw.edits?.[key] ?? null, prevBaked = raw.auto?.[key]?.baked ?? null;
      const baked = {
        path, ground, w, h, at, by: game.user.id, tag, ...(normals ? { normals } : {}),
        prev: { edits: prevEdits ? foundry.utils.deepClone(prevEdits) : null, baked: prevBaked ? { ...foundry.utils.deepClone(prevBaked), prev: null } : null }
      };
      const f = { [`auto.${key}.map`]: String(v.src ?? "").split(/[?#]/)[0], [`auto.${key}.baked`]: baked };
      if (prevEdits) f[`edits.${key}`] = undefined;   // (deleted, in the same update)
      lastSave = { why: "bake", bytes: png.byteLength, ms: performance.now() - ts, path, rev: at };
      await flagPatch(scene, f);
      return true;
    } catch (e) {
      console.warn(`${MODULE_ID} | depth bake`, e);
      ui.notifications?.error(game.i18n.format("MMPX.Depth.BakeFailed", { error: String(e?.message ?? e) }));
      return false;
    } finally { baking = false; if (!dead) ctl.changed(); }
  }
  /**
   * The bake's surface normals (2026-12-09): when the view's light has normals (host.normalsFor: ai-gen's NB3 file, or the
   * previous bake's own), the light's slopes of B now (the normals' + what the edits changed) go into an NB3 PNG next to the
   * baked depth (depth-io.mjs "bakeNormals", light.mjs bakedNormals; read back without a second gain). -> {path, encoding} or
   * null (no normals: the bake as before; a failure only warns, the bake goes on without them).
   */
  async function bakeNormals(path) {
    let nf = null;
    try { nf = await host.normalsFor?.(v); } catch { nf = null; }
    if (!nf) return null;
    try {
      const a = v.loadArgs ?? {};
      const { png } = await host.runJob("bakeNormals", { b: B16.slice(), g: G16.slice(), w, h, sigma, normals: nf.job, mapW: a.mapW, mapH: a.mapH, align: a.align ?? null });
      const np = bakeNormalsPath(path);
      await upload(np, png, bakeDir(game.world.id));
      return { path: np, encoding: "nb3" };
    } catch (e) {
      console.warn(`${MODULE_ID} | depth bake: surface normals not kept`, e);
      return null;
    }
  }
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
    if (phase !== "ready" || stroke || baking || !undo.length) return false;
    const s = undo.pop();
    redo.push(s);
    ops.push({ kind: "tiles", list: [...s.before], k: 0 });
    shrink = true;
    edited();
    return true;
  }
  function redoStep() {
    if (phase !== "ready" || stroke || baking || !redo.length) return false;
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
    if (!ops.length && !slopeDirty && !(diff.on && !diff.ready) && !shrink && !stroke && !saveAfter) return;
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
      } else if (op.kind === "field") {
        // a shape (phase 3): its rows within the budget, each texel charged by the field's own cost; in eighths with a clock check
        // (the budget is a texel count grown on cheap work, e.g. tile copies: a costly roof must not take all of it in one frame)
        const F = op.F, R = F.rect, rows = Math.max(1, Math.floor(left / (R.w * F.cost))), y1 = Math.min(R.y + R.h, op.y + rows);
        const part = Math.max(1, Math.ceil(rows / 8));
        while (op.y < y1) {
          const yb = Math.min(y1, op.y + part), res = stampFieldRows(ctx, F, op.y, yb);
          left -= res.n * F.cost; spent += res.n;
          if (res.rect) dirty = unionRect(dirty, res.rect);
          op.y = yb;
          if (performance.now() - ta > WORK_LOW_MS) { left = 0; break; }
        }
        if (op.y >= R.y + R.h) ops.shift();
      } else if (op.kind === "tiles") {
        while (op.k < op.list.length && left > 0) {
          const [i, state] = op.list[op.k++];
          const r = restoreTile(ctx, i, state);
          if (r) dirty = unionRect(dirty, r);
          left -= TILE * TILE; spent += TILE * TILE;
          if (performance.now() - ta > WORK_LOW_MS) { left = 0; break; }
        }
        if (op.k >= op.list.length) ops.shift();
      } else ops.shift();
    }
    if (dirty) commit(dirty);
    if (stroke?.ending && !ops.length) endStroke();
    if (saveAfter && !ops.length && !stroke) { const why = saveAfter; saveAfter = null; save(why); }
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
    // (key + at: a depth with surface normals keeps them under the painting, depth-io.mjs slopeRect)
    host.runJob("slope", { b, rw: read.w, rh: read.h, sigma, out: { x: write.x - read.x, y: write.y - read.y, w: write.w, h: write.h }, key: v.cacheKey, at: { x: read.x, y: read.y } })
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

  const upload = (path, png, dirs = editDir(game.world.id)) => uploadPng(path, png, dirs);   // (util.mjs, shared with map-depth.mjs)

  /** Save the edit layer now (autosave, the bar's button, leaving the layer / the scene). Resolves when written. */
  function save(why = "manual") {
    clearTimeout(saveTimer);
    if (phase !== "ready" || editSeq === savedSeq) return saving ?? Promise.resolve(false);
    // BH7-MPX1: a save is running: one more follows it for the edits made since, dead session or not (flush() on a scene change
    // drops the session while the upload runs); every caller waits for that one (flush, leave, bake / undo bake)
    if (saving) return (again ??= saving.then(() => { again = null; return save(why); }));
    const seq = editSeq, scene = v.scene, key = v.mapKey, ts = performance.now();
    E.prune();
    const list = E.toList();
    ctl.changed();
    saving = (async () => {
      const prev = scene.flags?.[MODULE_ID]?.edits?.[key] ?? null;
      const gen = { path: v.depth?.path ?? "", rev: v.depth?.rev ?? null };
      if (!list.length) {
        // (phase 3: an empty version, no file: the history stays, so "clear all" can be restored from the versions)
        if (prev) {
          const rev = Date.now(), entry = nextEntry(prev, { path: "", rev, slot: emptySlot(prev), w, h, gen, by: game.user.id, at: rev });
          v.editsRev = rev;
          await flagPatch(scene, { [`edits.${key}`]: entry });
          lastSave = { why, bytes: 0, tiles: 0, ms: performance.now() - ts, path: "", rev };
        } else v.editsRev = 0;
        await host.runJob("encodeEdits", { w, h, tiles: [], key: v.cacheKey }).catch(() => null);   // (the worker's kept layer)
      } else {
        const { png } = await host.runJob("encodeEdits", { w, h, tiles: list, key: v.cacheKey });
        const slot = nextSlot(prev), path = editPath(game.world.id, scene.id, editFileKey(key, v.depth), slot), rev = Date.now();
        await upload(path, png);
        const entry = nextEntry(prev, { path, rev, slot, w, h, gen, by: game.user.id, at: rev });
        v.editsRev = rev;   // (our own update below is not another client's save)
        await flagPatch(scene, { [`edits.${key}`]: entry });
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
      draft: draft ? { tool: draft.tool, pts: draft.pts.length } : null, saveAfter, lastBulk, baking,
      stats: { ...stats, avgMs: stats.frames ? stats.workMs / stats.frames : 0 }
    };
  }

  return {
    down, move, up, cancel, sync, undo: undoStep, redo: redoStep, save, flush, destroy, status, wantDiff, diffTexture, pick,
    clearAll, removeOffsets, restore, bake, shapeOf: commitShape, screenOfTexel, texPerSquare,
    get phase() { return phase; }, get stroking() { return !!stroke || !!draft?.drag; }, get unsaved() { return unsaved(); }, get saving() { return !!saving; },
    get busy() { return !!stroke || ops.length > 0 || !!saveAfter || baking; },
    /** The shape being drafted ({tool, pts, cur, anchor, ha}) or null. */
    get draft() { return draft; },
    get canUndo() { return !stroke && undo.length > 0; }, get canRedo() { return !stroke && redo.length > 0; },
    /** The stroke's anchor in screen px (the cursor draws where it paints) or null. */
    get anchor() { return stroke?.anchor ?? null; },
    /** Height (0..1) under texel p of the canonical grid (16 bit), for the probe. */
    heightAt: (p) => (phase === "ready" ? discMedian16(B16, w, h, p.x, p.y, 2) : null),
    generatedAt: (p) => (phase === "ready" ? discMedian16(G16, w, h, p.x, p.y, 2) : null),
    mapping, texelAt, anchorAt, radiusTex
  };
}
