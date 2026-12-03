// The background link of this module's PIXI programs (the map filter, the tile filters, the depth preview), on the shared
// moinen-glwarm library (scripts/shared/glwarm/, vendored byte-identically from Data/dev-shared/moinen-glwarm: never edit it
// here, run its sync.mjs).
//
// Stall fix 2026-12-03 (dev/stall-load.mjs): until now this was ai-gen's api.parallaxLib.warmProgram (glwarm's twin: a throwaway
// twin linked in the background, then PIXI's own compile one frame later). That compile is synchronous (compile + link +
// LINK_STATUS + every uniform location), and it ran as soon as the twin was linked - in the middle of a cold scene load, when the
// GPU process still works through the other modules' links and uploads: its status query waited there 117-154 ms (cold GM page,
// The Warehouse / ZZ-sd-warehouse, lane 20). Now:
//   - the link still starts at once and runs off the main thread (glwarm linkJob, only its completion polled: no reads);
//   - the main thread's part waits until the caller needs the program (`ready()`: the map filter when its depth is uploaded,
//     the tiles once the view is live) AND until the GPU has caught up with this context (a fence of this context signalled:
//     the commands queued before it are done) AND an idle callback;
//   - then the LINKED program is adopted by PIXI (glwarm adoptProgram: PIXI reads its attributes and uniforms off it, no
//     second compile or link); only if that fails does PIXI compile it itself (a program-cache hit).
// One background link per program at a time, shared by every caller (the preview and the tiles warm the same tile program).
import { linkJob, frame, idle } from "./shared/glwarm/index.mjs";
import { pixiCompile } from "./shared/glwarm/link.mjs";

const MAX_FENCE_FRAMES = 60;   // at most this many frames waiting for the GPU to catch up (then the reads run anyway)
const links = new Map();       // PIXI.Program -> {uid, job, users}

/**
 * Wait (frame by frame, never blocking) until the GPU has done every command of `gl` queued so far: a fence's status is read
 * from the browser's cache, which is updated off the main thread. -> live() still holds.
 */
export async function caughtUp(gl, live, maxFrames = MAX_FENCE_FRAMES) {
  if (typeof gl?.fenceSync !== "function") return live();
  const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!f) return live();
  try {
    gl.flush();
    for (let i = 0; i < maxFrames && live(); i++) {
      await frame();
      if (gl.isContextLost?.()) return false;
      if (gl.getSyncParameter(f, gl.SYNC_STATUS) === gl.SIGNALED) break;
    }
  } finally { if (!gl.isContextLost?.()) gl.deleteSync(f); }
  return live();
}

function share(gl, ext, uid, p) {
  let e = links.get(p);
  if (e && e.uid !== uid) { e.job.drop(); links.delete(p); e = null; }
  if (!e) { e = { uid, job: linkJob(gl, ext, p), users: 0 }; links.set(p, e); }
  e.users++;
  return e;
}
function unshare(p, e) {
  if (--e.users > 0) return;
  e.job.drop();
  if (links.get(p) === e) links.delete(p);
}

/**
 * Link PIXI program `p` for `renderer` in the background while `live()` holds; PIXI gets it once `ready()` says it is needed
 * and the GPU has caught up. Without KHR_parallel_shader_compile nothing is done (PIXI compiles it on first use, as ever).
 * @returns {Promise<boolean>} PIXI has the program now
 */
export async function warmProgram(renderer, p, live = () => true, { ready = () => true } = {}) {
  const gl = renderer?.gl, uid = renderer?.CONTEXT_UID;
  const has = () => !!p?.glPrograms?.[uid];
  if (!gl || !p || has()) return has();
  const ext = gl.getExtension?.("KHR_parallel_shader_compile");
  if (!ext) return false;
  let e;
  try { e = share(gl, ext, uid, p); } catch (err) { console.warn("moinens-map-parallax | program link", err); return false; }
  try {
    for (;;) {
      // the link (and for GLSL 1 the relink PIXI does) off the main thread
      while (live() && !has() && !gl.isContextLost?.() && !e.job.poll()) await frame();
      // the caller needs it now, and the GPU has done what was queued before (the reads below then do not wait behind it)
      while (live() && !has() && !ready()) await frame();
      if (!live() || has() || gl.isContextLost?.()) return has();
      if (!(await caughtUp(gl, live))) return has();
      await idle();
      if (!live() || has() || gl.isContextLost?.()) return has();
      // (a GLSL 1 program: its attribute names read and the relink started; polled again. Ours are GLSL 3: done at once)
      if (e.job.advance()) break;
    }
    if (e.job.adopt(renderer)) return true;
    if (has()) return true;
    try { pixiCompile(renderer, p); } catch (err) { console.warn("moinens-map-parallax | program compile failed", err); }
    return has();
  } finally { unshare(p, e); }
}
