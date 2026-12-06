// One container-mode tile filter on a container that is not ours (filter.mjs tileFilterClass, `container = true`): put on in front of
// the container's own filters with a screen-rect filterArea (PIXI then never walks the container's children for bounds), taken off
// with the container's own filters and filterArea given back. Shared by the destruction drape (drape.mjs: moinen-maps' damage, its
// effects and its weather ground) and Splatter's ground blood (splatter.mjs).

/** A slot: the filter (made by its owner), the container it is on now, its filterArea (reused) and the container's own one. */
export const newSlot = (extra = null) => ({ filter: null, on: null, area: new PIXI.Rectangle(), prevArea: null, ...extra });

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
}

/** The slot's filter off its container (the container's other filters and its own filterArea back). */
export function detachSlot(slot) {
  const c = slot.on;
  slot.on = null;
  if (!c || c.destroyed) return;
  if (c.filters?.includes(slot.filter)) { const rest = c.filters.filter((x) => x !== slot.filter); c.filters = rest.length ? rest : null; }
  if (c.filterArea === slot.area) c.filterArea = slot.prevArea;
  slot.prevArea = null;
}
