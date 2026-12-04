// Tokens on the live view (tokens.mjs): each token rides, as one rigid piece, the shift of the map surface it stands on.
// C7 (2026-11-30): split out of main.mjs (its "tokens" section).
import { MODULE_ID } from "./main.mjs";
import { footHeight, elevHeight, rigidShift, easeHeight, pivotFor, footKey, SHIFT_EPS, cleanTokenHeight, heightFor, FOOT_SHARE, FOOT_BUDGET, TOP_SHARE, TOP_QUANT } from "./tokens.mjs";
import { heightRev } from "./token-config.mjs";
import { AIGEN_ID } from "./aigen.mjs";
import { RELIEF_SQUARES } from "./light.mjs";

/**
 * ai-gen's thick tokens (soft link: its api.parallax.tokens.coins.liftSquares, ai-gen 0.1.30+): token -> the thickness (grid squares)
 * of the coin it draws under that token's picture on this client now, or null without. Owner 2026-12-04: the picture is drawn one
 * coin thickness above where the token stands (the coin's top face), not at the ground with the coin sunk below it.
 */
function coinLift() {
  const f = game.modules?.get?.(AIGEN_ID)?.api?.parallax?.tokens?.coins?.liftSquares;
  return typeof f === "function" ? f : null;
}

/** deps = { current(v): is `v` the live view, tokensOn(), frameState(), mapRect() }. */
export function createTokensLive({ current, tokensOn, frameState, mapRect }) {
  /** Tokens on this canvas plus the drag / movement preview clones (a dragged ghost rides the height under it too). */
  function tokenList() {
    const L = canvas.tokens, out = L?.placeables ? [...L.placeables] : [];
    for (const c of L?.preview?.children ?? []) if (c?.document && c.mesh && !out.includes(c)) out.push(c);
    // the token configuration's live preview clone (token-config.mjs): it shows the unsaved height settings
    for (const c of L?._configPreview?.children ?? []) if (c?.document && c.mesh && !out.includes(c)) out.push(c);
    return out;
  }

  /** Set a point only when it changes (each write invalidates the object's transform). */
  function setPt(pt, x, y) { if (pt.x !== x || pt.y !== y) pt.set(x, y); }

  /**
   * Before each render: every token moves as one rigid piece by the shift the background gives the map surface it stands on
   * (tokens.mjs). The token's container (border, bars, nameplate, effects, target arrows, hit area) and its picture in the
   * primary group get a pivot; the document, token.x / token.y, the centre, vision, the ruler and the grid stay on the ground.
   */
  function syncTokens(v) {
    if (!current(v) || v.phase !== "live" || !v.filter || !v.info) return;
    const st = v.tokSt ??= new Map();
    const on = !v.hold && tokensOn();
    const fs = on ? frameState() : null;
    if (!fs || !(fs.kz > 0)) { if (st.size) resetTokens(v); return; }
    const t0 = performance.now(), now = t0;
    const stage = canvas.stage, zoom = stage.scale.x || 1, px = stage.pivot.x, py = stage.pivot.y, ox = stage.position.x, oy = stage.position.y;
    const c = { x: fs.cx, y: fs.cy }, ground = v.info.ground, mapR = mapRect(), q = v.base?.resource?.data;
    const bottom = canvas.level?.elevation?.bottom ?? 0, distance = canvas.dimensions?.distance ?? 5;
    const seen = v.tokSeen ??= new Set();
    seen.clear();
    const halos = haloMap(v);
    let n = 0, moved = 0;
    const hRev = heightRev();
    const coin = coinLift();
    for (const t of tokenList()) {
      const mesh = t.mesh, doc = t.document;
      if (t.destroyed || !mesh || mesh.destroyed || !doc) continue;
      let e = st.get(t);
      // (h: where it stands, eased; c: the coin under its picture, height units, eased; it is drawn at h + c)
      if (!e) { e = { key: "", mapH: ground, h: NaN, c: NaN, tH: 0, sx: 0, sy: 0 }; st.set(t, e); }
      seen.add(t);
      const ctr = doc.getCenterPoint(), size = doc.getSize?.() ?? { width: t.w, height: t.h };
      const key = footKey(ctr.x, ctr.y, size.width, size.height, doc.elevation, bottom);
      // (depthRev: the depth under a token that stands still changed: painted, a new save, a crater; depth-paint.md §5.1)
      // the token's height settings (token-config.mjs): read again only when one may have changed, never per frame
      let fresh = e.key !== key || e.rev !== v.depthRev;
      if (e.hRev !== hRev) {
        e.hRev = hRev;
        const cfg = cleanTokenHeight(doc.flags?.[MODULE_ID]);
        if (!e.cfg || e.cfg.mode !== cfg.mode) fresh = true;
        e.cfg = cfg;
      }
      if (fresh) {
        e.key = key; e.rev = v.depthRev;
        const top = e.cfg.mode === "top";
        e.mapH = footHeight(q, v.info.w, v.info.h, ctr.x, ctr.y, size.width, size.height, mapR, ground, top ? TOP_SHARE : FOOT_SHARE, FOOT_BUDGET, top ? TOP_QUANT : 0.5, v.info.lo);
        e.elevH = elevHeight(doc.elevation, bottom, distance, ground);
      }
      const dt = e.tH ? now - e.tH : 0;
      e.h = easeHeight(e.h, heightFor(e.cfg, e.mapH, e.elevH, ground, distance), dt);
      let cs = 0;
      if (coin && e.cfg.mode !== "off") { try { cs = Number(coin(t)) || 0; } catch { cs = 0; } }
      e.c = easeHeight(e.c, Math.max(0, cs) / RELIEF_SQUARES, dt);
      e.tH = now;
      const p = { x: (ctr.x - px) * zoom + ox, y: (ctr.y - py) * zoom + oy };
      const s = rigidShift(p, c, fs.kz, fs.cap, e.h + e.c, ground);
      let dx = s.x / zoom, dy = s.y / zoom;
      if (Math.abs(dx) < SHIFT_EPS && Math.abs(dy) < SHIFT_EPS) dx = dy = 0;
      e.sx = dx; e.sy = dy;
      setPt(t.pivot, -dx, -dy);
      const mp = (dx || dy) ? pivotFor({ x: dx, y: dy }, mesh.rotation, mesh.scale.x, mesh.scale.y) : { x: 0, y: 0 };
      setPt(mesh.pivot, mp.x, mp.y);
      const halo = halos?.get(doc.id);
      if (halo) { e.halo = halo; rideAlong(halo, dx, dy); }
      else if (e.halo) { unfollow(e.halo); e.halo = null; }
      n++;
      if (dx || dy) moved++;
    }
    // tokens that went away: forget them (a destroyed one needs no reset)
    if (st.size > n) for (const [t, e] of st) if (!seen.has(t)) { unshift(t, e); st.delete(t); }
    v.tokCount = n; v.tokMoved = moved;
    v.tokCpuMs = (v.tokCpuMs ?? 0) + performance.now() - t0;
  }

  /**
   * Things other modules draw for a token in the primary group at its ground centre, which must ride with it: invincible-plus-ultra's
   * token halo (`isp-halo-<token id>`, placed on refreshToken only, so the pivot set here each frame stays). id -> container, or null.
   */
  const HALO = "isp-halo-";
  function haloMap(v) {
    let m = null;
    for (const c of canvas.primary?.children ?? []) {
      const nm = c?.name;
      if (typeof nm === "string" && nm.startsWith(HALO) && !c.destroyed) (m ??= v.haloM ??= new Map()).set(nm.slice(HALO.length), c);
    }
    if (!m && v.haloM?.size) v.haloM.clear();
    else if (m) for (const [id, c] of m) if (c.destroyed || c.parent !== canvas.primary) m.delete(id);
    return m;
  }
  function rideAlong(o, dx, dy) {
    const p = (dx || dy) ? pivotFor({ x: dx, y: dy }, o.rotation ?? 0, o.scale?.x ?? 1, o.scale?.y ?? 1) : { x: 0, y: 0 };
    setPt(o.pivot, p.x, p.y);
  }
  function unfollow(o) { try { if (!o.destroyed) setPt(o.pivot, 0, 0); } catch { /* gone */ } }

  /** One token back where Foundry put it. */
  function unshift(t, e = null) {
    try {
      if (!t.destroyed && t.pivot) setPt(t.pivot, 0, 0);
      if (t.mesh && !t.mesh.destroyed) setPt(t.mesh.pivot, 0, 0);
      if (e?.halo) unfollow(e.halo);
    } catch { /* gone */ }
  }

  /** Every token of view `v` back where Foundry put it (off, light only, the view stops). */
  function resetTokens(v) {
    if (!v?.tokSt) return;
    for (const [t, e] of v.tokSt) unshift(t, e);
    v.tokSt.clear();
    v.tokMoved = 0;
  }

  return { syncTokens, resetTokens };
}
