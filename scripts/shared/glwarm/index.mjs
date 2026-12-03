// moinen-glwarm: the ONE background shader warm-up (program link off the main thread, KHR_parallel_shader_compile) of the Moinen
// modules, vendored byte-identically (dev-shared/moinen-glwarm/sync.mjs) into moinen-maps, moinens-ai-gen and invincible-plus-ultra.
// Replaces moinen-maps' scripts/gl-warm.mjs and moinens-ai-gen's scripts/parallax/gl-warm.mjs (2026-12-03); behaviour unchanged.
//
//   warmPrograms(list, live, renderer?)   many PIXI 7 programs: the link pool, ADOPTED by PIXI (no second compile); renderer
//                                          defaults to canvas.app.renderer                                           (pool.mjs)
//   warming(p) / warmingCount()           programs of the pool in flight now
//   adoptStats                            { n, ms, failed, waited }                                                  (adopt.mjs)
//   configureWarm({ links, adopt })       the pool's knobs as getters (default: all links at once, adoption on)     (config.mjs)
//   warmProgram(renderer, p, live, { label, noExt })  ONE PIXI 7 program: a throwaway twin linked in the background (GLSL 1
//                                          relink too), then PIXI's own compile (a cache hit); one link per program at a time;
//                                          -> "ready"|"linked"|"compiled"|"noext"|"failed"|"gone"                    (twin.mjs)
//   warmReady(status)                     a warmProgram status that leaves the program usable now
//   linkDone(gl, prog, live)              a raw WebGL2 program's link waited for frame by frame (stops across context loss)
//   warmLink(gl, p, live)                 one PIXI program's twin linked and freed (no adoption)                     (link.mjs)
//   linkJob, frame, idle, GLSL3           the building blocks
//   afterReadyIdle(fn, ms)                run fn ms after every scene is ready, in an idle callback (-> off)         (host.mjs)
export { VERSION } from "./version.mjs";
export { STAMP } from "./stamp.mjs";
export { configureWarm } from "./config.mjs";
export { adoptStats } from "./adopt.mjs";
export { linkJob, linkDone, warmLink, frame, idle, GLSL3 } from "./link.mjs";
export { warmPrograms, warming, warmingCount } from "./pool.mjs";
export { warmProgram, warmReady } from "./twin.mjs";
export { afterReadyIdle, canvasRenderer } from "./host.mjs";
