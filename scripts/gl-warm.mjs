// Background link of the filter's program (the pattern of moinen-maps gl-warm.mjs / load-warm.mjs): with
// KHR_parallel_shader_compile a throwaway twin of the program is compiled and linked exactly as PIXI 7's generateProgram will,
// polled once a frame without blocking; the browser's program cache then holds it and PIXI's own compile is a cache hit. Without
// the extension (or on failure) the first use compiles it, as PIXI always does.

const frame = () => new Promise((res) => {
  let t = 0; const id = requestAnimationFrame(() => { clearTimeout(t); res(); });
  t = setTimeout(() => { cancelAnimationFrame(id); res(); }, 50);
});

/** Link `p` (a PIXI.Program) in the background while `live()`; then let PIXI compile it (a cache hit). @returns {Promise<boolean>} linked by us */
export async function warmProgram(renderer, p, live) {
  const gl = renderer?.gl, uid = renderer?.CONTEXT_UID;
  if (!gl || p.glPrograms?.[uid]) return true;
  const ext = gl.getExtension("KHR_parallel_shader_compile");
  if (!ext) return false;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const vs = sh(gl.VERTEX_SHADER, p.vertexSrc), fs = sh(gl.FRAGMENT_SHADER, p.fragmentSrc), prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  try {
    while (live() && !gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR)) await frame();
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn("moinens-map-parallax | program link failed", gl.getProgramInfoLog(prog), gl.getShaderInfoLog(fs));
      return false;
    }
  } finally { gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs); }
  if (!live()) return false;
  await frame();
  if (!live() || p.glPrograms?.[uid]) return true;
  try { renderer.shader.bind(new PIXI.Shader(p, {}), true); renderer.shader.reset(); } catch { /* compiled on first use */ }
  return true;
}
