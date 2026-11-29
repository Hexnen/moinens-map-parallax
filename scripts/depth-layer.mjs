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
import { cleanView, toggleView, withMode, keyClashes, DEPTH_LAYER_Z } from "./depth-view-core.mjs";
import { cleanBrush, sizeStep, strengthStep, BRUSHES } from "./depth-edit-core.mjs";

export const LAYER = "mmpxDepth";
const KEY = "depthPreview";
const SETTING = "depthView";
const BRUSH_SETTING = "depthBrush";
/** Reasons a scene shows no effect that a GM's preview may still load the depth for (switches only; not video / no map). */
export const PREVIEW_ONLY_WHY = new Set(["world", "scene", "client", "reducedMotion", "worldLight", "lightClient", "strength"]);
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
  smooth: "fa-solid fa-droplet", erase: "fa-solid fa-eraser", pick: "fa-solid fa-eye-dropper"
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

  const read = (k) => { try { return game.settings.get(MODULE_ID, k); } catch { return null; } };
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
    ensureSession();
    v?.paint?.wantDiff(want?.mode === "diff");
    if (!want) {
      if (v?.preview) { try { v.preview.destroy(); } catch { /* gone */ } v.preview = null; }
      // a view that loaded the depth only for the preview gives it back
      if (v?.d?.depthOnly) host.refresh("preview");
      return;
    }
    // the scene shows no effect (its switches): load the depth for the preview only (main.mjs start)
    if (v && !v.d?.on && PREVIEW_ONLY_WHY.has(v.d?.why)) { host.refresh("preview"); return; }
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
  function ensureSession() {
    const v = host.view();
    if (!onLayer || !v || v.phase !== "live" || v.paint || paintP || v.d?.depthOnly || !v.cacheKey || v.swapQ?.length) return;
    const t = tool();
    if (!(BRUSHES.includes(t) || t === "pick" || options().mode === "diff")) return;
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
    if (stroking) session()?.move(ev);
    drawRing();
  };
  /** Left button on the board with a brush: the stroke is ours (Foundry never sees the press: no selection box, no ping). */
  const onDown = (ev) => {
    if (ev.button !== 0 || ev.target !== canvas?.app?.view) return;
    const t = paintTool();
    if (!(BRUSHES.includes(t) || t === "pick")) return;
    ev.stopImmediatePropagation(); ev.preventDefault();
    ensureSession();
    const s = session();
    if (!s) return;
    if (s.down(ev, t) && t !== "pick" && s.stroking) {
      stroking = true;
      window.addEventListener("keydown", onEsc, true);
    }
    bar?.refresh();
  };
  const onUp = (ev) => {
    if (!stroking || ev.button !== 0) return;
    stroking = false;
    window.removeEventListener("keydown", onEsc, true);
    session()?.up();
    bar?.refresh();
  };
  /** Escape while a stroke is painted: the stroke is taken back (only then: Escape is Foundry's otherwise). */
  const onEsc = (ev) => {
    if (ev.key !== "Escape" || !stroking) return;
    ev.stopImmediatePropagation(); ev.preventDefault();
    stroking = false;
    window.removeEventListener("keydown", onEsc, true);
    session()?.cancel();
  };

  /** The brush ring where the GM looks, and a thin one where the stroke really paints when the map leans (design §2.3). */
  function drawRing() {
    if (ringRq) return;
    ringRq = requestAnimationFrame(() => { ringRq = 0; ringNow(); });
  }
  function ringNow() {
    const L = canvas?.[LAYER], t = paintTool(), show = onLayer && ptr.over && (BRUSHES.includes(t) || t === "pick") && !!L;
    if (!show) { if (ring) ring.visible = false; return; }
    if (!ring || ring.destroyed) { ring = new PIXI.Graphics(); ring.eventMode = "none"; L.addChild(ring); }
    const view = canvas.app.view.getBoundingClientRect(), s = { x: ptr.x - view.left, y: ptr.y - view.top };
    const inv = canvas.stage.worldTransform, p = inv.applyInverse(new PIXI.Point(s.x, s.y));
    const zoom = canvas.stage.scale.x || 1, grid = canvas.dimensions?.size ?? 100, o = brushOpts();
    const r = t === "pick" ? 6 / zoom : o.size * grid, lw = 1.5 / zoom;
    ring.clear();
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
      ptr.over = false; holdPick = holdFlat = false;
      if (stroking) { stroking = false; window.removeEventListener("keydown", onEsc, true); session()?.up(); }
      // leaving the layer saves (design §3.5); the session stays with the view (undo history) until the scene goes
      session()?.save("layer");
      bar?.destroy(); bar = null;
      if (ring) ring.visible = false;
    }
    apply();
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
    toolChanged() { apply(); drawRing(); bar?.refresh(); },
    undo: () => session()?.undo() ?? false,
    redo: () => session()?.redo() ?? false,
    saveNow: () => session()?.save("manual"),
    status() {
      const v = host.view();
      return {
        onLayer, tab, tool: tool(), options: options(), brush: brushOpts(), wanted: wanted(), preview: v?.preview?.status() ?? null,
        depthOnly: !!v?.d?.depthOnly, bar: !!bar, flat: ctl.flatNow(), paint: v?.paint?.status() ?? null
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
      ["inspect", ...BRUSHES, "pick"].forEach((name, i) => {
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
