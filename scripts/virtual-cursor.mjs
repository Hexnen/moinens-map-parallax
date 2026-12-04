// The virtual cursor on this client (the model and the hand: virtual-cursor-core.mjs). Another module that drives this client's
// camera (moinens-obs-director's Kamera) sets a subject provider with api.subject(fn); while it is set, pointer() is the hand
// (screen px) for everything here that follows a pointer: the cursor light (main.mjs lightState) and the tilt-shift (tiltshift.mjs).
// The hand is stepped at most once per rendered frame (the ticker's time), whoever asks first; nothing runs while nobody asks.
import { cleanSubject, newHand, stepHand, stageMatrix } from "./virtual-cursor-core.mjs";

const M = {};

/** deps (main.mjs): heightAt(x, y), tokenHeight(token) = api.surface's; ground() = the depth's ground height (0 without one). */
export function createVirtualCursor(deps) {
  let provider = null, owner = "", st = newHand(), at = -1, out = null, errs = 0;

  /** The subject's height: the mean of its tokens' (on this scene), else the height at its centre; null = the ground / no depth. */
  function heightOf(s) {
    let sum = 0, n = 0;
    for (const id of s.tokens) {
      const t = canvas.tokens?.get(id);
      if (!t || t.destroyed) continue;
      const x = t.x + t.w / 2, y = t.y + t.h / 2, h = deps.tokenHeight(t) ?? deps.heightAt(x, y);   // (as drawn: walking too)
      if (Number.isFinite(h)) { sum += h; n++; }
    }
    if (n) return sum / n;
    const h = deps.heightAt(s.x, s.y);
    return Number.isFinite(h) ? h : null;
  }

  function step() {
    const r = canvas?.app?.renderer, tk = canvas?.app?.ticker;
    if (!provider || !canvas?.ready || !r || !canvas.stage) return null;
    const now = tk?.lastTime || performance.now();
    if (now === at && out) return out;
    at = now;
    // (never throws: the callers run inside the renderer's prerender and the light's frame)
    try {
      const subj = cleanSubject(provider()), hgt = subj ? heightOf(subj) : null;
      out = stepHand(st, { now, m: stageMatrix(canvas.stage, M), W: r.screen.width, H: r.screen.height, subj, hgt, ground: deps.ground() });
      out.tokens = subj?.tokens ?? [];
    } catch (e) { if (errs++ < 3) console.warn(`moinens-map-parallax | virtual cursor (${owner})`, e); out = null; }
    return out;
  }

  return {
    /**
     * fn() -> null | { key, x, y, w?, h?, tokens? } (scene px; the subject of this client's current shot, w / h its framed size,
     * tokens the token ids in it); null = no subject now (the hand goes to the screen centre). set(null) = this client's own pointer
     * again. `who` names the caller in warnings.
     */
    set(fn, who = "") {
      provider = typeof fn === "function" ? fn : null; owner = String(who ?? "");
      st = newHand(); out = null; at = -1; errs = 0;
      return !!provider;
    },
    /** Is a provider set (this client's pointer is the virtual one)? */
    active: () => !!provider,
    /** The hand this frame: { x, y (screen px), w, h (scene px), hgt, key, tokens }, or null (no provider / no canvas). */
    pointer: () => step(),
    status: () => (provider ? { owner, key: st.key, x: st.p ? Math.round(st.p.x) : null, y: st.p ? Math.round(st.p.y) : null, travelling: !!st.from } : null),
    /** The scene went away: the hand starts afresh on the next one (the provider stays). */
    reset() { st = newHand(); out = null; at = -1; }
  };
}
