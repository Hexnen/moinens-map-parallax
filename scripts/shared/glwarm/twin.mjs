// moinen-glwarm: ONE PIXI 7 program linked in the background, then compiled by PIXI itself (a program-cache hit). Came from
// moinens-ai-gen's scripts/parallax/gl-warm.mjs warmProgram (2026-12-03), unchanged in behaviour: ai-gen's thick tokens and token
// parallax, Moinen's Map Parallax (through ai-gen's api.parallaxLib.warmProgram) and plus-ultra's slash transition.
// With KHR_parallel_shader_compile a throwaway twin of the program is compiled and linked exactly as PIXI 7's generateProgram will
// (link.mjs linkJob: for GLSL 1 also the relink with the sorted attribute bindings, so both of PIXI's links are cache hits), polled
// once a frame without blocking (linkDone); the browser's program cache then holds it and PIXI's own compile is a cache hit. One
// background link runs per program at a time (six token filters loading together used to link six twins of one program).
import { linkJob, linkDone, frame, pixiCompile, GLSL3 } from "./link.mjs";

const twins = new WeakMap();   // PIXI.Program -> {uid, lives, promise}: the background link of that program now (one at a time)

/**
 * Link a throwaway twin of PIXI program `p` on `gl` in the background while any of `lives` (its callers' live()) holds;
 * -> true linked, false failed (logged) or the context was lost, null every caller gone (stopped polling).
 */
function linkTwin(gl, ext, p, label, lives) {
  const j = linkJob(gl, ext, p);
  const live = () => lives.some((f) => f());
  return (async () => {
    try {
      const linked = async () => {
        if ( !(await linkDone(gl, j.prog, live)) ) return gl.isContextLost?.() ? false : null;
        if ( gl.getProgramParameter(j.prog, gl.LINK_STATUS) ) return true;
        console.warn(`${label} | program link failed`, gl.getProgramInfoLog(j.prog), gl.getShaderInfoLog(j.fs));
        return false;
      };
      let ok = await linked();
      // PIXI 7 links a GLSL 1 program TWICE: then binds its attributes in name order and links again (generateProgram). Without the
      // same second link here that one was a cache miss (the token filter's first pass still blocked 160 ms).
      if ( ok === true && !GLSL3.test(p.vertexSrc) ) { j.relink(j.attribs()); ok = await linked(); }
      return ok;
    } finally { j.drop(); }
  })();
}

/**
 * Link PIXI.Program `p` for `renderer` in the background while `live()` holds.
 *   label    the console prefix of a failed link
 *   noExt    without the extension: "skip" (PIXI compiles it on first use) or "compile" (compile it now, blocking)
 * @returns {Promise<"ready"|"linked"|"compiled"|"noext"|"failed"|"gone">} ready: PIXI had it already; linked: linked in the
 *   background and compiled by PIXI (a cache hit); compiled: no extension, compiled now; noext: no extension, nothing done;
 *   failed: the link (or PIXI's compile) failed, logged; gone: live() turned false
 */
export async function warmProgram(renderer, p, live = () => true, { label = "parallax", noExt = "skip" } = {}) {
  const gl = renderer?.gl, uid = renderer?.CONTEXT_UID;
  if ( !gl || p.glPrograms?.[uid] ) return "ready";
  const ext = gl.getExtension?.("KHR_parallel_shader_compile");
  if ( !ext && noExt !== "compile" ) return "noext";
  if ( ext ) {
    let job = twins.get(p);
    if ( job?.uid === uid ) job.lives.push(live);
    else {
      const lives = [live];
      job = { uid, lives, promise: linkTwin(gl, ext, p, label, lives) };
      twins.set(p, job);
      job.promise.finally(() => { if ( twins.get(p) === job ) twins.delete(p); });
    }
    const ok = await job.promise;
    if ( !live() ) return "gone";
    // joined a link whose earlier callers had all gone (it stopped): start over
    if ( ok === null ) { if ( twins.get(p) === job ) twins.delete(p); return warmProgram(renderer, p, live, { label, noExt }); }
    if ( !ok ) return "failed";
    await frame();
  }
  if ( !live() ) return "gone";
  if ( p.glPrograms?.[uid] ) return ext ? "linked" : "ready";
  try { pixiCompile(renderer, p); }
  catch (e) { console.warn(`${label} | program compile failed`, e); return "failed"; }
  return ext ? "linked" : "compiled";
}

/** A status of warmProgram that leaves the program usable now (PIXI has it). */
export const warmReady = (status) => status === "ready" || status === "linked" || status === "compiled";
