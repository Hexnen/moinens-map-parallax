// moinen-glwarm: THE LINK POOL - many PIXI programs pre-warmed at once and ADOPTED by PIXI (moinen-maps' fire, weather, arrival,
// load warm-up and firing presets). Came from moinen-maps' scripts/gl-warm.mjs (2026-12-03), unchanged in behaviour.
//
// With KHR_parallel_shader_compile each program is first compiled and linked off the main thread EXACTLY as PIXI 7's generateProgram
// will (link.mjs linkJob), polled once a frame, and then ADOPTED (adopt.mjs): no second compile. A program whose link failed, or that
// uses transform feedback, is left to PIXI (its error log as ever). Without the extension: one plain PIXI compile per idle callback.
// Programs PIXI has already compiled are skipped. One background link per program is shared by every warm-up that asks for it at
// once, and PIXI wanting a program whose link is still running waits for that link and adopts it (hookGenerate) instead of compiling
// it a second time. configureWarm({ adopt: () => false }) goes back to the throwaway twin (A/B).
import { cfg } from "./config.mjs";
import { frame, idle, linkJob, pixiCompile } from "./link.mjs";
import { adoptStats } from "./adopt.mjs";
import { canvasRenderer } from "./host.mjs";

/** Programs being warmed now (any caller): a first use may skip its own eager compile (warming), an arrival waits for them. */
const inFlight = new Map();       // Program -> count of warm-ups that hold it
export const warming = (p) => inFlight.has(p);
export const warmingCount = () => inFlight.size;
const hold = (list, d) => { for ( const p of list ) { const n = (inFlight.get(p) ?? 0) + d; if ( n > 0 ) inFlight.set(p, n); else inFlight.delete(p); } };

/**
 * Pre-warm the PIXI programs `list` on renderer `r` (default: the Foundry canvas's) while `live()` holds. With KHR_parallel_shader_compile their background links run in
 * parallel in the GPU process (on a program-cache miss ten programs one after another took ~14 s; the link pool below); each one that
 * finishes is adopted by PIXI (no second compile); one that could not be adopted is compiled by PIXI, one per poll step (a cache hit).
 * Without the extension: one plain PIXI compile per idle callback. Resolves when done (or no longer live).
 */
export async function warmPrograms(list, live, r = canvasRenderer()) {
  const gl = r.gl, uid = r.CONTEXT_UID;
  const ext = gl?.getExtension?.("KHR_parallel_shader_compile");
  const cold = [...new Set(list)].filter((p) => p && !p.glPrograms?.[uid]);
  hold(cold, 1);
  try { await warmList(r, gl, uid, ext, cold, live); } finally { hold(cold, -1); }
}

/**
 * ONE background link per program, shared by every warm-up that asks for it (before, each started its own twin, so the GPU process
 * linked the same big program two or three times over). And when PIXI wants a program whose link is still running (its first draw
 * came first), PIXI's generateProgram waits for THAT link and adopts it (finish + adopt) instead of compiling it again from the start
 * (a lens program PIXI compiled itself while its twin was half done held one frame 4.5 s). One not started yet (queued) PIXI compiles.
 * The hook is marked S._mmGenerate (one per renderer: another copy of this library finds it there and leaves it).
 */
const shared = new Map();         // Program -> { p, r, job (null while queued), refs, done }
function hookGenerate(r) {
  const S = r.shader;
  if ( !S || S._mmGenerate || typeof S.generateProgram !== "function" ) return;
  const own = S.generateProgram;
  S._mmGenerate = own;
  S.generateProgram = function (shader) {
    const e = shared.get(shader?.program);
    if ( e?.job && !e.job.kept && cfg.adopt() ) {
      try { e.job.finish(); if ( e.job.adopt(r) ) { e.done = true; adoptStats.waited++; return shader.program.glPrograms[r.CONTEXT_UID]; } } catch { /* PIXI's own compile */ }
    }
    return own.call(this, shader);
  };
}
function share(r, gl, ext, p) {
  let e = shared.get(p);
  if ( !e ) { e = { p, r, gl, ext, job: null, refs: 0, done: false }; shared.set(p, e); }
  e.refs++;
  return e;
}
function unshare(p, e) { if ( --e.refs > 0 ) return; e.done = true; e.job?.drop(); if ( shared.get(p) === e ) shared.delete(p); }

/**
 * THE POOL (stall audit 2026-12-03): a SYNCHRONOUS GL read - adoption reads every attribute and uniform off a program, the GLSL 1
 * relink reads its attributes - waits in the GPU process behind every link still queued there, finished program or not: with a cold
 * scene's ~70 links started at once, one adoption blocked the main thread 2 s on a fresh profile. So the main thread only reads from GL
 * (adopts, relinks) when NO background link runs: while links run, the finished ones wait; when none runs, they are adopted (ADOPT_MS
 * per step) and the next links start. Completion is only polled (COMPLETION_STATUS_KHR never waits). All links start at once by default
 * (a cap of 6 was tried: the links took so much longer that the arrival hold ran out and PIXI waited for the lens's link in a frame,
 * 3.2 s); cfg.links() = n caps the links running at once (then once n finished ones wait, no new link starts).
 */
const ADOPT_MS = 3;             // adoption time per poll step (ms): finished links beyond it are adopted in the next frames
const READ_WAIT = 1500;         // ms a finished link may wait for its adoption while new links still start
let pumping = false;
async function pump() {
  if ( pumping ) return;
  pumping = true;
  try { while ( shared.size ) { await frame(); drive(); } } finally { pumping = false; }
}
function drive() {
  let busy = 0, waiting = 0;
  const ready = [], queued = [];
  for ( const e of shared.values() ) {
    if ( e.done ) continue;
    if ( e.p.glPrograms?.[e.r.CONTEXT_UID] ) { e.done = true; continue; }       // (PIXI has it: compiled itself, or adopted by another way)
    if ( !e.job ) { queued.push(e); continue; }
    try { if ( e.job.poll() ) { ready.push(e); e.readyAt ??= performance.now(); } else busy++; } catch { e.done = true; }
  }
  const cap = Math.max(1, cfg.links() ?? Infinity);
  // (finished ones are read only when no link runs: a GL read now would wait for the links still running)
  if ( ready.length && !busy ) {
    // (all the reads first - the adoptions, the GLSL 1 programs' attribute names - then the relinks those need, which run links again)
    const t0 = performance.now(), re = [];
    for ( const e of ready ) {
      if ( re.length >= cap || performance.now() - t0 > ADOPT_MS ) { waiting++; continue; }
      try { const n = e.job.names(); if ( n ) { re.push([e, n]); continue; } e.job.advance(); e.job.adopt(e.r); } catch { /* PIXI compiles it (warmList) */ }
      e.done = true;
    }
    for ( const [e, n] of re ) { try { e.job.relink(n); busy++; } catch { e.done = true; } }
    if ( waiting || busy ) return;
  }
  // (new links keep starting while fewer than `cap` finished ones wait and none has waited READ_WAIT ms; then the running ones are let
  // finish, so the waiting ones get read: a stream of new warm-ups never keeps the finished ones waiting for ever)
  else if ( ready.length >= cap || ready.some((e) => performance.now() - e.readyAt > READ_WAIT) ) return;
  for ( const e of queued ) {
    if ( busy >= cap ) break;
    try { e.job = linkJob(e.gl, e.ext, e.p); busy++; } catch { e.done = true; }
  }
}

async function warmList(r, gl, uid, ext, cold, live) {
  const pixi = (p) => { try { pixiCompile(r, p); } catch { /* compiled on first use */ } };
  if ( ext ) {
    hookGenerate(r);
    const mine = [];
    try {
      for ( const p of cold ) { try { mine.push([p, share(r, gl, ext, p)]); } catch { /* compiled on first use */ } }
      drive(); pump();                             // (the first links start now, not a frame later)
      let open = mine;
      while ( live() && open.length ) {
        open = open.filter(([p, e]) => !e.done && !p.glPrograms?.[uid]);
        if ( open.length ) await frame();
      }
    } finally { for ( const [p, e] of mine ) unshare(p, e); }
  }
  for ( const p of cold ) {
    if ( !live() ) return;
    if ( p.glPrograms?.[uid] ) continue;
    await (ext ? frame() : idle());
    if ( !live() || p.glPrograms?.[uid] ) continue;
    pixi(p);
  }
}
