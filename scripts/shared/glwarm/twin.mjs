// moinen-glwarm: ONE PIXI 7 program linked in the background and handed to PIXI only when it is needed and the GPU has caught up.
// Came from moinens-ai-gen's scripts/parallax/gl-warm.mjs warmProgram (2026-12-03); since 1.1.0 (same day) with the gated adoption of
// moinens-map-parallax 0.2.6 (its scripts/program-warm.mjs, now this): ai-gen's thick tokens and token parallax, Moinen's Map Parallax,
// plus-ultra's slash transition.
//
// Before 1.1.0 a throwaway twin was linked in the background and PIXI compiled the program itself one frame later (a program-cache hit):
// that compile is synchronous (compile + link + LINK_STATUS + every uniform location), and on a cold scene load its status query waited
// in the GPU process behind the other modules' links and uploads (ai-gen's token coin 126 ms on a player reload, Map Parallax 117-154 ms).
// Now:
//   - the link starts at once and runs off the main thread (link.mjs linkJob: exactly PIXI 7's generateProgram, GLSL 1 relink too),
//     only its completion polled (COMPLETION_STATUS_KHR: no reads);
//   - the main thread's part waits until the caller needs the program (`ready()`) AND an idle callback AND the GPU has caught up with
//     this context (gate.mjs whenCaughtUp: a fence signalled; the reads at the start of a render, before it issues anything);
//   - then the LINKED program is ADOPTED by PIXI (adopt.mjs: PIXI reads its attributes and uniforms off it, no second compile); only if
//     that fails does PIXI compile it itself (a program-cache hit).
// One background link per program at a time, shared by every caller (six token filters of one program link it once); a link nobody waits
// for any more is freed. PIXI wanting the program before it is handed over finishes THAT link (adopt.mjs hookGenerate).
import { linkJob, frame, idle, pixiCompile } from "./link.mjs";
import { hookGenerate, linkingOf, borrow, borrowLive, release, unborrow } from "./adopt.mjs";
import { whenCaughtUp } from "./gate.mjs";

const links = new Map();       // PIXI.Program -> { uid, job, users, reg, lent? }: the background link of that program now (one at a time)

function share(r, gl, ext, uid, p) {
  let e = links.get(p);
  if ( e && (e.uid !== uid || (e.lent && !borrowLive(e.reg, p, e.lent))) ) { drop(p, e); e = null; }
  if ( !e ) {
    // (a live link of it by another warm-up of the page - the pool, another module's copy: borrowed, never linked twice; adopt.mjs)
    const reg = hookGenerate(r), f = linkingOf(reg, p);
    if ( f ) e = { uid, job: f.job, users: 0, reg, lent: borrow(f) };
    else { e = { uid, job: linkJob(gl, ext, p), users: 0, reg, startAt: performance.now() }; reg?.set(p, e); }
    links.set(p, e);
  }
  e.users++;
  return e;
}
function drop(p, e) {
  if ( e.lent ) unborrow(e.reg, p, e.lent); else release(e.reg, p, e);
  if ( links.get(p) === e ) links.delete(p);
}
function unshare(p, e) { if ( --e.users <= 0 ) drop(p, e); }

/**
 * Link PIXI.Program `p` for `renderer` in the background while `live()` holds; PIXI gets it once `ready()` says it is needed and the GPU
 * has caught up.
 *   label    the console prefix of a failed link
 *   noExt    without the extension: "skip" (PIXI compiles it on first use) or "compile" (compile it now, blocking)
 *   ready    () => boolean: the caller needs the program in PIXI now (default: at once - still after the fence and an idle callback)
 * @returns {Promise<"ready"|"linked"|"compiled"|"noext"|"failed"|"gone">} ready: PIXI had it already; linked: PIXI has it now (adopted,
 *   or compiled by PIXI after the background link); compiled: no extension, compiled now; noext: no extension, nothing done; failed: the
 *   link (or PIXI's compile) failed, logged; gone: live() turned false before PIXI had it
 */
export async function warmProgram(renderer, p, live = () => true, { label = "parallax", noExt = "skip", ready = () => true } = {}) {
  const gl = renderer?.gl, uid = renderer?.CONTEXT_UID;
  const has = () => !!p?.glPrograms?.[uid];
  if ( !gl || !p || has() ) return "ready";
  const compile = (ok) => {
    try { pixiCompile(renderer, p); } catch ( err ) { console.warn(`${label} | program compile failed`, err); return "failed"; }
    return ok;
  };
  const ext = gl.getExtension?.("KHR_parallel_shader_compile");
  if ( !ext ) return noExt === "compile" ? compile("compiled") : "noext";
  let e;
  try { e = share(renderer, gl, ext, uid, p); } catch ( err ) { console.warn(`${label} | program link`, err); return "failed"; }
  const lost = () => !!gl.isContextLost?.();
  // (PIXI has it - another caller, or a first use through hookGenerate; or the caller is gone; or the context)
  const over = () => (has() ? "linked" : !live() ? "gone" : lost() ? "failed" : null);
  // (behind the GPU gate, synchronous: a GLSL 1 program's attribute names read and its relink started -> null, polled again; else the
  // adoption, or "compile": PIXI's own compile is wanted)
  // (a borrowed link its owner freed - an older copy of this library: this caller links the program itself, a new share)
  const lent = () => !!e.lent && !borrowLive(e.reg, p, e.lent);
  const read = () => {
    if ( over() ) return over();
    if ( lent() ) return "again";
    if ( !e.job.advance() ) return null;
    if ( e.job.adopt(renderer) || has() ) return "linked";
    if ( !gl.getProgramParameter(e.job.prog, gl.LINK_STATUS) ) {
      console.warn(`${label} | program link failed`, gl.getProgramInfoLog(e.job.prog), gl.getShaderInfoLog(e.job.fs));
      return "failed";
    }
    return "compile";
  };
  try {
    for ( ;; ) {
      if ( lent() ) { unshare(p, e); e = null; e = share(renderer, gl, ext, uid, p); }
      // the link (and for GLSL 1 the relink PIXI does) off the main thread
      while ( !over() && !lent() && !e.job.poll() ) await frame();
      if ( lent() ) continue;
      // the caller needs it now
      while ( !over() && !ready() ) await frame();
      if ( over() ) return over();
      await idle();
      if ( over() ) return over();
      // the GPU has done what was queued before (gate.mjs: at the start of a render): the reads do not wait behind it
      const st = await whenCaughtUp(renderer, read);
      // (not adopted: PIXI compiles it itself - a program-cache hit - outside the render the gate ran in)
      if ( st === "compile" ) return over() ?? compile("linked");
      if ( st && st !== "again" ) return st;
    }
  } finally { if ( e ) unshare(p, e); }
}

/** A status of warmProgram that leaves the program usable now (PIXI has it). */
export const warmReady = (status) => status === "ready" || status === "linked" || status === "compiled";
