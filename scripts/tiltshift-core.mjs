// Tilt-shift (miniature / selective focus), pure parts (no PIXI, no Foundry; Node tests dev/test-tiltshift.mjs): the two choices
// (the SOURCE of the focus and the STRENGTH of the look; owner 2026-12-06: "rozdzielić źródło: token, mysz, kamera i siłę"), who sees
// which (world, scene, "off for me"), reading the old five presets, the eased hand-over, and a JS twin of the shader's blur size (CoC).
//
// Model: a camera looking down at the table at a slant, its focal plane through the focus point. Every screen pixel
// gets a signed distance from that plane in screen px:
//   a band (Camera, Mouse): the distance across the band (along `axis`: + towards the top of the screen = farther from the camera),
//   a spot (Token): the distance from the focus point (an ellipse, unsigned);
// a raised thing is closer to the camera by (h - focusHeight) x depth x DEPTH_SHARE x screen height, so on the near side of the band
// roofs blur first and on the far side they come into focus. Inside `band` (share of the screen height) everything is sharp; the blur
// grows over `ramp` to its full size `blur` x BLUR_SHARE x screen height (Gaussian sigma, screen px).
import { easeRamp } from "./core.mjs";

/** Scene flag keys and setting keys (an old preset id where a source is stored: LEGACY below). */
export const TILT_FLAG = "tiltShift";          // scene: "world" (default) | "off" | a source id
export const TILT_STRENGTH_FLAG = "tiltStrength";   // scene: "world" (default) | a strength id
export const TILT_KEY = "tiltShift";           // world: "off" | a source id (every scene that says "world")
export const TILT_STRENGTH_KEY = "tiltShiftStrength";   // world: a strength id
// the world default (owner 2026-12-04: Gentle on unless the GM picks otherwise; the old Gentle preset = Camera + Gentle)
export const TILT_DEFAULT = "camera";
export const TILT_STRENGTH_DEFAULT = "gentle";
export const TILT_OPT_OUT_KEY = "tiltShiftOptOut";   // world: players may turn it off for themselves
export const TILT_OFF_KEY = "tiltShiftOff";    // client: "off for me"
export const TILT_ZOOM_FLAG = "tiltZoom";      // scene: "world" (default) | "on" | "off": the look follows the camera's zoom
export const TILT_ZOOM_KEY = "tiltShiftZoom";  // world: true (default) | false
/** Every scene flag key of the tilt-shift (main.mjs leaves them to tiltshift.mjs: none of them touches the depth). */
export const TILT_FLAGS = Object.freeze([TILT_FLAG, TILT_STRENGTH_FLAG, TILT_ZOOM_FLAG]);

/** Full blur sigma at `blur` 1, as a share of the screen height (1080 px: ~11 px). */
export const BLUR_SHARE = 0.010;
/** Screen heights of focus distance per height unit of the depth at `depth` 1. */
export const DEPTH_SHARE = 0.15;
/** ms of the hand-over between two looks (a source or a strength changed: every number eased) and of switching on / off. */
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
 * The SOURCES of the focus: where the sharp zone is and how it moves. follow: centre (the middle of the screen: it moves with the
 * camera) | cursor (this client's own pointer) | token (its token); spot: 0 a band across the screen, 1 an oval (spot); fh 1: the focal
 * plane goes through the height under the focus point (rack focus), 0: through the ground; tau: seconds of the focus point's follow (0
 * = fixed to the screen); aspect: the oval's width / height; bandK / rampK: the strength's band and ramp times this (an oval needs a
 * larger radius than a band's half-width to hold as much of the scene). On a camera client (virtual-cursor.mjs) Mouse and Token take
 * its virtual cursor (the shot's subject), Camera stays in the middle (the camera already frames the action there).
 */
export const SOURCES = Object.freeze({
  camera: Object.freeze({ follow: "centre", spot: 0, fh: 0, tau: 0, aspect: 1.6, bandK: 1, rampK: 1 }),
  mouse: Object.freeze({ follow: "cursor", spot: 0, fh: 1, tau: 0.22, aspect: 1.6, bandK: 1, rampK: 1 }),
  token: Object.freeze({ follow: "token", spot: 1, fh: 1, tau: 0.3, aspect: 1.5, bandK: 1.3, rampK: 1.1 })
});
export const SOURCE_IDS = Object.freeze(Object.keys(SOURCES));
/**
 * The STRENGTHS of the look (Minimal: half of Gentle). band: sharp half-width (band) or radius (spot) as a share of the screen height; ramp: share of the screen
 * height from the sharp zone to the full blur; blur: full blur (x BLUR_SHARE x screen height); depth: weight of the map's heights (0 =
 * flat card); angle: band tilt (degrees, + = clockwise); sat / con: saturation / contrast (1 = as drawn); vig: vignette (the whole
 * screen); bokeh: highlights spread wider (glows); aniso: horizontal / vertical blur ratio. Gentle, Medium, Strong grow; Cinematic is
 * Strong's blur with a slanted band, glowing highlights, muted colours and a dark vignette (openings, cutscenes).
 */
export const STRENGTHS = Object.freeze({
  // (owner 2026-12-14: half of Gentle: the same sharp zone, half the blur, the map's heights and the saturation)
  minimal: Object.freeze({ band: 0.16, ramp: 0.4, blur: 0.225, depth: 0.3, angle: 0, sat: 1.02, con: 1.0, vig: 0, bokeh: 0, aniso: 1 }),
  gentle: Object.freeze({ band: 0.16, ramp: 0.4, blur: 0.45, depth: 0.6, angle: 0, sat: 1.04, con: 1.0, vig: 0, bokeh: 0, aniso: 1 }),
  medium: Object.freeze({ band: 0.1, ramp: 0.36, blur: 0.7, depth: 1.0, angle: 0, sat: 1.1, con: 1.03, vig: 0.04, bokeh: 0.08, aniso: 1 }),
  strong: Object.freeze({ band: 0.06, ramp: 0.36, blur: 1.0, depth: 1.0, angle: 0, sat: 1.32, con: 1.1, vig: 0.1, bokeh: 0.15, aniso: 1 }),
  cinematic: Object.freeze({ band: 0.05, ramp: 0.3, blur: 1.0, depth: 1.0, angle: -15, sat: 0.92, con: 1.08, vig: 0.32, bokeh: 1.0, aniso: 1.3 })
});
export const STRENGTH_IDS = Object.freeze(Object.keys(STRENGTHS));
/**
 * The five presets of before 2026-12-06 (a source and a look in one choice), still read wherever one is stored or asked for (world
 * setting, scene flag, api preview) as the source + strength closest to it. Only "token" is also a source id: there it is an old value
 * only where no strength is stored next to it (decideTilt / sceneChoice).
 */
export const LEGACY = Object.freeze({
  miniature: Object.freeze({ source: "camera", strength: "strong" }),
  gentle: Object.freeze({ source: "camera", strength: "gentle" }),
  cursor: Object.freeze({ source: "mouse", strength: "medium" }),
  token: Object.freeze({ source: "token", strength: "medium" }),
  cinematic: Object.freeze({ source: "camera", strength: "cinematic" })
});
export const LEGACY_IDS = Object.freeze(Object.keys(LEGACY));

// ------------------------------------------------------------------ the zoom (owner 2026-12-04: artistic, not physical)
//
// How far the camera is: grid ROWS seen over the screen height, H / (stage scale x grid px). The same on every scene and screen:
// Foundry's max zoom shows 3 squares across the smaller side (board.mjs #getDimensions: min(W / gx, H / gy) / 3), its default
// 50 px a square (~22 rows on 1080 px), play mostly 8-15 rows, a map overview 20 and more. Far: the full miniature (narrow band,
// strong blur, the toy-town look); play: the strength as drawn; close: a wide band, almost no blur (a focus on the scene, not a
// blurred screen). Each strength's band (sharp half-width / radius), ramp and blur are multiplied by its curve through ZOOM_ROWS.

/** The curves' anchors, rows over the screen height: Foundry's max zoom, close, play (the strength as drawn: x 1), overview. */
export const ZOOM_ROWS = Object.freeze([3, 6, 12, 24]);
/** Seconds of the zoom's follow (a wheel step is a 5% jump of the picture: the look glides after it). */
export const ZOOM_TAU = 0.2;
const zc = (band, ramp, blur) => Object.freeze({ band: Object.freeze(band), ramp: Object.freeze(ramp), blur: Object.freeze(blur) });
/**
 * Per strength: multipliers of band, ramp and blur at ZOOM_ROWS (owner-confirmed 2026-12-04 per preset: Gentle, Strong = the old
 * Miniature and Cinematic keep theirs, Medium lies between Gentle and Strong; Cinematic, for openings: a very gentle curve).
 */
export const ZOOM_CURVES = Object.freeze({
  minimal: zc([2.4, 1.5, 1, 0.85], [1.3, 1.1, 1, 1], [0.15, 0.55, 1, 1.25]),
  gentle: zc([2.4, 1.5, 1, 0.85], [1.3, 1.1, 1, 1], [0.15, 0.55, 1, 1.25]),
  medium: zc([3.0, 1.7, 1, 0.8], [1.45, 1.15, 1, 0.95], [0.12, 0.52, 1, 1.27]),
  strong: zc([4.0, 1.9, 1, 0.75], [1.6, 1.2, 1, 0.9], [0.1, 0.5, 1, 1.3]),
  cinematic: zc([1.4, 1.15, 1, 1], [1.15, 1.05, 1, 1], [0.75, 0.9, 1, 1.05])
});
const ZOOM_PARTS = Object.freeze(["band", "ramp", "blur"]);
/** The curves as eased numbers of a parameter set (paramsOf): z_band0 .. z_blur3 (a hand-over eases one curve into the next). */
const ZK = Object.freeze(Object.fromEntries(ZOOM_PARTS.map((k) => [k, Object.freeze(ZOOM_ROWS.map((_, i) => `z_${k}${i}`))])));
export const ZOOM_NUMERIC = Object.freeze(ZOOM_PARTS.flatMap((k) => ZK[k]));
const LOG_ROWS = Object.freeze(ZOOM_ROWS.map(Math.log));

/** Grid rows over a screen `h` px high at stage scale `scale` and `grid` px a square (NaN-safe: bad input = the play anchor). */
export function zoomRows(scale, grid, h) {
  const r = h / (Math.abs(scale) * grid);
  return Number.isFinite(r) && r > 0 ? r : ZOOM_ROWS[2];
}

/** The scene's zoom choice: "world" | "on" | "off". */
export const ZOOM_CHOICES = Object.freeze(["world", "on", "off"]);
export const zoomChoice = (flag) => {
  const v = flag && typeof flag === "object" ? flag[TILT_ZOOM_FLAG] : undefined;
  return ZOOM_CHOICES.includes(v) ? v : "world";
};
/** Does the look follow the zoom on this scene? The scene's "on" / "off" wins, "world" takes the world's switch (default on). */
export function decideZoom({ world = true, flag = null } = {}) {
  const c = zoomChoice(flag);
  return c === "world" ? world !== false : c === "on";
}

/**
 * Monotone cubic (Fritsch-Carlson) through the four anchors (x = ln rows), y read from p[keys[i]]; flat outside. Smooth (C1) and
 * never overshooting: no bump while the camera zooms through an anchor.
 */
function curveAt(p, keys, x) {
  const X = LOG_ROWS, n = X.length;
  if (!(x > X[0])) return p[keys[0]];
  if (x >= X[n - 1]) return p[keys[n - 1]];
  let i = 0;
  while (x > X[i + 1]) i++;
  const y0 = p[keys[i]], y1 = p[keys[i + 1]], h = X[i + 1] - X[i], d = (y1 - y0) / h;
  const tan = (j) => {   // the tangent at anchor j: flat at both ends (the curve settles into its clamp without a kink) and at an
    if (j === 0 || j === n - 1) return 0;   // extremum, else the weighted harmonic mean of the two secants
    const a = (p[keys[j]] - p[keys[j - 1]]) / (X[j] - X[j - 1]), b = (p[keys[j + 1]] - p[keys[j]]) / (X[j + 1] - X[j]);
    if (a * b <= 0) return 0;
    const wa = 2 * (X[j + 1] - X[j]) + (X[j] - X[j - 1]), wb = (X[j + 1] - X[j]) + 2 * (X[j] - X[j - 1]);
    return (wa + wb) / (wa / a + wb / b);
  };
  let m0 = tan(i), m1 = tan(i + 1);
  // (Fritsch-Carlson: tangents no steeper than 3 x the secant keep the piece monotone)
  if (d === 0) m0 = m1 = 0;
  else { const a = m0 / d, b = m1 / d, s = a * a + b * b; if (s > 9) { const k = 3 / Math.sqrt(s); m0 = k * a * d; m1 = k * b * d; } }
  const t = (x - X[i]) / h, t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * h * m1;
}

/**
 * The zoom's multipliers {band, ramp, blur} of parameter set p (paramsOf / mixParams: its z_* numbers) at `logRows` = ln(rows),
 * weighed by w 0..1 (0: x 1, the strength as drawn; the GM's switch eases it). out is reused (no garbage per frame).
 */
export function zoomScale(p, logRows, w = 1, out = {}) {
  const k = Math.max(0, Math.min(1, Number(w) || 0));
  for (const part of ZOOM_PARTS) {
    const keys = ZK[part];
    const v = p && Number.isFinite(p[keys[0]]) && Number.isFinite(logRows) ? curveAt(p, keys, logRows) : 1;
    out[part] = 1 + (v - 1) * k;
  }
  return out;
}
/** The world settings' choices (off + sources; strengths) and the scene's (as the world + the same). */
export const WORLD_CHOICES = Object.freeze(["off", ...SOURCE_IDS]);
export const SCENE_CHOICES = Object.freeze(["world", "off", ...SOURCE_IDS]);
export const SCENE_STRENGTHS = Object.freeze(["world", ...STRENGTH_IDS]);
/** The numbers that ease from one look to the next (the source's shape and follow become the eased `spot` 0..1 and the focus point's path). */
export const NUMERIC = Object.freeze(["band", "ramp", "blur", "depth", "angle", "aspect", "tau", "sat", "con", "vig", "bokeh", "aniso"]);

export const cleanPreset = (v, choices = WORLD_CHOICES, dflt = "off") => (choices.includes(v) ? v : dflt);
const isLegacy = (v, strengthStored) => Object.hasOwn(LEGACY, v) && (!SOURCE_IDS.includes(v) || !strengthStored);

/**
 * The world's two settings as {source: "off" | source id, strength}. `strengthStored`: the strength setting has a stored value (an
 * old world has only the source setting, holding a preset id: LEGACY gives both; "token" counts as old only then).
 */
export function worldChoice(source, strength, strengthStored = true) {
  if (isLegacy(source, strengthStored)) return { ...LEGACY[source] };
  return { source: cleanPreset(source), strength: cleanPreset(strength, STRENGTH_IDS, TILT_STRENGTH_DEFAULT) };
}

/** The scene flag (any shape) -> {source: "world" | "off" | source id, strength: "world" | strength id}; an old preset gives both. */
export function sceneChoice(flag) {
  const f = flag && typeof flag === "object" ? flag : {}, v = f[TILT_FLAG];
  if (isLegacy(v, f[TILT_STRENGTH_FLAG] !== undefined)) return { ...LEGACY[v] };
  return { source: cleanPreset(v, SCENE_CHOICES, "world"), strength: cleanPreset(f[TILT_STRENGTH_FLAG], SCENE_STRENGTHS, "world") };
}

/** The id of a look (what update() compares: a new id = a hand-over). */
export const lookId = (source, strength) => `${source}.${strength}`;

/**
 * What this client shows: { id: lookId | null, source, strength, why } (why: "" when on; "world" / "scene" = switched off there;
 * "client" = this client's "off for me", honoured for a GM always and for a player only when the world lets players opt out). The
 * scene's source and strength each win over the world's unless they say "world". source / strength stay set when off (what the
 * scene would show: the api's preview of one of them alone fills the other from there).
 */
export function decideTilt({ world = "off", strength = TILT_STRENGTH_DEFAULT, strengthStored = true, flag = null, isGM = false, optOut = true, clientOff = false } = {}) {
  const w = worldChoice(world, strength, strengthStored), sc = sceneChoice(flag);
  const src = sc.source === "world" ? w.source : sc.source, str = sc.strength === "world" ? w.strength : sc.strength;
  if (src === "off") return { id: null, source: src, strength: str, why: sc.source === "world" ? "world" : "scene" };
  if (clientOff && (isGM || optOut)) return { id: null, source: src, strength: str, why: "client" };
  return { id: lookId(src, str), source: src, strength: str, why: "" };
}

/**
 * Old stored values to rewrite (the GM's migration at ready; reading never needs it: decideTilt / sceneChoice read old values as
 * they are). World: {source, strength} to set, or null. Scene flag: {[TILT_FLAG], [TILT_STRENGTH_FLAG]} to set, or null.
 */
export function migrateWorld(source, strengthStored) {
  if (strengthStored) return isLegacy(source, true) ? { ...LEGACY[source] } : null;
  return worldChoice(source, undefined, false);   // (the strength is written once in every case: from then on "token" is a source)
}
export function migrateSceneFlag(flag) {
  const v = flag && typeof flag === "object" ? flag[TILT_FLAG] : undefined;
  if (!isLegacy(v, flag?.[TILT_STRENGTH_FLAG] !== undefined)) return null;
  return { [TILT_FLAG]: LEGACY[v].source, [TILT_STRENGTH_FLAG]: LEGACY[v].strength };
}

/**
 * A look's numbers plus `spot` (0 band, 1 spot) and `fh` (1: focal plane at the focus point's height) and the zoom curve: source +
 * strength, or an old preset id alone (LEGACY).
 */
export function paramsOf(source, strength) {
  if (strength === undefined && Object.hasOwn(LEGACY, source)) ({ source, strength } = LEGACY[source]);
  const s = SOURCES[source], k = STRENGTHS[strength];
  if (!s || !k) return null;
  const o = { spot: s.spot, fh: s.fh };
  for (const n of NUMERIC) o[n] = k[n] ?? s[n];
  o.band = k.band * s.bandK; o.ramp = k.ramp * s.rampK;
  const z = ZOOM_CURVES[strength];
  for (const part of ZOOM_PARTS) ZK[part].forEach((key, i) => { o[key] = z ? z[part][i] : 1; });
  return o;
}

/** The neutral look (nothing blurred, colours as drawn): what "off" eases to. Keeps a's shape so only the strength fades. */
export function neutralOf(a) {
  return { ...a, blur: 0, depth: 0, sat: 1, con: 1, vig: 0, bokeh: 0 };
}

/** Smoothstep 0..1 (core.mjs easeRamp: the parallax ramp's own ease). */
export const ease = easeRamp;

/** Eased mix of two parameter sets (t 0..1, already eased or not: `ease` is applied here). */
const MIXED = Object.freeze([...NUMERIC, "spot", "fh", ...ZOOM_NUMERIC]);
export function mixParams(a, b, t, out = {}) {
  const e = ease(t);
  for (const k of MIXED) out[k] = a[k] + (b[k] - a[k]) * e;
  return out;
}

/**
 * Where the focus point aims during a hand-over: the old source's target `a` eased into the new one's `b` over t 0..1 (both
 * {x, y, h}; h null = the ground, `ground` its height). The focus point follows with the eased tau, which is ~0 at the start of a
 * hand-over from a source fixed to the screen (Camera): aiming straight at the new target made the focus point jump to the cursor /
 * token in one frame (dev/tiltshift-motion.mjs, 2026-12-04: the band popped ~190 px) and, from a following source to a fixed one, snap
 * the last stretch at the end. Aiming at the eased mix starts and ends the glide at rest.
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

// The height the tilt-shift reads is the depth map SOFTENED over grid squares, never the map itself: the blur size follows the height,
// so thin tall things (a floor plan's walls) cut the sharp window into a ragged edge that crawled with a slow pan (live 2026-12-14,
// "Nowa mapa": the edge 74 px up and down, jumping 67 px between two frames). Large things (a building's roof) keep their height.

/** Cell of the softened height, grid squares. */
export const SOFT_SQUARES = 2;

/**
 * The softened height: depth bytes `q` (w x h) averaged over cells of about `cell` texels, then one 1-2-1 pass each way; read
 * bilinearly it is smooth. The grid covers the same uv square as `q`. Big cells are sampled every few texels (cost, not look).
 * @returns {{data: Uint8Array, w: number, h: number}}
 */
export function softHeight(q, w, h, cell) {
  const c = Math.max(1, Number(cell) || 1), cw = Math.max(1, Math.round(w / c)), ch = Math.max(1, Math.round(h / c));
  const step = Math.max(1, Math.floor(c / 16)), sum = new Float64Array(cw * ch), n = new Uint32Array(cw * ch);
  for (let y = 0; y < h; y += step) {
    const row = Math.min(ch - 1, (y * ch / h) | 0) * cw;
    for (let x = 0; x < w; x += step) {
      const i = row + Math.min(cw - 1, (x * cw / w) | 0);
      sum[i] += q[y * w + x]; n[i]++;
    }
  }
  const mean = sum.map((s, i) => s / Math.max(1, n[i])), across = new Float64Array(cw * ch), data = new Uint8Array(cw * ch);
  const tent = (src, i, k, len, d) => (src[i - (k > 0 ? d : 0)] + 2 * src[i] + src[i + (k < len - 1 ? d : 0)]) / 4;
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) across[y * cw + x] = tent(mean, y * cw + x, x, cw, 1);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) data[y * cw + x] = Math.round(tent(across, y * cw + x, y, ch, cw));
  return { data, w: cw, h: ch };
}

/** `s` (softHeight) at uv, bilinearly between texel centres (as the GPU reads it), 0..255; null outside the map. */
export function softAt(s, u, v) {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return null;
  const x = Math.max(0, Math.min(s.w - 1, u * s.w - 0.5)), y = Math.max(0, Math.min(s.h - 1, v * s.h - 0.5));
  const x0 = x | 0, y0 = y | 0, x1 = Math.min(s.w - 1, x0 + 1), y1 = Math.min(s.h - 1, y0 + 1), fx = x - x0, fy = y - y0;
  const at = (i, j) => s.data[j * s.w + i];
  return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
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
