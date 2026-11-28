// The map parallax filter on the scene background (canvas.primary.background), in Foundry's own PIXI 7 context, and the depth
// texture uploaded in strips. The pattern is ai-gen's token parallax filter (token-parallax.mjs: a filter on a PrimarySpriteMesh,
// calculateSpriteMatrix for the texture uv); the shader is ai-gen's ray search (parallax-gl / token-core TOKEN_FS: linear steps
// from the top + bisections), reworked for a whole map driven by the camera (core.mjs, proposal §2 A):
//   - the lean L(s) = k zoom (s - c), capped, is per screen pixel; ground pixels never move (focus = ground);
//   - the march runs only over the map's own height range [hMin, hMax] and its step count is per pixel (pixels near the
//     screen centre barely move and take few steps);
//   - the colour is read from the filter's INPUT (the background exactly as Foundry / other modules drew it) wherever the
//     shifted point is on screen, and from the map texture itself (mipmapped) only for the thin band whose source lies off
//     screen; the output alpha is the input's alpha (the background's silhouette never changes).
// GLSL ES 3.00 (PIXI 7 compiles `#version 300 es` programs as they are on WebGL2).
import { MAX_STEPS, BISECT } from "./core.mjs";

export const VS = `#version 300 es
in vec2 aVertexPosition;
uniform mat3 projectionMatrix;
uniform vec4 inputSize;
uniform vec4 outputFrame;
uniform mat3 otherMatrix;
out vec2 vTextureCoord;
out vec2 vMapUv;
out vec2 vScreen;
void main(void){
  vec2 position = aVertexPosition * max(outputFrame.zw, vec2(0.0)) + outputFrame.xy;
  gl_Position = vec4((projectionMatrix * vec3(position, 1.0)).xy, 0.0, 1.0);
  vTextureCoord = aVertexPosition * (outputFrame.zw * inputSize.zw);
  vMapUv = (otherMatrix * vec3(vTextureCoord, 1.0)).xy;
  vScreen = position;
}`;

export const FS = `#version 300 es
precision highp float;
in vec2 vTextureCoord;
in vec2 vMapUv;
in vec2 vScreen;
out vec4 fragColor;
uniform sampler2D uSampler;   // the background as drawn (premultiplied)
uniform sampler2D uDepth;     // R8 heights at map uv (1 = near)
uniform sampler2D uMap;       // the background texture (off-screen sources only)
uniform vec4 inputSize;
uniform vec4 inputClamp;
uniform vec4 uS2U;            // screen px delta -> map uv delta: du = x dx + z dy, dv = y dx + w dy
uniform vec2 uCenter;         // screen centre (px)
uniform float uKZ;            // k * zoom (* fade)
uniform float uCap;           // lean cap (screen px)
uniform float uGround;
uniform float uHMin;
uniform float uHMax;
uniform float uTexPerPx;      // depth texels per screen px
uniform float uMaxSteps;

float H(vec2 uv){ return textureLod(uDepth, uv, 0.0).r; }
vec2 uvOf(vec2 d){ return vMapUv + vec2(uS2U.x * d.x + uS2U.z * d.y, uS2U.y * d.x + uS2U.w * d.y); }

void main(void){
  // (derivatives before any branch: later reads sit in non-uniform control flow; the input and depth have no mipmaps)
  vec2 gx = dFdx(vMapUv), gy = dFdy(vMapUv);
  vec4 orig = textureLod(uSampler, vTextureCoord, 0.0);
  if (orig.a <= 0.0) { fragColor = orig; return; }
  vec2 L = uKZ * (vScreen - uCenter);
  float m = length(L);
  if (m > uCap) { L *= uCap / m; m = uCap; }
  float travel = m * (uHMax - uHMin);
  if (travel < 0.05) { fragColor = orig; return; }
  float n = clamp(ceil(travel * uTexPerPx / 1.5) + 3.0, 3.0, uMaxSteps);
  float hPrev = uHMax, hit = -1.0;
  for (int i = 0; i <= ${MAX_STEPS}; i++) {
    float fi = float(i);
    if (fi > n) break;
    float hh = uHMax - (uHMax - uHMin) * fi / n;
    if (H(uvOf(-L * (hh - uGround))) >= hh) { hit = hh; break; }
    hPrev = hh;
  }
  float h = uHMin;
  if (hit >= uHMax) h = uHMax;
  else if (hit >= 0.0) {
    float lo = hit, hi = hPrev;
    for (int k = 0; k < ${BISECT}; k++) { float mm = 0.5 * (lo + hi); if (H(uvOf(-L * (mm - uGround))) >= mm) lo = mm; else hi = mm; }
    h = 0.5 * (lo + hi);
  }
  vec2 d = -L * (h - uGround);
  if (dot(d, d) < 1e-4) { fragColor = orig; return; }
  vec2 tc = vTextureCoord + d * inputSize.zw;
  vec4 c;
  if (tc.x >= inputClamp.x && tc.y >= inputClamp.y && tc.x <= inputClamp.z && tc.y <= inputClamp.w) c = textureLod(uSampler, tc, 0.0);
  else c = textureGrad(uMap, clamp(uvOf(d), 0.0, 1.0), gx, gy);
  if (c.a <= 0.004) { fragColor = orig; return; }
  fragColor = vec4(c.rgb / c.a * orig.a, orig.a);
}`;

/** The shared program (PIXI caches programs by source: the filter built later gets this same object, warmed or not). */
export const program = () => PIXI.Program.from(VS, FS, "moinens-map-parallax");

let StripClass = null;
/**
 * R8 texture data uploaded in strips: the first upload allocates the whole texture (no data), every later `step()` sends the
 * next rows (at most `bytes` per step). `done` once every row is on the GPU.
 */
export function stripResource(data, w, h) {
  if (!StripClass) {
    StripClass = class StripResource extends PIXI.Resource {
      constructor(d, ww, hh) { super(ww, hh); this.data = d; this.rows = 0; this.rowsNext = hh; this.alloc = new WeakSet(); this.uploadMs = 0; }
      get done() { return this.rows >= this.height; }
      upload(renderer, baseTexture, glTexture) {
        const gl = renderer.gl, w2 = this.width, h2 = this.height, t0 = performance.now();
        const align = gl.getParameter(gl.UNPACK_ALIGNMENT);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        if (!this.alloc.has(glTexture) || glTexture.width !== w2 || glTexture.height !== h2) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w2, h2, 0, gl.RED, gl.UNSIGNED_BYTE, null);
          glTexture.width = w2; glTexture.height = h2;
          glTexture.internalFormat = gl.R8; glTexture.format = gl.RED; glTexture.type = gl.UNSIGNED_BYTE;
          this.alloc.add(glTexture);
          this.rows = 0;
        }
        const n = Math.min(this.rowsNext, h2 - this.rows);
        if (n > 0) {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.rows, w2, n, gl.RED, gl.UNSIGNED_BYTE, this.data.subarray(this.rows * w2, (this.rows + n) * w2));
          this.rows += n;
        }
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, align);
        this.uploadMs += performance.now() - t0;
        return true;
      }
    };
  }
  return new StripClass(data, w, h);
}

/** A BaseTexture over a strip resource (R8, linear, clamped, no mipmaps). */
export function depthBaseTexture(res) {
  return new PIXI.BaseTexture(res, {
    format: PIXI.FORMATS.RED, type: PIXI.TYPES.UNSIGNED_BYTE, scaleMode: PIXI.SCALE_MODES.LINEAR,
    mipmap: PIXI.MIPMAP_MODES.OFF, wrapMode: PIXI.WRAP_MODES.CLAMP, alphaMode: PIXI.ALPHA_MODES.NO_PREMULTIPLIED_ALPHA
  });
}

/** Send the next strip (≤ `bytes`) of a strip texture to the GPU now. @returns {boolean} done */
export function uploadStep(renderer, base, bytes) {
  const res = base.resource;
  if (res.done) return true;
  res.rowsNext = Math.max(1, Math.floor(bytes / Math.max(1, res.width)));
  base.update();
  renderer.texture.bind(base, 0);
  return res.done;
}

let FilterClass = null;
/** The filter class (made on first use: PIXI is a page global). `state()` returns the per-frame inputs (main.mjs). */
export function filterClass() {
  if (FilterClass) return FilterClass;
  FilterClass = class MapParallaxFilter extends PIXI.Filter {
    constructor(depthTex, info, state) {
      super(VS, FS, {
        uDepth: depthTex, uMap: PIXI.Texture.EMPTY, otherMatrix: new PIXI.Matrix(),
        uS2U: new Float32Array(4), uCenter: new Float32Array(2), uKZ: 0, uCap: 0,
        uGround: info.ground, uHMin: info.hMin, uHMax: info.hMax, uTexPerPx: 1, uMaxSteps: MAX_STEPS
      });
      this.padding = 0;
      this.info = info;
      this.state = state;
      this._m = new PIXI.Matrix();
      this.applies = 0;
      this.cpuMs = 0;
    }

    apply(filterManager, input, output, clearMode) {
      const t0 = performance.now();
      const s = this.state(), u = this.uniforms, mesh = s?.mesh;
      if (mesh && !mesh.destroyed && mesh._texture?.orig?.width) {
        const m = filterManager.calculateSpriteMatrix(this._m, mesh);
        u.otherMatrix = m;
        const iw = input.width || 1, ih = input.height || 1;
        u.uS2U[0] = m.a / iw; u.uS2U[1] = m.b / iw; u.uS2U[2] = m.c / ih; u.uS2U[3] = m.d / ih;
        const wt = mesh.worldTransform, o = mesh._texture.orig;
        const screenW = Math.hypot(wt.a, wt.b) * o.width;
        u.uTexPerPx = screenW > 0 ? this.info.w / screenW : 1;
        u.uCenter[0] = s.cx; u.uCenter[1] = s.cy;
        u.uKZ = s.kz; u.uCap = s.cap;
        u.uMap = mesh._texture;
      } else u.uKZ = 0;
      this.applies++;
      filterManager.applyFilter(this, input, output, clearMode);
      this.cpuMs += performance.now() - t0;
    }
  };
  return FilterClass;
}
