// Steep depth edges (dev/edge-quality.md), pure parts (no PIXI, no Foundry; Node tests dev/test-edge.mjs): the client switch,
// the shader's mode numbers and a JS twin of the shader's edge step (filter.mjs lean()).
//
// The problem: where the lean ray hits the side of a tall thing (a building wall, a container, a crater wall), every pixel of
// the side reads the same few texels at the depth edge, so the side shows one edge pixel stretched into a long streak.
// The edge step finds such pixels (the surface they show lies well below the top of the edge just ahead on the ray) and reads
// the colour elsewhere. One automatic look (owner 2026-11-29: nothing to choose, on by default):
//   - the map and plain tiles ("auto"): a WALL - the roof folded down over the edge (the texel as far behind the edge as the
//     pixel lies below the top), darker towards the foot: the roof's own colour and texture, never one stretched pixel.
//     Where the picture shows no edge at all where the depth has one (AI depth off the picture: a light patch on the floor, a
//     doorway) the wall would paint a dark block into a plain floor; there the revealed strip is filled with the GROUND instead
//     (see pictureAgrees);
//   - moinen-maps' destruction layers (the tile program in container mode): always the GROUND - the ground in front of the
//     foot mirrored across it (the texel as far in front of the foot as the pixel lies above it), a little darker towards the
//     roof: rubble on a crater rim or a flattened roof never streaks down the side.
// Everything is in screen px along the unit lean direction u = L / |L|; the solid side of an edge the ray meets is always +u (the
// ray moves +u as it goes down).

/** The client switch (a safety off; on by default). The prototype's two settings it replaces (removed on load). */
export const EDGES_KEY = "edges";
export const EDGES_DEFAULT = true;
export const OLD_EDGE_KEYS = Object.freeze(["edgeMode", "edgeStrength"]);
/** The shader's uEdge: 0 stretched (off), 1 auto (wall unless the picture disagrees), 2 ground. */
export const EDGE_OFF = 0, EDGE_AUTO = 1, EDGE_GROUND = 2;
/** The mode a filter runs: the switch, and whether it carries a destruction container (moinen-maps' damage / effects layer). */
export const edgeModeFor = (on, container = false) => (on === false ? EDGE_OFF : container ? EDGE_GROUND : EDGE_AUTO);

/** Depth texels between the hit and the two probe taps (top ahead, foot behind). */
export const PROBE_TEXELS = 2;
/** A pixel counts as wall from this many screen px below the edge's top (smoothstep from A to B). */
export const WALL_PX = Object.freeze([0.5, 2.0]);
/** ...and where the height across the probes changes faster than this many screen px per screen px (smoothstep). */
export const STRETCH = Object.freeze([0.5, 1.5]);
/** Wall tone: just under the roof edge, at the foot. Ground fill: darkening right under the roof edge. */
export const WALL_TOP = 0.8, WALL_FOOT = 0.5, GROUND_SHADE = 0.3;
/** The picture test: the ground taps (depth texels in front of the hit), ... */
export const GROUND_TAPS = Object.freeze([4, 8]);
/** ...the stretched rim counts as "the ground's colour" below this RGB distance to both taps (smoothstep from B down to A), ... */
export const SAME_AS_GROUND = Object.freeze([0.05, 0.12]);
/** ...and the wall counts as "a block" when its colour is this far from the rim (smoothstep from A to B). */
export const WALL_CONTRAST = Object.freeze([0.15, 0.3]);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/**
 * The edge step's geometry at one pixel (twin of filter.mjs lean()). `hit`: the height the march found (after bisection),
 * `hitTop`: the height read at the linear step that hit, `ahead` / `behind`: the heights PROBE_TEXELS ahead (+u) / behind (-u)
 * of the hit's flat position, `m`: |L| (screen px per height unit), `kpx`: PROBE_TEXELS in screen px.
 * @returns {{w: number, f: number, wallOff: number, wallTone: number, groundOff: number, groundTone: number}} w = edge weight
 *   0..1 (0: the pixel stays as stretched), f = 0 at the top .. 1 at the foot; the extra shift along u (screen px) of the wall /
 *   ground colour read and its colour factor
 */
export function edgeStep({ hit, hitTop, ahead, behind, m, kpx }) {
  const top = Math.max(hitTop, ahead), foot = Math.min(hit, behind);
  const below = (top - hit) * m, span = (top - foot) * m;
  const w = smooth(WALL_PX[0], WALL_PX[1], below) * smooth(STRETCH[0], STRETCH[1], span / (2 * kpx));
  const f = clamp((top - hit) / Math.max(top - foot, 1e-4), 0, 1);
  return { w, f, wallOff: below, wallTone: WALL_TOP + (WALL_FOOT - WALL_TOP) * f, groundOff: -(hit - foot) * m, groundTone: 1 - GROUND_SHADE * (1 - f) };
}

/**
 * Does the picture agree with the depth here (twin of the shader's test)? `rim`: the stretched colour (the edge texel the plain
 * parallax would show), `g1` / `g2`: the ground at GROUND_TAPS in front of the hit, `wall`: the wall colour (folded and toned);
 * RGB 0..1. @returns {number} 1 = wall, 0 = ground: ground only where the rim has the ground's colour (no edge in the picture)
 * AND the wall would stand out from it (a dark block on a plain floor); a wall that looks like the rim anyway stays a wall.
 */
export function pictureAgrees({ rim, g1, g2, wall }) {
  const same = 1 - smooth(SAME_AS_GROUND[0], SAME_AS_GROUND[1], Math.max(dist(rim, g1), dist(rim, g2)));
  return 1 - same * smooth(WALL_CONTRAST[0], WALL_CONTRAST[1], dist(rim, wall));
}
