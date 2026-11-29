// node dev/test-depth-io.mjs — the depth painting jobs of the worker (scripts/depth-io.mjs; dev/depth-paint.md §3.5, §5):
// the paint session's start (paintPrep), the light's slopes of a painted rect (slope), a new save patched in (reedit, without a
// file: back to no edits), the transfer list. The PNG decode / encode run on the browser's canvas (checked live).
import assert from "node:assert/strict";
import { handle, testHooks, transferables, cacheKey, NO_CANVAS } from "../scripts/depth-io.mjs";
import { EditLayer, TILE, TILE_N, BIAS, DSCALE, LUT, to16, H16, composeRect, histOf } from "../scripts/depth-edit-core.mjs";
import { slopeMap, slopeSigma } from "../scripts/light.mjs";
import { slopeReach } from "../scripts/drape-core.mjs";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

/** A kept depth of w x h: a slope in x, one edited tile (a 0.5-high target roof) at tile index `ti`. */
function kept(w, h, light = true, ti = 1) {
  const G16 = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) G16[y * w + x] = to16(0.2 + 0.1 * (x / w));
  const E = new EditLayer(w, h), T = E.ensure(ti);
  for (let k = 0; k < TILE_N; k++) { T.v[k] = BIAS + 0.5 * DSCALE; T.w[k] = 255; }
  const q = new Uint8Array(w * h);
  for (let i = 0; i < q.length; i++) q[i] = LUT[G16[i]];
  const r = E.tileRect(ti), F = composeRect(G16, w, h, E, r, 0.2);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) q[(r.y + y) * w + r.x + x] = LUT[to16(F[y * r.w + x])];
  const c = { key: "k1", w, h, ground: 0.2, G16, E, hist: histOf(q), light, sigma: slopeSigma(w, h) };
  testHooks.set(c);
  return { c, q };
}

await t("cache key: not the edit layer, everything that changes the depth", () => {
  const a = cacheKey({ url: "u", w: 4, h: 2, align: null, ground: null, clean: true });
  assert.equal(a, cacheKey({ url: "u", w: 4, h: 2, align: null, ground: null, clean: true, edits: { url: "e" } }));
  assert.notEqual(a, cacheKey({ url: "u", w: 4, h: 2, align: null, ground: 0.3, clean: true }));
  assert.notEqual(a, cacheKey({ url: "u", w: 4, h: 2, align: { sx: 1 }, ground: null, clean: true }));
  assert.ok(NO_CANVAS.has("slope") && NO_CANVAS.has("paintPrep") && !NO_CANVAS.has("encodeEdits"));
});

await t("paintPrep: copies of G, B with the edits, the tiles; miss / wrong size", async () => {
  const { c } = kept(200, 100);
  assert.deepEqual(await handle("paintPrep", { key: "nope" }), { miss: true });
  const r = await handle("paintPrep", { key: "k1" });
  assert.notEqual(r.G, c.G16); assert.deepEqual([...r.G], [...c.G16]);
  assert.equal(r.tiles.length, 1); assert.equal(r.tiles[0].i, 1);
  assert.ok(Math.abs(r.B[10 * 200 + 70] - to16(0.7)) <= 1);   // inside tile 1 (x 64..127): the roof (float rounding)
  assert.equal(r.B[10 * 200 + 10], c.G16[10 * 200 + 10]);
  assert.deepEqual([...r.hist], [...c.hist]); assert.notEqual(r.hist, c.hist);
  c.E = new EditLayer(400, 200);                    // a smaller client (light quality): no painting on it
  assert.equal((await handle("paintPrep", { key: "k1" })).wrongSize, true);
});

await t("slope job = the worker's whole-map slope map inside the rect", async () => {
  const w = 160, h = 120, sigma = slopeSigma(w, h), B16 = new Uint16Array(w * h), S = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = to16(0.2 + (x > 60 && x < 100 && y > 40 && y < 80 ? 0.4 : 0) + 0.001 * y); B16[y * w + x] = v; S[y * w + x] = v / H16; }
  const full = slopeMap(S, w, h, sigma), reach = slopeReach(sigma);
  const write = { x: 50, y: 30, w: 60, h: 50 };
  const read = { x: write.x - reach, y: write.y - reach, w: write.w + 2 * reach, h: write.h + 2 * reach };
  const b = new Uint16Array(read.w * read.h);
  for (let y = 0; y < read.h; y++) b.set(B16.subarray((read.y + y) * w + read.x, (read.y + y) * w + read.x + read.w), y * read.w);
  const { g } = await handle("slope", { b, rw: read.w, rh: read.h, sigma, out: { x: reach, y: reach, w: write.w, h: write.h } });
  let bad = 0;
  for (let y = 0; y < write.h; y++) for (let x = 0; x < write.w; x++) for (let k = 0; k < 2; k++) {
    if (Math.abs(g[(y * write.w + x) * 2 + k] - full[((write.y + y) * w + write.x + x) * 2 + k]) > 1) bad++;
  }
  assert.equal(bad, 0);
});

await t("reedit: the removed roof comes back as G bytes in a rect over its tile; range and kept layer follow", async () => {
  const { c, q } = kept(200, 100, true);
  assert.deepEqual(await handle("reedit", { key: "other", edits: null }), { miss: true });
  const r = await handle("reedit", { key: "k1", edits: null });
  assert.equal(r.tiles, 1); assert.equal(r.rects.length, 1);
  const e = r.rects[0];
  assert.deepEqual(e.rect, { x: 64, y: 0, w: 64, h: 64 });
  for (let y = 0; y < e.rect.h; y++) for (let x = 0; x < e.rect.w; x++) {
    const j = (e.rect.y + y) * 200 + e.rect.x + x;
    assert.equal(e.q[y * e.rect.w + x], LUT[c.G16[j]]);
    q[j] = e.q[y * e.rect.w + x];
  }
  assert.ok(e.g && e.grect.w === 64 + 2 * slopeReach(c.sigma) || e.grect.x === 0);
  assert.equal(c.E.tiles.size, 0);
  assert.deepEqual([...c.hist], [...histOf(q)]);
  assert.ok(r.hMax < 0.5);                       // the roof (0.7) is gone from the range
  assert.equal((await handle("reedit", { key: "k1", edits: null })).rects.length, 0);   // nothing changed again
});

await t("transfer list: every typed array's buffer, once", () => {
  const a = new Uint8Array(4), b = new Uint16Array(2);
  const list = transferables({ q: a, rects: [{ q: a, g: b }], png: new ArrayBuffer(3), n: 1, s: "x" });
  assert.equal(list.length, 3);
  assert.ok(list.includes(a.buffer) && list.includes(b.buffer));
});

console.log(`test-depth-io: ${n} passed`);
