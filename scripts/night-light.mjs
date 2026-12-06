// The cursor light at night (owner 2026-12-06: "przyciemnienie mapy do nocy, nie powinno przyciemnić światła kursora paralaksy";
// dev/scene-lights.md "Cursor light at night"). The map filter lights the background BEFORE Foundry's darkness: the illumination
// layer (its baseline mix(daylight, darkness, level), lights MAXed in) multiplies the whole scene afterwards, so the light went as
// dark as the night. Here the light also lifts Foundry's illumination where it reaches (light.mjs nightLift, filter.mjs glow): a box
// over the spot in canvas.effects.illumination.lights, the map filter's program in its glow variant, blend MAX_COLOR (as Foundry's
// own lights). The same surface and the same direct light as the map's pixel (lean, Lambert, shadow march): the light's own part
// reads as by day, its shadows and the ambient around stay night.
//   - Only with the cursor light on and a baseline darker than daylight (darkness level > 0): by day nothing is drawn (no cost).
//   - Where Foundry's lighting warp moves the illumination layer (scene-lights.mjs, lamps on and the map leaning) the lift is drawn
//     at the flat points and the warp moves it like the map; otherwise the box computes the lean itself.
//   - A player's vision masks it like every light (Foundry's masking filter on the layer).
//   - The program links in the background (moinen-glwarm) and the box shows only once it is linked.
import { filterClass, program, warmProgram } from "./filter.mjs";
import { nightAmbient, isNight } from "./light.mjs";

/** Spot reach in radii: the shader's cut (att < 0.004) at sqrt(-ln 0.004). */
const REACH = Math.sqrt(-Math.log(0.004));

/**
 * deps: MODULE_ID, frameState() (main.mjs: the frame's lean and light), warped() (scene-lights.mjs illuminationWarped).
 */
export function createNightLight({ MODULE_ID, frameState, warped }) {
  let box = null, filter = null, key = null;
  const linked = new Map();   // program -> "warming" | "ready" | "failed"
  const night = { dark: [0, 0, 0], day: [1, 1, 1], flat: false };
  const stats = { shown: 0, builds: 0 };

  function hide() { if (box) box.visible = false; }

  /** Take the box out and drop the filter (view stopped, light off, a scene change). */
  function release() {
    try { box?.parent?.removeChild(box); } catch { /* gone */ }
    try { filter?.destroy(); } catch { /* gone */ }
    try { box?.destroy(); } catch { /* gone */ }
    box = null; filter = null; key = null;
  }

  /** Is the glow program for this view linked (started in the background on the first night frame)? */
  function ready(detail) {
    const p = program(true, false, detail, true);
    let st = linked.get(p);
    if (!st) {
      linked.set(p, st = "warming");
      warmProgram(canvas.app.renderer, p, () => !!globalThis.canvas?.ready, { label: `${MODULE_ID} night light` })
        .then((r) => linked.set(p, r === "failed" ? "failed" : r === "gone" ? undefined : "ready"))
        .catch(() => linked.set(p, "failed"));
    }
    return st === "ready";
  }

  /** Before each render (main.mjs prerender, after the scene lights): place the box over the light, or hide it. */
  function sync(v) {
    const lights = globalThis.canvas?.effects?.illumination?.lights;
    const fs = v?.phase === "live" && v.d?.light && v.slopeTex && !v.hold ? frameState() : null, l = fs?.light;
    const c = globalThis.canvas?.colors;
    if (!lights || !l || !c?.ambientDarkness || !c.ambientDaylight) return hide();
    const day = c.ambientDaylight.rgb, dark = nightAmbient(canvas.environment?.darknessLevel ?? 0, c.ambientDarkness.rgb, day);
    if (!isNight(dark, day) || !(l.col[0] + l.col[1] + l.col[2] > 0)) return hide();
    const detail = !!v.detailTex;
    if (!ready(detail)) return hide();
    const k = `${v.my}|${v.depthTex?.baseTexture?.uid}|${v.slopeTex?.baseTexture?.uid}|${v.detailTex?.baseTexture?.uid}`;
    if (!filter || key !== k) {
      release();
      filter = new (filterClass())(v.depthTex, v.info, frameState, v.slopeTex, v.detailTex, true);
      filter.blendMode = PIXI.BLEND_MODES.MAX_COLOR;
      filter.resolution = null;   // (the layer's: half for the illumination outside Foundry's maximum performance mode)
      filter.night = night;
      box = new PIXI.Container();
      box.eventMode = "none";
      box.filters = [filter];
      box.filterArea = new PIXI.Rectangle();
      key = k; stats.builds++;
    }
    // (Foundry's lighting refresh empties the container: put it back, as moinen-maps' fire and storm do)
    if (box.parent !== lights) lights.addChild(box);
    for (let i = 0; i < 3; i++) { night.dark[i] = dark[i]; night.day[i] = day[i]; }
    night.flat = !!warped();
    // the spot's screen box, padded by the furthest lean (a pixel shows the surface up to cap x height away)
    const r = canvas.app.renderer.screen, reach = l.radius * REACH + (night.flat ? 0 : fs.cap * 1.5) + 2;
    const x0 = Math.max(r.x, Math.floor(l.x - reach)), y0 = Math.max(r.y, Math.floor(l.y - reach));
    const x1 = Math.min(r.x + r.width, Math.ceil(l.x + reach)), y1 = Math.min(r.y + r.height, Math.ceil(l.y + reach));
    if (x1 - x0 < 2 || y1 - y0 < 2) return hide();
    box.filterArea.x = x0; box.filterArea.y = y0; box.filterArea.width = x1 - x0; box.filterArea.height = y1 - y0;
    box.visible = true;
    stats.shown++;
  }

  const status = () => ({ on: !!box?.visible && !!box.parent, flat: night.flat, dark: [...night.dark], day: [...night.day],
    applies: filter?.applies ?? 0, area: box?.filterArea ? { ...box.filterArea } : null, ...stats });

  return { sync, release, status };
}
