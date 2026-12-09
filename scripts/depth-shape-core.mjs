// Depth painting phase 3 ("shapes and order", dev/depth-paint.md §2.2, §3.3, §3.5, §13), pure parts. No PIXI, no Foundry:
// shared by the paint session (depth-paint.mjs), the layer (depth-layer.mjs), the worker (depth-io.mjs) and the Node tests
// (dev/test-depth-shape.mjs).
//
// A shape is a "field": per texel of its rect a coverage f (0..1) and a target height t (0..1, absolute). The session stamps a
// field row by row within the same texel budget as the brush (stampField), as a hard "set height" (the target is kept above
// the ground like the brush's, so a roof stays a roof when the model runs again). Kinds:
//   rect / poly  a footprint at the eave height with a flat, gable or hip roof (the ridge `rise` above the eave), soft edge
//                `feather` texels inside the outline;
//   ramp         a band (brush radius, softness) from A to B, heights from the map at both ends, linear / smooth / steps;
//   stamp        a greyscale picture (an uploaded image or a built-in one): white = the height + rise, black = the height,
//                its alpha = coverage; rotated, the brush size = half its longer side.
// Also the multi-GM soft lock, the version list, "was the depth generated again", the baked map entry.
import { clamp, mapKey } from "./core.mjs";
import {
  texelEdit, editedHeight, to16, LUT, lowOf, H16, KEEP, clipRect, falloff, cleanEntry, ROOFS, CURVES, SHAPES, RISE_RANGE, EDGE_RANGE,
  BUILTIN_STAMPS, BUILTIN
} from "./depth-edit-core.mjs";

export { ROOFS, CURVES, SHAPES, RISE_RANGE, EDGE_RANGE, BUILTIN_STAMPS, BUILTIN };
/** Uploaded stamps kept in the world's list (the newest first). */
export const STAMPS_MAX = 24;
/** Longest side a stamp picture is kept at (sampled bilinearly at any size). */
export const STAMP_SIDE = 256;

// ------------------------------------------------------------------ fields

const smooth01 = (x) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };

/** Distance from (px, py) to segment k of `segs` (Float64Array of ax, ay, bx, by per segment). */
function segDist(segs, k, px, py) {
  const ax = segs[k], ay = segs[k + 1], dx = segs[k + 2] - ax, dy = segs[k + 3] - ay, L = dx * dx + dy * dy;
  const t = L > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / L, 0, 1) : 0;
  const ex = ax + t * dx - px, ey = ay + t * dy - py;
  return Math.sqrt(ex * ex + ey * ey);
}
function minDist(segs, px, py) {
  let m = Infinity;
  for (let k = 0; k < segs.length; k += 4) { const d = segDist(segs, k, px, py); if (d < m) m = d; }
  return m;
}

/** Signed area of a polygon (pts [{x, y}]); 0 = degenerate. */
export function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p.x * q.y - q.x * p.y; }
  return a / 2;
}

/** The axis-aligned rect from corner a to corner b as a polygon (texels of the canonical grid). */
export const rectPts = (a, b) => [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }];

/** Even-odd crossings of the row through y with the polygon's edges, sorted (x values). */
function crossings(segs, y, out) {
  out.length = 0;
  for (let k = 0; k < segs.length; k += 4) {
    const ay = segs[k + 1], by = segs[k + 3];
    if ((ay <= y && by > y) || (by <= y && ay > y)) out.push(segs[k] + ((y - ay) / (by - ay)) * (segs[k + 2] - segs[k]));
  }
  return out.sort((p, q) => p - q);
}

/**
 * A footprint (rect / poly) at a height. o = {pts (>= 3 texel points), roof, eave (absolute 0..1), rise, feather (texels),
 * w, h (the grid)}. The gable's ridge runs along the footprint's main axis (the longer side of a rect), through the middle of its
 * width; the hip roof rises with the distance to the outline up to the deepest inside point (a rect: half its shorter side).
 * @returns the field (null: degenerate or off the grid)
 */
export function polyField(o) {
  const pts = (o.pts ?? []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
  if (pts.length < 3 || Math.abs(polyArea(pts)) < 0.5) return null;
  const n = pts.length, segs = new Float64Array(n * 4);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, mx = 0, my = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % n];
    segs.set([p.x, p.y, q.x, q.y], i * 4);
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); mx += p.x / n; my += p.y / n;
  });
  const rect = clipRect({ x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1) - Math.floor(x0), h: Math.ceil(y1) - Math.floor(y0) }, o.w, o.h);
  if (!(rect.w > 0 && rect.h > 0)) return null;
  const roof = ROOFS.includes(o.roof) ? o.roof : "flat", rise = clamp(Number(o.rise) || 0, RISE_RANGE[0], RISE_RANGE[1]);
  const F = {
    kind: "poly", rect, segs, roof: rise > 0 ? roof : "flat", eave: clamp(Number(o.eave) || 0, 0, 1), rise, feather: Math.max(0, Number(o.feather) || 0),
    xs: [], cost: 1 + n / 8
  };
  if (F.roof === "gable") {
    // the main axis: the vertices' principal direction (a rect: its longer side; a square: x)
    let sxx = 0, syy = 0, sxy = 0;
    for (const p of pts) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const ang = Math.abs(sxy) < 1e-9 ? (syy > sxx + 1e-9 ? Math.PI / 2 : 0) : 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const px = -Math.sin(ang), py = Math.cos(ang);   // across the ridge
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) { const s = (p.x - mx) * px + (p.y - my) * py; lo = Math.min(lo, s); hi = Math.max(hi, s); }
    Object.assign(F, { mx, my, px, py, mid: (lo + hi) / 2, half: Math.max(0.5, (hi - lo) / 2) });
  }
  if (F.roof === "hip") F.dMax = o.dMax > 0 ? o.dMax : deepest(F, pts);
  return F;
}
/** The deepest inside distance of a footprint (sampled on a coarse lattice, then refined around the best sample). */
function deepest(F, pts) {
  const R = F.rect, st = Math.max(0.5, Math.max(R.w, R.h) / 48), xs = [];
  let best = 0, bx = 0, by = 0;
  for (let y = R.y + st / 2; y < R.y + R.h; y += st) {
    crossings(F.segs, y, xs);
    for (let x = R.x + st / 2; x < R.x + R.w; x += st) {
      let inside = false;
      for (const c of xs) if (c < x) inside = !inside; else break;
      if (!inside) continue;
      const d = minDist(F.segs, x, y);
      if (d > best) { best = d; bx = x; by = y; }
    }
  }
  for (let y = by - st; y <= by + st; y += st / 8) for (let x = bx - st; x <= bx + st; x += st / 8) {
    crossings(F.segs, y, xs);
    let inside = false;
    for (const c of xs) if (c < x) inside = !inside; else break;
    if (inside) best = Math.max(best, minDist(F.segs, x, y));
  }
  return Math.max(0.5, best || pts.length);
}

/** A rect footprint (corners a, b): exact hip depth (half the shorter side). */
export function rectField(a, b, o) {
  const dMax = Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) / 2;
  return polyField({ ...o, pts: rectPts(a, b), dMax });
}

/**
 * A ramp from a to b (texel points) with absolute heights ha, hb: a band of radius r (softness `soft` across it, flat ends).
 * curve: linear, smooth (eased at both ends) or steps (`steps` treads, at least 2).
 */
export function rampField(o) {
  const { a, b } = o, dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy, r = Math.max(0.5, Number(o.r) || 0);
  if (!(L2 >= 1)) return null;
  const rect = clipRect({
    x: Math.floor(Math.min(a.x, b.x) - r), y: Math.floor(Math.min(a.y, b.y) - r),
    w: Math.ceil(Math.max(a.x, b.x) + r) - Math.floor(Math.min(a.x, b.x) - r), h: Math.ceil(Math.max(a.y, b.y) + r) - Math.floor(Math.min(a.y, b.y) - r)
  }, o.w, o.h);
  if (!(rect.w > 0 && rect.h > 0)) return null;
  const curve = CURVES.includes(o.curve) ? o.curve : "linear";
  return {
    kind: "ramp", rect, ax: a.x, ay: a.y, dx, dy, L2, L: Math.sqrt(L2), r, soft: clamp(Number(o.soft) || 0, 0, 1),
    ha: clamp(o.ha, 0, 1), hb: clamp(o.hb, 0, 1), curve, steps: Math.max(2, Math.round(Number(o.steps) || 2)), cost: 1
  };
}
/** The ramp's height share at position s (0..1 along it). */
export function rampShare(F, s) {
  const t = clamp(s, 0, 1);
  if (F.curve === "smooth") return smooth01(t);
  if (F.curve === "steps") return Math.min(F.steps - 1, Math.floor(t * F.steps)) / (F.steps - 1);
  return t;
}

/**
 * A stamp: picture `img` ({w, h, lum: Float32Array, alpha: Float32Array}, 0..1) centred at c (texels), half its longer side R
 * texels, turned by `angle` degrees; heights base .. base + rise.
 */
export function stampField(o) {
  const img = o.img;
  if (!img?.w || !img?.h || !(o.R > 0.5)) return null;
  const k = Math.max(img.w, img.h), sw = (2 * o.R * img.w) / k, sh = (2 * o.R * img.h) / k, ext = Math.hypot(sw, sh) / 2;
  const rect = clipRect({ x: Math.floor(o.c.x - ext), y: Math.floor(o.c.y - ext), w: Math.ceil(o.c.x + ext) - Math.floor(o.c.x - ext), h: Math.ceil(o.c.y + ext) - Math.floor(o.c.y - ext) }, o.w, o.h);
  if (!(rect.w > 0 && rect.h > 0)) return null;
  const an = ((Number(o.angle) || 0) * Math.PI) / 180;
  return {
    kind: "stamp", rect, img, cx: o.c.x, cy: o.c.y, sw, sh, cos: Math.cos(an), sin: Math.sin(an),
    base: clamp(Number(o.base) || 0, 0, 1), rise: clamp(Number(o.rise) || 0, RISE_RANGE[0], RISE_RANGE[1]), cost: 1.5
  };
}
/** Bilinear sample of a picture channel at uv (texel centres, clamped). */
function sampleImg(A, w, h, u, v) {
  const x = clamp(u * w - 0.5, 0, w - 1), y = clamp(v * h - 0.5, 0, h - 1), x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = x - x0, fy = y - y0;
  const a = A[y0 * w + x0], b = A[y0 * w + x1], c = A[y1 * w + x0], d = A[y1 * w + x1];
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

/**
 * One row of a field: f / t of texels x = F.rect.x .. F.rect.x + F.rect.w - 1 of row y (f = 0 outside). @returns texels with f > 0
 */
export function fieldRow(F, y, f, t) {
  const R = F.rect, yc = y + 0.5;
  f.fill(0, 0, R.w);
  let n = 0;
  if (F.kind === "poly") {
    const xs = crossings(F.segs, yc, F.xs);
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const xa = Math.max(R.x, Math.ceil(xs[s] - 0.5)), xb = Math.min(R.x + R.w, Math.ceil(xs[s + 1] - 0.5));
      for (let x = xa; x < xb; x++) {
        const xc = x + 0.5, need = F.feather > 0 || F.roof === "hip";
        const d = need ? minDist(F.segs, xc, yc) : Infinity;
        const cov = F.feather > 0 ? smooth01(d / F.feather) : 1;
        if (!(cov > 0)) continue;
        let h = F.eave;
        if (F.roof === "gable") h += F.rise * Math.max(0, 1 - Math.abs((xc - F.mx) * F.px + (yc - F.my) * F.py - F.mid) / F.half);
        else if (F.roof === "hip") h += F.rise * Math.min(1, d / F.dMax);
        const i = x - R.x;
        f[i] = cov; t[i] = h > 1 ? 1 : h; n++;
      }
    }
  } else if (F.kind === "ramp") {
    for (let x = R.x; x < R.x + R.w; x++) {
      const px = x + 0.5 - F.ax, py = yc - F.ay, s = (px * F.dx + py * F.dy) / F.L2;
      if (s < 0 || s > 1) continue;
      const cov = falloff(Math.abs(px * F.dy - py * F.dx) / F.L, F.r, F.soft);
      if (!(cov > 0)) continue;
      const i = x - R.x;
      f[i] = cov; t[i] = F.ha + (F.hb - F.ha) * rampShare(F, s); n++;
    }
  } else if (F.kind === "stamp") {
    const img = F.img;
    for (let x = R.x; x < R.x + R.w; x++) {
      const dx = x + 0.5 - F.cx, dy = yc - F.cy;
      const u = (dx * F.cos + dy * F.sin) / F.sw + 0.5, v = (-dx * F.sin + dy * F.cos) / F.sh + 0.5;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const cov = sampleImg(img.alpha, img.w, img.h, u, v);
      if (!(cov > 0.002)) continue;
      const i = x - R.x;
      f[i] = cov; t[i] = Math.min(1, F.base + F.rise * sampleImg(img.lum, img.w, img.h, u, v)); n++;
    }
  }
  return n;
}

/**
 * Stamp rows [y0, y1) of field F into the tower (ctx as depth-edit-core stampRows: {E, G16, B16, q, w, ground, hist, touch}):
 * each covered texel is pulled to its target with weight = the coverage (texelEdit "set" at full strength: the target height
 * exactly where f = 1, a soft edge where it is less). @returns {{n, changed, rect}}
 */
export function stampFieldRows(ctx, F, y0, y1) {
  const { E, G16, B16, q, w, ground, hist } = ctx, R = F.rect, lo = lowOf(ground);
  const fa = (F.fbuf ??= new Float32Array(R.w)), ta = (F.tbuf ??= new Float32Array(R.w)), d = { tool: "set", a: 1, dir: 1, target: 0 };
  let n = 0, changed = 0, x0c = Infinity, x1c = -1, y0c = Infinity, y1c = -1, lastI = -1, t = null, touchedI = -1;
  for (let y = y0; y < y1; y++) {
    n += R.w;
    if (!fieldRow(F, y, fa, ta)) continue;
    for (let i = 0; i < R.w; i++) {
      const f = fa[i];
      if (!(f > 0)) continue;
      const x = R.x + i, j = y * w + x, ti = (y >> 6) * E.tw + (x >> 6), k = ((y & 63) << 6) | (x & 63);
      if (ti !== lastI) { lastI = ti; t = E.tiles.get(ti) ?? null; }
      const v = t ? t.v[k] : 0x8000, wt = t ? t.w[k] : 0, G = G16[j] / H16;
      d.target = ta[i];
      const o = texelEdit("set", v, wt, G, B16[j] / H16, f, d, ground);
      const v2 = o[0], w2 = o[1];
      if (v2 === v && w2 === wt) continue;
      if (touchedI !== ti) { touchedI = ti; ctx.touch?.(ti); }
      t ??= E.ensure(ti);
      t.v[k] = v2; t.w[k] = w2;
      const b = to16(editedHeight(G, v2, w2, ground, lo));
      B16[j] = b;
      const nq = LUT[b];
      if (q[j] !== nq) { if (hist) { hist[q[j]]--; hist[nq]++; } q[j] = nq; }
      changed++;
      if (x < x0c) x0c = x; if (x > x1c) x1c = x; if (y < y0c) y0c = y; if (y > y1c) y1c = y;
    }
  }
  return { n, changed, rect: x1c < 0 ? null : { x: x0c, y: y0c, w: x1c - x0c + 1, h: y1c - y0c + 1 } };
}

// ------------------------------------------------------------------ stamps

/** A built-in stamp picture (n x n): dome (a half sphere), cone, pyramid. */
export function builtinStamp(name, n = 128) {
  const lum = new Float32Array(n * n), alpha = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = ((x + 0.5) / n) * 2 - 1, v = ((y + 0.5) / n) * 2 - 1, r = Math.hypot(u, v), j = y * n + x;
    if (name === "pyramid") { lum[j] = 1 - Math.max(Math.abs(u), Math.abs(v)); alpha[j] = 1; continue; }
    // (a one-texel soft rim against aliasing)
    alpha[j] = clamp((1 - r) * n * 0.5, 0, 1);
    lum[j] = name === "cone" ? Math.max(0, 1 - r) : Math.sqrt(Math.max(0, 1 - r * r));
  }
  return { w: n, h: n, lum, alpha };
}
/** A picture's RGBA bytes (w x h) -> {lum (Rec. 601 grey), alpha}, 0..1. */
export function stampFromRgba(rgba, w, h) {
  const lum = new Float32Array(w * h), alpha = new Float32Array(w * h);
  for (let i = 0, j = 0; i < lum.length; i++, j += 4) {
    lum[i] = (rgba[j] * 0.299 + rgba[j + 1] * 0.587 + rgba[j + 2] * 0.114) / 255;
    alpha[i] = rgba[j + 3] / 255;
  }
  return { w, h, lum, alpha };
}
/** Size a picture is read at (the longer side at most STAMP_SIDE, aspect kept). */
export function stampSize(w, h, side = STAMP_SIDE) {
  const k = Math.min(1, side / Math.max(1, w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
/** The world's stamp list (any shape) -> clean data paths, newest first, without duplicates. */
export function cleanStamps(raw) {
  const out = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    const s = typeof p === "string" ? p.trim() : "";
    if (s && !s.startsWith(BUILTIN) && !out.includes(s)) out.push(s);
  }
  return out.slice(0, STAMPS_MAX);
}
export const addStamp = (list, path) => cleanStamps([path, ...cleanStamps(list)]);
// Uploaded stamps are written per key, never as a whole list (cleanup MPX-5, sync-primitives P2): a world setting's value is
// one JSON string, so two GMs adding a stamp at the same moment each wrote "my add + the list I read" and one add was lost.
// Each GM now writes one dotted key on his own User document (flags.<module>.stamps.<stampKey(path)> = {path, at}); the list
// everyone sees is the merge of every user's entries (newest first) and then the old world list (read only, kept for worlds
// that have one).
/** A flag key for a path (FNV-1a 32-bit + length: no dots or slashes, stable on every client). */
export function stampKey(path) {
  const s = String(path ?? "").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `s${h.toString(16).padStart(8, "0")}${s.length.toString(36)}`;
}
/** One user's stamp entries (any shape) -> [{key, path, at}], valid ones only. */
export function stampEntries(raw) {
  const out = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, e] of Object.entries(raw)) {
    const path = typeof e?.path === "string" ? e.path.trim() : "";
    if (path && !path.startsWith(BUILTIN)) out.push({ key, path, at: Number.isFinite(e.at) ? e.at : 0 });
  }
  return out;
}
/** The list shown in the bar: every user's entries (newest first), then the old world list; clean, at most STAMPS_MAX. */
export function mergeStamps(legacy, perUser = []) {
  const all = [];
  for (const raw of perUser) all.push(...stampEntries(raw));
  all.sort((a, b) => b.at - a.at || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return cleanStamps([...all.map((e) => e.path), ...cleanStamps(legacy)]);
}
/**
 * The update for this user's own User document that adds `path` at time `at`: its one dotted key, plus deletions (`del`, the
 * caller's deletion operator) of its own oldest entries beyond STAMPS_MAX so the flag does not grow without end.
 */
export function stampUpdate(MODULE_ID, own, path, at, del) {
  const p = String(path ?? "").trim(), k = stampKey(p), base = `flags.${MODULE_ID}.stamps`;
  const upd = { [`${base}.${k}`]: { path: p, at } };
  const rest = stampEntries(own).filter((e) => e.key !== k).sort((a, b) => b.at - a.at);
  for (const e of rest.slice(STAMPS_MAX - 1)) upd[`${base}.${e.key}`] = del;
  return upd;
}
/** A stamp's label: a built-in name or the file's base name. */
export const stampLabel = (id) => (String(id).startsWith(BUILTIN) ? String(id).slice(BUILTIN.length) : String(id).split("/").pop().replace(/\.[a-z0-9]+$/i, ""));

// ------------------------------------------------------------------ multi-GM lock (design §3.5)

// Cleanup MPX-3 (2026-12-02): the lock is a moinen-sync S7 lease (sync/lib.mjs leaseOf) at flags.<module>.editLock =
// {page, user, until, gen, born}: owned by a PAGE (a second tab of the same GM is another painter), timed by the server's clock
// (never this computer's Date.now()), dead with its user or its page. An older {user, at} record is never live (free).
/** The holder renews the lease this often; the lease lasts LOCK_STALE_MS (its ttl) unless renewed. */
export const LOCK_REFRESH_MS = 30000;
export const LOCK_STALE_MS = 90000;
/**
 * Who may paint this scene: {state: "free" | "mine" | "other", user}. `cur` = the lease as this client sees it ({rec, live},
 * lease.current()), `page` = this page's id.
 */
export function lockState(cur, page) {
  const rec = cur?.rec && typeof cur.rec === "object" && typeof cur.rec.page === "string" && cur.rec.page ? cur.rec : null;
  const user = typeof rec?.user === "string" ? rec.user : "";
  if (!rec || !cur.live) return { state: "free", user };
  return { state: rec.page === page ? "mine" : "other", user };
}

// ------------------------------------------------------------------ versions, regeneration, bake

/** The saved versions of a map's edits, newest first: [{path, rev, at, by, empty, current}] (empty = no edits). */
export function versionList(raw) {
  const e = cleanEntry(raw);
  if (!e) return [];
  return [{ path: e.path, rev: e.rev, at: e.at, by: e.by, empty: !!e.empty, current: true },
    ...e.history.slice(0, KEEP).map((h) => ({ ...h, empty: !h.path, current: false }))];
}

/** Was the depth under these edits generated again (another file or revision than the one they were painted over)? */
export function genChanged(entry, depth) {
  const e = cleanEntry(entry);
  if (!e?.gen || !depth?.path) return false;
  if (e.empty && !e.history.length) return false;
  return e.gen.path !== depth.path || (e.gen.rev ?? null) !== (depth.rev ?? null);
}

/** Tile states without the offsets (w = 0 texels back to "no edit"; targets kept). null when nothing is left. */
export function withoutOffsets(t) {
  const v = t.v.slice(), w = t.w.slice();
  let any = false;
  for (let k = 0; k < v.length; k++) { if (!w[k]) v[k] = 0x8000; else any = true; }
  return any ? { v, w } : null;
}

/** Data path of a baked depth (16-bit PNG in the world folder). */
export const bakePath = (worldId, sceneId, key, tag) => `worlds/${worldId}/moinens-map-parallax/baked/${sceneId}-${key}-${tag}.png`;
/** Data path of a bake's surface normals (2026-12-09: an NB3 PNG next to the baked depth, light.mjs bakedNormals). */
export const bakeNormalsPath = (path) => String(path).replace(/\.png$/i, "") + "-normals.png";
export const bakeDir = (worldId) => [`worlds/${worldId}/moinens-map-parallax`, `worlds/${worldId}/moinens-map-parallax/baked`];
export const stampDir = (worldId) => [`worlds/${worldId}/moinens-map-parallax`, `worlds/${worldId}/moinens-map-parallax/stamps`];

/**
 * The baked depth of map `src` (flags.<module>.auto[mapKey].baked, any shape) -> {path, ground, w, h, at, by, tag, prev, normals} or null.
 * `prev` = what the bake replaced ({edits: the edits entry, baked: the bake before}), for "undo bake". `normals` (2026-12-09) = the
 * surface normals the bake wrote ({path, encoding}: the view's light slopes at bake time, light.mjs bakedNormals) or null.
 */
export function bakedOf(raw, src) {
  const e = raw?.auto?.[mapKey(src)];
  const b = e && typeof e === "object" ? e.baked : null;
  if (!b || typeof b !== "object" || typeof b.path !== "string" || !b.path) return null;
  if (typeof e.map === "string" && e.map !== String(src ?? "").split(/[?#]/)[0]) return null;
  const g = Number(b.ground);
  return {
    path: b.path, ground: Number.isFinite(g) ? clamp(g, 0, 1) : null, w: Math.round(Number(b.w) || 0), h: Math.round(Number(b.h) || 0),
    at: Number(b.at) || 0, by: String(b.by ?? ""), tag: String(b.tag ?? "") || (Number(b.at) || 0).toString(36),
    prev: b.prev && typeof b.prev === "object" ? { edits: b.prev.edits ?? null, baked: b.prev.baked ?? null } : { edits: null, baked: null },
    normals: b.normals && typeof b.normals === "object" && typeof b.normals.path === "string" && b.normals.path
      ? { path: b.normals.path, encoding: String(b.normals.encoding ?? "") } : null
  };
}
/** The file key of a map's edit layer: its own namespace on a baked depth, so its files never overwrite the stashed ones. */
export const editFileKey = (key, depth) => (depth?.source === "baked" && depth.tag ? `${key}-b${depth.tag}` : key);
