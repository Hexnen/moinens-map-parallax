// Module worker: depth decoding / preparation, auto-alignment and the depth painting jobs off the page's main thread (depth-io.mjs).
// A worker cannot reach game.modules: main.mjs passes ai-gen's api.imgLib URL as `?img=` (aigen.mjs), imported once here.
import { handle, NO_CANVAS, transferables } from "./depth-io.mjs";
import { useLibs } from "./aigen.mjs";

const imgUrl = new URL(import.meta.url).searchParams.get("img");
const libs = (imgUrl ? import(imgUrl) : Promise.reject(new Error("no ai-gen imgLib url"))).then((img) => useLibs({ img, imgUrl }));
libs.catch(() => { /* answered per job */ });

self.onmessage = async (ev) => {
  const { id, kind, job } = ev.data ?? {};
  try {
    // (no library here: the job runs on the page, which has it - the same answer as a worker without OffscreenCanvas)
    await libs.catch((e) => { throw Object.assign(new Error(`ai-gen imgLib: ${e?.message ?? e}`), { noCanvas: true }); });
    if (!NO_CANVAS.has(kind) && typeof OffscreenCanvas !== "function") throw Object.assign(new Error("no OffscreenCanvas"), { noCanvas: true });
    const r = await handle(kind, job);
    self.postMessage({ id, ok: true, r }, transferables(r));
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message ?? e), status: e?.status ?? 0, noCanvas: !!e?.noCanvas });
  }
};
