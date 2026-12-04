// Tilt-shift (miniature / selective focus) on the whole scene, per client. Presets and the model: tiltshift-core.mjs.
//
// Where: one filter on canvas.primary (Foundry's PrimaryCanvasGroup, a CachedContainer): what it renders into its texture is the
// map (with this module's parallax and light), tiles, drawings, tokens' images, weather and every other module's primary-group
// meshes (moinen-maps' damage, weather ground and puddles, the map edge glow). The lighting and the fog read that texture, so they
// see the same blurred picture; their own shapes, the grid, token borders / bars / names, rulers, templates and the HTML UI are
// drawn by other groups and stay sharp.
// How: three passes, all in the filter's apply: (1) at half (light quality: quarter) resolution, horizontal blur with the blur size
// of every pixel computed here (focus band / spot, the map's height there) and kept in alpha; (2) vertical blur reading it; (3) at
// full resolution, the sharp picture and the blurred one mixed by that size, plus the preset's colour (saturation, contrast,
// vignette). Highlights can weigh more in the blur (bokeh glows), the horizontal blur can be wider (anamorphic).
// Programs: linked in the background by the shared moinen-glwarm warm-up (filter.mjs warmProgram) before the filter goes on.
// Every change (preset, on / off, scene, focus) eases: the numbers over TRANS_MS, the focus point and its height follow smoothly.
import { VS, warmProgram } from "./filter.mjs";
import { follow } from "./light.mjs";
import { screenToUv } from "./tiles.mjs";
import { settingGet } from "./sync/settings.mjs";
import { PREVIEW_ONLY_WHY } from "./depth-layer.mjs";
import { esc } from "./util.mjs";
import {
  TILT_FLAG, TILT_KEY, TILT_OPT_OUT_KEY, TILT_OFF_KEY, TRANS_MS, QUALITY, MAX_TAPS, TAP_SIGMAS, DEPTH_SHARE, PRESETS, PRESET_IDS, WORLD_CHOICES,
  SCENE_CHOICES, decideTilt, paramsOf, neutralOf, mixParams, sigmaMax, axisOf, sceneChoice, ease, handoverTarget
} from "./tiltshift-core.mjs";

/** Seconds of the focal plane's height follow (rack focus onto a roof / back to the ground). */
const RACK_TAU = 0.3;
/** Dilation of the height lookup (share of the full sigma): a raised thing's blur spreads a little over the ground around it. */
const DILATE = 0.4;
/** ms after which a link that has not finished is left to PIXI (it compiles on first use, as it always did). */
const LINK_TIMEOUT_MS = 8000;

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

/** Pass 1 / 2: one direction of the separable Gaussian; pass 1 computes the blur size (alpha out), pass 2 reads it. */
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
uniform float uFirst;         // 1: pass 1 (blur size from coc()), 0: pass 2 (from the input's alpha)
${COC_GLSL}
void main(void){
  vec2 tc = vTextureCoord * uTc;
  vec4 c0 = texture(uSampler, clamp(tc, uClampUv.xy, uClampUv.zw));
  float k = uFirst > 0.5 ? coc(vScreen) : c0.a;
  float sg = k * uSigma;
  if (sg < 0.3) { fragColor = vec4(c0.rgb, k); return; }
  float stp = ${TAP_SIGMAS.toFixed(2)} * sg / uTaps;
  vec3 acc = vec3(0.0);
  float ws = 0.0;
  for (int i = -${MAX_TAPS}; i <= ${MAX_TAPS}; i++) {
    float fi = float(i);
    if (abs(fi) > uTaps) continue;
    float x = fi * stp;
    vec3 c = texture(uSampler, clamp(tc + uPx * x, uClampUv.xy, uClampUv.zw)).rgb;
    float w = exp(-0.5 * x * x / (sg * sg)) * (1.0 + uBokeh * 5.0 * smoothstep(0.62, 0.95, max(c.r, max(c.g, c.b))));
    acc += c * w;
    ws += w;
  }
  fragColor = vec4(acc / ws, k);
}`;

/** Pass 3: sharp and blurred mixed by the blur size, then the preset's colour. */
export const FRAG_MIX = `#version 300 es
precision highp float;
in vec2 vTextureCoord;
in vec2 vScreen;
out vec4 fragColor;
uniform sampler2D uSampler;   // the picture as drawn (premultiplied)
uniform sampler2D uBlur;      // passes 1 + 2: rgb blurred, a = blur size
uniform vec2 uBlurTc;         // vTextureCoord -> blur uv
uniform vec4 uBlurClamp;
uniform vec2 uBlurTexel;      // half a blur texel (uv)
uniform float uSigma;         // full sigma (screen px)
uniform float uTexelPx;       // screen px per blur texel
uniform float uSat;
uniform float uCon;
uniform float uVig;
uniform vec2 uCenter;
uniform float uDiag;
vec4 B(vec2 o){ return texture(uBlur, clamp(vTextureCoord * uBlurTc + o, uBlurClamp.xy, uBlurClamp.zw)); }
void main(void){
  vec4 s = texture(uSampler, vTextureCoord);
  // (a tent over 2 x 2 bilinear taps: no blocks from the low-resolution buffer)
  vec4 b = 0.25 * (B(-uBlurTexel) + B(uBlurTexel) + B(vec2(uBlurTexel.x, -uBlurTexel.y)) + B(vec2(-uBlurTexel.x, uBlurTexel.y)));
  // (the buffer is already ~0.75 texel soft: below that the sharp picture is mixed in, the same look in both qualities)
  float m = smoothstep(0.0, 1.0, b.a * uSigma / (0.75 * uTexelPx));
  vec3 c = mix(s.rgb, b.rgb, m);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat);
  c = (c - 0.5 * s.a) * uCon + 0.5 * s.a;
  c *= 1.0 - uVig * smoothstep(0.35, 1.0, length(vScreen - uCenter) / uDiag);
  fragColor = vec4(clamp(c, 0.0, max(s.a, 1e-4)), s.a);
}`;

/**
 * deps (main.mjs): MODULE_ID, view() = the parallax's live view (its depth), refresh(why), background() = the scene's background mesh,
 * frameState() = the parallax's per-frame lean, heightAt(x, y) / tokenHeight(t) / tokenShift(t) = api.surface's, rawFlag(scene) =
 * the scene's flag with the scene configuration's unsaved values on top, depthWanted() = the GM's depth preview wants the depth.
 */
export function createTiltShift(deps) {
  const MOD = deps.MODULE_ID;
  const get = (k, d) => settingGet(k, d, MOD);
  let quality = QUALITY.full;
  let override;                  // api.tiltShift.preview(id): this client only, not saved (undefined = none)
  let filter = null, blurF = null, linked = false, linkP = null;
  // the live state: the shown parameters (eased from `from` to `to` since t0), the focus point and its height, the fade of the depth
  const st = { id: null, why: "world", cur: null, from: null, to: null, t0: 0, off: false, kind: "centre", fromKind: "centre", focus: null, fh: null, depthW: 0, lastT: 0, attached: false, onPre: null };
  const fs = { on: false };      // this frame's uniforms (prerender)
  const stats = { applies: 0, cpuMs: 0, attaches: 0, detaches: 0 };

  function decision(scene = canvas?.scene) {
    const d = decideTilt({ world: get(TILT_KEY, "off"), flag: deps.rawFlag(scene), isGM: !!game.user?.isGM, optOut: get(TILT_OPT_OUT_KEY, true) !== false,
      clientOff: get(TILT_OFF_KEY, false) === true });
    if (override !== undefined) return override ? { id: override, why: "" } : { id: null, why: "client" };
    return d;
  }
  /** Should the parallax load the scene's depth for the tilt-shift alone (main.mjs start: a view for the depth only)? */
  const wantsDepth = (scene = canvas?.scene) => { const id = decision(scene).id; return !!id && PRESETS[id].depth > 0; };

  // ------------------------------------------------------------------ programs and the filter

  const programs = () => [PIXI.Program.from(VS, FRAG_BLUR, "moinens-map-parallax-tilt-blur"), PIXI.Program.from(VS, FRAG_MIX, "moinens-map-parallax-tilt-mix")];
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
      uFirst: 1, ...cocUniforms()
    });
    const F = class MapTiltShiftFilter extends PIXI.Filter {
      apply(fm, input, output, clear) { pass(this, fm, input, output, clear); }
    };
    filter = new F(VS, FRAG_MIX, {
      otherMatrix: new PIXI.Matrix(), uBlur: PIXI.Texture.EMPTY, uBlurTc: new Float32Array([1, 1]), uBlurClamp: new Float32Array(4),
      uBlurTexel: new Float32Array(2), uSigma: 0, uTexelPx: 1, uSat: 1, uCon: 1, uVig: 0, uCenter: new Float32Array(2), uDiag: 1
    });
    filter.padding = 0;
    blurF.padding = 0;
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
      u.uBlur = input; u.uSigma = 0; u.uSat = 1; u.uCon = 1; u.uVig = 0;
      u.uBlurTc[0] = u.uBlurTc[1] = 1; clampOf(u.uBlurClamp, input, fr);
      fm.applyFilter(f, input, output, clear);
      return;
    }
    const res = Math.max(0.05, (input.resolution || 1) * quality.scale);
    const t1 = fm.getFilterTexture(input, res), t2 = fm.getFilterTexture(input, res);
    try {
      Object.assign(bu, fs.coc);
      bu.uTaps = quality.taps; bu.uBokeh = fs.bokeh;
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
      u.uSat = fs.sat; u.uCon = fs.con; u.uVig = fs.vig; u.uCenter[0] = fs.cx; u.uCenter[1] = fs.cy; u.uDiag = fs.diag;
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
    depthNeed(d);
    if (d.id === st.id) return;
    const now = performance.now();
    const to = d.id ? paramsOf(d.id) : null;
    // (from what is shown now; nothing shown: the target's own shape at no strength, so only the strength fades in)
    const shown = st.cur ? { ...st.cur } : to ? neutralOf(to) : null;
    st.id = d.id;
    // (the focus point aims from what it followed into what it will follow: handoverTarget)
    st.fromKind = st.attached ? st.kind : ((to ? PRESETS[d.id].follow : null) ?? "centre");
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

  /** The parallax view loads the depth for us when only we need it, and gives it back when nobody does (main.mjs start). */
  function depthNeed(d) {
    const v = deps.view();
    if (!v || !canvas?.ready) return;
    const want = !!d.id && PRESETS[d.id].depth > 0;
    if (want && !v.d?.on && PREVIEW_ONLY_WHY.has(v.d?.why)) deps.refresh("tilt");
    else if (!want && v.d?.depthOnly && !deps.depthWanted()) deps.refresh("tilt");
  }

  /** The scene went away: everything off at once (no fade), the focus forgotten. */
  function tearDown() {
    detach();
    Object.assign(st, { id: null, cur: null, from: null, to: null, off: false, kind: "centre", fromKind: "centre", focus: null, fh: null, depthW: 0, lastT: 0 });
  }

  // ------------------------------------------------------------------ per frame (prerender, only while attached)

  const scr = { x: 0, y: 0 };
  /** Scene point -> screen px (the stage's transform). */
  const toScreen = (x, y) => { const wt = canvas.stage.worldTransform; scr.x = wt.a * x + wt.c * y + wt.tx; scr.y = wt.b * x + wt.d * y + wt.ty; return scr; };
  /** The token this client focuses on: its first controlled one, else its character's on this scene. */
  function focusToken() {
    const c = canvas.tokens?.controlled?.[0];
    if (c && !c.destroyed) return c;
    const a = game.user?.character;
    return a ? canvas.tokens?.placeables?.find((t) => t.actor === a && t.visible) ?? null : null;
  }
  /** Where the focus wants to be this frame (screen px) and the height there (null: the ground). */
  function target(followKind, W, H) {
    if (followKind === "cursor") {
      const m = canvas.mousePosition;
      if (m && Number.isFinite(m.x)) { const s = toScreen(m.x, m.y); return { x: s.x, y: s.y, h: deps.heightAt(m.x, m.y) }; }
    } else if (followKind === "token") {
      const t = focusToken();
      if (t) {
        const c = t.center, sh = deps.tokenShift(t), s = toScreen(c.x + (sh?.x ?? 0), c.y + (sh?.y ?? 0));
        return { x: s.x, y: s.y, h: deps.tokenHeight(t) ?? deps.heightAt(c.x, c.y) };
      }
    }
    return { x: W / 2, y: H / 2, h: null };
  }
  /** The parallax's depth this frame: {tex, info, s2m}, or null (none loaded, not live yet). */
  function depthNow() {
    const v = deps.view(), mesh = deps.background();
    if (!v || v.phase !== "live" || !v.depthTex || !v.info || !mesh || mesh.destroyed) return null;
    const o = mesh._texture?.orig;
    if (!o?.width) return null;
    const m = screenToUv(mesh.worldTransform, o.width, o.height, mesh.anchor?.x ?? 0, mesh.anchor?.y ?? 0);
    return m ? { tex: v.depthTex, info: v.info, m } : null;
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
    const followKind = (st.off ? null : PRESETS[st.id]?.follow) ?? "centre";
    st.kind = followKind;
    // the depth: fades in when it arrives (a scene whose depth loads after the tilt-shift is on), gone at once when it goes
    const dn = depthNow();
    st.depthW = dn ? Math.min(1, st.depthW + dt * 1000 / TRANS_MS) : 0;
    const ground = dn ? dn.info.ground : 0;
    // during a hand-over between two kinds of follow, the target eases from the old one to the new one (no jump, no snap)
    let tg = target(followKind, W, H);
    if (t < 1 && st.fromKind !== followKind) tg = handoverTarget(target(st.fromKind, W, H), tg, t, ground);
    st.focus = st.focus ? follow(st.focus, tg, dt, c.tau) : { x: tg.x, y: tg.y };
    const fhTarget = ground + (tg.h !== null && Number.isFinite(tg.h) ? (tg.h - ground) * c.fh : 0);
    st.fh = st.fh === null || !dn ? fhTarget : follow({ x: st.fh, y: 0 }, { x: fhTarget, y: 0 }, dt, RACK_TAU).x;
    const sigma = sigmaMax(c, H), ax = axisOf(c.angle);
    const cu = fs.coc ??= cocUniforms();
    cu.uFocus[0] = st.focus.x; cu.uFocus[1] = st.focus.y; cu.uAxis[0] = ax.x; cu.uAxis[1] = ax.y;
    cu.uBandPx = c.band * H; cu.uRampPx = c.ramp * H; cu.uSpot = c.spot; cu.uAspect = c.aspect;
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
  }

  // ------------------------------------------------------------------ settings, scene configuration, hooks

  function register() {
    const F = foundry.data.fields, L = (k) => `MMPX.Tilt.Preset.${k}`;
    const onChange = () => update();
    game.settings.register(MOD, TILT_KEY, {
      name: "MMPX.Settings.Tilt.Name", hint: "MMPX.Settings.Tilt.Hint", scope: "world", config: true,
      type: new F.StringField({ choices: Object.fromEntries(WORLD_CHOICES.map((k) => [k, L(k)])), initial: "off" }), onChange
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
  }

  /** The scene configuration's Parallax tab (scene-config.mjs builds it first): a Tilt-shift fieldset with the scene's choice. */
  function sceneTab(app, element) {
    try {
      if (!game.user?.isGM) return;
      const root = element instanceof HTMLElement ? element : element?.[0];
      const wrap = root?.querySelector(".mmpx-scene");
      if (!wrap || wrap.querySelector(".mmpx-tilt")) return;
      const T = (k) => esc(game.i18n.localize(`MMPX.Tilt.${k}`));
      const cur = sceneChoice(app.document?.flags?.[MOD]);
      const world = game.i18n.localize(`MMPX.Tilt.Preset.${get(TILT_KEY, "off")}`);
      const fsEl = document.createElement("fieldset");
      fsEl.className = "mmpx-tilt";
      fsEl.innerHTML = `
        <legend>${T("Legend")}</legend>
        <div class="form-group">
          <label>${T("Scene")}</label>
          <div class="form-fields"><select name="flags.${MOD}.${TILT_FLAG}">${SCENE_CHOICES.map((k) => `<option value="${k}"${k === cur ? " selected" : ""}>${T(`Preset.${k}`)}</option>`).join("")}</select></div>
          <p class="hint">${esc(game.i18n.format("MMPX.Tilt.SceneHint", { world }))}</p>
          <p class="hint mmpx-tilt-about"></p>
        </div>`;
      const sel = fsEl.querySelector("select"), about = fsEl.querySelector(".mmpx-tilt-about");
      const show = () => {
        const k = sel.value === "world" ? get(TILT_KEY, "off") : sel.value;
        about.textContent = PRESET_IDS.includes(k) ? game.i18n.localize(`MMPX.Tilt.About.${k}`) : "";
      };
      sel.addEventListener("change", show);
      show();
      const others = wrap.querySelector(".mmpx-others");
      if (others) wrap.insertBefore(fsEl, others); else wrap.append(fsEl);
    } catch (e) { console.warn(`${MOD} | tilt-shift scene config`, e); }
  }

  const api = {
    /** The preset ids. */
    presets: PRESET_IDS,
    /** What this client shows now. */
    status: () => ({
      preset: st.id, why: st.why, attached: st.attached, linked, fading: !!st.cur && (performance.now() - st.t0) < TRANS_MS, off: st.off,
      focus: st.focus ? { x: Math.round(st.focus.x), y: Math.round(st.focus.y) } : null, focusHeight: st.fh, depth: st.depthW,
      sigma: fs.on ? fs.sigma : 0, quality: quality === QUALITY.light ? "light" : "full", stats: { ...stats }
    }),
    /** This client only, never saved: show preset `id` (or "off") whatever the world and scene say; null = back to them. */
    preview(id = null) { override = id === null ? undefined : (PRESET_IDS.includes(id) ? id : ""); update(); }
  };

  return { register, update, wantsDepth, api, changed: () => update() };
}
