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

const madeDirs = new Set();
/**
 * Upload PNG bytes to Data `path` (its folders `dirs` made first, once per page; no notification). Shared by the edit layer's
 * saves (depth-paint.mjs) and the carried edit layer (map-depth.mjs). Throws when the server refuses.
 */
export async function uploadPng(path, png, dirs = []) {
  const fp = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker?.implementation ?? globalThis.FilePicker;
  for (const d of dirs) {
    if (madeDirs.has(d)) continue;
    try { await fp.createDirectory("data", d); } catch { /* exists */ }
    madeDirs.add(d);
  }
  const cut = path.lastIndexOf("/");
  const res = await fp.upload("data", path.slice(0, cut), new File([png], path.slice(cut + 1), { type: "image/png" }), {}, { notify: false, skipOptimize: true });
  if (!res || res.status === "error" || !res.path) throw new Error(res?.message ?? "upload failed");
}
