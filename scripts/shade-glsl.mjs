// The light shading GLSL shared by the cursor light (filter.mjs, GLSL ES 3.00) and Foundry's own lights (scene-lights.mjs: injected
// into Foundry's GLSL ES 1.00 light shaders). One source of each piece, its JS twin in light.mjs (lambert, shadowVis, lampRelief,
// lampFactor). Pure strings (Node tests dev/test-scene-lights.mjs; compiled on the GPU by dev/check-lamps-shader.mjs).
//
// `tex(s, uv)` is the texture read of the target language: textureLod(s, uv, 0.0) (GLSL 3, our filters) or texture2D(s, uv) (GLSL 1,
// Foundry's; its textures have no mipmaps). Every function takes its inputs as arguments (no uniform names of its own), so it can
// sit anywhere after the precision line.
import {
  SLOPE_MAX, PEN0, PEN1, CONTACT_PX, DETAIL_LIGHT, LAMP_REF_MIN, LAMP_ABOVE, LAMP_BOOST, LAMP_STEP_TEXELS, LAMP_STEPS_MIN, LAMP_STEPS_MAX
} from "./light.mjs";

const f = (x, d = 6) => Number(x).toFixed(d);
export const TEX3 = (s, uv) => `textureLod(${s}, ${uv}, 0.0)`;
export const TEX1 = (s, uv) => `texture2D(${s}, ${uv})`;

/**
 * Slope, Lambert and dither (light.mjs lambert):
 *   vec2 mmpxSlopeAt(sampler2D s, vec2 uv, float k)   the slope map's decoded slope x k (k = SLOPE_MAX-units -> screen px of height per px)
 *   float mmpxLambert(vec2 sl, vec3 Lv)              n = (-sl, 1), Lv = to the light (screen px)
 *   float mmpxDither(vec2 uv, vec2 size)             per depth texel, fixed to the map (never crawls with the camera)
 */
export function basicsGlsl(tex) {
  return `
vec2 mmpxSlopeAt(sampler2D s, vec2 uv, float k){
  vec2 e = clamp((${tex("s", "uv")}.rg * 255.0 - 128.0) / 127.0, -1.0, 1.0);
  return sign(e) * e * e * ${f(SLOPE_MAX)} * k;
}
float mmpxLambert(vec2 sl, vec3 Lv){
  vec3 n = vec3(-sl, 1.0);
  return dot(n, Lv) * inversesqrt(dot(n, n) * dot(Lv, Lv));
}
float mmpxDither(vec2 uv, vec2 size){
  vec2 tx = floor(uv * size);
  return fract(52.9829189 * fract(dot(tx, vec2(0.06711056, 0.00583715))));
}
// a slope s lit from DETAIL_LIGHT (the surface texture's fixed light; no lens): brightness only, 1 on flat ground
float mmpxTexRelief(vec2 s){ return max(0.0, 1.0 - dot(s, vec2(${DETAIL_LIGHT.map((x) => f(x, 4)).join(", ")}))) * inversesqrt(1.0 + dot(s, s)); }
`;
}

/**
 * The shadow march (light.mjs shadowVis): `float NAME(sampler2D dep, float lo, vec2 puv, vec2 duv, float h, float Lh, float hMax,
 * float zr, float dist, float j, float n)`: from the surface at map uv `puv` (height h) towards the light (its map uv puv + duv, its
 * absolute height Lh, `dist` screen px away) over the part of the ray below hMax, `n` steps (at most `maxSteps`), dither j; zr = screen
 * px per height unit; the depth's height = mix(lo, 1, byte).
 */
export function shadowGlsl(tex, name, maxSteps) {
  return `
float ${name}(sampler2D dep, float lo, vec2 puv, vec2 duv, float h, float Lh, float hMax, float zr, float dist, float j, float n){
  float tEnd = Lh > h ? clamp((hMax - h) / (Lh - h), 0.0, 1.0) : 0.0;
  float vis = 1.0;
  if (tEnd > 0.0) {
    for (int k = 1; k <= ${maxSteps}; k++) {
      if (float(k) > n) break;
      float t = tEnd * (float(k) - j) / n;
      float zq = mix(h, Lh, t);
      float ex = (mix(lo, 1.0, ${tex("dep", "puv + duv * t")}.r) - zq) * zr - ${f(CONTACT_PX, 3)};
      float w = ${f(PEN0, 3)} + ${f(PEN1, 3)} * t * dist;
      vis = min(vis, clamp(0.5 - ex / w, 0.0, 1.0));
      if (vis <= 0.0) break;
    }
  }
  return vis;
}
`;
}

/**
 * Foundry lights (light.mjs lampRelief / lampFactor): `float mmpxLampFactor(...)` = mix(1, relief x shadow x texture relief, amount)
 * at the flat screen point q of a light's mesh. Needs basicsGlsl and shadowGlsl(tex, "mmpxShadow", LAMP_STEPS_MAX) before it.
 *   dep, slope, det   the depth (R8), the slope map (RG8) and the surface texture (RG8; detK = 0: none)
 *   s2m               screen px -> depth uv (mat3)
 *   q                 the flat screen px of the point; L = (light screen px xy, its absolute height, amount)
 *   H = (lo, ground, hMax, zr), K = (texPerPx, detK, depth w, depth h)
 */
export function lampGlsl(tex) {
  return `
float mmpxLampFactor(sampler2D dep, sampler2D slope, sampler2D det, mat3 s2m, vec2 q, vec4 L, vec4 H, vec4 K){
  vec2 puv = (s2m * vec3(q, 1.0)).xy;
  if (puv.x < 0.0 || puv.y < 0.0 || puv.x > 1.0 || puv.y > 1.0) return 1.0;
  float h = mix(H.x, 1.0, ${tex("dep", "puv")}.r);
  vec2 v = L.xy - q;
  float lz0 = (L.z - H.y) * H.w, lzz = (L.z - h) * H.w;
  if (lz0 <= 0.0) return 1.0;
  float r = length(v);
  float ref = lz0 * inversesqrt(r * r + lz0 * lz0);
  vec2 sl = mmpxSlopeAt(slope, puv, H.w * K.x);
  float lam = max(0.0, mmpxLambert(sl, vec3(v, lzz)));
  float w = min(1.0, ref / ${f(LAMP_REF_MIN, 4)});
  float rel = clamp((1.0 + (lam / ref - 1.0) * w) * clamp((L.z - h) / ${f(LAMP_ABOVE, 4)}, 0.0, 1.0), 0.0, ${f(LAMP_BOOST, 4)});
  float vis = 1.0;
  if (rel > 0.0) {
    vec2 duv = vec2(s2m[0][0] * v.x + s2m[1][0] * v.y, s2m[0][1] * v.x + s2m[1][1] * v.y);
    float tEnd = L.z > h ? clamp((H.z - h) / (L.z - h), 0.0, 1.0) : 0.0;
    float n = clamp(ceil(r * tEnd * K.x / ${f(LAMP_STEP_TEXELS, 1)}), ${f(LAMP_STEPS_MIN, 1)}, ${f(LAMP_STEPS_MAX, 1)});
    // (the dither cells: a depth texel, or a screen px when zoomed in: fixed to the map, never a magnified checkerboard)
    vis = mmpxShadow(dep, H.x, puv, duv, h, L.z, H.z, H.w, r, mmpxDither(puv, K.zw * max(1.0, floor(1.0 / max(K.x, 1e-3)))), n);
  }
  float tx = 1.0;
  if (K.y > 0.0 && rel * vis > 0.0) tx = mmpxTexRelief((${tex("det", "puv")}.rg * 255.0 - 128.0) * (K.y / 127.0));
  return mix(1.0, rel * vis * tx, L.w);
}
`;
}
