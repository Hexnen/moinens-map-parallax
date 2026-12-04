// moinen-glwarm: the two knobs of the link pool, read at every use (a module points them at its own CONFIG, e.g. moinen-maps:
// CONFIG.moinenMaps.warmLinks / warmAdopt, its scripts/gl-warm.mjs). Defaults: every link at once, adoption on, reads beside old links.
export const cfg = {
  /** links running at once (Infinity: all start at once; n: once n finished ones wait, no new link starts) */
  links: () => Infinity,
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
