// The map parallax filter on the scene background (canvas.primary.background), in Foundry's own PIXI 7 context, and the depth
// texture uploaded in strips. The pattern is ai-gen's token parallax filter (token-parallax.mjs: a filter on a PrimarySpriteMesh,
// calculateSpriteMatrix for the texture uv). The ray search IS ai-gen's: the GLSL comes from api.parallaxLib marchGlsl (the
// function the portrait window and the token filter compile; aigen.mjs), only what it is fed is the map's (core.mjs, proposal
// §2 A; until 2026-12-02 this file carried a forked copy of it):
//   - the lean L(s) = k zoom (s - c), capped, is per screen pixel; ground pixels never move (focus = ground): the march's
//     sample position at height h is the map uv of s - L (h - ground);
//   - the march runs only over the map's own height range [hMin, hMax] and its step count is per pixel (pixels near the
//     screen centre barely move and take few steps);
//   - the colour is read from the filter's INPUT (the background exactly as Foundry / other modules drew it) wherever the
//     shifted point is on screen, and from the map texture itself (mipmapped) only for the thin band whose source lies off
//     screen; the output alpha is the input's alpha (the background's silhouette never changes).
// GLSL ES 3.00 (PIXI 7 compiles `#version 300 es` programs as they are on WebGL2).
import { MAX_STEPS, BISECT } from "./core.mjs";
import { settingGet, UNSET } from "./sync/settings.mjs";
import { lib } from "./aigen.mjs";
import { SHADOW_STEPS, GAIN, GLOW, KNEE, tileDetailM, mapDetailM, selfDetailU } from "./light.mjs";
import { basicsGlsl, shadowGlsl, TEX3 } from "./shade-glsl.mjs";
import {
  PROBE_TEXELS, WALL_PX, STRETCH, WALL_TOP, WALL_FOOT, GROUND_SHADE, GROUND_TAPS, SAME_AS_GROUND, WALL_CONTRAST,
  EDGES_KEY, EDGES_DEFAULT, OLD_EDGE_KEYS, edgeModeFor
} from "./edge-core.mjs";

/**
 * The steep-edge switch of this client (edge-core.mjs): {on}, set from the client setting (never read per frame from
 * game.settings). Both filter classes copy it into uEdge on every apply (the map and plain tiles: auto; destruction: ground).
 */
export const edgeLook = { on: EDGES_DEFAULT };

export const VS = `#version 300 es
in vec2 aVertexPosition;
uniform mat3 projectionMatrix;
uniform vec4 inputSize;
uniform vec4 outputFrame;
uniform mat3 otherMatrix;
out vec2 vTextureCoord;
out vec2 vMapUv;
out vec2 vScreen;
void main(void){
  vec2 position = aVertexPosition * max(outputFrame.zw, vec2(0.0)) + outputFrame.xy;
  gl_Position = vec4((projectionMatrix * vec3(position, 1.0)).xy, 0.0, 1.0);
  vTextureCoord = aVertexPosition * (outputFrame.zw * inputSize.zw);
  vMapUv = (otherMatrix * vec3(vTextureCoord, 1.0)).xy;
  vScreen = position;
}`;

/**
 * Tiles (tiles.mjs): the same lean and light over the SCENE's depth, so a tile is draped on the map under it and moves / is lit
 * exactly like the background at every pixel (no seams, no swimming). vMapUv is the scene map uv of the screen pixel
 * (uScreenMap: screen px -> map uv, from the background mesh); vTileUv is the tile's own texture uv (otherMatrix =
 * calculateSpriteMatrix of the tile mesh), used only for tile pixels whose source lies off screen.
 */
export const VS_TILE = `#version 300 es
in vec2 aVertexPosition;
uniform mat3 projectionMatrix;
uniform vec4 inputSize;
uniform vec4 outputFrame;
uniform mat3 otherMatrix;
uniform mat3 uScreenMap;
out vec2 vTextureCoord;
out vec2 vMapUv;
out vec2 vTileUv;
out vec2 vScreen;
void main(void){
  vec2 position = aVertexPosition * max(outputFrame.zw, vec2(0.0)) + outputFrame.xy;
  gl_Position = vec4((projectionMatrix * vec3(position, 1.0)).xy, 0.0, 1.0);
  vTextureCoord = aVertexPosition * (outputFrame.zw * inputSize.zw);
  vMapUv = (uScreenMap * vec3(position, 1.0)).xy;
  vTileUv = (otherMatrix * vec3(vTextureCoord, 1.0)).xy;
  vScreen = position;
}`;

/**
 * The fragment shader. `light` adds the cursor light (light.mjs; proposal §7): the surface the pixel shows (its flat map
 * position P = screen + d and height h, so the light sticks to the map while it leans) is lit by a point light above the ground
 * under the cursor: Lambert from the baked slope map, a Gaussian spot, and a short shadow march towards the light through the
 * height field (only over the part of the ray still below the map's highest point; per-texel dither against step banding).
 * Outside the spot the background is darkened by uAmb. Pixels outside the spot skip all of it. Scenes without the light use
 * the plain program (the light costs them nothing).
 */
export function fragmentSource(light = false, tile = false, detail = false, glow = false) {
  detail = detailOf(light, tile, detail);
  glow = glow && light && !tile;
  // the light at this pixel's surface (the map's main and the night lift share it): k = the direct light, amb = the ambient
  const terms = !light ? "" : detail ? `  vec2 sd = uSteady > 0.0 ? detailSlope(vScreen + d) : vec2(0.0);
  float amb = uAmb * relief(uSteady * sd);   // "whole map": the steady relief on the whole surface, weak, the same fixed light
  float k = dot(uLightCol, uLightCol) > 0.0 ? direct(vScreen + d, h, sd) : 0.0;` : `  float k = dot(uLightCol, uLightCol) > 0.0 ? direct(vScreen + d, h) : 0.0;`;
  return `#version 300 es
precision highp float;
in vec2 vTextureCoord;
in vec2 vMapUv;
in vec2 vScreen;${tile ? `
in vec2 vTileUv;
uniform mat3 otherMatrix;
uniform float uAlpha;         // the tile mesh's alpha (its off-screen sources only)
uniform float uTileH;         // < 0: draped on the map; else a raised tile, rigid and flat at this height
uniform float uLinear;        // 1: a LINEAR layer (moinen-maps' weather ground, drape.mjs: (add, 1 - k), the frame becomes dst k + add):
                              //   a purely additive pixel (alpha 0) is kept, the light scales it linearly (no knee)` : ""}
out vec4 fragColor;
uniform sampler2D uSampler;   // the background as drawn (premultiplied)
uniform sampler2D uDepth;     // R8 heights at map uv (1 = near), in the live code: height = mix(uLo, 1, byte)
uniform float uLo;            // the code's bottom (0 plain; < 0 with crater pits below 0: core.mjs byteH)
uniform sampler2D uMap;       // the ${tile ? "tile's" : "background"} texture (off-screen sources only)
uniform vec4 inputSize;
uniform vec4 inputClamp;
uniform vec4 uS2U;            // screen px delta -> map uv delta: du = x dx + z dy, dv = y dx + w dy
uniform vec2 uCenter;         // screen centre (px)
uniform float uKZ;            // k * zoom (* fade)
uniform float uCap;           // lean cap (screen px)
uniform float uGround;
uniform float uHMin;
uniform float uHMax;
uniform float uTexPerPx;      // depth texels per screen px
uniform float uMaxSteps;
uniform float uEdge;          // steep edges: 0 as stretched, 1 auto (wall / ground), 2 ground (edge-core.mjs)
${light ? `uniform sampler2D uSlope;   // RG8 companded slopes (height units per depth texel)
uniform vec2 uDepthSize;      // depth texels
uniform vec2 uLightS;         // light (screen px, flat map)
uniform float uLightR;        // spot radius (screen px)
uniform float uLightZ;        // light height above the ground (screen px)
uniform float uZR;            // screen px per height unit
uniform vec3 uLightCol;       // colour * strength * fade
uniform float uAmb;           // 1 - shade * fade
` : ""}${glow ? `uniform vec3 uDark;           // the night lift (light.mjs nightLift): Foundry's illumination baseline now (mix(daylight, darkness, level))
uniform vec3 uDay;            // its daylight colour
` : ""}${detail === true ? `uniform sampler2D uDetail;  // RG8 surface texture: the map picture's bump gradients (light.mjs detailMap), lighting only
uniform float uDetailK;       // byte units -> slope (light.mjs detailGain)
` : ""}${detail === "tile" || detail === "map" ? `uniform sampler2D uDetail;  // RG8 surface texture (light.mjs detailMap): ${detail === "tile" ? "the tile picture's own, at tile uv" : "the map's, at map uv"}
uniform vec4 uDetailM;        // (byte - 128) -> screen slope: x = dot(xy, g), y = dot(zw, g) (light.mjs ${detail === "tile" ? "tileDetailM" : "mapDetailM"})
` : ""}${detail === "self" ? `uniform vec3 uSelf;          // the layer's own relief (light.mjs selfDetailU): gain, step (screen px), soft clip
// the drawn luminance at input coord tc (premultiplied input, unpremultiplied here); where the layer is (partly) empty it leans to
// f (the centre's), so the layer's own outline over the map is no bevel
float selfLum(vec2 tc, float f){
  vec4 c = textureLod(uSampler, clamp(tc, inputClamp.xy, inputClamp.zw), 0.0);
  float y = c.a > 0.004 ? dot(c.rgb / c.a, vec3(0.2126, 0.7152, 0.0722)) : f;
  return mix(f, y, clamp(c.a, 0.0, 1.0));
}
` : ""}${detail ? `uniform float uSteady;        // "whole map" (light.mjs steadyOf): share of the texture's slope lighting the ambient everywhere; 0 = only in the light
` : ""}
float H(vec2 uv){ return mix(uLo, 1.0, textureLod(uDepth, uv, 0.0).r); }
vec2 uvOf(vec2 d){ return vMapUv + vec2(uS2U.x * d.x + uS2U.z * d.y, uS2U.y * d.x + uS2U.w * d.y); }
// the ray search (ai-gen parallax-march.mjs via api.parallaxLib): from uHMax down to uHMin, the sample of height h at s - L (h - g)
${lib("parallax").marchGlsl({ name: "march", params: "vec2 L", at: (hh) => `uvOf(-L * (${hh} - uGround))`, maxSteps: MAX_STEPS, bisect: BISECT })}

// The colour (premultiplied) of the flat ${tile ? "tile" : "map"} at shift d: the input where it is on screen, else the ${tile ? "tile's" : "map's"} own texture.
vec4 src(vec2 d, vec2 gx, vec2 gy){
  vec2 tc = vTextureCoord + d * inputSize.zw;${glow ? `
  // (the night lift: its input is no picture; the map's own texture everywhere)
  return textureGrad(uMap, clamp(uvOf(d), 0.0, 1.0), gx, gy);` : ""}
  if (tc.x >= inputClamp.x && tc.y >= inputClamp.y && tc.x <= inputClamp.z && tc.y <= inputClamp.w) return textureLod(uSampler, tc, 0.0);
${tile ? `  // (off screen: the tile's own texture; outside the tile nothing)
  vec2 tu = (otherMatrix * vec3(tc, 1.0)).xy;
  return tu.x >= 0.0 && tu.y >= 0.0 && tu.x <= 1.0 && tu.y <= 1.0 ? textureGrad(uMap, tu, gx, gy) * uAlpha : vec4(0.0);` : `  return textureGrad(uMap, clamp(uvOf(d), 0.0, 1.0), gx, gy);`}
}

// The parallax: the colour this pixel shows (premultiplied), the shift d (screen px) to the flat map position of that surface
// and its height h.
vec4 lean(vec4 orig, vec2 gx, vec2 gy, out vec2 d, out float h){
  d = vec2(0.0);
  h = ${light ? "H(vMapUv)" : "uGround"};
  vec2 L = uKZ * (vScreen - uCenter);
  float m = length(L);
  if (m > uCap) { L *= uCap / max(m, 1e-6); m = uCap; }
  float hit = -1.0, hitTop = 0.0;
${tile ? `  if (uTileH >= 0.0) {
    // raised tile (above the floor of its level, e.g. a roof): one rigid plane at uTileH, no march
    h = uTileH;
    d = -L * (uTileH - uGround);
    if (dot(d, d) < 1e-4) { d = vec2(0.0); return orig; }
  } else {
` : ""}  float travel = m * (uHMax - uHMin);
  if (travel < 0.05) return orig;
  float n = clamp(ceil(travel * uTexPerPx / 1.5) + 3.0, 3.0, uMaxSteps);
  h = march(L, uHMax, uHMin, n, hit, hitTop);
  d = -L * (h - uGround);
  if (dot(d, d) < 1e-4) { d = vec2(0.0); return orig; }
${tile ? "  }\n" : ""}  vec4 c = src(d, gx, gy);
  // steep edges (edge-core.mjs edgeStep / pictureAgrees): the side of a tall thing reads the roof folded down (a wall) or the
  // ground mirrored across the foot instead of one edge texel stretched; only pixels the march found on such a side
  // (hit: the march's -1.0 = none; every hit lies in [uHMin, uHMax], and uHMin >= the code's bottom > -1)
  if (uEdge > 0.5 && hit >= uHMin) {
    vec2 u = L / max(m, 1e-6);
    float kpx = ${PROBE_TEXELS.toFixed(1)} / max(uTexPerPx, 1e-4);
    float top = max(hitTop, H(uvOf(d + u * kpx))), foot = min(h, H(uvOf(d - u * kpx)));
    float below = (top - h) * m;
    float w = smoothstep(${WALL_PX[0].toFixed(2)}, ${WALL_PX[1].toFixed(2)}, below) * smoothstep(${STRETCH[0].toFixed(2)}, ${STRETCH[1].toFixed(2)}, (top - foot) * m / (2.0 * kpx));
    if (w > 0.0) {
      float f = clamp((top - h) / max(top - foot, 1e-4), 0.0, 1.0);
      vec4 e = vec4(0.0);
      float a = 0.0;
      if (uEdge < 1.5) {
        // auto: the wall, unless the picture shows no edge here (the stretched rim has the ground's colour) and the wall would
        // stand out from it - AI depth off the picture (a light patch, a doorway): a dark block on a plain floor
        e = src(d + u * below, gx, gy);
        e.rgb *= mix(${WALL_TOP.toFixed(3)}, ${WALL_FOOT.toFixed(3)}, f);
        vec3 g1 = src(d - u * (${(GROUND_TAPS[0] / PROBE_TEXELS).toFixed(1)} * kpx), gx, gy).rgb, g2 = src(d - u * (${(GROUND_TAPS[1] / PROBE_TEXELS).toFixed(1)} * kpx), gx, gy).rgb;
        float same = 1.0 - smoothstep(${SAME_AS_GROUND[0].toFixed(3)}, ${SAME_AS_GROUND[1].toFixed(3)}, max(length(c.rgb - g1), length(c.rgb - g2)));
        a = 1.0 - same * smoothstep(${WALL_CONTRAST[0].toFixed(3)}, ${WALL_CONTRAST[1].toFixed(3)}, length(c.rgb - e.rgb));
      }
      if (a < 1.0) {
        // the ground: mirrored across the foot, a little darker right under the roof
        vec4 g = src(d - u * ((h - foot) * m), gx, gy);
        e = mix(vec4(g.rgb * (1.0 - ${GROUND_SHADE.toFixed(3)} * (1.0 - f)), g.a), e, a);
      }
      c = mix(c, e, w);
    }
  }
${tile ? `  // the tile moves with the surface it lies on: where that surface shows no tile, the pixel is empty (the map shows through)
  if (c.a <= 0.004 && (uLinear < 0.5 || max(c.r, max(c.g, c.b)) <= 0.004)) { d = vec2(0.0); return vec4(0.0); }
  return c;` : `  if (c.a <= 0.004) { d = vec2(0.0); return orig; }
  return vec4(c.rgb / c.a * orig.a, orig.a);`}
}
${light ? `${basicsGlsl(TEX3)}${shadowGlsl(TEX3, "mmpxShadow", SHADOW_STEPS)}${detail ? `
// the surface texture's slope at flat position P (no pixel moves; lighting only)
vec2 detailSlope(vec2 P){${detail === true ? `
  return (textureLod(uDetail, uvOf(P - vScreen), 0.0).rg * 255.0 - 128.0) * (uDetailK / 127.0);` : ""}${detail === "tile" || detail === "map" ? `
  vec2 dg = textureLod(uDetail, ${detail === "tile" ? "(otherMatrix * vec3(vTextureCoord + (P - vScreen) * inputSize.zw, 1.0)).xy" : "uvOf(P - vScreen)"}, 0.0).rg * 255.0 - 128.0;
  return vec2(dot(uDetailM.xy, dg), dot(uDetailM.zw, dg));` : ""}${detail === "self" ? `
  // the layer's own relief (moinen-maps' damage, drape.mjs): its drawn luminance as a bump (bright = high), central differences one
  // art px around the surface point, soft-clipped
  vec2 sc = vTextureCoord + (P - vScreen) * inputSize.zw, st = uSelf.y * inputSize.zw;
  vec4 c0 = textureLod(uSampler, clamp(sc, inputClamp.xy, inputClamp.zw), 0.0);
  float y0 = c0.a > 0.004 ? dot(c0.rgb / c0.a, vec3(0.2126, 0.7152, 0.0722)) : 0.0;
  vec2 sg = vec2(selfLum(sc + vec2(st.x, 0.0), y0) - selfLum(sc - vec2(st.x, 0.0), y0), selfLum(sc + vec2(0.0, st.y), y0) - selfLum(sc - vec2(0.0, st.y), y0));
  return sg * (uSelf.x / (1.0 + length(sg) * uSelf.z));` : ""}
}
// a slope s lit from DETAIL_LIGHT, not the cursor (no lens): brightness only, 1 on flat ground (shade-glsl.mjs)
float relief(vec2 s){ return mmpxTexRelief(s); }
` : ""}
// direct light at the surface (flat position P, height h): spot * Lambert * shadow${detail ? " (* the texture's relief, slope sd)" : ""}
float direct(vec2 P, float h${detail ? ", vec2 sd" : ""}){
  vec2 v = uLightS - P;
  float dd = dot(v, v);
  float att = exp(-dd / (uLightR * uLightR));
  if (att < 0.004) return 0.0;
  vec2 puv = uvOf(P - vScreen);
  vec2 sl = mmpxSlopeAt(uSlope, puv, uZR * uTexPerPx);   // screen px of height per screen px${tile ? `
  if (uTileH >= 0.0) sl = vec2(0.0);   // (a raised tile is a flat plane)` : ""}${detail ? `
  if (uSteady <= 0.0) sd = detailSlope(P);   // ("only in the light": read here, after the spot test)
  att *= relief(sd);` : ""}
  float lam = mmpxLambert(sl, vec3(v, uLightZ - (h - uGround) * uZR));
  if (lam <= 0.0) return 0.0;
  // the shadow march towards the light (shade-glsl.mjs; per-texel dither fixed to the map, so it never crawls while the camera moves)
  vec2 duv = vec2(uS2U.x * v.x + uS2U.z * v.y, uS2U.y * v.x + uS2U.w * v.y);
  float vis = mmpxShadow(uDepth, uLo, puv, duv, h, uGround + uLightZ / uZR, uHMax, uZR, sqrt(dd), mmpxDither(puv, uDepthSize), ${SHADOW_STEPS}.0);
  return att * lam * vis;
}
` : ""}
${glow ? `void main(void){
  // the night lift (light.mjs nightLift): the same surface, the same direct light as the map's pixel here, written into Foundry's
  // illumination (MAX); where the light does not reach, nothing
  vec2 gx = dFdx(vMapUv), gy = dFdy(vMapUv);
  vec2 d; float h;
  lean(vec4(1.0), gx, gy, d, h);
${terms}
  if (k <= 0.0) { fragColor = vec4(0.0); return; }
  vec3 w = ${GAIN.toFixed(4)} * uLightCol * k;
  fragColor = vec4((${detail ? "amb" : "uAmb"} * uDark + uDay * w) / (${detail ? "amb" : "uAmb"} + w), 1.0);
}` : `void main(void){
  // (derivatives before any branch: later reads sit in non-uniform control flow; the input and depth have no mipmaps)
  vec2 gx = dFdx(${tile ? "vTileUv" : "vMapUv"}), gy = dFdy(${tile ? "vTileUv" : "vMapUv"});
  vec4 orig = textureLod(uSampler, vTextureCoord, 0.0);
${tile ? "" : `  if (orig.a <= 0.0) { fragColor = orig; return; }
`}  vec2 d; float h;
  vec4 c = lean(orig, gx, gy, d, h);
${tile ? `  if (c.a <= 0.0 && (uLinear < 0.5 || max(c.r, max(c.g, c.b)) <= 0.0)) { fragColor = vec4(0.0); return; }
` : ""}${light ? `${terms}${tile ? `
  // (a linear layer: its add lit like the map under it, its cover glowing like the map; no unpremultiply, no knee)
  if (uLinear > 0.5) { fragColor = vec4(c.rgb * (${detail ? "amb" : "uAmb"} + ${GAIN.toFixed(4)} * uLightCol * k) + ${GLOW.toFixed(4)} * uLightCol * k * c.a, c.a); return; }` : ""}
  vec3 a = c.a > 0.0 ? c.rgb / c.a : vec3(0.0);
  vec3 x = a * (${detail ? "amb" : "uAmb"} + ${GAIN.toFixed(4)} * uLightCol * k) + ${GLOW.toFixed(4)} * uLightCol * k;
  // highlights roll off above max(knee, the map's own colour) instead of clipping: lit concrete keeps its texture
  vec3 th = max(vec3(${KNEE.toFixed(4)}), a), sp = max(vec3(1.0) - th, vec3(1e-4));
  // (max: the exp of the unused branch must stay finite, or mix() gives NaN where x < th)
  x = mix(x, th + sp * (1.0 - exp(-max(x - th, vec3(0.0)) / sp)), step(th, x));
  fragColor = vec4(x * c.a, c.a);` : "  fragColor = c;"}
}`}`;
}
/**
 * Link program `p` in the background while `live()`; PIXI gets it once `ready()` says it is needed and the GPU has caught up (a fence),
 * then adopts the linked program (no second compile): the shared moinen-glwarm library's gated adoption (scripts/shared/glwarm/twin.mjs,
 * vendored byte-identically from Data/dev-shared/moinen-glwarm; it came from this module's own program-warm.mjs, 0.2.6, stall fix
 * 2026-12-03 dev/stall-load.mjs: PIXI's synchronous compile waited 117-154 ms behind a cold scene load's GPU work).
 * -> Promise<"ready"|"linked"|"compiled"|"noext"|"failed"|"gone">
 */
export { warmProgram } from "./shared/glwarm/index.mjs";

/** The shared program (PIXI caches programs by source: the filter built later gets this same object, warmed or not). */
export const program = (light = false, tile = false, detail = false, glow = false) => {
  const dt = detailOf(light, tile, detail), gl = glow && light && !tile;
  return PIXI.Program.from(tile ? VS_TILE : VS, fragmentSource(light, tile, dt, gl),
    `moinens-map-parallax${tile ? "-tile" : ""}${light ? "-light" : ""}${dt === true ? "-detail" : dt ? `-detail-${dt}` : ""}${gl ? "-glow" : ""}`);
};

/**
 * The surface texture variant of a program (dev/surface-detail.md): none (false) without the light; the background: true (any
 * truthy `detail`, the map's texture); tile programs: "tile" (the tile picture's own texture), "map" (moinen-maps' weather
 * ground layer: the map's texture under it) or "self" (moinen-maps' damage layer: a relief from its own drawing, no texture),
 * anything else none.
 */
export function detailOf(light, tile, detail) {
  if (!light || !detail) return false;
  if (!tile) return true;
  return detail === "tile" || detail === "map" || detail === "self" ? detail : false;
}

let StripClass = null;
/**
 * R8 (or RG8 with `ch` 2) texture data uploaded in strips: the first upload allocates the whole texture (no data), every later
 * `step()` sends the next rows (at most `bytes` per step). `done` once every row is on the GPU.
 */
export function stripResource(data, w, h, ch = 1) {
  if (!StripClass) {
    StripClass = class StripResource extends PIXI.Resource {
      constructor(d, ww, hh, cc) { super(ww, hh); this.data = d; this.ch = cc; this.rows = 0; this.rowsNext = hh; this.alloc = new WeakSet(); this.uploadMs = 0; }
      get done() { return this.rows >= this.height; }
      upload(renderer, baseTexture, glTexture) {
        const gl = renderer.gl, w2 = this.width, h2 = this.height, t0 = performance.now(), ch = this.ch;
        const ifmt = ch === 2 ? gl.RG8 : gl.R8, fmt = ch === 2 ? gl.RG : gl.RED;
        const align = gl.getParameter(gl.UNPACK_ALIGNMENT);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        if (!this.alloc.has(glTexture) || glTexture.width !== w2 || glTexture.height !== h2) {
          gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w2, h2, 0, fmt, gl.UNSIGNED_BYTE, null);
          glTexture.width = w2; glTexture.height = h2;
          glTexture.internalFormat = ifmt; glTexture.format = fmt; glTexture.type = gl.UNSIGNED_BYTE;
          this.alloc.add(glTexture);
          this.rows = 0;
        }
        const n = Math.min(this.rowsNext, h2 - this.rows);
        if (n > 0) {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.rows, w2, n, fmt, gl.UNSIGNED_BYTE, this.data.subarray(this.rows * w2 * ch, (this.rows + n) * w2 * ch));
          this.rows += n;
        }
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, align);
        this.uploadMs += performance.now() - t0;
        return true;
      }
    };
  }
  return new StripClass(data, w, h, ch);
}

/** A BaseTexture over a strip resource (R8 / RG8, linear, clamped, no mipmaps). */
export function depthBaseTexture(res) {
  return new PIXI.BaseTexture(res, {
    format: res.ch === 2 ? PIXI.FORMATS.RG : PIXI.FORMATS.RED, type: PIXI.TYPES.UNSIGNED_BYTE, scaleMode: PIXI.SCALE_MODES.LINEAR,
    mipmap: PIXI.MIPMAP_MODES.OFF, wrapMode: PIXI.WRAP_MODES.CLAMP, alphaMode: PIXI.ALPHA_MODES.NO_PREMULTIPLIED_ALPHA
  });
}

/**
 * Re-send texel rect `r` {x, y, w, h} of a strip texture that is already whole on the GPU (a flattened crater, drape.mjs): the
 * resource's data holds the new bytes. A texture not on the GPU yet (or recreated) sends every row from the data anyway.
 */
export function uploadRect(renderer, base, r) {
  const res = base.resource, gl = renderer?.gl, glt = base._glTextures?.[renderer?.CONTEXT_UID];
  if (!(r?.w > 0) || !(r?.h > 0)) return false;
  base.mmpxRev = (base.mmpxRev ?? 0) + 1;   // (the data changed: what was made from it is made again, tiltshift.mjs)
  // (not whole on the GPU yet: its strips read the data; WebGL 1: every row again)
  if (!res?.done) return false;
  if (!gl || !glt || renderer.context.webGLVersion < 2) { res.rows = 0; res.rowsNext = res.height; base.update(); return false; }
  renderer.texture.bind(base, 0);
  if (glt.dirtyId !== base.dirtyId) return true;   // (the bind sent it all)
  const ch = res.ch, fmt = ch === 2 ? gl.RG : gl.RED, align = gl.getParameter(gl.UNPACK_ALIGNMENT);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, res.width);
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, r.x);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.w, r.h, fmt, gl.UNSIGNED_BYTE, res.data.subarray(r.y * res.width * ch, (r.y + r.h) * res.width * ch));
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, align);
  return true;
}

/** Send the next strip (≤ `bytes`) of a strip texture to the GPU now. @returns {boolean} done */
export function uploadStep(renderer, base, bytes) {
  const res = base.resource;
  if (res.done) return true;
  res.rowsNext = Math.max(1, Math.floor(bytes / Math.max(1, res.width * res.ch)));
  base.update();
  renderer.texture.bind(base, 0);
  // any later upload PIXI starts on its own (a new GL texture after a context restore or texture GC) must send every row:
  // nothing calls uploadStep once the view is live
  res.rowsNext = res.height;
  return res.done;
}

let FilterClass = null;
/**
 * The filter class (made on first use: PIXI is a page global). `state()` returns the per-frame inputs (main.mjs). With a slope
 * texture the filter runs the light program (the light's inputs come in `state().light`: screen px, light.mjs lightUniforms).
 * `glow` (with a slope texture): the night lift instead (night-light.mjs; on a box in Foundry's illumination, blend MAX_COLOR):
 * its `night` = {dark, day: rgb arrays, flat: the layer is moved by the lighting warp, so it is drawn at the flat points}.
 */
export function filterClass() {
  if (FilterClass) return FilterClass;
  FilterClass = class MapParallaxFilter extends PIXI.Filter {
    constructor(depthTex, info, state, slopeTex = null, detailTex = null, glow = false) {
      const light = !!slopeTex, detail = light && !!detailTex;
      glow = glow && light;
      super(VS, fragmentSource(light, false, detail, glow), {
        uDepth: depthTex, uMap: PIXI.Texture.EMPTY, otherMatrix: new PIXI.Matrix(),
        uS2U: new Float32Array(4), uCenter: new Float32Array(2), uKZ: 0, uCap: 0,
        uGround: info.ground, uHMin: info.hMin, uHMax: info.hMax, uLo: info.lo ?? 0, uTexPerPx: 1, uMaxSteps: MAX_STEPS, uEdge: 0,
        ...(light ? {
          uSlope: slopeTex, uDepthSize: new Float32Array([info.w, info.h]), uLightS: new Float32Array(2), uLightR: 1, uLightZ: 1,
          uZR: 1, uLightCol: new Float32Array(3), uAmb: 1
        } : {}),
        ...(detail ? { uDetail: detailTex, uDetailK: 0, uSteady: 0 } : {}),
        ...(glow ? { uDark: new Float32Array(3), uDay: new Float32Array([1, 1, 1]) } : {})
      });
      this.light = light;
      this.detail = detail;
      this.glow = glow;
      this.night = null;
      this.padding = 0;
      this.info = info;
      // (not `state`: PIXI.Filter#state is its WebGL blend state; a function there left blending undefined)
      this.frameState = state;
      this._m = new PIXI.Matrix();
      this.applies = 0;
      this.cpuMs = 0;
    }

    apply(filterManager, input, output, clearMode) {
      const t0 = performance.now();
      const s = this.frameState(), u = this.uniforms, mesh = s?.mesh;
      if (mesh && !mesh.destroyed && mesh._texture?.orig?.width) {
        const m = filterManager.calculateSpriteMatrix(this._m, mesh);
        u.otherMatrix = m;
        const iw = input.width || 1, ih = input.height || 1;
        u.uS2U[0] = m.a / iw; u.uS2U[1] = m.b / iw; u.uS2U[2] = m.c / ih; u.uS2U[3] = m.d / ih;
        const wt = mesh.worldTransform, o = mesh._texture.orig;
        const screenW = Math.hypot(wt.a, wt.b) * o.width;
        u.uTexPerPx = screenW > 0 ? this.info.w / screenW : 1;
        u.uCenter[0] = s.cx; u.uCenter[1] = s.cy;
        u.uKZ = s.kz; u.uCap = s.cap;
        // (the march range follows the depth: a GM painting above the old top, a new save; depth-paint.md §5.1)
        u.uHMin = this.info.hMin; u.uHMax = this.info.hMax; u.uLo = this.info.lo ?? 0;
        u.uMap = mesh._texture;
        if (this.light) {
          const l = s.light;
          if (l) {
            u.uLightS[0] = l.x; u.uLightS[1] = l.y; u.uLightR = Math.max(1, l.radius); u.uLightZ = Math.max(1, l.lz); u.uZR = Math.max(1e-3, l.zr);
            u.uLightCol[0] = l.col[0]; u.uLightCol[1] = l.col[1]; u.uLightCol[2] = l.col[2]; u.uAmb = l.amb;
            if (this.detail) { u.uDetailK = l.detailK ?? 0; u.uSteady = l.steady ?? 0; }
          } else { u.uLightCol[0] = u.uLightCol[1] = u.uLightCol[2] = 0; u.uAmb = 1; if (this.detail) u.uSteady = 0; }
        }
      } else {
        u.uKZ = 0;
        if (this.light) { u.uLightCol[0] = u.uLightCol[1] = u.uLightCol[2] = 0; u.uAmb = 1; }
        if (this.detail) u.uSteady = 0;
      }
      u.uEdge = edgeModeFor(edgeLook.on);
      if (this.glow) {
        // (no side reads: only the shift and the height; a warped layer: the flat points, the warp moves them as the map's)
        u.uEdge = 0;
        const g = this.night;
        if (g) { for (let i = 0; i < 3; i++) { u.uDark[i] = g.dark[i]; u.uDay[i] = g.day[i]; } if (g.flat) u.uKZ = 0; }
        else u.uLightCol[0] = u.uLightCol[1] = u.uLightCol[2] = 0;
      }
      this.applies++;
      filterManager.applyFilter(this, input, output, clearMode);
      this.cpuMs += performance.now() - t0;
    }
  };
  return FilterClass;
}

let TileFilterClass = null;
/**
 * One tile's filter (tiles.mjs): the tile program over the scene's depth (and slope) textures. `state()` is the view's
 * per-frame state (main.mjs frameState: the same lean / light values the background uses this frame, plus `s2m`, the screen px
 * -> map uv matrix of the background mesh, and `texPerPx`). `mesh` is the tile's PrimarySpriteMesh.
 */
export function tileFilterClass() {
  if (TileFilterClass) return TileFilterClass;
  TileFilterClass = class MapParallaxTileFilter extends PIXI.Filter {
    constructor(depthTex, info, state, slopeTex = null, detailTex = null, detailMode = null) {
      const light = !!slopeTex, detail = detailTex || detailMode === "self" ? detailOf(light, true, detailMode) : false;
      super(VS_TILE, fragmentSource(light, true, detail), {
        uDepth: depthTex, uMap: PIXI.Texture.EMPTY, otherMatrix: new PIXI.Matrix(), uScreenMap: new PIXI.Matrix(), uAlpha: 1, uTileH: -1, uLinear: 0,
        uS2U: new Float32Array(4), uCenter: new Float32Array(2), uKZ: 0, uCap: 0,
        uGround: info.ground, uHMin: info.hMin, uHMax: info.hMax, uLo: info.lo ?? 0, uTexPerPx: 1, uMaxSteps: MAX_STEPS, uEdge: 0,
        ...(light ? {
          uSlope: slopeTex, uDepthSize: new Float32Array([info.w, info.h]), uLightS: new Float32Array(2), uLightR: 1, uLightZ: 1,
          uZR: 1, uLightCol: new Float32Array(3), uAmb: 1
        } : {}),
        ...(detail === "self" ? { uSelf: new Float32Array(3), uSteady: 0 } : detail ? { uDetail: detailTex, uDetailM: new Float32Array(4), uSteady: 0 } : {})
      });
      this.light = light;
      /** the surface texture: false, "tile" (its own picture's, `detailSize` = its bake [w, h]), "map" or "self" (`artPx`: screen px per art px of the layer's drawing, drape.mjs) */
      this.detail = detail;
      this.detailSize = detail === "tile" ? [detailTex.baseTexture?.width ?? detailTex.width, detailTex.baseTexture?.height ?? detailTex.height] : null;
      this.padding = 0;
      this.info = info;
      // (not `state`: PIXI.Filter#state is its WebGL blend state; a function there left blending undefined)
      this.frameState = state;
      this.mesh = null;
      /** A whole container (moinen-maps' damage layers, drape.mjs) instead of a tile mesh: no texture of its own */
      this.container = false;
      /** < 0: draped on the scene depth; else the raised tile's height (0..1 depth units; main.mjs raisedHeight) */
      this.tileH = -1;
      /** A linear (add, 1 - k) layer (moinen-maps' weather ground, drape.mjs): additive pixels kept, lit linearly */
      this.linear = false;
      this._m = new PIXI.Matrix();
      this.artPx = 0;
      this.applies = 0;
    }

    apply(filterManager, input, output, clearMode) {
      const s = this.frameState(), u = this.uniforms, mesh = this.mesh;
      if (s?.s2m && (this.container || (mesh && !mesh.destroyed && mesh._texture?.orig?.width))) {
        // (a container: nothing of it lies off screen to fall back on - its off-screen sources are transparent)
        u.otherMatrix = this.container ? this._m.identity() : filterManager.calculateSpriteMatrix(this._m, mesh);
        const M = s.s2m;
        u.uScreenMap = M;
        u.uS2U[0] = M.a; u.uS2U[1] = M.b; u.uS2U[2] = M.c; u.uS2U[3] = M.d;
        u.uTexPerPx = s.texPerPx;
        u.uCenter[0] = s.cx; u.uCenter[1] = s.cy;
        u.uKZ = s.kz; u.uCap = s.cap;
        u.uHMin = this.info.hMin; u.uHMax = this.info.hMax; u.uLo = this.info.lo ?? 0;
        u.uMap = this.container ? PIXI.Texture.EMPTY : mesh._texture;
        u.uAlpha = this.container ? 0 : mesh.worldAlpha ?? 1;
        u.uTileH = this.container ? -1 : this.tileH;
        u.uLinear = this.container && this.linear ? 1 : 0;
        if (this.light) {
          const l = s.light;
          if (l) {
            u.uLightS[0] = l.x; u.uLightS[1] = l.y; u.uLightR = Math.max(1, l.radius); u.uLightZ = Math.max(1, l.lz); u.uZR = Math.max(1e-3, l.zr);
            u.uLightCol[0] = l.col[0]; u.uLightCol[1] = l.col[1]; u.uLightCol[2] = l.col[2]; u.uAmb = l.amb;
            if (this.detail === "tile") tileDetailM(u.uDetailM, u.otherMatrix, input.width, input.height, this.detailSize[0], this.detailSize[1], l.detailS ?? 0, l.sqPx ?? 0);
            else if (this.detail === "map") mapDetailM(u.uDetailM, l.detailK ?? 0);
            else if (this.detail === "self") selfDetailU(u.uSelf, l.detailS ?? 0, l.sqPx ?? 0, this.artPx, input.resolution ?? filterManager.renderer.resolution ?? 1);
            if (this.detail) u.uSteady = l.steady ?? 0;
          } else { u.uLightCol[0] = u.uLightCol[1] = u.uLightCol[2] = 0; u.uAmb = 1; if (this.detail) u.uSteady = 0; }
        }
      } else {
        // (no background this frame: the tile as drawn)
        u.uKZ = 0;
        if (this.light) { u.uLightCol[0] = u.uLightCol[1] = u.uLightCol[2] = 0; u.uAmb = 1; }
        if (this.detail) u.uSteady = 0;
      }
      // (destruction containers: the ground; tiles: as the map)
      u.uEdge = edgeModeFor(edgeLook.on, this.container);
      this.applies++;
      filterManager.applyFilter(this, input, output, clearMode);
    }
  };
  return TileFilterClass;
}

/**
 * The lighting warp (scene-lights.mjs, dev/scene-lights.md): Foundry draws its lights (illumination, coloration, the background
 * alterations, darkness) on the flat map; this filter, first on each of those layers, moves what they drew with the parallax: the
 * pixel s shows the light of the flat point P = s + d the background shows there (the same march as the map, the same uniforms of
 * the frame), so a light pool on a roof leans with the roof. Players: where P lies outside this client's vision (Foundry's vision
 * mask, uVisOn), the pixel keeps what Foundry drew at s itself (the light of a place it does not see never shows). Off screen
 * sources: the nearest edge pixel.
 */
export function warpSource() {
  return `#version 300 es
precision highp float;
in vec2 vTextureCoord;
in vec2 vMapUv;
in vec2 vScreen;
out vec4 fragColor;
uniform sampler2D uSampler;   // the layer as Foundry drew it (flat)
uniform sampler2D uDepth;
uniform sampler2D uVision;    // Foundry's vision mask (red), screen sized
uniform float uVisOn;         // 1: test the source's place against it (a player's vision)
uniform vec2 uScreen;         // screen px (the mask's size)
uniform float uLo;
uniform vec4 inputSize;
uniform vec4 inputClamp;
uniform vec4 uS2U;
uniform vec2 uCenter;
uniform float uKZ;
uniform float uCap;
uniform float uGround;
uniform float uHMin;
uniform float uHMax;
uniform float uTexPerPx;
float H(vec2 uv){ return mix(uLo, 1.0, textureLod(uDepth, uv, 0.0).r); }
vec2 uvOf(vec2 d){ return vMapUv + vec2(uS2U.x * d.x + uS2U.z * d.y, uS2U.y * d.x + uS2U.w * d.y); }
${lib("parallax").marchGlsl({ name: "march", params: "vec2 L", at: (hh) => `uvOf(-L * (${hh} - uGround))`, maxSteps: MAX_STEPS, bisect: BISECT })}
void main(void){
  vec4 orig = textureLod(uSampler, vTextureCoord, 0.0);
  vec2 L = uKZ * (vScreen - uCenter);
  float m = length(L);
  if (m > uCap) { L *= uCap / max(m, 1e-6); m = uCap; }
  float travel = m * (uHMax - uHMin);
  if (travel < 0.05 || vMapUv.x < 0.0 || vMapUv.y < 0.0 || vMapUv.x > 1.0 || vMapUv.y > 1.0) { fragColor = orig; return; }
  float n = clamp(ceil(travel * uTexPerPx / 1.5) + 3.0, 3.0, ${MAX_STEPS.toFixed(1)});
  float hit = -1.0, hitTop = 0.0;
  float h = march(L, uHMax, uHMin, n, hit, hitTop);
  vec2 d = -L * (h - uGround);
  if (dot(d, d) < 1e-4) { fragColor = orig; return; }
  vec4 c = textureLod(uSampler, clamp(vTextureCoord + d * inputSize.zw, inputClamp.xy, inputClamp.zw), 0.0);
  if (uVisOn > 0.5) c = mix(orig, c, textureLod(uVision, (vScreen + d) / uScreen, 0.0).r);
  fragColor = c;
}`;
}

/** The warp's program (shared by the four layers' filters; linked in the background, filter.mjs warmProgram). */
export const warpProgram = () => PIXI.Program.from(VS_TILE, warpSource(), "moinens-map-parallax-warp");

let WarpFilterClass = null;
/**
 * One layer's warp (scene-lights.mjs). `state()` = {fs: main.mjs frameState (kz, cap, cx, cy), map: {s2m, texPerPx}, info, depthTex,
 * vision: {tex, on}} or null (nothing to move: the filter passes the layer through).
 */
export function warpFilterClass() {
  if (WarpFilterClass) return WarpFilterClass;
  WarpFilterClass = class MapParallaxLightWarp extends PIXI.Filter {
    constructor(state) {
      super(VS_TILE, warpSource(), {
        uDepth: PIXI.Texture.EMPTY, uVision: PIXI.Texture.EMPTY, uVisOn: 0, uScreen: new Float32Array([1, 1]),
        otherMatrix: new PIXI.Matrix(), uScreenMap: new PIXI.Matrix(), uS2U: new Float32Array(4), uCenter: new Float32Array(2),
        uKZ: 0, uCap: 0, uGround: 0, uHMin: 0, uHMax: 1, uLo: 0, uTexPerPx: 1
      });
      this.padding = 0;
      this.frameState = state;
      this.applies = 0;
    }

    apply(filterManager, input, output, clearMode) {
      const s = this.frameState(), u = this.uniforms;
      if (s?.map && s.fs?.kz > 0) {
        const M = s.map.s2m, r = filterManager.renderer;
        u.uScreenMap = M;
        u.uS2U[0] = M.a; u.uS2U[1] = M.b; u.uS2U[2] = M.c; u.uS2U[3] = M.d;
        u.uTexPerPx = s.map.texPerPx;
        u.uCenter[0] = s.fs.cx; u.uCenter[1] = s.fs.cy; u.uKZ = s.fs.kz; u.uCap = s.fs.cap;
        u.uGround = s.info.ground; u.uHMin = s.info.hMin; u.uHMax = s.info.hMax; u.uLo = s.info.lo ?? 0;
        u.uDepth = s.depthTex;
        u.uVision = s.vision?.tex ?? PIXI.Texture.EMPTY; u.uVisOn = s.vision?.on && s.vision.tex ? 1 : 0;
        u.uScreen[0] = r.screen.width || 1; u.uScreen[1] = r.screen.height || 1;
      } else u.uKZ = 0;
      this.applies++;
      filterManager.applyFilter(this, input, output, clearMode);
    }
  };
  return WarpFilterClass;
}

/**
 * The steep-edge client switch (dev/edge-quality.md): on by default, taken live into `edgeLook` (no restart: a uniform of the one
 * program). The prototype's two settings (mode, strength) are gone: their stored values are removed, nothing carries over (the
 * owner wants one look, on). Called from main.mjs registerSettings (init).
 */
export function registerEdgeSettings(moduleId) {
  const read = () => { const v = settingGet(EDGES_KEY, UNSET, moduleId); if (v !== UNSET) edgeLook.on = v !== false; };   // unreadable: default
  game.settings.register(moduleId, EDGES_KEY, {
    name: "MMPX.Settings.Edges.Name", hint: "MMPX.Settings.Edges.Hint", scope: "client", config: true,
    type: new foundry.data.fields.BooleanField({ initial: EDGES_DEFAULT }), onChange: read
  });
  read();
  try {
    const store = game.settings.storage.get("client");
    for (const k of OLD_EDGE_KEYS) store?.removeItem?.(`${moduleId}.${k}`);
  } catch { /* nothing stored */ }
}
