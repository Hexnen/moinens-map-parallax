// Moinen's Map Parallax, phase 1 (proposal §10.1 "Rdzeń"): the whole scene background leans with the camera, per client, no
// sync. Ground pixels never move (tokens, walls, grid, fog stay aligned); higher things lean away from the screen centre.
// The cursor light (light.mjs, proposal §7): off by default, the GM switches it on per scene; each client's own pointer lights
// the map from the same depth (its own program variant and a slope map baked in the worker); it runs with or without the
// parallax and stays on under reduced motion. "Light only" (the map never moves) works at every level: the scene's two boxes,
// the world's two switches ("enabled" = parallax, "worldLight") and each client's two "off for me" switches. Turning the
// parallax on / off while the light runs is uniforms only: it fades on the live filter, no reload.
//
// Cold entry (proposal §6): NOTHING runs in canvasInit / canvasReady except reading the flag, starting the program's background
// link and adding one ticker listener. After the first frame: the depth is fetched, decoded, aligned and cleaned in a worker;
// uploaded to the GPU in strips in frames with room; the filter goes on once the program is linked and the texture is complete,
// and fades in over FADE_MS. Until then the map is simply flat.
import {
  decide, cleanFlag, kFor, capPx, fadeAt, depthSize, depthCandidates, cornerError, needsRestart, rampParallax, easeRamp, worldLightOf,
  mapKey, autoEntryOf, pickAlign, foreignSidecar, cleanAlign,
  STRENGTH_DEFAULT, STRENGTH_RANGE, CAP_DEFAULT, CAP_RANGE
} from "./core.mjs";
import { program, filterClass, tileFilterClass, stripResource, depthBaseTexture, uploadStep, registerEdgeSettings } from "./filter.mjs";
import { tileOptedOut, tileSceneRect, tileWanted, screenToUv, tilePadding, isRaised, raisedHeight, flatUnder } from "./tiles.mjs";
import { lightUniforms, follow, cleanLight, slopeSigma } from "./light.mjs";
import { footHeight, elevHeight, rigidShift, easeHeight, pivotFor, footKey, SHIFT_EPS, leanUnit, cleanTokenHeight, heightFor, FOOT_SHARE, FOOT_BUDGET, TOP_SHARE, TOP_QUANT } from "./tokens.mjs";
import { registerTokenConfig, heightRev } from "./token-config.mjs";
import { warmProgram } from "./gl-warm.mjs";
import { createSurface } from "./surface.mjs";
import { uploadRect } from "./filter.mjs";
import { registerSceneConfig, registerTileConfig } from "./scene-config.mjs";
import { registerDepthLayer, PREVIEW_ONLY_WHY } from "./depth-layer.mjs";
import { writeRect, updateBlocks, slopeReach, growRect } from "./drape-core.mjs";
import { cleanEntry } from "./depth-edit-core.mjs";
import { bakedOf } from "./depth-shape-core.mjs";
import { settingGet } from "./sync/settings.mjs";

export const MODULE_ID = "moinens-map-parallax";
const AIGEN_ID = "moinens-ai-gen";
const UPLOAD_BYTES = 1 << 20;          // per frame with room
const ROOM_MS = 20;                    // a frame "has room" when the previous one took less than this
const MAX_WAIT_FRAMES = 30;            // ... but never wait longer than this many frames for room
const LINK_TIMEOUT_MS = 8000;          // after this the first use compiles the program (as PIXI always does)

const S = {
  enabled: "enabled", worldLight: "worldLight", strength: "strength", cap: "leanCap", clientOff: "clientOff", lightOff: "lightOff", quality: "quality",
  tokens: "tokens"
};
/** Scene flag keys of the cursor light that only change uniforms (no reload). */
const LIGHT_LOOK_KEYS = new Set(["lightStrength", "lightRadius", "lightShade", "lightColor"]);

let job = 0;
let view = null;            // the live state of the current scene (see start())
let damageHidden = false;   // a GM painting hides the destruction on this client (Depth layer toggle; depth-paint.md §13)
let paintFull = false;      // a GM painted on this page: depth at the canonical size whatever the quality (depth-paint.md §3.2)
let depth = null;           // the Depth layer's controller (depth-layer.mjs): the GM's depth preview
let worker = null, workerBroken = false, workerSeq = 0;
const workerJobs = new Map();
const stats = { loads: 0, aligns: 0, attached: 0, detached: 0, lastError: "" };
let rmq = null;
// the pointer in client px (window listener, only while a scene's light is live) and the board's position on the page
const ptr = { x: 0, y: 0, has: false };
let boardRect = null;
const onPointer = (ev) => { ptr.x = ev.clientX; ptr.y = ev.clientY; ptr.has = true; };
const onResize = () => { boardRect = null; };

const get = (k, d) => settingGet(k, d, MODULE_ID);
const reducedMotion = () => !!rmq?.matches;
// PERF (yard-perf 2026-11-29): syncTokens runs before every render; game.settings.get builds a setting document each call (CPU and
// ~2.5 MB/s of garbage at 165 fps). The tokens switch is kept here once the game is ready; its onChange clears it.
let tokensCache = null;
const tokensOn = () => {
  if (tokensCache !== null) return tokensCache;
  const on = get(S.tokens, true) !== false;
  if (globalThis.game?.ready) tokensCache = on;
  return on;
};
/** Has the world saved a value for this setting (not just the default)? */
function worldStored(k) {
  try {
    const ws = game.settings.storage.get("world"), key = `${MODULE_ID}.${k}`;
    return !!(ws?.getSetting?.(key) ?? ws?.find?.((x) => x.key === key));
  } catch { return false; }
}
/** The world light switch; worlds from before it existed follow their old master switch (core.mjs worldLightOf). */
const worldLight = () => worldLightOf({
  lightStored: worldStored(S.worldLight), light: get(S.worldLight, true), enabledStored: worldStored(S.enabled), enabled: get(S.enabled, true)
});

// ------------------------------------------------------------------ settings

function registerSettings() {
  const F = foundry.data.fields;
  // switches: taken live when possible (the parallax fades on the running filter), else a restart (updateLook)
  const onChange = () => updateLook();
  game.settings.register(MODULE_ID, S.enabled, {
    name: "MMPX.Settings.Enabled.Name", hint: "MMPX.Settings.Enabled.Hint", scope: "world", config: true,
    type: new F.BooleanField({ initial: true }), onChange
  });
  game.settings.register(MODULE_ID, S.worldLight, {
    name: "MMPX.Settings.WorldLight.Name", hint: "MMPX.Settings.WorldLight.Hint", scope: "world", config: true,
    type: new F.BooleanField({ initial: true }), onChange
  });
  game.settings.register(MODULE_ID, S.strength, {
    name: "MMPX.Settings.Strength.Name", hint: "MMPX.Settings.Strength.Hint", scope: "world", config: true,
    type: new F.NumberField({ min: STRENGTH_RANGE[0], max: STRENGTH_RANGE[1], step: STRENGTH_RANGE[2], initial: STRENGTH_DEFAULT, nullable: false }),
    onChange: () => updateLook()
  });
  game.settings.register(MODULE_ID, S.cap, {
    name: "MMPX.Settings.Cap.Name", hint: "MMPX.Settings.Cap.Hint", scope: "world", config: true,
    type: new F.NumberField({ min: CAP_RANGE[0], max: CAP_RANGE[1], step: CAP_RANGE[2], initial: CAP_DEFAULT, nullable: false }),
    onChange: () => updateLook()
  });
  // tokens ride the parallax (tokens.mjs): read every frame (cached: tokensOn), taken live (off = every token back where Foundry put it)
  game.settings.register(MODULE_ID, S.tokens, {
    name: "MMPX.Settings.Tokens.Name", hint: "MMPX.Settings.Tokens.Hint", scope: "world", config: true,
    type: new F.BooleanField({ initial: true }), onChange: () => { tokensCache = null; }
  });
  game.settings.register(MODULE_ID, S.clientOff, {
    name: "MMPX.Settings.ClientOff.Name", hint: "MMPX.Settings.ClientOff.Hint", scope: "client", config: true,
    type: new F.BooleanField({ initial: false }), onChange
  });
  game.settings.register(MODULE_ID, S.lightOff, {
    name: "MMPX.Settings.LightOff.Name", hint: "MMPX.Settings.LightOff.Hint", scope: "client", config: true,
    type: new F.BooleanField({ initial: false }), onChange
  });
  game.settings.register(MODULE_ID, S.quality, {
    name: "MMPX.Settings.Quality.Name", hint: "MMPX.Settings.Quality.Hint", scope: "client", config: true,
    type: new F.StringField({ choices: { full: "MMPX.Settings.Quality.Full", light: "MMPX.Settings.Quality.Light" }, initial: "full" }),
    onChange: () => refresh("setting")
  });
  registerEdgeSettings(MODULE_ID);   // steep edges: one client switch, on (dev/edge-quality.md)
}

// ------------------------------------------------------------------ scene inputs

/**
 * The unsaved values of the scene configuration's Parallax tab, shown on this client only (live preview): {id, flag} or null.
 * They stand in for the scene's saved flag keys until the window closes; nothing is written while they last.
 */
let preview = null;
/** The scene's flag of this module as this client uses it now: the saved one with the previewed keys on top. */
function rawFlag(scene) {
  const raw = scene?.flags?.[MODULE_ID];
  return preview && scene && preview.id === scene.id ? { ...(raw && typeof raw === "object" ? raw : {}), ...preview.flag } : raw;
}
const flagOf = (scene) => cleanFlag(rawFlag(scene));
const background = () => canvas?.primary?.background ?? null;
function mapSrc() {
  const lv = canvas?.level?.background?.src;
  if (lv) return lv;
  const mesh = background();
  return mesh?.texture?.baseTexture?.resource?.src ?? canvas?.scene?.background?.src ?? "";
}
function isVideo(mesh) { try { return !!game.video?.getVideoSource?.(mesh); } catch { return false; } }

/** shared = what a client without its own "off for me" switches and reduced motion would run (the GM's shared jobs). */
function decision(scene = canvas?.scene, { shared = false } = {}) {
  const mesh = background();
  const hasBg = !!mesh && !mesh.destroyed && !!mesh.texture?.valid && mesh.texture !== PIXI.Texture.EMPTY && mesh.texture !== PIXI.Texture.WHITE;
  return decide({
    world: get(S.enabled, true) !== false, worldLight: worldLight(), flag: rawFlag(scene), clientOff: !shared && get(S.clientOff, false) === true,
    lightOff: !shared && get(S.lightOff, false) === true,
    reducedMotion: !shared && reducedMotion(), hasBackground: hasBg, video: hasBg && isVideo(mesh),
    worldStrength: get(S.strength, STRENGTH_DEFAULT), worldCap: get(S.cap, CAP_DEFAULT)
  });
}

/** Data path -> fetch URL (route prefix, encoded segments; URLs unchanged). */
function urlOf(path, rev = null) {
  let p = String(path ?? "");
  if (!/^(https?:|data:|blob:)/i.test(p)) {
    p = p.replace(/^\/+/, "").split("/").map((seg) => encodeURIComponent(decodeURIComponentSafe(seg))).join("/");
    p = new URL(foundry.utils.getRoute(p), window.location.href).href;
  }
  return rev ? `${p}${p.includes("?") ? "&" : "?"}v=${rev}` : p;
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

/** GM: store auto values of one map (leaf paths, so the depth and the alignment never overwrite each other). */
function writeAuto(scene, src, values) {
  // a preview never writes: what it found / measured is used now and found again once the values are saved
  if (preview && preview.id === scene?.id) return Promise.resolve();
  const base = `flags.${MODULE_ID}.auto.${mapKey(src)}`;
  const upd = { [`${base}.map`]: String(src ?? "").split(/[?#]/)[0] };
  for (const [k, v] of Object.entries(values)) upd[`${base}.${k}`] = v;
  return scene.update(upd).catch((e) => console.warn(`${MODULE_ID} | store`, e));
}

/** One update that forgets every stored alignment and auto-found depth (the per-map values and the older scene-wide one). */
const forgetAuto = () => ({ flags: { [MODULE_ID]: { align: _del, auto: _del } } });

/**
 * Which depth map: the scene's own path, else the one a GM found for this map before (flags.auto, per map), else ai-gen's
 * depth index (public api.depthMaps), else a file next to the map (<map>_depth.webp / .png / .jpg). A GM stores a found
 * file per map (players then skip the search; each level / background has its own; bughunt r4). A scene path that is
 * another map's sidecar (stored scene-wide by older versions) only counts when nothing is found for this map.
 * @returns {Promise<{path: string, rev: number|null, source: string}|null>}
 */
async function findDepth(scene, flag, src) {
  // a baked depth of this map (depth-paint.md §13: the GM's edits written into a 16-bit file) comes first: it is per map and
  // newer than anything the scene names; "undo bake" gives the map its previous depth back
  const bk = bakedOf(scene?.flags?.[MODULE_ID], src);
  if (bk) return { path: bk.path, rev: null, source: "baked", ground: bk.ground, tag: bk.tag };
  const stale = !!flag.depth && foreignSidecar(flag.depth, src);
  if (flag.depth && !stale) return { path: flag.depth, rev: null, source: "scene" };
  const known = autoEntryOf(scene?.flags?.[MODULE_ID], src).depth;
  if (known) return { path: known, rev: null, source: "file" };
  const dm = game.modules.get(AIGEN_ID)?.active ? game.modules.get(AIGEN_ID)?.api?.depthMaps : null;
  if (dm?.lookup) {
    try {
      const info = await dm.lookup(src);
      if (info?.depth) return { path: info.depth, rev: info.rev || null, source: "aigen" };
    } catch { /* ai-gen answers null on errors; ignore */ }
  }
  for (const c of depthCandidates(src)) {
    try {
      const r = await fetch(urlOf(c), { method: "HEAD" });
      if (r.ok) {
        if (game.user?.isGM && scene) writeAuto(scene, src, { depth: c });
        return { path: c, rev: null, source: "file" };
      }
    } catch { /* next */ }
  }
  return stale ? { path: flag.depth, rev: null, source: "scene" } : null;
}

// ------------------------------------------------------------------ worker

function getWorker() {
  if (worker || workerBroken || typeof Worker !== "function") return worker;
  try {
    worker = new Worker(new URL("./depth-worker.mjs", import.meta.url), { type: "module" });
    worker.onmessage = (ev) => {
      const j = workerJobs.get(ev.data?.id);
      if (!j) return;
      workerJobs.delete(ev.data.id);
      if (ev.data.ok) j.resolve(ev.data.r);
      else j.reject(Object.assign(new Error(ev.data.error), { status: ev.data.status, noCanvas: ev.data.noCanvas }));
    };
    worker.onerror = (ev) => {
      console.warn(`${MODULE_ID} | depth worker failed, preparing on the page`, ev?.message ?? ev);
      workerBroken = true;
      try { worker.terminate(); } catch { /* gone */ }
      worker = null;
      for (const j of workerJobs.values()) j.reject(Object.assign(new Error("worker"), { noCanvas: true }));
      workerJobs.clear();
    };
  } catch { workerBroken = true; worker = null; }
  return worker;
}

/** Run a depth job in the worker; on the page (after an idle callback) when there is no worker or no OffscreenCanvas there. */
async function runJob(kind, jobData) {
  const w = getWorker();
  if (w) {
    try {
      return await new Promise((resolve, reject) => {
        const id = ++workerSeq;
        workerJobs.set(id, { resolve, reject });
        w.postMessage({ id, kind, job: jobData });
      });
    } catch (e) {
      if (!e?.noCanvas) throw e;
      if (e.noCanvas) workerBroken = true;
    }
  }
  await new Promise((r) => (globalThis.requestIdleCallback ?? setTimeout)(r, { timeout: 500 }));
  const io = await import("./depth-io.mjs");
  return io.handle(kind, jobData);
}

// ------------------------------------------------------------------ the live view

/**
 * Per-frame inputs of the filters, computed once per frame (the background and every tile filter read the same values: one
 * displacement field, one light position).
 */
function frameState() {
  const v = view;
  if (!v?.mesh) return null;
  const key = canvas.app.ticker.lastTime;
  if (v.fs && v.fsKey === key) return v.fs;
  v.fsKey = key;
  v.fs = filterState(v);
  return v.fs;
}

/** Per-frame inputs of the filters (cheap). */
function filterState(v) {
  const r = canvas.app.renderer, sw = r.screen.width, sh = r.screen.height;
  const now = performance.now(), amount = v.fadeT0 ? fadeAt(now - v.fadeT0) : 0;
  const zoom = canvas.stage?.scale?.x ?? 1, grid = canvas.dimensions?.size ?? 100;
  // the parallax ramps on its own (switching it on / off live); at 0 there is no lean at all (light only: the map is still)
  // (a GM painting may hold the map flat: the Depth layer's "flat map" toggle / held key, design §2.3)
  v.parLin = rampParallax(v.parLin, v.d.parallax && !depth?.flatNow(), v.parT ? now - v.parT : 0);
  v.parT = now;
  const pa = amount * easeRamp(v.parLin);
  return {
    mesh: v.mesh, cx: sw / 2, cy: sh / 2,
    kz: pa > 0 ? kFor(v.d.strength, grid, pa) * zoom : 0,
    cap: pa > 0 ? capPx(v.d.cap, sw, sh) * pa : 0,
    light: v.d.light ? lightState(v, now, sw, sh, grid, zoom, amount) : null,
    ...(v.tiles ? bgMapping(v) : null)
  };
}

/** Tiles: screen px -> map uv of the background mesh (the uv at which the depth is read) and depth texels per screen px. */
function bgMapping(v) {
  const mesh = v.mesh, o = mesh?._texture?.orig;
  if (!mesh || mesh.destroyed || !o?.width) return null;
  const wt = mesh.worldTransform, m = screenToUv(wt, o.width, o.height, mesh.anchor?.x ?? 0, mesh.anchor?.y ?? 0);
  if (!m) return null;
  const M = v.s2m ??= new PIXI.Matrix();
  M.set(m.a, m.b, m.c, m.d, m.tx, m.ty);
  const screenW = Math.hypot(wt.a, wt.b) * o.width;
  return { s2m: M, texPerPx: screenW > 0 ? v.info.w / screenW : 1 };
}

/** The light this frame: follows the pointer (screen px of the board), its uniforms (light.mjs). */
function lightState(v, now, sw, sh, grid, zoom, amount) {
  let target = { x: sw / 2, y: sh / 2 };
  if (ptr.has) {
    if (!boardRect) boardRect = canvas.app.view.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    target = { x: ptr.x - boardRect.left, y: ptr.y - boardRect.top };
  }
  const dt = v.lightT ? (now - v.lightT) / 1000 : 0;
  v.lightPos = v.lightPos ? follow(v.lightPos, target, dt) : target;
  v.lightT = now;
  const u = lightUniforms(v.d.lightSet, grid, zoom, amount);
  return { x: v.lightPos.x, y: v.lightPos.y, ...u };
}

/** New settings / flags / reduced motion: the live view takes them (uniforms, the parallax ramp) unless the light changes. */
function updateLook() {
  if (!view) return refresh("look");
  const d = decision();
  // a view loaded for a GM's depth preview only (no effect on this scene): restart once an effect is switched on
  if (view.d.depthOnly) { if (d.on) refresh("look"); return; }
  if (needsRestart(view.d, d)) return refresh("look");
  view.d = d;
}

function attach() {
  const v = view, mesh = background();
  if (!v || !v.filter || !mesh || mesh.destroyed) return;
  if (v.mesh && v.mesh !== mesh) detachFilter();
  v.mesh = mesh;
  const list = (mesh.filters ?? []).filter((f) => f !== v.filter);
  mesh.filters = [v.filter, ...list];
  if (!v.fadeT0) v.fadeT0 = performance.now();
  if (!v.attachedAt) v.attachedAt = performance.now();
  stats.attached++;
}

function detachFilter() {
  const v = view, mesh = v?.mesh;
  if (mesh && !mesh.destroyed && mesh.filters?.includes(v.filter)) {
    const rest = mesh.filters.filter((f) => f !== v.filter);
    mesh.filters = rest.length ? rest : null;
    stats.detached++;
  }
  if (v) v.mesh = null;
}

function lightListen(on) {
  const fn = on ? "addEventListener" : "removeEventListener";
  window[fn]("pointermove", onPointer, { capture: true, passive: true });
  window[fn]("resize", onResize, { passive: true });
  boardRect = null;
}

function stop() {
  job++;
  const v = view;
  if (!v) return;
  canvas?.app?.ticker?.remove?.(v.tick);
  try { v.preview?.destroy(); } catch { /* gone */ }
  v.preview = null;
  // unsaved depth edits are saved before the view goes (a scene change, a reload of the depth)
  try { v.paint?.flush(); } catch (e) { console.warn(`${MODULE_ID} | depth paint`, e); }
  v.paint = null;
  tilesListen(v, false);
  surface.reset();
  resetTokens(v);
  try { v.drape?.destroy(); } catch { /* gone */ }
  v.drape = null;
  detachTiles(v);
  detachFilter();
  view = null;
  lightListen(false);
  try { v.filter?.destroy?.(); } catch { /* gone */ }
  try { v.base?.destroy?.(); } catch { /* gone */ }
  try { v.slopeBase?.destroy?.(); } catch { /* gone */ }
}

/**
 * Start on the current scene (from canvasReady or a refresh). `cold` = right after a scene load: wait for the first frames
 * before doing anything.
 */
function start(cold) {
  stop();
  const scene = canvas?.scene;
  if (!scene || !canvas.ready && !cold) return;
  let d = decision(scene);
  // a GM's depth preview (depth-layer.mjs) on a scene that shows no effect (its switches only): the depth is loaded and
  // uploaded as usual, but nothing is drawn with it (no filter on the map, tiles, tokens or damage)
  if (!d.on && PREVIEW_ONLY_WHY.has(d.why) && depth?.wanted()) d = { ...d, on: true, why: "", parallax: false, light: false, depthOnly: true };
  const my = job;
  const v = view = {
    scene, d, my, status: d.on ? "waiting" : `off:${d.why}`, phase: d.on ? "wait" : "off", frames: 0, waitFrames: 0,
    t0: performance.now(), mesh: null, filter: null, base: null, info: null, fadeT0: 0, attachedAt: 0, parLin: d.parallax ? 1 : 0, parT: 0,
    times: {}, linked: false, depth: null, error: ""
  };
  if (!d.on) {
    // a GM who is off only for personal reasons ("off for me", reduced motion) still does the shared jobs (find and store
    // the depth, the auto-alignment) without drawing anything: players would otherwise stay unaligned (bughunt r4)
    if (game.user?.isGM && decision(scene, { shared: true }).on) {
      v.chores = true; v.phase = "wait";
      v.tick = () => tick(v);
      canvas.app.ticker.add(v.tick, null, PIXI.UPDATE_PRIORITY.LOW);
      if (!cold) v.frames = 2;
    }
    return;
  }
  const live = () => job === my;
  if (d.depthOnly) {
    // (no program, tiles or damage: the preview has its own small shader)
    v.linked = true;
    v.tick = () => tick(v);
    canvas.app.ticker.add(v.tick, null, PIXI.UPDATE_PRIORITY.LOW);
    if (!cold) v.frames = 2;
    return;
  }
  // the program links in the background from now (a cache miss would otherwise freeze the frame that first uses it)
  const p = program(d.light);
  if (d.light) lightListen(true);
  const tl = performance.now();
  v.linkP = warmProgram(canvas.app.renderer, p, live).catch(() => false).finally(() => { v.linked = true; v.times.link = performance.now() - tl; });
  // tiles have their own program (tiles.mjs): linked in the background too, only when the scene has tiles (else on demand)
  if (canvas.tiles?.placeables?.length) warmTiles(v);
  // moinen-maps' damage layers (drape.mjs, dev/destruction.md): only when it is active and offers depthLink v1. On a page load
  // the first canvasReady comes BEFORE "ready", where moinen-maps publishes its api: the ready hook below starts it then.
  startDrape(v);
  v.tick = () => tick(v);
  canvas.app.ticker.add(v.tick, null, PIXI.UPDATE_PRIORITY.LOW);
  if (!cold) v.frames = 2;
}

/** The damage drape of view `v` (once), when moinen-maps offers its link now; a view already live takes the shown holes at once. */
function startDrape(v) {
  if (!v || v.drapeP || v.chores || !v.d?.on || v.d.depthOnly || !mmLink()) return;
  const my = v.my;
  v.drapeP = import("./drape.mjs").then((m) => {
    if (job !== my || view !== v) return;
    v.drape = m.createDrape({ v, frameState, tileFilterClass, runJob, uploadRect, warmTiles, mapRect, hidden: () => damageHidden });
    if (v.drape && !v.tileLinkP) warmTiles(v);
    if (v.drape && v.phase === "live") v.drape.wentLive();
  }).catch((e) => console.warn(`${MODULE_ID} | destruction drape`, e));
}

async function load(v) {
  const live = () => job === v.my && view === v;
  const scene = v.scene, flag = flagOf(scene), src = mapSrc();
  const mesh = background();
  const res = mesh?.texture?.baseTexture?.resource;
  const mapW = res?.width || mesh?.texture?.baseTexture?.realWidth || 0, mapH = res?.height || mesh?.texture?.baseTexture?.realHeight || 0;
  const t0 = performance.now();
  const found = await findDepth(scene, flag, src);
  if (!live()) return;
  v.times.find = performance.now() - t0;
  if (!found) { v.phase = "off"; v.status = "noDepth"; return; }
  v.depth = found;
  v.src = src;
  // the alignment measured for this map and depth file (per map: levels / a swapped background; bughunt r4)
  // (a baked depth lies on the map's own grid: no alignment; its clean-up is already in it, its ground is the one it was baked on)
  const baked = found.source === "baked";
  let { align, needsAlign } = baked ? { align: null, needsAlign: false } : pickAlign(scene.flags?.[MODULE_ID], src, found.path);
  // GM, first time for this map + depth: auto-align (generator maps drift by up to ~20 px) and store it for everyone
  if (needsAlign && game.user?.isGM) {
    v.status = "aligning";
    try {
      const ta = performance.now();
      const a = await runJob("align", { mapUrl: urlOf(src), depthUrl: urlOf(found.path, found.rev), side: 1024 });
      stats.aligns++;
      v.times.align = performance.now() - ta;
      if (!live()) return;
      const better = a.score > a.base + 0.005;
      const store = better ? { sx: round(a.sx, 5), sy: round(a.sy, 5), tx: round(a.tx, 2), ty: round(a.ty, 2), score: round(a.score, 4), base: round(a.base, 4), auto: true }
        : { sx: 1, sy: 1, tx: 0, ty: 0, score: round(a.base, 4), base: round(a.base, 4), auto: true };
      v.alignResult = { ...store, cornerPx: cornerError(store, a.mapW, a.mapH) };
      align = cleanAlign(store);
      v.alignUsed = align;   // (before the write: its updateScene must find what this view uses)
      writeAuto(scene, src, { align: { ...store, depth: found.path } });
    } catch (e) { console.warn(`${MODULE_ID} | auto-align`, e); }
  }
  v.alignUsed = align;
  if (v.chores) { v.phase = "off"; v.status = `off:${v.d.why}`; return; }   // the shared jobs only (see start)
  v.status = "decoding";
  const maxTex = canvas.app.renderer.gl?.getParameter?.(canvas.app.renderer.gl.MAX_TEXTURE_SIZE) ?? 4096;
  // the edit layer lives on the canonical grid ("full"); a GM who paints gets the depth at that size whatever the quality
  const canon = depthSize(mapW, mapH, "full", maxTex);
  const size = paintFull ? canon : depthSize(mapW, mapH, get(S.quality, "full"), maxTex);
  v.mapKey = mapKey(src); v.canon = { w: canon.w, h: canon.h };
  const entry = editsEntry(scene, v.mapKey);
  v.editsRev = entry?.rev ?? 0;
  const td = performance.now();
  // moinen-maps craters on screen now: flattened in the same job (drape.mjs)
  if (v.drapeP) await v.drapeP;
  if (!live()) return;
  const holes = v.drape?.holesForLoad(size.w, size.h) ?? null;
  // (what the depth was made from: the clean-up preview decodes it again, depth-view.mjs)
  v.loadArgs = {
    url: urlOf(found.path, found.rev), mapW, mapH, w: size.w, h: size.h, align, ground: baked ? found.ground : flag.ground, clean: baked ? false : flag.clean,
    png16: baked
  };
  const r = await runJob("load", { ...v.loadArgs, light: v.d.light, holes, canon: v.canon, edits: editsJob(entry, v.canon) });
  if (!live()) return;
  v.cacheKey = r.cacheKey ?? "";
  if (r.editsError) { v.editsError = r.editsError; console.warn(`${MODULE_ID} | depth edits not applied: ${r.editsError}`); }
  v.drape?.loaded(holes, r);
  stats.loads++;
  v.times.decode = performance.now() - td;
  v.times.workerMs = r.ms;
  v.info = { w: r.w, h: r.h, ground: r.ground, groundAuto: r.groundAuto, hMin: r.hMin, hMax: r.hMax, srcW: r.srcW, srcH: r.srcH, mapW, mapH, align };
  v.pitLow = r.pitLow ?? 1;   // (moinen-maps crater pits: the lowest byte they left; every later range keeps reaching it)
  v.times.slopeMs = r.slopeMs;
  v.blocks = r.blocks ?? null;
  v.base = depthBaseTexture(stripResource(r.q, r.w, r.h));
  if (r.g) v.slopeBase = depthBaseTexture(stripResource(r.g, r.w, r.h, 2));
  v.phase = "upload";
  v.status = "uploading";
  v.times.uploadStart = performance.now();
}

const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n;

function tick(v) {
  if (view !== v || job !== v.my) { canvas?.app?.ticker?.remove?.(v.tick); return; }
  v.frames++;
  const dt = canvas.app.ticker.deltaMS;
  switch (v.phase) {
    case "wait":
      // the scene's first frames belong to Foundry; then fetch / decode / align in the worker
      if (v.frames < 3) return;
      v.phase = "loading"; v.status = "loading";
      load(v).catch((e) => {
        if (view !== v) return;
        v.phase = "off"; v.status = "error"; v.error = String(e?.message ?? e); stats.lastError = v.error;
        console.warn(`${MODULE_ID} | depth`, e);
      });
      return;
    case "loading":
      return;   // (the worker is busy; load() moves on to "upload")
    case "upload": {
      if (dt > ROOM_MS && v.waitFrames < MAX_WAIT_FRAMES) { v.waitFrames++; return; }
      v.waitFrames = 0;
      // the heights first, then (the light) the slope map, one strip per frame with room
      const pending = () => !v.base.resource.done ? v.base : (v.slopeBase && !v.slopeBase.resource.done ? v.slopeBase : null);
      const next = pending();
      if (next) uploadStep(canvas.app.renderer, next, UPLOAD_BYTES);
      if (pending()) return;
      v.times.upload = performance.now() - v.times.uploadStart;
      v.times.uploadGlMs = v.base.resource.uploadMs + (v.slopeBase?.resource.uploadMs ?? 0);
      v.phase = "link"; v.status = "linking";
      v.linkWaitT0 = performance.now();
      return;
    }
    case "link":
      if (!v.linked && performance.now() - v.linkWaitT0 < LINK_TIMEOUT_MS) return;
      v.depthTex = new PIXI.Texture(v.base);
      v.slopeTex = v.slopeBase ? new PIXI.Texture(v.slopeBase) : null;
      if (!v.d.depthOnly) {
        v.filter = new (filterClass())(v.depthTex, v.info, frameState, v.slopeTex);
        attach();
      }
      v.phase = "live"; v.status = "live";
      tilesListen(v, true);
      v.drape?.wentLive();
      v.times.live = performance.now() - v.t0;
      depth?.viewLive(v);
      return;
    case "live":
      // a level change or a redraw may replace the background mesh: follow it (checked every 30 frames)
      if (v.frames % 30 === 0 && !v.hold) {
        const mesh = background();
        if (mesh !== v.mesh || !mesh?.filters?.includes(v.filter)) attach();
      }
      return;
    default:
      canvas.app.ticker.remove(v.tick);
  }
}

// ------------------------------------------------------------------ the hand-painted depth (dev/depth-paint.md §3, §5)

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
  if (src !== live) copyRect(src, live, tw, r, 1);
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
  const v = view;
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
    if (view !== v) return;
    if (r.miss) { refresh("edits"); return; }
    (v.swapQ ??= []).push(...r.rects);
    v.swapRange = { hMin: r.hMin, hMax: r.hMax };
    // the range grows at once (nothing is cut off while the new bytes go up); it shrinks once they are all up
    v.info.hMin = Math.min(v.info.hMin, r.hMin); v.info.hMax = Math.max(v.info.hMax, r.hMax);
    v.swaps = (v.swaps | 0) + 1;
    v.lastSwap = { tiles: r.tiles, rects: r.rects.length, at: Date.now() };
    depth?.apply();
  }).catch((e) => { console.warn(`${MODULE_ID} | depth edits`, e); if (view === v) refresh("edits"); });
}

/** Before each render while a hot swap has bytes to send: a few rects (<= UPLOAD_BYTES), then the final range. */
function swapStep(v) {
  if (v.phase !== "live") return;
  let bytes = 0;
  while (v.swapQ.length && bytes < UPLOAD_BYTES) {
    const e = v.swapQ.shift();
    writeBase(v, e.rect, e.q);
    if (e.g) writeSlope(v, e.grect, e.g);
    bytes += e.q.length + (e.g?.length ?? 0);
  }
  if (!v.swapQ.length && v.swapRange) { v.info.hMin = Math.min(v.swapRange.hMin, v.pitLow ?? 1); v.info.hMax = v.swapRange.hMax; v.swapRange = null; }
}

// ------------------------------------------------------------------ tiles (tiles.mjs)

/** Link the tile program in the background (once per view); tile filters wait for it. */
function warmTiles(v) {
  if (v.tileLinkP) return;
  const live = () => job === v.my && view === v, t0 = performance.now();
  v.tileLinkP = warmProgram(canvas.app.renderer, program(v.d.light, true), live).catch(() => false)
    .finally(() => { v.tileLinked = true; v.times.tileLink = performance.now() - t0; });
}

function tilesListen(v, on) {
  const r = canvas?.app?.renderer;
  if (!r) return;
  if (on && !v.onPre) {
    v.onPre = () => { v.paint?.sync(); if (v.swapQ?.length) swapStep(v); syncTiles(v); syncTokens(v); surface.frame(); v.drape?.sync(); v.preview?.sync(); };
    v.tiles ??= new Map(); r.on("prerender", v.onPre);
  }
  else if (!on && v.onPre) { r.off("prerender", v.onPre); v.onPre = null; }
}

const isTileOff = (tile) => tileOptedOut(tile?.document?.flags?.[MODULE_ID]);

/** The scene's map rect (scene px) that the depth covers. */
function mapRect() {
  const dims = canvas.dimensions, map = dims?.sceneRect ?? { x: 0, y: 0, width: dims?.width ?? 0, height: dims?.height ?? 0 };
  return { x: map.x, y: map.y, w: map.width, h: map.height };
}

/** moinen-maps' read-only depth link (api.destruction.depthLink v1), when it is active and offers one. */
function mmLink() {
  const m = game.modules.get("moinen-maps");
  const l = m?.active ? m.api?.destruction?.depthLink : null;
  if (l && l.v !== 1 && !mmLinkWarned) { mmLinkWarned = true; console.info(`${MODULE_ID} | moinen-maps depthLink v${l.v} not supported (v1): damage is not draped`); }
  return l?.v === 1 ? l : null;
}
let mmLinkWarned = false;

/**
 * Before each render: tiles that are visible, not opted out, over the map and on screen carry their own tile filter; the rest
 * have none (a tile off screen or opted out costs nothing). The tile filters read the frame's shared state (frameState).
 */
function syncTiles(v) {
  if (view !== v || v.phase !== "live" || !v.filter || v.hold) return;
  const placeables = canvas.tiles?.placeables ?? [];
  const tiles = v.tiles;
  if (!placeables.length && !tiles.size) return;
  if (!v.tileLinked) { warmTiles(v); return; }
  const t0 = performance.now();
  const r = canvas.app.renderer, sw = r.screen.width, sh = r.screen.height, st = canvas.stage;
  const viewT = { pivotX: st.pivot.x, pivotY: st.pivot.y, zoom: st.scale.x, posX: st.position.x, posY: st.position.y };
  const dims = canvas.dimensions, map = dims?.sceneRect ?? { x: 0, y: 0, width: dims?.width ?? 0, height: dims?.height ?? 0 };
  const mapR = { x: map.x, y: map.y, w: map.width, h: map.height };
  // (padding from the settings, not frameState: that is read in the filters' apply, after the transforms of this frame)
  const cap = v.d.parallax || v.parLin > 0 ? capPx(v.d.cap, sw, sh) : 0, pad = tilePadding(cap);
  // parallax only: a tile on flat ground (and that far around) would not change at all; it gets no filter
  const flatSkip = !v.d.light && v.blocks, margin = cap / Math.max(1e-3, viewT.zoom) + 2, groundQ = Math.round(v.info.ground * 255);
  const seen = v.tileSeen ??= new Set(), present = v.tilePresent ??= new Set();
  seen.clear(); present.clear();
  let n = 0;
  for (const tile of placeables) {
    const mesh = tile.mesh;
    if (!mesh || mesh.destroyed) { present.add(tile.document?.id ?? tile.id); continue; }
    const vis = mesh.visible && mesh.renderable !== false && tile.visible !== false;
    const doc = tile.document, rect = tileSceneRect(doc);
    const want = tileWanted({ visible: vis, optOut: isTileOff(tile), sceneRect: rect }, mapR, { w: sw, h: sh }, viewT)
      && !(flatSkip && !isRaised(doc?.elevation, canvas.level?.elevation?.bottom ?? 0) && flatUnder(v.blocks, v.info.w, v.info.h, rect, mapR, margin, groundQ));
    const id = tile.document?.id ?? tile.id;
    present.add(id);
    let e = tiles.get(id);
    if (!want) { if (e?.mesh) detachTile(e); continue; }
    if (!e) { e = { filter: new (tileFilterClass())(v.depthTex, v.info, frameState, v.slopeTex), mesh: null }; tiles.set(id, e); }
    seen.add(id);
    e.filter.padding = pad;
    // raised tiles (above the level's floor, e.g. roofs) move as one rigid plane at the highest map point under them
    const key = `${rect.x},${rect.y},${rect.w},${rect.h},${doc?.elevation}`;
    if (e.key !== key) {
      e.key = key;
      e.filter.tileH = isRaised(doc?.elevation, canvas.level?.elevation?.bottom ?? 0)
        ? raisedHeight(v.base.resource.data, v.info.w, v.info.h, rect, mapR, v.info.ground) : -1;
    }
    if (e.mesh !== mesh || !mesh.filters?.includes(e.filter)) attachTile(e, mesh);
    n++;
  }
  // tiles that went away (deleted, or no longer in the list)
  if (tiles.size > n) {
    for (const [id, e] of tiles) {
      if (seen.has(id)) continue;
      if (e.mesh) detachTile(e);
      if (!present.has(id)) { try { e.filter.destroy(); } catch { /* gone */ } tiles.delete(id); }
    }
  }
  v.tileCount = n;
  v.tileCpuMs = (v.tileCpuMs ?? 0) + performance.now() - t0;
}

function attachTile(e, mesh) {
  if (e.mesh && e.mesh !== mesh) detachTile(e);
  e.mesh = mesh;
  e.filter.mesh = mesh;
  const list = (mesh.filters ?? []).filter((f) => f !== e.filter);
  mesh.filters = [e.filter, ...list];
}

function detachTile(e) {
  const mesh = e.mesh;
  if (mesh && !mesh.destroyed && mesh.filters?.includes(e.filter)) {
    const rest = mesh.filters.filter((f) => f !== e.filter);
    mesh.filters = rest.length ? rest : null;
  }
  e.mesh = null;
  e.filter.mesh = null;
}

function detachTiles(v) {
  if (!v?.tiles) return;
  for (const e of v.tiles.values()) { detachTile(e); try { e.filter.destroy(); } catch { /* gone */ } }
  v.tiles.clear();
}

// ------------------------------------------------------------------ tokens (tokens.mjs)

/** Tokens on this canvas plus the drag / movement preview clones (a dragged ghost rides the height under it too). */
function tokenList() {
  const L = canvas.tokens, out = L?.placeables ? [...L.placeables] : [];
  for (const c of L?.preview?.children ?? []) if (c?.document && c.mesh && !out.includes(c)) out.push(c);
  // the token configuration's live preview clone (token-config.mjs): it shows the unsaved height settings
  for (const c of L?._configPreview?.children ?? []) if (c?.document && c.mesh && !out.includes(c)) out.push(c);
  return out;
}

/** Set a point only when it changes (each write invalidates the object's transform). */
function setPt(pt, x, y) { if (pt.x !== x || pt.y !== y) pt.set(x, y); }

/**
 * Before each render: every token moves as one rigid piece by the shift the background gives the map surface it stands on
 * (tokens.mjs). The token's container (border, bars, nameplate, effects, target arrows, hit area) and its picture in the
 * primary group get a pivot; the document, token.x / token.y, the centre, vision, the ruler and the grid stay on the ground.
 */
function syncTokens(v) {
  if (view !== v || v.phase !== "live" || !v.filter || !v.info) return;
  const st = v.tokSt ??= new Map();
  const on = !v.hold && tokensOn();
  const fs = on ? frameState() : null;
  if (!fs || !(fs.kz > 0)) { if (st.size) resetTokens(v); return; }
  const t0 = performance.now(), now = t0;
  const stage = canvas.stage, zoom = stage.scale.x || 1, px = stage.pivot.x, py = stage.pivot.y, ox = stage.position.x, oy = stage.position.y;
  const c = { x: fs.cx, y: fs.cy }, ground = v.info.ground, mapR = mapRect(), q = v.base?.resource?.data;
  const bottom = canvas.level?.elevation?.bottom ?? 0, distance = canvas.dimensions?.distance ?? 5;
  const seen = v.tokSeen ??= new Set();
  seen.clear();
  const halos = haloMap(v);
  let n = 0, moved = 0;
  const hRev = heightRev();
  for (const t of tokenList()) {
    const mesh = t.mesh, doc = t.document;
    if (t.destroyed || !mesh || mesh.destroyed || !doc) continue;
    let e = st.get(t);
    if (!e) { e = { key: "", mapH: ground, h: NaN, tH: 0, sx: 0, sy: 0 }; st.set(t, e); }
    seen.add(t);
    const ctr = doc.getCenterPoint(), size = doc.getSize?.() ?? { width: t.w, height: t.h };
    const key = footKey(ctr.x, ctr.y, size.width, size.height, doc.elevation, bottom);
    // (depthRev: the depth under a token that stands still changed: painted, a new save, a crater; depth-paint.md §5.1)
    // the token's height settings (token-config.mjs): read again only when one may have changed, never per frame
    let fresh = e.key !== key || e.rev !== v.depthRev;
    if (e.hRev !== hRev) {
      e.hRev = hRev;
      const cfg = cleanTokenHeight(doc.flags?.[MODULE_ID]);
      if (!e.cfg || e.cfg.mode !== cfg.mode) fresh = true;
      e.cfg = cfg;
    }
    if (fresh) {
      e.key = key; e.rev = v.depthRev;
      const top = e.cfg.mode === "top";
      e.mapH = footHeight(q, v.info.w, v.info.h, ctr.x, ctr.y, size.width, size.height, mapR, ground, top ? TOP_SHARE : FOOT_SHARE, FOOT_BUDGET, top ? TOP_QUANT : 0.5);
      e.elevH = elevHeight(doc.elevation, bottom, distance, ground);
    }
    e.h = easeHeight(e.h, heightFor(e.cfg, e.mapH, e.elevH, ground, distance), e.tH ? now - e.tH : 0);
    e.tH = now;
    const p = { x: (ctr.x - px) * zoom + ox, y: (ctr.y - py) * zoom + oy };
    const s = rigidShift(p, c, fs.kz, fs.cap, e.h, ground);
    let dx = s.x / zoom, dy = s.y / zoom;
    if (Math.abs(dx) < SHIFT_EPS && Math.abs(dy) < SHIFT_EPS) dx = dy = 0;
    e.sx = dx; e.sy = dy;
    setPt(t.pivot, -dx, -dy);
    const mp = (dx || dy) ? pivotFor({ x: dx, y: dy }, mesh.rotation, mesh.scale.x, mesh.scale.y) : { x: 0, y: 0 };
    setPt(mesh.pivot, mp.x, mp.y);
    const halo = halos?.get(doc.id);
    if (halo) { e.halo = halo; rideAlong(halo, dx, dy); }
    else if (e.halo) { unfollow(e.halo); e.halo = null; }
    n++;
    if (dx || dy) moved++;
  }
  // tokens that went away: forget them (a destroyed one needs no reset)
  if (st.size > n) for (const [t, e] of st) if (!seen.has(t)) { unshift(t, e); st.delete(t); }
  v.tokCount = n; v.tokMoved = moved;
  v.tokCpuMs = (v.tokCpuMs ?? 0) + performance.now() - t0;
}

/**
 * Things other modules draw for a token in the primary group at its ground centre, which must ride with it: invincible-plus-ultra's
 * token halo (`isp-halo-<token id>`, placed on refreshToken only, so the pivot set here each frame stays). id -> container, or null.
 */
const HALO = "isp-halo-";
function haloMap(v) {
  let m = null;
  for (const c of canvas.primary?.children ?? []) {
    const nm = c?.name;
    if (typeof nm === "string" && nm.startsWith(HALO) && !c.destroyed) (m ??= v.haloM ??= new Map()).set(nm.slice(HALO.length), c);
  }
  if (!m && v.haloM?.size) v.haloM.clear();
  else if (m) for (const [id, c] of m) if (c.destroyed || c.parent !== canvas.primary) m.delete(id);
  return m;
}
function rideAlong(o, dx, dy) {
  const p = (dx || dy) ? pivotFor({ x: dx, y: dy }, o.rotation ?? 0, o.scale?.x ?? 1, o.scale?.y ?? 1) : { x: 0, y: 0 };
  setPt(o.pivot, p.x, p.y);
}
function unfollow(o) { try { if (!o.destroyed) setPt(o.pivot, 0, 0); } catch { /* gone */ } }

/** One token back where Foundry put it. */
function unshift(t, e = null) {
  try {
    if (!t.destroyed && t.pivot) setPt(t.pivot, 0, 0);
    if (t.mesh && !t.mesh.destroyed) setPt(t.mesh.pivot, 0, 0);
    if (e?.halo) unfollow(e.halo);
  } catch { /* gone */ }
}

/** Every token of view `v` back where Foundry put it (off, light only, the view stops). */
function resetTokens(v) {
  if (!v?.tokSt) return;
  for (const [t, e] of v.tokSt) unshift(t, e);
  v.tokSt.clear();
  v.tokMoved = 0;
}

/** Scene flag keys the preview takes live: uniforms and the parallax ramp (`light` restarts with the other program). */
const LIVE_KEYS = new Set(["enabled", "light", "strength", "cap", ...LIGHT_LOOK_KEYS]);
let previewTimer = 0;

/**
 * Live preview of the scene configuration (scene-config.mjs): `flag` = the tab's unsaved values (keys of the scene flag), null =
 * back to the saved ones (the window closed, saved or rendered again). Only this client, only the scene on the canvas; nothing
 * is written. Strength, lean cap, the light's look and the parallax switch are taken by the live view at once (uniforms); the
 * light switch restarts the view (another program); depth map, ground and clean-up load the depth again, after a pause in typing.
 */
function setPreview(scene, flag) {
  if (!scene || (!flag && preview?.id !== scene.id)) return;
  const before = shownFlag(scene);
  preview = flag ? { id: scene.id, flag: { ...flag } } : null;
  if (scene !== canvas?.scene) return;
  const after = shownFlag(scene);
  const keys = Object.keys(after).filter((k) => after[k] !== before[k]);
  if (!keys.length) return;
  clearTimeout(previewTimer);
  if (keys.every((k) => LIVE_KEYS.has(k))) { updateLook(); return; }
  previewTimer = setTimeout(() => refresh("preview"), 350);
}

/** The scene's settings as this client uses them now, by flag key (cleaned: equal values compare equal). */
function shownFlag(scene) {
  const r = rawFlag(scene), f = cleanFlag(r), l = cleanLight(r);
  return { enabled: f.enabled, depth: f.depth, ground: f.ground, strength: f.strength, cap: f.cap, clean: f.clean,
    light: l.on, lightStrength: l.strength, lightRadius: l.radius, lightShade: l.shade, lightColor: l.color };
}

function refresh(why = "") {
  if (!canvas?.ready) return;
  start(false);
  if (view) view.why = why;
}

// ------------------------------------------------------------------ hooks

// api.surface (surface.mjs): other modules (pixel-vfx effects) ride the parallax like the tokens; called after syncTokens
const surface = createSurface({ view: () => view, frameState, mapRect, grid: () => canvas?.dimensions?.size ?? 100,
  stage: () => { const s = canvas.stage; return { zoom: s.scale.x || 1, px: s.pivot.x, py: s.pivot.y, ox: s.position.x, oy: s.position.y }; } });

Hooks.once("init", () => {
  registerSettings();
  // the Depth layer and its preview (dev/depth-paint.md, phase 1): what it needs of the live view
  try {
    depth = registerDepthLayer(MODULE_ID, {
      MODULE_ID, view: () => view, refresh, background, frameState, tileFilterClass, program, warmProgram, runJob, writeBase, writeSlope, baseQ,
      requestFull: () => { if (!paintFull) { paintFull = true; refresh("paint"); } },
      urlOf,
      /** this client only: moinen-maps' damage (drawing, craters and pits in the depth) hidden while painting */
      hideDamage: (on) => { if (damageHidden === !!on) return; damageHidden = !!on; view?.drape?.changed(); },
      hasDamage: () => !!view?.drape,
      distance: () => canvas?.dimensions?.distance ?? canvas?.scene?.grid?.distance ?? 5
    });
  } catch (e) { depth = null; console.warn(`${MODULE_ID} | depth layer`, e); }
  registerSceneConfig(MODULE_ID, { setPreview, depth });
  registerTileConfig(MODULE_ID);
  registerTokenConfig(MODULE_ID, { tokensOn });
  try {
    rmq = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
    rmq?.addEventListener?.("change", () => updateLook());
  } catch { rmq = null; }
  const mod = game.modules.get(MODULE_ID);
  mod.api = {
    /** Read-only surface API for other modules (surface.mjs): heights, shifts, a per-frame hook. */
    surface: surface.api,
    /** What this client does on the current scene. */
    status() {
      const v = view;
      return {
        scene: v?.scene?.name ?? null, status: v?.status ?? "idle", phase: v?.phase ?? null, frames: v?.frames ?? 0, decision: v?.d ?? null, depth: v?.depth ?? null, info: v?.info ?? null,
        align: v?.alignResult ?? null, times: v ? { ...v.times } : null, attached: !!v?.mesh?.filters?.includes(v?.filter),
        fade: v?.fadeT0 ? fadeAt(performance.now() - v.fadeT0) : 0, applies: v?.filter?.applies ?? 0, cpuMs: v?.filter?.cpuMs ?? 0,
        light: v?.d?.light ? { ...v.d.lightSet, pos: v.lightPos ?? null, slope: !!v.slopeBase } : null,
        parallax: v ? easeRamp(v.parLin ?? 0) : 0,
        tiles: v?.tiles ? { filtered: v.tileCount ?? 0, known: v.tiles.size, linked: !!v.tileLinked, cpuMs: v.tileCpuMs ?? 0 } : null,
        drape: v?.drape?.status() ?? null,
        tokens: v?.tokSt ? { tracked: v.tokSt.size, shifted: v.tokMoved ?? 0, cpuMs: v.tokCpuMs ?? 0 } : null,
        depthView: depth?.status() ?? null,
        error: v?.error ?? "", stats: { ...stats }
      };
    },
    /**
     * The rigid shift (scene px) this client draws a token with now (the map's parallax at the height it stands on), {x, y}; 0 when
     * none. For other modules that draw things on a token (follow it: add this to the token's centre).
     */
    tokenShift(token) {
      const t = typeof token === "string" ? canvas.tokens?.get(token) : token?.object ?? token;
      const e = view?.tokSt?.get(t);
      return e ? { x: e.sx, y: e.sy } : { x: 0, y: 0 };
    },
    /**
     * The camera's lean at the token as drawn now (screen space, unit disc: 0 at the screen centre, 1 where the map's lean is
     * capped; it grows with the fade-in), or null when this client shows no parallax here. For modules that draw a token's
     * sides (ai-gen's thick tokens show them on the side opposite to this). Read it while rendering (the drawn place).
     */
    tokenLean(token) {
      const t = typeof token === "string" ? canvas.tokens?.get(token) : token?.object ?? token;
      const v = view, mesh = t?.mesh;
      if (!mesh || mesh.destroyed || !v || v.phase !== "live" || !v.filter || v.hold || !(v.d?.parallax || v.parLin > 0)) return null;
      const fs = frameState();
      if (!fs) return null;
      const r = canvas.app.renderer, wt = mesh.worldTransform;
      return leanUnit({ x: wt.tx, y: wt.ty }, { x: fs.cx, y: fs.cy }, fs.kz, fs.cap, capPx(v.d.cap, r.screen.width, r.screen.height));
    },
    /** Read settings and flags again and restart on the current scene. */
    refresh: () => refresh("api"),
    /**
     * GM: the depth preview of this client (dev/depth-paint.md §4). `set({mode, ramp, blend, lean, step})` changes its options
     * (mode: off / gray / ramp / contours / band), `open()` opens the Depth layer, `status()` what it shows now.
     */
    depthView: {
      set: (o) => depth?.setOptions({ ...depth.options(), ...(o ?? {}) }),
      open: (mode = null) => depth?.openLayer(mode),
      status: () => depth?.status() ?? null
    },
    /**
     * GM: the hand-painted depth (dev/depth-paint.md, phase 2). `brush({size, strength, soft, target, autosave, flat})` changes the
     * brush options, `save()` saves the edits now, `undo()` / `redo()`, `status()` the paint session ({phase, tiles, undo, ...}).
     */
    depthPaint: {
      brush: (o) => depth?.setBrush(o),
      save: () => view?.paint?.save("api") ?? Promise.resolve(false),
      undo: () => view?.paint?.undo() ?? false,
      redo: () => view?.paint?.redo() ?? false,
      status: () => view?.paint?.status() ?? null,
      /** phase 3: clear every edit of this map (asks first unless `confirm` is false; undo / the versions bring them back) */
      clearAll: (confirm = true) => depth?.clearAll(confirm) ?? false,
      /** the saved versions of this map, newest first ({path, rev, at, by, empty, current}) */
      versions: () => depth?.versions() ?? [],
      /** restore version `i` of versions() (-1 = the generated depth, no edits) */
      restore: (i) => depth?.restore(i) ?? false,
      /** write the edited depth into a 16-bit file for this map (asks first unless `confirm` is false) / give the map its previous depth back */
      bake: (confirm = true) => depth?.bake(confirm) ?? false,
      unbake: (confirm = true) => depth?.unbake(confirm) ?? false,
      /** who may paint this scene ({state: free / mine / other, user}); take(): take over (asks first unless `confirm` is false) */
      lock: () => depth?.lockInfo() ?? null,
      take: (confirm = true) => depth?.takeOver(confirm) ?? false,
      /** a shape without the mouse (tests, macros): {tool: rect / poly / ramp / stamp, pts: [{x, y}] in texels of the map's depth} */
      shape: (spec) => (view?.paint && depth?.mayPaint?.() !== false ? view.paint.shapeOf(spec) : false),
      /** this client's view: the saved edits it shows ({rev, tiles changed by the last hot swap, error}) */
      shown: () => (view ? { rev: view.editsRev ?? 0, swaps: view.swaps ?? 0, lastSwap: view.lastSwap ?? null, error: view.editsError ?? "", cacheKey: !!view.cacheKey } : null)
    },
    /** GM: forget the stored alignment of the current scene and align again. */
    async realign(scene = canvas?.scene) {
      if (!game.user?.isGM || !scene) return false;
      await scene.update(forgetAuto());
      return true;
    },
    /** Checks only: the filter off / on without unloading (A/B of the GPU cost). */
    setAttached(on) {
      const v = view;
      if (!v?.filter) return false;
      v.hold = !on;
      if (on) attach();
      else { for (const e of v.tiles?.values() ?? []) detachTile(e); v.drape?.detachAll(); resetTokens(v); detachFilter(); }
      return true;
    }
  };
});

// worlds from before the separate light switch: store what they had (the old master switch) once, so turning the parallax off
// later does not also turn the light off (core.mjs worldLightOf)
Hooks.once("ready", () => {
  try {
    if (game.user?.isGM && !worldStored(S.worldLight)) {
      game.settings.set(MODULE_ID, S.worldLight, worldLight()).catch((e) => console.warn(`${MODULE_ID} | migrate worldLight`, e));
    }
  } catch (e) { console.warn(`${MODULE_ID} | migrate worldLight`, e); }
  // the scene drawn before "ready" (every page load, every seat): moinen-maps' api exists only now (after all ready listeners)
  setTimeout(() => startDrape(view), 0);
});

Hooks.on("canvasTearDown", () => stop());
// canvasReady: nothing synchronous beyond reading the flag (the work starts after the first frames, in tick())
Hooks.on("canvasReady", () => start(true));

/** Do the stored per-map values still give this view what it uses? (a GM's own write, or another map's / level's entry) */
function autoUnchanged(scene, v) {
  if (!v?.depth || v.src === undefined) return false;
  const raw = scene.flags?.[MODULE_ID];
  const known = autoEntryOf(raw, v.src).depth;
  if (v.depth.source === "file" && known && known !== v.depth.path) return false;
  // a bake / undo bake of this map (depth-paint.md §13)
  if ((bakedOf(raw, v.src)?.path ?? "") !== (v.depth.source === "baked" ? v.depth.path : "")) return false;
  if (v.alignUsed === undefined) return true;   // a GM still aligning (its own found path came back): the load reads the rest
  return JSON.stringify(pickAlign(raw, v.src, v.depth.path).align) === JSON.stringify(v.alignUsed ?? null);
}

Hooks.on("updateScene", (scene, change) => {
  if (scene !== canvas?.scene) return;
  // v14: deleting / replacing a whole flag scope puts an operator (ForcedDeletion / ForcedReplacement) in the diff, never a
  // "-=" key, and it has no own keys: the module's flags went away or were replaced, read everything again (bughunt r4)
  const Op = foundry.data?.operators?.DataFieldOperator;
  const isOp = (x) => !!Op && x instanceof Op;
  const f = isOp(change?.flags) ? change.flags : change?.flags?.[MODULE_ID];
  if (f === undefined) return;
  // our own writes that change nothing we use now (the found path, the per-map values we just computed and used)
  if (f && !isOp(f) && view) {
    // the hand-painted depth (depth-paint.md §3.5): a new save is patched into the running view (no reload, no fade); the
    // painters' lock (phase 3) changes nothing on the map
    const keys = Object.keys(f).filter((k) => k !== "edits" && k !== "editLock");
    if ("editLock" in f) depth?.lockChanged(scene);
    // a bake / undo bake (auto.<map>.baked with its edits entry in one update): the depth is loaded again, no hot swap first
    const bakeMoved = "auto" in f && !isOp(f.auto) && !autoUnchanged(scene, view) && view.depth
      && (bakedOf(scene.flags?.[MODULE_ID], view.src)?.path ?? "") !== (view.depth.source === "baked" ? view.depth.path : "");
    if (bakeMoved) { view.editsRev = editsEntry(scene, view.mapKey)?.rev ?? 0; refresh("bake"); return; }
    if ("edits" in f) editsChanged(scene);
    if (!keys.length) return;
    const own = keys.every((k) => (k === "depth" && f.depth === view.depth?.path) || (k === "auto" && !isOp(f.auto) && autoUnchanged(scene, view)));
    if (own) return;
    // strength / lean cap / light look / the two on-off boxes: updateLook takes them live or restarts (the parallax box only
    // ramps the lean while the light runs; depth / ground / clean / align need the depth again)
    if (keys.every((k) => k === "strength" || k === "cap" || k === "enabled" || k === "light" || LIGHT_LOOK_KEYS.has(k))) { updateLook(); return; }
  }
  refresh("scene");
});
