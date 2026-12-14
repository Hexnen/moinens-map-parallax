// The scene's viewpoint: a map picture is often not drawn from straight above its middle. The GM drags a dot on the map to where it
// was drawn from; the lean centre of the parallax then sits at the same relative place on the screen (core.mjs leanCentre), and
// every reader of the frame's lean (map, tiles, tokens, lights, tilt-shift, api.surface) follows from main.mjs filterState.
// Stored as the scene flag `viewpoint` = {x, y}, shares of the map; absent = the middle. While the dot is dragged this client uses
// the dragged value (live preview, nothing written); letting go writes the flag, which every client reads on its next frame.
// The dot is a plain DOM element over the board, so it works on any canvas layer and takes no keys.
import { cleanViewpoint, leanCentre, clamp } from "./core.mjs";
import { follow } from "./light.mjs";
import { flagPatch } from "./sync/lib.mjs";
import { escTextOf, textOrFormatOf } from "./util.mjs";

const FLAG = "viewpoint";
/** The lean centre glides to a new value (another client's change, "Centre"); under the GM's drag it is as good as immediate. */
const TAU_S = 0.12, DRAG_TAU_S = 0.02;
/** The dot snaps to the middle of the map within this many screen px of it. */
const SNAP_PX = 8;

/** deps: MODULE_ID, mapRect() (main.mjs: the scene's map rect, scene px). */
export function createViewpoint({ MODULE_ID, mapRect }) {
  const t = textOrFormatOf("Viewpoint");
  let drag = null;     // {id, at}: the value under the GM's drag (this client only), at = {x, y} or null (the middle)
  let ui = null;       // the open editor: {sceneId, root, dot, mark, bar, value, centre, tick}

  const stored = (scene) => cleanViewpoint(scene?.flags?.[MODULE_ID]?.[FLAG]);
  const used = (scene) => (drag && drag.id === scene?.id ? drag.at : stored(scene));

  /** The lean centre (screen px) of view `v` this frame (main.mjs filterState, once a frame). */
  function centre(v, sw, sh, now) {
    const at = used(v.scene), to = { x: at?.x ?? 0.5, y: at?.y ?? 0.5 };
    let cur = v.vp ?? to;
    if (cur !== to) cur = follow(cur, to, (now - v.vpT) / 1000, drag ? DRAG_TAU_S : TAU_S);
    if (Math.abs(cur.x - to.x) < 1e-4 && Math.abs(cur.y - to.y) < 1e-4) cur = to;   // (the middle is exactly the middle again)
    v.vp = cur; v.vpT = now;
    return leanCentre(cur, sw, sh);
  }

  const text = (scene) => {
    const at = used(scene);
    return at ? t("At", { x: Math.round(at.x * 100), y: Math.round(at.y * 100) }) : t("AtCentre");
  };

  /** GM: store the viewpoint of `scene` (null = the middle: the flag goes). */
  async function set(value, scene = canvas?.scene) {
    if (!game.user?.isGM || !scene) return false;
    await flagPatch(scene, { [FLAG]: cleanViewpoint(value) ?? undefined });
    return true;
  }

  /** Screen px of the board of the map's share (x, y). */
  function screenOf(x, y) {
    const r = mapRect();
    return canvas.stage.worldTransform.apply({ x: r.x + x * r.w, y: r.y + y * r.h });
  }

  /** The viewpoint under the client point (px of the page), snapped to the middle close to it. */
  function valueAt(clientX, clientY) {
    const b = canvas.app.view.getBoundingClientRect(), r = mapRect();
    const s = { x: clientX - b.left, y: clientY - b.top };
    const mid = screenOf(0.5, 0.5);
    if (Math.hypot(s.x - mid.x, s.y - mid.y) <= SNAP_PX) return null;
    const p = canvas.stage.worldTransform.applyInverse(s);
    return cleanViewpoint({ x: clamp((p.x - r.x) / r.w, 0, 1), y: clamp((p.y - r.y) / r.h, 0, 1) });
  }

  /** Before the next paint: the dot and the middle's mark where they lie on the map now, the bar's words. */
  function place() {
    if (!ui) return;
    const scene = canvas?.scene;
    if (!scene || scene.id !== ui.sceneId) return close();
    const b = canvas.app.view.getBoundingClientRect(), at = used(scene);
    const put = (el, s) => { el.style.transform = `translate(${b.left + s.x}px, ${b.top + s.y}px)`; };
    put(ui.dot, screenOf(at?.x ?? 0.5, at?.y ?? 0.5));
    put(ui.mark, screenOf(0.5, 0.5));
    const words = text(scene);
    if (ui.value.textContent !== words) ui.value.textContent = words;
    ui.centre.disabled = !at;
    const running = !!game.modules.get(MODULE_ID)?.api?.status?.()?.decision?.parallax;
    ui.note.hidden = running;
  }

  function open() {
    if (!game.user?.isGM || !canvas?.ready || !canvas.scene) return false;
    if (ui) return true;
    const L = escTextOf("Viewpoint");
    const root = document.createElement("div");
    root.className = "mmpx-viewpoint";
    root.innerHTML = `
      <div class="mmpx-vp-mark"></div>
      <div class="mmpx-vp-dot"></div>
      <div class="mmpx-vp-bar">
        <span class="mmpx-vp-title"><i class="fa-solid fa-circle-dot" inert></i> ${L("Title")}</span>
        <span class="mmpx-vp-value"></span>
        <span class="mmpx-vp-help">${L("Drag")}</span>
        <span class="mmpx-vp-note" hidden>${L("NoParallax")}</span>
        <button type="button" data-act="centre"><i class="fa-solid fa-arrows-to-circle" inert></i> ${L("Centre")}</button>
        <button type="button" data-act="done"><i class="fa-solid fa-check" inert></i> ${L("Done")}</button>
      </div>`;
    document.body.append(root);
    const q = (s) => root.querySelector(s);
    const scene = canvas.scene;
    ui = {
      sceneId: scene.id, root, dot: q(".mmpx-vp-dot"), mark: q(".mmpx-vp-mark"), value: q(".mmpx-vp-value"),
      note: q(".mmpx-vp-note"), centre: q('[data-act="centre"]'), tick: () => place()
    };
    q('[data-act="centre"]').addEventListener("click", () => set(null, scene).catch((e) => console.warn(`${MODULE_ID} | viewpoint`, e)));
    q('[data-act="done"]').addEventListener("click", () => close());
    const dot = ui.dot;
    let grab = null;   // the pointer's offset from the dot's centre when it was taken (no jump on press)
    dot.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault(); ev.stopPropagation();
      const b = dot.getBoundingClientRect();
      grab = { x: ev.clientX - (b.left + b.width / 2), y: ev.clientY - (b.top + b.height / 2), moved: false };
      dot.setPointerCapture(ev.pointerId);
      dot.classList.add("mmpx-vp-held");
    });
    dot.addEventListener("pointermove", (ev) => {
      if (!grab) return;
      grab.moved = true;
      drag = { id: scene.id, at: valueAt(ev.clientX - grab.x, ev.clientY - grab.y) };
    });
    const release = async (keep) => {
      if (!grab) return;
      const moved = grab.moved;
      grab = null;
      dot.classList.remove("mmpx-vp-held");
      const mine = drag;
      // (the dragged value stands until the saved one is in, so the lean does not step back for a frame)
      if (keep && moved && mine) await set(mine.at, scene).catch((e) => console.warn(`${MODULE_ID} | viewpoint`, e));
      if (drag === mine) drag = null;
    };
    dot.addEventListener("pointerup", () => release(true));
    dot.addEventListener("pointercancel", () => release(false));
    canvas.app.ticker.add(ui.tick, null, PIXI.UPDATE_PRIORITY.LOW);
    place();
    return true;
  }

  function close() {
    if (!ui) return;
    canvas?.app?.ticker?.remove?.(ui.tick);
    ui.root.remove();
    ui = null;
    drag = null;
  }

  const api = { get: (scene = canvas?.scene) => stored(scene), set, open, close };
  return { centre, text, close, api, status: () => ({ saved: stored(canvas?.scene), used: used(canvas?.scene), editing: !!ui, dragging: !!drag }) };
}
