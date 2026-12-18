// The "Depth" canvas layer (dev/depth-paint.md §2; phase 1 "MVP-a": the preview, phase 2 "MVP-b": the brush).
// A GM-only InteractionLayer with its own scene control; while it is active the map shows the depth preview (depth-view.mjs)
// and a thin bar over the board (depth-bar.mjs) holds the preview's and the brush's options and the height under the cursor.
// The scene configuration's Parallax tab can show the preview too while it is open (scene-config.mjs) and leads here with
// "Edit depth on the map". The preview's and the brush's options are this client's own (hidden client settings, read once,
// written a moment after a change).
//
// Tools: inspect (preview only), raise / lower, set height, level, smooth, erase (back to the generated depth), the eyedropper,
// and "flat map while painting" (a toggle; also held on a key). A brush tool opens a paint session on the live view
// (depth-paint.mjs, imported then); left-button strokes over the board go to it and not to Foundry (right-drag still pans).
// Keys (game.keybindings, only with the layer active and the cursor over the board, chosen free of Foundry's core keys and of
// every module installed here, phase 0 §6): - / = brush size, Shift + - / = strength, I (held) eyedropper, H (held) flat map,
// V preview, Ctrl+Z undo (Foundry's own undo key: this layer's _onUndoKey), Ctrl+Shift+Z / Ctrl+Y redo, Escape cancels the
// stroke being painted.
//
// Cost: registered at init (a class, two settings, the keys); the layer itself is an empty container. Nothing else is loaded or
// runs until a GM opens the layer or picks a preview in the tab. Layer closed = no listener, no per-frame work.
//
// Phase 3 (design §13): the shape tools (rect, polygon, ramp, stamp; drafted in the session, outlined on the ring), the multi-GM
// lock (flags.<module>.editLock: a moinen-sync S7 lease of one page, MPX-3: taken by the first edit, renewed every 30 s, let go
// when the layer closes; another GM, or another tab, sees who paints and may take over), the versions dialog, "clear all", the "depth generated again" warning,
// the bake / undo bake, the uploaded stamps (image paths: one flag key per stamp on the adding GM's User, merged with
// the old world list) and "hide the destruction while painting" (this client only: main.mjs / drape.mjs).
import { cleanView, toggleView, withMode, keyClashes, DEPTH_LAYER_Z } from "./depth-view-core.mjs";
import { cleanBrush, sizeStep, strengthStep, BRUSHES, SHAPES } from "./depth-edit-core.mjs";
import { lockState, LOCK_REFRESH_MS, LOCK_STALE_MS, versionList, genChanged, mergeStamps, stampUpdate, stampDir, bakedOf } from "./depth-shape-core.mjs";
import { esc, textOf } from "./util.mjs";
import { settingGet } from "./sync/settings.mjs";
import { flagPatch, leaseOf, pageId } from "./sync/lib.mjs";

export const LAYER = "mmpxDepth";
const KEY = "depthPreview";
const SETTING = "depthView";
const BRUSH_SETTING = "depthBrush";
/** Old world list of uploaded stamp pictures (data paths); only read now, new ones go per key on the adding GM's User (MPX-5). */
export const STAMPS_SETTING = "depthStamps";
const drawable = (t) => BRUSHES.includes(t) || SHAPES.includes(t) || t === "pick";
/** The layer's keys (action -> default binding). */
export const PAINT_KEYS = Object.freeze({
  depthPreview: [{ key: "KeyV" }],
  depthSizeDown: [{ key: "Minus" }],
  depthSizeUp: [{ key: "Equal" }],
  depthStrengthDown: [{ key: "Minus", modifiers: ["Shift"] }],
  depthStrengthUp: [{ key: "Equal", modifiers: ["Shift"] }],
  depthPick: [{ key: "KeyI" }],
  depthFlat: [{ key: "KeyH" }],
  depthRedo: [{ key: "KeyZ", modifiers: ["Control", "Shift"] }, { key: "KeyY", modifiers: ["Control"] }]
});
const TOOL_ICONS = {
  inspect: "fa-solid fa-eye", raise: "fa-solid fa-arrows-up-down", set: "fa-solid fa-ruler-vertical", level: "fa-solid fa-grip-lines",
  smooth: "fa-solid fa-droplet", erase: "fa-solid fa-eraser", pick: "fa-solid fa-eye-dropper",
  rect: "fa-solid fa-vector-square", poly: "fa-solid fa-draw-polygon", ramp: "fa-solid fa-stairs", stamp: "fa-solid fa-stamp"
};

/**
 * `host` (main.mjs) = { view(), refresh(why), background(), frameState, tileFilterClass, program, warmProgram, distance(), runJob,
 * writeBase, writeSlope, baseQ, requestFull, MODULE_ID }. Returns the controller main.mjs and scene-config.mjs talk to.
 */
export function registerDepthLayer(MODULE_ID, host) {
  let opts = null;            // the client's preview options (cleanView), read on first use
  let brush = null;           // the client's brush options (cleanBrush)
  let onLayer = false;        // the layer is active
  let tab = null;             // {sceneId, mode}: a preview picked in the scene configuration's tab (while it is open)
  let bar = null, barP = null, saveT = 0, brushT = 0, paintP = null;
  let holdPick = false, holdFlat = false, stroking = false;
  const ptr = { x: 0, y: 0, over: false };
  let ring = null, ringRq = 0;

  game.settings.register(MODULE_ID, SETTING, { scope: "client", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, BRUSH_SETTING, { scope: "client", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, STAMPS_SETTING, { scope: "world", config: false, type: Array, default: [] });
  const onBoard = () => onLayer && ptr.over;
  const keys = {
    depthPreview: () => { ctl.setOptions(toggleView(options())); return true; },
    depthSizeDown: () => { ctl.setBrush({ size: sizeStep(brushOpts().size, -1) }); return true; },
    depthSizeUp: () => { ctl.setBrush({ size: sizeStep(brushOpts().size, 1) }); return true; },
    depthStrengthDown: () => { ctl.setBrush({ strength: strengthStep(brushOpts().strength, -1) }); return true; },
    depthStrengthUp: () => { ctl.setBrush({ strength: strengthStep(brushOpts().strength, 1) }); return true; },
    depthRedo: () => { session()?.redo(); return true; }
  };
  for (const [action, editable] of Object.entries(PAINT_KEYS)) {
    const held = action === "depthPick" || action === "depthFlat";
    game.keybindings.register(MODULE_ID, action, {
      name: `MMPX.Depth.Key.${action}.Name`, hint: `MMPX.Depth.Key.${action}.Hint`, editable, restricted: true,
      // only with the Depth layer active and the cursor over the board; otherwise the key is left to everyone else
      onDown: () => {
        if (!onBoard()) return false;
        if (!held) return keys[action]();
        if (action === "depthPick") holdPick = true; else holdFlat = true;
        drawRing(); bar?.refresh();
        return true;
      },
      // (a held key is let go wherever the cursor is)
      ...(held ? {
        onUp: () => {
          const was = action === "depthPick" ? holdPick : holdFlat;
          if (action === "depthPick") holdPick = false; else holdFlat = false;
          if (was) { drawRing(); bar?.refresh(); }
          return was;
        }
      } : {})
    });
  }

  const read = (k) => settingGet(k, null, MODULE_ID);
  const options = () => (opts ??= cleanView(read(SETTING)));
  const brushOpts = () => (brush ??= cleanBrush(read(BRUSH_SETTING)));
  const isGM = () => !!game.user?.isGM;
  /** The layer's active tool (inspect when the layer is not the active control). */
  const tool = () => (onLayer && ui.controls?.control?.name === LAYER ? ui.controls.tool?.name ?? "inspect" : "inspect");
  const paintTool = () => (holdPick ? "pick" : tool());
  const session = () => { const v = host.view(); return v?.paint ?? null; };

  /** What the preview shows now (null = nothing): the tab's pick while it is open, else the layer's options. */
  function wanted() {
    if (!isGM()) return null;
    const o = options();
    if (tab && tab.sceneId === canvas?.scene?.id && tab.mode !== "off") return { ...o, mode: tab.mode === "diff" ? "gray" : tab.mode };
    return onLayer && o.mode !== "off" ? o : null;
  }

  /** Bring the view's preview (and the paint session) in line with wanted() and the tool. */
  function apply() {
    const v = host.view(), want = wanted();
    host.hideDamage?.(onLayer && isGM() && options().hideDamage);
    ensureSession();
    v?.paint?.wantDiff(want?.mode === "diff");
    if (!want) {
      if (v?.preview) { try { v.preview.destroy(); } catch { /* gone */ } v.preview = null; }
      // a view that loaded the depth only for the preview gives it back, unless another reader still reads it (main.mjs depthNeed)
      host.depthNeed("preview");
      return;
    }
    // the scene shows no effect (its switches): load the depth for the preview only (main.mjs start)
    if (host.depthNeed("preview")) return;
    if (!canvas?.ready && !v) return;
    if (!v) { host.refresh("preview"); return; }
    if (v.phase !== "live") return;   // viewLive() comes back here
    if (v.preview) { v.preview.set(want); return; }
    if (v.previewP) return;
    v.previewP = import("./depth-view.mjs").then((m) => {
      if (host.view() !== v || v.preview) return;
      const w = wanted();
      if (!w) return;
      v.preview = m.createPreview(host, v);
      v.preview.set(w);
    }).catch((e) => console.warn(`${MODULE_ID} | depth preview`, e)).finally(() => { v.previewP = null; });
  }

  /** A paint session on the live view while the layer has a brush, the eyedropper or the difference preview. */
  function ensureSession(force = false) {
    const v = host.view();
    if (!onLayer || !v || v.phase !== "live" || v.paint || paintP || v.d?.depthOnly || !v.cacheKey || v.swapQ?.length) return;
    const t = tool();
    if (!(force || drawable(t) || options().mode === "diff")) return;
    paintP = import("./depth-paint.mjs").then((m) => {
      if (host.view() !== v || v.paint || !onLayer) return;
      v.paint = m.createSession(host, v, sessionCtl);
      v.paint.wantDiff(wanted()?.mode === "diff");   // (apply() asked before the session existed)
      bar?.refresh();
    }).catch((e) => console.warn(`${MODULE_ID} | depth paint`, e)).finally(() => { paintP = null; });
  }
  const sessionCtl = {
    brush: () => brushOpts(),
    setBrush: (o) => ctl.setBrush(o),
    changed: () => { bar?.refresh(); }
  };

  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(() => game.settings.set(MODULE_ID, SETTING, opts).catch((e) => console.warn(`${MODULE_ID} | depth view`, e)), 600);
  }
  function saveBrush() {
    clearTimeout(brushT);
    brushT = setTimeout(() => game.settings.set(MODULE_ID, BRUSH_SETTING, brush).catch((e) => console.warn(`${MODULE_ID} | depth brush`, e)), 600);
  }

  // ---------------------------------------------------------------- pointer

  const onPointer = (ev) => {
    ptr.x = ev.clientX; ptr.y = ev.clientY; ptr.over = ev.target === canvas?.app?.view;
    bar?.pointer(ptr);
    const s = session();
    if (s && (stroking || s.draft)) s.move(ev);
    drawRing();
  };
  /** Left button on the board with a brush: the stroke is ours (Foundry never sees the press: no selection box, no ping). */
  const onDown = (ev) => {
    if (ev.button !== 0 || ev.target !== canvas?.app?.view) return;
    const t = paintTool();
    if (!drawable(t)) return;
    ev.stopImmediatePropagation(); ev.preventDefault();
    ensureSession();
    const s = session();
    if (!s) return;
    // (another GM paints this scene: look only, the bar offers "take over")
    if (t !== "pick" && !mayPaint()) return;
    if (s.down(ev, t) && t !== "pick") {
      if (s.stroking) stroking = true;
      if (s.stroking || s.draft) window.addEventListener("keydown", onEsc, true);
    }
    bar?.refresh(); drawRing();
  };
  const onUp = (ev) => {
    if (!stroking || ev.button !== 0) return;
    stroking = false;
    const s = session();
    s?.up();
    if (!s?.draft) window.removeEventListener("keydown", onEsc, true);
    bar?.refresh(); drawRing();
  };
  /** Escape while a stroke is painted or a shape drafted: taken back (only then: Escape is Foundry's otherwise). */
  const onEsc = (ev) => {
    const s = session();
    if (ev.key !== "Escape" || !(stroking || s?.draft)) return;
    ev.stopImmediatePropagation(); ev.preventDefault();
    stroking = false;
    window.removeEventListener("keydown", onEsc, true);
    s?.cancel();
    drawRing();
  };

  /** The brush ring where the GM looks, and a thin one where the stroke really paints when the map leans (design §2.3). */
  function drawRing() {
    if (ringRq) return;
    ringRq = requestAnimationFrame(() => { ringRq = 0; ringNow(); });
  }
  function ringNow() {
    const L = canvas?.[LAYER], t = paintTool(), ps = session(), dr = ps?.draft ?? null;
    const show = onLayer && !!L && ((ptr.over && drawable(t)) || !!dr);
    if (!show) { if (ring) ring.visible = false; return; }
    if (!ring || ring.destroyed) { ring = new PIXI.Graphics(); ring.eventMode = "none"; L.addChild(ring); }
    const view = canvas.app.view.getBoundingClientRect(), s = { x: ptr.x - view.left, y: ptr.y - view.top };
    const inv = canvas.stage.worldTransform, p = inv.applyInverse(new PIXI.Point(s.x, s.y));
    const zoom = canvas.stage.scale.x || 1, grid = canvas.dimensions?.size ?? 100, o = brushOpts();
    const r = t === "pick" ? 6 / zoom : o.size * grid, lw = 1.5 / zoom;
    ring.clear();
    // shapes (phase 3): the draft's outline where the GM sees it (texels -> screen, minus the anchor -> scene), a cross otherwise
    if (SHAPES.includes(t) || dr) {
      const sc = (q) => { const a = ps?.screenOfTexel(q, dr?.anchor); return a ? inv.applyInverse(new PIXI.Point(a.x, a.y)) : null; };
      const line = (pts, close) => {
        const P = pts.map(sc).filter(Boolean);
        if (P.length < 2) return;
        for (const [wd, col, al] of [[lw * 2.5, 0x000000, 0.45], [lw, 0xffd27a, 0.95]]) {
          ring.lineStyle(wd, col, al).moveTo(P[0].x, P[0].y);
          for (const q of P.slice(1)) ring.lineTo(q.x, q.y);
          if (close) ring.lineTo(P[0].x, P[0].y);
        }
      };
      if (dr?.tool === "rect") { const a = dr.pts[0], b = dr.cur; line([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], true); }
      else if (dr?.tool === "poly") {
        line([...dr.pts, dr.cur], false);
        const f = sc(dr.pts[0]);
        if (f) ring.lineStyle(lw, 0xffd27a, 0.95).drawCircle(f.x, f.y, 8 / zoom);
      } else if (dr?.tool === "ramp") {
        line([dr.pts[0], dr.cur], false);
        const a = sc(dr.pts[0]), b = sc(dr.cur);
        if (a && b) {
          const dx = b.x - a.x, dy = b.y - a.y, L2 = Math.hypot(dx, dy) || 1, nx = (-dy / L2) * r, ny = (dx / L2) * r;
          ring.lineStyle(lw, 0xffffff, 0.6).moveTo(a.x + nx, a.y + ny).lineTo(b.x + nx, b.y + ny).moveTo(a.x - nx, a.y - ny).lineTo(b.x - nx, b.y - ny);
        }
      }
      if (t === "stamp") {
        // the stamp's square (the picture's aspect is shown once placed), turned
        const an = (o.angle * Math.PI) / 180, c = Math.cos(an), sn = Math.sin(an);
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: p.x + (x * c - y * sn) * r, y: p.y + (x * sn + y * c) * r }));
        ring.lineStyle(lw * 2.5, 0x000000, 0.45).drawPolygon(corners.flatMap((q) => [q.x, q.y]));
        ring.lineStyle(lw, 0xffffff, 0.95).drawPolygon(corners.flatMap((q) => [q.x, q.y]));
      } else if (t === "ramp" && !dr) ring.lineStyle(lw, 0xffffff, 0.8).drawCircle(p.x, p.y, r);
      const k = 7 / zoom;
      ring.lineStyle(lw, 0xffffff, 0.95).moveTo(p.x - k, p.y).lineTo(p.x + k, p.y).moveTo(p.x, p.y - k).lineTo(p.x, p.y + k);
      ring.visible = true;
      return;
    }
    ring.lineStyle(lw * 2.5, 0x000000, 0.45).drawCircle(p.x, p.y, r);
    ring.lineStyle(lw, t === "pick" ? 0x7fd0ff : holdFlat || o.flat ? 0x9be564 : 0xffffff, 0.95).drawCircle(p.x, p.y, r);
    if (o.soft > 0 && t !== "pick") ring.lineStyle(lw, 0xffffff, 0.35).drawCircle(p.x, p.y, r * (1 - o.soft));
    const a = session()?.anchor;
    if (a && Math.hypot(a.x, a.y) > 2) {
      const q = inv.applyInverse(new PIXI.Point(s.x + a.x, s.y + a.y));
      ring.lineStyle(lw, 0xffd27a, 0.8).drawCircle(q.x, q.y, r);
    }
    ring.visible = true;
  }

  function setLayer(on) {
    if (onLayer === on) return;
    onLayer = on;
    const fn = on ? "addEventListener" : "removeEventListener";
    window[fn]("pointermove", onPointer, { capture: true, passive: true });
    window[fn]("pointerdown", onDown, { capture: true });
    window[fn]("pointerup", onUp, { capture: true });
    if (on) {
      const o = options();
      // entering the layer shows the last preview (the map is never left as it was on entry: the layer is the preview)
      if (o.mode === "off") { opts = { ...o, mode: o.last }; save(); }
      barP ??= import("./depth-bar.mjs").then((m) => { bar = m.createBar(MODULE_ID, ctl, host); if (!onLayer) { bar.destroy(); bar = null; } })
        .catch((e) => console.warn(`${MODULE_ID} | depth bar`, e)).finally(() => { barP = null; });
      if (bar) bar.show(true);
      warnClashes();
    } else {
      // Leaving ALWAYS works (2026-12-02, owner: "you can't leave the depth painting mode" on a server that had not loaded the
      // module's `socket: true` yet): every step of the way out is guarded on its own, nothing on it is awaited, and the lock /
      // the save run detached afterwards (they may wait on the network or fail: the layer is closed by then either way).
      const step = (what, fn) => { try { fn(); } catch (e) { console.warn(`${MODULE_ID} | depth layer leave: ${what}`, e); } };
      ptr.over = false; holdPick = holdFlat = false;
      window.removeEventListener("keydown", onEsc, true);
      const s = session(), wasStroking = stroking;
      stroking = false;
      step("stroke", () => { if (wasStroking) s?.up(); });
      step("draft", () => { if (s?.draft) s.cancel(); });
      step("bar", () => bar?.destroy());
      bar = null;
      if (ring) ring.visible = false;
      // leaving the layer saves (design §3.5) and lets the lock go; the session stays with the view (undo history) until the scene goes
      // BH6-MPX2: the lock is taken off this page NOW (the scene's lease, not the one on the board once the save is in: a scene
      // change leaves the layer while the save uploads) and released on the server after the save
      let letGo = () => {}, sv = null;
      step("lock", () => { letGo = dropLock(); });
      step("save", () => { sv = s?.save("layer"); });
      Promise.resolve(sv).catch(() => false).finally(() => step("lock", letGo));
      step("preview", apply);
      return;
    }
    apply();
  }

  // ---------------------------------------------------------------- phase 3: the painters' lock (design §3.5)

  // MPX-3 (2026-12-02): a moinen-sync S7 lease per scene (sync/lib.mjs leaseOf): owned by this PAGE, server time, dead with its
  // user or page; claimed with the first edit, renewed every LOCK_REFRESH_MS while the layer is open, released when it closes.
  let lockTimer = 0, hadLock = false, claiming = null;
  const sceneFlag = () => canvas?.scene?.flags?.[MODULE_ID] ?? {};
  const lockLease = (sc = canvas?.scene) => (sc && isGM() ? leaseOf(sc, "editLock", { ttl: LOCK_STALE_MS }) : null);
  /** Who may paint this scene now ({state: free / mine / other, user, name}). */
  function lockInfo() {
    let cur = null;
    try { cur = lockLease()?.current() ?? null; } catch (e) { console.warn(`${MODULE_ID} | depth lock`, e); }
    const l = lockState(cur, pageId());
    return { ...l, name: l.user ? game.users?.get(l.user)?.name ?? "?" : "" };
  }
  /** Take the lock with the first edit (and keep it fresh every LOCK_REFRESH_MS while the layer is open). */
  function claim() {
    hadLock = true;
    const lease = lockLease();
    if (lease && !claiming && lockInfo().state !== "mine") {
      claiming = lease.claim().catch((e) => { console.warn(`${MODULE_ID} | depth lock`, e); return false; }).finally(() => { claiming = null; bar?.refresh(); });
    }
    if (!lockTimer) lockTimer = setInterval(() => {
      if (!onLayer || lockInfo().state !== "mine") { clearInterval(lockTimer); lockTimer = 0; return; }
      lockLease()?.renew().catch((e) => console.warn(`${MODULE_ID} | depth lock`, e));
    }, LOCK_REFRESH_MS);
  }
  /**
   * This page stops holding the lock of the scene on the board now (no renewing, no "took over" notice); the returned fn()
   * releases THAT scene's lease on the server (call it at once, or after a save: by then the board may show another scene).
   */
  function dropLock() {
    clearInterval(lockTimer); lockTimer = 0;
    const had = hadLock;
    hadLock = false;
    // (detached, never awaited by the caller: without the socket a claim / release answers false after the library's timeouts;
    // a lease that is not released lapses by itself after LOCK_STALE_MS)
    let lease = null;
    try { lease = had ? lockLease() : null; } catch (e) { console.warn(`${MODULE_ID} | depth lock`, e); }
    const pending = claiming;
    if (!lease) return () => {};
    return () => {
      // (back on the layer of the same scene and painting again before the save was in: the lock is this page's again, kept)
      if (hadLock && lockLease() === lease) return;
      Promise.resolve(pending).catch(() => false).then(() => lease.release()).catch((e) => console.warn(`${MODULE_ID} | depth lock`, e));
    };
  }
  /** Before an edit: free or mine = take it; another GM's = a warning, nothing painted. */
  function mayPaint() {
    const l = lockInfo();
    if (l.state === "other") {
      ui.notifications?.warn(game.i18n.format("MMPX.Depth.LockedBy", { name: l.name }));
      bar?.refresh();
      return false;
    }
    claim();
    return true;
  }
  /** "Take over" (asks first): the other GM's client saves what it has and stops painting (lockChanged there). */
  async function takeOver(confirm = true) {
    const l = lockInfo();
    if (l.state !== "other") return false;
    if (confirm && !(await ask("TakeTitle", "TakeText", { name: l.name }))) return false;
    // the other page's lease is ended (until = 0: lapsed, its gen kept so this page's claim gets a higher one; its client saves
    // and stops once this page's claim lands: lockChanged there), then this page claims it like a free one
    const sc = canvas?.scene, lease = lockLease(sc);
    if (!sc || !lease) return false;
    try { await flagPatch(sc, { "editLock.until": 0 }); } catch (e) { console.warn(`${MODULE_ID} | depth lock`, e); return false; }
    await claiming;
    hadLock = true;
    const won = await lease.claim().catch(() => false);
    claim();
    bar?.refresh();
    return won;
  }
  /** main.mjs: the scene's lock changed. Someone else took it from this GM: save, stop the stroke, say so. */
  function lockChanged() {
    const l = lockInfo();
    if (hadLock && l.state === "other") {
      hadLock = false;
      clearInterval(lockTimer); lockTimer = 0;
      const s = session();
      if (stroking) { stroking = false; s?.up(); }
      if (s?.draft) s.cancel();
      s?.save("takeover");
      ui.notifications?.info(game.i18n.format("MMPX.Depth.TookOver", { name: l.name }));
    }
    bar?.refresh();
  }

  // ---------------------------------------------------------------- phase 3: versions, clear all, generated again, bake

  async function ask(title, text, data = null) {
    const D = foundry.applications?.api?.DialogV2;
    if (!D) return globalThis.confirm?.(game.i18n.format(`MMPX.Depth.${text}`, data ?? {})) ?? false;
    return D.confirm({
      window: { title: game.i18n.localize(`MMPX.Depth.${title}`) },
      content: `<p>${game.i18n.format(`MMPX.Depth.${text}`, data ?? {})}</p>`, rejectClose: false, modal: true
    }).catch(() => false);
  }
  /** A paint session that is ready (opened for the action if the tool had none), or null. */
  async function readySession() {
    ensureSession(true);
    for (let k = 0; k < 200; k++) {
      const s = session();
      if (s?.phase === "ready") return s;
      if (s?.phase === "error" || !onLayer) return null;
      if (!s && !paintP) ensureSession(true);
      await new Promise((res) => setTimeout(res, 50));
    }
    return null;
  }
  /**
   * Asks, then gives the session that may act on the answer: the one taken before the question is dead when the view was hot
   * swapped or reloaded while the dialog was up (BH9-MPX1). Null = not confirmed, or another map is on the board now.
   */
  async function confirmed(s, title, text) {
    const at = host.view();
    const scene = at?.scene, key = at?.mapKey;
    if (!(await ask(title, text))) return null;
    const next = await readySession(), v = host.view();
    return next && v?.scene === scene && v?.mapKey === key && mayPaint() ? next : null;
  }
  const entryNow = () => { const v = host.view(); return v?.mapKey ? sceneFlag().edits?.[v.mapKey] ?? null : null; };
  /** This map's saved versions, newest first. */
  const versions = () => versionList(entryNow());
  async function clearAll(confirm = true) {
    let s = await readySession();
    if (!s || !mayPaint()) return false;
    if (confirm && !(s = await confirmed(s, "ClearTitle", "ClearText"))) return false;
    return s.clearAll();
  }
  /** Restore version i of versions() (-1: the generated depth = every edit cleared). */
  async function restore(i) {
    const s = await readySession();
    if (!s || !mayPaint()) return false;
    if (Number(i) === -1) return s.clearAll();
    const ver = versions()[Number(i)];
    if (!ver || ver.current) return false;
    try { return await s.restore(ver); } catch (e) {
      ui.notifications?.error(game.i18n.format("MMPX.Depth.RestoreFailed", { error: String(e?.message ?? e) }));
      return false;
    }
  }
  async function versionsDialog() {
    const list = versions(), D = foundry.applications?.api?.DialogV2;
    if (!D) return;
    const at = host.view(), scene = at?.scene, key = at?.mapKey;
    const L = textOf("Depth");
    const row = (x, i) => {
      const what = `${new Date(x.at || x.rev).toLocaleString()} · ${esc(game.users?.get(x.by)?.name ?? "?")}${x.empty ? ` · ${esc(L("VersionEmpty"))}` : ""}`;
      return `<label class="mmpx-ver"><input type="radio" name="ver" value="${i}"${x.current ? " disabled" : i === 1 ? " checked" : ""}> ${x.current ? `<b>${esc(L("VersionCurrent"))}</b> ` : ""}${what}</label>`;
    };
    const content = `<p>${esc(L("VersionsHint"))}</p><div class="mmpx-vers">${list.map(row).join("")}
      <label class="mmpx-ver"><input type="radio" name="ver" value="-1"${list.length < 2 ? " checked" : ""}> ${esc(L("VersionGenerated"))}</label></div>`;
    const pick = await D.wait({
      window: { title: L("Versions") }, content, rejectClose: false, modal: true,
      buttons: [
        { action: "restore", label: L("Restore"), icon: "fa-solid fa-clock-rotate-left", default: true, callback: (ev, b) => b.form?.elements?.ver?.value ?? "" },
        { action: "cancel", label: L("Cancel") }
      ]
    }).catch(() => null);
    if (pick === null || pick === undefined || pick === "" || pick === "cancel") return;
    // (another map now, or a save meanwhile moved the list along: the picked version is found again by its revision)
    const v = host.view(), i = Number(pick);
    if (v?.scene !== scene || v?.mapKey !== key) return;
    const now = i === -1 ? -1 : versions().findIndex((x) => x.rev === list[i]?.rev);
    // (-1 = "the generated depth": a picked version that fell out of the list meanwhile must not turn into that)
    if (i === -1 || now >= 0) await restore(now);
  }
  /** Was this map's depth generated again since its edits were painted? (the bar's warning) */
  function genWarning() {
    const v = host.view();
    return !!v?.depth && v.phase === "live" && genChanged(entryNow(), v.depth);
  }
  /** The warning's answers: keep (the edits now belong to this depth), drop the offsets, drop everything. */
  async function genAnswer(kind) {
    const v = host.view(), sc = canvas?.scene;
    if (!v?.mapKey || !sc) return false;
    if (kind === "keep") {
      if (!mayPaint()) return false;
      await flagPatch(sc, { [`edits.${v.mapKey}.gen`]: { path: v.depth?.path ?? "", rev: v.depth?.rev ?? null } });
      return true;
    }
    const s = await readySession();
    if (!s || !mayPaint()) return false;
    if (kind === "all") return clearAll(true);
    return s.removeOffsets();
  }
  async function bake(confirm = true) {
    let s = await readySession();
    if (!s || !mayPaint()) return false;
    if (confirm && !(s = await confirmed(s, "BakeTitle", "BakeText"))) return false;
    return s.bake();
  }
  /** Give this map the depth it had before its bake (and the edits it had then). */
  async function unbake(confirm = true) {
    const v = host.view(), sc = canvas?.scene, bk = v ? bakedOf(sceneFlag(), v.src) : null;
    if (!bk || !sc || !mayPaint()) return false;
    if (confirm && !(await ask("UnbakeTitle", "UnbakeText"))) return false;
    await session()?.save("unbake");
    // one update: auto.<map>.baked with its edits entry (an absent value deletes the key; a key not stored writes nothing)
    await flagPatch(sc, { [`auto.${v.mapKey}.baked`]: bk.prev.baked ?? undefined, [`edits.${v.mapKey}`]: bk.prev.edits ?? undefined });
    return true;
  }

  // ---------------------------------------------------------------- phase 3: stamps (owner: "uploadable own shapes")

  // per-key writes on the adding GM's own User document, merged for reading (MPX-5, depth-shape-core.mjs stampKey / mergeStamps);
  // the old world list is only read
  const stampList = () => mergeStamps(read(STAMPS_SETTING), (game.users?.contents ?? []).map((u) => u.flags?.[MODULE_ID]?.stamps));
  /** The file picker in the world's stamp folder (upload there or pick any image); the pick joins the world's list. */
  async function addStampDialog() {
    const FP = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
    if (!FP || !isGM()) return;
    const dirs = stampDir(game.world.id);
    for (const d of dirs) { try { await FP.createDirectory("data", d); } catch { /* exists */ } }
    new FP({
      type: "image", current: dirs[dirs.length - 1],
      callback: async (path) => {
        if (!path) return;
        const at = game.time?.serverTime ?? Date.now();
        await game.user.update(stampUpdate(MODULE_ID, game.user.flags?.[MODULE_ID]?.stamps, path, at, _del));
        ctl.setBrush({ stamp: path });
      }
    }).render(true);
  }

  let warned = false;
  /** The keys must not clash with Foundry or another module of this world (lesson: Space / pause): warn once in the console. */
  function warnClashes() {
    if (warned) return;
    warned = true;
    try {
      const out = [];
      for (const a of Object.keys(PAINT_KEYS)) out.push(...keyClashes(game.keybindings.bindings, `${MODULE_ID}.${a}`).filter((c) => !c.action.startsWith(`${MODULE_ID}.`)));
      if (out.length) console.warn(`${MODULE_ID} | Depth layer keys also bound to: ${out.map((x) => `${x.action} (${x.key})`).join(", ")}`);
    } catch { /* no bindings yet */ }
  }

  const ctl = {
    options, wanted, apply, brush: brushOpts, tool, paintTool, session,
    get onLayer() { return onLayer; },
    get pointer() { return ptr; },
    get holdPick() { return holdPick; },
    /** Flat map while painting (design §2.3): the toggle or the held key, only on the layer (main.mjs frameState). */
    flatNow: () => onLayer && (holdFlat || brushOpts().flat),
    /** New options from the bar / key: taken at once, saved a moment later. */
    setOptions(o) { opts = cleanView(o); save(); apply(); bar?.refresh(); },
    setMode(mode) { ctl.setOptions(withMode(options(), mode)); },
    setBrush(o) { brush = cleanBrush({ ...brushOpts(), ...(o ?? {}) }); saveBrush(); drawRing(); bar?.refresh(); },
    /** The scene configuration's tab: a preview mode while it is open (null = closed / off). */
    setTab(scene, mode) {
      const next = scene && mode && mode !== "off" ? { sceneId: scene.id, mode } : null;
      if (JSON.stringify(next) === JSON.stringify(tab)) return;
      // (only that scene's own window takes its preview away: closing another scene's configuration leaves it)
      if (!next && tab && scene && scene.id !== tab.sceneId) return;
      tab = next;
      apply();
    },
    tabMode: (scene) => (tab && scene && tab.sceneId === scene.id ? tab.mode : "off"),
    /** Open the layer (the tab's button); the tab's pick becomes the layer's mode. */
    openLayer(mode = null) {
      if (mode && mode !== "off") opts = withMode(options(), mode), save();
      tab = null;
      const L = canvas?.[LAYER];
      if (L) L.activate(); else ui.controls?.activate?.({ control: LAYER });
    },
    /** main.mjs: the view went live (its depth is on the GPU). */
    viewLive() { apply(); bar?.refresh(); },
    toolChanged() { if (session()?.draft) session().cancel(); apply(); drawRing(); bar?.refresh(); },
    undo: () => session()?.undo() ?? false,
    redo: () => session()?.redo() ?? false,
    saveNow: () => session()?.save("manual"),
    lockInfo, takeOver, lockChanged, mayPaint, versions, versionsDialog, restore, clearAll, genWarning, genAnswer, bake, unbake,
    stampList, addStampDialog,
    isBaked: () => host.view()?.depth?.source === "baked",
    hasDamage: () => !!host.hasDamage?.(),
    status() {
      const v = host.view();
      return {
        onLayer, tab, tool: tool(), options: options(), brush: brushOpts(), wanted: wanted(), preview: v?.preview?.status() ?? null,
        depthOnly: !!v?.d?.depthOnly, bar: !!bar, flat: ctl.flatNow(), paint: v?.paint?.status() ?? null,
        lock: lockInfo(), regenerated: genWarning(), baked: v?.depth?.source === "baked", damageHidden: !!(onLayer && options().hideDamage && host.hasDamage?.())
      };
    },
    layerChanged: setLayer
  };

  const Base = foundry.canvas.layers.InteractionLayer;
  class DepthLayer extends Base {
    static get layerOptions() { return foundry.utils.mergeObject(super.layerOptions, { name: LAYER, zIndex: DEPTH_LAYER_Z }); }
    static prepareSceneControls() {
      if (!game.user?.isGM) return null;
      const tools = {};
      ["inspect", ...BRUSHES, ...SHAPES, "pick"].forEach((name, i) => {
        tools[name] = {
          name, order: i + 1, title: `MMPX.Depth.Tool.${name}`, icon: TOOL_ICONS[name],
          onChange: (ev, active) => { if (active) queueMicrotask(() => ctl.toolChanged()); }
        };
      });
      tools.flat = {
        name: "flat", order: 20, title: "MMPX.Depth.Tool.flat", icon: "fa-solid fa-layer-group", toggle: true, active: brushOpts().flat,
        onChange: (ev, active) => ctl.setBrush({ flat: !!active })
      };
      return {
        name: LAYER, order: 90, title: "MMPX.Depth.Control", icon: "fa-solid fa-mountain-sun", layer: LAYER, visible: true,
        onChange: (ev, active) => { if (active) canvas[LAYER]?.activate(); },
        tools, activeTool: "inspect"
      };
    }
    _activate() { setLayer(true); }
    _deactivate() { setLayer(false); }
    /** Ctrl+Z (Foundry's own undo key, sent to the active layer): undo a stroke. */
    _onUndoKey(event) { const s = session(); if (!s) return false; s.undo(); return true; }
  }
  CONFIG.Canvas.layers[LAYER] = { layerClass: DepthLayer, group: "interface" };
  return ctl;
}
