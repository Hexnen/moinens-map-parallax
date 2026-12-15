// Decoding and preparing depth maps, shared by the worker (depth-worker.mjs) and the page fallback (no OffscreenCanvas in a
// worker): fetch -> createImageBitmap (the browser's decoder, off the JS heap) -> drawn ALIGNED and resized onto a canvas ->
// heights -> depth-prep. And the auto-alignment job (both images decoded small).
//
// Depth painting (dev/depth-paint.md §3, §5; phase 2): the load job puts the scene's saved edit layer (a PNG, depth-edit-core)
// on top of the generated depth, and the worker KEEPS the generated heights G (16 bit) and the edit layer of the last load (one
// slot, `cache`): a GM's paint session starts from them ("paintPrep"), a save encodes the layer here ("encodeEdits"), and a
// new save seen by another client is patched in place ("reedit": only the changed tiles, no reload, no fade).
// Phase 3: a saved version read back for "restore" ("readEdits"), the bake (B as a 16-bit PNG, "encodePng16"; a baked depth is
// read in its 16 bits) and the "clean-up" preview (what the clean-up changed, "cleanDiff"). The PNG code (decoder, writer, the
// 12-bit rounding of D270 = ai-gen D230) is ai-gen's, through api.imgLib (aigen.mjs; the worker gets it from depth-worker.mjs).
import { drawTransform } from "./core.mjs";
import { heightsFromRgba, prepareHeights, wantsLevel } from "./depth-prep.mjs";
import { findAlignment } from "./align.mjs";
import { slopeMap, slopeSigma, blur3, slopeFloats, encodeSlopes, normalsRead, bakedNormals, detailBump, detailGrad } from "./light.mjs";
import { blockMax } from "./tiles.mjs";
import { holeDiff, patchJob, patchRegion, writeRect, slopeReach, hasPit, pitCode } from "./drape-core.mjs";
import { codeLut } from "./core.mjs";
import {
  EditLayer, to16, LUT, H16, applyEdits, composeRect, decodeRGBA, encodeRGBA, changedTiles, toGrid, growRect, mergeRects, histOf, rangeOf
} from "./depth-edit-core.mjs";
import { lib } from "./aigen.mjs";
import { resizeEditTiles } from "./map-depth-core.mjs";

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

/** The light's surface texture (light.mjs detailBump -> detailGrad: RG bytes, w x h) of the picture at `url` stretched to w x h. */
async function detailOf(url, w, h, sigma) {
  const bmp = await bitmapOf(url);
  let bump;
  try { bump = detailBump(pixelsOf(bmp, w, h), w, h, sigma); } finally { bmp.close?.(); }
  return detailGrad(bump, w, h);
}

/** A tile picture's surface texture (tiles-live.mjs): job = {url, w, h, sigma} -> {dt, w, h, ms}. */
async function tileDetail(job) {
  const t0 = performance.now();
  const dt = await detailOf(job.url, job.w, job.h, job.sigma);
  return { dt, w: job.w, h: job.h, ms: performance.now() - t0 };
}

/**
 * The surface normals of a map (2026-12-09, NB3: ai-gen saves them next to its depth map) as slopes at the depth's size:
 * job.normals = {url, k[, baked]} drawn exactly like the depth (same alignment transform, same size), light.mjs normalsRead
 * (a bake's own normals: `baked`, no second smoothing / levelling / gain).
 */
async function normalsOf(job) {
  const bmp = await bitmapOf(job.normals.url);
  try {
    const tr = drawTransform(job.mapW, job.mapH, bmp.width, bmp.height, job.w, job.h, job.align);
    return normalsRead(pixelsOf(bmp, job.w, job.h, tr), job.w, job.h, job.normals.k, !!job.normals.baked);
  } finally { bmp.close?.(); }
}

/**
 * The light's slopes (floats) of rect `out` (inside a read rect at `at` of normals' slopes N, nw texels wide; heights rw x rh)
 * when the view has normals: the normals' slopes + what the edits changed (slope of the edited heights F minus slope of the
 * generated heights F0, both blurred by `sigma` like the depth's slopes), so a painted crater still shades on top of the normals.
 */
function normalRectSlopes(N, nw, sigma, F, F0, rw, rh, at, out) {
  const s1 = F0 ? slopeFloats(blur3(F, rw, rh, sigma), rw, rh, out) : null, s0 = F0 ? slopeFloats(blur3(F0, rw, rh, sigma), rw, rh, out) : null;
  const sx = new Float32Array(out.w * out.h), sy = new Float32Array(out.w * out.h);
  for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) {
    const i = (at.y + out.y + y) * nw + at.x + out.x + x, j = y * out.w + x;
    sx[j] = N.x[i] + (s0 ? s1.x[j] - s0.x[j] : 0);
    sy[j] = N.y[i] + (s0 ? s1.y[j] - s0.y[j] : 0);
  }
  return { x: sx, y: sy };
}
/** normalRectSlopes of the kept depth `c` as the light's RG bytes. */
const normalRectBytes = (c, F, F0, rw, rh, at, out) => encodeSlopes(normalRectSlopes(c.N, c.w, c.sigma, F, F0, rw, rh, at, out));

/**
 * The depth texture data of one map. job = {url, mapW, mapH, w, h, align, ground, clean, light}. With `light` also the slope
 * map of the cursor light (RG bytes, light.mjs slopeMap) as `g`. `normals` ({url, k}, 2026-12-09): with `light` the slopes
 * come from the map's surface normals instead (+ the edits' own change); a file that cannot be read: `normalsError` and the
 * depth's slopes as before. Without `normals` nothing changes. `detail` = {url, sigma} (dev/surface-detail.md): with job.light
 * the map picture's bump (light.mjs detailBump) gives the light's surface texture (RG bytes, detailGrad) as `dt`; the heights
 * are not touched. A picture that cannot be read: `detailError`, no `dt`.
 * @returns {{q: Uint8Array, g?: Uint8Array, dt?: Uint8Array, blocks: {m, mw, mh}, w, h, ground, groundAuto, hMin, hMax, srcW, srcH, ms, slopeMs?, detailMs?}}
 */
export async function loadDepth(job) {
  const t0 = performance.now();
  // BH6-MPX1: loads run side by side here (the worker's onmessage is async); only the newest one STARTED keeps its depth
  const seq = ++loadSeq;
  const { D, srcW, srcH } = await heightsOf(job);
  const { S, ...r } = prepareHeights(D, job.w, job.h, { ground: job.ground, clean: job.clean, level: wantsLevel(job.url), keep: true });
  if (job.detail?.url && job.light) {
    const ts = performance.now();
    try { r.dt = await detailOf(job.detail.url, job.w, job.h, job.detail.sigma); } catch (e) { r.detailError = String(e?.message ?? e); }
    r.detailMs = performance.now() - ts;
  }
  let N = null;
  if (job.light && job.normals?.url) {
    try { N = await normalsOf(job); } catch (e) { r.normalsError = String(e?.message ?? e); }
  }
  const { kept, ...er } = await withEdits(S, r, job);
  Object.assign(r, er);
  // (a newer load started meanwhile: this one's bytes still go back, its caller drops them; the kept depth stays the newer one's)
  if (seq === loadSeq) cache = kept;
  if (job.light) {
    const ts = performance.now();
    if (N) {
      kept.N = N;
      const all = { x: 0, y: 0, w: job.w, h: job.h };
      r.g = normalRectBytes(kept, S, r.edited ? composeRect(kept.G16, job.w, job.h, null, all, r.ground) : null, job.w, job.h, all, { x: 0, y: 0, w: job.w, h: job.h });
      r.normals = true;
    } else r.g = slopeMap(S, job.w, job.h);
    r.slopeMs = performance.now() - ts;
  }
  // moinen-maps craters already on screen (drape-core.mjs): flattened before anything is uploaded; the untouched bytes come back
  // too (a hole that goes away later is restored from them)
  if (job.holes) Object.assign(r, flattenAll(r, job));
  // tiles: the coarse max grid for the flat-floor test (tiles.mjs flatUnder; 1/64 of the depth, one pass)
  r.blocks = blockMax(r.q, job.w, job.h);
  return { ...r, w: job.w, h: job.h, srcW, srcH, ms: performance.now() - t0 };
}

/**
 * PNG bytes -> {w, h, v: Uint16Array} for a greyscale image of 16 bits (ai-gen's decoder, api.imgLib); null for any other kind
 * or a broken file (the caller falls back to the canvas).
 */
export async function decodePng16(buf) {
  const img = lib("img"), b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const i = img.pngInfo(b);
  if (!i || i.bitDepth !== 16 || i.colorType !== 0) return null;
  try {
    const p = await img.decodePng(b, img.inflateZlib, { maxPixels: Infinity, maxRawBytes: Infinity });
    return { w: p.w, h: p.h, v: p.data };
  } catch { return null; }
}

/**
 * Uint16Array heights (w x h) -> the baked depth's PNG bytes (`v` is not changed): ai-gen's 16-bit greyscale writer with its
 * D230 defaults (D270 here: 12 bits in the 16-bit container, filter "Up"; the reader and d = v / 65535 are unchanged, so bakes
 * from before D270 load as before). `opts` = {bits, filter} (bits 16 + filter "Sub" = the bytes before D270).
 */
export const encodePng16 = (v, w, h, opts) => lib("img").encodeDepthPng16Samples(v, w, h, undefined, opts);

/** 16-bit heights (sw x sh) -> Float32 0..1 at w x h (area average when smaller, nearest when larger; equal size: exact). */
export function resample16(v, sw, sh, w, h) {
  const out = new Float32Array(w * h);
  if (sw === w && sh === h) { for (let i = 0; i < out.length; i++) out[i] = v[i] / 65535; return out; }
  for (let y = 0; y < h; y++) {
    const ya = Math.floor((y * sh) / h), yb = Math.max(ya + 1, Math.floor(((y + 1) * sh) / h));
    for (let x = 0; x < w; x++) {
      const xa = Math.floor((x * sw) / w), xb = Math.max(xa + 1, Math.floor(((x + 1) * sw) / w));
      let s = 0, n = 0;
      for (let yy = ya; yy < Math.min(sh, yb); yy++) for (let xx = xa; xx < Math.min(sw, xb); xx++) { s += v[yy * sw + xx]; n++; }
      out[y * w + x] = n ? s / n / 65535 : 0;
    }
  }
  return out;
}

/**
 * The heights (0..1, job.w x job.h, aligned to the map) of a load job's depth file. A baked depth (`png16`, a 16-bit greyscale
 * PNG made by the bake on the canonical grid, no alignment) keeps its 16 bits; anything else goes through the canvas (8 bits).
 */
async function heightsOf(job) {
  if (job.png16) {
    const res = await fetch(job.url);
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const p = await decodePng16(await res.arrayBuffer());
    if (p) return { D: resample16(p.v, p.w, p.h, job.w, job.h), srcW: p.w, srcH: p.h };
  }
  const bmp = await bitmapOf(job.url);
  try {
    const tr = drawTransform(job.mapW, job.mapH, bmp.width, bmp.height, job.w, job.h, job.align);
    return { D: heightsFromRgba(pixelsOf(bmp, job.w, job.h, tr), job.w, job.h), srcW: bmp.width, srcH: bmp.height };
  } finally { bmp.close?.(); }
}

/** The clean-up preview: 128 + what the clean-up took away (red, > 128) or filled in (blue, < 128), +-CLEAN_SPAN = full. */
export const CLEAN_SPAN = 0.1;
export function cleanBytes(D, S) {
  const d = new Uint8Array(D.length);
  for (let i = 0; i < D.length; i++) d[i] = 128 + Math.max(-127, Math.min(127, Math.round(((D[i] - S[i]) / CLEAN_SPAN) * 127)));
  return d;
}
async function cleanDiff(job) {
  const { D } = await heightsOf(job);
  if (job.clean === false) return { d: new Uint8Array(D.length).fill(128), w: job.w, h: job.h, none: true };
  const { S } = prepareHeights(D, job.w, job.h, { ground: job.ground, clean: true, level: wantsLevel(job.url), keep: true });
  return { d: cleanBytes(D, S), w: job.w, h: job.h };
}

/** The worker's one kept depth: {key, w, h, ground, G16, E (canonical), hist (of the bytes before craters), light, sigma, N (normals' slopes or null)}. */
let cache = null;
/** Loads started so far (loadDepth): the kept depth is the newest started load's, never an older one that finished later. */
let loadSeq = 0;
/** What a view's depth is keyed by (the edit layer is not part of it: a new save is patched in, not reloaded). */
export const cacheKey = (job) => [job.url, job.w, job.h, JSON.stringify(job.align ?? null), job.ground ?? "", job.clean !== false].join("|");

/** The saved edit layer of a load / re-edit job ({url, w, h}), decoded 1:1 (no scaling: the bytes must be exact). */
async function readEdits(e) {
  const bmp = await bitmapOf(e.url);
  try {
    if (bmp.width !== e.w || bmp.height !== e.h) throw new Error(`edit layer ${bmp.width}x${bmp.height}, expected ${e.w}x${e.h}`);
    const c = makeCanvas(e.w, e.h), ctx = c.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bmp, 0, 0);
    return decodeRGBA(ctx.getImageData(0, 0, e.w, e.h).data, e.w, e.h);
  } finally { bmp.close?.(); }
}

/**
 * Load: G (16 bit) kept and the bytes made from it (so q = LUT[B16] everywhere: an undone edit gives back the very same byte),
 * the edit layer applied on top, the range from the result. S becomes B (the light's slopes are made from it).
 */
async function withEdits(S, r, job) {
  const w = job.w, h = job.h, G16 = new Uint16Array(S.length);
  for (let i = 0; i < S.length; i++) { const v = to16(S[i]); G16[i] = v; r.q[i] = LUT[v]; S[i] = v / H16; }
  const canon = job.canon ?? { w, h };
  let E = null, editsError = "";
  if (job.edits?.url) {
    try { E = await readEdits(job.edits); } catch (e) { editsError = String(e?.message ?? e); }
  }
  const edited = E ? applyEdits(S, w, h, E, r.ground, r.q, G16) : 0;
  const hist = histOf(r.q), range = rangeOf(hist, r.ground);
  const kept = { key: cacheKey(job), w, h, ground: r.ground, G16, E: E ?? new EditLayer(canon.w, canon.h), hist, light: !!job.light, sigma: slopeSigma(w, h), N: null };
  return { kept, hMin: range.hMin, hMax: range.hMax, cacheKey: kept.key, edited, editTiles: E?.tiles.size ?? 0, editsError };
}

/** A GM's paint session starts: copies of G, B (= G + edits), the edit tiles and the byte histogram of the kept depth. */
function paintPrep(job) {
  const c = cache;
  if (!c || c.key !== job.key) return { miss: true };
  if (c.E.w !== c.w || c.E.h !== c.h) return { wrongSize: true, canon: { w: c.E.w, h: c.E.h } };
  const B = c.G16.slice();
  for (const i of c.E.tiles.keys()) {
    const r = c.E.tileRect(i), F = composeRect(c.G16, c.w, c.h, c.E, r, c.ground);
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) B[(r.y + y) * c.w + r.x + x] = to16(F[y * r.w + x]);
  }
  return { G: c.G16.slice(), B, tiles: c.E.toList(), hist: c.hist.slice(), w: c.w, h: c.h, ground: c.ground };
}

/** RG slope bytes (light.mjs slopeMap) of rect `out` inside blurred heights B (rw x rh). */
const slopeBytes = (B, rw, rh, out) => encodeSlopes(slopeFloats(B, rw, rh, out));
/**
 * The light's slopes of rect `out` of a 16-bit height rect b (rw x rh; the painted B grown by twice the slope reach). With
 * `key` + `at` (the read rect's corner) and a kept depth with normals (2026-12-09): the normals' slopes + the painting's change.
 */
function slopeRect(job) {
  const { b, rw, rh, sigma, out } = job, F = new Float32Array(b.length);
  for (let i = 0; i < b.length; i++) F[i] = b[i] / H16;
  const c = cache;
  if (c?.N && job.key && c.key === job.key && job.at) {
    const read = { x: job.at.x, y: job.at.y, w: rw, h: rh };
    return { g: normalRectBytes(c, F, composeRect(c.G16, c.w, c.h, null, read, c.ground), rw, rh, job.at, out) };
  }
  return { g: slopeBytes(blur3(F, rw, rh, sigma), rw, rh, out) };
}

/** RGBA bytes (w x h, alpha 255) -> PNG bytes (the canvas encoder: an opaque picture keeps its bytes exactly). */
async function pngOfRgba(px, w, h) {
  const c = makeCanvas(w, h), ctx = c.getContext("2d", { colorSpace: "srgb" });
  ctx.putImageData(new ImageData(px, w, h), 0, 0);
  const blob = c.convertToBlob ? await c.convertToBlob({ type: "image/png" }) : await new Promise((res) => c.toBlob(res, "image/png"));
  return blob.arrayBuffer();
}

/** A save: the edit layer as PNG bytes (the canvas encoder: bytes exact, phase 0). The kept layer becomes this one. */
async function encodeEdits(job) {
  const E = EditLayer.fromList(job.w, job.h, job.tiles);
  const png = await pngOfRgba(encodeRGBA(E), job.w, job.h);
  if (cache && cache.key === job.key && cache.E.w === job.w && cache.E.h === job.h) cache.E = E;
  return { png };
}

/**
 * A new save of the edit layer (another client's): the changed tiles only, as <= 16 rects of the kept depth's grid, each with
 * its new bytes (and the light's slopes over it grown by the slope reach), and the range after it. {miss} when nothing is kept
 * for this view (the caller reloads).
 */
async function reedit(job) {
  const c = cache;
  if (!c || c.key !== job.key) return { miss: true };
  const E2 = job.edits?.url ? await readEdits(job.edits) : new EditLayer(c.E.w, c.E.h);
  if (E2.w !== c.E.w || E2.h !== c.E.h) return { miss: true };
  const tiles = changedTiles(c.E, E2), rects = [];
  if (tiles.length) {
    const reach = c.light ? slopeReach(c.sigma) : 0;
    for (const R of mergeRects(tiles.map((i) => toGrid(c.E.tileRect(i), c.E, c.w, c.h)), 16)) {
      const write = growRect(R, reach, c.w, c.h), read = growRect(write, reach, c.w, c.h);
      const F = composeRect(c.G16, c.w, c.h, E2, read, c.ground), old = composeRect(c.G16, c.w, c.h, c.E, R, c.ground);
      const q = new Uint8Array(R.w * R.h);
      for (let y = 0; y < R.h; y++) for (let x = 0; x < R.w; x++) {
        const nb = LUT[to16(F[(R.y - read.y + y) * read.w + R.x - read.x + x])], ob = LUT[to16(old[y * R.w + x])];
        q[y * R.w + x] = nb;
        if (nb !== ob) { c.hist[ob]--; c.hist[nb]++; }
      }
      const out = { x: write.x - read.x, y: write.y - read.y, w: write.w, h: write.h };
      // (2026-12-09: a depth with normals keeps them under the new edits: normals + the edits' change)
      const g = !c.light ? null : c.N ? normalRectBytes(c, F, composeRect(c.G16, c.w, c.h, null, read, c.ground), read.w, read.h, read, out)
        : slopeBytes(blur3(F, read.w, read.h, c.sigma), read.w, read.h, out);
      rects.push({ rect: R, q, grect: g ? write : null, g });
    }
  }
  c.E = E2;
  return { rects, ...rangeOf(c.hist, c.ground), tiles: tiles.length };
}

/** A saved version of the edit layer (restore): its tiles (or an error: the file is gone). */
async function readEditsJob(job) {
  const E = await readEdits(job);
  return { tiles: E.toList(), w: E.w, h: E.h };
}

/** The bake: 16-bit heights -> PNG bytes. */
async function bakePng(job) {
  const png = await encodePng16(job.b, job.w, job.h);
  return { png: png.buffer.byteLength === png.length ? png.buffer : png.slice().buffer };
}

/**
 * The slopes the bake's normals carry (2026-12-09): job = {b (B16: the generated depth + every edit), g (G16: the generated
 * depth), w, h, sigma, normals: {url, k[, baked]} (the view's normals, main.mjs normalsFor), mapW, mapH, align} -> {x, y}: the
 * view's light slopes over the whole bake (the normals' + what the edits changed, as the load / painting make them).
 */
export async function bakeSlopes(job, N = null) {
  const { w, h } = job, all = { x: 0, y: 0, w, h };
  N ??= await normalsOf(job);
  const F = Float32Array.from(job.b, (v) => v / H16), F0 = Float32Array.from(job.g, (v) => v / H16);
  return normalRectSlopes(N, w, job.sigma, F, F0, w, h, all, all);
}
/** The bake's normals as an NB3 PNG (light.mjs bakedNormals: read back with normalsRead(..., baked) = the same slopes). */
async function bakeNormalsPng(job) {
  const s = await bakeSlopes(job);
  return { png: await pngOfRgba(bakedNormals(s, job.w, job.h, job.normals.k), job.w, job.h) };
}

/**
 * An edit layer carried to an upscaled picture of another canonical size (map-depth.mjs): job = {edits: {url, w, h}, nw, nh}
 * -> {png, tiles} (map-depth-core resizeEditTiles: nearest texel).
 */
async function resizeEdits(job) {
  const E = await readEdits(job.edits);
  const tiles = resizeEditTiles(E.toList(), E.w, E.h, job.nw, job.nh);
  if (!tiles.length) return { png: null, tiles: 0 };
  const { png } = await encodeEdits({ w: job.nw, h: job.nh, tiles });
  return { png, tiles: tiles.length };
}

/** Node tests only (dev/test-depth-io.mjs): the kept depth. */
export const testHooks = { set: (c) => { cache = c; }, get: () => cache };

/** Every job by kind (the worker and the page fallback). */
export async function handle(kind, job) {
  switch (kind) {
    case "patch": return patchDepth(job);
    case "align": return alignDepth(job);
    case "load": return loadDepth(job);
    case "paintPrep": return paintPrep(job);
    case "slope": return slopeRect(job);
    case "encodeEdits": return encodeEdits(job);
    case "resizeEdits": return resizeEdits(job);
    case "reedit": return reedit(job);
    case "readEdits": return readEditsJob(job);
    case "encodePng16": return bakePng(job);
    case "bakeNormals": return bakeNormalsPng(job);
    case "cleanDiff": return cleanDiff(job);
    case "tileDetail": return tileDetail(job);
    default: throw new Error(`unknown job ${kind}`);
  }
}
/** Kinds that need no canvas (they also run in a worker that has no OffscreenCanvas). */
export const NO_CANVAS = new Set(["patch", "paintPrep", "slope", "encodePng16"]);
/** Every ArrayBuffer of a job result (typed arrays one or two levels down, and in arrays of objects): moved, not copied. */
export function transferables(r) {
  const out = new Set();
  const add = (x, depth) => {
    if (!x || typeof x !== "object" || depth > 3) return;
    if (ArrayBuffer.isView(x)) { out.add(x.buffer); return; }
    if (x instanceof ArrayBuffer) { out.add(x); return; }
    for (const v of Array.isArray(x) ? x : Object.values(x)) add(v, depth + 1);
  };
  add(r, 0);
  return [...out];
}

/**
 * The holes of `job.holes` ({cells, mw, mh, geo, map, sigma, rim, rubble, reach, shape: the drawn shape over the patch's read rect or
 * null}) applied in place in r.q / r.g (flat ground / pits / rubble heaps) and r.dt (the surface texture quieted under the damage). With a pit the whole r.q goes to the signed code first (core.mjs codeLo,
 * drape-core pitCode): r.lo.
 * @returns {{pristine?, holeMs?, holeTexels?, pitLow?, lo?}} pitLow = the lowest height the holes left (the march range must reach
 *   it); pristine = the plain bytes
 */
function flattenAll(r, job) {
  const H = job.holes, change = holeDiff(null, H.cells, H.mw);
  if (!change) return {};
  const t0 = performance.now(), lo = hasPit(H.cells) ? pitCode(r.ground) : 0;
  const pristine = { q: r.q.slice(), g: r.g ? r.g.slice() : null, dt: r.dt ? r.dt.slice() : null };
  if (lo) { const lut = codeLut(lo); for (let i = 0; i < r.q.length; i++) r.q[i] = lut[r.q[i]]; }
  const P = patchJob({ q: pristine.q, g: pristine.g, dt: pristine.dt, tw: job.w, th: job.h, cells: H.cells, mw: H.mw, mh: H.mh, geo: H.geo, map: H.map, change,
    ground: r.ground, hi: Number.isFinite(r.hMax) ? r.hMax : 1, lo, sigma: H.sigma, rim: H.rim ?? 0, rubble: H.rubble ?? 0, reach: H.reach ?? 0, shape: H.shape ?? null });
  const out = patchRegion(P.job);
  writeRect(r.q, job.w, P.write, out.q);
  if (out.g) writeRect(r.g, job.w, P.write, out.g, 2);
  if (out.dt) writeRect(r.dt, job.w, P.write, out.dt, 2);
  const res = { pristine, holeMs: performance.now() - t0, holeTexels: out.holes, lo };
  if (out.low !== null) { res.pitLow = out.low; if (res.pitLow < r.hMin) r.hMin = res.pitLow; }
  return res;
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
