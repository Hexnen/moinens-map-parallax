// Harness suite "tiltshift-lane": the tilt-shift live on a lane, GM "claude" + player "Test Gracz 1" (at most these two
// pages). Steps (--only, comma list, default all):
//   cold    the first switch-on of the page (programs linked in the background): long tasks, frame gaps
//   clips   one webm per preset + a hand-over clip (GM, DPR 1), copied to dev/shots/tiltshift/ (gitignored) with a frame strip each
//   cost    GPU ms (timer query) of the passes and of the frame, per preset x zoom at DPR 2, full and light quality, and the frame off
//   leak    counters before / after preset switches, on / off and scene switches
//   player  the GM's world / scene choices and the players' "off for me" seen on the player's page; GM + player screenshots
//   config  the scene configuration's fieldset: live preview, closed without saving = back
// Env: TS_HOME (scene, default "The Warehouse"), TS_OTHER (scene to switch to; default the first other scene), TS_MS (clip ms, 7000).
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
export const scenarios = ["cold", "clips", "cost", "leak", "player", "config"];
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
  const saved = await G.ev(`return { world: game.settings.get("${MPX}", "tiltShift"), optOut: game.settings.get("${MPX}", "tiltShiftOptOut"),
    flag: canvas.scene.flags?.["${MPX}"]?.tiltShift ?? null, active: game.scenes.active?.name ?? null, quality: game.settings.get("${MPX}", "quality") };`);
  log(`saved ${JSON.stringify(saved)}`);
  const restore = async () => {
    await G.ev(`await game.settings.set("${MPX}", "tiltShift", ${JSON.stringify(saved.world)}); await game.settings.set("${MPX}", "tiltShiftOptOut", ${saved.optOut});
      const s = game.scenes.getName(${JSON.stringify(HOME)}); ${saved.flag === null ? `await s.update({ "flags.${MPX}.-=tiltShift": null });` : `await s.setFlag("${MPX}", "tiltShift", ${JSON.stringify(saved.flag)});`}
      await game.settings.set("${MPX}", "quality", ${JSON.stringify(saved.quality)}); game.modules.get("${MPX}").api.tiltShift.preview(null);
      ${saved.active ? `if (game.scenes.active?.name !== ${JSON.stringify(saved.active)}) await game.scenes.getName(${JSON.stringify(saved.active)})?.activate();` : ""} return 1;`).catch((e) => log(`restore failed ${e.message}`));
  };

  try {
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
      await gev(`await T.setDPR(1); return 1;`);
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
        const src = path.join(laneData, "mm-rec", `ts-${name}.webm`), dst = path.join(SHOTS, `${name}.webm`);
        try { fs.copyFileSync(src, dst); fs.rmSync(src, { force: true }); } catch (e) { log(`copy ${name}: ${e.message}`); }
        // a frame strip (8 frames) to look at
        spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", dst, "-vf", "fps=8/" + (MS / 1000) + ",scale=640:-1,tile=4x2", "-frames:v", "1", path.join(SHOTS, `${name}-strip.jpg`)]);
        log(`clip ${name}: ${JSON.stringify({ bytes: r.bytes, frames: r.frames, longestStepMs: r.longestStepMs, longTasks: r.longTasks, sigma: r.status?.sigma, focus: r.status?.focus })}`);
        (out.clips ??= {})[name] = { bytes: r.bytes, longestStepMs: r.longestStepMs, longTasks: r.longTasks };
      };
      const pan = `(t) => { const e = E(t); return { x: c.x + c.width * (0.3 + 0.4 * e), y: c.y + c.height * (0.55 - 0.1 * e), scale: 0.9 + 0.25 * Math.sin(Math.PI * t), lx: W * 0.5, ly: H * 0.5 }; }`;
      await clip("miniature", "miniature", pan);
      await clip("gentle", "gentle", pan);
      await clip("cinematic", "cinematic", pan);
      await clip("cursor", "cursor", `(t) => ({ x: c.x + c.width * (0.45 + 0.1 * t), y: c.y + c.height * 0.5, scale: 1, lx: W * (0.3 + 0.4 * t), ly: H * (0.5 + 0.38 * Math.sin(Math.PI * 2 * t)) })`);
      await clip("token", "token", `(t) => ({ x: c.x + c.width * (0.4 + 0.2 * E(t)), y: c.y + c.height * (0.6 - 0.2 * E(t)), scale: 0.85, lx: W * 0.5, ly: H * 0.5,
        at: (tt) => { const want = tt < 0.5 ? ids[0] : ids[1]; const tok = canvas.tokens.get(want); if (tok && !tok.controlled) tok.control({ releaseOthers: true }); } })`);
      await clip("handover", "miniature", `(t) => ({ x: c.x + c.width * 0.5, y: c.y + c.height * 0.5, scale: 1, lx: W * 0.5, ly: H * 0.5,
        at: (tt) => { const A = game.modules.get("${MPX}").api.tiltShift; const want = tt < 0.25 ? "miniature" : tt < 0.5 ? "cinematic" : tt < 0.75 ? "token" : "off";
          if (window.__tsWant !== want) { window.__tsWant = want; A.preview(want); } } })`);
      await G.ev(`window.__tsWant = null; canvas.tokens.releaseAll(); const made = ${JSON.stringify(tk.made)}; if (made.length) await canvas.scene.deleteEmbeddedDocuments("Token", made); return 1;`);
      await gev(`await T.preset("off"); return 1;`);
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
      const other = process.env.TS_OTHER ?? await G.ev(`return game.scenes.find((s) => s.name !== ${JSON.stringify(HOME)})?.name ?? null`);
      await gev(`await T.preset("miniature"); await T.preset("off"); return 1;`);
      await sleep(1500);
      const before = await gev(`return T.counts();`);
      const lt = await gev(`window.__tsLt = T.longTasks(); return 1;`);
      for (let i = 0; i < 2; i++) {
        await gev(`for (const id of ["miniature", "cursor", "token", "cinematic", "gentle"]) await T.preset(id); return 1;`, 60000);
        if (other) { await view(G, other); await sleep(1500); await view(G, HOME); await mpxLive(G); await gev(`await T.preset("cinematic"); return 1;`); }
        await gev(`await T.preset("off"); await T.preset("miniature"); await T.preset("off"); return 1;`);
      }
      await sleep(1500);
      const after = await gev(`const r = T.counts(); r.longTasks = window.__tsLt.stop(); return r;`);
      out.leak = { other, before, after }; log(`leak before ${JSON.stringify(before)}\n     after  ${JSON.stringify(after)}`);
      void lt;
    }

    // ---------------------------------------------------------------- player
    if (only.includes("player")) {
      if (!uid("Test Gracz 1")) log("player: no Test Gracz 1");
      else {
        await G.ev(`await game.scenes.getName(${JSON.stringify(HOME)}).activate(); await game.settings.set("${MPX}", "tiltShift", "miniature"); await game.settings.set("${MPX}", "tiltShiftOptOut", true);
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
