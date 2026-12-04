// Harness suite "stall-load" (2026-12-03): main-thread stalls of moinens-map-parallax while a scene's depth parallax loads.
// One page on a lane (GM "claude", or a player with MPX_USER), fresh browser profile per run; every moment under the CDP CPU
// profiler (0.5 ms) + the page's own long tasks / frame gaps / blocking GL calls (>= 15 ms, with the page stack). Stretches are
// attributed by stack with stall-audit's `attribute` (owner = this module); the moment's verdict counts only stretches with
// map-parallax frames on the stack, long tasks and frame gaps are reported in full (other modules load in the same window).
// Moments (--only, comma list, default all): probe, cold (join in the fresh profile), reload (x2), switch (another parallax scene
// cold, home, again warm), depth (GM: the depth of the home scene found + aligned again, as after a new depth file).
// Env: MPX_HOME (scene name, default "The Warehouse"), MPX_OTHER (scene to switch to; default the first other scene with the flag),
//      MPX_USER (user name to join as, default "claude"), MPX_TAIL (ms measured after the view is live, default 6000),
//      MPX_NOPROF=1 (no CPU profiler: page numbers only), MPX_GLMS (GL calls logged from this many ms, default 100; every one >= 15 ms is
//      in the JSON with its stack and, for program calls, #hash of its sources: row.src[hash] = [vertex, fragment]), MPX_SHOT=<tag>: a still of the home scene (camera + pointer pinned, ticker stopped, one frame) to dev/shots/stall-<tag>.png
//   node dev-shared/harness/run.mjs ../../../modules/moinens-map-parallax/dev/stall-load --port 30020 --agent <holder> --angle
// (the report lands next to this file as stall-load-<stamp>.json/.txt: gitignored)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Page, sleep } from "../../../dev-shared/harness/lib/cdp.mjs";
import { attribute } from "../../../dev-shared/harness/suites/stall-audit.mjs";

const MPX = "moinens-map-parallax";
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const scenarios = ["probe", "cold", "reload", "switch", "depth", "refresh", "mode"];

// from the first byte of every document: long tasks, frame gaps > 50 ms, GL calls that block >= 15 ms (+ page stack)
const PRE = String.raw`(() => { if (window.__ms) return; const R = (window.__ms = { long: [], lf: [], gl: [] });
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) R.long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask", buffered: true }); } catch {}
  // frame gaps > 50 ms, and the view's phase changes (page time, polled every frame): which phase a long frame falls in
  R.ph = []; let ph = "";
  let last = 0; const loop = (t) => { if (last && t - last > 50) R.lf.push([Math.round(last), Math.round(t - last)]); last = t;
    try { const v = globalThis.game?.modules?.get("moinens-map-parallax")?.api?.status?.(); const k = (v ? v.status + (v.fade >= 1 ? "+" : "") : "") + (globalThis.canvas?.ready ? "" : "~loading") + (globalThis.game?.modules?.get("moinen-maps")?.api?.arrival?.status?.()?.holding ? "~held" : ""); if (k !== ph) { R.ph.push([Math.round(t), k]); ph = k; } } catch {}
    requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  const shLab = new WeakMap(), prLab = new WeakMap(), shSrc = new WeakMap(), prSrc = new WeakMap();
  // (a blocking program's sources, once per program text: R.src[hash] = [vertex, fragment] - which program it was, exactly)
  R.src = {}; const hashOf = (t) => { let h = 2166136261; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };
  const srcOf = (pr) => { const ss = prSrc.get(pr); if (!ss) return undefined; const k = hashOf(ss.join("|")); R.src[k] ??= ss.map((x) => x.slice(0, 6000)); return k; };
  const labelOf = (src) => [...String(src).matchAll(/uniform\s+\w+\s+(\w+)/g)].map((m) => m[1]).filter((n) => !/^(projectionMatrix|translationMatrix|uSampler|filterArea|filterClamp|outputFrame|inputSize|inputPixel|inputClamp|globals|tint|uColor|uAlpha)$/.test(n)).slice(0, 4).join(",") || String(src).length + "ch";
  const st = () => String(new Error().stack).split("\n").slice(3).filter((l) => /\/modules\//.test(l)).slice(0, 6).map((l) => l.trim().replace(/^at /, "").replace(/https?:\/\/[^/]+\/modules\//, "")).join(" < ");
  for (const C of [globalThis.WebGL2RenderingContext, globalThis.WebGLRenderingContext]) { if (!C) continue; const P = C.prototype;
    const ss = P.shaderSource, at = P.attachShader;
    P.shaderSource = function (sh, src) { try { shLab.set(sh, labelOf(src)); shSrc.set(sh, String(src)); } catch {} return ss.apply(this, arguments); };
    P.attachShader = function (pr, sh) { try { prLab.set(pr, ((prLab.get(pr) ?? "") + "|" + (shLab.get(sh) ?? "?")).slice(0, 120)); prSrc.set(pr, [...(prSrc.get(pr) ?? []), shSrc.get(sh) ?? ""]); } catch {} return at.apply(this, arguments); };
    for (const k of ["getProgramParameter", "getShaderParameter", "linkProgram", "compileShader", "texImage2D", "texSubImage2D", "readPixels", "finish", "getError", "getUniformLocation", "getActiveUniform", "getAttribLocation", "getParameter", "useProgram", "drawElements", "drawArrays", "bufferData", "getSyncParameter", "fenceSync", "deleteSync", "getActiveAttrib"]) { const f = P[k]; if (typeof f !== "function") continue;
      P[k] = function () { const t0 = performance.now(); const r = f.apply(this, arguments); const d = performance.now() - t0; if (d >= 15) { const isP = /Program|Uniform|Attrib/.test(k); R.gl.push({ k, at: Math.round(t0), ms: Math.round(d), st: st(), prog: isP ? prLab.get(arguments[0]) : undefined, h: isP ? srcOf(arguments[0]) : undefined }); } return r; }; } }
})();`;

/**
 * Per stretch: the ms of samples with a map-parallax frame ANYWHERE on the stack (what it called: ai-gen's glwarm, PIXI, GL),
 * not only the innermost owner frame stall-audit counts; the suite's own status() polling left out. -> [{at, ms, incl, top}]
 */
export function inclusive(profile, stretches) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const name = (n) => `${n.callFrame.functionName || "(anon)"} ${String(n.callFrame.url).replace(/^.*\/modules\//, "")}:${n.callFrame.lineNumber + 1}`;
  const memo = new Map();
  const mine = (id) => {
    if (memo.has(id)) return memo.get(id);
    let outer = null, inner = null;
    for (let x = id; x != null; x = parent.get(x)) { const n = byId.get(x); if (String(n.callFrame.url).includes(`/modules/${MPX}/`)) { outer = n; inner ??= n; } }
    const v = outer && !(outer.callFrame.functionName === "status" && /main\.mjs$/.test(outer.callFrame.url)) ? name(inner) : null;
    memo.set(id, v); return v;
  };
  const t = []; let at = profile.startTime;
  for (let i = 0; i < profile.samples.length; i++) { at += profile.timeDeltas[i] ?? 0; t.push(at); }
  return stretches.map((x) => {
    const a = profile.startTime + x.at * 1000, e = a + x.ms * 1000, fn = new Map(); let incl = 0;
    for (let i = 0; i < t.length; i++) {
      if (t[i] < a || t[i] > e) continue;
      const k = mine(profile.samples[i]); if (!k) continue;
      const dt = ((t[i + 1] ?? t[i]) - t[i]) / 1000; incl += dt; fn.set(k, (fn.get(k) ?? 0) + dt);
    }
    return { at: x.at, ms: x.ms, incl: Math.round(incl), top: [...fn.entries()].sort((p, q) => q[1] - p[1]).slice(0, 5).map(([f, v]) => [f, Math.round(v)]) };
  });
}

export async function run({ b, opts, log }) {
  const port = opts.lanePort ?? 30020, ORIG = `http://127.0.0.61:${port}`;
  const only = (opts.only ?? scenarios.join(",")).split(",");
  const HOME = process.env.MPX_HOME ?? "The Warehouse", USER = process.env.MPX_USER ?? "claude", TAIL = Number(process.env.MPX_TAIL ?? 6000);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const rows = [];

  const probe = new Page(b, undefined, "probe"); await probe.open(`${ORIG}/join`);
  let users = [];
  for (let i = 0; i < 40 && !users.length; i++) { await sleep(500); users = await probe.ev("return [...document.querySelectorAll('select[name=userid] option')].map((o) => [o.value, o.textContent.trim()])").catch(() => []); }
  await probe.close();
  const uid = users.find(([, x]) => x === USER)?.[0];
  if (!uid) throw new Error(`no user ${USER} on the lane`);
  const A = new Page(b, undefined, "p"); await A.open(); await A.preload(PRE);
  await A.s("Page.bringToFront").catch(() => {});
  await A.s("Profiler.enable"); await A.s("Profiler.setSamplingInterval", { interval: 500 });

  const live = (ms = 90000) => A.ev(`const M = game.modules.get("${MPX}")?.api; const t0 = performance.now();
    for (let i = 0; i < ${Math.ceil(90000 / 50)}; i++) { const s = M?.status(); if (s && (s.phase === "live" && s.fade >= 1 || /^off|error|noDepth/.test(s.status))) break; await new Promise((r) => setTimeout(r, 50)); }
    const s = M?.status(); return { scene: s?.scene, status: s?.status, fade: s?.fade, times: s?.times, depth: s?.depth?.path, info: s?.info ? [s.info.w, s.info.h] : null, tiles: s?.tiles, drape: !!s?.drape, error: s?.error };`, ms + 10000);
  const readyWait = async () => { for (let i = 0; i < 400 && !(await A.ev("return !!(globalThis.game?.ready && globalThis.canvas?.ready)", 5000).catch(() => false)); i++) await sleep(250); };
  const view = (name) => A.ev(`const s = game.scenes.getName(${JSON.stringify(name)}); if (!s) throw new Error("no scene ${name}"); await s.view();
    for (let i = 0; i < 400 && !(canvas.ready && canvas.scene?.id === s.id); i++) await new Promise((r) => setTimeout(r, 50)); return canvas.scene?.name;`, 60000);

  const measure = async (id, fn) => {
    await A.ev("const R = window.__ms; if (R) { R.long.length = 0; R.lf.length = 0; R.gl.length = 0; R.ph.length = 0; } return 1;").catch(() => {});
    const NOPROF = process.env.MPX_NOPROF === "1";   // (page numbers only: the profiler's own start pause out of the frame gaps)
    if (!NOPROF) await A.s("Profiler.start");
    const t0 = Date.now(); let r = null, error = null;
    try { r = await fn(); } catch (e) { error = String(e?.message ?? e).slice(0, 500); }
    await sleep(TAIL);
    const page = await A.ev(`const R = window.__ms ?? { long: [], lf: [], gl: [] }; const ph = (R.ph ?? []).splice(0); return { long: R.long.slice(), lf: R.lf.slice(), gl: R.gl.slice(), ph, src: R.src ?? {} };`).catch((e) => ({ error: String(e) }));
    const { profile } = NOPROF ? { profile: { nodes: [], samples: [], timeDeltas: [], startTime: 0 } } : await A.s("Profiler.stop");
    fs.mkdirSync(path.join(HERE, "shots"), { recursive: true });
    fs.writeFileSync(path.join(HERE, "shots", `stall-${stamp}-${id}.cpuprofile`), JSON.stringify(profile));
    const st = attribute(profile, { minMs: 30, owner: [MPX] });
    const inc = inclusive(profile, st).filter((x) => x.incl >= 2);
    const own = st.filter((x) => x.mods[MPX] > 0);
    const glOwn = (page.gl ?? []).filter((g) => g.st.includes(MPX));
    const row = { id, ms: Date.now() - t0, r, error,
      longTasks: page.long?.length, longMax: Math.max(0, ...(page.long ?? []).map((x) => x[1])), over50: page.lf?.length, maxFrame: Math.max(0, ...(page.lf ?? []).map((x) => x[1])),
      mpxIncl: Math.max(0, ...inc.map((x) => x.incl)), mpxInclStretch: Math.max(0, ...inc.filter((x) => x.incl >= 10).map((x) => x.ms)),
      mpxStretches: own.length, mpxLongest: Math.max(0, ...own.map((x) => x.ms)), mpxOver50: own.filter((x) => x.ms > 50).length, mpxOwnMax: Math.max(0, ...own.map((x) => x.mods[MPX])),
      glOwn, gl: page.gl ?? [], long: page.long ?? [], lf: page.lf ?? [], src: page.src ?? {} };
    rows.push(row);
    log(`== ${id} ${error ? "ERROR " + error : ""} r=${JSON.stringify(r)?.slice(0, 600)}`);
    log(`   page: long tasks ${row.longTasks} (max ${row.longMax}) ${JSON.stringify(page.long?.filter((x) => x[1] >= 50))} frames>50 ${row.over50} (max ${row.maxFrame})`);
    log(`   phases ${JSON.stringify(page.ph)} long frames ${JSON.stringify(page.lf)}`);
    log(`   map-parallax stretches >=30: ${own.length}, longest ${row.mpxLongest} ms, >50: ${row.mpxOver50}, most mpx ms in one: ${row.mpxOwnMax}`);
    for (const g of page.gl ?? []) if (g.st.includes(MPX) || g.ms >= (Number(process.env.MPX_GLMS) || 100) || /uDepth|uKz|uCap/.test(g.prog ?? "")) log(`   GL ${g.k} ${g.ms} ms @${g.at} {${g.prog ?? ""}}${g.h ? " #" + g.h : ""} ${g.st || "[no module frame]"}`);
    if (r?.times) log(`   mpx times ${JSON.stringify(r.times)}`);
    for (const x of inc) log(`   mpx-incl ${x.incl} ms in a ${x.ms} ms stretch @${x.at}: ${x.top.map(([f, v]) => `${v} ${f}`).join(" | ")}`);
    for (const x of own) log(`   stretch ${x.ms} ms @${x.at} [mpx ${x.mods[MPX]}, other ${x.other}]\n      owner: ${x.top.slice(0, 8).map(([f, v]) => `${v} ${f}`).join(" | ")}\n      self: ${x.self.slice(0, 6).map(([f, v]) => `${v} ${f}`).join(" | ")}`);
    for (const x of st.filter((y) => !(y.mods[MPX] > 0) && y.ms >= 100)) log(`   (other stretch ${x.ms} ms @${x.at}: ${x.self.slice(0, 3).map(([f, v]) => `${v} ${f}`).join(" | ")})`);
    return row;
  };

  // join (cold, fresh profile) - always: the page must be in the game
  const join = async () => { await A.join(ORIG, uid); await sleep(1500); await readyWait(); await A.s("Page.bringToFront").catch(() => {}); };
  const goHome = async () => { if ((await A.ev("return canvas.scene?.name")) !== HOME) { await view(HOME); } };
  // MPX_ACTIVATE=<scene>: make that scene the active one (the next cold join lands on it), unmeasured, then stop
  // MPX_FLAG=<scene>|<depth path>|<light 0/1> : the parallax switched on for that scene (unmeasured; "-" as depth = flag removed)
  if (process.env.MPX_FLAG) { await join(); const [n, d, l] = process.env.MPX_FLAG.split("|");
    log(`flag ${await A.ev(`const s = game.scenes.getName(${JSON.stringify(n)}); const was = s.flags?.["${MPX}"] ?? null;
      if (${JSON.stringify(d)} === "-") await s.unsetFlag("${MPX}", "enabled").then(() => s.update({ "flags.-=${MPX}": null }));
      else await s.update({ "flags.${MPX}": { enabled: true, depth: ${JSON.stringify(d)}, light: ${l === "1"} } }); return JSON.stringify({ was, now: s.flags?.["${MPX}"] ?? null });`)}`);
    if (!process.env.MPX_ACTIVATE) return { env: {}, results: {} }; }
  if (process.env.MPX_ACTIVATE) { if (!process.env.MPX_FLAG) await join(); await A.ev(`await game.scenes.getName(${JSON.stringify(process.env.MPX_ACTIVATE)}).activate(); return 1;`); await sleep(3000); log(`activated ${process.env.MPX_ACTIVATE}`); return { env: {}, results: {} }; }
  if (only.includes("cold")) await measure("cold", async () => { await join(); return live(); });
  else { await join(); }
  if (only.includes("probe")) {
    const p = await A.ev(`return { user: game.user.name, gm: game.user.isGM, scene: canvas.scene?.name, mods: ["${MPX}", "moinens-ai-gen", "moinen-maps"].map((m) => m + "@" + (game.modules.get(m)?.active ? game.modules.get(m).version : "off")),
      parallaxScenes: game.scenes.filter((s) => s.flags?.["${MPX}"]?.enabled !== undefined || s.flags?.["${MPX}"]?.depth).map((s) => [s.name, s.flags["${MPX}"].enabled, s.flags["${MPX}"].depth ?? null, !!s.flags["${MPX}"].light, s.tiles?.size ?? 0]),
      status: game.modules.get("${MPX}")?.api?.status() };`);
    log(`probe ${JSON.stringify(p).slice(0, 3000)}`);
    const sc = await A.ev(`const D = game.modules.get("moinens-ai-gen")?.api?.depthMaps; const out = [];
      for (const s of game.scenes) { const src = s.background?.src ?? s.initialLevel?.background?.src ?? s.firstLevel?.background?.src ?? null; let d = null; try { d = src ? (await D.lookup(src))?.depth ?? null : null; } catch {}
        const mm = s.flags?.["moinen-maps"] ?? {}; out.push([s.name, src, d, Object.keys(mm).filter((k) => mm[k] && (typeof mm[k] !== "object" || Object.keys(mm[k]).length)).join("+"), s.tiles.size]); }
      return out;`, 60000);
    for (const r of sc) log(`  scene ${JSON.stringify(r)}`);
  }
  // reload twice (warm: HTTP cache, GPU program cache) on the home scene
  if (only.includes("reload")) {
    await goHome(); await live();
    for (const k of [1, 2]) await measure(`reload${k}`, async () => { await A.s("Page.reload", { ignoreCache: false }); await sleep(1500); await readyWait(); await A.s("Page.bringToFront").catch(() => {}); await goHome(); return live(); });
  }
  if (only.includes("switch")) {
    await goHome(); await live();
    const other = process.env.MPX_OTHER ?? await A.ev(`return game.scenes.find((s) => s.name !== ${JSON.stringify(HOME)} && s.flags?.["${MPX}"]?.enabled)?.name ?? null`);
    if (!other) log("switch: no other parallax scene");
    else {
      await measure("switch-cold", async () => { await view(other); return live(); });
      await measure("switch-home", async () => { await view(HOME); return live(); });
      await measure("switch-warm", async () => { await view(other); return live(); });
      await view(HOME); await live();
    }
  }
  if (only.includes("depth") && USER === "claude") {
    await goHome(); await live();
    // as after a new depth file: the stored alignment / found path forgotten, the GM finds + aligns + loads again
    await measure("depth", async () => { await A.ev(`await game.modules.get("${MPX}").api.realign(); return 1;`); await sleep(300); return live(); });
  }
  // the view reloaded on a running page (api.refresh: settings, flags, the preview), 6 times
  if (only.includes("refresh")) {
    await goHome(); await live();
    for (const k of [1, 2, 3, 4, 5, 6]) await measure(`refresh${k}`, async () => { await A.ev(`game.modules.get("${MPX}").api.refresh(); return 1;`); await sleep(200); return live(); });
  }
  // the surface texture switched off / on (another program variant + bake): 3 rounds
  if (only.includes("mode") && USER === "claude") {
    await goHome(); await live();
    for (const k of [1, 2, 3]) for (const on of [false, true]) await measure(`detail-${on ? "on" : "off"}${k}`, async () => { await A.ev(`await game.settings.set("${MPX}", "detail", ${on}); return 1;`); await sleep(300); return live(); });
  }
  // the look of the programs the warm handed to PIXI (adopted background links) against PIXI's own compile of the same source:
  // ticker stopped, the map layer rendered twice (noise), then every map-parallax program dropped from PIXI so it compiles anew
  if (only.includes("look")) {
    await goHome(); await live();
    await A.ev(`const c = canvas.dimensions.sceneRect; await canvas.animatePan({ x: c.x + c.width * 0.4, y: c.y + c.height * 0.4, scale: 1, duration: 0 }); return 1;`);
    await sleep(4000);
    const L = await A.ev(`
      const r = canvas.app.renderer, uid = r.CONTEXT_UID, gl = r.gl;
      canvas.app.ticker.stop();
      try {
        const meshes = [canvas.primary.background, ...canvas.tiles.placeables.map((t) => t.mesh)].filter((m) => m && !m.destroyed);
        const progs = new Map();
        for (const m of meshes) for (const f of m.filters ?? []) if (f.program && /uDepth/.test(f.program.fragmentSrc ?? "")) progs.set(f.program, m === canvas.primary.background ? "map" : "tile");
        const snap = () => { const rt = PIXI.RenderTexture.create({ width: r.screen.width, height: r.screen.height }); r.render(canvas.primary, { renderTexture: rt }); const px = r.extract.pixels(rt); rt.destroy(true); return px; };
        const diff = (a, b) => { let n = 0, m = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) { n++; if (d > m) m = d; } } return { n, max: m, of: a.length }; };
        const a = snap(), b = snap();
        const had = [...progs.keys()].map((p) => !!p.glPrograms[uid]);
        for (const p of progs.keys()) { const g = p.glPrograms[uid]; delete p.glPrograms[uid]; if (g) gl.deleteProgram(g.program); }
        r.shader.reset();
        const c = snap();
        return { programs: [...progs.values()], had, noise: diff(a, b), recompiled: diff(a, c) };
      } finally { canvas.app.ticker.start(); }`);
    log(`LOOK ${JSON.stringify(L)}`);
  }
  if (process.env.MPX_SHOT) {
    await goHome(); await live();
    const tag = process.env.MPX_SHOT;
    await A.ev(`const c = canvas.dimensions.sceneRect; await canvas.animatePan({ x: c.x + c.width * 0.4, y: c.y + c.height * 0.4, scale: 1, duration: 0 }); return 1;`);
    await A.s("Input.dispatchMouseEvent", { type: "mouseMoved", x: 700, y: 380, button: "none", pointerType: "mouse" });
    await sleep(4000);
    await A.ev(`canvas.app.ticker.stop(); canvas.app.renderer.render(canvas.app.stage); return 1;`);
    const r = await A.s("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 1280, height: 800, scale: 1 } });
    fs.writeFileSync(path.join(HERE, "shots", `stall-${tag}.png`), Buffer.from(r.data, "base64"));
    await A.ev(`canvas.app.ticker.start(); return 1;`);
    log(`shot dev/shots/stall-${tag}.png`);
  }
  log(`TABLE ${JSON.stringify(rows.map((r) => ({ id: r.id, longMax: r.longMax, longTasks: r.longTasks, maxFrame: r.maxFrame, over50: r.over50, mpxLongest: r.mpxLongest, mpxOver50: r.mpxOver50, mpxOwnMax: r.mpxOwnMax, mpxIncl: r.mpxIncl, mpxInclStretch: r.mpxInclStretch, glOwn: r.glOwn.length })))}`);
  return { env: {}, results: { S: { what: "map-parallax load stalls", pass: 1, total: 1, runs: [{ checks: [], data: { rows } }] } } };
}
