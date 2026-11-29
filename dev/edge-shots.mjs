// node dev/edge-shots.mjs <out dir> [--scene yard|interior] [--video] [--time]
// Steep-edge prototype (dev/edge-quality.md) offline, without Foundry: the module's own filter (filter.mjs MapParallaxFilter) on
// real PIXI 7 (Foundry's copy) in chrome-headless-shell (GPU, ANGLE D3D11), the depth made by the module's own load job
// (depth-io.mjs loadDepth: alignment, clean-up, the scene's saved edit layer) from the scene's own files, served read-only from
// the Data folder by a throwaway local http server. Writes full frames per edge mode (off / walls / ground) for the views below,
// with --video a camera path of frames, with --time GPU time of the whole frame per mode (timer query).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(here, "../../..");
const PIXI_FILE = "C:/Program Files/Foundry Virtual Tabletop/resources/app/node_modules/pixi.js/dist/pixi.min.js";
const args = process.argv.slice(2);
const OUT = path.resolve(args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--scene") ?? "edge-out");
const SCENE = args.includes("--scene") ? args[args.indexOf("--scene") + 1] : "yard";
fs.mkdirSync(OUT, { recursive: true });

// The scenes as the owner's world has them (worlds/invincible scenes "Industrial Yard" / "Warehouse Interior", flags copied).
const SCENES = {
  yard: {
    map: "ai-image-gen/upscale/scene-industrial-yard/industrial-yard-x4-4afdzhex-mx2c3jq1ell.webp",
    depth: "worlds/invincible/maps/depth/industrial-yard_moge3.png",
    edits: { path: "worlds/invincible/moinens-map-parallax/edits/Gy5KMdy6WFHrkdLi-ma0vcl2.2.png", w: 1122, h: 2000 },
    align: null, sceneW: 561, sceneH: 1000, grid: 40,
    // strong lean: strength 1, cap 0.12 (the top of both sliders)
    strength: 1, cap: 0.12,
    views: [
      { name: "yard-a", x: 300, y: 300, zoom: 2.2 },
      { name: "yard-b", x: 300, y: 650, zoom: 2.2 },
      { name: "yard-c", x: 280, y: 880, zoom: 2.2 }
    ],
    path: [[150, 250], [420, 300], [400, 600], [150, 650], [280, 880]], pathZoom: 2.2
  },
  interior: {
    map: "worlds/invincible/maps/warehouse-interior.webp",
    depth: "worlds/invincible/maps/depth/warehouse-interior_moge3.png",
    edits: null, align: null, sceneW: 736, sceneH: 1308, grid: 46, strength: 1, cap: 0.12,
    views: [
      { name: "interior-a", x: 368, y: 330, zoom: 1.8 },
      { name: "interior-b", x: 368, y: 760, zoom: 1.8 },
      { name: "interior-c", x: 368, y: 1100, zoom: 1.8 }
    ],
    path: [[200, 300], [540, 330], [540, 800], [200, 850], [368, 1100]], pathZoom: 1.8
  }
};
const cfg = SCENES[SCENE];

const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const f = u === "/pixi.min.js" ? PIXI_FILE : path.join(DATA, u);
  if (req.method !== "GET" || (!f.startsWith(DATA) && f !== PIXI_FILE) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
  const ext = path.extname(f).toLowerCase();
  const type = { ".mjs": "text/javascript", ".js": "text/javascript", ".png": "image/png", ".webp": "image/webp", ".json": "application/json" }[ext] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// ------------------------------------------------------------------ in the page
const SETUP = async (cfg, W, H) => {
  await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "/pixi.min.js"; s.onload = res; s.onerror = rej; document.head.append(s); });
  const M = "/modules/moinens-map-parallax/scripts/";
  const [F, IO, core] = await Promise.all(["filter.mjs", "depth-io.mjs", "core.mjs"].map((f) => import(M + f)));
  const app = new PIXI.Application({ width: W, height: H, backgroundColor: 0x000000, antialias: false, autoStart: false, preference: "webgl", preserveDrawingBuffer: true });
  document.body.append(app.view);
  const tex = await PIXI.Assets.load("/" + cfg.map);
  const mapW = tex.width, mapH = tex.height;
  const maxTex = app.renderer.gl.getParameter(app.renderer.gl.MAX_TEXTURE_SIZE);
  const canon = core.depthSize(mapW, mapH, "full", maxTex), size = canon;
  const r = await IO.loadDepth({
    url: "/" + cfg.depth, mapW, mapH, w: size.w, h: size.h, align: cfg.align, ground: null, clean: true, light: false, canon,
    edits: cfg.edits ? { url: "/" + cfg.edits.path, w: cfg.edits.w, h: cfg.edits.h } : null
  });
  const base = F.depthBaseTexture(F.stripResource(r.q, r.w, r.h));
  while (!F.uploadStep(app.renderer, base, 1 << 22)) { /* every strip */ }
  const info = { w: r.w, h: r.h, ground: r.ground, hMin: r.hMin, hMax: r.hMax };
  const world = new PIXI.Container();
  app.stage.addChild(world);
  const bg = new PIXI.Sprite(tex);
  bg.width = cfg.sceneW; bg.height = cfg.sceneH;
  world.addChild(bg);
  const fs = { mesh: bg, cx: W / 2, cy: H / 2, kz: 0, cap: 0, light: null };
  const filter = new (F.filterClass())(new PIXI.Texture(base), info, () => fs, null);
  bg.filters = [filter];
  const view = (x, y, zoom) => {
    world.scale.set(zoom); world.position.set(W / 2 - x * zoom, H / 2 - y * zoom);
    fs.kz = core.kFor(cfg.strength, cfg.grid, 1) * zoom; fs.cap = core.capPx(cfg.cap, W, H);
  };
  const ext = app.renderer.gl.getExtension("EXT_disjoint_timer_query_webgl2");
  globalThis.E = {
    info: { ...info, editsError: r.editsError ?? null, mapW, mapH, depthW: r.w, depthH: r.h, timer: !!ext },
    shot(x, y, zoom, mode, jpg = false) { view(x, y, zoom); F.edgeLook.mode = mode; F.edgeLook.strength = 1; app.renderer.render(app.stage); return jpg ? app.view.toDataURL("image/jpeg", 0.93) : app.view.toDataURL("image/png"); },
    async time(x, y, zoom, mode, n) {
      view(x, y, zoom); F.edgeLook.mode = mode; F.edgeLook.strength = 1;
      const gl = app.renderer.gl, out = [];
      for (let i = 0; i < n; i++) {
        const q = gl.createQuery();
        gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
        app.renderer.render(app.stage);
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        gl.flush();
        let k = 0;
        while (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE) && k++ < 400) await new Promise((res) => setTimeout(res, 2));
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) out.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
      }
      out.sort((a, b) => a - b);
      return { med: out[out.length >> 1], p95: out[Math.floor(out.length * 0.95)], n: out.length };
    }
  };
  return E.info;
};

const W = 1600, H = 900;
const { b, port } = await startHeadless({ kind: "mmpx-edge", exe: exeOf("chs"), args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", `--window-size=${W},${H}`, "about:blank"] });
try {
  const s = await session((await firstPage(port)).webSocketDebuggerUrl);
  await s.send("Page.enable");
  await s.send("Page.navigate", { url: ORIGIN + "/modules/moinens-map-parallax/module.json" });
  await new Promise((r) => setTimeout(r, 600));
  const ev = async (expr) => {
    const r = await s.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  await ev(`document.documentElement.innerHTML = "<head></head><body style='margin:0'></body>"`);
  console.log("setup", await ev(`(${SETUP.toString()})(${JSON.stringify(cfg)}, ${W}, ${H})`));
  const save = (file, url) => fs.writeFileSync(path.join(OUT, file), Buffer.from(url.split(",")[1], "base64"));
  for (const v of cfg.views) for (const mode of ["off", "walls", "ground"]) {
    save(`${v.name}_${mode}.png`, await ev(`E.shot(${v.x}, ${v.y}, ${v.zoom}, ${JSON.stringify(mode)})`));
  }
  console.log("stills", cfg.views.map((v) => v.name).join(", "));
  if (args.includes("--time")) {
    const v = cfg.views[0], res = {};
    // (cold first use: the first frame of each mode right after a switch, then the warm median)
    for (const mode of ["off", "walls", "ground", "off", "walls", "ground"]) res[mode] = await ev(`E.time(${v.x}, ${v.y}, ${v.zoom}, ${JSON.stringify(mode)}, 300)`);
    for (const view of cfg.views.slice(1)) for (const mode of ["off", "walls", "ground"]) res[`${view.name}:${mode}`] = await ev(`E.time(${view.x}, ${view.y}, ${view.zoom}, ${JSON.stringify(mode)}, 200)`);
    fs.writeFileSync(path.join(OUT, `time-${SCENE}.json`), JSON.stringify(res, null, 1));
    console.log("time", res);
  }
  if (args.includes("--video")) {
    const P = cfg.path, frames = 150, dir = path.join(OUT, `frames-${SCENE}`);
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < frames; i++) {
      // a smooth path through the points (Catmull-Rom), 5 s at 30 fps
      const t = (i / (frames - 1)) * (P.length - 1), k = Math.min(P.length - 2, Math.floor(t)), u = t - k;
      const p0 = P[Math.max(0, k - 1)], p1 = P[k], p2 = P[k + 1], p3 = P[Math.min(P.length - 1, k + 2)];
      const cr = (a, b2, c, d) => 0.5 * (2 * b2 + (-a + c) * u + (2 * a - 5 * b2 + 4 * c - d) * u * u + (-a + 3 * b2 - 3 * c + d) * u * u * u);
      const x = cr(p0[0], p1[0], p2[0], p3[0]), y = cr(p0[1], p1[1], p2[1], p3[1]);
      for (const mode of ["off", "walls", "ground"]) save(`frames-${SCENE}/${mode}_${String(i).padStart(4, "0")}.jpg`, await ev(`E.shot(${x}, ${y}, ${cfg.pathZoom}, ${JSON.stringify(mode)}, true)`));
    }
    console.log("video frames", frames);
  }
  s.close();
} finally { await closeBrowser(b, { port }); server.close(); }
