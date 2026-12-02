// Depth preview, pure parts (dev/depth-paint.md §4, phase 1 "MVP-a"): the preview's per-client options, height units, contour
// steps, the ramps (JS twins of the shader's, for the legend and the tests), the probe under the cursor (which surface the GM
// sees there when the map leans: the shader's own ray search, core.mjs marchHeight) and the key-clash check. No PIXI, no
// Foundry: tested in Node (dev/test-depth-view.mjs).
import { clamp, leanAt, marchHeight, stepsFor, sourceAt, byteH } from "./core.mjs";
import { RELIEF_SQUARES } from "./light.mjs";

/** Preview modes (phase 1; "diff" = phase 2: what the GM painted, needs a paint session; "clean" = phase 3: what the clean-up
 * changed, from a worker job; "shade" = phase 3: a grey relief lit from the north-west). The shader's uMode is the index. */
export const VIEW_MODES = Object.freeze(["off", "gray", "ramp", "contours", "band", "diff", "clean", "shade"]);
export const RAMPS = Object.freeze(["turbo", "viridis"]);
export const BLEND_DEFAULT = 0.6;
/** The clean-up's floor band (core.mjs snapFloor lo / hi): the "ground band" mode paints it yellow. */
export const BAND_LO = 0.03, BAND_HI = 0.10;
/** Contour steps offered (scene units) and how many lines an automatic step aims at over the map's height range. */
/** zIndex in the interface group of the "on top" preview (TokenLayer 200 < it < TilesLayer 300) and of the Depth layer (its brush ring above it). */
export const TOP_Z = 250, DEPTH_LAYER_Z = 260;
export const STEP_RANGE = Object.freeze([0.1, 1000]);
export const STEP_LINES = 12;
/** Probe: median over a disc of this many depth texels around the hit (design §2.2: "a small circle, not one texel"). */
export const PROBE_R = 2;

/** The preview's options of this client (any shape -> clean). `last` = the mode the toggle key brings back. */
export function cleanView(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const mode = VIEW_MODES.includes(o.mode) ? o.mode : "off";
  const last = VIEW_MODES.includes(o.last) && o.last !== "off" ? o.last : "gray";
  const step = Number(o.step);
  return {
    mode, last,
    ramp: RAMPS.includes(o.ramp) ? o.ramp : "turbo",
    blend: Number.isFinite(Number(o.blend)) && o.blend !== null && o.blend !== "" ? clamp(Number(o.blend), 0, 1) : BLEND_DEFAULT,
    // lean with the parallax (true) or lie flat on the map (false)
    lean: o.lean !== false,
    // where the preview lies (owner 2026-11-29 "give a toggle"): false = under the tokens in the map's group (lit and darkened
    // by the scene's lighting), true = above everything in the interface group (true colours, covers the tokens)
    top: o.top === true,
    // contour step in scene units; null = automatic
    step: Number.isFinite(step) && step > 0 ? clamp(step, STEP_RANGE[0], STEP_RANGE[1]) : null,
    // owner 2026-11-29: hide moinen-maps' destruction on this client while the Depth layer is open (drawing and craters / pits)
    hideDamage: o.hideDamage === true
  };
}

/** The toggle key: the map <-> the last mode. */
export function toggleView(view) {
  const v = cleanView(view);
  return v.mode === "off" ? { ...v, mode: v.last } : { ...v, mode: "off", last: v.mode };
}
/** A mode chosen in the bar / tab: remembered as `last` when it shows something. */
export function withMode(view, mode) {
  const v = cleanView(view), m = VIEW_MODES.includes(mode) ? mode : "off";
  return { ...v, mode: m, last: m === "off" ? v.last : m };
}

/** Scene units per depth unit: 1 unit of height = RELIEF_SQUARES grid squares (the tokens' elevation scale, tokens.mjs). */
export const unitsPerHeight = (distance) => RELIEF_SQUARES * (Number(distance) > 0 ? Number(distance) : 5);
/** A height (0..1) -> scene units above the ground (negative below it). */
export const heightUnits = (h, ground, distance) => (h - ground) * unitsPerHeight(distance);
/** Scene units above the ground -> a height (0..1). */
export const unitsHeight = (u, ground, distance) => ground + u / unitsPerHeight(distance);

/** A "nice" step (1, 2 or 5 x 10^k) giving about `lines` lines over `span`. */
export function niceStep(span, lines = STEP_LINES) {
  const raw = Math.abs(Number(span) || 0) / Math.max(1, lines);
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/**
 * The contour step: `units` (scene units, the view's own or automatic from the ground -> top range) and `h` (the same in depth
 * units, the shader's uStep). Lines run from the ground up (and down into pits); every 5th is thicker.
 */
export function contourStep(view, info, distance) {
  const top = Math.max(Number(info?.hMax) || 0, Number(info?.ground) || 0) - (Number(info?.ground) || 0);
  const units = cleanView(view).step ?? niceStep(top * unitsPerHeight(distance));
  return { units, h: units / unitsPerHeight(distance) };
}

/** Rounded for display: one decimal below 10, none above. */
export function fmtUnits(x, label = "") {
  const v = Number(x) || 0, a = Math.abs(v);
  const s = a >= 10 ? v.toFixed(0) : v.toFixed(1);
  return `${s === "-0.0" || s === "-0" ? s.slice(1) : s}${label ? ` ${label}` : ""}`;
}
/** Share of the map's height range (ground -> hMax) in %, for the probe. */
export function rangeShare(h, info) {
  const g = Number(info?.ground) || 0, top = Math.max(Number(info?.hMax) || 0, g);
  return top > g ? Math.round(((h - g) / (top - g)) * 100) : 0;
}

// ------------------------------------------------------------------ ramps (JS twins of the shader's GLSL)

/** Turbo (Google, polynomial fit by Anton Mikhailov), x in 0..1 -> [r, g, b] 0..1. */
export function turbo(x) {
  const t = clamp(x, 0, 1), t2 = t * t, t3 = t2 * t, t4 = t2 * t2, t5 = t4 * t;
  return [
    0.13572138 + 4.61539260 * t - 42.66032258 * t2 + 132.13108234 * t3 - 152.94239396 * t4 + 59.28637943 * t5,
    0.09140261 + 2.19418839 * t + 4.84296658 * t2 - 14.18503333 * t3 + 4.27729857 * t4 + 2.82956604 * t5,
    0.10667330 + 12.64194608 * t - 60.58204836 * t2 + 110.36276771 * t3 - 89.90310912 * t4 + 27.34824973 * t5
  ].map((c) => clamp(c, 0, 1));
}
const VIR = [
  [0.2777273272234177, 0.005407344544966578, 0.3340998053353061], [0.1050930431085774, 1.404613529898575, 1.384590162594685],
  [-0.3308618287255563, 0.214847559468213, 0.09509516302823659], [-4.634230498983486, -5.799100973351585, -19.33244095627987],
  [6.228269936347081, 14.17993336680509, 56.69055260068105], [4.776384997670288, -13.74514537774601, -65.35303263337234],
  [-5.435455855934631, 4.645852612178535, 26.3124352495832]
];
/** Viridis (matplotlib, polynomial fit by Matt Zucker), x in 0..1 -> [r, g, b] 0..1. */
export function viridis(x) {
  const t = clamp(x, 0, 1);
  return [0, 1, 2].map((k) => { let c = VIR[6][k]; for (let i = 5; i >= 0; i--) c = VIR[i][k] + t * c; return clamp(c, 0, 1); });
}
export const rampOf = (name) => (name === "viridis" ? viridis : turbo);
/** The shader's GLSL of both ramps (same coefficients as above). */
export const RAMP_GLSL = `
vec3 turbo(float x){
  float t = clamp(x, 0.0, 1.0), t2 = t * t, t3 = t2 * t, t4 = t2 * t2, t5 = t4 * t;
  return clamp(vec3(
    0.13572138 + 4.61539260 * t - 42.66032258 * t2 + 132.13108234 * t3 - 152.94239396 * t4 + 59.28637943 * t5,
    0.09140261 + 2.19418839 * t + 4.84296658 * t2 - 14.18503333 * t3 + 4.27729857 * t4 + 2.82956604 * t5,
    0.10667330 + 12.64194608 * t - 60.58204836 * t2 + 110.36276771 * t3 - 89.90310912 * t4 + 27.34824973 * t5), 0.0, 1.0);
}
vec3 viridis(float x){
  float t = clamp(x, 0.0, 1.0);
  vec3 c = vec3(${VIR[6].join(", ")});
${[5, 4, 3, 2, 1, 0].map((i) => `  c = vec3(${VIR[i].join(", ")}) + t * c;`).join("\n")}
  return clamp(c, 0.0, 1.0);
}`;

/** CSS gradient of a ramp (the bar's legend): `n` stops left (ground) to right (top). */
export function rampCss(name, n = 9) {
  const f = name === "gray" ? (t) => [t, t, t] : rampOf(name);
  const stops = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), c = f(t).map((x) => Math.round(x * 255));
    stops.push(`rgb(${c.join(",")}) ${Math.round(t * 100)}%`);
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

// ------------------------------------------------------------------ probe

/** Linear sample of 8-bit heights `q` (w x h, code `lo`: core.mjs byteH) at uv like the GPU (texel centres, clamped edges). */
export function sampleLinear(q, w, h, u, v, lo = 0) {
  if (!q || !(w > 0) || !(h > 0)) return 0;
  const x = clamp(u * w - 0.5, 0, w - 1), y = clamp(v * h - 0.5, 0, h - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = x - x0, fy = y - y0;
  const a = q[y0 * w + x0], b = q[y0 * w + x1], c = q[y1 * w + x0], d = q[y1 * w + x1];
  return byteH((a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy, lo);
}

/** Median height of the texels within `r` texels of uv (off the map: null; code `lo` as sampleLinear). */
export function probeMedian(q, w, h, u, v, r = PROBE_R, lo = 0) {
  if (!q || !(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return null;
  const cx = Math.min(w - 1, Math.floor(u * w)), cy = Math.min(h - 1, Math.floor(v * h)), vals = [];
  for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r + 0.5) vals.push(q[y * w + x]);
    }
  }
  vals.sort((a, b) => a - b);
  return byteH(vals[vals.length >> 1], lo);
}

/**
 * The surface the GM sees at screen point `s` (design §2.3): with the map leaning, a roof is drawn shifted from where it lies
 * on the flat map. `heightAt(p)` = height at flat screen point p. `fs` = the frame's lean {cx, cy, kz, cap} (null / kz 0 = flat).
 * Returns {h, src}: the height the march found and the flat screen point that surface lies at (= s when flat).
 */
export function hitSurface(s, fs, heightAt, { ground, hMin, hMax, texPerPx = 1 }) {
  if (!fs || !(fs.kz > 0)) return { h: heightAt(s), src: { x: s.x, y: s.y } };
  const L = leanAt(s, { x: fs.cx, y: fs.cy }, fs.kz, 1, fs.cap);
  const n = stepsFor(Math.hypot(L.x, L.y), hMin, hMax, texPerPx);
  if (!n) return { h: heightAt(s), src: { x: s.x, y: s.y } };
  const h = marchHeight(heightAt, s, L, ground, hMin, hMax, n);
  return { h, src: sourceAt(s, L, h, ground) };
}

// ------------------------------------------------------------------ key clashes

const keyId = (b) => `${String(b?.key ?? "")}|${[...(b?.modifiers ?? [])].map(String).sort().join("+")}`;
/**
 * Other actions bound to the same key + modifiers as action `mine`. `bindings` = iterable of [actionId, [{key, modifiers}]]
 * (Foundry's game.keybindings.bindings). Returns [{action, key}] (empty: no clash).
 */
export function keyClashes(bindings, mine) {
  const all = [...(bindings ?? [])], own = all.find(([id]) => id === mine)?.[1] ?? [];
  const keys = new Set(own.map(keyId));
  const out = [];
  for (const [id, list] of all) {
    if (id === mine) continue;
    for (const b of list ?? []) if (keys.has(keyId(b))) out.push({ action: id, key: keyId(b) });
  }
  return out;
}
