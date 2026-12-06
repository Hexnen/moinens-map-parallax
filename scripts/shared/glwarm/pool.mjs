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
import { adoptStats, hookGenerate, linkingOf, borrow, borrowLive, release, unborrow } from "./adopt.mjs";
import { whenCaughtUp } from "./gate.mjs";
import { linkClock, quietly } from "./clock.mjs";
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
 * came first), PIXI's generateProgram waits for THAT link and adopts it instead of compiling it again (adopt.mjs hookGenerate: each
 * started link is registered there). One not started yet (queued) PIXI compiles.
 */
const shared = new Map();         // Program -> { p, r, job (null while queued), refs, done, reg }
function share(r, gl, ext, p) {
  let e = shared.get(p);
  if ( !e ) { e = { p, r, gl, ext, job: null, refs: 0, done: false, reg: hookGenerate(r), hit() { this.done = true; } }; shared.set(p, e); }
  e.refs++;
  return e;
}
function unshare(p, e) {
  if ( --e.refs > 0 ) return;
  e.done = true;
  // (a borrowed link goes back to its owner; an own one is freed, or left to its borrowers: adopt.mjs ONE LINK PER PROGRAM)
  if ( e.lent ) unborrow(e.reg, p, e.lent); else release(e.reg, p, e);
  if ( shared.get(p) === e ) shared.delete(p);
}

/**
 * THE POOL (stall audit 2026-12-03): a SYNCHRONOUS GL read - adoption reads every attribute and uniform off a program, the GLSL 1
 * relink reads its attributes - waits in the GPU process behind every link still queued there, finished program or not: with a cold
 * scene's ~70 links started at once, one adoption blocked the main thread 2 s on a fresh profile. So the main thread only reads from GL
 * (adopts, relinks) when NO background link runs (1.2.0: or only links running for a while, OLD LINKS below): while links run, the finished ones wait; when none runs, they are adopted (ADOPT_MS
 * per step) and the next links start. Completion is only polled (COMPLETION_STATUS_KHR never waits). Up to 1.2.0 all links
 * started at once (a cap of 6 was tried then: the links took so much longer that the arrival hold ran out and PIXI waited for the lens's
 * link in a frame, 3.2 s - since moinen-maps 0.7.21 the hold waits while its links still move); since 1.3.0 cfg.links() = LINKS (12,
 * config.mjs LINKS IN FLIGHT: a burst held every other module's links behind it) caps the links running at once (then once n finished
 * ones wait, no new link starts).
 */
const ADOPT_MS = 3;             // adoption time per poll step (ms): finished links beyond it are adopted in the next frames
/**
 * OLD LINKS (1.2.0, moinen-maps stall hunt 2026-12-04): "no read while a link runs" let ONE slow link (a big program on a cold D3D11
 * cache: 2-4 s) hold the reads of every finished one - The Warehouse on a fresh profile: 40-50 links finished and waiting from 0.3 s to
 * 4.8 s behind one to three slow links, the GLSL 1 relinks (core's light shaders) started only then, the arrival hold ran to its cap and
 * the release frame waited 450-650 ms for them. Measured there: a read waits for links issued just before it (still queued in the GPU
 * process), not for a link that has been running a while (none of ~70 reads beside links running 400 ms+ took 15 ms). So the finished ones
 * are read once every running link has run cfg.readOld() ms; a read step that still took SLOW_READ_MS goes back to the strict rule for
 * the page (strict: a driver where it does wait).
 */
const SLOW_READ_MS = 25;
/**
 * ANY LINK OF THE PAGE (1.4.0, moinen-maps stall hunt 3, 2026-12-04): the cold world load's first read beside old links still waited
 * 159 ms - for links OTHER code had issued just before it (dice-so-nice in its own context 70 ms before, a map-parallax link 40 ms
 * before): every context of the page shares the GPU process's main thread, and the pool counted only its own links as young. Every
 * program link and shader compile of the page (any context, any module, any copy of this library) now stamps a page-wide clock
 * (clock.mjs; not the pool's own links - young by their start time - nor PIXI's own compile, which reads its status at once); the finished
 * links are read only when nothing was linked or compiled on the page for FOREIGN_MS - unless one has waited FOREIGN_WAIT ms for that
 * already (a page that keeps linking never keeps them for long). First version counted the pool's own links and PIXI's compiles and held
 * for 400 ms / 2 s: on a cold load the pool fell so far behind that the damage's band bake made PIXI link its programs again and wait
 * 1.4-1.6 s for them behind the pool's queued links.
 */
const FOREIGN_MS = 150, FOREIGN_WAIT = 600;
let strict = false;
export const poolStats = { reads: 0, readsBeside: 0, slowest: 0, strict: false, borrowed: 0, heldForeign: 0 };
const READ_WAIT = 1500;         // ms a finished link may wait for its adoption while new links still start
let pumping = false, reading = false;
async function pump() {
  if ( pumping ) return;
  pumping = true;
  try { while ( shared.size ) { await frame(); drive(); } } finally { pumping = false; }
}
/** The entries in flight now: busy (linking), ready (linked, to read), queued (not started). Completion polled only. */
function scan() {
  let busy = 0, young = 0;
  const ready = [], queued = [], old = strict ? Infinity : cfg.readOld() ?? Infinity, now = performance.now();
  for ( const e of shared.values() ) {
    if ( e.done ) continue;
    if ( e.p.glPrograms?.[e.r.CONTEXT_UID] ) { e.done = true; continue; }       // (PIXI has it: compiled itself, or adopted by another way)
    // (a borrowed link that its owner - an older copy of this library - freed: queued again, linked here)
    if ( e.lent && !borrowLive(e.reg, e.p, e.lent) ) { unborrow(e.reg, e.p, e.lent); e.lent = null; e.job = null; }
    if ( !e.job ) { queued.push(e); continue; }
    try { if ( e.job.poll() ) { ready.push(e); e.readyAt ??= performance.now(); } else { busy++; if ( !(now - e.startAt >= old) ) young++; } } catch { e.done = true; }
  }
  // (ANY LINK OF THE PAGE: something linked or compiled on the page just now - unless a finished one has waited FOREIGN_WAIT already)
  if ( !young && ready.length ) {
    const fresh = now - linkClock().last < FOREIGN_MS;
    if ( fresh && !ready.some((e) => now - e.readyAt >= FOREIGN_WAIT) ) { young++; poolStats.heldForeign++; }
  }
  return { busy, ready, queued, young };
}
function drive() {
  // (reads asked for and not made yet: no new link starts meanwhile - it would run in front of them)
  if ( reading ) return;
  const { busy, ready, queued, young } = scan();
  const cap = Math.max(1, cfg.links() ?? Infinity);
  // (finished ones are read only when no link runs: a GL read now would wait for the links still running; and only once the GPU has
  // caught up with the context, at the start of a render (gate.mjs whenCaughtUp): the reads would wait behind everything else queued -
  // a scene's uploads, other modules' work; beside links that have run cfg.readOld() ms already: OLD LINKS above)
  if ( ready.length && !young ) {
    reading = true;
    whenCaughtUp(ready[0].r, readStep).catch(() => {}).finally(() => { reading = false; });
    return;
  }
  // (new links keep starting while fewer than `cap` finished ones wait and none has waited READ_WAIT ms; then the running ones are let
  // finish, so the waiting ones get read: a stream of new warm-ups never keeps the finished ones waiting for ever)
  if ( ready.length >= cap || ready.some((e) => performance.now() - e.readyAt > READ_WAIT) ) return;
  start(queued, busy, cap);
}
function start(queued, busy, cap) {
  for ( const e of queued ) {
    if ( busy >= cap ) break;
    // (another warm-up of the page - another module's copy of this library, or the single-program warm - links it already: borrowed,
    // not linked a second time; adopt.mjs ONE LINK PER PROGRAM)
    const f = linkingOf(e.reg, e.p);
    if ( f && f !== e ) { e.job = f.job; e.lent = borrow(f); e.startAt = f.startAt ?? performance.now(); poolStats.borrowed++; busy++; continue; }
    try { e.job = quietly(() => linkJob(e.gl, e.ext, e.p)); e.startAt = performance.now(); e.reg?.set(e.p, e); busy++; } catch { e.done = true; }
  }
}
/** The reads (synchronous, behind the GPU gate): adoptions and the GLSL 1 programs' attribute names, ADOPT_MS a step; then the next links. */
function readStep() {
  let { busy, ready, queued, young } = scan(), waiting = 0;
  if ( young || !ready.length ) return;
  const beside = busy > 0;
  const cap = Math.max(1, cfg.links() ?? Infinity);
  // (all the reads first - the adoptions, the GLSL 1 programs' attribute names - then the relinks those need, which run links again)
  const t0 = performance.now(), re = [];
  for ( const e of ready ) {
    if ( re.length >= cap || performance.now() - t0 > ADOPT_MS ) { waiting++; continue; }
    try { const n = e.job.names(); if ( n ) { re.push([e, n]); continue; } e.job.advance(); e.job.adopt(e.r); } catch { /* PIXI compiles it (warmList) */ }
    e.done = true;
  }
  const took = performance.now() - t0;
  poolStats.reads++; if ( beside ) poolStats.readsBeside++; poolStats.slowest = Math.max(poolStats.slowest, took);
  if ( beside && took > SLOW_READ_MS ) strict = poolStats.strict = true;
  for ( const [e, n] of re ) { try { quietly(() => e.job.relink(n)); e.startAt = performance.now(); if ( e.lent ) e.lent.startAt = e.startAt; busy++; } catch { e.done = true; } }
  if ( !waiting ) start(queued, busy, cap);
}

async function warmList(r, gl, uid, ext, cold, live) {
  const pixi = (p) => { try { pixiCompile(r, p); } catch { /* compiled on first use */ } };
  if ( ext ) {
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
