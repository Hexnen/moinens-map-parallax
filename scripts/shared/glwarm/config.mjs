// moinen-glwarm: the two knobs of the link pool, read at every use (a module points them at its own CONFIG, e.g. moinen-maps:
// CONFIG.moinenMaps.warmLinks / warmAdopt, its scripts/gl-warm.mjs). Defaults: LINKS links at once, adoption on, reads beside old links.
/**
 * LINKS IN FLIGHT (1.3.0, moinen-maps stall hunt 2, 2026-12-04): every link the pool starts goes into the GPU process's shader-compile
 * queue, shared by the whole page - every module's links and Foundry's own. With all of a cold scene's links started at once (maps:
 * 53 at canvasInit, ~30 more at canvasReady), ANOTHER context's link waited behind them: a probe program linked in a context of its own
 * (a program-cache HIT, 0.3-1 ms when the queue is empty) blocked the main thread 1405-1447 ms on a fresh profile and 60-82 ms on a
 * reload (ANGLE D3D11, RTX 3070 Ti, 20 threads; dev-shared/harness suites/maps-evict-moments.mjs, SA_REF_SALT). That is what other
 * modules' first links met while maps warmed (sketch-reveal measured 0.1-0.9 s and took it for a program-cache eviction; no eviction was
 * found: probe programs linked before the whole world load were still cache hits after it). 12 at once: the probe 85-101 ms cold (that
 * much also before maps' first link), 7-22 ms on reloads; the scene's arrival hold 832-973 ms on reloads (was 955-1025), 7.1 s on a fresh
 * profile (was 5.0: the cold links' total time grows; nothing is drawn meanwhile, no frame waits). 6: probe 101 ms cold, hold 8.5 s.
 */
export const LINKS = 12;
export const cfg = {
  /** links running at once (Infinity: all start at once; n: once n finished ones wait, no new link starts) */
  links: () => LINKS,
  /** false: no adoption, the throwaway twin + PIXI's own compile (A/B) */
  adopt: () => true,
  /** ms a running link must have run before the finished ones are read beside it (pool.mjs OLD LINKS; Infinity: never, only with no
   * link running - the 1.1 rule) */
  readOld: () => 400
};

/** Point the knobs at getters: configureWarm({ links: () => number, adopt: () => boolean, readOld: () => ms }) (any may be left out). */
export function configureWarm({ links, adopt, readOld } = {}) {
  if ( typeof links === "function" ) cfg.links = links;
  if ( typeof adopt === "function" ) cfg.adopt = adopt;
  if ( typeof readOld === "function" ) cfg.readOld = readOld;
}
