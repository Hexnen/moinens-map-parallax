// C6 (2026-11-30), seam for moinen-sync S9 `settings`: the module's ONE way to read a setting without throwing (before
// registration, before init, in node tests). Same behaviour as the try/catch getters it replaced (main.mjs `get`,
// depth-layer `read`, filter.mjs edge switch); at the migration stage the moinen-sync `settings` primitive replaces this file.
// The namespace is passed in (depth-layer and filter get the module id from their caller).

/** A fallback no setting can hold: `settingGet(k, UNSET, ns) === UNSET` means "could not be read" (keep a default). */
export const UNSET = Symbol("setting unset");

/** game.settings.get(ns, key), or `fallback` when that throws. The stored value is returned as is (also null). */
export function settingGet(key, fallback, ns) {
  try { return game.settings.get(ns, key); } catch { return fallback; }
}
