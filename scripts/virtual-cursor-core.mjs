// The virtual cursor, pure parts (no PIXI, no Foundry; Node tests dev/test-virtual-cursor.mjs).
//
// A client driven by software (moinens-obs-director's Kamera: a player browser nobody moves the mouse in) gives this module the
// SUBJECT of its current shot (api.subject(fn): scene px). From it a "hand" is made: a pointer in screen px that moves the way a
// person's hand would - when the subject changes it travels there on an eased path (smoothstep over HAND_MS, from where it is), then
// stays on the subject with a short lag (HAND_TAU) while the subject walks. Everything here that reacts to a pointer takes the hand
// instead (the cursor light and its surface texture, the tilt-shift's Mouse source band, the Token source's spot). Nothing is drawn and
// Foundry's own pointer (canvas.mousePosition, the cursor shown to other users) is never touched.
//
// The hand belongs to the map, not to the screen: when the camera moves, the hand moves with the map (carry), so a pan or a zoom
// never leaves it behind the subject. A camera CUT (the view jumps more than CUT_SHARE of the screen height in one frame) is not
// carried: the hand keeps its place on the screen and travels to the subject from there.
import { ease, handoverTarget, TRANS_MS } from "./tiltshift-core.mjs";
import { applyMat, screenToUv } from "./tiles.mjs";

/** ms of the hand's travel to a new subject (the same as the tilt-shift's hand-over: one rhythm). */
export const HAND_MS = TRANS_MS;
/** Seconds of the hand's lag behind a moving subject. */
export const HAND_TAU = 0.18;
/** A camera jump larger than this share of the screen height in one frame is a cut (not carried). */
export const CUT_SHARE = 0.35;
/** The hand stays this share of the screen height inside the screen's edge (a subject outside: the hand waits at the edge). */
export const EDGE_SHARE = 0.08;

/** Screen px of scene point (x, y) under the stage transform m {a, b, c, d, tx, ty} (tiles.mjs applyMat). */
export const apply = applyMat;
/** The inverse of m (tiles.mjs screenToUv over a 1 x 1 "texture"), or null. */
export const invert = (m) => screenToUv(m, 1, 1);
/** Scene point of screen px (x, y) under m (null when m cannot be inverted). */
export function unapply(m, x, y) { const i = invert(m); return i ? applyMat(i, x, y) : null; }
/** p x q (q first, then p), into `out`. */
export function mulMat(p, q, out = {}) {
  const a = p.a * q.a + p.c * q.b, b = p.b * q.a + p.d * q.b, c = p.a * q.c + p.c * q.d, d = p.b * q.c + p.d * q.d;
  const tx = p.a * q.tx + p.c * q.ty + p.tx, ty = p.b * q.tx + p.d * q.ty + p.ty;
  out.a = a; out.b = b; out.c = c; out.d = d; out.tx = tx; out.ty = ty;
  return out;
}
/**
 * The canvas stage's transform as it is NOW ({position, pivot, scale}; no rotation, no parent): in the renderer's "prerender" PIXI has
 * not updated the world transforms for this frame yet.
 */
export function stageMatrix(st, out = {}) {
  const sx = st.scale.x, sy = st.scale.y;
  out.a = sx; out.b = 0; out.c = 0; out.d = sy; out.tx = st.position.x - st.pivot.x * sx; out.ty = st.position.y - st.pivot.y * sy;
  return out;
}
export const copyM = (m, out = {}) => { out.a = m.a; out.b = m.b; out.c = m.c; out.d = m.d; out.tx = m.tx; out.ty = m.ty; return out; };
const ID = Object.freeze({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });
/**
 * The world transform `obj` (a descendant of `stage`) will have THIS frame, read in "prerender" (or any time): the stage's transform
 * now (stageMatrix) x the local transforms from the stage down to `obj` (each made current). Its worldTransform there still holds
 * the last frame's camera, and the stage's own worldTransform does NOT tell which camera that was: Foundry's canvas.pan has already
 * brought the stage's (only the stage's) up to date by then. A child's worldTransform taken "under the stage's worldTransform" was
 * therefore always the last frame's: the depth under the tilt-shift and the parallax's screen -> map uv (main.mjs bgMapping) trailed
 * the camera by a frame (live 2026-12-06, every frame of a pan or a zoom). `obj` not under `stage`: its worldTransform as it is.
 */
export function cameraNow(obj, stage, out = {}) {
  let m = copyM(ID, out), o = obj;
  for (; o && o !== stage; o = o.parent) {
    const t = o.transform;
    if (!t) return copyM(obj.worldTransform, out);
    t.updateLocalTransform?.();
    mulMat(t.localTransform, m, m);
  }
  if (!o) return copyM(obj.worldTransform, out);
  return mulMat(stageMatrix(stage, CAM), m, out);
}
const CAM = {};

/**
 * A screen point p carried with the camera from transform `prev` to `now` by weight k (1: it stays on its map point, 0: on its screen
 * point; `ky` the same for y when it differs). A jump larger than `cutPx` (a cut) is not carried. Returns p moved in place.
 */
export function carry(p, prev, now, k = 1, cutPx = Infinity, ky = k) {
  if (!p || !prev || !now || !(k > 0 || ky > 0)) return p;
  const s = unapply(prev, p.x, p.y);
  if (!s) return p;
  const q = apply(now, s.x, s.y);
  if (Math.hypot(q.x - p.x, q.y - p.y) > cutPx) return p;
  p.x += (q.x - p.x) * k; p.y += (q.y - p.y) * ky;
  return p;
}

/** p clamped into the screen W x H inset by `m` px. */
export function clampToScreen(p, W, H, m) {
  const mx = Math.min(m, W / 2), my = Math.min(m, H / 2);
  p.x = Math.min(W - mx, Math.max(mx, p.x)); p.y = Math.min(H - my, Math.max(my, p.y));
  return p;
}

/**
 * A subject as the provider gives it -> { key, x, y, w, h, tokens } (scene px; w, h the size of what is framed, 0 for a point), or
 * null when it is not usable.
 */
export function cleanSubject(s) {
  if (!s || typeof s !== "object" || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return null;
  const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  return { key: String(s.key ?? `${Math.round(s.x)},${Math.round(s.y)}`), x: s.x, y: s.y, w: n(s.w), h: n(s.h),
    tokens: Array.isArray(s.tokens) ? s.tokens.filter((id) => typeof id === "string") : [] };
}

export const newHand = () => ({ p: null, key: null, from: null, t0: 0, prevM: null, lastT: 0, w: 0, h: 0, hgt: null, out: null });

/**
 * One frame of the hand. s: newHand() state (changed in place). In: now (ms), m (the stage transform now), W, H (screen px), subj:
 * cleanSubject() or null (none: the screen centre), hgt: the subject's height (depth units, null = the ground), ground.
 * Returns s.out = { x, y (screen px), kx, ky (1: carried with the map on that axis), w, h (scene px of the framed size, eased across a change), hgt (eased), key }.
 */
export function stepHand(s, { now, m, W, H, subj = null, hgt = null, ground = 0 }) {
  const dt = s.lastT ? Math.min(0.25, Math.max(0, (now - s.lastT) / 1000)) : 0;
  s.lastT = now;
  const tg = subj ? apply(m, subj.x, subj.y) : { x: W / 2, y: H / 2 }, sx = tg.x, sy = tg.y;
  clampToScreen(tg, W, H, EDGE_SHARE * H);
  // the camera moved since the last frame: the hand moves with the map (not across a cut; not while it waits at the screen's edge
  // for a subject outside, nor on the screen centre: those belong to the screen)
  // (per axis: a subject beyond the right edge still moves the hand up and down with the map)
  const onMap = s.key !== "centre";
  const kx = onMap && sx === tg.x ? 1 : 0, ky = onMap && sy === tg.y ? 1 : 0;
  if (s.p && s.prevM) carry(s.p, s.prevM, m, kx, CUT_SHARE * H, ky);
  s.prevM = copyM(m, s.prevM ?? {});
  const key = subj ? subj.key : "centre", w = subj ? subj.w : 0, h = subj ? subj.h : 0;
  if (!s.p) { s.p = { x: tg.x, y: tg.y }; s.key = key; s.w = w; s.h = h; s.hgt = hgt; }
  // a new subject: the hand travels from where it is now (its map point: the camera may pan under the travel)
  if (key !== s.key) {
    const at = unapply(m, s.p.x, s.p.y);
    s.from = at ? { x: at.x, y: at.y, h: s.hgt, w: s.w, sh: s.h } : null;
    s.t0 = now; s.key = key;
  }
  let aim = tg, k = 1;
  if (s.from) {
    k = Math.min(1, Math.max(0, (now - s.t0) / HAND_MS));
    if (k >= 1) s.from = null;
    else aim = handoverTarget({ ...apply(m, s.from.x, s.from.y), h: s.from.h }, { x: tg.x, y: tg.y, h: hgt }, k, ground);
  }
  const e = ease(k);
  s.w = s.from ? s.from.w + (w - s.from.w) * e : w;
  s.h = s.from ? s.from.sh + (h - s.from.sh) * e : h;
  s.hgt = s.from ? aim.h : hgt;
  // the hand's own lag (a person's hand, not a robot): an exponential follow of the aim
  const f = dt > 0 ? 1 - Math.exp(-dt / HAND_TAU) : 0;
  s.p.x += (aim.x - s.p.x) * f; s.p.y += (aim.y - s.p.y) * f;
  const o = s.out ??= {};
  o.x = s.p.x; o.y = s.p.y; o.kx = kx; o.ky = ky; o.w = s.w; o.h = s.h; o.hgt = s.hgt; o.key = s.key;
  return o;
}
