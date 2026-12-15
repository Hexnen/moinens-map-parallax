// Moinen's Map Parallax, phase 1 (proposal §10.1 "Rdzeń"): the whole scene background leans with the camera, per client, no
// sync. Ground pixels never move (tokens, walls, grid, fog stay aligned); higher things lean away from the screen centre (or from
// where the scene's viewpoint puts that centre: viewpoint.mjs).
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
//
// Moinen's AI Gen is required (2026-12-02): its ray search, PNG code and worker client come through its public libraries
// (aigen.mjs). They load once, on the first view; until then (and when ai-gen cannot serve them) nothing runs.
import {
  decide, cleanFlag, leanFor, capPx, fadeAt, depthSize, depthCandidates, cornerError, needsRestart, rampParallax, easeRamp, worldLightOf,
  mapKey, autoEntryOf, pickAlign, foreignSidecar, cleanAlign, sceneMapSrc, depthOnlyMove, forgetAutoPatch,
  STRENGTH_DEFAULT, STRENGTH_RANGE, CAP_DEFAULT, CAP_RANGE
} from "./core.mjs";
import { createNightLight } from "./night-light.mjs";
import { createViewpoint } from "./viewpoint.mjs";
import { program, filterClass, tileFilterClass, stripResource, depthBaseTexture, uploadStep, uploadRect, registerEdgeSettings, warmProgram } from "./filter.mjs";
import { screenToUv } from "./tiles.mjs";
import { cameraNow } from "./virtual-cursor-core.mjs";
import {
  lightUniforms, follow, cleanLight, DETAIL_KEY, DETAIL_STRENGTH_KEY, DETAIL_OFF_KEY, DETAIL_OLD_KEY, DETAIL_OLD_STRENGTH_KEY, DETAIL_FLAG_KEYS,
  DETAIL_DEFAULT, DETAIL_STRENGTH_DEFAULT, DETAIL_STRENGTH_RANGE, detailGain, detailSigma, cleanDetailFlag, detailChoice, detailMigration,
  DETAIL_WHERE_KEY, DETAIL_WHERE, DETAIL_WHERE_DEFAULT, steadyOf, normalsChoice
} from "./light.mjs";
import { leanUnit, leanTilt } from "./tokens.mjs";
import { registerTokenConfig } from "./token-config.mjs";
import { createSurface } from "./surface.mjs";
import { registerSceneConfig, registerTileConfig } from "./scene-config.mjs";
import { registerMapDepth } from "./map-depth.mjs";
import { registerDepthLayer } from "./depth-layer.mjs";
import { bakedOf } from "./depth-shape-core.mjs";
import { settingGet } from "./sync/settings.mjs";
import { AIGEN_ID, aigen, loadAigen, lib } from "./aigen.mjs";
import { initSync, flagPatch, isSceneWriter, sceneWriterNow, onSceneWriter } from "./sync/lib.mjs";
import { createEditsLive } from "./edits-live.mjs";
import { createTilesLive } from "./tiles-live.mjs";
import { createTokensLive } from "./tokens-live.mjs";
import { createTiltShift } from "./tiltshift.mjs";
import { createVirtualCursor } from "./virtual-cursor.mjs";
import { TILT_FLAGS } from "./tiltshift-core.mjs";
import { createSceneLights } from "./scene-lights.mjs";
import { LAMP_FLAG_KEYS, cleanLampFlag } from "./scene-lights-core.mjs";

export const MODULE_ID = "moinens-map-parallax";
const UPLOAD_BYTES = 1 << 20;          // per frame with room
const ROOM_MS = 20;                    // a frame "has room" when the previous one took less than this
const MAX_WAIT_FRAMES = 30;            // ... but never wait longer than this many frames for room
const LINK_TIMEOUT_MS = 8000;          // after this the first use compiles the program (as PIXI always does)

const S = {
  enabled: "enabled", worldLight: "worldLight", strength: "strength", cap: "leanCap", clientOff: "clientOff", lightOff: "lightOff", quality: "quality",
  tokens: "tokens"
};
/** Scene flag keys of the cursor light that updateLook takes (uniforms; the surface texture's on / off restarts the view there). */
const LIGHT_LOOK_KEYS = new Set(["lightStrength", "lightRadius", "lightShade", "lightColor", ...DETAIL_FLAG_KEYS]);

let job = 0;
let view = null;            // the live state of the current scene (see start())
let damageHidden = false;   // a GM painting hides the destruction on this client (Depth layer toggle; depth-paint.md §13)
let paintFull = false;      // a GM painted on this page: depth at the canonical size whatever the quality (depth-paint.md §3.2)
let depth = null;           // the Depth layer's controller (depth-layer.mjs): the GM's depth preview
let splat = null;           // Splatter's blood on this map (splatter.mjs), only when that module is active
let maps = null;            // moinen-maps' other map elements (maps.mjs: pins, districts, zones, ...), only when that module is active
let workerBroken = false;
let aigenWarned = false;
const stats = { loads: 0, aligns: 0, attached: 0, detached: 0, lastError: "" };
let rmq = null;
// the pointer in client px (window listener, only while a scene's light is live) and the board's position on the page
const ptr = { x: 0, y: 0, has: false };
let boardRect = null;
const onPointer = (ev) => { ptr.x = ev.clientX; ptr.y = ev.clientY; ptr.has = true; };
const onResize = () => { boardRect = null; };

const get = (k, d) => settingGet(k, d, MODULE_ID);
/**
 * The surface texture in the light on the current scene (light.mjs detailChoice: the world's switch and strength, the scene's flag,
 * this client's "off for me"; cached: never read per frame from game.settings). readDetail() fills it, true when `on` moved.
 */
const detailLook = { on: DETAIL_DEFAULT, strength: DETAIL_STRENGTH_DEFAULT, why: "", whole: false };
function readDetail(scene = canvas?.scene) {
  const d = detailChoice({ worldOn: get(DETAIL_KEY, DETAIL_DEFAULT) !== false, worldStrength: get(DETAIL_STRENGTH_KEY, DETAIL_STRENGTH_DEFAULT),
    worldWhere: get(DETAIL_WHERE_KEY, DETAIL_WHERE_DEFAULT),
    flag: rawFlag(scene), clientOff: get(DETAIL_OFF_KEY, false) === true });
  const moved = d.on !== detailLook.on;
  Object.assign(detailLook, d);
  return moved;
}
/** The old client settings (<= 0.2.6) still in this client's storage: {st, oldOn} (undefined = none). */
function oldDetail() {
  try {
    const st = game.settings.storage.get("client");
    const raw = (k) => { const s = st?.getItem?.(`${MODULE_ID}.${k}`); if (s === null || s === undefined) return undefined; try { return JSON.parse(s); } catch { return s; } };
    return { st, oldOn: raw(DETAIL_OLD_KEY) };
  } catch { return null; }
}
const dropOld = (st, k) => { try { st?.removeItem?.(`${MODULE_ID}.${k}`); } catch { /* none */ } };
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
  // the surface texture in the cursor light (dev/surface-detail.md): the GM's world switch and default strength, each client's
  // "off for me"; updateLook takes them (a strength is a uniform, on / off restarts the view: another program, another bake)
  game.settings.register(MODULE_ID, DETAIL_KEY, {
    name: "MMPX.Settings.Detail.Name", hint: "MMPX.Settings.Detail.Hint", scope: "world", config: true,
    type: new F.BooleanField({ initial: DETAIL_DEFAULT }), onChange
  });
  game.settings.register(MODULE_ID, DETAIL_STRENGTH_KEY, {
    name: "MMPX.Settings.DetailStrength.Name", hint: "MMPX.Settings.DetailStrength.Hint", scope: "world", config: true,
    type: new F.NumberField({ min: DETAIL_STRENGTH_RANGE[0], max: DETAIL_STRENGTH_RANGE[1], step: DETAIL_STRENGTH_RANGE[2], initial: DETAIL_STRENGTH_DEFAULT, nullable: false }),
    onChange
  });
  // where it shows (owner 2026-12-04): only in the light, or also weakly on the whole map (a uniform: live)
  game.settings.register(MODULE_ID, DETAIL_WHERE_KEY, {
    name: "MMPX.Settings.DetailWhere.Name", hint: "MMPX.Settings.DetailWhere.Hint", scope: "world", config: true,
    type: new F.StringField({ choices: Object.fromEntries(DETAIL_WHERE.map((k) => [k, `MMPX.Settings.DetailWhere.${k}`])), initial: DETAIL_WHERE_DEFAULT }),
    onChange
  });
  game.settings.register(MODULE_ID, DETAIL_OFF_KEY, {
    name: "MMPX.Settings.DetailOff.Name", hint: "MMPX.Settings.DetailOff.Hint", scope: "client", config: true,
    type: new F.BooleanField({ initial: false }), onChange
  });
  // <= 0.2.6: an old client "off" becomes "off for me"; the old client strength is dropped (light.mjs detailMigration)
  const old = oldDetail();
  if (old && old.oldOn !== undefined && detailMigration(old).clientOff) {
    game.settings.set(MODULE_ID, DETAIL_OFF_KEY, true).catch((e) => console.warn(`${MODULE_ID} | migrate detail`, e));
  }
  if (old) { dropOld(old.st, DETAIL_OLD_KEY); dropOld(old.st, DETAIL_OLD_STRENGTH_KEY); }
  readDetail(null);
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
  return mesh?.texture?.baseTexture?.resource?.src ?? sceneMapSrc(canvas?.scene);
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

/**
 * GM: store auto values of one map (leaf paths, so the depth and the alignment never overwrite each other). MPX-6 (S2): only the
 * scene writer stores them (sync/lib.mjs: the active GM on this scene, else the lowest-id GM on it; its acting page). Another GM
 * keeps what it found / measured for its own view and stores it only if it becomes the writer while nothing is stored yet.
 */
const pendingAuto = new Map();   // scene id -> {relPath: value} this page found but did not store (not the writer)
async function writeAuto(scene, src, values) {
  // a preview never writes: what it found / measured is used now and found again once the values are saved
  if (preview && preview.id === scene?.id) return;
  const base = `auto.${mapKey(src)}`;
  const entries = { [`${base}.map`]: String(src ?? "").split(/[?#]/)[0] };
  for (const [k, v] of Object.entries(values)) entries[`${base}.${k}`] = v;
  if (!(await isSceneWriter())) {
    const p = pendingAuto.get(scene.id) ?? {};
    pendingAuto.clear();   // (one scene at a time: the one this page shows)
    pendingAuto.set(scene.id, Object.assign(p, entries));
    return;
  }
  return flagPatch(scene, entries).catch((e) => console.warn(`${MODULE_ID} | store`, e));
}
/** This page became the scene writer: store what it found / measured here and nobody stored meanwhile; start the shared jobs. */
async function writerCatchUp() {
  const scene = canvas?.scene;
  if (!scene || !game.user?.isGM) return;
  const p = pendingAuto.get(scene.id);
  pendingAuto.delete(scene.id);
  if (p) {
    const raw = scene._source?.flags?.[MODULE_ID]?.auto ?? {};
    const get = (rel) => rel.split(".").slice(1).reduce((o, k) => (o == null ? undefined : o[k]), raw);
    // per map: its values only when that map has none of them stored (another writer's values are never overwritten)
    const out = {};
    for (const [rel, val] of Object.entries(p)) {
      if (rel.endsWith(".map")) continue;
      if (get(rel) == null) { out[rel] = val; const m = rel.replace(/\.[^.]+$/, ".map"); out[m] = p[m]; }
    }
    if (Object.keys(out).length) await flagPatch(scene, out).catch((e) => console.warn(`${MODULE_ID} | store`, e));
  }
  // a GM off only for personal reasons does the shared jobs (find, align, store) only as the writer: start them now
  const v = view;
  if (v && v.scene === scene && !v.d?.on && !v.chores && decision(scene, { shared: true }).on) start(false);
}

/** Forget every stored alignment and auto-found depth (the per-map values and the older scene-wide one), in one update; bakes stay. */
const forgetAuto = (scene) => flagPatch(scene, forgetAutoPatch(scene.flags?.[MODULE_ID]));

/**
 * Which depth map: the scene's own path, else the one a GM found for this map before (flags.auto, per map), else ai-gen's
 * depth index (its public api.depthMaps; ai-gen is required), else a file next to the map (<map>_depth.webp / .png / .jpg). A GM stores a found
 * file per map (players then skip the search; each level / background has its own; bughunt r4). A scene path that is
 * another map's sidecar (stored scene-wide by older versions) only counts when nothing is found for this map.
 * @returns {Promise<{path: string, rev: number|null, source: string}|null>}
 */
async function findDepth(scene, flag, src) {
  // a baked depth of this map (depth-paint.md §13: the GM's edits written into a 16-bit file) comes first: it is per map and
  // newer than anything the scene names; "undo bake" gives the map its previous depth back
  const bk = bakedOf(scene?.flags?.[MODULE_ID], src);
  if (bk) return { path: bk.path, rev: null, source: "baked", ground: bk.ground, tag: bk.tag, normals: bk.normals };
  const stale = !!flag.depth && foreignSidecar(flag.depth, src);
  if (flag.depth && !stale) return { path: flag.depth, rev: null, source: "scene" };
  const known = autoEntryOf(scene?.flags?.[MODULE_ID], src).depth;
  if (known) return { path: known, rev: null, source: "file" };
  try {
    const info = await game.modules.get(AIGEN_ID).api.depthMaps.lookup(src);
    if (info?.depth) return { path: info.depth, rev: info.rev || null, source: "aigen" };
  } catch { /* ai-gen answers null on errors; ignore */ }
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

/** ai-gen's NB3 normals of a found depth (api.depthMaps.normalsOf, ai-gen api v6+): {path, encoding, ...} or null. */
async function normalsInfo(found) {
  if (!found || found.source === "baked") return null;
  try { return (await game.modules.get(AIGEN_ID)?.api?.depthMaps?.normalsOf?.(found.path)) ?? null; } catch { return null; }
}
/**
 * The normals the light of `found` uses (light.mjs normalsChoice: ai-gen's, or a bake's own) as {path, job: the worker jobs'
 * `normals` ({url, k[, baked]})}, or null. The load and the bake (depth-paint.mjs, through the layer's host) ask the same way.
 */
async function normalsFor(found, texPerSquare) {
  const nc = normalsChoice(found, await normalsInfo(found), texPerSquare);
  return nc ? { path: nc.path, job: { url: urlOf(nc.path), k: nc.k, ...(nc.baked ? { baked: true } : {}) } } : null;
}

// ------------------------------------------------------------------ worker

// ai-gen's shared worker client (api.imgLib workerClient): a crash or a constructor error breaks it for good (sticky), jobs then
// run on the page. Made on the first job (the library is loaded by then); the worker gets the library's URL (depth-worker.mjs).
let depthWorker = null;
function workerOf() {
  if (depthWorker) return depthWorker;
  const url = new URL("./depth-worker.mjs", import.meta.url);
  url.searchParams.set("img", aigen.imgUrl);
  depthWorker = lib("img").workerClient(url, {
    guard: true, sticky: true,
    answer: (d) => (d.ok ? { ok: true, value: d.r } : { ok: false, error: Object.assign(new Error(d.error), { status: d.status, noCanvas: d.noCanvas }) }),
    onCrash: (ev) => {
      console.warn(`${MODULE_ID} | depth worker failed, preparing on the page`, ev?.message ?? ev);
      workerBroken = true;
      return Object.assign(new Error("worker"), { noCanvas: true });
    },
    onCreateError: () => { workerBroken = true; }
  });
  return depthWorker;
}
const getWorker = () => (workerBroken ? null : workerOf().worker());

/** Run a depth job in the worker; on the page (after an idle callback) when there is no worker or no OffscreenCanvas there. */
async function runJob(kind, jobData) {
  const w = getWorker();
  if (w) {
    try {
      return await workerOf().call({ kind, job: jobData });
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
/** api.tokenLean / tokenTilt: the token's drawn centre `s` (screen px), the screen centre `c`, the frame's lean `fs` and the view
 *  `v`, or null when this client shows no parallax on it (no live view, held, parallax off and fully ramped out). */
function leanAtToken(token) {
  const t = typeof token === "string" ? canvas.tokens?.get(token) : token?.object ?? token;
  const v = view, mesh = t?.mesh;
  if (!mesh || mesh.destroyed || !v || v.phase !== "live" || !v.filter || v.hold || !(v.d?.parallax || v.parLin > 0)) return null;
  const fs = frameState();
  if (!fs) return null;
  const wt = mesh.worldTransform;
  return { s: { x: wt.tx, y: wt.ty }, c: { x: fs.cx, y: fs.cy }, fs, v };
}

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
  // the lean centre: the screen centre, moved for a scene with a viewpoint (every reader of the lean takes it from here)
  const centre = viewpoint.centre(v, sw, sh, now);
  return {
    mesh: v.mesh, cx: centre.x, cy: centre.y,
    ...leanFor({ strength: v.d.strength, grid, zoom, capShare: v.d.cap, sw, sh, amount: pa, centre }),
    light: v.d.light ? lightState(v, now, sw, sh, grid, zoom, amount) : null,
    ...(v.tiles ? bgMapping(v) : null)
  };
}

/** Foundry's lights (scene-lights.mjs): the background mesh's mapping now, also for a view without the map filter (depth only). */
function lampMapping(v) {
  if (v.mesh) { const fs = frameState(); if (fs?.s2m) return fs; }
  const mesh = background();
  return mesh && !mesh.destroyed ? bgMapping({ ...v, mesh, s2m: v.lampS2m ??= new PIXI.Matrix() }) : null;
}

/** Tiles: screen px -> map uv of the background mesh (the uv at which the depth is read) and depth texels per screen px. */
function bgMapping(v) {
  const mesh = v.mesh, o = mesh?._texture?.orig;
  if (!mesh || mesh.destroyed || !o?.width) return null;
  // (the camera now: frameState is often first asked in "prerender", before PIXI updates the mesh's worldTransform; cameraNow)
  const wt = cameraNow(mesh, canvas.stage, v.wtNow ??= {}), m = screenToUv(wt, o.width, o.height, mesh.anchor?.x ?? 0, mesh.anchor?.y ?? 0);
  if (!m) return null;
  const M = v.s2m ??= new PIXI.Matrix();
  M.set(m.a, m.b, m.c, m.d, m.tx, m.ty);
  const screenW = Math.hypot(wt.a, wt.b) * o.width;
  return { s2m: M, texPerPx: screenW > 0 ? v.info.w / screenW : 1 };
}

/** The light this frame: follows the pointer (screen px of the board), its uniforms (light.mjs). */
function lightState(v, now, sw, sh, grid, zoom, amount) {
  let target = { x: sw / 2, y: sh / 2 };
  const vp = hand.pointer();   // (a camera client's virtual cursor: virtual-cursor.mjs)
  if (vp) target = { x: vp.x, y: vp.y };
  else if (ptr.has) {
    if (!boardRect) boardRect = canvas.app.view.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    target = { x: ptr.x - boardRect.left, y: ptr.y - boardRect.top };
  }
  const dt = v.lightT ? (now - v.lightT) / 1000 : 0;
  v.lightPos = v.lightPos ? follow(v.lightPos, target, dt) : target;
  v.lightT = now;
  const u = lightUniforms(v.d.lightSet, grid, zoom, amount);
  // the surface texture: the map's gain (background, moinen-maps' layers); the tiles' own from the strength and the grid on screen
  return {
    x: v.lightPos.x, y: v.lightPos.y, ...u, detailK: v.detailBase ? detailGain(detailLook.strength, v.texPerSquare) : 0,
    detailS: detailLook.on ? detailLook.strength : 0, sqPx: grid * zoom, steady: steadyOf(detailLook.whole, amount)
  };
}

/** New settings / flags / reduced motion: the live view takes them (uniforms, the parallax ramp) unless the light changes. */
function updateLook() {
  const detailMoved = readDetail();   // (its strength: read per frame from detailLook; on / off: another program and bake)
  lamps.read();
  if (!view) return refresh("look");
  const d = decision();
  // Foundry's lights in relief (scene-lights.mjs) need the depth and its slope map (and the texture when it is on): a view loaded
  // without the slope map restarts once they are wanted (a view that asked for it and did not get it is not loaded again)
  const lw = lamps.wants(view.scene);
  if (lw && view.phase !== "off" && !view.wantSlope) return refresh("look");
  // a depth-only view for its readers (the lamps among them): started / given back by the one decision (depthNeed)
  if (depthNeed("look")) return;
  // a view loaded for a GM's depth preview only (no effect on this scene): restart once an effect is switched on
  if (view.d.depthOnly) { if (d.on || (detailMoved && lw)) refresh("look"); return; }
  if (needsRestart(view.d, d) || (detailMoved && (view.d.light || lw))) return refresh("look");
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
  lamps.release();
  night.release();
  surface.reset();
  resetTokens(v);
  try { v.drape?.destroy(); } catch { /* gone */ }
  v.drape = null;
  splat?.stop();
  maps?.stop();
  detachTiles(v);
  detachFilter();
  view = null;
  lightListen(false);
  try { v.filter?.destroy?.(); } catch { /* gone */ }
  try { v.base?.destroy?.(); } catch { /* gone */ }
  try { v.slopeBase?.destroy?.(); } catch { /* gone */ }
  try { v.detailBase?.destroy?.(); } catch { /* gone */ }
}

/**
 * Start on the current scene (from canvasReady or a refresh). `cold` = right after a scene load: wait for the first frames
 * before doing anything.
 */
function start(cold) {
  stop();
  const scene = canvas?.scene;
  if (!scene || !canvas.ready && !cold) return;
  readDetail(scene);
  // ai-gen's libraries first (once per page): this start runs again when they are in
  if (!aigen.parallax || !aigen.img) {
    const my0 = job;
    loadAigen().then(() => { if (job === my0 && canvas?.scene === scene) start(cold); }).catch((e) => {
      stats.lastError = `ai-gen: ${e?.message ?? e}`;
      if (!aigenWarned) { aigenWarned = true; console.error(`${MODULE_ID} | ${e?.message ?? e}: no parallax`); }
    });
    return;
  }
  let d = decision(scene);
  // the depth's other readers (depthReaders) on a scene that shows no effect (its switches only): the depth is loaded and
  // uploaded as usual, but nothing is drawn with it (no filter on the map, tiles, tokens or damage)
  lamps.read(scene);
  if (depthOnlyMove(d, depthReaders(scene)) === "start") d = { ...d, on: true, why: "", parallax: false, light: false, depthOnly: true };
  const my = job;
  const v = view = {
    scene, d, my, status: d.on ? "waiting" : `off:${d.why}`, phase: d.on ? "wait" : "off", frames: 0, waitFrames: 0,
    t0: performance.now(), mesh: null, filter: null, base: null, info: null, fadeT0: 0, attachedAt: 0, parLin: d.parallax ? 1 : 0, parT: 0,
    times: {}, linked: false, depth: null, error: "",
    // the slope map (and the surface texture) for the cursor light and / or Foundry's lights in relief (scene-lights.mjs)
    wantSlope: d.on && (d.light || lamps.wants(scene))
  };
  if (!d.on) {
    // a GM who is off only for personal reasons ("off for me", reduced motion) still does the shared jobs (find and store
    // the depth, the auto-alignment) without drawing anything: players would otherwise stay unaligned (bughunt r4). MPX-6: only
    // the scene writer (writerCatchUp starts them when this page becomes it)
    if (game.user?.isGM && sceneWriterNow() && decision(scene, { shared: true }).on) {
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
  // the program links in the background from now (a cache miss would otherwise freeze the frame that first uses it); PIXI takes
  // it over only once the depth is on the GPU ("link"), when the GPU has caught up (filter.mjs warmProgram: in the busy first seconds of a
  // scene load its reads waited behind the other modules' GPU work, 117-154 ms on a cold page)
  const p = program(d.light, false, d.light && detailLook.on);
  if (d.light) lightListen(true);
  const tl = performance.now();
  v.linkP = warmProgram(canvas.app.renderer, p, live, { ready: () => needsPrograms(v) }).catch(() => false)
    .finally(() => { v.linked = true; v.times.link = performance.now() - tl; });
  // tiles have their own program (tiles.mjs): linked in the background too, only when the scene has tiles (else on demand)
  if (canvas.tiles?.placeables?.length) warmTiles(v);
  // moinen-maps' damage layers (drape.mjs, dev/destruction.md): only when it is active and offers depthLink v1. On a page load
  // the first canvasReady comes BEFORE "ready", where moinen-maps publishes its api: the ready hook below starts it then.
  startDrape(v);
  v.tick = () => tick(v);
  canvas.app.ticker.add(v.tick, null, PIXI.UPDATE_PRIORITY.LOW);
  if (!cold) v.frames = 2;
}

/** View `v` wants its programs in PIXI now (its depth is on the GPU): filter.mjs warmProgram adopts them from then on. */
const needsPrograms = (v) => v.phase === "link" || v.phase === "live";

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
  // the surface texture in the light: the map picture baked at the depth's size (dev/surface-detail.md)
  const mr = mapRect(), texPerSquare = mr.w > 0 ? ((canvas.dimensions?.size ?? 100) * size.w) / mr.w : 0;
  const detail = v.wantSlope && detailLook.on && texPerSquare > 0 ? { url: urlOf(src), sigma: detailSigma(texPerSquare) } : null;
  // 2026-12-09: the map's surface normals (ai-gen, Nano Banana 3) light the relief instead of the depth's slopes; none = as before
  v.loadTexPerSquare = texPerSquare;   // (the bake asks for the same normals: normalsFor)
  const nf = v.wantSlope ? await normalsFor(found, texPerSquare) : null;
  if (!live()) return;
  const normals = nf?.job ?? null;
  const r = await runJob("load", { ...v.loadArgs, light: v.wantSlope, holes, canon: v.canon, edits: editsJob(entry, v.canon), detail, ...(normals ? { normals } : {}) });
  if (!live()) return;
  v.cacheKey = r.cacheKey ?? "";
  if (r.editsError) { v.editsError = r.editsError; console.warn(`${MODULE_ID} | depth edits not applied: ${r.editsError}`); }
  v.drape?.loaded(holes, r);
  stats.loads++;
  v.times.decode = performance.now() - td;
  v.times.workerMs = r.ms;
  v.info = { w: r.w, h: r.h, ground: r.ground, groundAuto: r.groundAuto, hMin: r.hMin, hMax: r.hMax, srcW: r.srcW, srcH: r.srcH, mapW, mapH, align,
    lo: r.lo ?? 0,   // (lo: the live bytes' code, core.mjs byteH; < 0 once crater pits dent below 0, drape.mjs)
    flat: r.flat || false, leveled: r.leveled || 0 };   // (depth-prep.mjs: a map with no relief is held flat; an oblique one levelled)
  if (r.flat && game.user?.isGM) console.warn(`${MODULE_ID} | ${src}: the depth map has no relief (${r.flat}); it is held flat, nothing moves. Make it again.`);
  v.pitLow = r.pitLow ?? 1;   // (moinen-maps crater pits: the lowest height they left; every later range keeps reaching it)
  v.times.slopeMs = r.slopeMs;
  v.normals = r.normals ? nf.path : null;
  if (r.normalsError) console.warn(`${MODULE_ID} | surface normals not used: ${r.normalsError}`);
  v.blocks = r.blocks ?? null;
  v.base = depthBaseTexture(stripResource(r.q, r.w, r.h));
  if (r.g) v.slopeBase = depthBaseTexture(stripResource(r.g, r.w, r.h, 2));
  v.times.detailMs = r.detailMs;
  if (r.detailError) console.warn(`${MODULE_ID} | surface texture: ${r.detailError}`);
  if (r.g && r.dt) { v.detailBase = depthBaseTexture(stripResource(r.dt, r.w, r.h, 2)); v.texPerSquare = texPerSquare; }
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
      const pending = () => [v.base, v.slopeBase, v.detailBase].find((b) => b && !b.resource.done) ?? null;
      const next = pending();
      if (next) uploadStep(canvas.app.renderer, next, UPLOAD_BYTES);
      if (pending()) return;
      v.times.upload = performance.now() - v.times.uploadStart;
      v.times.uploadGlMs = v.base.resource.uploadMs + (v.slopeBase?.resource.uploadMs ?? 0) + (v.detailBase?.resource.uploadMs ?? 0);
      v.phase = "link"; v.status = "linking";
      v.linkWaitT0 = performance.now();
      return;
    }
    case "link":
      // (the tile programs too when the scene's tiles or moinen-maps' layers use them: everything leans from the first frame)
      if ((!v.linked || v.tileLinkP && !v.tileLinked) && performance.now() - v.linkWaitT0 < LINK_TIMEOUT_MS) return;
      v.depthTex = new PIXI.Texture(v.base);
      // (the slope map may be there for Foundry's lights only: the map, tiles and damage take it only with the cursor light)
      v.lampTex = { slope: v.slopeBase ? new PIXI.Texture(v.slopeBase) : null, detail: v.detailBase ? new PIXI.Texture(v.detailBase) : null };
      v.slopeTex = v.d.light ? v.lampTex.slope : null;
      v.detailTex = v.d.light ? v.lampTex.detail : null;
      if (!v.d.depthOnly) {
        v.filter = new (filterClass())(v.depthTex, v.info, frameState, v.slopeTex, v.detailTex);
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

// C7 (2026-11-30): the edit layer's reads, the live depth's only writer (writeBase / writeSlope) and the hot swap live in
// edits-live.mjs
const { editsEntry, editsJob, baseQ, writeBase, writeSlope, editsChanged, swapStep } = createEditsLive({
  view: () => view, depth: () => depth, urlOf, refresh, runJob, uploadBytes: UPLOAD_BYTES
});

// ------------------------------------------------------------------ tiles (tiles.mjs)

function tilesListen(v, on) {
  const r = canvas?.app?.renderer;
  if (!r) return;
  if (on && !v.onPre) {
    v.onPre = () => { v.paint?.sync(); if (v.swapQ?.length) swapStep(v); syncTiles(v); syncTokens(v); surface.frame(); v.drape?.sync(); splat?.sync(v); maps?.sync(v); v.preview?.sync(); lamps.sync(v); night.sync(v); };
    v.tiles ??= new Map(); r.on("prerender", v.onPre);
  }
  else if (!on && v.onPre) { r.off("prerender", v.onPre); v.onPre = null; }
}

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

// C7 (2026-11-30): the tiles' own filters live in tiles-live.mjs
const { warmTiles, syncTiles, detachTile, detachTiles } = createTilesLive({
  current: (v) => view === v, live: (v) => job === v.my && view === v, needed: needsPrograms, frameState,
  detailOn: () => detailLook.on, runJob, urlOf, uploadBytes: UPLOAD_BYTES
});

// ------------------------------------------------------------------ tokens (tokens.mjs)

// C7 (2026-11-30): the tokens riding the map surface live in tokens-live.mjs
const { syncTokens, resetTokens } = createTokensLive({ current: (v) => view === v, tokensOn, frameState, mapRect });

/** Scene flag keys the preview takes live: uniforms and the parallax ramp (`light` restarts with the other program). */
const LIVE_KEYS = new Set(["enabled", "light", "strength", "cap", ...LIGHT_LOOK_KEYS, ...LAMP_FLAG_KEYS]);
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
  tilt.changed();   // (its scene choice: tiltshift.mjs, not in shownFlag)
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
  const r = rawFlag(scene), f = cleanFlag(r), l = cleanLight(r), dt = cleanDetailFlag(r), lp = cleanLampFlag(r);
  return { enabled: f.enabled, depth: f.depth, ground: f.ground, strength: f.strength, cap: f.cap, clean: f.clean,
    light: l.on, lightStrength: l.strength, lightRadius: l.radius, lightShade: l.shade, lightColor: l.color, detail: dt.mode, detailStrength: dt.strength,
    lamps: lp.mode, lampHeight: lp.height };
}

function refresh(why = "") {
  if (!canvas?.ready) return;
  start(false);
  if (view) view.why = why;
}

/**
 * Does anything besides the parallax and the cursor light read this scene's depth on this client now: the GM's depth preview
 * (depth-layer.mjs), the tilt-shift (tiltshift.mjs), Foundry's lights in relief (scene-lights.mjs)?
 */
const depthReaders = (scene = canvas?.scene) => !!depth?.wanted() || tilt.wantsDepth(scene) || lamps.wants(scene);

/**
 * A reader of the depth came or went (`why`: who asks): start a depth-only view when the scene shows no effect and one is read
 * now, give it back when none is. The ONE place that decides it (core.mjs depthOnlyMove, the same test start() makes), so a
 * view that already serves its readers is never restarted and its loaded depth is reused (dev/scene-lights.md: the restart loop
 * of 2026-12-04). @returns {boolean} the view restarted
 */
function depthNeed(why) {
  const v = view;
  if (!v || !canvas?.ready || v.scene !== canvas.scene) return false;
  if (!depthOnlyMove(v.d, depthReaders(v.scene))) return false;
  refresh(why);
  return true;
}

// ------------------------------------------------------------------ hooks

// the scene's viewpoint (viewpoint.mjs): where the lean centre is, and the GM's dot on the map that sets it
const viewpoint = createViewpoint({ MODULE_ID, mapRect });

// api.surface (surface.mjs): other modules (pixel-vfx effects) ride the parallax like the tokens; called after syncTokens
const surface = createSurface({ view: () => view, frameState, mapRect, grid: () => canvas?.dimensions?.size ?? 100,
  stage: () => { const s = canvas.stage; return { zoom: s.scale.x || 1, px: s.pivot.x, py: s.pivot.y, ox: s.position.x, oy: s.position.y }; } });

// the virtual cursor (virtual-cursor.mjs): a camera client's pointer, moved by its shot's subject (api.subject)
const hand = createVirtualCursor({ heightAt: (x, y) => surface.api.heightAt(x, y), tokenHeight: (t) => surface.api.tokenHeight(t),
  ground: () => view?.info?.ground ?? 0 });
// the tilt-shift (tiltshift.mjs): its own filter on the whole primary group, reading this view's depth when there is one
const tilt = createTiltShift({ MODULE_ID, view: () => view, background, frameState, rawFlag, hand,
  heightAt: (x, y) => surface.api.heightAt(x, y), tokenHeight: (t) => surface.api.tokenHeight(t), tokenShift: (t) => surface.api.tokenShift(t),
  depthNeed });

// Foundry's own lights in relief (scene-lights.mjs): their meshes shaded from the depth, their layers moved with the parallax
const lamps = createSceneLights({ MODULE_ID, view: () => view, frameState, mapping: lampMapping, rawFlag, surface: surface.api,
  detail: () => detailLook, changed: () => updateLook() });
// the cursor light at night (night-light.mjs): it also lifts Foundry's darkness where it reaches
const night = createNightLight({ MODULE_ID, frameState, warped: () => lamps.illuminationWarped() });

Hooks.once("init", () => {
  registerSettings();
  // moinen-sync (vendored, sync/lib.mjs): the scene writer role (MPX-6) and the painters' lease (MPX-3)
  try { initSync(MODULE_ID); onSceneWriter(writerCatchUp); } catch (e) { console.warn(`${MODULE_ID} | moinen-sync`, e); }
  // the Depth layer and its preview (dev/depth-paint.md, phase 1): what it needs of the live view
  try {
    depth = registerDepthLayer(MODULE_ID, {
      MODULE_ID, view: () => view, refresh, background, frameState, tileFilterClass, program, warmProgram, runJob, writeBase, writeSlope, baseQ,
      /** the bake (depth-paint.mjs): the normals view `v`'s light uses, as its load asked for them (null: none) */
      normalsFor: (v) => (v?.depth ? normalsFor(v.depth, v.loadTexPerSquare ?? 0) : Promise.resolve(null)),
      requestFull: () => { if (!paintFull) { paintFull = true; refresh("paint"); } },
      urlOf,
      /** this client only: moinen-maps' damage (drawing, craters and pits in the depth) hidden while painting */
      hideDamage: (on) => { if (damageHidden === !!on) return; damageHidden = !!on; view?.drape?.changed(); },
      hasDamage: () => !!view?.drape,
      distance: () => canvas?.dimensions?.distance ?? canvas?.scene?.grid?.distance ?? 5,
      /** a reader came or went: main.mjs decides whether the depth-only view starts, stays or goes */
      depthNeed
    });
  } catch (e) { depth = null; console.warn(`${MODULE_ID} | depth layer`, e); }
  registerSceneConfig(MODULE_ID, { setPreview, depth, viewpoint });
  registerMapDepth(MODULE_ID, { runJob, urlOf });   // ai-gen's scene map depth: attach a new map, carry the values on an upscale
  registerTileConfig(MODULE_ID);
  // Splatter's blood draped on the relief, moved to the floor, buried with destroyed ground (splatter.mjs): only with Splatter on
  if (game.modules.get("splatter")?.active) {
    import("./splatter.mjs").then((m) => { splat = m.createSplatter({ MODULE_ID, frameState, tileFilterClass, warmTiles, mapRect }); })
      .catch((e) => console.warn(`${MODULE_ID} | splatter`, e));
  }
  // moinen-maps' pins, districts, zones, roads, water, fire, ... ride the parallax (maps.mjs, its api.parallaxLink): only with moinen-maps on
  if (game.modules.get("moinen-maps")?.active) {
    import("./maps.mjs").then((m) => { maps = m.createMaps({ MODULE_ID, frameState, tileFilterClass, warmTiles, mapRect, heightAt: (x, y) => surface.api.heightAt(x, y) }); })
      .catch((e) => console.warn(`${MODULE_ID} | moinen-maps elements`, e));
  }
  registerTokenConfig(MODULE_ID, { tokensOn });
  tilt.register();   // (after registerSceneConfig: its fieldset goes into the Parallax tab built there)
  lamps.register();  // (the same: its fieldset in the Parallax tab)
  try {
    rmq = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
    rmq?.addEventListener?.("change", () => updateLook());
  } catch { rmq = null; }
  const mod = game.modules.get(MODULE_ID);
  mod.api = {
    /** Read-only surface API for other modules (surface.mjs): heights, shifts, a per-frame hook. */
    surface: surface.api,
    /** Tilt-shift (tiltshift.mjs): sources, strengths, status(), preview(source, strength) on this client only. */
    tiltShift: tilt.api,
    /**
     * A camera client (moinens-obs-director's Kamera) gives its shot's subject: fn() -> null | {key, x, y, w?, h?, tokens?} (scene px).
     * While set, this client's pointer is virtual (virtual-cursor.mjs): the cursor light, the tilt-shift's Mouse and Token sources
     * follow a hand that moves to the subject. subject(null) = the real pointer again. -> true when set.
     */
    subject: (fn, who) => hand.set(fn, who),
    /** The virtual cursor now: {owner, key, x, y, travelling} or null. */
    hand: () => hand.status(),
    /** What this client does on the current scene. */
    status() {
      const v = view;
      return {
        scene: v?.scene?.name ?? null, status: v?.status ?? "idle", phase: v?.phase ?? null, frames: v?.frames ?? 0, decision: v?.d ?? null, depth: v?.depth ?? null, info: v?.info ?? null,
        align: v?.alignResult ?? null, times: v ? { ...v.times } : null, attached: !!v?.mesh?.filters?.includes(v?.filter),
        fade: v?.fadeT0 ? fadeAt(performance.now() - v.fadeT0) : 0, applies: v?.filter?.applies ?? 0, cpuMs: v?.filter?.cpuMs ?? 0,
        light: v?.d?.light ? { ...v.d.lightSet, pos: v.lightPos ?? null, slope: !!v.slopeBase, detail: v.detailBase ? detailLook.strength : 0 } : null,
        /** 2026-12-09: the NB3 surface normals file the relief light uses (null = slopes from the depth, as before) */
        normals: v?.normals ?? null,
        parallax: v ? easeRamp(v.parLin ?? 0) : 0,
        /** the lean centre this frame (screen px) and the scene's viewpoint as this client uses it (null = the middle) */
        lean: v?.fs ? { cx: v.fs.cx, cy: v.fs.cy, kz: v.fs.kz, cap: v.fs.cap } : null,
        viewpoint: viewpoint.status(),
        /** the surface texture on this scene for this client (light.mjs detailChoice): {on, strength, why} */
        surfaceTexture: { ...detailLook },
        tiles: v?.tiles ? { filtered: v.tileCount ?? 0, known: v.tiles.size, linked: !!v.tileLinked, cpuMs: v.tileCpuMs ?? 0, detail: v.tileDetails?.status() ?? null } : null,
        drape: v?.drape?.status() ?? null,
        /** moinen-maps' pins, districts, zones, ... (maps.mjs): drapes [{id, on, flat, area}], stands, follows */
        maps: maps?.status() ?? null,
        tokens: v?.tokSt ? { tracked: v.tokSt.size, shifted: v.tokMoved ?? 0, cpuMs: v.tokCpuMs ?? 0 } : null,
        /** Foundry's lights in relief (scene-lights.mjs): {on, height, why, amount, programs, warps, lights, shaders, cpuMs, ...} */
        sceneLights: lamps.status(),
        /** the cursor light's lift of Foundry's darkness (night-light.mjs): {on, flat, dark, day, applies, area, shown, builds} */
        nightLight: night.status(),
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
      const a = leanAtToken(token);
      if (!a) return null;
      const r = canvas.app.renderer;
      return leanUnit(a.s, a.c, a.fs.kz, a.fs.cap, capPx(a.v.d.cap, r.screen.width, r.screen.height));
    },
    /**
     * 2026-12-09: the camera's tilt at the token as drawn now (tokens.mjs leanTilt: screen px of lean per screen px of height,
     * away from the screen centre; it grows with the fade-in and the scene's strength, holds at the lean cap), or null when this
     * client shows no parallax here. For ai-gen's cut-out tokens: their own relief leans with the map's camera. Read it while
     * rendering (the drawn place).
     */
    tokenTilt(token) {
      const a = leanAtToken(token);
      if (!a) return null;
      return leanTilt(a.s, a.c, a.fs.kz, a.fs.cap, (canvas.dimensions?.size ?? 100) * (canvas.stage?.scale?.x ?? 1));
    },
    /**
     * The scene's viewpoint (viewpoint.mjs): where on the map its picture was drawn from. get(scene) -> {x, y} shares of the map,
     * or null (the middle). GM: set({x, y} | null, scene) stores it; open() / close() the dot on the map.
     */
    viewpoint: viewpoint.api,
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
      await forgetAuto(scene);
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

Hooks.on("canvasTearDown", () => { viewpoint.close(); stop(); });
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
    // (the viewpoint is read by every frame: nothing to do)
    const keys = Object.keys(f).filter((k) => k !== "edits" && k !== "editLock" && k !== "viewpoint" && !TILT_FLAGS.includes(k));   // (the tilt-shift takes its own)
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
    if (keys.every((k) => k === "strength" || k === "cap" || k === "enabled" || k === "light" || LIGHT_LOOK_KEYS.has(k) || LAMP_FLAG_KEYS.includes(k))) { updateLook(); return; }
  }
  refresh("scene");
});
