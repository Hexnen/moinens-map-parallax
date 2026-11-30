// Small shared helpers of the module (cleanup MPX-7, 2026-11-30): the HTML escape and the per-section text lookups
// that depth-bar, depth-layer, scene-config and token-config used to define locally (same code as before).
// `game` is read only when a lookup is called, so this file loads in node tests.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Escape text for HTML (text and attribute values). */
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

const key = (section, k) => `MMPX.${section}.${k}`;
/** (k) => localized `MMPX.<section>.<k>`. */
export const textOf = (section) => (k) => game.i18n.localize(key(section, k));
/** (k, data) => formatted with data, else localized `MMPX.<section>.<k>`. */
export const textOrFormatOf = (section) => (k, d) => (d ? game.i18n.format(key(section, k), d) : game.i18n.localize(key(section, k)));
/** (k) => localized `MMPX.<section>.<k>`, HTML-escaped. */
export const escTextOf = (section) => (k) => esc(game.i18n.localize(key(section, k)));
