// Decoding and preparing depth maps, shared by the worker (depth-worker.mjs) and the page fallback (no OffscreenCanvas in a
// worker): fetch -> createImageBitmap (the browser's decoder, off the JS heap) -> drawn ALIGNED and resized onto a canvas ->
// heights -> depth-prep. And the auto-alignment job (both images decoded small).
import { drawTransform } from "./core.mjs";
import { heightsFromRgba, prepareHeights } from "./depth-prep.mjs";
import { findAlignment } from "./align.mjs";
import { slopeMap } from "./light.mjs";
import { blockMax } from "./tiles.mjs";
import { holeDiff, patchJob, patchRegion, writeRect } from "./drape-core.mjs";

const makeCanvas = (w, h) => (typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w, h)
  : Object.assign(document.createElement("canvas"), { width: w, height: h }));

async function bitmapOf(url) {
  const res = await fetch(url);
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  const blob = await res.blob();
  return createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}

function pixelsOf(bmp, w, h, transform = null) {
  const c = makeCanvas(w, h), ctx = c.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  if (transform) ctx.setTransform(...transform);
  ctx.drawImage(bmp, 0, 0, transform ? bmp.width : w, transform ? bmp.height : h);
  return ctx.getImageData(0, 0, w, h).data;
}

/**
 * The depth texture data of one map. job = {url, mapW, mapH, w, h, align, ground, clean, light}. With `light` also the slope
 * map of the cursor light (RG bytes, light.mjs slopeMap) as `g`.
 * @returns {{q: Uint8Array, g?: Uint8Array, blocks: {m, mw, mh}, w, h, ground, groundAuto, hMin, hMax, srcW, srcH, ms, slopeMs?}}
 */
export async function loadDepth(job) {
  const t0 = performance.now();
  const bmp = await bitmapOf(job.url);
  try {
    const tr = drawTransform(job.mapW, job.mapH, bmp.width, bmp.height, job.w, job.h, job.align);
    const rgba = pixelsOf(bmp, job.w, job.h, tr);
    const D = heightsFromRgba(rgba, job.w, job.h);
    const { S, ...r } = prepareHeights(D, job.w, job.h, { ground: job.ground, clean: job.clean, keep: !!job.light });
    if (job.light) { const ts = performance.now(); r.g = slopeMap(S, job.w, job.h); r.slopeMs = performance.now() - ts; }
    // moinen-maps craters already on screen (drape-core.mjs): flattened before anything is uploaded; the untouched bytes come back
    // too (a hole that goes away later is restored from them)
    if (job.holes) Object.assign(r, flattenAll(r, job));
    // tiles: the coarse max grid for the flat-floor test (tiles.mjs flatUnder; 1/64 of the depth, one pass)
    r.blocks = blockMax(r.q, job.w, job.h);
    return { ...r, w: job.w, h: job.h, srcW: bmp.width, srcH: bmp.height, ms: performance.now() - t0 };
  } finally { bmp.close?.(); }
}

/** The holes of `job.holes` ({cells, mw, mh, geo, map, sigma}) flattened in place in r.q / r.g. @returns {{pristine?, holeMs?}} */
function flattenAll(r, job) {
  const H = job.holes, change = holeDiff(null, H.cells, H.mw);
  if (!change) return {};
  const t0 = performance.now(), groundQ = Math.round(r.ground * 255);
  const pristine = { q: r.q.slice(), g: r.g ? r.g.slice() : null };
  const P = patchJob({ q: pristine.q, g: pristine.g, tw: job.w, th: job.h, cells: H.cells, mw: H.mw, mh: H.mh, geo: H.geo, map: H.map, change, groundQ, sigma: H.sigma });
  const out = patchRegion(P.job);
  writeRect(r.q, job.w, P.write, out.q);
  if (out.g) writeRect(r.g, job.w, P.write, out.g, 2);
  return { pristine, holeMs: performance.now() - t0, holeTexels: out.holes };
}

/** One patch (drape-core.mjs patchRegion) off the page. */
export const patchDepth = (job) => patchRegion(job);

const grey = (rgba) => {
  const o = new Float32Array(rgba.length / 4);
  for (let i = 0, j = 0; i < o.length; i++, j += 4) o[i] = (rgba[j] * 0.299 + rgba[j + 1] * 0.587 + rgba[j + 2] * 0.114) / 255;
  return o;
};

/**
 * Auto-alignment. job = {mapUrl, depthUrl, side}. Both images decoded at most `side` px on the longer side (1024: the finest
 * stage); the result's tx / ty are converted to px of the map's real size.
 * @returns {{sx, sy, tx, ty, score, base, ms}}
 */
export async function alignDepth(job) {
  const t0 = performance.now(), side = job.side ?? 1024;
  const [mb, db] = await Promise.all([bitmapOf(job.mapUrl), bitmapOf(job.depthUrl)]);
  try {
    const fit = (w, h, s) => { const f = Math.min(1, s / Math.max(w, h)); return [Math.max(1, Math.round(w * f)), Math.max(1, Math.round(h * f))]; };
    const [cw, ch] = fit(mb.width, mb.height, side), [dw, dh] = fit(db.width, db.height, side * 1.25);
    const col = grey(pixelsOf(mb, cw, ch)), dep = heightsFromRgba(pixelsOf(db, dw, dh), dw, dh);
    const a = findAlignment(col, cw, ch, dep, dw, dh);
    const k = mb.width / cw;
    return { sx: a.sx, sy: a.sy, tx: a.tx * k, ty: a.ty * k, score: a.score, base: a.base, mapW: mb.width, mapH: mb.height, ms: performance.now() - t0 };
  } finally { mb.close?.(); db.close?.(); }
}
