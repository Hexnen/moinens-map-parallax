// One container-mode tile filter on a container that is not ours (filter.mjs tileFilterClass, `container = true`): put on in front of
// the container's own filters with a screen-rect filterArea (PIXI then never walks the container's children for bounds), taken off
// with the container's own filters and filterArea given back. Shared by the destruction drape (drape.mjs: moinen-maps' damage, its
// effects and its weather ground), Splatter's ground blood (splatter.mjs) and moinen-maps' other map elements (maps.mjs).
//
// Blend swap (maps.mjs, maps-core.mjs SWAPS): a slot with `swap` = [[blend mode index, factors], ...] has those blend modes' factors
// replaced while its container renders into the filter (the renderer's blend table, put back right after; the batch is flushed on
// both sides, the state's cached mode forgotten so the next draw sets its factors again). The container's `render` is wrapped once
// (inert without a swap or a filter); the filter's own output blend must not be one of the swapped modes.

const WRAPPED = Symbol.for("moinens-map-parallax.swapWrapped");
const SWAP = Symbol.for("moinens-map-parallax.blendSwap");

/** A slot: the filter (made by its owner), the container it is on now, its filterArea (reused) and the container's own one. */
export const newSlot = (extra = null) => ({ filter: null, on: null, area: new PIXI.Rectangle(), prevArea: null, swap: null, ...extra });

/** Filter `f` on container `cont` over screen rect `rect` ({x, y, w, h}); moves the slot off another container first. */
export function attachSlot(slot, f, cont, rect) {
  if (slot.on && slot.on !== cont) detachSlot(slot);
  if (slot.on !== cont || !cont.filters?.includes(f)) {
    if (slot.on !== cont) slot.prevArea = cont.filterArea ?? null;
    slot.on = cont;
    cont.filters = [f, ...(cont.filters ?? []).filter((x) => x !== f)];
  }
  slot.area.x = rect.x; slot.area.y = rect.y; slot.area.width = rect.w; slot.area.height = rect.h;
  cont.filterArea = slot.area;
  if (slot.swap?.length) { wrapRender(cont); cont[SWAP] = slot.swap; }
}

/** The slot's filter off its container (the container's other filters and its own filterArea back). */
export function detachSlot(slot) {
  const c = slot.on;
  slot.on = null;
  if (!c || c.destroyed) return;
  if (c[SWAP]) c[SWAP] = null;
  if (c.filters?.includes(slot.filter)) { const rest = c.filters.filter((x) => x !== slot.filter); c.filters = rest.length ? rest : null; }
  if (c.filterArea === slot.area) c.filterArea = slot.prevArea;
  slot.prevArea = null;
}

/** `cont.render` with the blend swap of its slot (once per container; whatever render it had, its own or its class's, still runs). */
function wrapRender(cont) {
  if (cont[WRAPPED]) return;
  cont[WRAPPED] = true;
  const r0 = cont.render;
  cont.render = function (renderer) {
    const sw = this[SWAP];
    if (!sw || !this.filters?.length || !this.visible || !this.renderable) return r0.call(this, renderer);
    return swapped(renderer, sw, () => r0.call(this, renderer));
  };
}

/** Run `draw` with the blend factors of `sw` ([[index, factors]]) in the renderer's blend table. */
export function swapped(renderer, sw, draw) {
  const st = renderer.state, modes = st.blendModes, keep = new Array(sw.length);
  renderer.batch.flush();
  for (let i = 0; i < sw.length; i++) { keep[i] = modes[sw[i][0]]; modes[sw[i][0]] = sw[i][1]; }
  st.blendMode = -1;
  try { return draw(); } finally {
    renderer.batch.flush();
    for (let i = 0; i < sw.length; i++) modes[sw[i][0]] = keep[i];
    st.blendMode = -1;
  }
}
