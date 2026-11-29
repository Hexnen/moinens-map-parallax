// Module worker: depth decoding / preparation, auto-alignment and the depth painting jobs off the page's main thread (depth-io.mjs).
import { handle, NO_CANVAS, transferables } from "./depth-io.mjs";

self.onmessage = async (ev) => {
  const { id, kind, job } = ev.data ?? {};
  try {
    if (!NO_CANVAS.has(kind) && typeof OffscreenCanvas !== "function") throw Object.assign(new Error("no OffscreenCanvas"), { noCanvas: true });
    const r = await handle(kind, job);
    self.postMessage({ id, ok: true, r }, transferables(r));
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message ?? e), status: e?.status ?? 0, noCanvas: !!e?.noCanvas });
  }
};
