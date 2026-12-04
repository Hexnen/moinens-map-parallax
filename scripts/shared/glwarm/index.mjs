// moinen-glwarm: the ONE background shader warm-up (program link off the main thread, KHR_parallel_shader_compile) of the Moinen
// modules, vendored byte-identically (dev-shared/moinen-glwarm/sync.mjs) into moinen-maps, moinens-ai-gen, invincible-plus-ultra and
// moinens-map-parallax.
// Replaces moinen-maps' scripts/gl-warm.mjs and moinens-ai-gen's scripts/parallax/gl-warm.mjs (2026-12-03); behaviour unchanged.
//
//   warmPrograms(list, live, renderer?)   many PIXI 7 programs: the link pool, ADOPTED by PIXI (no second compile); renderer
//                                          defaults to canvas.app.renderer                                           (pool.mjs)
//   warming(p) / warmingCount()           programs of the pool in flight now
//   adoptStats                            { n, ms, failed, waited }                                                  (adopt.mjs)
//   configureWarm({ links, adopt, readOld }) the pool's knobs as getters (default: LINKS (12) links at once, adoption on, finished links
//                                          read beside links running 400 ms+)                                       (config.mjs)
//   poolStats                             { reads, readsBeside, slowest, strict }: the pool's read steps             (pool.mjs)
//   warmProgram(renderer, p, live, { label, noExt, ready })  ONE PIXI 7 program linked in the background (GLSL 1 relink too),
//                                          ADOPTED by PIXI once ready() and the GPU has caught up (a fence) and idle; one link
//                                          per program at a time, shared by its callers;
//                                          -> "ready"|"linked"|"compiled"|"noext"|"failed"|"gone"                    (twin.mjs)
//   warmReady(status)                     a warmProgram status that leaves the program usable now
//   linkDone(gl, prog, live)              a raw WebGL2 program's link waited for frame by frame (stops across context loss)
//   warmLink(gl, p, live)                 one PIXI program's twin linked and freed (no adoption)                     (link.mjs)
//   whenCaughtUp(renderer, fn)            the GPU gate: fn (sync GL reads) run at the start of a render once a fence placed
//                                          after an earlier one signalled (no renders: on a poll step)               (gate.mjs)
//   caughtUp(gl, live) / gpuCaughtUp(gl)  a fence of the context signalled (async wait / one poll step)             (gate.mjs)
//   hookGenerate(renderer)                PIXI wanting a program still linking adopts that link (installed by both warm-ups) (adopt.mjs)
//   linkJob, frame, idle, GLSL3           the building blocks
//   afterReadyIdle(fn, ms)                run fn ms after every scene is ready, in an idle callback (-> off)         (host.mjs)
export { VERSION } from "./version.mjs";
export { STAMP } from "./stamp.mjs";
export { configureWarm, LINKS } from "./config.mjs";
export { adoptStats, hookGenerate } from "./adopt.mjs";
export { caughtUp, gpuCaughtUp, whenCaughtUp, MAX_FENCE_FRAMES } from "./gate.mjs";
export { linkJob, linkDone, warmLink, frame, idle, GLSL3, pixiCompile } from "./link.mjs";
export { warmPrograms, warming, warmingCount, poolStats } from "./pool.mjs";
export { warmProgram, warmReady } from "./twin.mjs";
export { afterReadyIdle, canvasRenderer } from "./host.mjs";
