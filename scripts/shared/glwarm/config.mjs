// moinen-glwarm: the two knobs of the link pool, read at every use (a module points them at its own CONFIG, e.g. moinen-maps:
// CONFIG.moinenMaps.warmLinks / warmAdopt, its scripts/gl-warm.mjs). Defaults: every link at once, adoption on.
export const cfg = {
  /** links running at once (Infinity: all start at once; n: once n finished ones wait, no new link starts) */
  links: () => Infinity,
  /** false: no adoption, the throwaway twin + PIXI's own compile (A/B) */
  adopt: () => true
};

/** Point the knobs at getters: configureWarm({ links: () => number, adopt: () => boolean }) (either may be left out). */
export function configureWarm({ links, adopt } = {}) {
  if ( typeof links === "function" ) cfg.links = links;
  if ( typeof adopt === "function" ) cfg.adopt = adopt;
}
