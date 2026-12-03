// node dev/test-program-warm.mjs — scripts/program-warm.mjs (stall fix 2026-12-03) on a fake WebGL2 context: the link starts at
// once and only its completion is polled; PIXI gets the program (adopted, no second compile) only once the caller needs it AND a
// fence of the context has signalled; two callers share one link; without KHR_parallel_shader_compile nothing is done.
import assert from "node:assert/strict";
import { warmProgram, caughtUp } from "../scripts/program-warm.mjs";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

/** A fake context: links finish after `linkPolls` completion polls; fences after `fencePolls` status reads; every call logged. */
function fakeGl({ ext = true, linkPolls = 2, fencePolls = 2 } = {}) {
  const log = [];
  const gl = {
    log, COMPLETION_STATUS_KHR: 0x91b1, LINK_STATUS: 0x8b82, VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, SYNC_GPU_COMMANDS_COMPLETE: 3, SYNC_STATUS: 4, SIGNALED: 5,
    ACTIVE_ATTRIBUTES: 6,
    getExtension: (k) => (ext && k === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: 0x91b1 } : null),
    createShader: (ty) => ({ ty }), shaderSource() {}, compileShader: () => log.push("compile"), createProgram: () => ({ polls: 0 }),
    attachShader() {}, linkProgram: () => log.push("link"), deleteProgram: () => log.push("deleteProgram"), deleteShader() {},
    getProgramParameter(p, k) {
      if (k === 0x91b1) { log.push("poll"); return ++p.polls >= linkPolls; }
      log.push(k === 0x8b82 ? "LINK_STATUS" : "read"); return k === 0x8b82 ? true : 0;
    },
    fenceSync: () => { log.push("fence"); return { reads: 0 }; }, flush() {}, deleteSync: () => log.push("deleteSync"),
    getSyncParameter: (f) => { log.push("syncStatus"); return ++f.reads >= fencePolls ? 5 : 0; },
    isContextLost: () => false
  };
  return gl;
}
/** A fake PIXI renderer: generateProgram asks the (proxied) context for two shaders and a program, as PIXI 7's does. */
function fakeRenderer(gl) {
  const S = { gl, generateProgram({ program }) { const g = this.gl; g.createShader(1); g.createShader(2); g.createProgram(); g.getProgramParameter({}, gl.LINK_STATUS); (program.glPrograms ??= {})[7] = { adopted: true }; } };
  return { gl, CONTEXT_UID: 7, shader: S };
}
const prog = () => ({ vertexSrc: "#version 300 es\nvoid main(){}", fragmentSrc: "#version 300 es\nvoid main(){}", glPrograms: {} });

await t("no extension: nothing is done (PIXI compiles on first use)", async () => {
  const gl = fakeGl({ ext: false }), p = prog();
  assert.equal(await warmProgram(fakeRenderer(gl), p), false);
  assert.deepEqual(gl.log, []);
});

await t("the link starts at once, PIXI's reads wait for ready() and a signalled fence, then the linked program is adopted", async () => {
  const gl = fakeGl(), p = prog();
  let need = false;
  const P = warmProgram(fakeRenderer(gl), p, () => true, { ready: () => need });
  assert.deepEqual(gl.log.filter((x) => x !== "poll"), ["compile", "compile", "link"], "compile + link started in the calling task, only completion polled");
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!gl.log.includes("fence") && !gl.log.includes("LINK_STATUS"), "not needed yet: only completion polls");
  assert.ok(gl.log.filter((x) => x === "poll").length >= 2);
  need = true;
  assert.equal(await P, true);
  const i = gl.log.indexOf("fence"), j = gl.log.lastIndexOf("syncStatus"), k = gl.log.indexOf("LINK_STATUS");
  assert.ok(i > 0 && j > i && k > j, `reads only after the fence signalled: ${gl.log.join(",")}`);
  assert.equal(gl.log.filter((x) => x === "compile").length, 2, "no second compile (adopted)");
  assert.ok(p.glPrograms[7].adopted);
  assert.ok(!gl.log.includes("deleteProgram"), "an adopted program is PIXI's: not deleted");
});

await t("two callers share one link; a caller gone before the program is needed adopts nothing", async () => {
  const gl = fakeGl(), p = prog(), r = fakeRenderer(gl);
  let alive = true;
  const A = warmProgram(r, p, () => alive, { ready: () => false });
  const B = warmProgram(r, p, () => true);
  assert.equal(gl.log.filter((x) => x === "link").length, 1, "one link for both");
  assert.equal(await B, true);
  alive = false;
  assert.equal(await A, true, "A sees PIXI has it");
  assert.equal(gl.log.filter((x) => x === "compile").length, 2);
  const gone = prog(), gl2 = fakeGl(), r2 = fakeRenderer(gl2);
  let live2 = true;
  const C = warmProgram(r2, gone, () => live2, { ready: () => false });
  await new Promise((res) => setTimeout(res, 120));
  live2 = false;
  assert.equal(await C, false);
  assert.ok(!gl2.log.includes("LINK_STATUS") && gl2.log.includes("deleteProgram"), "nothing read, the twin freed");
});

await t("caughtUp: waits for the fence, deletes it; no fenceSync (WebGL 1): at once", async () => {
  const gl = fakeGl({ fencePolls: 3 });
  assert.equal(await caughtUp(gl, () => true), true);
  assert.deepEqual(gl.log, ["fence", "syncStatus", "syncStatus", "syncStatus", "deleteSync"]);
  assert.equal(await caughtUp({}, () => true), true);
});

console.log(`test-program-warm: ${n} passed`);
