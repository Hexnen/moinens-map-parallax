// node dev/check-preview-pixi.mjs — the depth preview (scripts/depth-view.mjs createPreview) on real PIXI 7.4.3 (Foundry's own copy)
// in chrome-headless-shell (GPU), without Foundry: a "background" sprite with offset and scale, a depth texture made by
// filter.mjs (strip resource), the preview laid over the sprite, read back. Checks: the mesh covers exactly the sprite's rect,
// gray / band colours land on the right texels, blend, and with the lean filter (filter.mjs tile program, container mode) the
// roof's colour moves out from the screen centre by the shader's own shift (core.mjs) while the ground stays.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = pathToFileURL(path.join(here, "../scripts/")).href;
const PIXI_URL = pathToFileURL("C:/Program Files/Foundry Virtual Tabletop/resources/app/node_modules/pixi.js/dist/pixi.min.js").href;

const PAGE = async (SCRIPTS, PIXI_URL) => {
  await new Promise((res, rej) => { const s = document.createElement("script"); s.src = PIXI_URL; s.onload = res; s.onerror = rej; document.head.append(s); });
  // ai-gen's libraries (required; on a page they come through its api), from the checkout next to this one
  const AG = new URL("../../moinens-ai-gen/scripts/", SCRIPTS);
  const { useLibs } = await import(SCRIPTS + "aigen.mjs");
  useLibs({ parallax: { ...(await import(new URL("parallax/parallax-march.mjs", AG))), ...(await import(new URL("parallax/gl-warm.mjs", AG))) }, img: await import(new URL("img/img-lib.mjs", AG)) });
  const [{ createPreview }, F, { screenToUv }, core] = await Promise.all(
    ["depth-view.mjs", "filter.mjs", "tiles.mjs", "core.mjs"].map((f) => import(SCRIPTS + f)));
  const warmProgram = F.warmProgram;
  const W = 800, H = 600;
  const app = new PIXI.Application({ width: W, height: H, backgroundAlpha: 1, backgroundColor: 0x000000, antialias: false, autoStart: false, preference: "webgl" });
  document.body.append(app.view);
  globalThis.canvas = { app };
  const primary = new PIXI.Container();
  app.stage.addChild(primary);
  // the map: 400 x 300 px, mid-grey picture, at (150, 100), drawn at scale 1.25 (500 x 375 on screen)
  const g = new PIXI.Graphics().beginFill(0x404040).drawRect(0, 0, 400, 300).endFill();
  const tex = app.renderer.generateTexture(g);
  const bg = new PIXI.Sprite(tex);
  bg.position.set(150, 100); bg.scale.set(1.25);
  primary.addChild(bg);
  // the depth: 200 x 150 texels, ground 51; a roof 204 on texels x 80..119, y 50..89; a floor-band strip 60 on x 10..29
  const dw = 200, dh = 150, q = new Uint8Array(dw * dh).fill(51);
  for (let y = 50; y < 90; y++) for (let x = 80; x < 120; x++) q[y * dw + x] = 204;
  for (let y = 0; y < dh; y++) for (let x = 10; x < 30; x++) q[y * dw + x] = 60;
  const base = F.depthBaseTexture(F.stripResource(q, dw, dh));
  while (!F.uploadStep(app.renderer, base, 1 << 20)) { /* all strips */ }
  const depthTex = new PIXI.Texture(base);
  const info = { w: dw, h: dh, ground: 51 / 255, hMin: 51 / 255, hMax: 204 / 255 };
  const fs = { mesh: bg, cx: W / 2, cy: H / 2, kz: 0, cap: 0, s2m: null, texPerPx: 0, light: null };
  const v = { depthTex, info, d: { parallax: true, cap: 0.06 }, parLin: 1, filter: {}, mesh: bg };
  const host = {
    background: () => bg, frameState: () => fs, tileFilterClass: F.tileFilterClass, program: F.program, warmProgram, distance: () => 5
  };
  const p = createPreview(host, v);
  const render = () => {
    app.renderer.render(app.stage);   // (world transforms of this frame)
    const m = screenToUv(bg.worldTransform, bg.texture.orig.width, bg.texture.orig.height, 0, 0);
    fs.s2m = new PIXI.Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty);
    fs.texPerPx = dw / (bg.worldTransform.a * bg.texture.orig.width);
    p.sync();
    app.renderer.render(app.stage);
  };
  const read = (x, y) => { const gl = app.renderer.gl, o = new Uint8Array(4); gl.readPixels(x, H - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, o); return Array.from(o); };
  const wait = async (f) => { for (let i = 0; i < 200 && !f(); i++) { render(); await new Promise((r) => setTimeout(r, 20)); } };
  const out = {};
  // texel (tx, ty) centre -> screen px
  const scr = (tx, ty) => ({ x: Math.round(150 + (tx + 0.5) * 2 * 1.25), y: Math.round(100 + (ty + 0.5) * 2 * 1.25) });
  p.set({ mode: "gray", blend: 1, lean: false });
  await wait(() => p.status().ready);
  render();
  const roof = scr(100, 70), ground = scr(50, 120), band = scr(20, 120);
  out.gray = { ready: p.status().ready, roof: read(roof.x, roof.y), ground: read(ground.x, ground.y), outside: read(100, 50),
    edgeIn: read(152, 102), edgeOut: read(147, 97), corner: read(150 + 500 - 2, 100 + 375 - 2), cornerOut: read(150 + 500 + 2, 100 + 375 + 2) };
  p.set({ mode: "band", blend: 1, lean: false }); render();
  out.band = { ground: read(ground.x, ground.y), band: read(band.x, band.y), roof: read(roof.x, roof.y) };
  p.set({ mode: "gray", blend: 0.5, lean: false }); render();
  out.half = { roof: read(roof.x, roof.y), ground: read(ground.x, ground.y) };
  p.set({ mode: "off" }); render();
  out.off = { roof: read(roof.x, roof.y), visible: p.status().visible };
  // lean: camera centre far up-left of the roof -> it leans down-right
  fs.cx = 100; fs.cy = 80; fs.kz = 0.08; fs.cap = 40;
  p.set({ mode: "gray", blend: 1, lean: true });
  await wait(() => p.status().lean);
  render();
  // the roof's lower-right flat edge is texel 119 / 89 -> screen; the shader shifts the roof by L (h - g)
  const edge = scr(119, 89), L = core.leanAt({ x: edge.x, y: edge.y }, { x: fs.cx, y: fs.cy }, fs.kz, 1, fs.cap);
  const shift = { x: L.x * (info.hMax - info.ground), y: L.y * (info.hMax - info.ground) };
  out.lean = {
    status: p.status(), shift,
    beyondFlatEdge: read(Math.round(edge.x + shift.x * 0.6), Math.round(edge.y + shift.y * 0.6)),   // on the drawn roof
    farBeyond: read(Math.round(edge.x + shift.x + 6), Math.round(edge.y + shift.y + 6)),            // past it: ground
    ground: read(ground.x, ground.y)
  };
  p.set({ mode: "gray", blend: 1, lean: false }); render();
  out.flatAgain = { lean: p.status().lean, beyond: read(Math.round(edge.x + shift.x * 0.6), Math.round(edge.y + shift.y * 0.6)) };
  p.destroy(); render();
  out.destroyed = { children: primary.children.length, roof: read(roof.x, roof.y) };
  return out;
};

const { b, port } = await startHeadless({ kind: "mmpx-pixi", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--allow-file-access-from-files", "--window-size=800,600", "about:blank"] });
let fail = 0;
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  await s.send("Page.enable");
  // (a file:// page, so the scripts and PIXI load as files: --allow-file-access-from-files)
  await s.send("Page.navigate", { url: pathToFileURL(path.join(here, "run-tests.mjs")).href });
  await new Promise((r) => setTimeout(r, 800));
  const r = await s.send("Runtime.evaluate", { expression: `(async () => { try { document.body.innerHTML = ""; return await (${PAGE.toString()})(${JSON.stringify(SCRIPTS)}, ${JSON.stringify(PIXI_URL)}); } catch (e) { return { ERR: String(e?.stack ?? e) }; } })()`, awaitPromise: true, returnByValue: true });
  s.close();
  const o = r.result?.result?.value;
  if (!o?.gray) { console.error("failed:", JSON.stringify(o)?.slice(0, 2000)); }
  if (!o) { console.error("failed:", r.result?.exceptionDetails?.exception?.description ?? JSON.stringify(r.result)); process.exit(1); }
  const ok = (c, m) => { if (!c) { fail++; console.error("FAIL", m); } else console.log("ok  ", m); };
  const near = (a, e, t = 3) => a.every((x, i) => Math.abs(x - e[i]) <= t);
  ok(o.gray.ready && near(o.gray.roof, [255, 255, 255, 255]) && near(o.gray.ground, [0, 0, 0, 255]), "gray: roof white, ground black (shader linked in the background first)");
  ok(near(o.gray.outside, [0, 0, 0, 255]) && near(o.gray.edgeOut, [0, 0, 0, 255]) && near(o.gray.cornerOut, [0, 0, 0, 255]), "nothing drawn outside the map's rect");
  ok(o.gray.edgeIn[0] < 10 && near(o.gray.corner, [0, 0, 0, 255]), "the map's rect is covered up to its corners (ground = black)");
  ok(near(o.band.ground, [41, 184, 77, 255]) && near(o.band.band, [255, 209, 26, 255]) && o.band.roof[0] === o.band.roof[1], "band: ground green, floor band yellow, roof grey");
  ok(near(o.half.roof, [160, 160, 160, 255], 4) && near(o.half.ground, [32, 32, 32, 255], 4), "blend 0.5: half over the map (0x40 grey)");
  ok(!o.off.visible && near(o.off.roof, [64, 64, 64, 255]), "off: the map as it is");
  ok(o.lean.status.lean && o.lean.status.linked, "lean: the tile filter (container mode) is on once its program is linked");
  ok(near(o.lean.beyondFlatEdge, [255, 255, 255, 255], 6), `lean: the roof is drawn shifted out by the shader's shift (${o.lean.shift.x.toFixed(1)}, ${o.lean.shift.y.toFixed(1)}) px`);
  ok(near(o.lean.farBeyond, [0, 0, 0, 255], 6) && near(o.lean.ground, [0, 0, 0, 255]), "lean: past the drawn roof and on the ground: ground");
  ok(!o.flatAgain.lean && near(o.flatAgain.beyond, [0, 0, 0, 255], 6), "flat again: the same pixel shows the ground (the flat footprint)");
  ok(o.destroyed.children === 1 && near(o.destroyed.roof, [64, 64, 64, 255]), "destroy: the mesh is gone, the map as it is");
} finally { await closeBrowser(b, { port }); }
console.log(fail ? `check-preview-pixi: ${fail} FAILED` : "check-preview-pixi: all ok");
process.exit(fail ? 1 : 0);
