// moinen-glwarm: THE GPU GATE (from moinens-map-parallax 0.2.6 scripts/program-warm.mjs, 2026-12-03). A synchronous GL read of a
// program (its link status, its attributes and uniforms: what an adoption or PIXI's own compile does) waits in the GPU process behind
// every command of the context queued before it - in the busy first seconds of a scene load the other modules' links and uploads:
// 100-1000 ms on a cold page, even for a program whose link is long done. So the reads are made only once a FENCE of the context has
// signalled (the GPU has done what was queued before it). A fence's status is read from the browser's cache, updated off the main
// thread: asking it never blocks. A context without fences (WebGL 1) passes at once.
//
// A fence that signalled says nothing about commands issued AFTER it: a read made later in a frame that rendered meanwhile (the arrival's
// first presented frame uploads the whole scene) waits for that render's commands - a lens adoption waited 593-721 ms that way. So the
// reads of a renderer run in whenCaughtUp: at the START of a render (PIXI's prerender runner, before that render issues anything), once
// a fence placed at the END of an earlier render (postrender) has signalled, or on a poll step between renders (also while the renderer
// does not render at all: a held or stopped ticker, a background tab) once a fence has signalled.
import { frame } from "./link.mjs";

/** Frames a gate waits for its fence at the most (then the reads run anyway: never stuck on a driver that does not signal). */
export const MAX_FENCE_FRAMES = 60;

const open = new WeakMap();     // gl -> { f, n }: the poll-step gate's fence in flight (gpuCaughtUp)

/**
 * One poll step of the gate, never blocking (the link pool: called once a frame). The first call queues a fence and says false; later
 * calls say true once it has signalled (or after MAX_FENCE_FRAMES calls, or the context was lost), freeing it; the next call after a
 * true starts a new fence. No fenceSync (WebGL 1): true at once.
 */
export function gpuCaughtUp(gl) {
  if ( typeof gl?.fenceSync !== "function" ) return true;
  const st = open.get(gl);
  if ( !st ) {
    let f = null;
    try { f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); } catch { f = null; }
    if ( !f ) return true;
    open.set(gl, { f, n: 0 });
    return false;
  }
  let done = gl.isContextLost?.() || ++st.n > MAX_FENCE_FRAMES;
  if ( !done ) { try { done = gl.getSyncParameter(st.f, gl.SYNC_STATUS) === gl.SIGNALED; } catch { done = true; } }
  if ( !done ) return false;
  open.delete(gl);
  if ( !gl.isContextLost?.() ) { try { gl.deleteSync(st.f); } catch { /* gone */ } }
  return true;
}

/**
 * Wait (frame by frame, never blocking) until the GPU has done every command of `gl` queued so far (an own fence, deleted after).
 * -> live() still holds.
 */
export async function caughtUp(gl, live = () => true, maxFrames = MAX_FENCE_FRAMES) {
  if ( typeof gl?.fenceSync !== "function" ) return live();
  let f = null;
  try { f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); } catch { f = null; }
  if ( !f ) return live();
  try {
    gl.flush();
    for ( let i = 0; i < maxFrames && live(); i++ ) {
      await frame();
      if ( gl.isContextLost?.() ) return false;
      if ( gl.getSyncParameter(f, gl.SYNC_STATUS) === gl.SIGNALED ) break;
    }
  } finally { if ( !gl.isContextLost?.() ) gl.deleteSync(f); }
  return live();
}

/** ms between the poll steps of a read gate (besides the start of every render) */
const POLL_MS = 16;
/** ms after a gate passed in which more reads run without a new fence (unless a heavy render came) */
const WARM_MS = 100;
/** a render that held the main thread this long (uploads) gets a fence of its own before the reads */
const HEAVY_MS = 8;
const gates = new WeakMap();    // renderer -> its read gate

function gateOf(r) {
  let g = gates.get(r);
  if ( g ) return g;
  const run = r?.runners, gl = r?.gl;
  if ( !run?.prerender?.add || !run?.postrender?.add || !gl ) return null;
  const fences = typeof gl.fenceSync === "function";
  g = {
    q: [], fence: null, n: 0, last: -Infinity, t0: 0, timer: 0, passAt: -Infinity,
    place() {
      if ( g.fence || !fences ) return;
      try { g.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); g.n = 0; } catch { g.fence = null; }
    },
    passed() {
      if ( !fences || gl.isContextLost?.() ) return true;
      if ( !g.fence ) return false;
      let ok = ++g.n > MAX_FENCE_FRAMES;
      if ( !ok ) { try { ok = gl.getSyncParameter(g.fence, gl.SYNC_STATUS) === gl.SIGNALED; } catch { ok = true; } }
      if ( !ok ) return false;
      try { gl.deleteSync(g.fence); } catch { /* gone */ }
      g.fence = null;
      return true;
    },
    drop() { if ( g.fence ) { try { gl.deleteSync(g.fence); } catch { /* gone */ } g.fence = null; } },
    flushQueue() { g.passAt = performance.now(); const q = g.q.splice(0); for ( const t of q ) t(); },
    // (a render ends: the commands it issued are before this fence. A light render after the fence is let be - its commands are done
    // by the next one; a HEAVY one (uploads: HEAVY_MS of the main thread) gets a new fence after it, the reads wait for it too)
    postrender() {
      const now = performance.now(), heavy = now - g.t0 > HEAVY_MS;
      g.last = now;
      if ( heavy ) g.passAt = -Infinity;
      if ( !g.q.length ) return;
      if ( heavy ) g.drop();
      g.place();
    },
    // (a render starts: nothing of it issued yet - the reads now wait only for what the fence covers)
    prerender() { g.t0 = g.last = performance.now(); if ( g.q.length && g.passed() ) g.flushQueue(); },
    // (between renders - or with none at all: a held or stopped ticker, a background tab - a poll step: a fence placed if there is none,
    // the reads once it has signalled; a light render since then is done by now, a heavy one would have replaced it)
    poll() {
      g.timer = 0;
      if ( !g.q.length ) return;
      if ( !g.fence ) g.place(); else if ( g.passed() ) return g.flushQueue();
      g.timer = setTimeout(g.poll, POLL_MS);
    }
  };
  run.prerender.add(g); run.postrender.add(g);
  gates.set(r, g);
  return g;
}

/**
 * Run `fn` (synchronous GL reads of renderer `r`'s context: an adoption, a relink's attribute names) once the GPU has caught up with that
 * context, at the start of a render or, while there is none, on a poll step (see above); never blocks. A renderer without PIXI's runners
 * (or no renderer): after caughtUp. -> Promise of fn's result (rejects when fn throws)
 */
export function whenCaughtUp(r, fn) {
  const g = gateOf(r);
  if ( !g ) return caughtUp(r?.gl).then(() => fn());
  // (the gate passed a moment ago and no heavy render came since: the GPU is still caught up - the next reads of a long series, an
  // adoption pool's next step, need no new fence)
  if ( !g.q.length && performance.now() - g.passAt < WARM_MS ) return Promise.resolve().then(fn);
  return new Promise((res, rej) => {
    g.q.push(() => { try { res(fn()); } catch ( err ) { rej(err); } });
    if ( !g.timer ) g.timer = setTimeout(g.poll, POLL_MS);
  });
}
