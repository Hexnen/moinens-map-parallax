// Cleanup MPX-3 / MPX-6 (2026-12-02): the module's ONE place that builds the vendored moinen-sync library (scripts/shared/sync/,
// written by Data/dev-shared/moinen-sync/sync.mjs, never edited here; design Data/dev-shared/sync-primitives.md) and the thin
// adapters the module uses:
//   S2 role   "sceneWriter" = {sceneGM: the scene this page shows}: the active GM when it views the scene, else the lowest-id GM
//             viewing it; of that GM's pages only its acting page (S1). It alone stores the values a GM finds or measures for
//             everyone (main.mjs writeAuto: the found depth file, the auto-alignment); before this every GM on the scene did.
//   S5 patch  flagPatch(): the module's one way to write its flags on a document (dotted per-key paths diffed against the
//             stored value, a key the new value lacks is deleted, one update carrying this page's tag).
//   S7 lease  the painters' lock of a scene (depth-layer.mjs): {page, user, until, gen, born}, server time, per PAGE.
// Built at init (main.mjs initSync); before that (and in node tests, which only import this file) every helper answers "no".
// ALL PAGES OF A TABLE MUST RUN THE SAME VERSION of this module (the lock's shape changed; the page election talks on the
// carrier module's socket): reload every client after an update.
import { sync } from "../shared/sync/index.mjs";

export const WRITER = "sceneWriter";
let lib = null, ns = null;

/** Build the library's handles for this module (Foundry's init). */
export function initSync(moduleId) {
  ns = moduleId;
  if (lib) return lib;
  if (!globalThis.game?.socket) return null;   // node tests with a fake game: nothing is built, every helper answers "no"
  lib = sync(moduleId);
  if (!lib.role.has(WRITER)) lib.role.define(WRITER, { sceneGM: () => globalThis.canvas?.scene?.id ?? null });
  return lib;
}

/** The library's handles (null before init). */
export const syncLib = () => lib;

/** S2: this page stores the shared per-scene values now (no waiting; false in doubt, e.g. the first 1.5 s of a page). */
export function sceneWriterNow() {
  try { return !!lib && lib.role.isMineNow(WRITER); } catch { return false; }
}
/** S2: the same after the page's settle window. -> Promise<boolean> */
export async function isSceneWriter() {
  try { return !!lib && (await lib.role.isMine(WRITER)); } catch { return false; }
}
/** fn() each time this page BECOMES the scene writer (its own start-up included); fn must be idempotent. -> off() */
export function onSceneWriter(fn) {
  if (!lib) return () => {};
  const d = lib.role.duty(WRITER, { catchUp: async () => { try { await fn(); } catch (e) { console.warn(`${ns} | scene writer catch-up`, e); } } });
  return () => d.stop();
}

/** This page's id (S1), null before init. */
export const pageId = () => lib?.page?.id ?? null;

const getPath = (o, p) => String(p).split(".").reduce((x, k) => (x == null ? undefined : x[k]), o);

/**
 * S5: write this module's flags on `doc` in one update. `entries` = {relPath: next}, relPath relative to flags.<module>
 * ("auto.<map>.align", "edits.<map>"); next undefined = delete. Each entry is diffed against the stored value: only changed
 * keys go out, keys the new value lacks are deleted (the stored value becomes exactly `next`). Resolves null when nothing changed.
 */
export function flagPatch(doc, entries) {
  if (!lib || !ns) return Promise.reject(new Error("moinen-sync not built (before init)"));
  const src = doc?._source ?? doc;
  const changes = {};
  for (const [rel, next] of Object.entries(entries ?? {})) {
    const prefix = `flags.${ns}.${rel}`;
    Object.assign(changes, lib.docWrite.diff(prefix, getPath(src, prefix), next));
  }
  if (!Object.keys(changes).length) return Promise.resolve(null);
  return doc.update(changes, lib.docWrite.options());
}

/** S7: the lease at `path` (relative to flags.<module>) of `doc`, one handle per document and path on this page. */
const leases = new Map();
export function leaseOf(doc, rel, opts) {
  if (!lib || !doc) return null;
  const key = `${doc.uuid ?? doc.id}|${rel}`;
  let l = leases.get(key);
  if (!l) { l = lib.lease(doc, `flags.${ns}.${rel}`, opts); leases.set(key, l); }
  return l;
}
