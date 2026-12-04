// moinen-glwarm: ONE program's background compile + link (KHR_parallel_shader_compile), the poll steps, and PIXI's own compile.
// Shared by both warm-ups of the library: the link pool (pool.mjs: moinen-maps' fire / weather / arrival / presets, adopted by
// PIXI) and the single-program warm (twin.mjs: ai-gen's thick tokens / token parallax, Map Parallax, plus-ultra's slash), and the
// raw-WebGL2 wait (linkDone: ai-gen's ParallaxRenderer.createAsync). Came from moinen-maps' scripts/gl-warm.mjs (linkJob, frame,
// idle, warmLink) and moinens-ai-gen's scripts/parallax/gl-warm.mjs (linkDone, the GLSL 1 relink of the twin) on 2026-12-03.
// Uses the page globals requestAnimationFrame / requestIdleCallback / PIXI only when called.
import { cfg } from "./config.mjs";
import { adoptProgram } from "./adopt.mjs";

/**
 * One poll step: the next painted frame, or `ms` (50), whichever comes first - a background tab gets no requestAnimationFrame at all
 * (Chrome), so a frame-only poll stalled the whole warm-up (and with it the first fire display) until the tab was fronted.
 */
export const frame = (ms = 50) => new Promise((res) => {
  let id = null;
  const t = setTimeout(() => { if ( id != null ) globalThis.cancelAnimationFrame?.(id); res(); }, ms);
  try { id = globalThis.requestAnimationFrame?.(() => { clearTimeout(t); res(); }) ?? null; } catch { /* no frames here */ }
});
/** An idle callback (at most 1 s away), or a timer where there is none. */
export const idle = () => new Promise((res) => (globalThis.requestIdleCallback ?? setTimeout)(() => res(), { timeout: 1000 }));

/** PIXI 7's own test of a GLSL 3 program (ShaderSystem.generateProgram): anything else is GLSL 1, linked twice by PIXI. */
export const GLSL3 = /^[ \t]*#[ \t]*version[ \t]+300[ \t]+es[ \t]*$/m;

/** PIXI's own compile of program `p` on renderer `r` (a shader bound once; a program-cache hit after a background link). Throws on failure. */
export function pixiCompile(r, p) { r.shader.bind(new PIXI.Shader(p, {}), true); r.shader.reset(); }

/**
 * Start one PIXI program's background compile + link, the way PIXI 7's generateProgram does it (the same sources, the same link; for
 * GLSL 1 the sorted attribute bindings and the relink). Never blocks except where named. `ext` = the KHR_parallel_shader_compile object.
 *   poll()      is the link running now done? (COMPLETION_STATUS_KHR only)
 *   names()     after poll() said done, a GLSL 1 program's first link: its attribute names, sorted (sync reads), else null
 *   attribs()   the linked program's attribute names, sorted (gl_ built-ins left out; sync reads, no status check)
 *   relink(n)   the GLSL 1 relink with those bindings (no reads): a link runs again
 *   advance()   after poll() said done: the relink (false: a link runs again), else true (finished)
 *   step()      poll + advance: true when finished (or failed)
 *   finish()    finish NOW, blocking (PIXI wants the program this frame): the rest of the link is waited for, no second compile
 *   adopt(r)    the finished program becomes PIXI's (renderer `r`, adopt.mjs): true when adopted
 *   drop()      frees the GL objects (an adopted program stays: PIXI owns it); once (`dropped`)
 *   prog        the GL program
 */
export function linkJob(gl, ext, p) {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const vs = sh(gl.VERTEX_SHADER, p.vertexSrc), fs = sh(gl.FRAGMENT_SHADER, p.fragmentSrc), prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  let stage = GLSL3.test(p.vertexSrc) ? 1 : 0, over = false, kept = false;
  const poll = () => over || !!gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR);
  const names = () => (over || stage !== 0 || !gl.getProgramParameter(prog, gl.LINK_STATUS) ? null : attribs());
  const attribs = () => {
    const out = [];
    for ( let i = 0, n = gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES); i < n; i++ ) {
      const a = gl.getActiveAttrib(prog, i);
      if ( a && !a.name.startsWith("gl_") ) out.push(a.name);
    }
    return out.sort((a, b) => (a > b ? 1 : -1));
  };
  const relink = (list) => { list.forEach((name, i) => gl.bindAttribLocation(prog, i, name)); gl.linkProgram(prog); stage = 1; };
  const advance = () => {
    if ( over ) return true;
    const n = names();
    if ( n ) { relink(n); return false; }
    return (over = true);
  };
  const step = () => (poll() ? advance() : false);
  const finish = () => { if ( !over && !advance() ) over = true; };
  const adopt = (r) => {
    if ( !over || kept || !cfg.adopt() ) return false;
    const uid = r.CONTEXT_UID;
    if ( r.gl !== gl || p.glPrograms?.[uid] || p.extra?.transformFeedbackVaryings ) return false;
    if ( !gl.getProgramParameter(prog, gl.LINK_STATUS) ) return false;
    kept = adoptProgram(r, p, prog, vs, fs);
    return kept;
  };
  let dropped = false;
  const drop = () => { if ( dropped ) return; dropped = over = true; if ( !kept ) gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs); };
  return { prog, vs, fs, step, poll, names, attribs, relink, advance, finish, adopt, drop, get kept() { return kept; }, get dropped() { return dropped; } };
}

/** One program compiled and linked in the background (linkJob), polled to the end while `live()` holds, then freed. */
export async function warmLink(gl, p, live) {
  const ext = gl?.getExtension?.("KHR_parallel_shader_compile");
  if ( !ext ) return idle();
  const j = linkJob(gl, ext, p);
  try { while ( live() && !j.step() ) await frame(); } finally { j.drop(); }
}

/**
 * Wait, one painted frame at a time, until program `prog` of a raw WebGL(2) context `gl` has finished compiling and linking in the
 * background (KHR_parallel_shader_compile). Nothing here blocks the page: only COMPLETION_STATUS_KHR is asked, the first time a frame
 * later (not in the task that started the link: ANGLE resolves part of it on the main thread).
 * @returns {Promise<boolean>} true: done (or no extension: the caller's next status query compiles, as before); false: live() turned
 *   false or the context was lost meanwhile (also lost AND restored between two polls: the program belongs to the dead context, WebGL
 *   answers null for it)
 */
export async function linkDone(gl, prog, live = () => true) {
  const ext = gl?.getExtension?.("KHR_parallel_shader_compile");
  if ( !ext ) return live();
  let st;
  do await frame(); while ( live() && !gl.isContextLost?.() && !(st = gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR)) && st !== null );
  return live() && !gl.isContextLost?.() && st !== null;
}
