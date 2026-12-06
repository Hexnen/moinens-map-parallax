// moinen-glwarm: the page's LINK CLOCK (pool.mjs ANY LINK OF THE PAGE): when a program was last linked or a shader compiled on the page,
// by any context, any module, any copy of this library. The WebGL prototypes' linkProgram / compileShader are wrapped once per page
// (the first copy that loads; the clock lives on a global symbol, shared by every copy). Links whose result is read at once or that the
// pool tracks itself run `quietly` (no stamp): the pool's own links (young by their own start time), PIXI's own compile (it reads its
// link status right away: nothing of it is left queued in the GPU process).
const CLOCK = Symbol.for("moinen-glwarm.linkClock");
export function linkClock() {
  let c = globalThis[CLOCK];
  if ( c ) return c;
  c = globalThis[CLOCK] = { last: -Infinity, n: 0, quiet: 0 };
  for ( const C of [globalThis.WebGL2RenderingContext, globalThis.WebGLRenderingContext] ) {
    const P = C?.prototype;
    if ( !P ) continue;
    for ( const k of ["linkProgram", "compileShader"] ) {
      const f = P[k];
      if ( typeof f !== "function" || f._mmClock ) continue;
      const w = function (...a) { if ( !c.quiet ) { c.last = performance.now(); c.n++; } return f.apply(this, a); };
      w._mmClock = true;
      P[k] = w;
    }
  }
  return c;
}
/** fn() with its links and compiles left off the clock. */
export function quietly(fn) {
  const c = linkClock();
  c.quiet = (c.quiet ?? 0) + 1;
  try { return fn(); } finally { c.quiet--; }
}
linkClock();
