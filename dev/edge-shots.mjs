// node dev/edge-shots.mjs <out dir> [--scene yard|interior] [--modes off,on] [--damage] [--video [--path "x,y;x,y" --frames N --zoom Z]] [--time]
//   [--light "x,y;x,y" [--light-flags '{"lightStrength":0.6,"lightShade":0}']] [--strength S] [--view "x,y,zoom"]
//   --light: the cursor light on (default settings, or the scene flags given), one still per view x mode x light point (screen px)
// Steep-edge prototype (dev/edge-quality.md) offline, without Foundry: the module's own filter (filter.mjs MapParallaxFilter) on
// real PIXI 7 (Foundry's copy) in chrome-headless-shell (GPU, ANGLE D3D11), the depth made by the module's own load job
// (depth-io.mjs loadDepth: alignment, clean-up, the scene's saved edit layer) from the scene's own files, served read-only from
// the Data folder by a throwaway local http server. Writes full frames per mode (off = stretched, on = the steep-edge look) for
// the views below, with --video a camera path of frames, with --time GPU time of the whole frame per mode (timer query).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHeadless, closeBrowser, session, firstPage, exeOf } from "../../moinen-maps/dev/lib/browser.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(here, "../../..");
const PIXI_FILE = "C:/Program Files/Foundry Virtual Tabletop/resources/app/node_modules/pixi.js/dist/pixi.min.js";
const args = process.argv.slice(2);
const OUT = path.resolve(args.find((a, i) => !a.startsWith("--") && !String(args[i - 1]).startsWith("--")) ?? "edge-out");
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const SCENE = opt("--scene", "yard");
const MODES = opt("--modes", "off,on").split(",");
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
    path: [[150, 250], [420, 300], [400, 600], [150, 650], [280, 880]], pathZoom: 2.2,
    // --damage: a stand-in for moinen-maps' destruction layer (drape.mjs: one tile filter in container mode over the scene depth):
    // procedural rubble discs (scene px) drawn into one container, and the depth under them flattened to the ground ("flat",
    // level 2) or dug into a pit ("pit", level 3, drape-core holeByte: PIT_DEPTH 0.2, smoothstep bowl); "none" = rubble only
    damage: {
      discs: [
        { x: 72, y: 520, r: 26, kind: "flat" }, { x: 112, y: 566, r: 22, kind: "pit" }, { x: 60, y: 428, r: 18, kind: "none" },
        { x: 470, y: 560, r: 24, kind: "pit" }, { x: 445, y: 600, r: 20, kind: "none" }
      ],
      views: [{ name: "dmg-a", x: 300, y: 650, zoom: 2.2 }, { name: "dmg-b", x: 300, y: 300, zoom: 2.2 }, { name: "dmg-c", x: 250, y: 560, zoom: 2.2 }]
    }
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
  const M = "/modules/moinens-map-parallax/scripts/", AG = "/modules/moinens-ai-gen/scripts/";
  // ai-gen's libraries (required; in Foundry they come through its api.parallaxLib / api.imgLib)
  const { useLibs } = await import(M + "aigen.mjs");
  useLibs({ parallax: { ...(await import(AG + "parallax/parallax-march.mjs")), ...(await import(AG + "parallax/gl-warm.mjs")) }, img: await import(AG + "img/img-lib.mjs"), imgUrl: AG + "img/img-lib.mjs" });
  const [F, IO, core, LI] = await Promise.all(["filter.mjs", "depth-io.mjs", "core.mjs", "light.mjs"].map((f) => import(M + f)));
  const app = new PIXI.Application({ width: W, height: H, backgroundColor: 0x000000, antialias: false, autoStart: false, preference: "webgl", preserveDrawingBuffer: true });
  document.body.append(app.view);
  const tex = await PIXI.Assets.load("/" + cfg.map);
  const mapW = tex.width, mapH = tex.height;
  const maxTex = app.renderer.gl.getParameter(app.renderer.gl.MAX_TEXTURE_SIZE);
  const canon = core.depthSize(mapW, mapH, "full", maxTex), size = canon;
  const r = await IO.loadDepth({
    url: "/" + cfg.depth, mapW, mapH, w: size.w, h: size.h, align: cfg.align, ground: null, clean: true, light: !!cfg.light, canon,
    edits: cfg.edits ? { url: "/" + cfg.edits.path, w: cfg.edits.w, h: cfg.edits.h } : null
  });
  let hMin = r.hMin;
  if (cfg.withDamage) {
    // the destruction stand-in's depth: flatten / pit under the discs (drape-core holeByte), before the upload
    const gq = Math.round(r.ground * 255);
    for (const dsc of cfg.damage.discs) {
      if (dsc.kind === "none") continue;
      const cx = (dsc.x / cfg.sceneW) * r.w, cy = (dsc.y / cfg.sceneH) * r.h, rr = (dsc.r / cfg.sceneW) * r.w;
      for (let y = Math.max(0, Math.floor(cy - rr)); y <= Math.min(r.h - 1, Math.ceil(cy + rr)); y++) for (let x = Math.max(0, Math.floor(cx - rr)); x <= Math.min(r.w - 1, Math.ceil(cx + rr)); x++) {
        const dd = Math.hypot(x - cx, y - cy) / rr;
        if (dd > 1) continue;
        const i = y * r.w + x;
        if (dsc.kind === "flat") r.q[i] = Math.min(r.q[i], gq);
        else { const sv = Math.min(1, (1 - dd) * 3), e = sv * sv * (3 - 2 * sv); r.q[i] = Math.min(r.q[i], Math.max(0, gq - Math.round(0.2 * 255 * e))); }
      }
      if (dsc.kind === "pit") hMin = Math.min(hMin, Math.max(0, gq - Math.round(0.2 * 255)) / 255);
    }
  }
  const base = F.depthBaseTexture(F.stripResource(r.q, r.w, r.h));
  while (!F.uploadStep(app.renderer, base, 1 << 22)) { /* every strip */ }
  const info = { w: r.w, h: r.h, ground: r.ground, hMin, hMax: r.hMax };
  const world = new PIXI.Container();
  app.stage.addChild(world);
  const bg = new PIXI.Sprite(tex);
  bg.width = cfg.sceneW; bg.height = cfg.sceneH;
  world.addChild(bg);
  const fs = { mesh: bg, cx: W / 2, cy: H / 2, kz: 0, cap: 0, light: null };
  let slopeTex = null;
  if (cfg.light) {
    const sb = F.depthBaseTexture(F.stripResource(r.g, r.w, r.h, 2));
    while (!F.uploadStep(app.renderer, sb, 1 << 22)) { /* every strip */ }
    slopeTex = new PIXI.Texture(sb);
  }
  const filter = new (F.filterClass())(new PIXI.Texture(base), info, () => fs, slopeTex);
  bg.filters = [filter];
  if (cfg.withDamage) {
    // procedural rubble (seeded): chunks of grey / brown / dark polygons in each disc, one container, one tile filter (container
    // mode) fed with the background's screen -> map uv mapping, as drape.mjs does
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const dmg = new PIXI.Container(), g = new PIXI.Graphics();
    const cols = [0x6b6259, 0x8a8174, 0x4a443e, 0x9c8f7c, 0x3a3532, 0x7a6a55, 0xb0a48f];
    for (const dsc of cfg.damage.discs) {
      g.beginFill(0x2e2a27, 0.85).drawCircle(dsc.x, dsc.y, dsc.r * 0.95).endFill();
      for (let k = 0; k < dsc.r * 9; k++) {
        const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * dsc.r, cx = dsc.x + Math.cos(a) * rr, cy = dsc.y + Math.sin(a) * rr, sz = 1 + rnd() * 3.5;
        const pts = []; for (let v = 0; v < 5; v++) { const b = (v / 5) * Math.PI * 2 + rnd() * 0.8; pts.push(cx + Math.cos(b) * sz * (0.6 + rnd() * 0.6), cy + Math.sin(b) * sz * (0.6 + rnd() * 0.6)); }
        g.beginFill(cols[Math.floor(rnd() * cols.length)]).drawPolygon(pts).endFill();
      }
    }
    dmg.addChild(g);
    world.addChild(dmg);
    const tfs = () => {
      const inv = bg.worldTransform.clone().invert(), o = tex.orig ?? tex;
      const M = new PIXI.Matrix(inv.a / o.width, inv.b / o.height, inv.c / o.width, inv.d / o.height, inv.tx / o.width, inv.ty / o.height);
      return { ...fs, s2m: M, texPerPx: info.w / (Math.hypot(bg.worldTransform.a, bg.worldTransform.b) * o.width) };
    };
    const tf = new (F.tileFilterClass())(new PIXI.Texture(base), info, tfs, null);
    tf.container = true;
    dmg.filters = [tf];
  }
  const view = (x, y, zoom) => {
    world.scale.set(zoom); world.position.set(W / 2 - x * zoom, H / 2 - y * zoom);
    fs.kz = core.kFor(cfg.strength, cfg.grid, 1) * zoom; fs.cap = core.capPx(cfg.cap, W, H);
    world.updateTransform();
  };
  // the cursor light at screen point (lx, ly) (main.mjs lightState: the default light of the scene)
  const lightAt = (lx, ly, zoom) => { fs.light = lx === null ? null : { x: lx, y: ly, ...LI.lightUniforms(LI.cleanLight({ ...cfg.lightFlags, light: true }), cfg.grid, zoom, 1) }; };
  const ext = app.renderer.gl.getExtension("EXT_disjoint_timer_query_webgl2");
  // "off": the plain stretched edge (before); "on": the steep-edge look (the client switch, edge-core.mjs)
  const setMode = (mode) => { F.edgeLook.on = mode !== "off"; };
  // every program variant (background / tile x light / plain) compiled and linked on this GPU
  const compile = () => {
    const gl = app.renderer.gl, out = {};
    for (const light of [false, true]) for (const tile of [false, true]) {
      const sh = (type, src) => { const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); return o; };
      const v = sh(gl.VERTEX_SHADER, tile ? F.VS_TILE : F.VS), f = sh(gl.FRAGMENT_SHADER, F.fragmentSource(light, tile));
      const p = gl.createProgram(); gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
      out[`${tile ? "tile" : "bg"}${light ? "+light" : ""}`] = gl.getProgramParameter(p, gl.LINK_STATUS) ? "ok" : (gl.getShaderInfoLog(f) || gl.getProgramInfoLog(p));
    }
    return out;
  };
  globalThis.E = {
    compile,
    info: { ...info, editsError: r.editsError ?? null, mapW, mapH, depthW: r.w, depthH: r.h, timer: !!ext },
    shot(x, y, zoom, mode, jpg = false, lx = null, ly = null) { view(x, y, zoom); setMode(mode); if (cfg.light) lightAt(lx, ly, zoom); app.renderer.render(app.stage); return jpg ? app.view.toDataURL("image/jpeg", 0.93) : app.view.toDataURL("image/png"); },
    async time(x, y, zoom, mode, n, raw = false) {
      view(x, y, zoom); setMode(mode);
      const gl = app.renderer.gl, out = [];
      for (let i = 0; i < n; i++) {
        const q = gl.createQuery();
        // (10 frames back to back per query: the GPU stays busy and clocked up; the time is per frame)
        gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
        for (let k = 0; k < 10; k++) app.renderer.render(app.stage);
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        gl.flush();
        let k = 0;
        while (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE) && k++ < 400) await new Promise((res) => setTimeout(res, 2));
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) out.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e7);
        gl.deleteQuery(q);
      }
      if (raw) return out;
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
  const DAMAGE = args.includes("--damage");
  if (DAMAGE && !cfg.damage) throw new Error(`no --damage stand-in for scene ${SCENE}`);
  const LIGHTS = args.includes("--light") ? opt("--light").split(";").map((q) => q.split(",").map(Number)) : null;
  cfg.lightFlags = JSON.parse(opt("--light-flags", "{}"));
  if (args.includes("--strength")) cfg.strength = Number(opt("--strength"));
  if (args.includes("--view")) { const [x, y, zoom] = opt("--view").split(",").map(Number); cfg.views = [{ name: `${SCENE}-v`, x, y, zoom }]; }
  console.log("setup", await ev(`(${SETUP.toString()})(${JSON.stringify({ ...cfg, withDamage: DAMAGE, light: !!LIGHTS })}, ${W}, ${H})`));
  console.log("compile", await ev("E.compile()"));
  const save = (file, url) => fs.writeFileSync(path.join(OUT, file), Buffer.from(url.split(",")[1], "base64"));
  for (const v of DAMAGE ? cfg.damage.views : cfg.views) for (const mode of MODES) {
    if (!LIGHTS) save(`${v.name}_${mode}.png`, await ev(`E.shot(${v.x}, ${v.y}, ${v.zoom}, ${JSON.stringify(mode)})`));
    else for (const [lx, ly] of LIGHTS) save(`${v.name}_${mode}_L${lx}-${ly}.png`, await ev(`E.shot(${v.x}, ${v.y}, ${v.zoom}, ${JSON.stringify(mode)}, false, ${lx}, ${ly})`));
  }
  console.log("stills", (DAMAGE ? cfg.damage.views : cfg.views).map((v) => v.name).join(", "));
  if (args.includes("--time")) {
    // the GPU idles at low clocks between jobs: warm it up, then alternate the modes in short blocks per view (a clock change
    // hits every mode alike) and take the median / p95 of all frames of each mode
    const v0 = cfg.views[0];
    await ev(`E.time(${v0.x}, ${v0.y}, ${v0.zoom}, ${JSON.stringify(MODES[0])}, 300)`);
    const res = {};
    for (const view of cfg.views) {
      const all = Object.fromEntries(MODES.map((m) => [m, []]));
      for (let round = 0; round < 8; round++) for (const mode of MODES) all[mode].push(...(await ev(`E.time(${view.x}, ${view.y}, ${view.zoom}, ${JSON.stringify(mode)}, 40, true)`)));
      for (const mode of MODES) {
        const a = all[mode].sort((x, y) => x - y);
        res[`${view.name}:${mode}`] = { med: +a[a.length >> 1].toFixed(4), p95: +a[Math.floor(a.length * 0.95)].toFixed(4), n: a.length };
      }
    }
    fs.writeFileSync(path.join(OUT, `time-${SCENE}.json`), JSON.stringify(res, null, 1));
    console.log("time", res);
  }
  if (args.includes("--video")) {
    // (--path "x,y;x,y;..." --frames N --zoom Z: an own camera path, e.g. a slow pan over one edge to look for flicker)
    const P = args.includes("--path") ? opt("--path").split(";").map((q) => q.split(",").map(Number)) : cfg.path;
    const frames = Number(opt("--frames", 150)), zoom = Number(opt("--zoom", cfg.pathZoom)), dir = path.join(OUT, `frames-${SCENE}`);
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < frames; i++) {
      // a smooth path through the points (Catmull-Rom), 5 s at 30 fps
      const t = (i / (frames - 1)) * (P.length - 1), k = Math.min(P.length - 2, Math.floor(t)), u = t - k;
      const p0 = P[Math.max(0, k - 1)], p1 = P[k], p2 = P[k + 1], p3 = P[Math.min(P.length - 1, k + 2)];
      const cr = (a, b2, c, d) => 0.5 * (2 * b2 + (-a + c) * u + (2 * a - 5 * b2 + 4 * c - d) * u * u + (-a + 3 * b2 - 3 * c + d) * u * u * u);
      const x = cr(p0[0], p1[0], p2[0], p3[0]), y = cr(p0[1], p1[1], p2[1], p3[1]);
      for (const mode of MODES) save(`frames-${SCENE}/${mode}_${String(i).padStart(4, "0")}.jpg`, await ev(`E.shot(${x}, ${y}, ${zoom}, ${JSON.stringify(mode)}, true)`));
    }
    console.log("video frames", frames);
  }
  s.close();
} finally { await closeBrowser(b, { port }); server.close(); }
