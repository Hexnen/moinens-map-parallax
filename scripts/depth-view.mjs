// Depth preview on the map (dev/depth-paint.md §4.2, phase 1): loaded only when a GM turns the preview on (depth-layer.mjs).
// One mesh over the background map in the primary group (above the map and floor tiles, under drawings and tokens) with its
// own small shader reading the view's depth texture (the same R8 texture the parallax reads, no copy). Nothing is added to the
// parallax program. With the parallax on (and the preview's "lean" option), the mesh carries one tile filter in container
// mode (filter.mjs, the plain tile program, no light), so the colours lean with the roofs they describe; flat otherwise, i.e.
// exactly the texels a brush would paint (phase 2). Per frame: a few uniform writes in sync() (main.mjs prerender); preview
// off = this file is never imported and nothing is drawn.
import { VIEW_MODES, RAMP_GLSL, BAND_HI, contourStep, cleanView, TOP_Z } from "./depth-view-core.mjs";
import { capPx } from "./core.mjs";
import { tilePadding } from "./tiles.mjs";
import { stripResource, depthBaseTexture, uploadStep } from "./filter.mjs";
import { RELIEF_SQUARES } from "./light.mjs";

/** primary group sort layer: above tiles (500), under drawings (600) and tokens (700) at the map's elevation */
const SORT_LAYER = 550;

export const VS = `#version 300 es
in vec2 aVertexPosition;
in vec2 aUvs;
uniform mat3 projectionMatrix;
uniform mat3 translationMatrix;
out vec2 vUv;
void main(void){
  vUv = aUvs;
  gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
}`;

// uMode: 1 gray, 2 ramp, 3 contours (over gray, blended with the map), 4 ground band, 5 difference (phase 2: the GM's edits,
// red = raised, blue = lowered, from the paint session's R8 texture, 128 = unchanged), 6 clean-up (phase 3: red = the clean-up
// took height away, blue = it filled in; an R8 texture from the worker's "cleanDiff" job, same colours as 5), 7 shade (phase 3:
// a grey relief from the depth's own slopes, lit from the north-west; uShadeK = texels to height px). Output premultiplied.
export const FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uDepth;
uniform float uLo;            // the live code's bottom (filter.mjs H: height = mix(uLo, 1, byte))
uniform int uMode;
uniform int uRamp;
uniform float uBlend;
uniform float uGround;
uniform float uHMax;
uniform float uStep;
uniform sampler2D uDiff;
uniform int uHasDiff;
uniform vec2 uTexel;
uniform float uShadeK;
${RAMP_GLSL}
float D(vec2 uv){ return mix(uLo, 1.0, texture(uDepth, uv).r); }
const vec3 PIT = vec3(0.15, 0.40, 1.0);
// a line of about w px around each integer of x (constant width at every zoom)
float line(float x, float w){
  float fw = max(fwidth(x), 1e-6);
  float d = abs(fract(x + 0.5) - 0.5) / fw;
  return 1.0 - smoothstep(0.5 * w, 0.5 * w + 1.0, d);
}
void main(void){
  if (uMode == 7) {
    // central differences over 2 texels (linear filtering: the 8-bit steps blur a little), Lambert from the north-west, 45 deg up
    float hl = D(vUv - vec2(uTexel.x, 0.0)), hr = D(vUv + vec2(uTexel.x, 0.0));
    float hu = D(vUv - vec2(0.0, uTexel.y)), hd = D(vUv + vec2(0.0, uTexel.y));
    vec3 n = normalize(vec3((hl - hr) * uShadeK, (hu - hd) * uShadeK, 2.0));
    float l = clamp(dot(n, normalize(vec3(-1.0, -1.0, 1.4))), 0.0, 1.0);
    float h0 = D(vUv);
    vec3 c = vec3(0.18 + 0.82 * l);
    if (h0 < uGround - 0.5 / 255.0) c = mix(c, PIT, 0.45);
    fragColor = vec4(c * uBlend, uBlend);
    return;
  }
  if (uMode == 5 || uMode == 6) {
    if (uHasDiff == 0) { fragColor = vec4(0.0); return; }
    float dd = (texture(uDiff, vUv).r * 255.0 - 128.0) / 127.0, m = abs(dd);
    float a = uBlend * clamp(m * 6.0, 0.0, 1.0);
    vec3 c = dd > 0.0 ? mix(vec3(1.0, 0.72, 0.62), vec3(0.85, 0.05, 0.05), clamp(m, 0.0, 1.0))
                      : mix(vec3(0.66, 0.8, 1.0), vec3(0.05, 0.25, 0.95), clamp(m, 0.0, 1.0));
    fragColor = vec4(c * a, a);
    return;
  }
  float h = D(vUv);
  float x = h - uGround;
  float t = clamp(x / max(uHMax - uGround, 1.0 / 255.0), 0.0, 1.0);
  const float EPS = 0.5 / 255.0;
  vec3 c;
  if (uMode == 2) c = uRamp == 1 ? viridis(t) : turbo(t);
  else if (uMode == 4) {
    if (abs(x) < EPS) c = vec3(0.16, 0.72, 0.30);          // the ground exactly
    else if (x < 0.0) c = PIT;                              // below the ground
    else if (x <= ${BAND_HI.toFixed(3)}) c = vec3(1.0, 0.82, 0.10);  // the clean-up's floor band
    else c = vec3(0.25 + 0.6 * t);
  }
  else c = vec3(t);
  if (uMode != 4 && x < -EPS) c = mix(c, PIT, 0.6);
  vec4 o = vec4(c * uBlend, uBlend);
  if (uMode == 3) {
    // levels every uStep from the ground, shifted by half an 8-bit step so a plateau (the ground, a flat roof) never sits on one
    float k = (x - EPS) / uStep;
    float minor = line(k, 1.0) * 0.75, major = line(k / 5.0, 2.2) * 0.95;
    float la = max(minor, major);
    vec3 lc = major >= minor ? vec3(1.0, 0.55, 0.10) : vec3(0.04);
    o = vec4(lc * la, la) + o * (1.0 - la);
  }
  fragColor = o;
}`;

/**
 * The preview of view `v` (main.mjs). `host` = { background(), frameState, tileFilterClass, program, warmProgram, distance() }.
 * set(options) takes the preview's options (depth-view-core cleanView); sync() runs before each render; destroy().
 */
export function createPreview(host, v) {
  const r = canvas.app.renderer;
  const geometry = new PIXI.Geometry()
    .addAttribute("aVertexPosition", new Float32Array(8), 2)
    .addAttribute("aUvs", new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2)
    .addIndex([0, 1, 2, 0, 2, 3]);
  const shader = PIXI.Shader.from(VS, FS, {
    uDepth: v.depthTex, uLo: v.info.lo ?? 0, uMode: 1, uRamp: 0, uBlend: 0.6, uGround: v.info.ground, uHMax: v.info.hMax, uStep: 0.1, uDiff: v.depthTex, uHasDiff: 0,
    uTexel: new Float32Array([1 / v.info.w, 1 / v.info.h]), uShadeK: 1
  });
  const mesh = new PIXI.Mesh(geometry, shader);
  mesh.name = "mmpx-depth-preview";
  mesh.eventMode = "none";
  mesh.sortLayer = SORT_LAYER;
  mesh.sort = 0;
  let opts = cleanView(null), bg = null, geoKey = "", filter = null, linked = false, ready = false, frames = 0, dead = false;
  // the clean-up preview's texture (phase 3): asked of the worker the first time the mode shows, sent up in strips
  const clean = { state: "", base: null, tex: null, error: "", ms: 0 };
  const u = shader.uniforms;
  mesh.visible = false;

  // the preview's own program links in the background (a first use would compile it inside a frame): the mesh shows once it
  // is linked; the lean filter's program likewise, the preview stays flat until then
  host.warmProgram(r, shader.program, () => !dead).catch(() => false).finally(() => { ready = true; mesh.visible = !dead && opts.mode !== "off"; });
  host.warmProgram(r, host.program(false, true), () => !dead).catch(() => false).finally(() => { linked = true; });

  /** Lay the mesh exactly over the background mesh (its texture rect, offsets, rotation; same parent). */
  function place() {
    const m = host.background();
    if (!m || m.destroyed || !m.parent) return false;
    // under the tokens: next to the map (sorted by sortLayer); above everything: the interface group just over the token layer
    // (TOP_Z; v14 draws the token pictures again there, live: under it they showed through) and under the Depth layer itself
    // (the brush ring, DepthLayer zIndex). Both groups draw in scene coordinates, so the map's local transform places it in either.
    const host2 = opts.top ? canvas.interface ?? m.parent : m.parent;
    if (mesh.parent !== host2) { mesh.parent?.removeChild(mesh); host2.addChild(mesh); mesh.zIndex = host2 === m.parent ? 0 : TOP_Z; bg = null; }
    const o = m._texture?.orig ?? m.texture?.orig, lt = m.localTransform ?? m.transform?.localTransform;
    if (!o?.width || !lt) return false;
    const ax = m.anchor?.x ?? 0, ay = m.anchor?.y ?? 0;
    const key = `${lt.a},${lt.b},${lt.c},${lt.d},${lt.tx},${lt.ty},${o.width},${o.height},${ax},${ay}`;
    if (bg === m && key === geoKey) return true;
    bg = m; geoKey = key;
    const buf = geometry.getBuffer("aVertexPosition"), d = buf.data;
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (let i = 0; i < 4; i++) {
      const p = lt.apply(new PIXI.Point((corners[i][0] - ax) * o.width, (corners[i][1] - ay) * o.height));
      d[i * 2] = p.x; d[i * 2 + 1] = p.y;
    }
    buf.update();
    mesh.elevation = m.elevation ?? 0;
    if (m.parent.sortDirty !== undefined) m.parent.sortDirty = true;
    return true;
  }

  function set(o) {
    const wasTop = opts.top;
    opts = cleanView(o);
    if (wasTop !== opts.top) place();
    u.uMode = Math.max(1, VIEW_MODES.indexOf(opts.mode));
    u.uRamp = opts.ramp === "viridis" ? 1 : 0;
    u.uBlend = opts.blend;
    u.uStep = Math.max(1e-4, contourStep(opts, v.info, host.distance()).h);
    mesh.visible = ready && opts.mode !== "off";
    if (opts.mode === "clean") wantClean();
  }

  /** The clean-up's difference of this view's depth (worker "cleanDiff": the file decoded again, before - after the clean-up). */
  function wantClean() {
    if (clean.state || !v.loadArgs) return;
    clean.state = "loading";
    const t0 = performance.now();
    host.runJob("cleanDiff", v.loadArgs).then((r) => {
      if (dead) return;
      if (r.w !== v.info.w || r.h !== v.info.h) throw new Error("size");
      clean.base = depthBaseTexture(stripResource(r.d, r.w, r.h));
      clean.tex = new PIXI.Texture(clean.base);
      clean.state = "upload"; clean.none = !!r.none; clean.ms = performance.now() - t0;
    }).catch((e) => { if (!dead) { clean.state = "error"; clean.error = String(e?.message ?? e); console.warn("moinens-map-parallax | clean-up preview", e); } });
  }

  /** Before each render: placement (every 30 frames), the lean filter on / off with the parallax, the depth's range. */
  function sync() {
    if (dead) return;
    if (frames++ % 30 === 0 || !mesh.parent) place();
    u.uGround = v.info.ground; u.uHMax = v.info.hMax; u.uLo = v.info.lo ?? 0;
    let dt = opts.mode === "diff" ? v.paint?.diffTexture() ?? null : null;
    if (opts.mode === "clean" && clean.state === "upload") {
      uploadStep(r, clean.base, 1 << 19);
      if (clean.base.resource.done) clean.state = "ready";
    }
    if (opts.mode === "clean" && clean.state === "ready") dt = clean.tex;
    u.uHasDiff = dt ? 1 : 0;
    u.uDiff = dt ?? v.depthTex;
    if (opts.mode === "shade") {
      // texels -> the same px as the map's width: a height unit is RELIEF_SQUARES squares (x2: a readable relief)
      const m = host.background(), sceneW = m?._texture?.orig?.width ? Math.abs(m.localTransform?.a ?? 1) * m._texture.orig.width : 0;
      u.uShadeK = sceneW > 0 ? (2 * RELIEF_SQUARES * (canvas.dimensions?.size ?? 100) * v.info.w) / sceneW : 50;
    }
    const lean = opts.lean && linked && !!v.filter && (v.d.parallax || v.parLin > 0);
    if (lean) {
      if (!filter) {
        filter = new (host.tileFilterClass())(v.depthTex, v.info, host.frameState, null);
        filter.container = true;
      }
      filter.padding = tilePadding(capPx(v.d.cap, r.screen.width, r.screen.height));
      if (mesh.filters?.[0] !== filter) mesh.filters = [filter];
    } else if (mesh.filters) mesh.filters = null;
  }

  function destroy() {
    dead = true;
    try { clean.tex?.destroy(); clean.base?.destroy(); } catch { /* gone */ }
    try { mesh.parent?.removeChild(mesh); } catch { /* gone */ }
    try { mesh.filters = null; filter?.destroy(); } catch { /* gone */ }
    try { mesh.destroy(); geometry.destroy(); shader.destroy(); } catch { /* gone */ }
  }

  function status() {
    return { clean: { state: clean.state, none: !!clean.none, ms: clean.ms, error: clean.error }, mode: opts.mode, top: opts.top, group: mesh.parent === canvas.interface ? "interface" : "primary", placed: !!mesh.parent, visible: mesh.visible, ready, lean: !!mesh.filters?.length, linked, elevation: mesh.elevation, sortLayer: SORT_LAYER, step: u.uStep };
  }

  place();
  return { set, sync, destroy, status, mesh };
}
