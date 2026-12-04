// Tilt-shift (miniature / selective focus), pure parts (no PIXI, no Foundry; Node tests dev/test-tiltshift.mjs): the presets, who
// sees which one (world, scene, "off for me"), the eased hand-over between presets, and a JS twin of the shader's blur size (CoC).
//
// Model: a camera looking down at the table at a slant, its focal plane through the focus point. Every screen pixel
// gets a signed distance from that plane in screen px:
//   band presets: the distance across the band (along `axis`: + towards the top of the screen = farther from the camera),
//   spot presets: the distance from the focus point (an ellipse, unsigned);
// a raised thing is closer to the camera by (h - focusHeight) x depth x DEPTH_SHARE x screen height, so on the near side of the band
// roofs blur first and on the far side they come into focus. Inside `band` (share of the screen height) everything is sharp; the blur
// grows over `ramp` to its full size `blur` x BLUR_SHARE x screen height (Gaussian sigma, screen px).
import { easeRamp } from "./core.mjs";

/** Scene flag key and setting keys. */
export const TILT_FLAG = "tiltShift";          // scene: "world" (default) | "off" | a preset id
export const TILT_KEY = "tiltShift";           // world: "off" | a preset id (every scene that says "world")
export const TILT_OPT_OUT_KEY = "tiltShiftOptOut";   // world: players may turn it off for themselves
export const TILT_OFF_KEY = "tiltShiftOff";    // client: "off for me"

/** Full blur sigma at `blur` 1, as a share of the screen height (1080 px: ~11 px). */
export const BLUR_SHARE = 0.010;
/** Screen heights of focus distance per height unit of the depth at `depth` 1. */
export const DEPTH_SHARE = 0.15;
/** ms of the hand-over between two presets (every number eased) and of switching on / off. */
export const TRANS_MS = 700;
/** Taps per side of the separable blur and the blur buffer's scale, per quality (the module's client "quality" setting). */
export const QUALITY = Object.freeze({
  full: Object.freeze({ taps: 8, scale: 0.5 }),
  light: Object.freeze({ taps: 5, scale: 0.25 })
});
/** The most taps per side any quality uses (the shader's loop bound). */
export const MAX_TAPS = 8;
/** The taps span +- this many sigmas. */
export const TAP_SIGMAS = 2.5;

/**
 * The presets. shape: band | spot; follow: centre (the band stays in the middle of the screen: it follows the camera) | cursor | token;
 * band: sharp half-width (band) or radius (spot) as a share of the screen height; ramp: share of the screen height from the sharp zone
 * to the full blur; blur: full blur (x BLUR_SHARE x screen height); depth: weight of the map's heights (0 = flat card); focusHeight: the
 * focal plane goes through the height under the focus point (rack focus), else through the ground; angle: band tilt (degrees, + =
 * clockwise); aspect: spot ellipse width / height; tau: seconds of the focus point's follow (0 = fixed to the screen); sat / con:
 * saturation / contrast (1 = as drawn); vig: vignette; bokeh: highlights spread wider (glows); aniso: horizontal / vertical blur ratio.
 */
export const PRESETS = Object.freeze({
  miniature: Object.freeze({ shape: "band", follow: "centre", band: 0.06, ramp: 0.36, blur: 1.0, depth: 1.0, focusHeight: false, angle: 0, aspect: 1.6, tau: 0, sat: 1.32, con: 1.1, vig: 0.1, bokeh: 0.15, aniso: 1 }),
  gentle: Object.freeze({ shape: "band", follow: "centre", band: 0.16, ramp: 0.4, blur: 0.45, depth: 0.6, focusHeight: false, angle: 0, aspect: 1.6, tau: 0, sat: 1.04, con: 1.0, vig: 0, bokeh: 0, aniso: 1 }),
  cursor: Object.freeze({ shape: "band", follow: "cursor", band: 0.07, ramp: 0.34, blur: 0.8, depth: 1.0, focusHeight: true, angle: 0, aspect: 1.6, tau: 0.22, sat: 1.12, con: 1.04, vig: 0.05, bokeh: 0.1, aniso: 1 }),
  token: Object.freeze({ shape: "spot", follow: "token", band: 0.13, ramp: 0.4, blur: 0.85, depth: 1.0, focusHeight: true, angle: 0, aspect: 1.5, tau: 0.3, sat: 1.1, con: 1.04, vig: 0.18, bokeh: 0.2, aniso: 1 }),
  cinematic: Object.freeze({ shape: "band", follow: "centre", band: 0.05, ramp: 0.3, blur: 1.0, depth: 1.0, focusHeight: false, angle: -15, aspect: 1.6, tau: 0, sat: 0.92, con: 1.08, vig: 0.32, bokeh: 1.0, aniso: 1.3 })
});
export const PRESET_IDS = Object.freeze(Object.keys(PRESETS));
/** The world setting's choices (off + presets) and the scene's (as the world + off + presets). */
export const WORLD_CHOICES = Object.freeze(["off", ...PRESET_IDS]);
export const SCENE_CHOICES = Object.freeze(["world", "off", ...PRESET_IDS]);
/** The numbers that ease from one preset to the next (shape and follow become the eased `spot` 0..1 and the focus point's path). */
export const NUMERIC = Object.freeze(["band", "ramp", "blur", "depth", "angle", "aspect", "tau", "sat", "con", "vig", "bokeh", "aniso"]);

export const cleanPreset = (v, choices = WORLD_CHOICES, dflt = "off") => (choices.includes(v) ? v : dflt);
/** The scene flag (any shape) -> "world" | "off" | preset id. */
export const sceneChoice = (flag) => cleanPreset(flag && typeof flag === "object" ? flag[TILT_FLAG] : undefined, SCENE_CHOICES, "world");

/**
 * Which preset this client shows: { id: preset id | null, why } (why: "" when on; "world" / "scene" = switched off there; "client" =
 * this client's "off for me", honoured for a GM always and for a player only when the world lets players opt out).
 */
export function decideTilt({ world = "off", flag = null, isGM = false, optOut = true, clientOff = false } = {}) {
  const sc = sceneChoice(flag), w = cleanPreset(world);
  const id = sc === "world" ? w : sc;
  if (id === "off") return { id: null, why: sc === "world" ? "world" : "scene" };
  if (clientOff && (isGM || optOut)) return { id: null, why: "client" };
  return { id, why: "" };
}

/** A preset's numbers plus `spot` (0 band, 1 spot) and `fh` (1: focal plane at the focus point's height). */
export function paramsOf(id) {
  const p = PRESETS[id];
  if (!p) return null;
  const o = { spot: p.shape === "spot" ? 1 : 0, fh: p.focusHeight ? 1 : 0 };
  for (const k of NUMERIC) o[k] = p[k];
  return o;
}

/** The neutral look (nothing blurred, colours as drawn): what "off" eases to. Keeps a's shape so only the strength fades. */
export function neutralOf(a) {
  return { ...a, blur: 0, depth: 0, sat: 1, con: 1, vig: 0, bokeh: 0 };
}

/** Smoothstep 0..1 (core.mjs easeRamp: the parallax ramp's own ease). */
export const ease = easeRamp;

/** Eased mix of two parameter sets (t 0..1, already eased or not: `ease` is applied here). */
const MIXED = Object.freeze([...NUMERIC, "spot", "fh"]);
export function mixParams(a, b, t, out = {}) {
  const e = ease(t);
  for (const k of MIXED) out[k] = a[k] + (b[k] - a[k]) * e;
  return out;
}

/**
 * Where the focus point aims during a hand-over: the old preset's target `a` eased into the new one's `b` over t 0..1 (both
 * {x, y, h}; h null = the ground, `ground` its height). The focus point follows with the eased tau, which is ~0 at the start of a
 * hand-over from a preset fixed to the screen: aiming straight at the new target made the focus point jump to the cursor / token in
 * one frame (dev/tiltshift-motion.mjs, 2026-12-04: the band popped ~190 px) and, from a following preset to a fixed one, snap the
 * last stretch at the end. Aiming at the eased mix starts and ends the glide at rest.
 */
export function handoverTarget(a, b, t, ground = 0, out = {}) {
  const e = ease(t);
  out.x = a.x + (b.x - a.x) * e;
  out.y = a.y + (b.y - a.y) * e;
  if (a.h === null && b.h === null) out.h = null;
  else { const ha = a.h ?? ground, hb = b.h ?? ground; out.h = ha + (hb - ha) * e; }
  // (optional numbers of a target - its anchor k, its size on the screen sw / sh - ease the same way; absent = 0)
  for (const k of TARGET_EXTRA) if (a[k] !== undefined || b[k] !== undefined) { const va = a[k] ?? 0; out[k] = va + ((b[k] ?? 0) - va) * e; }
  return out;
}
const TARGET_EXTRA = Object.freeze(["k", "ky", "sw", "sh"]);

/** Most of the screen height the sharp zone may grow to hold a subject (a wide shot of the whole party must not switch it off). */
export const SUBJECT_CAP = 0.3;
/** The sharp zone is this much larger than the subject (a margin: its edges are sharp too). */
export const SUBJECT_PAD = 1.15;
/**
 * The sharp half-width (band) or radius (spot) that holds a subject sw x sh screen px around the focus point, for parameters p
 * (band: the subject's extent along the band's axis; spot: its corner in the ellipse's units), at most SUBJECT_CAP x screen height
 * `H`. The shader's band is max(p.band x H, this): a token at zoom 3 is never blurred itself (live 2026-12-04).
 */
export function subjectBandPx(p, sw, sh, H) {
  if (!(sw > 0 || sh > 0)) return 0;
  const hw = Math.max(0, sw) / 2, hh = Math.max(0, sh) / 2, ax = axisOf(p.angle);
  const band = Math.abs(ax.x) * hw + Math.abs(ax.y) * hh, spot = Math.hypot(hw / Math.max(0.1, p.aspect), hh);
  return Math.min(SUBJECT_CAP * H, SUBJECT_PAD * (band + (spot - band) * p.spot));
}

/** Full blur sigma (screen px) of a parameter set on a screen `h` px high. */
export const sigmaMax = (p, h) => Math.max(0, p.blur) * BLUR_SHARE * Math.max(1, h);

/** Unit "far" axis of a band tilted by `deg` (0: straight up the screen; screen y grows downwards). */
export function axisOf(deg) {
  const r = (Number(deg) || 0) * Math.PI / 180;
  return { x: Math.sin(r), y: -Math.cos(r) };
}

/**
 * JS twin of the shader's blur amount (0..1 of the full sigma) at screen point s {x, y}: focus point f, parameters p, screen height
 * `sh`, the height there `h` and the focal plane's height `hf` (both depth units; null = no depth). Mirrors tiltshift.mjs COC_GLSL.
 */
export function cocAt(s, f, p, sh, h = null, hf = 0) {
  const ax = axisOf(p.angle), dx = s.x - f.x, dy = s.y - f.y;
  const along = dx * ax.x + dy * ax.y;
  const radial = Math.hypot(dx / Math.max(0.1, p.aspect), dy);
  const dz = h === null ? 0 : (h - hf) * p.depth * DEPTH_SHARE * sh;
  const e = (1 - p.spot) * Math.abs(along - dz) + p.spot * Math.hypot(radial, dz);
  const x = (e - p.band * sh) / Math.max(1, p.ramp * sh);
  return ease(x);
}
