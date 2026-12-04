// Foundry's own lights in relief (dev/scene-lights.md), pure parts (no PIXI, no Foundry; Node tests dev/test-scene-lights.mjs):
// who decides (the GM: world + scene; each client "off for me"), how high a light hangs, and the patch of Foundry's light shaders
// (its illumination, coloration and background meshes get the relief / shadow factor of light.mjs lampFactor, and read the scene
// picture where the parallax shows the point they light).
import { clamp } from "./core.mjs";
import { LAMP_HEIGHT_DEFAULT, LAMP_HEIGHT_RANGE, LAMP_STEPS_MAX, RELIEF_SQUARES } from "./light.mjs";
import { basicsGlsl, shadowGlsl, lampGlsl, TEX1 } from "./shade-glsl.mjs";

/** World settings (GM) and the client's own switch. */
export const LAMPS_KEY = "sceneLights";              // world, boolean: Foundry's lights in relief on every scene (master)
export const LAMPS_HEIGHT_KEY = "sceneLightsHeight";  // world, number: grid squares a light hangs above what it stands on
export const LAMPS_OFF_KEY = "sceneLightsOff";       // client, boolean: "off for me"
export const LAMPS_DEFAULT = true;
/** Scene flag keys: `lamps` (LAMP_MODES, missing = "world") and `lampHeight` (used by "own"). */
export const LAMP_MODES = Object.freeze(["world", "own", "off"]);
export const LAMP_FLAG_KEYS = Object.freeze(["lamps", "lampHeight"]);

const num = (v, [min, max, step], dflt) => {
  if (v === null || v === undefined || v === "") return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  const c = clamp(n, min, max);
  return Math.round((Math.round((c - min) / step) * step + min) * 1e6) / 1e6;
};
export const cleanLampHeight = (v) => num(v, LAMP_HEIGHT_RANGE, LAMP_HEIGHT_DEFAULT);

/** The scene flag (any shape) -> {mode, height (the scene's own, used by "own")}. */
export function cleanLampFlag(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  return { mode: LAMP_MODES.includes(f.lamps) ? f.lamps : "world", height: cleanLampHeight(f.lampHeight) };
}

/**
 * What this client does with Foundry's lights on a scene: {on, height (squares), why} (why: "" = on, else "client", "world" or
 * "scene"). The world switch is the master (like the surface texture's, light.mjs detailChoice); the scene's own height replaces the
 * world's default.
 */
export function lampChoice({ worldOn = LAMPS_DEFAULT, worldHeight = LAMP_HEIGHT_DEFAULT, flag = null, clientOff = false } = {}) {
  const s = cleanLampFlag(flag);
  const why = clientOff === true ? "client" : worldOn === false ? "world" : s.mode === "off" ? "scene" : "";
  return { on: !why, height: s.mode === "own" ? s.height : cleanLampHeight(worldHeight), why };
}

/**
 * The absolute height (depth units) of a light: `surface` = the map's height where it stands (a token light: the token's foot
 * height), `lift` = grid squares it hangs above that, `elevH` = its own elevation as a height (tokens.mjs elevHeight; ground when
 * none). A light the GM raised higher than that hangs at its elevation.
 */
export function lampHeight(surface, liftSquares, elevH = -Infinity) {
  const s = Number.isFinite(surface) ? surface : 0, l = Math.max(0, Number(liftSquares) || 0) / RELIEF_SQUARES;
  return Math.max(s + l, Number.isFinite(elevH) ? elevH : -Infinity);
}

/**
 * Where the parallax shows the flat point q (screen px) of height h: the fixed point s = q + L(s) (h - ground), L(s) = kz (s - c)
 * capped at `cap` (core.mjs leanAt; the map's own march finds exactly this surface at s). `iters` steps from s = q, as the shader's
 * mmpxSeen (a light's coloration and background read the scene picture there).
 */
export function seenAt(q, h, ground, { kz, cap, cx, cy }, iters = 3) {
  const dh = h - ground;
  let sx = q.x, sy = q.y;
  if (!(kz > 0)) return { x: sx, y: sy };
  for (let i = 0; i < iters; i++) {
    let lx = kz * (sx - cx), ly = kz * (sy - cy);
    const m = Math.hypot(lx, ly);
    if (m > cap) { lx *= cap / m; ly *= cap / m; }
    sx = q.x + lx * dh; sy = q.y + ly * dh;
  }
  return { x: sx, y: sy };
}

/** Shared uniforms (one UniformGroup for every patched light shader) and the light's own vec4. */
export const SHARED_UNIFORMS = Object.freeze(["mmpxOn", "mmpxDepth", "mmpxSlope", "mmpxDetail", "mmpxS2M", "mmpxH", "mmpxK", "mmpxC"]);
export const LIGHT_UNIFORM = "mmpxLight";

/** The GLSL block injected into a Foundry light shader (GLSL ES 1.00): uniforms, the shared shading, the light factor, mmpxSeen. */
export function lampBlock() {
  return `
// ---- moinens-map-parallax: Foundry's lights in relief (scene-lights.mjs, dev/scene-lights.md)
uniform float mmpxOn;          // 1 while the map's depth is live on this client
uniform sampler2D mmpxDepth;   // R8 heights, height = mix(lo, 1, byte)
uniform sampler2D mmpxSlope;   // RG8 slope map (light.mjs slopeMap)
uniform sampler2D mmpxDetail;  // RG8 surface texture (light.mjs detailMap), only read when its gain K.y > 0
uniform mat3 mmpxS2M;          // screen px -> depth uv
uniform vec4 mmpxH;            // lo, ground, hMax, screen px per height unit
uniform vec4 mmpxK;            // depth texels per screen px, surface texture gain, depth w, depth h
uniform vec4 mmpxC;            // the parallax: screen centre xy, k x zoom, lean cap (px)
uniform vec4 mmpxLight;        // this light: screen px xy, absolute height, amount (0 = Foundry's own look)
${basicsGlsl(TEX1)}${shadowGlsl(TEX1, "mmpxShadow", LAMP_STEPS_MAX)}${lampGlsl(TEX1)}
// where the parallax shows the flat point (scene-lights-core.mjs seenAt): the scene picture this light colours / alters there
vec2 mmpxSeen(vec2 suv, vec2 dims){
  if (mmpxOn < 0.5 || mmpxC.z <= 0.0) return suv;
  vec2 q = suv * dims;
  vec2 puv = (mmpxS2M * vec3(q, 1.0)).xy;
  if (puv.x < 0.0 || puv.y < 0.0 || puv.x > 1.0 || puv.y > 1.0) return suv;
  float dh = mix(mmpxH.x, 1.0, texture2D(mmpxDepth, puv).r) - mmpxH.y;
  vec2 s = q;
  for (int i = 0; i < 3; i++) {
    vec2 L = mmpxC.z * (s - mmpxC.xy);
    float m = length(L);
    if (m > mmpxC.w) L *= mmpxC.w / m;
    s = q + L * dh;
  }
  return s / dims;
}
float mmpxF(vec2 q){ return mmpxLampFactor(mmpxDepth, mmpxSlope, mmpxDetail, mmpxS2M, q, mmpxLight, mmpxH, mmpxK); }
// ---- end moinens-map-parallax
`;
}

/** How each layer takes the factor f (after Foundry's own main, on its gl_FragColor). */
const APPLY = {
  // mix(background colour, light, depth): depth x f
  illumination: `vec3 mmpxD = gl_FragColor.rgb - computedBackgroundColor;
    if (dot(mmpxD, mmpxD) > 1e-7) gl_FragColor.rgb = computedBackgroundColor + mmpxD * mmpxF(mmpxQ);`,
  // colour x depth: x f
  coloration: `if (max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)) > 0.0005) gl_FragColor.rgb *= mmpxF(mmpxQ);`,
  // the altered picture with alpha = depth (premultiplied): never above Foundry's own
  background: `if (gl_FragColor.a > 0.0005) gl_FragColor *= min(mmpxF(mmpxQ), 1.0);`
};
export const LAMP_KINDS = Object.freeze(Object.keys(APPLY));

const MAIN_RE = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)/g;
const ANCHOR_RE = /varying\s+vec2\s+vSamplerUvs\s*;/;
const PRIMARY = "texture2D(primaryTexture, vSamplerUvs)";

/**
 * Foundry's fragment source of a light layer (`kind`: LAMP_KINDS) -> the patched source, or null when it does not have the shape
 * this expects (a module's own light shader: it then stays as Foundry made it). The original main runs unchanged as mmpxMain; the
 * new main applies the factor to what it drew. Reads of the scene picture at the fragment's own place read where the parallax shows
 * that place. Nothing else changes; with mmpxOn = 0 (or the light's amount 0) the output is Foundry's exactly.
 */
export function patchFragment(src, kind) {
  const s = String(src ?? "");
  if (!APPLY[kind] || s.includes("mmpxMain")) return null;
  const mains = s.match(MAIN_RE) ?? [];
  const at = s.search(ANCHOR_RE);
  if (mains.length !== 1 || at < 0 || !/\bgl_FragColor\b/.test(s)) return null;
  if (kind === "illumination" && !/\bcomputedBackgroundColor\b/.test(s)) return null;
  const end = at + s.slice(at).match(ANCHOR_RE)[0].length;
  let out = s.slice(0, end) + lampBlock() + s.slice(end);
  out = out.replaceAll(PRIMARY, "texture2D(primaryTexture, mmpxSeen(vSamplerUvs, screenDimensions))");
  out = out.replace(MAIN_RE, "void mmpxMain()");
  return `${out}
void main() {
  mmpxMain();
  if (mmpxOn > 0.5 && mmpxLight.w > 0.0) {
    vec2 mmpxQ = vSamplerUvs * screenDimensions;
    ${APPLY[kind]}
  }
}
`;
}

/**
 * PIXI 7 keeps a program's sources with its own prefix (precision line, #define SHADER_NAME): the plain sources to build another
 * program from (a second SHADER_NAME with another value would not compile).
 */
export function plainSource(src) {
  const L = String(src ?? "").split("\n");
  while (L.length && /^\s*(precision\s+\w+\s+float\s*;|#define\s+SHADER_NAME\b)/.test(L[0])) L.shift();
  return L.join("\n");
}

/** The light's amount this frame: towards 1 (wanted) or 0 by dtMs / durMs. */
export function rampAmount(a, want, dtMs, durMs) {
  const step = Math.max(0, Number(dtMs) || 0) / Math.max(1, durMs);
  const x = clamp(Number(a) || 0, 0, 1);
  return want ? Math.min(1, x + step) : Math.max(0, x - step);
}
