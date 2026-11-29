// The "Depth" canvas layer (dev/depth-paint.md §2.1, phase 1 "MVP-a": preview only; phase 2 adds the brush on top of it).
// A GM-only InteractionLayer with its own scene control; while it is active the map shows the depth preview (depth-view.mjs)
// and a thin bar over the board (depth-bar.mjs) holds the preview's options and the height under the cursor. The scene
// configuration's Parallax tab can show the preview too while it is open (scene-config.mjs) and leads here with "Edit depth on
// the map". The preview's options are this client's own (a hidden client setting, read once, written after a change).
//
// Cost: registered at init (a class and a setting); the layer itself is an empty container. Nothing else is loaded or runs
// until a GM opens the layer or picks a preview in the tab: depth-view.mjs / depth-bar.mjs are imported then. Preview off =
// no mesh, no listener, no per-frame work.
import { cleanView, toggleView, withMode, keyClashes } from "./depth-view-core.mjs";

export const LAYER = "mmpxDepth";
const KEY = "depthPreview";
const SETTING = "depthView";
/** Reasons a scene shows no effect that a GM's preview may still load the depth for (switches only; not video / no map). */
export const PREVIEW_ONLY_WHY = new Set(["world", "scene", "client", "reducedMotion", "worldLight", "lightClient", "strength"]);

/**
 * `host` (main.mjs) = { view(), refresh(why), background(), frameState, tileFilterClass, program, warmProgram, distance() }.
 * Returns the controller main.mjs and scene-config.mjs talk to.
 */
export function registerDepthLayer(MODULE_ID, host) {
  let opts = null;            // the client's options (cleanView), read on first use
  let onLayer = false;        // the layer is active
  let tab = null;             // {sceneId, mode}: a preview picked in the scene configuration's tab (while it is open)
  let bar = null, barP = null, saveT = 0;
  const ptr = { x: 0, y: 0, over: false };

  game.settings.register(MODULE_ID, SETTING, { scope: "client", config: false, type: Object, default: {} });
  game.keybindings.register(MODULE_ID, KEY, {
    name: "MMPX.Depth.Key.Name", hint: "MMPX.Depth.Key.Hint",
    editable: [{ key: "KeyV" }], restricted: true,
    // only with the Depth layer active and the cursor over the board; otherwise the key is left to everyone else
    onDown: () => {
      if (!onLayer || !ptr.over) return false;
      ctl.setOptions(toggleView(options()));
      return true;
    }
  });

  const options = () => (opts ??= cleanView((() => { try { return game.settings.get(MODULE_ID, SETTING); } catch { return null; } })()));
  const isGM = () => !!game.user?.isGM;

  /** What the preview shows now (null = nothing): the tab's pick while it is open, else the layer's options. */
  function wanted() {
    if (!isGM()) return null;
    const o = options();
    if (tab && tab.sceneId === canvas?.scene?.id && tab.mode !== "off") return { ...o, mode: tab.mode };
    return onLayer && o.mode !== "off" ? o : null;
  }

  /** Bring the view's preview in line with wanted(). */
  function apply() {
    const v = host.view(), want = wanted();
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

  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(() => game.settings.set(MODULE_ID, SETTING, opts).catch((e) => console.warn(`${MODULE_ID} | depth view`, e)), 600);
  }

  const onPointer = (ev) => { ptr.x = ev.clientX; ptr.y = ev.clientY; ptr.over = ev.target === canvas?.app?.view; bar?.pointer(ptr); };

  function setLayer(on) {
    if (onLayer === on) return;
    onLayer = on;
    const fn = on ? "addEventListener" : "removeEventListener";
    window[fn]("pointermove", onPointer, { capture: true, passive: true });
    if (on) {
      const o = options();
      // entering the layer shows the last preview (the map is never left as it was on entry: the layer is the preview)
      if (o.mode === "off") { opts = { ...o, mode: o.last }; save(); }
      barP ??= import("./depth-bar.mjs").then((m) => { bar = m.createBar(MODULE_ID, ctl, host); if (!onLayer) { bar.destroy(); bar = null; } })
        .catch((e) => console.warn(`${MODULE_ID} | depth bar`, e)).finally(() => { barP = null; });
      if (bar) bar.show(true);
      warnClashes();
    } else {
      ptr.over = false;
      bar?.destroy(); bar = null;
    }
    apply();
  }

  let warned = false;
  /** The key must not clash with Foundry or another module of this world (lesson: Space / pause): warn once in the console. */
  function warnClashes() {
    if (warned) return;
    warned = true;
    try {
      const c = keyClashes(game.keybindings.bindings, `${MODULE_ID}.${KEY}`);
      if (c.length) console.warn(`${MODULE_ID} | the depth preview key is also bound to: ${c.map((x) => x.action).join(", ")}`);
    } catch { /* no bindings yet */ }
  }

  const ctl = {
    options, wanted, apply,
    get onLayer() { return onLayer; },
    get pointer() { return ptr; },
    /** New options from the bar / key: taken at once, saved a moment later. */
    setOptions(o) { opts = cleanView(o); save(); apply(); bar?.refresh(); },
    setMode(mode) { ctl.setOptions(withMode(options(), mode)); },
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
    status() {
      const v = host.view();
      return { onLayer, tab, options: options(), wanted: wanted(), preview: v?.preview?.status() ?? null, depthOnly: !!v?.d?.depthOnly, bar: !!bar };
    },
    layerChanged: setLayer
  };

  const Base = foundry.canvas.layers.InteractionLayer;
  class DepthLayer extends Base {
    static get layerOptions() { return foundry.utils.mergeObject(super.layerOptions, { name: LAYER, zIndex: 0 }); }
    static prepareSceneControls() {
      if (!game.user?.isGM) return null;
      return {
        name: LAYER, order: 90, title: "MMPX.Depth.Control", icon: "fa-solid fa-mountain-sun", layer: LAYER, visible: true,
        onChange: (ev, active) => { if (active) canvas[LAYER]?.activate(); },
        tools: {
          inspect: { name: "inspect", order: 1, title: "MMPX.Depth.ToolInspect", icon: "fa-solid fa-eye" }
        },
        activeTool: "inspect"
      };
    }
    _activate() { setLayer(true); }
    _deactivate() { setLayer(false); }
  }
  CONFIG.Canvas.layers[LAYER] = { layerClass: DepthLayer, group: "interface" };
  return ctl;
}
