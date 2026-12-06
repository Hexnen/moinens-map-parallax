// moinen-maps' map elements x this module, the PURE part (no Foundry, no PIXI; node checks: dev/test-maps.mjs). The Foundry part,
// the reasons and the per-element decisions: maps.mjs, dev/maps-elements.md.

/** The contract version of moinen-maps' api.parallaxLink this module reads. */
export const LINK_VERSION = 1;

/** Is `l` a parallaxLink this module can read? */
export const linkUsable = (l) => !!l && l.v === LINK_VERSION && ["rev", "drapes", "stands", "follows"].every((k) => typeof l[k] === "function");

/**
 * The blend factors (WebGL constant names, [srcRGB, dstRGB, srcA, dstA] or [src, dst]) a drape swaps in for its children's blend
 * modes WHILE its container renders into the drape filter (filter-slot.mjs swap), by the entry's `blend`:
 *  - "add": a container with additive children (glows, beams, bokeh). Inside the filter's texture (transparent at first) an ADD
 *    child adds its light but keeps the alpha below it (srcA ZERO, dstA ONE), so the filter, laying the texture "over" the frame
 *    (premultiplied, linear: filter.mjs uLinear keeps a pixel of light with alpha 0), gives frame x (1 - a) + colour + light: exactly
 *    the flat picture (the NORMAL children over the frame, the light added). Without the swap the light's alpha darkened the map.
 *  - "multiply": a container of MULTIPLY children only (the fire's bed: rgb = factor). Inside the texture they are drawn NORMAL
 *    (premultiplied factor and coverage), and the filter lays the texture with MULTIPLY (OUT_MULTIPLY): frame x factor + frame x
 *    (1 - a), the flat multiply exactly (where two of them overlap, the upper wins instead of both multiplying).
 * A MULTIPLY child inside an "add" / plain drape stays MULTIPLY: it multiplies what its own container drew under it, not the map,
 * and over nothing it writes opaque black (rgb 0, alpha 1). So moinen-maps keeps MULTIPLY layers in "multiply" drapes of their own
 * (the fire's bed; the zones' ink / brush washes, zones/themes.mjs washSplit; dev/maps-elements.md §2.1).
 */
export const SWAPS = Object.freeze({
  add: Object.freeze({ ADD: ["ONE", "ONE", "ZERO", "ONE"], ADD_NPM: ["SRC_ALPHA", "ONE", "ZERO", "ONE"] }),
  multiply: Object.freeze({ MULTIPLY: ["ONE", "ONE_MINUS_SRC_ALPHA"] })
});
/** The blend the "multiply" drape's filter lays its texture with (registered as its own blend mode: the swap above replaces MULTIPLY). */
export const OUT_MULTIPLY = Object.freeze(["DST_COLOR", "ONE_MINUS_SRC_ALPHA"]);

/**
 * How a drape is drawn, by the link entry's `blend` and `glow`: swap (a SWAPS key or null), linear (the filter's linear mode: light
 * with alpha 0 kept), lit (the cursor light shades it like the map: not a multiply factor, which the light would brighten, nor
 * something that glows by itself - flames, lit windows - which it would darken outside its circle), out ("multiply" or null: the
 * filter lays its result "over").
 */
export function drapeLook(blend, glow = false) {
  if (blend === "multiply") return { swap: "multiply", linear: false, lit: false, out: "multiply" };
  if (blend === "add") return { swap: "add", linear: true, lit: !glow, out: null };
  return { swap: null, linear: false, lit: !glow, out: null };
}

/** The common part of two scene px rects ({x, y, w, h}), or null when they do not meet. */
export function clipRect(a, b) {
  if (!a || !b) return null;
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** A finite scene px rect, or null. */
export function cleanRect(r) {
  if (!r) return null;
  const x = Number(r.x), y = Number(r.y), w = Number(r.w ?? r.width), h = Number(r.h ?? r.height);
  return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** A key of a stand's ground point and the depth under it (its height is read again only when it changes). */
export const pointKey = (x, y, rev) => `${Math.round(x * 4)},${Math.round(y * 4)},${rev}`;
