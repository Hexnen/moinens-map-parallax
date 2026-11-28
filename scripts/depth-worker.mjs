// Module worker: depth decoding / preparation and auto-alignment off the page's main thread (depth-io.mjs).
import { loadDepth, alignDepth } from "./depth-io.mjs";

self.onmessage = async (ev) => {
  const { id, kind, job } = ev.data ?? {};
  try {
    if (typeof OffscreenCanvas !== "function") throw Object.assign(new Error("no OffscreenCanvas"), { noCanvas: true });
    const r = kind === "align" ? await alignDepth(job) : await loadDepth(job);
    self.postMessage({ id, ok: true, r }, [r.q?.buffer, r.g?.buffer, r.blocks?.m?.buffer].filter(Boolean));
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message ?? e), status: e?.status ?? 0, noCanvas: !!e?.noCanvas });
  }
};
