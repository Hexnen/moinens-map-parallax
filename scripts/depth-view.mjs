// Depth preview on the map (dev/depth-paint.md §4.2, phase 1): loaded only when a GM turns the preview on (depth-layer.mjs).
// One mesh over the background map in the primary group (above the map and floor tiles, under drawings and tokens) with its
// own small shader reading the view's depth texture (the same R8 texture the parallax reads, no copy). Nothing is added to the
// parallax program. With the parallax on (and the preview's "lean" option), the mesh carries one tile filter in container
// mode (filter.mjs, the plain tile program, no light), so the colours lean with the roofs they describe; flat otherwise, i.e.
// exactly the texels a brush would paint (phase 2). Per frame: a few uniform writes in sync() (main.mjs prerender); preview
// off = this file is never imported and nothing is drawn.
import { VIEW_MODES, RAMP_GLSL, BAND_HI, contourStep, cleanView } from "./depth-view-core.mjs";
import { capPx } from "./core.mjs";
import { tilePadding } from "./tiles.mjs";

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

// uMode: 1 gray, 2 ramp, 3 contours (over gray, blended with the map), 4 ground band. Output premultiplied.
export const FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uDepth;
uniform int uMode;
uniform int uRamp;
uniform float uBlend;
uniform float uGround;
uniform float uHMax;
uniform float uStep;
${RAMP_GLSL}
const vec3 PIT = vec3(0.15, 0.40, 1.0);
// a line of about w px around each integer of x (constant width at every zoom)
float line(float x, float w){
  float fw = max(fwidth(x), 1e-6);
  float d = abs(fract(x + 0.5) - 0.5) / fw;
  return 1.0 - smoothstep(0.5 * w, 0.5 * w + 1.0, d);
}
void main(void){
  float h = texture(uDepth, vUv).r;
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
    uDepth: v.depthTex, uMode: 1, uRamp: 0, uBlend: 0.6, uGround: v.info.ground, uHMax: v.info.hMax, uStep: 0.1
  });
  const mesh = new PIXI.Mesh(geometry, shader);
  mesh.name = "mmpx-depth-preview";
  mesh.eventMode = "none";
  mesh.sortLayer = SORT_LAYER;
  mesh.sort = 0;
  let opts = cleanView(null), bg = null, geoKey = "", filter = null, linked = false, ready = false, frames = 0, dead = false;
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
    if (mesh.parent !== m.parent) { m.parent.addChild(mesh); bg = null; }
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
    opts = cleanView(o);
    u.uMode = Math.max(1, VIEW_MODES.indexOf(opts.mode));
    u.uRamp = opts.ramp === "viridis" ? 1 : 0;
    u.uBlend = opts.blend;
    u.uStep = Math.max(1e-4, contourStep(opts, v.info, host.distance()).h);
    mesh.visible = ready && opts.mode !== "off";
  }

  /** Before each render: placement (every 30 frames), the lean filter on / off with the parallax, the depth's range. */
  function sync() {
    if (dead) return;
    if (frames++ % 30 === 0 || !mesh.parent) place();
    u.uGround = v.info.ground; u.uHMax = v.info.hMax;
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
    try { mesh.parent?.removeChild(mesh); } catch { /* gone */ }
    try { mesh.filters = null; filter?.destroy(); } catch { /* gone */ }
    try { mesh.destroy(); geometry.destroy(); shader.destroy(); } catch { /* gone */ }
  }

  function status() {
    return { mode: opts.mode, placed: !!mesh.parent, visible: mesh.visible, ready, lean: !!mesh.filters?.length, linked, elevation: mesh.elevation, sortLayer: SORT_LAYER, step: u.uStep };
  }

  place();
  return { set, sync, destroy, status, mesh };
}
