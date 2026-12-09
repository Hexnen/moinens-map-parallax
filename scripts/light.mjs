// The cursor light (proposal §7, owner decisions §13.2 / §13.8), pure parts (no PIXI, no Foundry; Node tests dev/test-light.mjs):
// the scene's light settings, the light's geometry in screen px, the slope map the worker bakes from the cleaned heights
// (smoothed, so 8-bit depth steps do not show as stripes in the shading), and a JS twin of the shader's shading (Lambert from
// the depth normals, a soft Gaussian spot, a short shadow march towards the light through the height field).
//
// Model: a point light above the ground under the cursor. Everything is in screen px: a height unit (depth value 0..1) is
// `relief` grid squares tall, the light hangs `height` x radius above the ground. The shading point is the surface the
// parallax shows at that pixel (its flat map position and height), so the light stays glued to the map while it leans.
import { clamp } from "./core.mjs";

/** Light settings of one scene: strength (gain), radius (grid squares), shade (darkening outside the light), colour. */
export const LIGHT_STRENGTH_DEFAULT = 1;
export const LIGHT_STRENGTH_RANGE = Object.freeze([0.1, 2, 0.05]);
export const LIGHT_RADIUS_DEFAULT = 4;
export const LIGHT_RADIUS_RANGE = Object.freeze([2, 20, 0.5]);
export const LIGHT_SHADE_DEFAULT = 0.35;
export const LIGHT_SHADE_RANGE = Object.freeze([0, 0.8, 0.05]);
export const LIGHT_COLOR_DEFAULT = "#ffe4c0";
/** Height of the light above the ground, as a share of its radius. */
export const LIGHT_HEIGHT = 0.6;
/** Grid squares of height for one unit of depth (the prototype: 0.13 of the map's shorter side ≈ 2.2 squares on its maps). */
export const RELIEF_SQUARES = 2.2;
/** Direct light gain at full strength (the prototype's 1.15) and the small additive warm glow (0.06). */
export const GAIN = 1.15;
export const GLOW = 0.06;
/** Highlights above max(KNEE, the map's own colour) roll off towards white instead of clipping. */
export const KNEE = 0.75;
/** Shadow march steps (only over the part of the ray that is still below the highest point of the map). */
export const SHADOW_STEPS = 16;
/** Shadow edge softness: penumbra px = PEN0 + PEN1 x distance from the shaded point to the occluder (contact-hardening). */
export const PEN0 = 1.5;
export const PEN1 = 0.12;
/** Slope map: slopes are stored companded (sqrt) in [-SLOPE_MAX, SLOPE_MAX] height units per depth texel. */
export const SLOPE_MAX = 0.125;
/** Light follows the cursor with this time constant (s): soft, no visible lag. */
export const FOLLOW_TAU = 0.035;

const num = (v, range, dflt) => {
  if (v === null || v === undefined || v === "") return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  const [min, max, step] = range, c = clamp(n, min, max);
  return Math.round((Math.round((c - min) / step) * step + min) * 1e6) / 1e6;
};

/** "#rgb" / "#rrggbb" (any case) -> "#rrggbb", or null. */
export function cleanColor(v) {
  const s = String(v ?? "").trim().toLowerCase();
  let m = s.match(/^#?([0-9a-f]{6})$/);
  if (m) return `#${m[1]}`;
  m = s.match(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : null;
}
export const rgbOf = (hex) => { const h = cleanColor(hex) ?? LIGHT_COLOR_DEFAULT; return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };

/** The scene flag (any shape) -> the light's settings. `on` = the GM's switch for this scene (default off, §13.2). */
export function cleanLight(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  return {
    on: f.light === true,
    strength: num(f.lightStrength, LIGHT_STRENGTH_RANGE, LIGHT_STRENGTH_DEFAULT),
    radius: num(f.lightRadius, LIGHT_RADIUS_RANGE, LIGHT_RADIUS_DEFAULT),
    shade: num(f.lightShade, LIGHT_SHADE_RANGE, LIGHT_SHADE_DEFAULT),
    color: cleanColor(f.lightColor) ?? LIGHT_COLOR_DEFAULT
  };
}

/**
 * The light's uniforms for one frame. `grid` = scene px per square, `zoom` = screen px per scene px, `amount` = fade 0..1.
 * radius / lz / zr in screen px (zr = px per height unit); col = colour x strength x gain x fade; amb = 1 - shade x fade.
 */
export function lightUniforms(light, grid, zoom, amount = 1) {
  const sq = (Number(grid) > 0 ? Number(grid) : 100) * (Number(zoom) > 0 ? Number(zoom) : 1);
  const a = clamp(amount, 0, 1), radius = light.radius * sq;
  const [r, g, b] = rgbOf(light.color);
  const k = light.strength * a;
  return { radius, lz: LIGHT_HEIGHT * radius, zr: RELIEF_SQUARES * sq, col: [r * k, g * k, b * k], amb: 1 - light.shade * a };
}

/** Exponential follow towards the target over dt seconds (dt <= 0: no move; a long pause: snaps). */
export function follow(cur, target, dt, tau = FOLLOW_TAU) {
  if (!(dt > 0)) return { x: cur.x, y: cur.y };
  const f = 1 - Math.exp(-dt / Math.max(1e-6, tau));
  return { x: cur.x + (target.x - cur.x) * f, y: cur.y + (target.y - cur.y) * f };
}

// ------------------------------------------------------------------ slope map (worker)

/** One box pass of radius r along lines (running sum, clamped edges), src -> dst. */
function boxLine(src, dst, off, stride, n, r) {
  const k = 2 * r + 1;
  const at = (i) => src[off + clamp(i, 0, n - 1) * stride];
  let s = 0;
  for (let i = -r; i <= r; i++) s += at(i);
  for (let i = 0; i < n; i++) {
    dst[off + i * stride] = s / k;
    s += at(i + r + 1) - at(i - r);
  }
}

/** Gaussian-like blur of `sigma` texels: three box passes per axis (O(n) whatever the sigma). */
export function blur3(D, w, h, sigma) {
  if (!(sigma > 0.3)) return Float32Array.from(D);
  // three boxes of width k approximate a Gaussian with sigma^2 = 3 (k^2 - 1) / 12
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  let A = Float32Array.from(D), B = new Float32Array(D.length);
  for (let p = 0; p < 3; p++) {
    for (let y = 0; y < h; y++) boxLine(A, B, y * w, 1, w, r);
    [A, B] = [B, A];
  }
  for (let p = 0; p < 3; p++) {
    for (let x = 0; x < w; x++) boxLine(A, B, x, w, h, r);
    [A, B] = [B, A];
  }
  return A;
}

/** Smoothing of the slope map in depth texels (the prototype: 0.4 % of the shorter side), at least 1.2. */
export const slopeSigma = (w, h) => Math.max(1.2, Math.min(w, h) * 0.004);

/** A slope (height units per texel) -> one byte 1..255, 128 = flat exactly, sqrt-companded (fine near flat, coarse on cliffs). */
export function encodeSlope(g) {
  const t = clamp(Math.abs(g) / SLOPE_MAX, 0, 1);
  return 128 + Math.round(127 * Math.sign(g) * Math.sqrt(t));
}
/** The shader's decode of one byte (as a 0..1 texture value). */
export function decodeSlope(v01) {
  const e = clamp((v01 * 255 - 128) / 127, -1, 1);
  return Math.sign(e) * e * e * SLOPE_MAX;
}

/**
 * The slopes (height units per texel, central differences; y grows downwards like the texture) of rect `out` ({x, y, w, h})
 * inside the (already blurred) heights B (rw x rh): {x, y} Float32 of out.w x out.h.
 */
export function slopeFloats(B, rw, rh, out) {
  const sx = new Float32Array(out.w * out.h), sy = new Float32Array(out.w * out.h);
  for (let y = 0; y < out.h; y++) {
    const yy = out.y + y, ya = yy > 0 ? yy - 1 : 0, yb = yy < rh - 1 ? yy + 1 : rh - 1, dy = yb - ya || 1;
    for (let x = 0; x < out.w; x++) {
      const xx = out.x + x, xa = xx > 0 ? xx - 1 : 0, xb = xx < rw - 1 ? xx + 1 : rw - 1, dx = xb - xa || 1, j = y * out.w + x;
      sx[j] = (B[yy * rw + xb] - B[yy * rw + xa]) / dx;
      sy[j] = (B[yb * rw + xx] - B[ya * rw + xx]) / dy;
    }
  }
  return { x: sx, y: sy };
}

/** Slopes {x, y} (Float32, height units per texel) -> RG bytes (encodeSlope). `add` ({x, y}, optional): added first. */
export function encodeSlopes(s, add = null) {
  const n = s.x.length, out = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    out[i * 2] = encodeSlope(add ? s.x[i] + add.x[i] : s.x[i]);
    out[i * 2 + 1] = encodeSlope(add ? s.y[i] + add.y[i] : s.y[i]);
  }
  return out;
}

/**
 * The slope map of the cleaned heights S (0..1, w x h): blurred, central differences, RG bytes (x slope, y slope; y grows
 * downwards like the texture). A flat floor is 128 / 128 = slope 0.
 */
export function slopeMap(S, w, h, sigma = slopeSigma(w, h)) {
  return encodeSlopes(slopeFloats(blur3(S, w, h, sigma), w, h, { x: 0, y: 0, w, h }));
}

// ------------------------------------------------------------------ slopes from surface normals (NB3, 2026-12-09)

/** A normal steeper than this (nz, camera-facing component) is read as this steep: a wall's slope stays finite. */
export const NORMAL_NZ_MIN = 0.1;
/** Light smoothing of the normals' slopes (texels): the picture is resampled to the depth's size. */
export const NORMAL_SIGMA = 1;
/**
 * The normals' relief gain (2026-12-09, owner: "make the normals pay off"): their slopes x this. Lit as they are, true normals
 * barely showed: under a light standing high over its spot (LIGHT_HEIGHT 0.6 of its radius) a 15° corrugation rib changes the
 * Lambert by 3 % right under the light and ~20 % half a radius away, and the depth's own (blurred) slopes already gave the big
 * shapes. x3 turns ribs, crate / plank edges, parapets, roof units and machinery into visible relief under the cursor light,
 * Foundry's lights and the night lift alike (they all read the same slope map); walls are steep either way (SLOPE_MAX). Baked into
 * the slope map: no shader change, no per-frame cost; maps without normals never get here. Agent's choice from a live A/B on
 * "Industrial Yard" (dev/light.md "NB3 normals"): 1 = the plain normals (the 2026-12-09 first cut, hardly different from the old
 * depth), 2.5 still subtle at table zoom, 4 began to read as painted stripes on the container ribs.
 */
export const NORMAL_RELIEF = 3;

/** Height units per texel of a geometric slope (height / length) for `texPerSquare` depth texels per grid square. */
export const normalSlopeK = (texPerSquare) => (Number(texPerSquare) > 0 ? 1 / (RELIEF_SQUARES * Number(texPerSquare)) : 0);

/**
 * Slopes from surface normals: `rgba` (w x h, 4 channels) in Nano Banana 3's encoding (ai-gen depth/nb3.mjs NORMALS_ENCODING:
 * R = (1 - nx)/2, G = (1 + ny)/2, B = (1 + nz)/2; camera space, +y up). Geometric slope dh/dx = -nx/nz, dh/dy (texture y down)
 * = +ny/nz, times `k` (normalSlopeK: height units per texel, so the shader's Lambert gets the normal itself back) and `gain`
 * (NORMAL_RELIEF; 1 = the true normals), smoothed by NORMAL_SIGMA, then levelled: the median slope (the floor's tilt of an oblique
 * picture; ~0 on a top-down map) is taken away, as the depth's sloping floor is (depth-prep.mjs). A bake's normals (bakedNormals:
 * already smoothed and levelled, the edits in them) are read with sigma 0 and `level` false: normalsRead.
 * @returns {{x: Float32Array, y: Float32Array}} height units per texel
 */
export function normalSlopes(rgba, w, h, k, sigma = NORMAL_SIGMA, gain = NORMAL_RELIEF, level = true) {
  const n = w * h, sx = new Float32Array(n), sy = new Float32Array(n), kg = k * gain;
  for (let i = 0; i < n; i++) {
    const nx = 1 - (2 * rgba[i * 4]) / 255, ny = (2 * rgba[i * 4 + 1]) / 255 - 1, nz = Math.max(NORMAL_NZ_MIN, (2 * rgba[i * 4 + 2]) / 255 - 1);
    sx[i] = (-nx / nz) * kg;
    sy[i] = (ny / nz) * kg;
  }
  const out = { x: blur3(sx, w, h, sigma), y: blur3(sy, w, h, sigma) };
  if (level) for (const a of [out.x, out.y]) {
    const m = medianOf(a);
    if (m) for (let i = 0; i < n; i++) a[i] -= m;
  }
  return out;
}

/**
 * Which normals a load uses: `found` = the depth found for the map (main.mjs findDepth), `info` = ai-gen's
 * api.depthMaps.normalsOf(found.path) ({path, encoding} or null). A baked depth (the GM's edits written into a file) uses the
 * normals its bake wrote (found.normals, depth-paint.mjs bake -> bakedNormals; `baked: true`: read without a second smoothing,
 * levelling or gain, normalsRead); a bake without them behaves as before; so does a map without normals, an unknown encoding or
 * no grid. -> {path, k[, baked]} or null
 */
export function normalsChoice(found, info, texPerSquare) {
  if (!found) return null;
  const baked = found.source === "baked";
  const n = baked ? found.normals : info;
  if (!n || typeof n.path !== "string" || !n.path || n.encoding !== "nb3") return null;
  const k = normalSlopeK(texPerSquare);
  return k > 0 ? { path: n.path, k, ...(baked ? { baked: true } : {}) } : null;
}

/**
 * The light's slopes of a normals picture (depth-io.mjs): ai-gen's NB3 normals as normalSlopes makes them; a bake's own normals
 * (`baked`) are the light's slopes already (smoothed, levelled, the edits in them) divided by k x NORMAL_RELIEF, so they get k x
 * NORMAL_RELIEF back and nothing else: the gain is applied once.
 */
export const normalsRead = (rgba, w, h, k, baked = false) => (baked ? normalSlopes(rgba, w, h, k, 0, NORMAL_RELIEF, false) : normalSlopes(rgba, w, h, k));

/**
 * The bake keeps the normals (2026-12-09): the light's slopes `s` of the baked depth (the normals' slopes + what the edits
 * changed, height units per texel at k = normalSlopeK of the bake's grid) -> NB3-encoded RGBA bytes whose normals, read back by
 * normalsRead(..., k, true), give `s` again (to the 8 bits of the encoding): geometric gradient = s / (k x NORMAL_RELIEF).
 */
export function bakedNormals(s, w, h, k) {
  const n = w * h, out = new Uint8ClampedArray(n * 4), inv = k > 0 ? 1 / (k * NORMAL_RELIEF) : 0;
  for (let i = 0; i < n; i++) {
    const gx = s.x[i] * inv, gy = s.y[i] * inv, nz = 1 / Math.hypot(1, gx, gy);
    // dh/dx = -nx/nz, dh/dy (texture y down) = +ny/nz: nx = -gx nz, ny = gy nz
    out[i * 4] = Math.round(((1 + gx * nz) / 2) * 255);
    out[i * 4 + 1] = Math.round(((1 + gy * nz) / 2) * 255);
    out[i * 4 + 2] = Math.round(((1 + nz) / 2) * 255);
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Median of a sample of at most 65,536 values (strided). */
function medianOf(a) {
  const step = Math.max(1, Math.floor(a.length / 65536)), s = [];
  for (let i = 0; i < a.length; i += step) s.push(a[i]);
  if (!s.length) return 0;
  s.sort((p, q) => p - q);
  return s[s.length >> 1];
}

// ------------------------------------------------------------------ shading (JS twin of the shader)

/**
 * The light factor at one surface point, as the shader computes it. All lengths in screen px.
 *   P      flat map position of the surface (screen px), h its height (0..1)
 *   slope  {x, y}: height units per screen px at P (the shader: decoded texel slope x texels per px)
 *   Hs(q)  height at flat screen point q
 *   u      {lx, ly, radius, lz, zr, ground, hMax}
 * @returns {{att, lam, vis, direct}} direct = att x lam x vis (what multiplies the colour)
 */
export function shadeAt(P, h, slope, Hs, u, steps = SHADOW_STEPS) {
  const vx = u.lx - P.x, vy = u.ly - P.y, dd = vx * vx + vy * vy;
  const att = Math.exp(-dd / (u.radius * u.radius));
  const z = (h - u.ground) * u.zr, lzz = u.lz - z;
  const lam = Math.max(0, lambert(slope, vx, vy, lzz, u.zr));
  let vis = 1;
  if (lam > 0 && att > 0.004) vis = shadowVis(P, h, { x: vx, y: vy }, u.ground + u.lz / u.zr, Hs, u, steps);
  return { att, lam, vis, direct: att * lam * vis };
}

/**
 * Lambert of a surface with `slope` (height units per screen px) lit from (vx, vy, lzz) (screen px; lzz = light height above the
 * surface, screen px). `zr` = screen px per height unit. The shader's mmpxLambert (shade-glsl.mjs).
 */
export function lambert(slope, vx, vy, lzz, zr) {
  const nx = -slope.x * zr, ny = -slope.y * zr, nl = Math.hypot(nx, ny, 1), ll = Math.hypot(vx, vy, lzz);
  return ll > 0 ? (nx * vx + ny * vy + lzz) / (nl * ll) : 0;
}

/**
 * The shadow march (shared by the cursor light and Foundry's lights; the shader's mmpxShadow, shade-glsl.mjs): from the surface
 * point P (flat screen px, height h) towards a light `v` away (screen px) at absolute height Lh, through the height field Hs, only
 * over the part of the ray still below the map's highest point u.hMax; `steps` samples (the k-th at (k - j) / steps of that part,
 * j = the shader's per-texel dither, 0 here), each an occluder test with a penumbra that widens away from P (contact hardening).
 * u = {zr, hMax}. -> visibility 0..1
 */
export function shadowVis(P, h, v, Lh, Hs, u, steps = SHADOW_STEPS, j = 0) {
  const tEnd = Lh > h ? clamp((u.hMax - h) / (Lh - h), 0, 1) : 0;
  const dist = Math.hypot(v.x, v.y);
  let vis = 1;
  for (let k = 1; k <= steps && tEnd > 0; k++) {
    const t = (tEnd * (k - j)) / steps;
    const zq = h + (Lh - h) * t;
    const ex = (Hs({ x: P.x + v.x * t, y: P.y + v.y * t }) - zq) * u.zr - CONTACT_PX;   // px of occluder above the ray
    const wPx = PEN0 + PEN1 * t * dist;                                                  // penumbra widens away from P
    vis = Math.min(vis, clamp(0.5 - ex / wPx, 0, 1));
    if (vis <= 0) break;
  }
  return vis;
}
/** A surface does not shadow itself: an occluder counts only this many px above the ray. */
export const CONTACT_PX = 1.5;
/** The shader's per-texel dither of the march's steps (mmpxDither): depth texel (tx, ty) -> 0..1, fixed to the map. */
export function ditherAt(tx, ty) {
  const fr = (x) => x - Math.floor(x);
  return fr(52.9829189 * fr(Math.floor(tx) * 0.06711056 + Math.floor(ty) * 0.00583715));
}

// ------------------------------------------------------------------ Foundry's own lights (scene-lights.mjs, dev/scene-lights.md)
//
// Foundry draws its ambient and token lights on the flat map (its wall polygons, colours, coloration, animations, darkness). Each
// light's illumination, coloration and background meshes get one more factor per pixel, computed at the flat point they draw
// (the map's height there): the relief (Lambert from the same slope map as the cursor light, relative to flat ground, so flat
// ground looks exactly as Foundry draws it), the shadow of the heights towards the light (the cursor light's march) and the
// surface texture's relief. The factor only scales what Foundry lit (its polygon): nothing a wall blocks is ever lit. The lit
// layers are then shifted with the parallax (filter.mjs warp), so a light pool on a roof leans with the roof.

/** A light hangs this many grid squares above what it stands on (world default; the scene may have its own). */
export const LAMP_HEIGHT_DEFAULT = 2;
export const LAMP_HEIGHT_RANGE = Object.freeze([0.5, 10, 0.25]);
/** The relief never brightens more than this (a slope facing a low light far away). */
export const LAMP_BOOST = 1.6;
/**
 * The surface texture's share in a Foundry light (x the texture's gain, light.mjs detailGain): its broad pools at the texture's full
 * gain read as an emboss filter over the whole lit floor (clip dev/shots/lights/_n1-on.png); the map's steady relief (DETAIL_STEADY)
 * is already under them.
 */
export const LAMP_DETAIL = 0.1;
/**
 * The relief fades towards flat (factor 1) where the light comes in flatter than this (cos of the angle from straight up of the
 * flat ground's light, ~60°): far from a low light, small bumps of the depth would otherwise blotch the floor.
 */
export const LAMP_REF_MIN = 0.5;
/** A surface at the light's height or above it fades to unlit over this many height units (a roof above a street lamp). */
export const LAMP_ABOVE = 0.04;
/** Shadow march of a light: about one step per this many depth texels of the ray below the map's top, LAMP_STEPS_MIN..MAX steps. */
export const LAMP_STEP_TEXELS = 10;
export const LAMP_STEPS_MIN = 16;
export const LAMP_STEPS_MAX = 48;

/** The step count of a light's march: `rayTex` = depth texels of the part of the ray below the map's top. */
export const lampSteps = (rayTex) => clamp(Math.ceil((Number(rayTex) || 0) / LAMP_STEP_TEXELS), LAMP_STEPS_MIN, LAMP_STEPS_MAX);

/**
 * The relief of a Foundry light at a surface point (the shader's mmpxRelief): the surface's Lambert over flat ground's at the same
 * place (1 on flat ground at the ground's height), blended towards 1 where the flat ground's light is grazing (LAMP_REF_MIN),
 * faded to 0 at and above the light's height, at most LAMP_BOOST.
 *   slope  height units per screen px; v {x, y} to the light (screen px); h the surface's height; Lh the light's (absolute, units)
 *   u      {zr, ground}
 */
export function lampRelief(slope, v, h, Lh, u) {
  const lz0 = (Lh - u.ground) * u.zr, lzz = (Lh - h) * u.zr, r = Math.hypot(v.x, v.y);
  if (!(lz0 > 0)) return 1;
  const ref = lz0 / Math.hypot(r, lz0);
  const lam = Math.max(0, lambert(slope, v.x, v.y, lzz, u.zr));
  const w = Math.min(1, ref / LAMP_REF_MIN);
  const above = clamp((Lh - h) / LAMP_ABOVE, 0, 1);
  return clamp((1 + (lam / ref - 1) * w) * above, 0, LAMP_BOOST);
}

/**
 * JS twin of the factor a Foundry light's meshes get at one surface point (scene-lights.mjs / shade-glsl.mjs mmpxLampFactor):
 *   P      flat screen px of the point, h its height, slope its slope (height units per screen px)
 *   Hs(q)  height at flat screen point q
 *   u      {lx, ly (light, screen px), lh (its absolute height, units), ground, hMax, zr, texPerPx, amount (0..1), relief (the
 *          surface texture's factor at P, 1 without), j (the march's dither, ditherAt; 0 without)}
 * @returns {{relief, vis, steps, factor}} factor = mix(1, relief x vis x texture, amount)
 */
export function lampFactor(P, h, slope, Hs, u) {
  const v = { x: u.lx - P.x, y: u.ly - P.y };
  const relief = lampRelief(slope, v, h, u.lh, u);
  let vis = 1, steps = 0;
  if (relief > 0) {
    const tEnd = u.lh > h ? clamp((u.hMax - h) / (u.lh - h), 0, 1) : 0;
    steps = lampSteps(Math.hypot(v.x, v.y) * tEnd * (u.texPerPx ?? 1));
    vis = shadowVis(P, h, v, u.lh, Hs, u, steps, u.j ?? 0);
  }
  const tex = u.relief ?? 1, a = clamp(u.amount ?? 1, 0, 1);
  return { relief, vis, steps, factor: 1 + (relief * vis * tex - 1) * a };
}

/** Final colour (0..1 each) of a surface with albedo `c` lit with uniforms {col, amb} (lightUniforms) and shadeAt's direct. */
export function litColor(c, direct, { col, amb }) {
  return c.map((v, i) => rolloff(v * (amb + GAIN * col[i] * direct) + GLOW * col[i] * direct, v));
}

/** The highlight roll-off of the shader: x above th = max(KNEE, own) approaches 1 smoothly; below it, unchanged. */
export function rolloff(x, own) {
  const th = Math.max(KNEE, own), sp = Math.max(1 - th, 1e-4);
  return x > th ? th + sp * (1 - Math.exp(-(x - th) / sp)) : x;
}

// ------------------------------------------------------------------ the cursor light at night (dev/scene-lights.md)
//
// Foundry darkens the night AFTER the map filter has lit the map: its illumination layer (baseline mix(daylight, darkness, level),
// lights MAXed in) multiplies the whole drawn scene. The cursor light, drawn on the background, went as dark as the night around
// it. The night lift (night-light.mjs, filter.mjs fragmentSource glow): drawn into the illumination with MAX where the light
// reaches, per channel I = (amb D + Dday w) / (amb + w), w = GAIN x col x direct. The map lit by day, a (amb + w), times I gives
// a (amb D + Dday w): the light's own part as by day, the ambient part (and the light's shadows) as dark as the night.

/** Channels closer than this (0..1) count as "no night": nothing is drawn (the day look, no cost). */
export const NIGHT_EPS = 1 / 255;

/** Foundry's illumination baseline at darkness `level`: mix(daylight, darkness, level), per channel (0..1 rgb arrays). */
export const nightAmbient = (level, dark, day) => {
  const t = clamp(Number(level) || 0, 0, 1);
  return day.map((v, i) => v + (dark[i] - v) * t);
};

/** Is the baseline `D` darker than daylight in any channel (else the lift is the baseline itself: skip it)? */
export const isNight = (D, day) => D.some((v, i) => day[i] - v > NIGHT_EPS);

/**
 * The lift (JS twin of the glow program): rgb 0..1, or null where the light does not reach (direct <= 0: nothing drawn, MAX keeps
 * Foundry's illumination). `col` = lightUniforms col (colour x strength x fade), `amb` = its amb.
 */
export function nightLift(amb, direct, col, D, day) {
  if (!(direct > 0)) return null;
  return col.map((c, i) => { const w = GAIN * c * direct; return (amb * D[i] + day[i] * w) / (amb + w); });
}

// ------------------------------------------------------------------ surface texture (lighting only; dev/surface-detail.md)
//
// The depth only knows blocks (flat roofs, vertical walls). The map's own picture knows the bricks, roof tiles, cobbles and
// planks: its fine luminance (high-passed: what is darker than its surroundings - mortar, gaps, seams - lies lower) becomes a
// small bump whose slopes are ADDED to the light's normals only. No pixel moves, the march, the tokens, tiles, weather and
// destruction see the same depth as without it. Baked once per load in the worker at the depth's size (one RG8 texture, one
// extra fetch per pixel inside the light's spot only). Painted shadows: the high-pass ignores their inside and the amplitude is
// squashed (tanh on a robust scale), so a shadow's edge becomes at most one gentle step like any other seam.

/**
 * Who decides (owner 2026-12-03): the GM, for everyone. World: the switch (off = off on every scene) and the default strength;
 * the scene's flag: as the world, its own strength, or off; each client: only "off for me" (weak machines). The strength is a
 * uniform (taken live, no bake); on / off restarts the view (another program, another bake). Off = the light program exactly as
 * before.
 */
export const DETAIL_KEY = "detail";                    // world, boolean
export const DETAIL_STRENGTH_KEY = "detailStrength";   // world, number
export const DETAIL_OFF_KEY = "detailOff";             // client, boolean
/** Scene flag keys: `detail` (DETAIL_MODES, missing = "world"), `detailStrength` (used by "own") and `detailWhere` (DETAIL_WHERE_MODES). */
export const DETAIL_MODES = Object.freeze(["world", "own", "off"]);
export const DETAIL_FLAG_KEYS = Object.freeze(["detail", "detailStrength", "detailWhere"]);
/**
 * Where the texture shows (owner 2026-12-04, a choice): "light" = only in the cursor light (as until then), "whole" = also as a weak
 * steady relief on the whole map (DETAIL_STEADY), stronger in the light. World default (GM) + the scene's own ("world" = as in the
 * world). Only a uniform: switching is live, no restart, no bake.
 */
export const DETAIL_WHERE_KEY = "detailWhere";          // world, "light" | "whole"
export const DETAIL_WHERE = Object.freeze(["light", "whole"]);
export const DETAIL_WHERE_MODES = Object.freeze(["world", ...DETAIL_WHERE]);
export const DETAIL_WHERE_DEFAULT = "whole";
export const cleanDetailWhere = (v) => (DETAIL_WHERE.includes(v) ? v : DETAIL_WHERE_DEFAULT);
/** Up to 0.2.6 both were client settings; read once from the client's storage, then removed (detailMigration). */
export const DETAIL_OLD_KEY = "lightDetail";
export const DETAIL_OLD_STRENGTH_KEY = "lightDetailStrength";
export const DETAIL_DEFAULT = true;
export const DETAIL_STRENGTH_DEFAULT = 0.8;   // the world's default (owner 2026-12-03; the client setting had 0.3)
export const DETAIL_STRENGTH_RANGE = Object.freeze([0.05, 1, 0.05]);
/** High-pass: Gaussian sigma of the removed "large" picture, in grid squares (bricks / tiles are ~0.1-0.3 squares). */
export const DETAIL_HP_SQUARES = 0.08;
/** Pre-blur against pixel noise / compression blocks (depth texels). */
export const DETAIL_PRE = 0.7;
/** The squashed bump (+-1) is this many grid squares tall at strength 1 (its slopes: bump per texel x texels per square). */
export const DETAIL_AMP_SQUARES = 0.05;
/** Stored gradients (bump units per texel) span +-DETAIL_GMAX, linear, 128 = flat. */
export const DETAIL_GMAX = 1;
/** The bump is tanh(highpass / (DETAIL_SQUASH x mean |highpass|)): typical seams reach ~0.4, strong edges saturate at 1. */
export const DETAIL_SQUASH = 2.5;
/** The texture's gradients are soft-clipped at this many times their mean length (sharp painted edges = a strong seam at most). */
export const DETAIL_GCLIP = 3;
/**
 * The texture's relief is lit from this fixed direction (screen x, y: towards the top-left; horizontal over vertical of a light
 * ~59° high), only inside the cursor light, where it multiplies the spot (brightness only). Not from the cursor (until 0.2.6):
 * the bump IS the picture's high-passed luminance, so relief lit along the direction to the cursor equals the picture shifted
 * radially - measured 1 px inward on average, 2.5 px (p90 4) of swim as the light passes (owner: "a lens under the cursor").
 */
export const DETAIL_LIGHT = Object.freeze([-0.4243, -0.4243]);
/**
 * The texture's steady relief (owner 2026-12-04 "on the whole map"): everywhere, not only in the spot, the ambient is lit by the
 * texture's slope x DETAIL_STEADY from the same DETAIL_LIGHT (brightness only; the spot's own relief is unchanged). It follows the
 * strength linearly (the slope already does) and the light's fade-in; switches as the texture; used on "whole" (DETAIL_WHERE_KEY).
 * 0.2 (agent's choice, clips dev/shots/steady, strength 0.8): 0.35 read as an emboss filter over plain concrete, 0.12 barely
 * showed; at 0.2 paving and seams read as relief, concrete only gains a little grain. The spot keeps the full relief (1x).
 */
export const DETAIL_STEADY = 0.2;
/** uSteady (filter.mjs): DETAIL_STEADY x the light's fade (`amount`) on "whole", else 0 (only in the light). */
export const steadyOf = (whole, amount = 1) => (whole ? DETAIL_STEADY * clamp(Number(amount) || 0, 0, 1) : 0);

const lumaOf = (rgba, n) => {
  const Y = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) Y[i] = (rgba[j] * 0.2126 + rgba[j + 1] * 0.7152 + rgba[j + 2] * 0.0722) / 255;
  return Y;
};

/**
 * The squashed bump (-1..1, w x h; bright = high) of a map picture (RGBA bytes at the depth's size w x h, the map stretched over
 * the depth's rect): luminance, pre-blurred, minus its blur of `hpSigma` texels (DETAIL_HP_SQUARES x texels per square), squashed
 * with tanh on a robust scale (mean |high-pass|). Pure (worker; Node tests dev/test-surface-detail.mjs).
 */
export function detailBump(rgba, w, h, hpSigma) {
  const n = w * h, Y = blur3(lumaOf(rgba, n), w, h, DETAIL_PRE), B = blur3(Y, w, h, Math.max(1, hpSigma));
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = Y[i] - B[i]; Y[i] = v; sum += Math.abs(v); }
  const s = DETAIL_SQUASH * Math.max(sum / Math.max(1, n), 1e-3);
  for (let i = 0; i < n; i++) Y[i] = Math.tanh(Y[i] / s);
  return Y;
}

/**
 * The light's surface texture from a bump (detailBump): RG bytes of its x / y gradient (bump units per texel; y grows downwards
 * like the texture), the gradient's length soft-clipped at DETAIL_GCLIP x its mean (a painted shadow's sharp edge ends up no
 * steeper than a strong seam of the same map).
 */
export function detailGrad(D, w, h) {
  const n = w * h, G = new Float32Array(n * 2);
  let sum = 0;
  for (let y = 0; y < h; y++) {
    const ya = y > 0 ? y - 1 : 0, yb = y < h - 1 ? y + 1 : h - 1, dy = yb - ya || 1;
    for (let x = 0; x < w; x++) {
      const xa = x > 0 ? x - 1 : 0, xb = x < w - 1 ? x + 1 : w - 1, dx = xb - xa || 1, i = y * w + x;
      const gx = (D[y * w + xb] - D[y * w + xa]) / dx, gy = (D[yb * w + x] - D[ya * w + x]) / dy;
      G[i * 2] = gx; G[i * 2 + 1] = gy; sum += Math.sqrt(gx * gx + gy * gy);
    }
  }
  const c = Math.max(DETAIL_GCLIP * (sum / Math.max(1, n)), 1e-3), out = new Uint8Array(n * 2), k = 127 / DETAIL_GMAX;
  for (let i = 0; i < n; i++) {
    const gx = G[i * 2], gy = G[i * 2 + 1], m = Math.sqrt(gx * gx + gy * gy), f = m > 0 ? (c * Math.tanh(m / c)) / m : 0;
    out[i * 2] = 128 + Math.round(clamp(gx * f * k, -127, 127));
    out[i * 2 + 1] = 128 + Math.round(clamp(gy * f * k, -127, 127));
  }
  return out;
}

/** The surface texture of a map picture (RGBA at w x h): detailGrad of detailBump. */
export const detailMap = (rgba, w, h, hpSigma) => detailGrad(detailBump(rgba, w, h, hpSigma), w, h);

/** The shader's decode of one detail byte (0..1 texture value) -> bump units per texel. */
export const decodeDetail = (v01) => ((v01 * 255 - 128) / 127) * DETAIL_GMAX;

/**
 * The detail gain (uDetailK): stored byte units -> slope (height per length, the light's normals' units). `texPerSquare` =
 * depth texels per grid square. 0 = no texture. The shader adds (byte - 128) x uDetailK / 127 to the slope.
 */
export function detailGain(strength, texPerSquare) {
  const s = Number(strength), t = Number(texPerSquare);
  if (!(s > 0) || !(t > 0)) return 0;
  return s * DETAIL_AMP_SQUARES * t * DETAIL_GMAX;
}

/** The high-pass sigma (depth texels) for `texPerSquare` depth texels per grid square. */
export const detailSigma = (texPerSquare) => Math.max(1, DETAIL_HP_SQUARES * (Number(texPerSquare) > 0 ? Number(texPerSquare) : 50));

/** A setting's strength cleaned into its range. */
export const cleanDetailStrength = (v) => num(v, DETAIL_STRENGTH_RANGE, DETAIL_STRENGTH_DEFAULT);

/** The scene flag (any shape) -> {mode: DETAIL_MODES, strength: the scene's own (used by "own"), where: DETAIL_WHERE_MODES}. */
export function cleanDetailFlag(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  return { mode: DETAIL_MODES.includes(f.detail) ? f.detail : "world", strength: cleanDetailStrength(f.detailStrength),
    where: DETAIL_WHERE_MODES.includes(f.detailWhere) ? f.detailWhere : "world" };
}

/**
 * The surface texture this client uses on a scene: {on, strength, why} (why: "" = on, else what turned it off: "client",
 * "world", "scene"). The world switch is the master (like the world's parallax and light switches); the scene's own strength
 * replaces the world's default.
 */
export function detailChoice({ worldOn = DETAIL_DEFAULT, worldStrength = DETAIL_STRENGTH_DEFAULT, worldWhere = DETAIL_WHERE_DEFAULT, flag = null, clientOff = false } = {}) {
  const s = cleanDetailFlag(flag), strength = s.mode === "own" ? s.strength : cleanDetailStrength(worldStrength);
  const why = clientOff === true ? "client" : worldOn === false ? "world" : s.mode === "off" ? "scene" : "";
  const where = s.where === "world" ? cleanDetailWhere(worldWhere) : s.where;
  return { on: !why, strength, why, whole: !why && where === "whole" };
}

/**
 * One-time move of the old client settings (<= 0.2.6; raw stored values, undefined = never stored): an old "off" becomes the
 * client's "off for me". The old client strength is dropped on every client, also a GM's: the owner set the world's default
 * (0.8) at the same time, and a strength left in some GM browser (lanes, tests) must not override it. -> {clientOff: true | null}
 */
export function detailMigration({ oldOn } = {}) {
  return { clientOff: oldOn === false || oldOn === "false" ? true : null };
}

// Tiles (owner 2026-12-03): each tile's own picture gives its own texture (the same bake, depth-io.mjs "tileDetail", once per
// picture and bake size; tiles-live.mjs), lit through the tile's own uv; the weather's ground layer reads the map's texture
// at its map uv (not the damage: its rubble hides that ground, dev/surface-detail.md). Both tile-program variants take one vec4
// (uDetailM): the stored gradient (byte - 128) -> the slope on screen (x = dot(M.xy, g), y = dot(M.zw, g)), so a rotated, mirrored or stretched tile is lit the right way.

/** A tile's bake: at most this many texels per grid square and per side (a 4k roof tile need not bake 4k). */
export const TILE_DETAIL_TEX_PER_SQUARE = 100;
export const TILE_DETAIL_MAX_SIDE = 2048;

/**
 * The bake size of a tile picture (native nw x nh) shown `squaresW` grid squares wide: {w, h, texPerSquare} (texels of the
 * bake per square along the tile's width), or null (no size).
 */
export function tileDetailSize(nw, nh, squaresW) {
  if (!(nw > 0) || !(nh > 0) || !(squaresW > 0)) return null;
  const s = Math.min(1, TILE_DETAIL_MAX_SIDE / Math.max(nw, nh), (TILE_DETAIL_TEX_PER_SQUARE * squaresW) / nw);
  const w = Math.max(1, Math.round(nw * s)), h = Math.max(1, Math.round(nh * s));
  return { w, h, texPerSquare: w / squaresW };
}

/**
 * uDetailM of a tile's own texture: `m` = the filter's sprite matrix (filter tc -> tile uv: u = a x + c y, v = b x + d y),
 * iw / ih the filter input's size (tc per screen px = 1 / iw), W x H the bake, `strength`, `sqPx` = screen px per grid square.
 * Slope = strength x DETAIL_AMP_SQUARES x sqPx x J_texᵀ x gradient (J_tex: bake texels per screen px). Written into `out`.
 */
export function tileDetailM(out, m, iw, ih, W, H, strength, sqPx) {
  const k = Number(strength) > 0 && sqPx > 0 ? (strength * DETAIL_AMP_SQUARES * sqPx * DETAIL_GMAX) / 127 : 0;
  const ix = k / (iw || 1), iy = k / (ih || 1);
  out[0] = W * m.a * ix; out[1] = H * m.b * ix; out[2] = W * m.c * iy; out[3] = H * m.d * iy;
  return out;
}

/** uDetailM of the map's texture read at map uv (the weather's ground layer): the background's gain, axis-aligned like the map. */
export function mapDetailM(out, detailK) {
  const k = (Number(detailK) || 0) / 127;
  out[0] = k; out[1] = 0; out[2] = 0; out[3] = k;
  return out;
}

// The damage's own relief (owner 2026-12-03 "texture for the destruction, its edges and debris"; drape.mjs): moinen-maps' rubble
// is drawn live (entries, chips, plates), so it has no baked texture, and the map's would show the hidden ground's seams through
// it. Its own drawing gives the bump instead: in the light (and weakly everywhere on "whole"), the layer's luminance around the surface point (one art px each
// way, bright = high) is a slope lit like the map's texture (DETAIL_LIGHT). The same switch and strength as the map's texture.
/**
 * Slope per unit of luminance difference across two art px at strength 1. 8 until 2026-12-04 (plate edges about as strong as the
 * map's seams); the owner found it too subtle ("może wzmocnić"): 14 with SELF_CLIP 2.5 (agent's choice from in-motion A/B,
 * dev/shots/steady/sbs-damage-before-after.webm): weak relief +75 %, the strongest edges +40 % (cap 4 -> 5.6), no plastic bevel.
 */
export const SELF_GAIN = 14;
/** Soft clip: the added slope approaches SELF_GAIN / SELF_CLIP x strength (a black crack on white dust stays a groove, not a cliff). */
export const SELF_CLIP = 2.5;

/**
 * uSelf of the "self" program (filter.mjs): [gain, step px, soft clip]. `artPx` = screen px per art px of the drawing (0:
 * unknown, then a 32nd of a square, `sqPx` = screen px per square), `res` = device px per screen px (the step never goes below
 * one device px; a longer step in art px lowers the gain so the slope stays per art px). Written into `out`.
 */
export function selfDetailU(out, strength, sqPx, artPx, res = 1) {
  const a = artPx > 0 ? artPx : (Number(sqPx) || 0) / 32, step = Math.max(a, 1 / Math.max(1, Number(res) || 1));
  const s = Number(strength) > 0 && a > 0 ? strength : 0;
  out[0] = (s * SELF_GAIN * a) / step; out[1] = step; out[2] = SELF_CLIP;
  return out;
}
