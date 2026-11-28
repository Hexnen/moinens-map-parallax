// node dev/test-strip.mjs — the strip upload (scripts/filter.mjs stripResource / uploadStep) with a mock PIXI and GL:
// staged strips, then a new GL texture after the view is live (context restore / texture GC) must get every row again.
import assert from "node:assert/strict";

globalThis.PIXI = { Resource: class { constructor(w, h) { this.width = w; this.height = h; } } };
globalThis.performance ??= { now: () => Date.now() };
const { stripResource, uploadStep } = await import("../scripts/filter.mjs");

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

/** Fake GL: tracks which rows of the bound texture hold data. */
function fakeRenderer() {
  let bound = null;
  const gl = {
    RG8: 1, R8: 2, RG: 3, RED: 4, TEXTURE_2D: 5, UNSIGNED_BYTE: 6, UNPACK_ALIGNMENT: 7, UNPACK_FLIP_Y_WEBGL: 8, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 9,
    getParameter: () => 4, pixelStorei() {},
    texImage2D(_t, _l, _f, w, h) { bound.rows = new Array(h).fill(false); },
    texSubImage2D(_t, _l, _x, y, _w, h) { for (let i = y; i < y + h; i++) bound.rows[i] = true; }
  };
  const r = {
    gl, glTex: { rows: null },
    // what PIXI's TextureSystem does on bind: upload when dirty or when the GL texture is new
    texture: { bind(base) { bound = r.glTex; if (base.dirty) { base.resource.upload(r, base, r.glTex); base.dirty = false; } } },
    full: () => r.glTex.rows?.every(Boolean) ?? false
  };
  return r;
}
const baseOf = (res) => ({ resource: res, dirty: false, update() { this.dirty = true; } });

for (const ch of [1, 2]) {
  await t(`ch ${ch}: staged strips fill the texture, a later new GL texture gets every row`, () => {
    const w = 10, h = 100, r = fakeRenderer();
    const res = stripResource(new Uint8Array(w * h * ch), w, h, ch), base = baseOf(res);
    let steps = 0;
    while (!uploadStep(r, base, w * ch * 7)) { steps++; assert.ok(steps < 100); }
    assert.ok(r.full() && res.done);
    assert.ok(steps >= 10, "uploaded in strips");
    // live: PIXI recreates the GL texture and uploads on its own
    r.glTex = { rows: null }; base.dirty = true;
    r.texture.bind(base);
    assert.ok(r.full(), "the whole texture is back after one PIXI-driven upload");
  });
}

await t("a new GL texture in the middle of the staged upload restarts the strips", () => {
  const w = 8, h = 40, r = fakeRenderer();
  const res = stripResource(new Uint8Array(w * h), w, h), base = baseOf(res);
  uploadStep(r, base, w * 5); uploadStep(r, base, w * 5);
  r.glTex = { rows: null };
  assert.equal(uploadStep(r, base, w * 5), false);
  assert.equal(res.rows, 5);
  let s = 0; while (!uploadStep(r, base, w * 5)) assert.ok(++s < 20);
  assert.ok(r.full());
});

console.log(`test-strip: ${n} ok`);
