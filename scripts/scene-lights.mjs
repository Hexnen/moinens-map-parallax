// Foundry's own lights in relief (owner 2026-12-04: "follow the parallax, light the relief like the cursor light, cast shadows from
// the heights, all at once"; dev/scene-lights.md). Pure parts: scene-lights-core.mjs, light.mjs (lampFactor), shade-glsl.mjs.
//
// Two pieces, both only while this client's view of the scene's depth is live and the GM's choice is on:
//   1. Every ambient and token light's own meshes (illumination, coloration, background alterations) run a patched copy of their
//      Foundry program (scene-lights-core.mjs patchFragment): what Foundry drew at a flat point is scaled by the relief and the shadow
//      of the heights towards that light, computed at that point (so a wall that blocks the light still blocks it: the factor only
//      scales what Foundry lit). The patched programs are linked in the background (moinen-glwarm) and swapped in only once linked;
//      until then (and for a light shader of another module this cannot patch) the light is Foundry's own. Darkness sources and the
//      global light are left as they are.
//   2. A warp filter first on each of Foundry's lit layers (illumination, coloration, background alterations, darkness; filter.mjs
//      warpFilterClass) moves what they drew with the parallax, so a light pool on a roof leans with the roof. A player's vision is
//      respected: where the moved-from place is outside it, the pixel keeps Foundry's own.
// Everything eases in and out over FADE_MS (the light's `amount`). With the choice off nothing of this runs.
import { warpFilterClass, warpProgram, warmProgram } from "./filter.mjs";
import { FADE_MS, clamp } from "./core.mjs";
import { RELIEF_SQUARES, LAMP_HEIGHT_DEFAULT, LAMP_HEIGHT_RANGE, LAMP_DETAIL, detailGain } from "./light.mjs";
import { elevHeight } from "./tokens.mjs";
import { settingGet } from "./sync/settings.mjs";
import { esc } from "./util.mjs";
import {
  LAMPS_KEY, LAMPS_HEIGHT_KEY, LAMPS_OFF_KEY, LAMPS_DEFAULT, LAMP_MODES, LAMP_KINDS, LIGHT_UNIFORM, cleanLampFlag, lampChoice, lampHeight,
  patchFragment, plainSource, rampAmount
} from "./scene-lights-core.mjs";

/** ms after which a light program that has not linked is given up for this page (the light stays Foundry's own). */
const LINK_GIVE_UP_MS = 15000;

/**
 * deps: MODULE_ID, view() (main.mjs live view), frameState() (the frame's lean: kz, cap, cx, cy; null without the map filter),
 * mapping(v) ({s2m: screen px -> depth uv, texPerPx} of the background mesh now, or null), rawFlag(scene) (the flag with the scene
 * tab's preview on top), surface (main.mjs api.surface: heightAt, tokenFoot), detail() ({on, strength} of the surface texture),
 * changed() (main.mjs: the choice moved; it restarts the view when the depth lacks the slope map).
 */
export function createSceneLights({ MODULE_ID, view, frameState, mapping, rawFlag, surface, detail, changed }) {
  const get = (k, d) => settingGet(k, d, MODULE_ID);
  let choice = { on: false, height: LAMP_HEIGHT_DEFAULT, why: "init" };
  let amount = 0, lastT = 0, engaged = false;
  let group = null;                 // the shared PIXI.UniformGroup (made on first use)
  const programs = new Map();       // Foundry's program -> {kind, patched, state: "warming" | "ready" | "failed" | "none", t0}
  const patchedToOwn = new Map();   // patched program -> Foundry's
  const warps = new Map();          // layer -> its warp filter
  const heights = new Map();        // ambient light source -> {key, h}
  let warpLinked = "idle";
  const stats = { swaps: 0, restores: 0, lights: 0, shaders: 0, cpuMs: 0, failed: 0 };

  /** Read the settings and the scene's flag again (never per frame). */
  function read(scene = globalThis.canvas?.scene) {
    choice = lampChoice({
      worldOn: get(LAMPS_KEY, LAMPS_DEFAULT) !== false, worldHeight: get(LAMPS_HEIGHT_KEY, LAMP_HEIGHT_DEFAULT),
      flag: scene ? rawFlag(scene) : null, clientOff: get(LAMPS_OFF_KEY, false) === true
    });
    heights.clear();
    return choice;
  }

  /** Does this client want Foundry's lights in relief on `scene` (main.mjs loads the depth and the slope map for it)? */
  const wants = (scene = globalThis.canvas?.scene) => (scene === globalThis.canvas?.scene ? choice : lampChoice({
    worldOn: get(LAMPS_KEY, LAMPS_DEFAULT) !== false, flag: rawFlag(scene), clientOff: get(LAMPS_OFF_KEY, false) === true
  })).on;

  function sharedGroup() {
    if (group) return group;
    group = new PIXI.UniformGroup({
      mmpxOn: 0, mmpxDepth: PIXI.Texture.EMPTY, mmpxSlope: PIXI.Texture.EMPTY, mmpxDetail: PIXI.Texture.EMPTY, mmpxS2M: new PIXI.Matrix(),
      mmpxH: new Float32Array(4), mmpxK: new Float32Array(4), mmpxC: new Float32Array(4)
    });
    return group;
  }

  // ------------------------------------------------------------------ programs

  /** The entry of Foundry's program `p` for a layer of `kind`: its patched twin, linked in the background (once per page). */
  function entryOf(p, kind) {
    let e = programs.get(p);
    if (e) return e;
    e = { kind, patched: null, state: "none", t0: performance.now() };
    programs.set(p, e);
    const frag = patchFragment(plainSource(p.fragmentSrc), kind);
    if (!frag) return e;
    try {
      e.patched = PIXI.Program.from(plainSource(p.vertexSrc), frag, `${MODULE_ID}-${kind}`);
    } catch (err) { console.warn(`${MODULE_ID} | scene lights: program`, err); e.state = "failed"; stats.failed++; return e; }
    patchedToOwn.set(e.patched, p);
    e.state = "warming";
    const r = canvas.app.renderer;
    warmProgram(r, e.patched, () => !!globalThis.canvas?.ready, { label: `${MODULE_ID} light` }).then((st) => {
      if (st === "failed") { e.state = "failed"; stats.failed++; console.warn(`${MODULE_ID} | scene lights: a ${kind} light program did not link; that light stays Foundry's own`); }
      else if (st === "gone") { programs.delete(p); patchedToOwn.delete(e.patched); }
      else e.state = "ready";   // ready / linked / compiled / noext (PIXI compiles it on first use, as Foundry's own)
    }).catch(() => { e.state = "failed"; stats.failed++; });
    return e;
  }

  /** Put Foundry's own program back on every light shader that has ours. */
  function restorePrograms() {
    for (const src of globalThis.canvas?.effects?.lightSources ?? []) {
      for (const kind of LAMP_KINDS) {
        const sh = src.layers?.[kind]?.shader, own = sh?.program && patchedToOwn.get(sh.program);
        if (own) { sh.program = own; stats.restores++; }
      }
    }
  }

  // ------------------------------------------------------------------ warps

  function layers() {
    const fx = globalThis.canvas?.effects;
    return fx ? [fx.illumination, fx.coloration, fx.background?.lighting, fx.darkness].filter((l) => l && !l.destroyed) : [];
  }

  /** The warp's per-frame state (filter.mjs warpFilterClass). */
  let warpState = null;
  const stateFn = () => warpState;

  function ensureWarps(on) {
    if (on && warpLinked !== "ready") {
      if (warpLinked === "idle") {
        warpLinked = "warming";
        warmProgram(canvas.app.renderer, warpProgram(), () => !!globalThis.canvas?.ready, { label: `${MODULE_ID} light warp` })
          .then((st) => { warpLinked = st === "failed" ? "failed" : st === "gone" ? "idle" : "ready"; })
          .catch(() => { warpLinked = "failed"; });
      }
      on = false;
    }
    const fx = canvas.effects;
    for (const layer of layers()) {
      let f = warps.get(layer);
      const list = layer.filters ?? [];
      // (the darkness layer holds only darkness sources: none on the scene = an empty layer, nothing to move; its march was 0.7 ms
      // at DPR 2, dev/scene-lights.md)
      if (!on || (layer === fx.darkness && !(fx.darknessSources?.size > 0))) {
        if (f && list.includes(f)) f.enabled = false;
        continue;
      }
      if (!f) {
        f = new (warpFilterClass())(stateFn);
        f.resolution = null;   // (the renderer's: the chain keeps the resolution Foundry gives the layer, half for illumination)
        warps.set(layer, f);
      }
      if (list[0] !== f) layer.filters = [f, ...list.filter((x) => x !== f)];
      f.enabled = true;
    }
  }

  function removeWarps() {
    for (const [layer, f] of warps) {
      try {
        if (!layer.destroyed && layer.filters?.includes(f)) {
          const rest = layer.filters.filter((x) => x !== f);
          layer.filters = rest.length ? rest : null;
        }
        f.destroy();
      } catch { /* gone with the canvas */ }
    }
    warps.clear();
  }

  // ------------------------------------------------------------------ per frame

  /** The light's absolute height (depth units) now. */
  function heightOf(src, v, lift) {
    const obj = src.object, doc = obj?.document, d = src.data ?? {};
    const ground = v.info.ground, bottom = globalThis.canvas?.level?.elevation?.bottom ?? 0, dist = globalThis.canvas?.dimensions?.distance ?? 5;
    if (doc?.documentName === "Token") {
      const foot = surface.tokenFoot(obj) ?? surface.heightAt(d.x, d.y) ?? ground;
      return lampHeight(foot, lift);   // (the token's own elevation is in its foot height when it rides the parallax)
    }
    const key = `${d.x}|${d.y}|${d.elevation ?? 0}|${lift}|${surface.rev()}`;
    let c = heights.get(src);
    if (!c || c.key !== key) {
      c = { key, h: lampHeight(surface.heightAt(d.x, d.y) ?? ground, lift, elevHeight(d.elevation ?? 0, bottom, dist, ground)) };
      heights.set(src, c);
    }
    return c.h;
  }

  /** Before each render (main.mjs prerender): the shared uniforms, each light's own, the programs, the warps. */
  function sync(v) {
    const t0 = performance.now();
    const dt = lastT ? t0 - lastT : 0;
    lastT = t0;
    const live = !!v && v.phase === "live" && !!v.lampTex?.slope && !!v.info && !v.hold;
    const map = live ? mapping(v) : null;
    const want = choice.on && live && !!map;
    amount = rampAmount(amount, want, dt, FADE_MS);
    if (!want && amount <= 0) { if (engaged) release(); return; }
    if (!map) { amount = 0; if (engaged) release(); return; }
    engaged = true;
    const G = sharedGroup(), u = G.uniforms;
    const fs = frameState(), zoom = canvas.stage.scale.x || 1, grid = canvas.dimensions?.size ?? 100;
    const zr = RELIEF_SQUARES * grid * zoom, dl = detail();
    u.mmpxOn = 1;
    u.mmpxDepth = v.depthTex; u.mmpxSlope = v.lampTex.slope; u.mmpxDetail = v.lampTex.detail ?? PIXI.Texture.EMPTY;
    u.mmpxS2M.copyFrom(map.s2m);
    u.mmpxH[0] = v.info.lo ?? 0; u.mmpxH[1] = v.info.ground; u.mmpxH[2] = v.info.hMax; u.mmpxH[3] = zr;
    u.mmpxK[0] = map.texPerPx; u.mmpxK[1] = v.lampTex.detail && dl.on ? detailGain(dl.strength, v.texPerSquare) * LAMP_DETAIL : 0; u.mmpxK[2] = v.info.w; u.mmpxK[3] = v.info.h;
    u.mmpxC[0] = fs?.cx ?? 0; u.mmpxC[1] = fs?.cy ?? 0; u.mmpxC[2] = fs?.kz ?? 0; u.mmpxC[3] = fs?.cap ?? 0;
    const wt = canvas.stage.worldTransform, a = clamp(amount, 0, 1), lift = choice.height;
    let lights = 0, shaders = 0;
    for (const src of canvas.effects.lightSources) {
      if (!src?.active || src.constructor?.sourceType === "GlobalLight" || src === canvas.environment?.globalLightSource) continue;
      const d = src.data;
      if (!Number.isFinite(d?.x) || !Number.isFinite(d?.y)) continue;
      lights++;
      const sx = wt.a * d.x + wt.c * d.y + wt.tx, sy = wt.b * d.x + wt.d * d.y + wt.ty, h = heightOf(src, v, lift);
      for (const kind of LAMP_KINDS) {
        const sh = src.layers?.[kind]?.shader;
        const own = sh?.program;
        if (!own) continue;
        const base = patchedToOwn.get(own) ?? own;
        const e = entryOf(base, kind);
        if (e.state === "warming" && performance.now() - e.t0 > LINK_GIVE_UP_MS) e.state = "failed";
        if (e.state !== "ready") continue;
        const U = sh.uniforms;
        let L = U[LIGHT_UNIFORM];
        if (!(L instanceof Float32Array)) L = U[LIGHT_UNIFORM] = new Float32Array(4);
        L[0] = sx; L[1] = sy; L[2] = h; L[3] = a;
        if (U.mmpxShared !== G) U.mmpxShared = G;
        if (own !== e.patched) { sh.program = e.patched; stats.swaps++; }
        shaders++;
      }
    }
    stats.lights = lights; stats.shaders = shaders;
    // the warps: only while the map leans (no lean: the lights are where Foundry drew them)
    const vis = canvas.masks?.vision?.renderTexture ?? null, mf = canvas.effects.illumination?.filter;
    warpState = { fs, map, info: v.info, depthTex: v.depthTex, vision: { tex: vis, on: !!mf?.uniforms?.enableVisionMasking } };
    ensureWarps(!!fs && fs.kz > 0);
    stats.cpuMs = performance.now() - t0;
  }

  /** Back to Foundry's own lighting (choice off, the view stopped or held, a scene change). */
  function release() {
    engaged = false; amount = 0;
    if (group) group.uniforms.mmpxOn = 0;
    try { restorePrograms(); } catch (e) { console.warn(`${MODULE_ID} | scene lights: restore`, e); }
    removeWarps();
    warpState = null;
    heights.clear();
  }

  // ------------------------------------------------------------------ settings, scene configuration, hooks

  function register() {
    const F = foundry.data.fields;
    const onChange = () => { read(); changed(); };
    game.settings.register(MODULE_ID, LAMPS_KEY, {
      name: "MMPX.Settings.Lamps.Name", hint: "MMPX.Settings.Lamps.Hint", scope: "world", config: true,
      type: new F.BooleanField({ initial: LAMPS_DEFAULT }), onChange
    });
    game.settings.register(MODULE_ID, LAMPS_HEIGHT_KEY, {
      name: "MMPX.Settings.LampsHeight.Name", hint: "MMPX.Settings.LampsHeight.Hint", scope: "world", config: true,
      type: new F.NumberField({ min: LAMP_HEIGHT_RANGE[0], max: LAMP_HEIGHT_RANGE[1], step: LAMP_HEIGHT_RANGE[2], initial: LAMP_HEIGHT_DEFAULT, nullable: false }),
      onChange
    });
    game.settings.register(MODULE_ID, LAMPS_OFF_KEY, {
      name: "MMPX.Settings.LampsOff.Name", hint: "MMPX.Settings.LampsOff.Hint", scope: "client", config: true,
      type: new F.BooleanField({ initial: false }), onChange
    });
    Hooks.on("renderSceneConfig", (app, element) => { sceneTab(app, element); });
    Hooks.on("canvasTearDown", () => { release(); programs.clear(); patchedToOwn.clear(); warpLinked = "idle"; });
    read(null);
  }

  /** The scene configuration's Parallax tab (scene-config.mjs builds it first): a "Scene lights" fieldset. */
  function sceneTab(app, element) {
    try {
      if (!game.user?.isGM) return;
      const root = element instanceof HTMLElement ? element : element?.[0];
      const wrap = root?.querySelector(".mmpx-scene");
      if (!wrap || wrap.querySelector(".mmpx-lamps")) return;
      const T = (k) => esc(game.i18n.localize(`MMPX.Lamps.${k}`));
      const cur = cleanLampFlag(app.document?.flags?.[MODULE_ID]);
      const worldOn = get(LAMPS_KEY, LAMPS_DEFAULT) !== false, worldH = lampChoice({ worldHeight: get(LAMPS_HEIGHT_KEY, LAMP_HEIGHT_DEFAULT) }).height;
      const n = (k) => `flags.${MODULE_ID}.${k}`;
      const [min, max, step] = LAMP_HEIGHT_RANGE;
      const el = document.createElement("fieldset");
      el.className = "mmpx-lamps";
      el.innerHTML = `
        <legend>${T("Legend")}</legend>
        <p class="hint">${T("Intro")}</p>
        <div class="form-group">
          <label>${T("Scene")}</label>
          <div class="form-fields"><select name="${n("lamps")}">${LAMP_MODES.map((m) => `<option value="${m}"${cur.mode === m ? " selected" : ""}>${T(`Mode.${m}`)}</option>`).join("")}</select></div>
          <p class="hint">${worldOn ? esc(game.i18n.format("MMPX.Lamps.WorldOn", { height: worldH })) : T("WorldOff")}</p>
        </div>
        <div class="form-group">
          <label>${T("Height")}</label>
          <div class="form-fields"><range-picker name="${n("lampHeight")}" min="${min}" max="${max}" step="${step}" value="${cur.mode === "own" ? cur.height : worldH}"></range-picker></div>
          <p class="hint">${T("HeightHint")}</p>
        </div>`;
      // (a disabled field is not saved: the scene keeps its stored height unless "own")
      const sel = el.querySelector("select"), hgt = el.querySelector("range-picker");
      const show = () => { if (hgt) hgt.disabled = sel.value !== "own"; };
      sel.addEventListener("change", show);
      show();
      const others = wrap.querySelector(".mmpx-others");
      if (others) wrap.insertBefore(el, others); else wrap.append(el);
    } catch (e) { console.warn(`${MODULE_ID} | scene lights scene config`, e); }
  }

  const status = () => {
    const ps = { ready: 0, warming: 0, failed: 0, none: 0 };
    for (const e of programs.values()) ps[e.state] = (ps[e.state] ?? 0) + 1;
    return { ...choice, amount, engaged, programs: ps, warp: warpLinked, warps: [...warps.values()].filter((f) => f.enabled).length, ...stats };
  };

  /** Does the warp move Foundry's illumination layer this frame (night-light.mjs then draws its lift at the flat points)? */
  const illuminationWarped = () => {
    const layer = globalThis.canvas?.effects?.illumination, f = layer && warps.get(layer);
    return !!f && f.enabled && !!layer.filters?.includes(f) && !!warpState?.map && warpState.fs?.kz > 0;
  };

  return { register, read, wants, sync, release, status, active: () => engaged, illuminationWarped };
}
