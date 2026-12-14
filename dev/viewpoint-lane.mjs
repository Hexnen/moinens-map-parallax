// Harness suite "viewpoint-lane": the viewpoint dot (scripts/viewpoint.mjs) live on a lane, GM "claude" + player "Test Gracz 1":
// real mouse events on the scene tab's button and on the dot, checks on both clients, and a screencast of both pages.
//   VP_DIR=<out folder> node dev-shared/harness/run.mjs ../../../modules/moinens-map-parallax/dev/viewpoint-lane --port 30020 --agent <holder> --angle
// The lane world needs scene VP_SCENE (default "ZZ-vp": parallax on, a depth map, a landscape map, no token vision; the run sets its
// grid to 200 so the lean is easy to see). Writes to VP_DIR:
// frames/{gm,pl}/*.jpg + frames.json (make the video with dev/viewpoint-video.py), stills and checks.json.
import fs from "node:fs";
import path from "node:path";
import { Page, newContext, sleep } from "../../../dev-shared/harness/lib/cdp.mjs";

export const scenarios = ["viewpoint"];
const MPX = "moinens-map-parallax";
const SCENE = process.env.VP_SCENE || "ZZ-vp";

export async function run({ b, opts, log }) {
  const port = opts.lanePort ?? 30020, OUT = process.env.VP_DIR;
  if (!OUT) throw new Error("VP_DIR is required");
  for (const k of ["gm", "pl"]) { fs.rmSync(path.join(OUT, "frames", k), { recursive: true, force: true }); fs.mkdirSync(path.join(OUT, "frames", k), { recursive: true }); }

  const probe = new Page(b, undefined, "probe"); await probe.open(`http://127.0.0.61:${port}/join`);
  let users = [];
  for (let i = 0; i < 40 && !users.length; i++) { await sleep(500); users = await probe.ev("return [...document.querySelectorAll('select[name=userid] option')].map((o) => [o.value, o.textContent.trim()])").catch(() => []); }
  await probe.close();
  const join = async (key, name) => {
    const P = new Page(b, await newContext(b), key); await P.open();
    await P.join(`http://127.0.0.61:${port}`, users.find(([, x]) => x === name)?.[0]);
    return P;
  };
  const gm = await join("gm", "claude"), pl = await join("pl", "Test Gracz 1");
  const errors = () => [gm, pl].flatMap((P) => P.console.filter((c) => c.level === "exception" || /parallax|mmpx/i.test(c.text)).map((c) => `${P.name}: ${c.text}`));

  // ---------------------------------------------------------------- helpers
  const status = (P) => P.ev(`const s = game.modules.get("${MPX}").api.status(); return { status: s.status, lean: s.lean, vp: s.viewpoint, flag: canvas.scene.flags["${MPX}"].viewpoint ?? null, loads: s.stats.loads, screen: [canvas.app.renderer.screen.width, canvas.app.renderer.screen.height] };`);
  const checks = [];
  const check = (name, ok, data) => { checks.push({ name, ok: !!ok, data }); log(`${ok ? "ok  " : "FAIL"} ${name} ${data ? JSON.stringify(data) : ""}`); };
  const view = async (P) => P.ev(`const s = game.scenes.getName("${SCENE}"); if (!s.active && game.user.isGM) await s.activate(); if (canvas.scene?.id !== s.id) await s.view();
    const api = game.modules.get("${MPX}").api;
    for (let i = 0; i < 600; i++) { const st = api.status(); if (canvas.ready && canvas.scene.id === s.id && st.phase === "live" && st.fade >= 1) break; await new Promise((r) => setTimeout(r, 100)); }
    ui.sidebar?.collapse?.(); ui.notifications.clear?.();
    // only the board, the viewpoint editor and the scene window in the picture
    document.head.insertAdjacentHTML("beforeend", '<style>body > *:not(#board):not(.mmpx-viewpoint):not([id^="SceneConfig"]) { visibility: hidden !important; }</style>');
    return 1;`);
  const pan = (P, x, y, scale, ms = 0) => P.ev(ms ? `await canvas.animatePan({ x: ${x}, y: ${y}, scale: ${scale}, duration: ${ms} }); return 1;` : `canvas.pan({ x: ${x}, y: ${y}, scale: ${scale} }); return 1;`);
  /** The board alone (no UI, no other users' cursors), rendered now, as PNG bytes. */
  const board = async (P) => Buffer.from(await P.ev(`const cursors = canvas.controls.cursors; const shown = cursors.visible; cursors.visible = false; canvas.app.renderer.render(canvas.app.stage); cursors.visible = shown; const V = canvas.app.view, C = Object.assign(document.createElement("canvas"), { width: V.width, height: V.height });
    C.getContext("2d").drawImage(V, 0, 0); return C.toDataURL("image/png").split(",")[1];`), "base64");
  /** Pixels of the two PNGs (bytes) that differ by more than 2 / 255 in any channel, compared on page P. */
  const diff = (P, a, c) => P.ev(`const load = async (d) => { const i = await createImageBitmap(await (await fetch("data:image/png;base64," + d)).blob()); const C = new OffscreenCanvas(i.width, i.height).getContext("2d"); C.drawImage(i, 0, 0); return C.getImageData(0, 0, i.width, i.height).data; };
    const a = await load("${a.toString("base64")}"), c = await load("${c.toString("base64")}"); let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; const w = canvas.app.view.width; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - c[i]) > 2 || Math.abs(a[i+1] - c[i+1]) > 2 || Math.abs(a[i+2] - c[i+2]) > 2) { n++; const x = (i / 4) % w, y = Math.floor(i / 4 / w); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return { differing: n, of: a.length / 4, box: n ? [x0, y0, x1, y1] : null };`);

  const pointer = [], captions = [];
  let at = { x: 640, y: 400 }, down = false;
  const mouse = async (type, x, y) => {
    at = { x, y };
    if (type === "mousePressed") down = true;
    if (type === "mouseReleased") down = false;
    pointer.push({ t: Date.now() / 1000, x, y, down });
    await gm.s("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !down ? "none" : "left", buttons: down ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
  };
  const glide = async (x, y, ms = 700) => {
    const from = { ...at }, n = Math.max(1, Math.round(ms / 25));
    for (let i = 1; i <= n; i++) { const k = i / n, e = k * k * (3 - 2 * k); await mouse("mouseMoved", from.x + (x - from.x) * e, from.y + (y - from.y) * e); await sleep(25); }
  };
  const centreOf = (sel) => gm.ev(`const el = document.querySelector('${sel}'); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`);
  const click = async (sel, ms = 600) => { const c = await centreOf(sel); if (!c) throw new Error(`no ${sel}`); await glide(c.x, c.y, ms); await mouse("mousePressed", c.x, c.y); await sleep(60); await mouse("mouseReleased", c.x, c.y); };
  const say = (text) => captions.push({ t: Date.now() / 1000, text });

  // ---------------------------------------------------------------- start: no viewpoint
  await view(gm); await view(pl);
  // grid 200 = the module reads things on this map as taller (core.mjs kFor), so the lean is easy to see
  await gm.ev(`if (canvas.scene.grid.size !== 200) await canvas.scene.update({ "grid.size": 200 }); return 1;`);
  await sleep(4000);
  await view(gm); await view(pl);
  await gm.ev(`if (game.paused) await game.togglePause(false, { broadcast: true }); await game.modules.get("${MPX}").api.viewpoint.set(null); return 1;`);
  const d = await gm.ev(`const r = canvas.dimensions.sceneRect; return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`);
  // the whole map fills the screen: the lean centre lies under the dot itself
  const Z = await gm.ev(`return canvas.app.renderer.screen.width / canvas.dimensions.sceneRect.width;`);
  await pan(gm, d.x, d.y, Z); await pan(pl, d.x, d.y, Z); await sleep(1500);
  const s0 = await status(gm), p0 = await status(pl);
  const [W, H] = s0.screen;
  check("no viewpoint: the lean centre is the screen centre (GM and player)", s0.lean.cx === W / 2 && s0.lean.cy === H / 2 && p0.lean.cx === p0.screen[0] / 2 && p0.lean.cy === p0.screen[1] / 2, { gm: s0.lean, pl: p0.lean });
  const before = await board(gm);
  await sleep(2500);
  const noise = await diff(gm, before, await board(gm));
  log(`two renders of the untouched board, 2.5 s apart: ${JSON.stringify(noise)}`);

  // ---------------------------------------------------------------- screencast of both pages
  const frames = { gm: [], pl: [] };
  for (const [k, P] of [["gm", gm], ["pl", pl]]) {
    P.castOff = b.on((m) => {
      if (m.sessionId !== P.session || m.method !== "Page.screencastFrame") return;
      const f = `${String(frames[k].length).padStart(5, "0")}.jpg`;
      fs.writeFileSync(path.join(OUT, "frames", k, f), Buffer.from(m.params.data, "base64"));
      frames[k].push({ t: m.params.metadata.timestamp, f });
      P.s("Page.screencastFrameAck", { sessionId: m.params.sessionId }).catch(() => {});
    });
    await P.s("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 });
  }
  say("1. No viewpoint set: the lean is centred on the screen, as before");
  await sleep(1000);

  // ---------------------------------------------------------------- open the editor from the scene's Parallax tab
  say("2. Scene configuration, Parallax tab: Set on the map");
  await gm.ev(`await canvas.scene.sheet.render({ force: true }); await new Promise((r) => setTimeout(r, 500)); canvas.scene.sheet.changeTab("mmpx", "sheet"); return 1;`);
  await sleep(500);
  await gm.ev(`document.querySelector(".mmpx-vp-open").scrollIntoView({ block: "center" }); return 1;`);
  await sleep(300);
  await gm.shot(path.join(OUT, "tab.png"));
  await click(".mmpx-vp-open", 800);
  await sleep(1500);
  await pan(gm, d.x, d.y, Z);
  await sleep(500);
  check("the button saved and closed the window and showed the dot", await gm.ev(`return !!document.querySelector(".mmpx-vp-dot") && !canvas.scene.sheet.rendered;`));
  const dot0 = await centreOf(".mmpx-vp-dot");

  // ---------------------------------------------------------------- drag
  say("3. Dragging the dot: the lean changes live on the GM's screen; nothing is saved yet");
  await glide(dot0.x, dot0.y, 700);
  await mouse("mousePressed", dot0.x, dot0.y);
  await sleep(200);
  await glide(dot0.x, H * 0.97, 1800);
  await sleep(500);
  const mid = await status(gm), midPl = await status(pl);
  await gm.shot(path.join(OUT, "drag.png"));
  check("during the drag: the GM's lean centre follows the dot, the flag is not written, the player is unchanged",
    mid.vp.dragging && mid.lean.cy > H * 0.6 && !mid.flag && midPl.lean.cy === midPl.screen[1] / 2, { gm: mid.lean, at: mid.vp.used, flag: mid.flag, pl: midPl.lean });
  await glide(W * 0.2, H * 0.9, 1400);
  await glide(W * 0.8, H * 0.9, 1800);
  await glide(dot0.x, H * 0.95, 1200);
  await sleep(500);
  say("4. Letting go saves it with the scene: the player's map glides to it, no reload");
  await mouse("mouseReleased", dot0.x, H * 0.95);
  await sleep(2000);
  const saved = await status(gm), savedPl = await status(pl);
  check("released: stored on the scene, the player has the same lean centre without a reload",
    saved.flag && !saved.vp.dragging && Math.abs(savedPl.lean.cx - saved.lean.cx) < 0.5 && Math.abs(savedPl.lean.cy - saved.lean.cy) < 0.5 && savedPl.loads === p0.loads && saved.loads === s0.loads,
    { flag: saved.flag, gm: saved.lean, pl: savedPl.lean, loads: [saved.loads, savedPl.loads] });
  check("the lean centre is the dot's share of the screen", Math.abs(saved.lean.cx - saved.flag.x * W) < 0.5 && Math.abs(saved.lean.cy - saved.flag.y * H) < 0.5, saved.lean);
  await click('.mmpx-viewpoint [data-act="done"]');
  await sleep(800);

  // ---------------------------------------------------------------- pan / zoom with the off-centre point
  say("5. Off-centre viewpoint: the parallax still follows the camera (pan and zoom)");
  const both = (x, y, scale, ms) => Promise.all([pan(gm, x, y, scale, ms), pan(pl, x, y, scale, ms)]);
  await both(d.x - 1100, d.y - 400, 0.6, 2200);
  const a1 = await status(gm);
  await both(d.x + 1100, d.y + 400, 0.6, 3000);
  await both(d.x + 700, d.y, 1.0, 1800);
  const a2 = await status(gm);
  await both(d.x - 700, d.y, 1.0, 2500);
  await both(d.x, d.y, 0.3, 2000);
  const a3 = await status(gm);
  await both(d.x, d.y, Z, 1500);
  check("pan / zoom: the lean centre stays on its screen place, the strength follows the zoom as before",
    [a1, a2, a3].every((s) => Math.abs(s.lean.cx - saved.lean.cx) < 0.5 && Math.abs(s.lean.cy - saved.lean.cy) < 0.5), { a1: a1.lean, a2: a2.lean, a3: a3.lean });
  await sleep(600);

  // ---------------------------------------------------------------- reset
  say("6. Set on the map again, then Centre: both screens go back");
  await gm.ev(`game.modules.get("${MPX}").api.viewpoint.open(); return 1;`);
  await sleep(1200);
  await click('.mmpx-viewpoint [data-act="centre"]', 900);
  await sleep(2000);
  const reset = await status(gm), resetPl = await status(pl);
  check("Centre: the flag is gone, both lean centres are the screen centres again",
    !reset.flag && !resetPl.flag && reset.lean.cx === W / 2 && reset.lean.cy === H / 2 && resetPl.lean.cy === resetPl.screen[1] / 2, { gm: reset.lean, pl: resetPl.lean });
  await click('.mmpx-viewpoint [data-act="done"]');
  await sleep(1000);
  for (const P of [gm, pl]) { await P.s("Page.stopScreencast").catch(() => {}); P.castOff?.(); }
  await pan(gm, d.x, d.y, Z); await sleep(800);
  const after = await board(gm);
  fs.writeFileSync(path.join(OUT, "before.png"), before);
  fs.writeFileSync(path.join(OUT, "after.png"), after);
  const same = await diff(gm, before, after);
  check("after the reset the board is drawn as before any viewpoint", same.differing <= noise.differing, { ...same, noise: noise.differing });

  // ---------------------------------------------------------------- stored with the scene: a reload, the snap to the middle
  await gm.ev(`await game.modules.get("${MPX}").api.viewpoint.set({ x: 0.3, y: 0.75 }); return 1;`);
  await sleep(800);
  await pl.reload(); await view(pl); await pan(pl, d.x, d.y, Z); await sleep(800);
  const again = await status(pl);
  check("a player who reloads gets the stored viewpoint", again.flag?.x === 0.3 && Math.abs(again.lean.cx - 0.3 * again.screen[0]) < 0.5 && Math.abs(again.lean.cy - 0.75 * again.screen[1]) < 0.5, { flag: again.flag, lean: again.lean });
  check("a player cannot set it", await pl.ev(`const ok = await game.modules.get("${MPX}").api.viewpoint.set({ x: 0.9, y: 0.9 }); return ok === false && game.modules.get("${MPX}").api.viewpoint.open() === false && !document.querySelector(".mmpx-viewpoint");`));
  await gm.ev(`game.modules.get("${MPX}").api.viewpoint.open(); return 1;`);
  await sleep(500);
  const dot1 = await centreOf(".mmpx-vp-dot"), ring = await centreOf(".mmpx-vp-mark");
  await glide(dot1.x, dot1.y, 200);
  await mouse("mousePressed", dot1.x, dot1.y);
  await glide(ring.x + 4, ring.y - 3, 400);
  await mouse("mouseReleased", ring.x + 4, ring.y - 3);
  await sleep(1000);
  const snapped = await status(gm);
  check("dropping the dot by the middle's ring snaps to the middle (nothing stored)", !snapped.flag && snapped.lean.cx === W / 2 && snapped.lean.cy === H / 2, { flag: snapped.flag, lean: snapped.lean });
  await gm.ev(`game.modules.get("${MPX}").api.viewpoint.close(); return 1;`);

  check("no page errors from the module", errors().length === 0, errors());
  fs.writeFileSync(path.join(OUT, "frames.json"), JSON.stringify({ frames, pointer, captions }));
  fs.writeFileSync(path.join(OUT, "checks.json"), JSON.stringify(checks, null, 1));
  log(`frames gm ${frames.gm.length} pl ${frames.pl.length}; checks failed ${checks.filter((c) => !c.ok).length} / ${checks.length}`);
  await gm.close(); await pl.close();
  return { results: {}, checks };
}
