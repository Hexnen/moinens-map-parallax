// Harness suite "tiltshift-lane": the tilt-shift live on a lane, GM "claude" + player "Test Gracz 1" (at most these two
// pages). Steps (--only, comma list, default all):
//   cold    the first switch-on of the page (programs linked in the background): long tasks, frame gaps
//   clips   one webm per preset + a hand-over clip (GM, DPR 1), copied to dev/shots/tiltshift/ (gitignored) with a frame strip each
//   cost    GPU ms (timer query) of the passes and of the frame, per preset x zoom at DPR 2, full and light quality, and the frame off
//   leak    counters before / after preset switches, on / off and scene switches
//   player  the GM's world / scene choices and the players' "off for me" seen on the player's page; GM + player screenshots
//   config  the scene configuration's fieldset: live preview, closed without saving = back
//   attrib  CPU profile (CDP Profiler) around the first switch-on, preset switches and the switch-off: each long task's samples by
//           function (self) and the module frames on its stacks; run it FIRST on a fresh page (cold programs)
//   coexist clips live-<layer>.webm with the tilt-shift over the other layers (parallax motion, moinen-maps weather / destruction,
//           Foundry lights day / night, Foundry fog weather, the edge glow, LETR words, pixel-vfx) + stills <layer>-off/on.png
//   motion  real-time frame intervals per preset (cursor moving, a token walking, the switcher running)
// Env: TS_HOME (scene, default "The Warehouse"), TS_OTHER (scene to switch to; default the first other scene; "none": no scene switch
//   in the leak step), TS_CYCLES (leak cycles, 2), TS_MS (clip ms, 7000).
//   node dev-shared/harness/run.mjs ../../../modules/moinens-map-parallax/dev/tiltshift-lane --port 30020 --agent <holder> --angle
// Changes the lane world (settings, the scene's flag, the active scene; tokens it makes are deleted): restore the lane afterwards.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Page, newContext, sleep } from "../../../dev-shared/harness/lib/cdp.mjs";

const MPX = "moinens-map-parallax";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, "shots", "tiltshift");
export const scenarios = ["attrib", "cold", "clips", "coexist", "motion", "cost", "leak", "player", "config"];
const T = `const T = await import("/modules/${MPX}/dev/tiltshift-rec.mjs?v=" + (window.__tsv ??= Date.now()));`;

export async function run({ b, opts, log }) {
  const port = opts.lanePort ?? 30020, only = (opts.only ?? scenarios.join(",")).split(",");
  const HOME = process.env.TS_HOME ?? "The Warehouse", MS = Number(process.env.TS_MS ?? 7000);
  const laneData = `C:/Users/santa/AppData/Local/FoundryVTT-${port - 30000}/Data`;
  fs.mkdirSync(SHOTS, { recursive: true });
  const out = {};

  const probe = new Page(b, undefined, "probe"); await probe.open(`http://127.0.0.61:${port}/join`);
  let users = [];
  for (let i = 0; i < 40 && !users.length; i++) { await sleep(500); users = await probe.ev("return [...document.querySelectorAll('select[name=userid] option')].map((o) => [o.value, o.textContent.trim()])").catch(() => []); }
  await probe.close();
  const uid = (n) => users.find(([, x]) => x === n)?.[0];
  if (!uid("claude")) throw new Error("no GM claude");

  const G = new Page(b, await newContext(b), "gm"); await G.open();
  await G.join(`http://127.0.0.61:${port}`, uid("claude"));
  await G.s("Page.bringToFront").catch(() => {});
  const gev = (src, ms) => G.ev(`${T}\n${src}`, ms);
  const view = async (P, name) => P.ev(`const s = game.scenes.getName(${JSON.stringify(name)}); if (!s) throw new Error("no scene ${name}"); await s.view();
    for (let i = 0; i < 400 && !(canvas.ready && canvas.scene?.id === s.id); i++) await new Promise((r) => setTimeout(r, 50)); return canvas.scene?.name;`, 60000);
  const mpxLive = (P) => P.ev(`const M = game.modules.get("${MPX}").api; for (let i = 0; i < 1200; i++) { const s = M.status(); if (s.phase === "live" && s.fade >= 1 || /^off|error|noDepth/.test(s.status)) break; await new Promise((r) => setTimeout(r, 50)); }
    const s = M.status(); return { status: s.status, phase: s.phase, decision: s.decision && { parallax: s.decision.parallax, light: s.decision.light, depthOnly: !!s.decision.depthOnly } };`, 90000);
  await view(G, HOME);
  log(`gm on ${HOME}: ${JSON.stringify(await mpxLive(G))}`);
  // the world's and the scene's values now (put back at the end)
  const saved = await G.ev(`return { world: game.settings.get("${MPX}", "tiltShift"), strength: game.settings.get("${MPX}", "tiltShiftStrength"), optOut: game.settings.get("${MPX}", "tiltShiftOptOut"),
    flag: canvas.scene.flags?.["${MPX}"]?.tiltShift ?? null, active: game.scenes.active?.name ?? null, quality: game.settings.get("${MPX}", "quality") };`);
  log(`saved ${JSON.stringify(saved)}`);
  // TS_ENABLE=<module id>: switch that module on in the lane world (the next run's pages load it; lane-prep down restores the world)
  if (process.env.TS_ENABLE) {
    log(`enable ${process.env.TS_ENABLE}: ${await G.ev(`const c = foundry.utils.deepClone(game.settings.get("core", "moduleConfiguration")); c[${JSON.stringify(process.env.TS_ENABLE)}] = true; await game.settings.set("core", "moduleConfiguration", c); return "ok";`)}`);
    await G.close(); return { results: {}, tilt: out };
  }
  const restore = async () => {
    await G.ev(`await game.settings.set("${MPX}", "tiltShiftStrength", ${JSON.stringify(saved.strength)}); await game.settings.set("${MPX}", "tiltShift", ${JSON.stringify(saved.world)}); await game.settings.set("${MPX}", "tiltShiftOptOut", ${saved.optOut});
      const s = game.scenes.getName(${JSON.stringify(HOME)}); ${saved.flag === null ? `await s.update({ "flags.${MPX}.-=tiltShift": null });` : `await s.setFlag("${MPX}", "tiltShift", ${JSON.stringify(saved.flag)});`}
      await game.settings.set("${MPX}", "quality", ${JSON.stringify(saved.quality)}); game.modules.get("${MPX}").api.tiltShift.preview(null);
      ${saved.active ? `if (game.scenes.active?.name !== ${JSON.stringify(saved.active)}) await game.scenes.getName(${JSON.stringify(saved.active)})?.activate();` : ""} return 1;`).catch((e) => log(`restore failed ${e.message}`));
  };

  // a kept recording (rec keep: true) pulled from page P into dev/shots/tiltshift/<file>, with a frame strip
  const pull = async (P, file, ms = MS) => {
    const n = await P.ev(`return window.__recBlob?.length ?? 0`);
    const bufs = [];
    for (let i = 0; i < n; i += 2 << 20) bufs.push(Buffer.from(await P.ev(`${T}\nreturn T.recChunk(${i});`), "base64"));
    await P.ev(`window.__recBlob = null; return 1;`);
    const dst = path.join(SHOTS, file);
    fs.writeFileSync(dst, Buffer.concat(bufs));
    spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", dst, "-vf", "fps=8/" + (ms / 1000) + ",scale=640:-1,tile=4x2", "-frames:v", "1", dst.replace(/\.webm$/, "-strip.jpg")]);
    return n;
  };
  // one stepped clip on page P: `pathSrc` (page-side source of a rec path; c = scene rect, W / H = screen, E = smoothstep), `pre` page
  // code run first; -> the recording's numbers
  const liveClip = async (P, name, pathSrc, { ms = MS, pre = "" } = {}) => {
    const r = await P.ev(`${T}\n${pre}\nconst c = canvas.dimensions.sceneRect, W = canvas.app.renderer.screen.width, H = canvas.app.renderer.screen.height;
      const E = (t) => t * t * (3 - 2 * t); const g = canvas.grid.size; const path = ${pathSrc};
      const lt = T.longTasks(); const pa = (t) => { const p = path(t), at = p.at; p.at = (tt) => { at?.(tt); window.__tsAt?.(tt); }; return p; };
      const res = await T.rec("x.webm", { ms: ${ms}, path: T.withCursor(pa), keep: true }); res.longTasks = lt.stop();
      const s = game.modules.get("${MPX}").api.tiltShift.status(); res.status = { preset: s.preset, sigma: Math.round(s.sigma * 10) / 10, focus: s.focus, depth: s.depth }; return res;`, 300000);
    const bytes = await pull(P, `live-${name}.webm`, ms);
    log(`live ${name}: ${JSON.stringify({ bytes, frames: r.frames, longestStepMs: r.longestStepMs, longTasks: r.longTasks, status: r.status })}`);
    (out.live ??= {})[name] = { bytes, longestStepMs: r.longestStepMs, longTasks: r.longTasks, status: r.status };
    return r;
  };
  // the same still with the tilt-shift off and on (camera fixed): <name>-off.png / <name>-on.png
  const abStill = async (P, name, id) => {
    await P.ev(`${T}\nawait T.preset("off"); await new Promise((r) => setTimeout(r, 600)); return 1;`);
    await P.shot(path.join(SHOTS, `${name}-off.png`));
    await P.ev(`${T}\nawait T.preset(${JSON.stringify(id)}); await new Promise((r) => setTimeout(r, 600)); return 1;`);
    await P.shot(path.join(SHOTS, `${name}-on.png`));
  };
  // a CPU profile's samples inside each long task: self time by function, and the module's own frames on those stacks (inclusive)
  const attribute = (profile, mark, tasks) => {
    const byId = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map();
    for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const ts = []; let t = profile.startTime;
    for (let i = 0; i < profile.samples.length; i++) { t += profile.timeDeltas[i]; ts.push(t); }
    const label = (n) => `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.replace(/^.*\/(modules|scripts|common|client)\//, "$1/")}:${n.callFrame.lineNumber + 1}`;
    const mi = profile.samples.findIndex((id) => { for (let k = id; k !== undefined; k = parent.get(k)) if (/ProfileMark|profileMark/.test(byId.get(k)?.callFrame.functionName ?? "")) return true; return false; });
    if (mi < 0) return { error: "no mark sample" };
    const base = ts[mi] / 1000 - mark;   // profile ms - performance.now ms
    return tasks.map((lt) => {
      const a = lt.start + base, b = a + lt.ms, self = new Map(), ours = new Map(), mods = new Map(), stacks = new Map();
      let n = 0;
      for (let i = 0; i < ts.length; i++) {
        const tm = ts[i] / 1000; if (tm < a || tm > b) continue;
        const dt = (profile.timeDeltas[i + 1] ?? profile.timeDeltas[i]) / 1000; n += dt;
        const leaf = byId.get(profile.samples[i]); self.set(label(leaf), (self.get(label(leaf)) ?? 0) + dt);
        // (who: every module / system / core on the stack, inclusive; and the leaf's first JS callers)
        const seenM = new Set(), js = [];
        for (let k = profile.samples[i]; k !== undefined; k = parent.get(k)) {
          const u = byId.get(k).callFrame.url; if (!u) continue;
          const m = u.match(/\/(modules|systems)\/([^/]+)\//)?.[2] ?? (/pixi/.test(u) ? "pixi" : "core");
          if (!seenM.has(m)) { seenM.add(m); mods.set(m, (mods.get(m) ?? 0) + dt); }
          if (js.length < 5) js.push(label(byId.get(k)));
        }
        const sk = `${label(leaf)} <- ${js.join(" <- ")}`; stacks.set(sk, (stacks.get(sk) ?? 0) + dt);
        const seen = new Set();
        for (let k = profile.samples[i]; k !== undefined; k = parent.get(k)) {
          const nd = byId.get(k); if (!/moinens-map-parallax|glwarm/.test(nd.callFrame.url)) continue;
          const l = label(nd); if (seen.has(l)) continue; seen.add(l); ours.set(l, (ours.get(l) ?? 0) + dt);
        }
      }
      const top = (m, k) => [...m].sort((x, y) => y[1] - x[1]).slice(0, k).map(([l, v]) => `${Math.round(v)}ms ${l}`);
      return { ...lt, sampledMs: Math.round(n), who: top(mods, 6), self: top(self, 6), stacks: top(stacks, 4), module: top(ours, 6) };
    });
  };
  const profiled = async (label, src) => {
    await G.s("Profiler.start");
    const mark = await gev(`window.__tsLtA = T.longTasksAt(); return T.profileMark();`);
    await gev(src, 120000);
    await sleep(800);
    const tasks = await gev(`return window.__tsLtA.stop();`);
    const { profile } = await G.s("Profiler.stop");
    const r = { tasks: tasks.length ? attribute(profile, mark, tasks) : [] };
    log(`attrib ${label}: ${JSON.stringify(r, null, 1)}`);
    (out.attrib ??= {})[label] = r;
  };

  try {
    // ---------------------------------------------------------------- attrib: who makes the long tasks (CPU profile)
    if (only.includes("attrib")) {
      // (the page settles first: after a login other modules' intros and warm-ups run for a while; until 4 s without a long task)
      log(`settle ${JSON.stringify(await G.ev(`const t0 = performance.now(); let last = performance.now(); const po = new PerformanceObserver((l) => { last = performance.now(); }); po.observe({ type: "longtask" });
        while (performance.now() - last < 4000 && performance.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 200)); po.disconnect(); return Math.round(performance.now() - t0);`, 70000))} ms`);
      // TS_PXOFF=1: this client's parallax off ("off for me"): the tilt-shift alone asks for the depth (a depth-only view load)
      if (process.env.TS_PXOFF) { await G.ev(`await game.settings.set("${MPX}", "clientOff", true); await game.settings.set("${MPX}", "lightOff", true); return 1;`); await sleep(1500); log(`pxoff ${JSON.stringify(await mpxLive(G))}`); }
      if (process.env.TS_DPR) log(`dpr ${JSON.stringify(await gev(`return T.setDPR(${Number(process.env.TS_DPR)});`))}`);
      await G.s("Profiler.enable"); await G.s("Profiler.setSamplingInterval", { interval: 250 });
      await profiled("attach-cold", `await T.preset("miniature", 15000); return 1;`);
      log(`after attach: ${JSON.stringify(await G.ev(`const s = game.modules.get("${MPX}").api.tiltShift.status(), m = game.modules.get("${MPX}").api.status(); return { linked: s.linked, linkMs: Math.round(s.stats.linkMs ?? -1), depth: s.depth, view: m.status, depthOnly: !!m.decision?.depthOnly };`))}`);
      for (const id of ["cursor", "token", "cinematic", "gentle"]) await profiled(`switch-${id}`, `await T.preset(${JSON.stringify(id)}); return 1;`);
      await profiled("detach", `await T.preset("off"); return 1;`);
      await profiled("attach-warm", `await T.preset("miniature"); return 1;`);
      await profiled("detach-2", `await T.preset("off"); return 1;`);
      await profiled("cycles", `for (let i = 0; i < ${Number(process.env.TS_PCYC ?? 3)}; i++) { for (const id of ["miniature", "cursor", "token", "cinematic", "gentle"]) await T.preset(id); await T.preset("off"); await T.preset("miniature"); await T.preset("off"); } return 1;`);
      await G.s("Profiler.disable");
      if (process.env.TS_PXOFF) await G.ev(`await game.settings.set("${MPX}", "clientOff", false); await game.settings.set("${MPX}", "lightOff", false); return 1;`);
    }

    // ---------------------------------------------------------------- cold: the first switch-on
    if (only.includes("cold")) {
      const r = await gev(`const lt = T.longTasks(); const gaps = []; let last = 0, run = true;
        const loop = (t) => { if (last && t - last > 50) gaps.push(Math.round(t - last)); last = t; if (run) requestAnimationFrame(loop); }; requestAnimationFrame(loop);
        const t0 = performance.now(); const s = await T.preset("miniature", 15000); const ms = performance.now() - t0;
        await new Promise((r) => setTimeout(r, 1500)); run = false;
        return { ms: Math.round(ms), linkMs: Math.round(s.stats.linkMs ?? -1), attached: s.attached, longTasks: lt.stop(), gaps };`, 60000);
      out.cold = r; log(`cold ${JSON.stringify(r)}`);
      const sw = await gev(`const lt = T.longTasks(); const gaps = []; let last = 0, run = true;
        const loop = (t) => { if (last && t - last > 50) gaps.push(Math.round(t - last)); last = t; if (run) requestAnimationFrame(loop); }; requestAnimationFrame(loop);
        for (const id of [...game.modules.get("${MPX}").api.tiltShift.presets, "off", "gentle", "off"]) await T.preset(id);
        run = false; return { longTasks: lt.stop(), gaps };`, 90000);
      out.switches = sw; log(`switches ${JSON.stringify(sw)}`);
    }

    // ---------------------------------------------------------------- clips
    if (only.includes("clips")) {
      await gev(`await T.setDPR(1); if (game.paused) game.togglePause(false, { broadcast: true }); return 1;`);
      // two tokens for the token preset (made here when the scene has fewer than two; deleted after)
      const tk = await G.ev(`const have = canvas.tokens.placeables.filter((t) => t.visible); if (have.length >= 2) return { made: [], ids: have.slice(0, 2).map((t) => t.id) };
        const a = game.actors.contents[0]; if (!a) return { made: [], ids: [] }; const r = canvas.dimensions.sceneRect, g = canvas.grid.size;
        const td = [0.35, 0.65].map((f) => ({ ...a.prototypeToken.toObject(), actorId: a.id, x: Math.round((r.x + r.width * f) / g) * g, y: Math.round((r.y + r.height * (1 - f)) / g) * g }));
        const made = await canvas.scene.createEmbeddedDocuments("Token", td); await new Promise((res) => setTimeout(res, 1500)); return { made: made.map((d) => d.id), ids: made.map((d) => d.id) };`);
      log(`tokens ${JSON.stringify(tk)}`);
      const clip = async (name, id, pathSrc) => {
        if (id) await gev(`await T.preset(${JSON.stringify(id)}); return 1;`);
        const r = await gev(`const c = canvas.dimensions.sceneRect, W = canvas.app.renderer.screen.width, H = canvas.app.renderer.screen.height;
          const E = (t) => t * t * (3 - 2 * t); const ids = ${JSON.stringify(tk.ids)};
          const path = ${pathSrc};
          const lt = T.longTasks(); const res = await T.rec(${JSON.stringify(`ts-${name}.webm`)}, { ms: ${MS}, path: T.withCursor(path) }); res.longTasks = lt.stop(); res.status = game.modules.get("${MPX}").api.tiltShift.status(); return res;`, 180000);
        const src = path.join(laneData, "mm-rec", `ts-${name}.webm`), dst = path.join(SHOTS, `live-preset-${name}.webm`);
        try { fs.copyFileSync(src, dst); fs.rmSync(src, { force: true }); } catch (e) { log(`copy ${name}: ${e.message}`); }
        // a frame strip (8 frames) to look at
        spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", dst, "-vf", "fps=8/" + (MS / 1000) + ",scale=640:-1,tile=4x2", "-frames:v", "1", path.join(SHOTS, `live-preset-${name}-strip.jpg`)]);
        log(`clip ${name}: ${JSON.stringify({ bytes: r.bytes, frames: r.frames, longestStepMs: r.longestStepMs, longTasks: r.longTasks, sigma: r.status?.sigma, focus: r.status?.focus })}`);
        (out.clips ??= {})[name] = { bytes: r.bytes, longestStepMs: r.longestStepMs, longTasks: r.longTasks };
      };
      const pan = `(t) => { const e = E(t); return { x: c.x + c.width * (0.3 + 0.4 * e), y: c.y + c.height * (0.55 - 0.1 * e), scale: 0.9 + 0.25 * Math.sin(Math.PI * t), lx: W * 0.5, ly: H * 0.5 }; }`;
      await clip("miniature", "miniature", pan);
      await clip("gentle", "gentle", pan);
      await clip("cinematic", "cinematic", pan);
      await clip("cursor", "cursor", `(t) => ({ x: c.x + c.width * (0.45 + 0.1 * t), y: c.y + c.height * 0.5, scale: 1, lx: W * (0.3 + 0.4 * t), ly: H * (0.5 + 0.38 * Math.sin(Math.PI * 2 * t)) })`);
      await clip("token", "token", `(t) => ({ x: c.x + c.width * (0.4 + 0.2 * E(t)), y: c.y + c.height * (0.6 - 0.2 * E(t)), scale: 0.85, lx: W * 0.5, ly: H * 0.5,
        at: (tt) => { const want = tt < 0.5 ? ids[0] : ids[1]; const tok = canvas.tokens.get(want); if (tok && !tok.controlled) tok.control({ releaseOthers: true });
          const k = Math.floor(tt * 6); if (tok && k !== window.__tsWalk && k % 3 === 1) { window.__tsWalk = k; tok.document.update({ x: tok.document.x + 3 * canvas.grid.size * (k > 2 ? -1 : 1), y: tok.document.y - canvas.grid.size }); } } })`);
      await clip("handover", "miniature", `(t) => ({ x: c.x + c.width * 0.5, y: c.y + c.height * 0.5, scale: 1, lx: W * 0.5, ly: H * 0.5,
        at: (tt) => { const A = game.modules.get("${MPX}").api.tiltShift; const want = tt < 0.25 ? "miniature" : tt < 0.5 ? "cinematic" : tt < 0.75 ? "token" : "off";
          if (window.__tsWant !== want) { window.__tsWant = want; A.preview(want); } } })`);
      await G.ev(`window.__tsWant = null; window.__tsWalk = null; canvas.tokens.releaseAll(); const made = ${JSON.stringify(tk.made)}; if (made.length) await canvas.scene.deleteEmbeddedDocuments("Token", made); return 1;`);
      await gev(`await T.preset("off"); return 1;`);
    }

    // ---------------------------------------------------------------- js: ad-hoc page code (TS_JS, T in scope) on the GM page; TS_SHOT=<file>: a screenshot after
    if (only.includes("js")) {
      log(`js ${JSON.stringify(await gev(process.env.TS_JS ?? "return 1;", 180000), null, 1)}`);
      if (process.env.TS_SHOT) await G.shot(path.join(SHOTS, process.env.TS_SHOT));
    }

    // ---------------------------------------------------------------- tree: what each group holds, with rain + clouds + a crater on
    if (only.includes("tree")) {
      const ids = [];
      await G.ev(`await game.modules.get("moinen-maps").api.weather.set("storm", { level: 3 }); await new Promise((r) => setTimeout(r, 3000)); return 1;`).catch((e) => log(`storm ${e.message}`));
      await G.ev(`await game.modules.get("moinen-maps").api.weather.clouds?.({ on: true }); return 1;`).catch(() => {});
      ids.push(await G.ev(`const c = canvas.dimensions.sceneRect; const r = await game.modules.get("moinen-maps").api.presets.fire("landing", { a: [c.x + c.width / 2, c.y + c.height / 2] }); await new Promise((res) => setTimeout(res, 1500)); return r?.id ?? r;`).catch(() => null));
      log(`tree ${JSON.stringify(await gev(`return { tree: T.tree(), eg: game.modules.get("moinens-map-edge-glow")?.active, mc: game.settings.get("core", "moduleConfiguration")["moinens-map-edge-glow"] };`), null, 1)}`);
      await G.ev(`for (const id of ${JSON.stringify(ids)}) if (id) await game.modules.get("moinen-maps").api.presets.undo(id); await game.modules.get("moinen-maps").api.weather.set("clear", { level: 3 }); return 1;`).catch(() => {});
    }

    // ---------------------------------------------------------------- coexist: the tilt-shift over the other layers
    if (only.includes("coexist")) {
      await gev(`await T.setDPR(1); return 1;`);
      const env = await G.ev(`const mm = game.modules.get("moinen-maps"), eg = game.modules.get("moinens-map-edge-glow"), pv = game.modules.get("moinen-pixel-vfx");
        const s = game.modules.get("${MPX}").api.status();
        return { mm: !!mm?.active, weatherApi: mm?.api?.weather ? Object.keys(mm.api.weather) : null, presetsApi: !!mm?.api?.presets?.fire,
          edgeGlow: !!eg?.active, pvfx: !!pv?.active && !!pv.api?.play, letters: !!globalThis.MoinenLetters, darkness: canvas.scene.environment?.darknessLevel,
          coreWeather: canvas.scene.weather, mpx: { status: s.status, decision: s.decision && { parallax: s.decision.parallax, light: s.decision.light } },
          lights: canvas.lighting.placeables.length, tokens: canvas.tokens.placeables.length, mmWeather: canvas.scene.getFlag("moinen-maps", "weather") ? Object.keys(canvas.scene.getFlag("moinen-maps", "weather")) : null };`);
      log(`coexist env ${JSON.stringify(env)}`);
      const saved2 = await G.ev(`return { dark: canvas.scene.environment?.darknessLevel ?? 0, weather: canvas.scene.weather ?? "", mmw: foundry.utils.deepClone(canvas.scene.getFlag("moinen-maps", "weather") ?? null) };`);
      const fired = [];
      // two Foundry lights (one coloured) and a token near the middle, removed at the end
      const made2 = await G.ev(`const r = canvas.dimensions.sceneRect, g = canvas.grid.size;
        const L = await canvas.scene.createEmbeddedDocuments("AmbientLight", [
          { x: r.x + r.width * 0.42, y: r.y + r.height * 0.42, config: { dim: 8, bright: 3, color: "#ff9040", alpha: 0.6 } },
          { x: r.x + r.width * 0.62, y: r.y + r.height * 0.6, config: { dim: 6, bright: 2 } }]);
        const a = game.actors.contents[0];
        const T2 = a ? await canvas.scene.createEmbeddedDocuments("Token", [{ ...a.prototypeToken.toObject(), actorId: a.id, x: Math.round((r.x + r.width * 0.5) / g) * g, y: Math.round((r.y + r.height * 0.5) / g) * g }]) : [];
        await new Promise((res) => setTimeout(res, 1500)); return { lights: L.map((d) => d.id), tokens: T2.map((d) => d.id) };`);
      log(`coexist made ${JSON.stringify(made2)}`);
      const pan = `(t) => { const e = E(t); return { x: c.x + c.width * (0.3 + 0.4 * e), y: c.y + c.height * (0.6 - 0.2 * e), scale: 0.75 + 0.35 * Math.sin(Math.PI * t), lx: W * (0.5 + 0.3 * Math.cos(t * 6.3)), ly: H * (0.5 + 0.25 * Math.sin(t * 6.3)) }; }`;
      const still = `(t) => ({ x: c.x + c.width * 0.5, y: c.y + c.height * 0.5, scale: 1, lx: W * (0.5 + 0.3 * Math.cos(t * 6.3)), ly: H * (0.5 + 0.25 * Math.sin(t * 6.3)) })`;
      const centre = (z = 1) => G.ev(`const c = canvas.dimensions.sceneRect; canvas.pan({ x: c.x + c.width / 2, y: c.y + c.height / 2, scale: ${z} }); await new Promise((r) => setTimeout(r, 800)); return 1;`);
      const layersNow = async (label) => { const l = await gev(`return T.layers();`); log(`layers ${label}: ${JSON.stringify(l.filter((r) => r.visible))}`); (out.layers ??= {})[label] = l; };
      try {
        await layersNow("plain");
        // parallax camera motion
        await gev(`await T.preset("miniature"); return 1;`);
        await liveClip(G, "parallax", pan);
        await centre(); await abStill(G, "parallax", "miniature");
        // moinen-maps weather
        if (env.weatherApi) {
          await G.ev(`await game.modules.get("moinen-maps").api.weather.set("rain", { level: 3 }); await new Promise((r) => setTimeout(r, 4000)); return 1;`).catch((e) => log(`rain: ${e.message}`));
          await gev(`await T.preset("cursor"); return 1;`);
          await layersNow("rain");
          await liveClip(G, "weather-rain", pan);
          await centre(); await abStill(G, "weather-rain", "cursor");
          await G.ev(`await game.modules.get("moinen-maps").api.weather.set("clouds", { level: 3 }); await new Promise((r) => setTimeout(r, 5000)); return 1;`).catch((e) => log(`clouds: ${e.message}`));
          await gev(`await T.preset("miniature"); return 1;`);
          await layersNow("clouds");
          await liveClip(G, "weather-clouds", pan);
          await centre(); await abStill(G, "weather-clouds", "miniature");
          await G.ev(`await game.modules.get("moinen-maps").api.weather.set("clear", { level: 3 }); return 1;`).catch(() => {});
        }
        // Foundry's own fog weather
        await G.ev(`await canvas.scene.update({ weather: "fog" }); await new Promise((r) => setTimeout(r, 2500)); return 1;`).catch((e) => log(`fog: ${e.message}`));
        await gev(`await T.preset("gentle"); return 1;`);
        await layersNow("corefog");
        await liveClip(G, "weather-corefog", pan);
        await centre(); await abStill(G, "weather-corefog", "gentle");
        await G.ev(`await canvas.scene.update({ weather: ${JSON.stringify(saved2.weather)} }); return 1;`).catch(() => {});
        // moinen-maps destruction: a crater, then an explosion, while the camera is still
        if (env.presetsApi) {
          await gev(`await T.preset("miniature"); return 1;`);
          await liveClip(G, "destruction", still, { ms: 9000, pre: `window.__tsFired = []; const mmp = game.modules.get("moinen-maps").api.presets; const cc = canvas.dimensions.sceneRect;
            window.__tsAt = (tt) => { const a = [cc.x + cc.width * 0.45, cc.y + cc.height * 0.5], b = [cc.x + cc.width * 0.58, cc.y + cc.height * 0.42];
              if (tt > 0.08 && !window.__tsF1) { window.__tsF1 = 1; mmp.fire("landing", { a }).then((r) => window.__tsFired.push(r?.id ?? r)).catch((e) => console.warn(e)); }
              if (tt > 0.45 && !window.__tsF2) { window.__tsF2 = 1; mmp.fire("grenade", { a: b }).then((r) => window.__tsFired.push(r?.id ?? r)).catch((e) => mmp.fire("rocket", { a: b }).then((r) => window.__tsFired.push(r?.id ?? r))); } };`
            .replace(/\n\s+/g, " ") }).catch((e) => log(`destruction clip: ${e.message}`));
          await layersNow("destruction");
          await centre(); await abStill(G, "destruction", "miniature");
          fired.push(...await G.ev(`const f = window.__tsFired ?? []; window.__tsF1 = window.__tsF2 = 0; window.__tsAt = null; return f;`));
        }
        // Foundry lights and the cursor light: night, then day
        await G.ev(`await canvas.scene.update({ "environment.darknessLevel": 0.9 }); await new Promise((r) => setTimeout(r, 2500)); return 1;`);
        await gev(`await T.preset("cursor"); return 1;`);
        await liveClip(G, "lights-night", pan);
        await centre(); await abStill(G, "lights-night", "cursor");
        await G.ev(`await canvas.scene.update({ "environment.darknessLevel": 0 }); await new Promise((r) => setTimeout(r, 2500)); return 1;`);
        await liveClip(G, "lights-day", pan);
        // the edge glow: zoomed out so the padding shows
        if (env.edgeGlow) {
          await gev(`await T.preset("cinematic"); return 1;`);
          await liveClip(G, "edgeglow", `(t) => ({ x: c.x + c.width * (0.4 + 0.2 * E(t)), y: c.y + c.height * 0.5, scale: 0.3 + 0.15 * Math.sin(Math.PI * t), lx: W * 0.5, ly: H * 0.5 })`);
          await centre(0.35); await abStill(G, "edgeglow", "cinematic");
        }
        // effects outside the primary group: LETR words and a pixel-vfx effect
        if (env.letters || env.pvfx) {
          await gev(`await T.preset("token"); return 1;`);
          await liveClip(G, "fx", still, { ms: 7000, pre: `const L = globalThis.MoinenLetters ? await MoinenLetters.engine() : null; const pv = game.modules.get("moinen-pixel-vfx");
            const pvOk = !!(pv?.active && pv.api?.play); const tok = canvas.tokens.placeables.find((t) => t.visible); if (tok) tok.control({ releaseOthers: true });
            const lib = pvOk ? pv.api.library : []; const pre = lib.find((x) => /explo|burst|blast/.test(x)) ?? lib.find((x) => /hit|spark/.test(x)) ?? lib[0] ?? null; window.__tsPvfx = pre;
            window.__tsAt = (tt) => { const cc = canvas.dimensions.sceneRect;
              if (tt > 0.05 && !window.__tsW1 && L) { window.__tsW1 = 1; L.play("KA-BUM!", { mood: "boom", space: "world", at: { x: cc.x + cc.width * 0.55, y: cc.y + cc.height * 0.45 }, seed: "ts1" }); }
              if (tt > 0.2 && !window.__tsW2 && pvOk && tok && pre) { window.__tsW2 = 1; try { Promise.resolve(pv.api.play(pre, { source: tok, target: tok, scale: 2 })).catch((e) => console.warn(e)); } catch (e) { console.warn(e); } } };`
            .replace(/\n\s+/g, " ") }).catch((e) => log(`fx clip: ${e.message}`));
          log(`fx pvfx preset ${await G.ev(`const p = window.__tsPvfx; window.__tsW1 = window.__tsW2 = 0; window.__tsAt = null; return p ?? null;`)}`);
        }
      } finally {
        await G.ev(`${T}
const mmp = game.modules.get("moinen-maps")?.api?.presets; for (const id of ${JSON.stringify(fired)}) { try { if (id) await mmp.undo(id); } catch {} }
          await canvas.scene.update({ "environment.darknessLevel": ${saved2.dark}, weather: ${JSON.stringify(saved2.weather)} });
          await canvas.scene.deleteEmbeddedDocuments("AmbientLight", ${JSON.stringify(made2.lights)}); await canvas.scene.deleteEmbeddedDocuments("Token", ${JSON.stringify(made2.tokens)});
          ${saved2.mmw ? `await canvas.scene.setFlag("moinen-maps", "weather", ${JSON.stringify(saved2.mmw)});` : ""} await T.preset("off"); return 1;`).catch((e) => log(`coexist restore: ${e.message}`));
      }
    }

    // ---------------------------------------------------------------- motion: real-time frame intervals per preset
    if (only.includes("motion")) {
      await gev(`await T.setDPR(1); return 1;`);
      const rows = {};
      for (const id of ["miniature", "gentle", "cursor", "token", "cinematic", "off"]) {
        rows[id] = await gev(`await T.preset(${JSON.stringify(id)}); const tok = canvas.tokens.placeables.find((t) => t.visible && t.isOwner); if (tok) tok.control({ releaseOthers: true });
          const W = canvas.app.renderer.screen.width, H = canvas.app.renderer.screen.height, g = canvas.grid.size; let moved = 0;
          return T.realtime({ ms: 4000, each: (t) => { T.cursorAt(W * (0.2 + 0.6 * t), H * (0.5 + 0.3 * Math.sin(t * 9)));
            if (tok && t > 0.1 && !moved) { moved = 1; tok.document.update({ x: tok.document.x + 4 * g }); } if (tok && t > 0.55 && moved === 1) { moved = 2; tok.document.update({ x: tok.document.x - 4 * g }); } } });`, 60000);
        log(`motion ${id}: ${JSON.stringify(rows[id])}`);
      }
      rows.switcher = await gev(`const ids = [...game.modules.get("${MPX}").api.tiltShift.presets, "off"]; let k = -1;
        return T.realtime({ ms: 9000, each: (t) => { const j = Math.min(ids.length - 1, Math.floor(t * ids.length)); if (j !== k) { k = j; game.modules.get("${MPX}").api.tiltShift.preview(ids[j]); } } });`, 60000);
      log(`motion switcher: ${JSON.stringify(rows.switcher)}`);
      await gev(`await T.preset("off"); return 1;`);
      out.motion = rows;
    }

    // ---------------------------------------------------------------- cost
    if (only.includes("cost")) {
      await gev(`await T.setDPR(2); return 1;`);
      const rows = [];
      for (const q of ["full", "light"]) {
        await G.ev(`await game.settings.set("${MPX}", "quality", "${q}"); return 1;`); await sleep(500); await mpxLive(G);
        for (const z of [0.5, 1, 2]) {
          const base = await gev(`const c = canvas.dimensions.sceneRect; canvas.pan({ x: c.x + c.width / 2, y: c.y + c.height / 2, scale: ${z} }); await T.preset("off");
            const r = await T.cost({ n: 60, warm: 15 }); return r;`, 120000).catch((e) => ({ error: e.message }));
          for (const id of ["miniature", "gentle", "cursor", "token", "cinematic"]) {
            const r = await gev(`await T.preset(${JSON.stringify(id)}); const W = canvas.app.renderer.screen.width, H = canvas.app.renderer.screen.height;
              return T.cost({ n: 60, warm: 15, at: { x: W * 0.5, y: H * 0.4 } });`, 120000).catch((e) => ({ error: e.message }));
            const row = { quality: q, zoom: z, preset: id, pass: r.pass, frame: r.frame, frameOff: base.frame, dpr: r.dpr, err: r.error };
            rows.push(row); log(`cost ${JSON.stringify(row)}`);
          }
        }
      }
      await gev(`await T.preset("off"); await T.setDPR(1); return 1;`);
      await G.ev(`await game.settings.set("${MPX}", "quality", ${JSON.stringify(saved.quality)}); return 1;`); await sleep(500); await mpxLive(G);
      out.cost = rows;
    }

    // ---------------------------------------------------------------- leak
    if (only.includes("leak")) {
      const other = process.env.TS_OTHER === "none" ? null : process.env.TS_OTHER ?? await G.ev(`return game.scenes.find((s) => s.name !== ${JSON.stringify(HOME)})?.name ?? null`);
      await gev(`await T.preset("miniature"); await T.preset("off"); return 1;`);
      await sleep(1500);
      const before = await gev(`return T.counts();`);
      const lt = await gev(`window.__tsLt = T.longTasks(); return 1;`);
      const cycles = Number(process.env.TS_CYCLES ?? 2), mid = [];
      for (let i = 0; i < cycles; i++) {
        await gev(`for (const id of ["miniature", "cursor", "token", "cinematic", "gentle"]) await T.preset(id); return 1;`, 60000);
        if (other) { await view(G, other); await sleep(1500); await view(G, HOME); await mpxLive(G); await gev(`await T.preset("cinematic"); return 1;`); }
        await gev(`await T.preset("off"); await T.preset("miniature"); await T.preset("off"); return 1;`);
        if (i % 5 === 4) { await sleep(800); const c = await gev(`const r = T.counts(); delete r.status; return r;`); mid.push(c); log(`leak cycle ${i + 1}: ${JSON.stringify(c)}`); }
      }
      await sleep(1500);
      const after = await gev(`const r = T.counts(); r.longTasks = window.__tsLt.stop(); return r;`);
      out.leak = { other, cycles, before, mid, after }; log(`leak before ${JSON.stringify(before)}\n     after  ${JSON.stringify(after)}`);
      void lt;
    }

    // ---------------------------------------------------------------- player
    if (only.includes("player")) {
      if (!uid("Test Gracz 1")) log("player: no Test Gracz 1");
      else {
        await G.ev(`await game.scenes.getName(${JSON.stringify(HOME)}).activate(); await game.settings.set("${MPX}", "tiltShiftStrength", "strong"); await game.settings.set("${MPX}", "tiltShift", "camera"); await game.settings.set("${MPX}", "tiltShiftOptOut", true);
          await canvas.scene.update({ "flags.${MPX}.-=tiltShift": null }); return 1;`);
        const P = new Page(b, await newContext(b), "player"); await P.open();
        await P.join(`http://127.0.0.62:${port}`, uid("Test Gracz 1"));
        for (let i = 0; i < 60 && (await P.ev(`return canvas.scene?.name ?? null`)) !== HOME; i++) await sleep(500);
        await mpxLive(P);
        const st = () => P.ev(`await new Promise((r) => setTimeout(r, 1200)); const s = game.modules.get("${MPX}").api.tiltShift.status(); return { preset: s.preset, why: s.why, attached: s.attached, depth: s.depth };`);
        const steps = {};
        steps.worldMiniature = await st();
        await P.s("Page.bringToFront").catch(() => {});
        await P.shot(path.join(SHOTS, "player-miniature.png"));
        await G.s("Page.bringToFront").catch(() => {});
        await G.ev(`canvas.pan({ x: canvas.dimensions.sceneRect.x + canvas.dimensions.sceneRect.width / 2, y: canvas.dimensions.sceneRect.y + canvas.dimensions.sceneRect.height / 2, scale: 1 }); await new Promise((r) => setTimeout(r, 1500)); return 1;`);
        await G.shot(path.join(SHOTS, "gm-miniature.png"));
        await P.ev(`await game.settings.set("${MPX}", "tiltShiftOff", true); return 1;`);
        steps.playerOff = await st();
        await G.ev(`await game.settings.set("${MPX}", "tiltShiftOptOut", false); return 1;`);
        steps.optOutForbidden = await st();
        await G.ev(`await canvas.scene.setFlag("${MPX}", "tiltShift", "off"); return 1;`);
        steps.sceneOff = await st();
        await G.ev(`await canvas.scene.setFlag("${MPX}", "tiltShift", "token"); return 1;`);
        steps.sceneToken = await st();
        await G.ev(`await game.settings.set("${MPX}", "tiltShiftOptOut", true); return 1;`);
        steps.optOutAllowedAgain = await st();
        await P.ev(`await game.settings.set("${MPX}", "tiltShiftOff", false); return 1;`);
        steps.playerOn = await st();
        // the token preset and the fog of war on the player's page: a token of the player's with vision, walking
        const pid = uid("Test Gracz 1");
        const setup = await G.ev(`const u = game.users.get(${JSON.stringify(pid)}); let a = u.character ?? game.actors.find((x) => x.testUserPermission(u, "OWNER")); let own = null;
          if (!a) { a = game.actors.contents[0]; own = { id: a.id, v: a.ownership[u.id] ?? null }; await a.update({ ["ownership." + u.id]: 3 }); }
          const sc = canvas.scene, keep = { tokenVision: sc.tokenVision, fog: foundry.utils.deepClone(sc.fog ?? {}), dark: sc.environment?.darknessLevel ?? 0, gl: !!sc.environment?.globalLight?.enabled, paused: game.paused };
          await sc.update({ tokenVision: true, "fog.exploration": true, "environment.darknessLevel": 1, "environment.globalLight.enabled": false });
          if (game.paused) game.togglePause(false, { broadcast: true });
          const r = sc.dimensions.sceneRect, g = sc.dimensions.size;
          const [d] = await sc.createEmbeddedDocuments("Token", [{ ...a.prototypeToken.toObject(), actorId: a.id, actorLink: false, x: Math.round((r.x + r.width * 0.4) / g) * g, y: Math.round((r.y + r.height * 0.5) / g) * g,
            sight: { enabled: true, range: 4 * sc.dimensions.distance }, light: { dim: 3 * sc.dimensions.distance, bright: 1.5 * sc.dimensions.distance } }]);
          return { actor: a.name, own, keep, token: d.id };`);
        log(`player setup ${JSON.stringify(setup)}`);
        try {
          await sleep(2000);
          steps.tokenOnPlayer = await P.ev(`const t = canvas.tokens.get(${JSON.stringify(setup.token)}); t?.control({ releaseOthers: true }); await new Promise((r) => setTimeout(r, 1500));
            const s = game.modules.get("${MPX}").api.tiltShift.status(); const sc = canvas.stage.worldTransform.apply(t.center);
            return { preset: s.preset, focus: s.focus, tokenScreen: { x: Math.round(sc.x), y: Math.round(sc.y) }, isOwner: t?.isOwner, visionOn: canvas.visibility.tokenVision };`);
          log(`player token preset ${JSON.stringify(steps.tokenOnPlayer)}`);
          await P.s("Page.bringToFront").catch(() => {});
          const walk = (dx) => `(t) => { const tok = canvas.tokens.get(${JSON.stringify(setup.token)}); const ct = tok.center; return { x: ct.x, y: ct.y, scale: 0.9, lx: W * 0.5, ly: H * 0.5,
            at: (tt) => { const k = Math.floor(tt * 4); if (k !== window.__tsStep && k < 4) { window.__tsStep = k; tok.document.update({ x: tok.document.x + (k % 2 ? -1 : 1) * ${dx} * g, y: tok.document.y + (k > 1 ? 1 : -1) * g }); } } }; }`;
          await P.ev(`window.__tsStep = -1; return 1;`);
          await liveClip(P, "player-token", walk(3), { ms: 8000 });
          await P.ev(`${T}\nawait T.preset("miniature"); window.__tsStep = -1; return 1;`);
          await liveClip(P, "player-fog", walk(4), { ms: 8000 });
          await P.ev(`${T}\nawait T.preset(null); return 1;`);
          await P.shot(path.join(SHOTS, "player-fog-token.png"));
        } finally {
          await G.ev(`const sc = canvas.scene; await sc.deleteEmbeddedDocuments("Token", [${JSON.stringify(setup.token)}]);
            await sc.update({ tokenVision: ${setup.keep.tokenVision}, fog: ${JSON.stringify(setup.keep.fog)}, "environment.darknessLevel": ${setup.keep.dark}, "environment.globalLight.enabled": ${setup.keep.gl} });
            if (${setup.keep.paused} && !game.paused) game.togglePause(true, { broadcast: true });
            ${setup.own ? `await game.actors.get(${JSON.stringify(setup.own.id)}).update({ ["ownership.${pid}"]: ${setup.own.v ?? 0} });` : ""} return 1;`).catch((e) => log(`player restore ${e.message}`));
        }
        const errs = await P.ev(`return (window.__tsErr ?? []).length`).catch(() => null);
        out.player = { steps, errs }; log(`player ${JSON.stringify(steps)}`);
        await P.close();
      }
    }

    // ---------------------------------------------------------------- config (scene configuration fieldset, live preview)
    if (only.includes("config")) {
      await gev(`await T.preset(null); return 1;`);   // (no client preview left over: it would hide the scene's)
      await G.ev(`await canvas.scene.update({ "flags.${MPX}.-=tiltShift": null }); await game.settings.set("${MPX}", "tiltShift", "off"); return 1;`);
      const r = await G.ev(`const app = canvas.scene.sheet; await app.render({ force: true, tab: "mmpx" }); await new Promise((r) => setTimeout(r, 800));
        try { app.changeTab?.("mmpx", "sheet"); } catch {}
        await new Promise((r) => setTimeout(r, 400));
        const sel = app.element.querySelector('select[name="flags.${MPX}.tiltShift"]'); if (!sel) return { error: "no select" };
        const opts = [...sel.options].map((o) => o.textContent.trim());
        sel.value = "cinematic"; sel.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 1500));
        const during = game.modules.get("${MPX}").api.tiltShift.status().preset;
        const about = app.element.querySelector(".mmpx-tilt-about")?.textContent ?? "";
        app.element.querySelector(".mmpx-tilt")?.scrollIntoView();
        return { opts, during, about };`);
      await G.shot(path.join(SHOTS, "config.png"));
      const after = await G.ev(`await canvas.scene.sheet.close(); await new Promise((r) => setTimeout(r, 1500)); return { preset: game.modules.get("${MPX}").api.tiltShift.status().preset, saved: canvas.scene.flags?.["${MPX}"]?.tiltShift ?? null };`);
      out.config = { ...r, after }; log(`config ${JSON.stringify(out.config)}`);
    }
  } finally {
    await restore();
  }
  await G.close();
  return { results: {}, tilt: out };   // (run.mjs summarises `results` as checks: this suite only logs)
}
