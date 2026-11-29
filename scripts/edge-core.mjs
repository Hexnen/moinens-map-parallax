// Steep depth edges (prototype, dev/edge-quality.md), pure parts (no PIXI, no Foundry; Node tests dev/test-edge.mjs): the client
// settings and a JS twin of the shader's edge step (filter.mjs lean()).
//
// The problem: where the lean ray hits the side of a tall thing (a building wall, a container, a crater wall), every pixel of
// the side reads the same few texels at the depth edge, so the side shows one edge pixel stretched into a long streak.
// The edge step finds such pixels (the surface they show lies well below the top of the edge just ahead on the ray) and reads
// the colour elsewhere:
//   - "walls": the roof is folded down over the edge (the texel as far behind the edge as the pixel lies below the top), darker
//     towards the foot: a wall with the roof's own colour and texture, never one stretched pixel;
//   - "ground": the ground in front of the foot is mirrored across it (the texel as far in front of the foot as the pixel lies
//     above it), a little darker towards the roof: the revealed strip filled with the neighbouring ground.
// Everything is in screen px along the unit lean direction u = L / |L|; the solid side of an edge the ray meets is always +u (the
// ray moves +u as it goes down).

export const EDGE_MODES = Object.freeze(["off", "walls", "ground"]);
export const EDGE_DEFAULT = "off";
export const EDGE_STRENGTH_DEFAULT = 1;
export const EDGE_STRENGTH_RANGE = Object.freeze([0, 1, 0.05]);
/** Depth texels between the hit and the two probe taps (top ahead, foot behind). */
export const PROBE_TEXELS = 2;
/** A pixel counts as wall from this many screen px below the edge's top (smoothstep from A to B). */
export const WALL_PX = Object.freeze([0.5, 2.0]);
/** ...and where the height across the probes changes faster than this many screen px per screen px (smoothstep). */
export const STRETCH = Object.freeze([0.5, 1.5]);
/** Wall tone: just under the roof edge, at the foot. Ground fill: darkening right under the roof edge. */
export const WALL_TOP = 0.8, WALL_FOOT = 0.5, GROUND_SHADE = 0.3;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** The shader's mode number: 0 off, 1 walls, 2 ground. Junk = off. */
export const edgeModeIndex = (m) => Math.max(0, EDGE_MODES.indexOf(m));

/**
 * The edge step at one pixel (twin of filter.mjs lean()). `hit`: the height the march found (after bisection), `hitTop`: the
 * height read at the linear step that hit, `ahead` / `behind`: the heights PROBE_TEXELS ahead (+u) / behind (-u) of the hit's
 * flat position, `m`: |L| (screen px per height unit), `kpx`: PROBE_TEXELS in screen px, `mode`: 1 walls / 2 ground.
 * @returns {{w: number, off: number, tone: number}} w = wall weight 0..1; off = the extra shift along u (screen px) of the
 *   colour read; tone = the colour factor
 */
export function edgeStep({ hit, hitTop, ahead, behind, m, kpx, mode }) {
  const top = Math.max(hitTop, ahead), foot = Math.min(hit, behind);
  const below = (top - hit) * m, span = (top - foot) * m;
  const w = mode > 0 ? smooth(WALL_PX[0], WALL_PX[1], below) * smooth(STRETCH[0], STRETCH[1], span / (2 * kpx)) : 0;
  if (w <= 0) return { w: 0, off: 0, tone: 1 };
  const f = clamp((top - hit) / Math.max(top - foot, 1e-4), 0, 1);   // 0 at the top, 1 at the foot
  if (mode === 1) return { w, off: below, tone: WALL_TOP + (WALL_FOOT - WALL_TOP) * f };
  return { w, off: -(hit - foot) * m, tone: 1 - GROUND_SHADE * (1 - f) };
}
