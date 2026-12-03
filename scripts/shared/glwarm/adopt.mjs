// moinen-glwarm: ADOPTION (moinen-maps zz-arrival, 2026-11-28). A program linked in the background is handed to PIXI's own
// ShaderSystem.generateProgram with its compile and link calls answered by the finished program, so PIXI reads the attributes,
// uniforms and locations off it exactly as it does off its own link - the same GLProgram, with no second compile.

/** Adoptions so far: n done, ms spent, failed, waited (PIXI wanted a program whose link still ran: finish + adopt). */
export const adoptStats = { n: 0, ms: 0, failed: 0, waited: 0 };

/**
 * PIXI's own ShaderSystem.generateProgram for program `p`, its GL calls served by the program already linked (`prog` from shaders `vs`,
 * `fs`): createShader / createProgram hand those out, shaderSource / compileShader / attachShader / linkProgram / bindAttribLocation are
 * done already (the same sources, the same sorted bindings and relink, link.mjs linkJob), deleteShader waits for drop(); every other call
 * (the link status, the active attributes and uniforms, their locations) goes to the real context. The result is what PIXI's own compile
 * makes, stored where it stores it (any wrapper of generateProgram still runs). -> true when adopted.
 */
export function adoptProgram(r, p, prog, vs, fs) {
  const S = r.shader, real = S.gl, t0 = performance.now();
  const shaders = [vs, fs]; let si = 0;
  const served = {
    createShader: () => shaders[si++] ?? null, shaderSource: () => {}, compileShader: () => {},
    createProgram: () => prog, attachShader: () => {}, linkProgram: () => {}, bindAttribLocation: () => {}, deleteShader: () => {},
    transformFeedbackVaryings: () => {}
  };
  const proxy = new Proxy(real, { get(t, k) { if ( k in served ) return served[k]; const v = t[k]; return typeof v === "function" ? v.bind(t) : v; } });
  let ok = false;
  try {
    S.gl = proxy;
    (S._mmGenerate ?? S.generateProgram).call(S, { program: p });
    ok = !!p.glPrograms?.[r.CONTEXT_UID] && si === 2;
  } catch { ok = false; } finally { S.gl = real; }
  if ( !ok ) { if ( p.glPrograms ) delete p.glPrograms[r.CONTEXT_UID]; adoptStats.failed++; return false; }
  adoptStats.n++; adoptStats.ms += performance.now() - t0;
  return true;
}
