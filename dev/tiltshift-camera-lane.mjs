// Harness suite "tiltshift-camera-lane": the tilt-shift and the virtual cursor under a moving camera, live on a lane (at most two pages).
// Steps (--only, comma list, default probe,gm):
//   probe   what the lane world has (modules on, scenes, tokens, the depth)
//   enable  switch moinens-map-parallax / moinens-obs-director / moinens-ai-gen on in the lane world (the next pages load them)
//   gm      GM clips, every preset: an animatePan with a zoom 0.5 -> 3 -> 0.5 (the parallax leaning), a token walking under a pan,
//           the cursor held still under a wheel zoom and a keyboard pan; real time (canvas.captureStream), with a per-frame trace
//           (focus vs where it should be) -> dev/shots/tiltshift-camera/gm-<preset>.webm + -strip.jpg + .json
//   zoom    every preset: a slow zoom from Foundry's max zoom to its min and back, the look following the zoom
//           -> dev/shots/tiltshift-zoom/zoom-<preset>.webm + -strip.jpg + .json + -3.jpg (stills: max zoom, play, min zoom)
//   player  the same Token clip on the player "Test Gracz 1" with his own token
//   kamera  the Kamera (moinens-obs-director's camera user, a player) on a night scene with the cursor light on and the Token / Cursor
//           presets, the GM moving tokens / pinging / rolling; the planner picks the shots, the virtual cursor follows them
//           -> modules/moinens-obs-director/dev/shots/kamera-*.webm (+ strips, traces) and a copy in this module's shots
// Env: TC_HOME (scene, default "The Warehouse"), TC_MS (clip ms, 9000), TC_KMS (Kamera clip ms, 40000).
//   node dev-shared/harness/run.mjs ../../../modules/moinens-map-parallax/dev/tiltshift-camera-lane --port 30008 --agent <holder> --angle --only probe
// Changes the lane world (settings, the scene's flags / darkness, a Kamera user, tokens it makes are deleted at the end).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Page, newContext, sleep } from "../../../dev-shared/harness/lib/cdp.mjs";

const MPX = "moinens-map-parallax", OBSD = "moinens-obs-director";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, "shots", "tiltshift-camera");
const KSHOTS = path.resolve(HERE, "../../moinens-obs-director/dev/shots");
export const scenarios = ["probe", "enable", "js", "gm", "zoom", "player", "kamera", "vig"];

// page-side helpers: a real-time recording of the board (captureStream) with a per-frame trace; T = tiltshift-rec.mjs
const PAGE = `
const T = await import("/modules/${MPX}/dev/tiltshift-rec.mjs?v=" + (window.__tsv ??= Date.now()));
const MP = game.modules.get("${MPX}").api;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const E = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** the pointer where PIXI (and the window listeners) see it: a pointermove dispatched on the document, at screen px (x, y) */
const ptr = (x, y) => { const b = canvas.app.view.getBoundingClientRect(); document.dispatchEvent(new PointerEvent("pointermove", { clientX: b.left + x, clientY: b.top + y, bubbles: true, pointerType: "mouse", isPrimary: true, pointerId: 1 })); };
const scr = (x, y) => { const s = canvas.stage; return { x: s.position.x + (x - s.pivot.x) * s.scale.x, y: s.position.y + (y - s.pivot.y) * s.scale.y }; };
/** record the board in real time for ms while drive(tSec) runs every frame; want() = where the focus should be (screen px) or null */
async function recRT(ms, drive, want = () => null) {
  const st = canvas.app.view.captureStream(30), rc = new MediaRecorder(st, { mimeType: "video/webm;codecs=vp9", videoBitsPerSecond: 12e6 }), parts = [];
  rc.ondataavailable = (e) => parts.push(e.data);
  const trace = [], gaps = []; let last = 0, run = true;
  const lt = T.longTasks();
  const t0 = performance.now();
  const loop = (t) => {
    if (!run) return;
    if (last && t - last > 50) gaps.push(Math.round(t - last));
    last = t;
    try { drive((t - t0) / 1000); } catch (e) { trace.push({ err: String(e) }); }
    requestAnimationFrame(loop);
  };
  // the trace after the render (focus as drawn this frame)
  const tick = () => { if (!run) return; const s = MP.tiltShift.status(), w = want(), h = MP.hand?.(), L = MP.status().light;
    trace.push({ t: Math.round(performance.now() - t0), f: s.focus, w: w ? { x: Math.round(w.x), y: Math.round(w.y) } : null, band: Math.round(s.band ?? 0),
      sig: Math.round((s.sigma ?? 0) * 10) / 10, z: Math.round(canvas.stage.scale.x * 1000) / 1000, rows: s.zoom?.rows ? Math.round(s.zoom.rows * 100) / 100 : null, hand: h ? { x: h.x, y: h.y, k: h.key } : null,
      light: L?.pos ? { x: Math.round(L.pos.x), y: Math.round(L.pos.y) } : null }); };
  canvas.app.ticker.add(tick, null, -100);
  rc.start(1000); requestAnimationFrame(loop);
  await sleep(ms);
  run = false; canvas.app.ticker.remove(tick);
  rc.stop(); await new Promise((r) => { rc.onstop = r; });
  window.__recBlob = new Uint8Array(await new Blob(parts, { type: "video/webm" }).arrayBuffer());
  // the focus's per-frame steps and its distance from where it should be
  let maxStep = 0, maxOff = 0, offs = [];
  for (let i = 1; i < trace.length; i++) { const a = trace[i - 1].f, b = trace[i].f; if (a && b) maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.y - a.y)); }
  for (const r of trace) if (r.f && r.w) { const d = Math.hypot(r.f.x - r.w.x, r.f.y - r.w.y); offs.push(d); maxOff = Math.max(maxOff, d); }
  offs.sort((a, b) => a - b);
  return { bytes: window.__recBlob.length, frames: trace.length, fps: Math.round(trace.length / (ms / 1000)), gaps, longTasks: lt.stop(), maxStep: Math.round(maxStep),
    offP50: Math.round(offs[Math.floor(offs.length / 2)] ?? -1), offP95: Math.round(offs[Math.floor(offs.length * 0.95)] ?? -1), maxOff: Math.round(maxOff), trace };
}
`;

export async function run({ b, opts, log }) {
  const port = opts.lanePort ?? 30008, only = (opts.only ?? "probe,gm").split(",");
  const HOME = process.env.TC_HOME ?? "The Warehouse", MS = Number(process.env.TC_MS ?? 9000), KMS = Number(process.env.TC_KMS ?? 40000);
  fs.mkdirSync(SHOTS, { recursive: true }); fs.mkdirSync(KSHOTS, { recursive: true });
  const out = {};
  const probe = new Page(b, undefined, "probe"); await probe.open(`http://127.0.0.71:${port}/join`);
  let users = [];
  for (let i = 0; i < 40 && !users.length; i++) { await sleep(500); users = await probe.ev("return [...document.querySelectorAll('select[name=userid] option')].map((o) => [o.value, o.textContent.trim()])").catch(() => []); }
  await probe.close();
  const uid = (n) => users.find(([, x]) => x === n)?.[0];
  log(`users ${users.map((u) => u[1]).join(", ")}`);
  if (!uid("claude")) throw new Error("no GM claude");

  const G = new Page(b, await newContext(b), "gm"); await G.open();
  await G.join(`http://127.0.0.71:${port}`, uid("claude"));
  await G.s("Page.bringToFront").catch(() => {});
  const view = async (P, name) => P.ev(`const s = game.scenes.getName(${JSON.stringify(name)}); if (!s) throw new Error("no scene ${name}"); await s.view();
    for (let i = 0; i < 400 && !(canvas.ready && canvas.scene?.id === s.id); i++) await new Promise((r) => setTimeout(r, 50)); return canvas.scene?.name;`, 60000);
  const mpxLive = (P) => P.ev(`const M = game.modules.get("${MPX}").api; for (let i = 0; i < Number(${JSON.stringify(process.env.TC_WAITN ?? 3600)}); i++) { const s = M.status(); if (s.phase === "live" && s.fade >= 1 || /^off|error|noDepth/.test(s.status)) break; await new Promise((r) => setTimeout(r, 50)); }
    const s = M.status(); return { status: s.status, phase: s.phase, light: !!s.light, parallax: s.parallax };`, 200000);
  // a kept recording pulled from page P into dir/file, with an 8-frame strip and the trace as JSON
  const pull = async (P, dir, file, res, ms) => {
    const n = await P.ev(`return window.__recBlob?.length ?? 0`), bufs = [];
    for (let i = 0; i < n; i += 2 << 20) bufs.push(Buffer.from(await P.ev(`const T = await import("/modules/${MPX}/dev/tiltshift-rec.mjs?v=" + (window.__tsv ??= Date.now())); return T.recChunk(${i});`), "base64"));
    await P.ev(`window.__recBlob = null; return 1;`);
    const dst = path.join(dir, file);
    fs.writeFileSync(dst, Buffer.concat(bufs));
    spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", dst, "-vf", `fps=12/${ms / 1000},scale=480:-1,tile=4x3`, "-frames:v", "1", dst.replace(/\.webm$/, "-strip.jpg")]);
    fs.writeFileSync(dst.replace(/\.webm$/, ".json"), JSON.stringify(res, null, 0));
    const { trace, ...rest } = res;
    log(`${file}: ${JSON.stringify(rest)}`);
    (out.clips ??= {})[file] = rest;
  };

  try {
    if (only.includes("probe")) {
      log(`probe ${JSON.stringify(await G.ev(`const on = (id) => !!game.modules.get(id)?.active;
        return { mods: { mpx: on("${MPX}"), obsd: on("${OBSD}"), aigen: on("moinens-ai-gen"), maps: on("moinen-maps") }, scenes: game.scenes.map((s) => s.name),
          users: game.users.map((u) => [u.name, u.role, u.flags?.["${OBSD}"]?.camera ?? null]), cur: canvas.scene?.name, active: game.scenes.active?.name };`), null, 1)}`);
    }
    if (only.includes("enable")) {
      log(`enable ${await G.ev(`const c = foundry.utils.deepClone(game.settings.get("core", "moduleConfiguration")); for (const id of ["${MPX}", "${OBSD}", "moinens-ai-gen"]) c[id] = true; await game.settings.set("core", "moduleConfiguration", c); return "ok";`)}`);
      await G.close(); return { results: {}, cam: out };
    }
    // TC_MAKE=<map>|<depth>: make the HOME scene from a map picture (grid 100) when the world has no such scene
    if (process.env.TC_MAKE) log(`make ${await G.ev(`if (game.scenes.getName(${JSON.stringify(HOME)})) return "exists"; const [map, depth] = ${JSON.stringify(process.env.TC_MAKE.split("|"))};
      const tex = await foundry.canvas.loadTexture(map); const s = await Scene.create({ name: ${JSON.stringify(HOME)}, background: { src: map }, width: tex.width * 2, height: tex.height * 2, padding: 0.1,
        grid: { size: 100 }, tokenVision: false, environment: { darknessLevel: 0 }, flags: { "${MPX}": { depth } } }); return s.id;`)}`);
    await view(G, HOME);
    // TC_DEPTH=<path>: the scene's depth map set by hand (a lane world whose depth index does not know the map)
    if (process.env.TC_DEPTH) await G.ev(`await canvas.scene.setFlag("${MPX}", "depth", ${JSON.stringify(process.env.TC_DEPTH)}); await new Promise((r) => setTimeout(r, 1500)); return 1;`);
    log(`gm on ${HOME}: ${JSON.stringify(await mpxLive(G))}`);
    log(`scene ${JSON.stringify(await G.ev(`const r = canvas.dimensions.sceneRect; return { rect: [r.x, r.y, r.width, r.height], grid: canvas.grid.size, tokens: canvas.tokens.placeables.map((t) => [t.name, t.document.x, t.document.y, !!t.actor?.hasPlayerOwner]),
      dark: canvas.scene.environment?.darknessLevel, tv: canvas.scene.tokenVision, flags: canvas.scene.flags?.["${MPX}"] ?? null, tilt: game.settings.get("${MPX}", "tiltShift") };`))}`);

    if (only.includes("js")) { log(`js ${JSON.stringify(await G.ev(process.env.TC_JS ?? "return 1;", 120000), null, 1)}`); log(`console ${JSON.stringify(G.console?.slice(-30))}`); }

    // ---------------------------------------------------------------- GM: every preset under pan / zoom / animatePan
    if (only.includes("gm")) {
      await G.ev(`await game.settings.set("${MPX}", "quality", "full"); if (game.paused) game.togglePause(false, { broadcast: true }); return 1;`);
      const tk = await G.ev(`const a = game.actors.find((x) => x.hasPlayerOwner) ?? game.actors.contents[0]; const r = canvas.dimensions.sceneRect, g = canvas.grid.size;
        const [d] = await canvas.scene.createEmbeddedDocuments("Token", [{ ...a.prototypeToken.toObject(), actorId: a.id, name: "TC walker", x: Math.round((r.x + r.width * 0.45) / g) * g, y: Math.round((r.y + r.height * 0.5) / g) * g }]);
        await new Promise((res) => setTimeout(res, 1200)); return d.id;`);
      const presets = (process.env.TC_PRESETS ?? "miniature,gentle,cursor,token,cinematic").split(",");
      try {
        for (const id of presets) {
          // the zoom tour: animatePan in three legs, the pointer held still at (0.35 W, 0.4 H); the token walks during the second leg
          const res = await G.ev(`${PAGE}
            await T.preset(${JSON.stringify(id)});
            const tok = canvas.tokens.get(${JSON.stringify(tk)}); ${id === "token" ? "tok.control({ releaseOthers: true });" : "canvas.tokens.releaseAll();"}
            const g = canvas.grid.size, W = canvas.app.renderer.screen.width, H = canvas.app.renderer.screen.height;
            const cx = tok.document.x + tok.w / 2, cy = tok.document.y + tok.h / 2;
            canvas.pan({ x: cx, y: cy, scale: 1 }); ptr(W * 0.35, H * 0.4); await sleep(1500);
            // (around the token: it stays on the screen at every zoom; it walks while the camera is wide)
            const legs = [{ x: cx - g * 1.5, y: cy - g * 0.8, scale: 0.5, duration: 2000 }, { x: cx + g * 0.25, y: cy + g * 0.2, scale: 3, duration: 2600 }, { x: cx, y: cy, scale: 0.5, duration: 2400 }];
            (async () => { for (const L of legs) { await canvas.animatePan({ ...L, easing: "easeInOutCosine" }); await sleep(300); }
              // a keyboard pan and wheel zooms (canvas.pan steps): the pointer still
              for (let i = 0; i < 20; i++) { canvas.pan({ x: canvas.stage.pivot.x + g * 0.3, scale: canvas.stage.scale.x * 1.05 }); await sleep(40); } })();
            setTimeout(() => tok.document.update({ x: tok.document.x + 2 * g, y: tok.document.y - g }), 600);
            setTimeout(() => tok.document.update({ x: tok.document.x - 2 * g, y: tok.document.y + g }), 5600);
            const want = ${id === "cursor" ? "() => ({ x: W * 0.35, y: H * 0.4 })" : id === "token" ? "() => { const p = scr(tok.x + tok.w / 2, tok.y + tok.h / 2); return p.x > 60 && p.x < W - 60 && p.y > 60 && p.y < H - 60 ? p : null; }" : "() => ({ x: W / 2, y: H / 2 })"};
            return await recRT(${MS}, () => {}, want);`, MS + 60000);
          await pull(G, SHOTS, `gm-${id}.webm`, res, MS);
        }
      } finally {
        await G.ev(`canvas.tokens.releaseAll(); await canvas.scene.deleteEmbeddedDocuments("Token", [${JSON.stringify(tk)}]); await game.modules.get("${MPX}").api.tiltShift.preview(null); return 1;`).catch((e) => log(`gm cleanup ${e.message}`));
      }
    }

    // ---------------------------------------------------------------- the look following the zoom (tiltshift-core ZOOM_CURVES)
    // every preset: a slow smooth zoom (log-linear, sine in-out, canvas.pan every frame) from Foundry's max zoom out to its min
    // (the whole scene) and back, centred on the scene; Cursor: the pointer held near the middle; Token: a controlled token there.
    // -> dev/shots/tiltshift-zoom/zoom-<preset>.webm + -strip.jpg + .json, and zoom-<preset>-3.jpg: stills at max zoom, play, min zoom
    if (only.includes("zoom")) {
      const ZSHOTS = path.join(HERE, "shots", "tiltshift-zoom"); fs.mkdirSync(ZSHOTS, { recursive: true });
      await G.ev(`await game.settings.set("${MPX}", "quality", "full"); if (game.paused) game.togglePause(false, { broadcast: true }); return 1;`);
      // (daylight, no token vision: the whole map seen; the lane world is restored by lane-prep down)
      const zSaved = await G.ev(`const s = { dark: canvas.scene.environment?.darknessLevel ?? 0, tv: canvas.scene.tokenVision }; await canvas.scene.update({ "environment.darknessLevel": 0, tokenVision: false });
        await new Promise((r) => setTimeout(r, 2500)); return s;`);
      log(`zoom range ${JSON.stringify(await G.ev(`const d = canvas.dimensions; return { min: d.scale.min, max: d.scale.max, grid: canvas.grid.sizeY, H: canvas.app.renderer.screen.height, W: canvas.app.renderer.screen.width };`))}`);
      const tk = await G.ev(`const a = game.actors.find((x) => x.hasPlayerOwner) ?? game.actors.contents[0]; const r = canvas.dimensions.sceneRect, g = canvas.grid.size;
        const [d] = await canvas.scene.createEmbeddedDocuments("Token", [{ ...a.prototypeToken.toObject(), actorId: a.id, name: "TC zoom", x: Math.round((r.x + r.width * 0.5) / g) * g - g / 2, y: Math.round((r.y + r.height * 0.5) / g) * g - g / 2 }]);
        await new Promise((res) => setTimeout(res, 1200)); return d.id;`);
      const ZMS = 16000, HOLD = 1.2, LEG = 6;
      try {
        for (const id of (process.env.TC_PRESETS ?? "miniature,gentle,cursor,token,cinematic").split(",")) {
          const res = await G.ev(`${PAGE}
            await T.preset(${JSON.stringify(id)});
            const tok = canvas.tokens.get(${JSON.stringify(tk)}); ${id === "token" ? "tok.control({ releaseOthers: true });" : "canvas.tokens.releaseAll();"}
            const W = canvas.app.renderer.screen.width, H = canvas.app.renderer.screen.height, d = canvas.dimensions;
            const cx = tok.document.x + tok.w / 2, cy = tok.document.y + tok.h / 2, zMax = d.scale.max, zMin = d.scale.min;
            const ease = (u) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, u)));
            const zAt = (t) => { const H1 = ${HOLD}, L = ${LEG}; const u = t < H1 ? 0 : t < H1 + L ? ease((t - H1) / L) : t < 2 * H1 + L ? 1 : 1 - ease((t - 2 * H1 - L) / L);
              return Math.exp(Math.log(zMax) + (Math.log(zMin) - Math.log(zMax)) * u); };
            canvas.pan({ x: cx, y: cy, scale: zMax }); ptr(W * 0.47, H * 0.46); await sleep(2500);
            const r = await recRT(${ZMS}, (t) => canvas.pan({ x: cx, y: cy, scale: zAt(t) }), ${id === "cursor" ? "() => ({ x: W * 0.47, y: H * 0.46 })" : id === "token" ? "() => scr(tok.x + tok.w / 2, tok.y + tok.h / 2)" : "() => ({ x: W / 2, y: H / 2 })"});
            r.range = { zMin, zMax, grid: canvas.grid.sizeY, H }; return r;`, ZMS + 60000);
          await pull(G, ZSHOTS, `zoom-${id}.webm`, res, ZMS);
          // three stills: max zoom (the first hold), play (~12 rows on the way out), min zoom (the middle hold)
          const tr = res.trace.filter((x) => x.rows && x.t < (HOLD + LEG) * 1000), near12 = tr.reduce((a, x) => (Math.abs(Math.log(x.rows / 12)) < Math.abs(Math.log(a.rows / 12)) ? x : a), tr[0]);
          const ts = [0.6, (near12?.t ?? 4000) / 1000, HOLD + LEG + HOLD / 2], dst = path.join(ZSHOTS, `zoom-${id}`);
          ts.forEach((t, i) => spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(t), "-i", `${dst}.webm`, "-frames:v", "1", "-vf", "scale=640:-2", `${dst}-s${i}.jpg`]));
          spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", `${dst}-s0.jpg`, "-i", `${dst}-s1.jpg`, "-i", `${dst}-s2.jpg`, "-filter_complex", "hstack=inputs=3", `${dst}-3.jpg`]);
          log(`zoom-${id} stills at ${ts.map((t) => t.toFixed(2)).join(", ")} s (rows ${tr[0]?.rows}, ${near12?.rows}, min zoom)`);
        }
      } finally {
        await G.ev(`canvas.tokens.releaseAll(); await canvas.scene.deleteEmbeddedDocuments("Token", [${JSON.stringify(tk)}]); await game.modules.get("${MPX}").api.tiltShift.preview(null);
          await canvas.scene.update({ "environment.darknessLevel": ${zSaved.dark}, tokenVision: ${zSaved.tv} }); return 1;`).catch((e) => log(`zoom cleanup ${e.message}`));
      }
    }

    // ---------------------------------------------------------------- player: the Token preset on his own token
    if (only.includes("player")) {
      const P = new Page(b, await newContext(b), "player"); await P.open();
      try {
        await P.join(`http://127.0.0.72:${port}`, uid("Test Gracz 1"));
        await view(P, HOME); await mpxLive(P);
        const res = await P.ev(`${PAGE}
          await T.preset("token");
          const tok = canvas.tokens.placeables.find((t) => t.isOwner && t.visible); if (!tok) return { error: "no own token" }; tok.control({ releaseOthers: true });
          const g = canvas.grid.size, W = canvas.app.renderer.screen.width, H = canvas.app.renderer.screen.height, c = { x: tok.x + tok.w / 2, y: tok.y + tok.h / 2 };
          canvas.pan({ x: c.x, y: c.y, scale: 1 }); await sleep(1500);
          (async () => { await canvas.animatePan({ x: c.x + g * 5, y: c.y, scale: 2.5, duration: 2500 }); await canvas.animatePan({ x: c.x - g * 3, y: c.y - g * 2, scale: 0.6, duration: 2500 }); })();
          setTimeout(() => tok.document.update({ x: tok.document.x + 3 * g }), 1500);
          setTimeout(() => tok.document.update({ x: tok.document.x - 3 * g }), 4500);
          return await recRT(${MS}, () => {}, () => { const p = scr(tok.x + tok.w / 2, tok.y + tok.h / 2); return p.x > 60 && p.x < W - 60 && p.y > 60 && p.y < H - 60 ? p : null; });`, MS + 60000);
        if (res.error) log(`player: ${res.error}`); else await pull(P, SHOTS, "player-token.webm", res, MS);
        await P.ev(`await game.modules.get("${MPX}").api.tiltShift.preview(null); return 1;`).catch(() => {});
      } finally { await P.close(); }
    }

    // ---------------------------------------------------------------- the Kamera: the planner's shots, the virtual cursor, a night scene
    if (only.includes("kamera")) {
      const saved = await G.ev(`return { dark: canvas.scene.environment?.darknessLevel ?? 0, tv: canvas.scene.tokenVision, light: canvas.scene.flags?.["${MPX}"]?.light ?? null,
        active: game.scenes.active?.name ?? null, plannerOn: true };`);
      const camId = await G.ev(`const id = await game.modules.get("${OBSD}").api.setupCamera(); return id;`);
      log(`kamera user ${camId}`);
      const made = await G.ev(`const r = canvas.dimensions.sceneRect, g = canvas.grid.size; const as = game.actors.filter((a) => a.hasPlayerOwner).slice(0, 2); const npc = game.actors.find((a) => !a.hasPlayerOwner) ?? game.actors.contents[0];
        const at = (fx, fy) => ({ x: Math.round((r.x + r.width * fx) / g) * g, y: Math.round((r.y + r.height * fy) / g) * g });
        const td = [...as.map((a, i) => ({ ...a.prototypeToken.toObject(), actorId: a.id, name: "TC party " + i, ...at(0.3 + 0.05 * i, 0.55) })), { ...npc.prototypeToken.toObject(), actorId: npc.id, name: "TC npc", ...at(0.7, 0.35) }];
        const ds = await canvas.scene.createEmbeddedDocuments("Token", td); return ds.map((d) => d.id);`);
      log(`kamera tokens ${JSON.stringify(made)}`);
      await G.ev(`await canvas.scene.update({ "environment.darknessLevel": 0.9, tokenVision: false, "flags.${MPX}.light": true }); await game.scenes.getName(${JSON.stringify(HOME)}).activate(); return 1;`);
      const K = new Page(b, await newContext(b), "kamera"); await K.open();
      // (never any OBS: this browser's link is off before the Kamera loads)
      await K.preload(`try { localStorage.setItem("${OBSD}.linkMode", JSON.stringify("off")); } catch {}`);
      try {
        await K.join(`http://127.0.0.73:${port}`, camId);
        for (let i = 0; i < 60; i++) { if (await K.ev(`return canvas.ready && canvas.scene?.name === ${JSON.stringify(HOME)};`).catch(() => false)) break; await sleep(500); }
        log(`kamera page ${JSON.stringify(await K.ev(`const o = game.modules.get("${OBSD}").api; return { cam: o.isCamera?.(), link: o.link?.()?.status?.().mode, dry: o.link?.()?.status?.().dry, hand: game.modules.get("${MPX}").api.hand?.(), body: document.body.className.slice(0, 80) };`))}`);
        log(`kamera mpx ${JSON.stringify(await mpxLive(K))}`);
        for (const id of (process.env.TC_KPRESETS ?? "token,cursor").split(",")) {
          // the GM's scenario (not awaited): walks, a group, a ping, a roll; the Kamera's planner takes it from there
          await G.ev(`const ids = ${JSON.stringify(made)}, g = canvas.grid.size, d = (i) => canvas.scene.tokens.get(ids[i]); const sl = (ms) => new Promise((r) => setTimeout(r, ms));
            (async () => { await sl(2500); await d(0).update({ x: d(0).x + 4 * g, y: d(0).y - 2 * g }); await sl(300); await d(1).update({ x: d(1).x + 4 * g, y: d(1).y - 2 * g });
              await sl(6000); await d(2).update({ x: d(2).x - 5 * g, y: d(2).y + 3 * g });
              await sl(6000); await canvas.ping({ x: canvas.dimensions.sceneRect.x + canvas.dimensions.sceneRect.width * 0.2, y: canvas.dimensions.sceneRect.y + canvas.dimensions.sceneRect.height * 0.3 });
              await sl(6000); await new Roll("2d6").toMessage({ speaker: ChatMessage.getSpeaker({ token: d(2) }), flavor: "Test" });
              await sl(6000); await d(0).update({ x: d(0).x - 6 * g, y: d(0).y + 3 * g }); await sl(6000); await d(1).update({ x: d(1).x - 2 * g }); })(); return 1;`);
          const res = await K.ev(`${PAGE}
            await T.preset(${JSON.stringify(id)});
            const O = game.modules.get("${OBSD}").api, W = canvas.app.renderer.screen.width, H = canvas.app.renderer.screen.height;
            const r = await recRT(${KMS}, () => {}, () => { const s = O.planner?.focusSubject?.((tid) => { const t = canvas.tokens.get(tid); return t ? { x: t.x + t.w / 2, y: t.y + t.h / 2 } : null; }); if (!s) return null; const p = scr(s.x, s.y); return p.x > 60 && p.x < W - 60 && p.y > 60 && p.y < H - 60 ? p : null; });
            r.shots = O.log?.data?.entries?.filter((e) => e.kind === "shot").length ?? null; r.cur = O.planner?.cur ? { kind: O.planner.cur.kind, type: O.planner.cur.type } : null; return r;`, KMS + 90000);
          await pull(K, KSHOTS, `kamera-${id}.webm`, res, KMS);
          fs.copyFileSync(path.join(KSHOTS, `kamera-${id}.webm`), path.join(SHOTS, `kamera-${id}.webm`));
          await G.ev(`const ids = ${JSON.stringify(made)}; const r = canvas.dimensions.sceneRect, g = canvas.grid.size; const at = (fx, fy) => ({ x: Math.round((r.x + r.width * fx) / g) * g, y: Math.round((r.y + r.height * fy) / g) * g });
            await canvas.scene.updateEmbeddedDocuments("Token", [{ _id: ids[0], ...at(0.3, 0.55) }, { _id: ids[1], ...at(0.35, 0.55) }, { _id: ids[2], ...at(0.7, 0.35) }], { animate: false }); return 1;`);
          await sleep(3000);
        }
        await K.ev(`await game.modules.get("${MPX}").api.tiltShift.preview(null); return 1;`).catch(() => {});
      } finally {
        await K.close();
        await G.ev(`await canvas.scene.deleteEmbeddedDocuments("Token", ${JSON.stringify(made)}); await canvas.scene.update({ "environment.darknessLevel": ${saved.dark}, tokenVision: ${saved.tv}, "flags.${MPX}.light": ${JSON.stringify(saved.light)} }); return 1;`).catch((e) => log(`kamera cleanup ${e.message}`));
      }
    }
    // ---------------------------------------------------------------- the vignette over the whole screen (Edge Glow's margin too)
    // GM and a player (token vision: Edge Glow's layer B over the fog), zoomed out, Kinowy: an A/B still (A = the vignette clipped to
    // the canvas rectangle, as primary's filter drew it before) and a clip of a slow pan
    if (only.includes("vig")) {
      const EG = "moinens-map-edge-glow";
      if (!(await G.ev(`return !!game.modules.get("${EG}")?.active;`))) {
        await G.ev(`const c = foundry.utils.deepClone(game.settings.get("core", "moduleConfiguration")); c["${EG}"] = true; await game.settings.set("core", "moduleConfiguration", c); return 1;`);
        await sleep(1500); await G.reload();
      }
      await view(G, HOME); await mpxLive(G);
      const still = async (P, who) => {
        const zoomOut = `canvas.pan({ x: canvas.dimensions.sceneRect.x + canvas.dimensions.sceneRect.width / 2, y: canvas.dimensions.sceneRect.y + canvas.dimensions.sceneRect.height / 2, scale: 0.01 }); await sleep(2500);`;
        log(`${who} ${JSON.stringify(await P.ev(`${PAGE} await T.preset("cinematic"); ${zoomOut} const q = canvas.interface.parent.children.map((c) => c.name || c.constructor.name);
          return { eg: !!game.modules.get("${EG}")?.active, z: canvas.stage.scale.x, order: q, mpx: MP.tiltShift.status().preset };`))}`);
        const fileA = path.join(SHOTS, `vig-${who}-A.png`), fileB = path.join(SHOTS, `vig-${who}-B.png`);
        await P.shot(fileB);
        await P.ev(`const q = canvas.interface.parent.children.find((c) => c.name === "moinens-map-parallax-vignette"); const R = canvas.dimensions.rect;
          const m = new PIXI.Graphics().beginFill(0xffffff).drawRect(R.x, R.y, R.width, R.height).endFill(); canvas.interface.parent.addChild(m); q.mask = m; window.__vigMask = m;
          await new Promise((r) => setTimeout(r, 300)); return 1;`);
        await P.shot(fileA);
        await P.ev(`const q = canvas.interface.parent.children.find((c) => c.name === "moinens-map-parallax-vignette"); if (q) q.mask = null; window.__vigMask?.destroy(); return 1;`);
        const fnt = "C\\:/Windows/Fonts/arialbd.ttf", lab = (t) => `drawbox=x=0:y=0:w=iw:h=40:color=black:t=fill,drawtext=fontfile='${fnt}':text='${t}':x=12:y=8:fontsize=26:fontcolor=white`;
        spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", fileA, "-i", fileB, "-filter_complex", `[0]${lab("A  before - vignette on the map only")}[a];[1]${lab("B  now - vignette over the whole screen")}[b];[a][b]hstack`, path.join(SHOTS, `vig-${who}-AB.jpg`)]);
      };
      await still(G, "gm");
      const res = await G.ev(`${PAGE} const r0 = canvas.dimensions.sceneRect, cx = r0.x + r0.width / 2, cy = r0.y + r0.height / 2, z0 = canvas.stage.scale.x;
        (async () => { await canvas.animatePan({ x: cx + r0.width * 0.3, y: cy - r0.height * 0.2, scale: z0 * 1.4, duration: 3000 }); await canvas.animatePan({ x: cx - r0.width * 0.3, y: cy + r0.height * 0.15, scale: z0, duration: 3000 }); })();
        return await recRT(${MS}, () => {}, () => null);`, MS + 60000);
      await pull(G, SHOTS, "vig-gm-kinowy.webm", res, MS);
      await G.ev(`await game.modules.get("${MPX}").api.tiltShift.preview(null); return 1;`).catch(() => {});
      const P = new Page(b, await newContext(b), "player"); await P.open();
      try {
        await P.join(`http://127.0.0.72:${port}`, uid("Test Gracz 1"));
        await view(P, HOME); await mpxLive(P);
        await still(P, "player");
        await P.ev(`await game.modules.get("${MPX}").api.tiltShift.preview(null); return 1;`).catch(() => {});
      } finally { await P.close(); }
    }
  } finally { await G.close(); }
  return { results: {}, cam: out };
}
