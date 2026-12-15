// Tilt-shift (miniature / selective focus) on the whole scene, per client. The two choices (source of the focus, strength of the
// look), the old presets and the model: tiltshift-core.mjs.
//
// Where: one filter on canvas.primary (Foundry's PrimaryCanvasGroup, a CachedContainer): what it renders into its texture is the
// map (with this module's parallax and light), tiles, drawings, tokens' images, weather and every other module's primary-group
// meshes (moinen-maps' damage, weather ground and puddles, the map edge glow). The lighting and the fog read that texture, so they
// see the same blurred picture; their own shapes, the grid, token borders / bars / names, rulers, templates and the HTML UI are
// drawn by other groups and stay sharp.
// How: three passes, all in the filter's apply: (1) at half (light quality: quarter) resolution, horizontal blur with the blur size
// of every pixel computed here (focus band / spot, the map's height there); (2) vertical blur, the blur size kept in alpha; both weigh
// each tap by what is drawn there (FRAG_BLUR: no dark seam where primary is empty past the map); (3) at full resolution, the sharp picture and the blurred one mixed by that size, plus the strength's colour (saturation, contrast).
// The vignette is not in that filter: it darkens the WHOLE screen (owner 2026-12-04), so it is a multiply quad over the board
// (VignetteQuad below), the rendered group's child right under the interface: over primary, the lighting, the fog and anything
// another module draws outside primary (moinens-map-edge-glow's margin past the canvas rectangle and over the fog), under the
// grid, token borders / bars / names, rulers and the HTML UI. Nothing is darkened twice: primary's filter has no vignette. Highlights can weigh more in the blur (bokeh glows), the horizontal blur can be wider (anamorphic).
// Settings: world source (off / Camera / Mouse / Token) and strength (Minimal / Gentle / Medium / Strong / Cinematic), each overridden per scene
// (Parallax tab); old stored presets are read as they are and rewritten once by the GM at ready (migrate()).
// Programs: linked in the background by the shared moinen-glwarm warm-up (filter.mjs warmProgram) before the filter goes on.
// Every change (source, strength, on / off, scene, focus) eases: the numbers over TRANS_MS, the focus point and its height follow smoothly.
import { VS, warmProgram, stripResource, depthBaseTexture } from "./filter.mjs";
import { follow } from "./light.mjs";
import { screenToUv } from "./tiles.mjs";
import { settingGet } from "./sync/settings.mjs";
import { esc } from "./util.mjs";
import {
  TILT_FLAG, TILT_KEY, TILT_DEFAULT, TILT_STRENGTH_FLAG, TILT_STRENGTH_KEY, TILT_STRENGTH_DEFAULT, TILT_OPT_OUT_KEY, TILT_OFF_KEY, TRANS_MS, QUALITY,
  MAX_TAPS, TAP_SIGMAS, DEPTH_SHARE, SOURCES, SOURCE_IDS, STRENGTHS, STRENGTH_IDS, LEGACY, LEGACY_IDS, WORLD_CHOICES, SCENE_CHOICES, SCENE_STRENGTHS,
  decideTilt, worldChoice, lookId, migrateWorld, migrateSceneFlag, paramsOf, neutralOf, mixParams, sigmaMax, axisOf, sceneChoice, ease,
  handoverTarget, subjectBandPx, softHeight, softAt, SOFT_SQUARES, TILT_ZOOM_FLAG, TILT_ZOOM_KEY, ZOOM_CHOICES, ZOOM_TAU, zoomRows, zoomScale, zoomChoice, decideZoom
} from "./tiltshift-core.mjs";
import { apply, unapply, carry, clampToScreen, stageMatrix, copyM, cameraNow, CUT_SHARE, EDGE_SHARE } from "./virtual-cursor-core.mjs";

/** Seconds of the focal plane's height follow (rack focus onto a roof / back to the ground). */
const RACK_TAU = 0.3;
/** Dilation of the height lookup (share of the full sigma): a raised thing's blur spreads a little over the ground around it. */
const DILATE = 0.4;
/** ms after which a link that has not finished is left to PIXI (it compiles on first use, as it always did). */
const LINK_TIMEOUT_MS = 8000;
/** ms between two rebuilds of the softened height while the depth changes (a GM painting it). */
const SOFT_REBUILD_MS = 250;

// the blur size at screen px s (0..1 of the full sigma): tiltshift-core.mjs cocAt, plus the parallax's lean (the height of the surface
// this pixel shows: one step of its search) and a small dilation of the height
const COC_GLSL = `
uniform vec2 uFocus;          // focus point (screen px)
uniform vec2 uAxis;           // band: unit "far" direction
uniform float uBandPx;        // sharp half-width / radius (screen px)
uniform float uRampPx;        // from there to the full blur (screen px)
uniform float uSpot;          // 0 band .. 1 spot
uniform float uAspect;        // spot: width / height
uniform float uDepthK;        // screen px of focus distance per height unit (0: the map's heights are not used)
uniform float uFocusH;        // the focal plane's height (depth units)
uniform sampler2D uDepth;     // the scene's depth (main.mjs view), height = mix(uLo, 1, byte)
uniform mat3 uS2M;            // screen px -> depth uv
uniform float uLo;
uniform float uGround;
uniform vec2 uLeanC;          // the parallax: screen centre, k x zoom, cap (main.mjs frameState)
uniform float uKZ;
uniform float uCap;
uniform float uDil;           // height dilation (screen px)
float hAt(vec2 s){
  vec2 uv = (uS2M * vec3(s, 1.0)).xy;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return uGround;
  return mix(uLo, 1.0, textureLod(uDepth, uv, 0.0).r);
}
float coc(vec2 s){
  vec2 p = s - uFocus;
  float along = dot(p, uAxis);
  float radial = length(vec2(p.x / max(uAspect, 0.1), p.y));
  float dz = 0.0;
  if (uDepthK > 0.0) {
    vec2 L = uKZ * (s - uLeanC);
    float m = length(L);
    if (m > uCap) L *= uCap / max(m, 1e-6);
    vec2 q = s - L * (hAt(s) - uGround);
    float h = max(hAt(q), max(max(hAt(q + vec2(uDil, 0.0)), hAt(q - vec2(uDil, 0.0))), max(hAt(q + vec2(0.0, uDil)), hAt(q - vec2(0.0, uDil)))));
    dz = (h - uFocusH) * uDepthK;
  }
  float e = mix(abs(along - dz), length(vec2(radial, dz)), uSpot);
  return smoothstep(0.0, 1.0, (e - uBandPx) / max(uRampPx, 1.0));
}`;

/**
 * Pass 1 / 2: one direction of the separable Gaussian, weighted by coverage. Primary's texture is transparent where nothing is drawn
 * (past the canvas rectangle: on a scene without padding, right outside the map). A plain blur pulled those empty texels (0, 0, 0, 0)
 * into the map's edge and pass 3 put the map's own alpha back on it: a dark seam inside the map, as wide as the blur (gentle ~6 px,
 * cinematic ~20 px; measured 2026-12-06: the edge pixel 222 -> 112). So each tap weighs by its alpha (a normalized convolution):
 * pass 1 reads the premultiplied picture and writes the colour of what is drawn (straight) with its horizontal coverage in alpha;
 * pass 2 reads that, weighs by the coverage and writes the colour (straight) with the blur size in alpha (coc() again: the same
 * value pass 1 had at this texel). Where everything is drawn (every tap's alpha 1) both are exactly the plain blur. A texel only
 * partly covered blurs at least uEdgeSg, so the colour reaches a few texels past the edge and pass 3's tent never reads an empty one.
 */
export const FRAG_BLUR = `#version 300 es
precision highp float;
in vec2 vTextureCoord;
in vec2 vScreen;
out vec4 fragColor;
uniform sampler2D uSampler;
uniform vec2 uTc;             // vTextureCoord -> this pass's input uv
uniform vec4 uClampUv;        // the input's valid uv rect
uniform vec2 uPx;             // one screen px along this pass, in input uv
uniform float uSigma;         // full sigma of this pass (screen px)
uniform float uTaps;          // taps per side
uniform float uBokeh;
uniform float uFirst;         // 1: pass 1 (premultiplied in; straight colour + coverage out), 0: pass 2 (that in; + blur size out)
uniform float uEdgeSg;        // the least sigma (screen px) of a texel not fully covered
${COC_GLSL}
// an input sample premultiplied by its coverage (pass 1's input already is; pass 2's is straight colour + coverage)
vec4 pm(ivec2 i){ vec4 c = texelFetch(uSampler, clamp(i, ivec2(0), textureSize(uSampler, 0) - 1), 0); return vec4(c.rgb * c.a, c.a); }
vec4 tap(vec2 uv){
  uv = clamp(uv, uClampUv.xy, uClampUv.zw);
  vec4 c = texture(uSampler, uv);
  if (uFirst > 0.5) return c;
  if (c.a <= 0.0 || c.a >= 0.999) return vec4(c.rgb * c.a, c.a);
  // partly covered: maybe between a drawn texel and an empty one (0, 0, 0), where the straight colours above came out mixed with that
  // black (a darker band a few px inside the top and bottom canvas edges, 2026-12-15): premultiply each texel first, then mix
  vec2 p = uv * vec2(textureSize(uSampler, 0)) - 0.5, f = fract(p);
  ivec2 i = ivec2(floor(p));
  return mix(mix(pm(i), pm(i + ivec2(1, 0)), f.x), mix(pm(i + ivec2(0, 1)), pm(i + ivec2(1, 1)), f.x), f.y);
}
void main(void){
  vec2 tc = vTextureCoord * uTc;
  vec4 c0 = tap(tc);
  float k = coc(vScreen);
  float sg = k * uSigma;
  if (c0.a < 0.999) sg = max(sg, uEdgeSg);
  if (sg < 0.3) { fragColor = vec4(c0.a > 0.0 ? c0.rgb / c0.a : vec3(0.0), uFirst > 0.5 ? c0.a : k); return; }
  float stp = ${TAP_SIGMAS.toFixed(2)} * sg / uTaps;
  vec3 acc = vec3(0.0);
  float ws = 0.0, wa = 0.0;
  for (int i = -${MAX_TAPS}; i <= ${MAX_TAPS}; i++) {
    float fi = float(i);
    if (abs(fi) > uTaps) continue;
    float x = fi * stp;
    vec4 c = tap(tc + uPx * x);
    float w = exp(-0.5 * x * x / (sg * sg)) * (1.0 + uBokeh * 5.0 * smoothstep(0.62, 0.95, max(c.r, max(c.g, c.b))));
    acc += c.rgb * w;
    wa += w * c.a;
    ws += w;
  }
  fragColor = vec4(wa > 0.0 ? acc / wa : vec3(0.0), uFirst > 0.5 ? wa / ws : k);
}`;

/** Pass 3: sharp and blurred mixed by the blur size, then the strength's colour. */
export const FRAG_MIX = `#version 300 es
precision highp float;
in vec2 vTextureCoord;
in vec2 vScreen;
out vec4 fragColor;
uniform sampler2D uSampler;   // the picture as drawn (premultiplied)
uniform sampler2D uBlur;      // passes 1 + 2: rgb blurred (straight: the colour of what is drawn), a = blur size
uniform vec2 uBlurTc;         // vTextureCoord -> blur uv
uniform vec4 uBlurClamp;
uniform vec2 uBlurTexel;      // half a blur texel (uv)
uniform float uSigma;         // full sigma (screen px)
uniform float uTexelPx;       // screen px per blur texel
uniform float uSat;
uniform float uCon;
vec4 B(vec2 o){ return texture(uBlur, clamp(vTextureCoord * uBlurTc + o, uBlurClamp.xy, uBlurClamp.zw)); }
void main(void){
  vec4 s = texture(uSampler, vTextureCoord);
  // (a tent over 2 x 2 bilinear taps: no blocks from the low-resolution buffer)
  vec4 b = 0.25 * (B(-uBlurTexel) + B(uBlurTexel) + B(vec2(uBlurTexel.x, -uBlurTexel.y)) + B(vec2(-uBlurTexel.x, uBlurTexel.y)));
  // (the buffer is already ~0.75 texel soft: below that the sharp picture is mixed in, the same look in both qualities)
  float m = smoothstep(0.0, 1.0, b.a * uSigma / (0.75 * uTexelPx));
  // (b is straight: times the picture's own alpha, so an edge keeps its coverage and never darkens)
  vec3 c = mix(s.rgb, b.rgb * s.a, m);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat);
  c = (c - 0.5 * s.a) * uCon + 0.5 * s.a;
  fragColor = vec4(clamp(c, 0.0, max(s.a, 1e-4)), s.a);
}`;

/** The vignette: a quad over the whole screen (global px), multiplied into the board: 1 - vig * smoothstep(0.35, 1, r / diag). */
const VIG_VS = `
attribute vec2 aVertexPosition;
uniform mat3 projectionMatrix;
uniform vec2 uScreen;
varying vec2 vScreen;
void main() {
  vScreen = aVertexPosition * uScreen;
  gl_Position = vec4((projectionMatrix * vec3(vScreen, 1.0)).xy, 0.0, 1.0);
}`;
const VIG_FRAG = `
precision highp float;
varying vec2 vScreen;
uniform float uVig;
uniform vec2 uCenter;
uniform float uDiag;
void main() {
  gl_FragColor = vec4(vec3(1.0 - uVig * smoothstep(0.35, 1.0, length(vScreen - uCenter) / uDiag)), 1.0);
}`;

/**
 * deps (main.mjs): MODULE_ID, view() = the parallax's live view (its depth), background() = the scene's background mesh,
 * frameState() = the parallax's per-frame lean, heightAt(x, y) / tokenHeight(t) / tokenShift(t) = api.surface's, rawFlag(scene) =
 * the scene's flag with the scene configuration's unsaved values on top, depthNeed(why) = our need of the depth may have changed (main.mjs
 * decides for all the depth's readers whether a depth-only view starts, stays or goes),
 * hand = the virtual cursor (virtual-cursor.mjs; optional): while a camera client's subject provider is set, the Mouse source
 * follows its hand and the Token source its subject.
 */
export function createTiltShift(deps) {
  const MOD = deps.MODULE_ID;
  const get = (k, d) => settingGet(k, d, MOD);
  let quality = QUALITY.full;
  let override;                  // api.tiltShift.preview(): this client only, not saved (undefined = none, null = off, else {source?, strength?})
  let filter = null, blurF = null, vig = null, linked = false, linkP = null;
  // the live state: the shown parameters (eased from `from` to `to` since t0), the focus point and its height, the fade of the depth
  // (zoom: the GM's switch (zoomOn), ln of the rows seen now, followed (zl), the switch's eased weight (zw); tiltshift-core.mjs)
  const st = { id: null, source: null, strength: null, why: "world", cur: null, from: null, to: null, t0: 0, off: false, kind: "centre", fromKind: "centre", focus: null, fh: null, depthW: 0, lastT: 0, attached: false, onPre: null, prevM: null, tgPrev: null,
    zoomOn: true, zl: null, zw: null, zs: {} };
  const fs = { on: false };      // this frame's uniforms (prerender)
  let soft = null;               // the softened height of the depth now: {base, rev, grid, tex, at}
  const stats = { applies: 0, cpuMs: 0, attaches: 0, detaches: 0 };

  /** Has the world a stored strength (worldChoice: an old world holds a preset id in the source setting, "token" included)? */
  function strengthStored() {
    try { const w = game.settings.storage?.get?.("world"); return typeof w?.getSetting !== "function" || !!w.getSetting(`${MOD}.${TILT_STRENGTH_KEY}`); } catch { return true; }
  }
  function decision(scene = canvas?.scene) {
    const d = decideTilt({ world: get(TILT_KEY, TILT_DEFAULT), strength: get(TILT_STRENGTH_KEY, TILT_STRENGTH_DEFAULT), strengthStored: strengthStored(),
      flag: deps.rawFlag(scene), isGM: !!game.user?.isGM, optOut: get(TILT_OPT_OUT_KEY, true) !== false, clientOff: get(TILT_OFF_KEY, false) === true });
    if (override === undefined) return d;
    if (override === null) return { ...d, id: null, why: "client" };
    // (a preview of one choice alone: the other as the world and scene have it; a source while they say off: Camera)
    const source = override.source ?? (d.source === "off" ? TILT_DEFAULT : d.source), strength = override.strength ?? d.strength;
    return { id: lookId(source, strength), source, strength, why: "" };
  }
  /** Should the parallax load the scene's depth for the tilt-shift alone (main.mjs start: a view for the depth only)? */
  const wantsDepth = (scene = canvas?.scene) => { const d = decision(scene); return !!d.id && STRENGTHS[d.strength].depth > 0; };

  // ------------------------------------------------------------------ programs and the filter

  const programs = () => [PIXI.Program.from(VS, FRAG_BLUR, "moinens-map-parallax-tilt-blur"), PIXI.Program.from(VS, FRAG_MIX, "moinens-map-parallax-tilt-mix"),
    PIXI.Program.from(VIG_VS, VIG_FRAG, "moinens-map-parallax-tilt-vignette")];
  function warm() {
    if (linked || linkP) return linkP;
    const r = canvas.app.renderer, t0 = performance.now();
    const live = () => !!st.id || st.attached;
    linkP = Promise.race([
      Promise.all(programs().map((p) => warmProgram(r, p, live, { label: MOD }).catch(() => false))),
      new Promise((res) => setTimeout(res, LINK_TIMEOUT_MS))
    ]).then(() => { linked = true; stats.linkMs = performance.now() - t0; }).finally(() => { linkP = null; });
    return linkP;
  }
  const cocUniforms = () => ({
    uFocus: new Float32Array(2), uAxis: new Float32Array([0, -1]), uBandPx: 1, uRampPx: 1, uSpot: 0, uAspect: 1, uDepthK: 0, uFocusH: 0,
    uDepth: PIXI.Texture.EMPTY, uS2M: new PIXI.Matrix(), uLo: 0, uGround: 0, uLeanC: new Float32Array(2), uKZ: 0, uCap: 0, uDil: 0
  });
  function makeFilter() {
    blurF = new PIXI.Filter(VS, FRAG_BLUR, {
      otherMatrix: new PIXI.Matrix(), uTc: new Float32Array([1, 1]), uClampUv: new Float32Array(4), uPx: new Float32Array(2), uSigma: 0, uTaps: 1, uBokeh: 0,
      uFirst: 1, uEdgeSg: 0, ...cocUniforms()
    });
    const F = class MapTiltShiftFilter extends PIXI.Filter {
      apply(fm, input, output, clear) { pass(this, fm, input, output, clear); }
    };
    filter = new F(VS, FRAG_MIX, {
      otherMatrix: new PIXI.Matrix(), uBlur: PIXI.Texture.EMPTY, uBlurTc: new Float32Array([1, 1]), uBlurClamp: new Float32Array(4),
      uBlurTexel: new Float32Array(2), uSigma: 0, uTexelPx: 1, uSat: 1, uCon: 1
    });
    filter.padding = 0;
    blurF.padding = 0;
    const geo = new PIXI.Geometry().addAttribute("aVertexPosition", [0, 0, 1, 0, 1, 1, 0, 1], 2).addIndex([0, 1, 2, 0, 2, 3]);
    vig = new PIXI.Mesh(geo, PIXI.Shader.from(VIG_VS, VIG_FRAG, { uScreen: new Float32Array(2), uVig: 0, uCenter: new Float32Array(2), uDiag: 1 }));
    vig.state.blendMode = PIXI.BLEND_MODES.MULTIPLY;
    vig.eventMode = "none";
    vig.name = "moinens-map-parallax-vignette";
  }

  /** The vignette quad this frame: right under the interface group (see the header), shown only while the look darkens. */
  function vignette(W, H) {
    const ui = canvas?.interface, host = ui?.parent;
    if (!vig || vig.destroyed) return;
    if (!(fs.on && fs.vig > 1e-4) || !host) { vig.parent?.removeChild(vig); return; }
    const at = host.getChildIndex(ui);
    if (vig.parent !== host || host.children[at - 1] !== vig) { vig.parent?.removeChild(vig); host.addChildAt(vig, host.getChildIndex(ui)); }
    vig.zIndex = ui.zIndex;   // (the rendered group sorts by zIndex: the interface's keeps us right under it)
    const u = vig.shader.uniforms;
    u.uScreen[0] = W; u.uScreen[1] = H; u.uVig = fs.vig; u.uCenter[0] = fs.cx; u.uCenter[1] = fs.cy; u.uDiag = fs.diag;
  }

  /** valid uv rect of texture `t` for the filter frame `fr` (texel centres): [minU, minV, maxU, maxV] */
  function clampOf(out, t, fr) {
    const res = t.resolution || 1, w = t.width || 1, h = t.height || 1;
    out[0] = 0.5 / (w * res); out[1] = 0.5 / (h * res);
    out[2] = Math.max(out[0], (fr.width - 0.5 / res) / w); out[3] = Math.max(out[1], (fr.height - 0.5 / res) / h);
    return out;
  }

  /** The three passes (see the header). Without a frame state (none this frame): the picture as drawn. */
  function pass(f, fm, input, output, clear) {
    const t0 = performance.now();
    const u = f.uniforms, bu = blurF.uniforms, fr = input.filterFrame ?? fm.renderer.screen;
    if (!fs.on) {
      u.uBlur = input; u.uSigma = 0; u.uSat = 1; u.uCon = 1;
      u.uBlurTc[0] = u.uBlurTc[1] = 1; clampOf(u.uBlurClamp, input, fr);
      fm.applyFilter(f, input, output, clear);
      return;
    }
    const res = Math.max(0.05, (input.resolution || 1) * quality.scale);
    const t1 = fm.getFilterTexture(input, res), t2 = fm.getFilterTexture(input, res);
    try {
      Object.assign(bu, fs.coc);
      bu.uTaps = quality.taps; bu.uBokeh = fs.bokeh;
      bu.uEdgeSg = 1 / quality.scale;   // (one blur texel: a partly covered texel's colour reaches ~2.5 texels past the edge)
      // pass 1: horizontal (the full-resolution input, read at the low-resolution texel centres: a 2 x 2 average)
      bu.uFirst = 1; bu.uTc[0] = bu.uTc[1] = 1; clampOf(bu.uClampUv, input, fr);
      bu.uPx[0] = 1 / (input.width || 1); bu.uPx[1] = 0; bu.uSigma = fs.sigma * fs.aniso;
      fm.applyFilter(blurF, input, t1, PIXI.CLEAR_MODES.CLEAR);
      // pass 2: vertical
      bu.uFirst = 0; bu.uTc[0] = (input.width || 1) / (t1.width || 1); bu.uTc[1] = (input.height || 1) / (t1.height || 1); clampOf(bu.uClampUv, t1, fr);
      bu.uPx[0] = 0; bu.uPx[1] = 1 / (t1.height || 1); bu.uSigma = fs.sigma / fs.aniso;
      fm.applyFilter(blurF, t1, t2, PIXI.CLEAR_MODES.CLEAR);
      // pass 3: the mix and the colour, at full resolution
      u.uBlur = t2; u.uBlurTc[0] = (input.width || 1) / (t2.width || 1); u.uBlurTc[1] = (input.height || 1) / (t2.height || 1);
      clampOf(u.uBlurClamp, t2, fr);
      u.uBlurTexel[0] = 0.5 / ((t2.width || 1) * (t2.resolution || 1)); u.uBlurTexel[1] = 0.5 / ((t2.height || 1) * (t2.resolution || 1));
      u.uSigma = fs.sigma; u.uTexelPx = 1 / (t2.resolution || 1);
      u.uSat = fs.sat; u.uCon = fs.con;
      fm.applyFilter(f, input, output, clear);
    } finally {
      fm.returnFilterTexture(t1); fm.returnFilterTexture(t2);
      u.uBlur = PIXI.Texture.EMPTY;
    }
    stats.applies++;
    stats.cpuMs += performance.now() - t0;
  }

  // ------------------------------------------------------------------ attach / detach (canvas.primary)

  const primary = () => { const p = canvas?.primary; return p && !p.destroyed ? p : null; };
  function attach() {
    const p = primary();
    if (!p || !filter) return;
    if (!p.filters?.includes(filter)) { p.filters = [...(p.filters ?? []).filter((x) => x !== filter), filter]; stats.attaches++; }
    if (!st.attached) { st.attached = true; listen(true); }
  }
  function detach() {
    const p = primary();
    if (p?.filters?.includes(filter)) { p.filters = p.filters.filter((x) => x !== filter); stats.detaches++; }
    st.attached = false;
    fs.on = false;
    dropSoft();
    vig?.parent?.removeChild(vig);
    listen(false);
  }
  function listen(on) {
    const r = canvas?.app?.renderer;
    if (on && !st.onPre && r) { st.onPre = () => frame(); r.on("prerender", st.onPre); }
    else if (!on && st.onPre) { r?.off("prerender", st.onPre); st.onPre = null; }
  }

  // ------------------------------------------------------------------ the decision and the hand-over

  /** Settings, flags, scene or preview changed: ease to what this client should show now. */
  function update() {
    const scene = canvas?.scene;
    const d = scene && canvas.ready ? decision(scene) : { id: null, why: "noScene" };
    st.why = d.why;
    st.zoomOn = !!scene && decideZoom({ world: get(TILT_ZOOM_KEY, true), flag: deps.rawFlag(scene) });   // (eased in frame())
    // the parallax view loads the depth for us when only we need it and gives it back when no reader does (main.mjs depthNeed:
    // it reads wantsDepth(), and the depth's other readers, itself)
    deps.depthNeed?.("tilt");
    if (d.id === st.id) return;
    const now = performance.now();
    const to = d.id ? paramsOf(d.source, d.strength) : null;
    // (from what is shown now; nothing shown: the target's own shape at no strength, so only the strength fades in)
    const shown = st.cur ? { ...st.cur } : to ? neutralOf(to) : null;
    st.id = d.id;
    if (to) { st.source = d.source; st.strength = d.strength; }   // (off keeps the last look's: it fades out in place)
    // (the focus point aims from what it followed into what it will follow: handoverTarget)
    st.fromKind = st.attached ? st.kind : ((to ? SOURCES[d.source].follow : null) ?? "centre");
    if (!to) {
      // (nothing drawn yet - off before the first frame of a switch-on: removed at once. Fading from nothing gave neutralOf(null), the
      // per-frame mix threw in the renderer's prerender and the canvas stopped rendering, the filter stuck on; live 2026-12-04)
      if (!st.attached || !shown) { detach(); st.cur = null; st.off = false; return; }
      st.from = shown; st.to = neutralOf(shown); st.t0 = now; st.off = true;
      return;
    }
    st.from = shown; st.to = to; st.t0 = now; st.off = false;
    if (!filter) makeFilter();
    if (!linked) { warm()?.then(() => { if (st.id && !st.attached && canvas?.ready) { st.t0 = performance.now(); attach(); } }); return; }
    attach();
  }


  /** The scene went away: everything off at once (no fade), the focus forgotten. */
  function tearDown() {
    detach();
    Object.assign(st, { id: null, source: null, strength: null, cur: null, from: null, to: null, off: false, kind: "centre", fromKind: "centre", focus: null, fh: null, depthW: 0, lastT: 0, prevM: null, tgPrev: null, zl: null, zw: null });
    deps.hand?.reset();
  }

  // ------------------------------------------------------------------ per frame (prerender, only while attached)

  // the camera NOW (stageMatrix: in "prerender" the world transforms are not this frame's yet)
  const M = {}, MW = {};
  /** Scene point -> screen px (the camera now). */
  const toScreen = (x, y) => apply(M, x, y);
  /** The token this client focuses on (Token source): its first controlled one, else its character's on this scene. */
  function focusToken() {
    const c = canvas.tokens?.controlled?.[0];
    if (c && !c.destroyed) return c;
    const a = game.user?.character;
    return a ? canvas.tokens?.placeables?.find((t) => t.actor === a && t.visible) ?? null : null;
  }
  /** This client's own pointer (screen px): PIXI's last pointer event (screen-fixed: a keyboard pan or a wheel zoom never moves it). */
  function ownPointer() {
    const g = canvas.app.renderer.events?.pointer?.global;
    if (g && Number.isFinite(g.x) && (g.x || g.y)) return g;
    const m = canvas.mousePosition;   // (no PIXI pointer yet: Foundry's, as before)
    return m && Number.isFinite(m.x) ? toScreen(m.x, m.y) : null;
  }
  /**
   * Where the focus wants to be this frame: {x, y (screen px), h (null: the ground), k (1: it belongs to the map, carried with the
   * camera; 0: to the screen), sw, sh (screen px of a subject the sharp zone holds)}.
   */
  function target(followKind, W, H) {
    const hand = followKind === "cursor" || followKind === "token" ? deps.hand?.pointer() : null;
    if (hand) {
      // a camera client: its virtual cursor (the shot's subject, moved like a hand); a Token spot holds the whole subject
      const z = Math.abs(M.a) || 1, own = followKind === "token";
      const at = unapply(M, hand.x, hand.y);
      return { id: "hand", sx: at?.x, sy: at?.y, x: hand.x, y: hand.y, h: hand.hgt, k: hand.kx, ky: hand.ky, sw: own ? hand.w * z : 0, sh: own ? hand.h * z : 0 };
    }
    if (followKind === "cursor") {
      const p = ownPointer();
      if (p) { const s = unapply(M, p.x, p.y); return { x: p.x, y: p.y, h: s ? deps.heightAt(s.x, s.y) : null, k: 0, ky: 0, sw: 0, sh: 0 }; }
    } else if (followKind === "token") {
      const t = focusToken();
      if (t) {
        // (the token as drawn: walking, its document is already at the end of the walk)
        const c = { x: t.x + t.w / 2, y: t.y + t.h / 2 }, sh = deps.tokenShift(t), sx = c.x + (sh?.x ?? 0), sy = c.y + (sh?.y ?? 0), s = toScreen(sx, sy), z = Math.abs(M.a) || 1;
        // (a token off the screen: the spot waits at the edge, not out where nothing it blurs is seen; there it belongs to the screen)
        const ox = s.x, oy = s.y;
        clampToScreen(s, W, H, EDGE_SHARE * H);
        return { id: t.id, sx, sy, x: s.x, y: s.y, h: deps.tokenHeight(t) ?? deps.heightAt(c.x, c.y), k: ox === s.x ? 1 : 0, ky: oy === s.y ? 1 : 0, sw: t.w * z, sh: t.h * z };
      }
    }
    return { x: W / 2, y: H / 2, h: null, k: 0, ky: 0, sw: 0, sh: 0 };
  }
  /** The softened height (tiltshift-core.mjs softHeight) of view `v`'s depth, made again when the depth changes. */
  function softOf(v, mapW) {
    const base = v.depthTex.baseTexture, data = base?.resource?.data;
    if (!data) return null;
    const rev = base.mmpxRev ?? 0, now = performance.now();
    if (soft && soft.base === base && (soft.rev === rev || now - soft.at < SOFT_REBUILD_MS)) return soft;
    const t0 = performance.now(), cell = SOFT_SQUARES * (canvas.dimensions?.size ?? 100) * v.info.w / Math.max(1, mapW);
    const grid = softHeight(data, v.info.w, v.info.h, cell);
    dropSoft();
    soft = { base, rev, grid, tex: new PIXI.Texture(depthBaseTexture(stripResource(grid.data, grid.w, grid.h))), at: now };
    stats.softMs = performance.now() - t0;
    return soft;
  }
  function dropSoft() {
    if (!soft) return;
    if (fs.coc) fs.coc.uDepth = PIXI.Texture.EMPTY;
    if (blurF) blurF.uniforms.uDepth = PIXI.Texture.EMPTY;
    soft.tex.destroy(true);
    soft = null;
  }
  /** The parallax's depth this frame: {tex (softened), grid, info, m}, or null (none loaded, not live yet). */
  function depthNow() {
    const v = deps.view(), mesh = deps.background();
    if (!v || v.phase !== "live" || !v.depthTex || !v.info || !mesh || mesh.destroyed) return null;
    const o = mesh._texture?.orig;
    if (!o?.width) return null;
    // (the mesh's transform under the camera NOW, like the focus: in "prerender" PIXI still holds the last frame's; cameraNow)
    const m = screenToUv(cameraNow(mesh, canvas.stage, MW), o.width, o.height, mesh.anchor?.x ?? 0, mesh.anchor?.y ?? 0);
    if (!m) return null;
    const s = softOf(v, canvas.dimensions?.sceneRect?.width ?? o.width);
    return s ? { tex: s.tex, grid: s.grid, info: v.info, m } : null;
  }

  function frame() {
    const p = primary();
    if (!p || !filter) return;
    // (never throw here: this runs inside the renderer's render, a throw stops the canvas drawing)
    if (!st.from || !st.to) { detach(); st.cur = null; st.off = false; return; }
    const now = performance.now(), dt = st.lastT ? Math.min(0.25, (now - st.lastT) / 1000) : 0;
    st.lastT = now;
    const t = (now - st.t0) / TRANS_MS;
    st.cur = mixParams(st.from, st.to, t, st.cur ?? {});
    if (t >= 1 && st.off) { detach(); st.cur = null; st.off = false; return; }
    if (!p.filters?.includes(filter)) attach();   // (another module set the group's filters)
    const r = canvas.app.renderer, W = r.screen.width, H = r.screen.height, c = st.cur;
    const followKind = (st.off ? null : SOURCES[st.source]?.follow) ?? "centre";
    st.kind = followKind;
    // the depth: fades in when it arrives (a scene whose depth loads after the tilt-shift is on), gone at once when it goes
    const dn = depthNow();
    st.depthW = dn ? Math.min(1, st.depthW + dt * 1000 / TRANS_MS) : 0;
    const ground = dn ? dn.info.ground : 0;
    // during a hand-over between two kinds of follow, the target eases from the old one to the new one (no jump, no snap)
    stageMatrix(canvas.stage, M);
    let tg = target(followKind, W, H);
    if (t < 1 && st.fromKind !== followKind) tg = handoverTarget(target(st.fromKind, W, H), tg, t, ground);
    // a focus on the map moves with it. The same token (or virtual cursor) as last frame: with the camera, even across a cut (the
    // picture jumps, the focus stays on its token), and by the token's own step (its walk: no lag behind it; a token put somewhere
    // else in one go is glided after by the follow below). Otherwise a focus on the map moves with the camera except across a cut
    // (a new subject: it keeps its place on the screen and glides), and a focus on the screen stays.
    const prevT = st.tgPrev, cut = CUT_SHARE * H;
    if (st.focus && prevT && tg.id && prevT.id === tg.id && tg.k === 1 && tg.ky === 1 && Number.isFinite(tg.sx) && Number.isFinite(prevT.sx)) {
      carry(st.focus, st.prevM, M, 1);
      const was = apply(M, prevT.sx, prevT.sy), dx = tg.x - was.x, dy = tg.y - was.y;
      if (Math.hypot(dx, dy) <= cut) { st.focus.x += dx; st.focus.y += dy; }
    } else if (st.focus) carry(st.focus, st.prevM, M, tg.k, cut, tg.ky);
    st.tgPrev = tg.id ? { id: tg.id, sx: tg.sx, sy: tg.sy } : null;
    st.prevM = copyM(M, st.prevM ?? {});
    st.focus = st.focus ? follow(st.focus, tg, dt, c.tau) : { x: tg.x, y: tg.y };
    // (the focal plane goes through the same softened height the blur reads: what is focused on stays sharp)
    let th = tg.h;
    if (dn && th !== null && Number.isFinite(th)) {
      const b = softAt(dn.grid, dn.m.a * tg.x + dn.m.c * tg.y + dn.m.tx, dn.m.b * tg.x + dn.m.d * tg.y + dn.m.ty);
      if (b !== null) th = (dn.info.lo ?? 0) + (1 - (dn.info.lo ?? 0)) * b / 255;
    }
    const fhTarget = ground + (th !== null && Number.isFinite(th) ? (th - ground) * c.fh : 0);
    st.fh = st.fh === null || !dn ? fhTarget : follow({ x: st.fh, y: 0 }, { x: fhTarget, y: 0 }, dt, RACK_TAU).x;
    // the zoom (tiltshift-core.mjs ZOOM_CURVES): the grid rows seen now, followed (a wheel step glides, no pop), the GM's switch eased
    const lr = Math.log(zoomRows(M.a, canvas.grid?.sizeY || canvas.dimensions?.size, H));
    st.zl = st.zl === null ? lr : follow({ x: st.zl, y: 0 }, { x: lr, y: 0 }, dt, ZOOM_TAU).x;
    st.zw = st.zw === null ? (st.zoomOn ? 1 : 0) : Math.max(0, Math.min(1, st.zw + (st.zoomOn ? dt : -dt) * 1000 / TRANS_MS));
    const zs = zoomScale(c, st.zl, ease(st.zw), st.zs);
    const sigma = sigmaMax(c, H) * zs.blur, ax = axisOf(c.angle);
    const cu = fs.coc ??= cocUniforms();
    cu.uFocus[0] = st.focus.x; cu.uFocus[1] = st.focus.y; cu.uAxis[0] = ax.x; cu.uAxis[1] = ax.y;
    cu.uBandPx = Math.max(c.band * zs.band * H, subjectBandPx(c, tg.sw, tg.sh, H)); cu.uRampPx = c.ramp * zs.ramp * H; cu.uSpot = c.spot; cu.uAspect = c.aspect;
    cu.uDepthK = dn ? c.depth * DEPTH_SHARE * H * ease(st.depthW) : 0;
    if (dn) {
      cu.uDepth = dn.tex; cu.uS2M.set(dn.m.a, dn.m.b, dn.m.c, dn.m.d, dn.m.tx, dn.m.ty);
      cu.uLo = dn.info.lo ?? 0; cu.uGround = ground; cu.uFocusH = st.fh;
      const lf = deps.frameState();
      cu.uLeanC[0] = lf?.cx ?? W / 2; cu.uLeanC[1] = lf?.cy ?? H / 2; cu.uKZ = lf?.kz ?? 0; cu.uCap = lf?.cap ?? 0;
      cu.uDil = DILATE * sigma;
    } else { cu.uDepth = PIXI.Texture.EMPTY; cu.uKZ = 0; }
    fs.on = true; fs.sigma = sigma; fs.aniso = Math.max(0.25, c.aniso); fs.bokeh = Math.max(0, c.bokeh);
    fs.sat = c.sat; fs.con = c.con; fs.vig = c.vig; fs.cx = W / 2; fs.cy = H / 2; fs.diag = Math.hypot(W, H) / 2;
    vignette(W, H);
  }

  // ------------------------------------------------------------------ settings, scene configuration, hooks

  function register() {
    const F = foundry.data.fields;
    const onChange = () => update();
    const choices = (ids, kind) => Object.fromEntries(ids.map((k) => [k, `MMPX.Tilt.${kind}.${k}`]));
    game.settings.register(MOD, TILT_KEY, {
      name: "MMPX.Settings.Tilt.Name", hint: "MMPX.Settings.Tilt.Hint", scope: "world", config: true,
      type: new F.StringField({ choices: choices(WORLD_CHOICES, "Source"), initial: TILT_DEFAULT }), onChange
    });
    game.settings.register(MOD, TILT_STRENGTH_KEY, {
      name: "MMPX.Settings.TiltStrength.Name", hint: "MMPX.Settings.TiltStrength.Hint", scope: "world", config: true,
      type: new F.StringField({ choices: choices(STRENGTH_IDS, "Strength"), initial: TILT_STRENGTH_DEFAULT }), onChange
    });
    game.settings.register(MOD, TILT_ZOOM_KEY, {
      name: "MMPX.Settings.TiltZoom.Name", hint: "MMPX.Settings.TiltZoom.Hint", scope: "world", config: true,
      type: new F.BooleanField({ initial: true }), onChange
    });
    game.settings.register(MOD, TILT_OPT_OUT_KEY, {
      name: "MMPX.Settings.TiltOptOut.Name", hint: "MMPX.Settings.TiltOptOut.Hint", scope: "world", config: true,
      type: new F.BooleanField({ initial: true }), onChange
    });
    game.settings.register(MOD, TILT_OFF_KEY, {
      name: "MMPX.Settings.TiltOff.Name", hint: "MMPX.Settings.TiltOff.Hint", scope: "client", config: true,
      type: new F.BooleanField({ initial: false }), onChange
    });
    const readQuality = () => { quality = QUALITY[get("quality", "full")] ?? QUALITY.full; };
    readQuality();
    Hooks.on("clientSettingChanged", (key) => { if (key === `${MOD}.quality`) readQuality(); });
    Hooks.on("canvasReady", () => { update(); });
    Hooks.on("canvasTearDown", () => { tearDown(); });
    Hooks.on("updateScene", (scene, change) => {
      if (scene !== canvas?.scene) return;
      // (any flag change: cheap, and a whole flag scope replaced or deleted carries no keys to look at)
      if (change?.flags !== undefined) update();
    });
    Hooks.on("renderSceneConfig", (app, element) => { sceneTab(app, element); });
    Hooks.once("ready", () => { migrate(); });
  }

  /**
   * The old presets (before 2026-12-06) rewritten once as a source + strength, by the active GM at ready: the world setting (the
   * strength is written in every case, so from then on a stored "token" is the source) and every world scene's flag. Reading never
   * waits for this (tiltshift-core reads old values as they are): it only keeps the settings window and the scene tab showing them.
   */
  async function migrate() {
    try {
      if (!game.user?.isGM || (game.users?.activeGM && !game.users.activeGM.isSelf)) return;
      const src = get(TILT_KEY, TILT_DEFAULT), w = migrateWorld(src, strengthStored());
      // (the strength first: the old source value then still reads as the same look, no hand-over in between)
      if (w) {
        await game.settings.set(MOD, TILT_STRENGTH_KEY, w.strength);
        if (w.source !== src) await game.settings.set(MOD, TILT_KEY, w.source);
      }
      const scenes = [];
      for (const sc of game.scenes ?? []) {
        const m = migrateSceneFlag(sc.flags?.[MOD]);
        if (m) scenes.push({ _id: sc.id, [`flags.${MOD}.${TILT_FLAG}`]: m[TILT_FLAG], [`flags.${MOD}.${TILT_STRENGTH_FLAG}`]: m[TILT_STRENGTH_FLAG] });
      }
      if (scenes.length) await CONFIG.Scene.documentClass.updateDocuments(scenes);
      if ((w && (w.source !== src || LEGACY[src])) || scenes.length) {
        console.log(`${MOD} | tilt-shift: old presets rewritten as source + strength (world: ${w ? `${src} -> ${w.source} + ${w.strength}` : "unchanged"}, scenes: ${scenes.length})`);
      }
    } catch (e) { console.warn(`${MOD} | tilt-shift migration`, e); }
  }

  /** The scene configuration's Parallax tab (scene-config.mjs builds it first): a Tilt-shift fieldset with the scene's two choices. */
  function sceneTab(app, element) {
    try {
      if (!game.user?.isGM) return;
      const root = element instanceof HTMLElement ? element : element?.[0];
      const wrap = root?.querySelector(".mmpx-scene");
      if (!wrap || wrap.querySelector(".mmpx-tilt")) return;
      const T = (k) => esc(game.i18n.localize(`MMPX.Tilt.${k}`));
      const cur = sceneChoice(app.document?.flags?.[MOD]);
      const w = worldChoice(get(TILT_KEY, TILT_DEFAULT), get(TILT_STRENGTH_KEY, TILT_STRENGTH_DEFAULT), strengthStored());
      const L = (kind, k) => game.i18n.localize(`MMPX.Tilt.${kind}.${k}`);
      const zoomCur = zoomChoice(app.document?.flags?.[MOD]);
      const zoomWorld = game.i18n.localize(`MMPX.Tilt.ZoomChoice.${get(TILT_ZOOM_KEY, true) !== false ? "on" : "off"}`);
      const select = (flag, ids, kind, now) => `<select name="flags.${MOD}.${flag}">${ids.map((k) => `<option value="${k}"${k === now ? " selected" : ""}>${T(`${kind}.${k}`)}</option>`).join("")}</select>`;
      const fsEl = document.createElement("fieldset");
      fsEl.className = "mmpx-tilt";
      fsEl.innerHTML = `
        <legend>${T("Legend")}</legend>
        <div class="form-group">
          <label>${T("SourceLabel")}</label>
          <div class="form-fields">${select(TILT_FLAG, SCENE_CHOICES, "Source", cur.source)}</div>
          <p class="hint mmpx-tilt-about" data-kind="Source"></p>
        </div>
        <div class="form-group">
          <label>${T("StrengthLabel")}</label>
          <div class="form-fields">${select(TILT_STRENGTH_FLAG, SCENE_STRENGTHS, "Strength", cur.strength)}</div>
          <p class="hint mmpx-tilt-about" data-kind="Strength"></p>
          <p class="hint">${esc(game.i18n.format("MMPX.Tilt.SceneHint", { source: L("Source", w.source), strength: L("Strength", w.strength) }))}</p>
        </div>
        <div class="form-group">
          <label>${T("Zoom")}</label>
          <div class="form-fields"><select name="flags.${MOD}.${TILT_ZOOM_FLAG}">${ZOOM_CHOICES.map((k) => `<option value="${k}"${k === zoomCur ? " selected" : ""}>${T(`ZoomChoice.${k}`)}</option>`).join("")}</select></div>
          <p class="hint">${esc(game.i18n.format("MMPX.Tilt.ZoomHint", { world: zoomWorld }))}</p>
        </div>`;
      // (under each select: what the chosen source / strength does; "As in the world": the world's)
      const abouts = [["Source", TILT_FLAG, w.source, SOURCE_IDS], ["Strength", TILT_STRENGTH_FLAG, w.strength, STRENGTH_IDS]].map(([kind, flag, wv, ids]) => {
        const sel = fsEl.querySelector(`select[name="flags.${MOD}.${flag}"]`), about = fsEl.querySelector(`.mmpx-tilt-about[data-kind="${kind}"]`);
        const show = () => { const k = sel.value === "world" ? wv : sel.value; about.textContent = ids.includes(k) ? game.i18n.localize(`MMPX.Tilt.About${kind}.${k}`) : ""; };
        sel.addEventListener("change", show);
        return show;
      });
      for (const show of abouts) show();
      const others = wrap.querySelector(".mmpx-others");
      if (others) wrap.insertBefore(fsEl, others); else wrap.append(fsEl);
    } catch (e) { console.warn(`${MOD} | tilt-shift scene config`, e); }
  }

  /**
   * preview()'s argument -> the override: undefined (none), null (off) or {source?, strength?}. A string alone: "off", an old preset id
   * (LEGACY: "gentle" / "cinematic" are those, not the strengths), a source id; an object {source, strength} or two strings: either
   * may be left out (it stays as the world and scene have it). Anything else: off.
   */
  function overrideOf(a, b) {
    if ((a === null || a === undefined) && b === undefined) return undefined;
    if (typeof a === "string" && b === undefined) {
      if (Object.hasOwn(LEGACY, a)) return { ...LEGACY[a] };
      if (SOURCE_IDS.includes(a)) return { source: a };
      return null;
    }
    const o = a && typeof a === "object" ? a : { source: a ?? undefined, strength: b ?? undefined };
    const source = SOURCE_IDS.includes(o.source) ? o.source : undefined, strength = STRENGTH_IDS.includes(o.strength) ? o.strength : undefined;
    if (o.source === "off") return null;
    return source || strength ? { source, strength } : null;
  }

  const api = {
    /** The source ids (camera, mouse, token) and the strength ids (minimal, gentle, medium, strong, cinematic). */
    sources: SOURCE_IDS,
    strengths: STRENGTH_IDS,
    /** The old preset ids (before 2026-12-06): preview() still takes them. */
    presets: LEGACY_IDS,
    /** What this client shows now (preset: the look's id, "source.strength"). */
    status: () => ({
      preset: st.id, source: st.id ? st.source : null, strength: st.id ? st.strength : null, why: st.why, attached: st.attached, linked,
      fading: !!st.cur && (performance.now() - st.t0) < TRANS_MS, off: st.off,
      focus: st.focus ? { x: Math.round(st.focus.x), y: Math.round(st.focus.y) } : null, focusHeight: st.fh, depth: st.depthW,
      sigma: fs.on ? fs.sigma : 0, band: fs.on ? fs.coc.uBandPx : 0, ramp: fs.on ? fs.coc.uRampPx : 0,
      zoom: { on: st.zoomOn, weight: st.zw, rows: st.zl === null ? null : Math.exp(st.zl), ...st.zs }, quality: quality === QUALITY.light ? "light" : "full", stats: { ...stats }
    }),
    /**
     * This client only, never saved, whatever the world and scene say: preview("mouse", "strong"), preview({ strength: "cinematic" }),
     * preview("off"), an old preset preview("miniature"); preview(null) goes back to them (overrideOf).
     */
    preview(a = null, b = undefined) { override = overrideOf(a, b); update(); }
  };

  return { register, update, wantsDepth, api, changed: () => update() };
}
