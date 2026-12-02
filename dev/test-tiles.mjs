// node dev/test-tiles.mjs — tiles under the module's effects (scripts/tiles.mjs) and the tile shader variant (scripts/filter.mjs).
import assert from "node:assert/strict";
import "./aigen-libs.mjs";
import {
  tileOptedOut, tileSceneRect, isRaised, raisedHeight, blockMax, flatUnder, BLOCK, sceneToScreenRect, overlaps, tileWanted, screenToUv, applyMat, tilePadding, TILE_MARGIN_PX
} from "../scripts/tiles.mjs";
import { fragmentSource, VS_TILE } from "../scripts/filter.mjs";
import { marchHeight, sourceAt, leanAt } from "../scripts/core.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

t("opt-out: only a real true", () => {
  assert.equal(tileOptedOut(undefined), false);
  assert.equal(tileOptedOut({ tileOff: "yes" }), false);
  assert.equal(tileOptedOut({ tileOff: true }), true);
});

t("scene rect: (x, y) is the anchor (centre by default), mirrored, rotated about the anchor", () => {
  const eq = (r, e) => { for (const k of ["x", "y", "w", "h"]) near(r[k], e[k], 1e-9, k); };
  eq(tileSceneRect({ x: 60, y: 45, width: 100, height: 50 }), { x: 10, y: 20, w: 100, h: 50 });
  eq(tileSceneRect({ x: 10, y: 20, width: 100, height: 50, texture: { anchorX: 0, anchorY: 0 } }), { x: 10, y: 20, w: 100, h: 50 });
  eq(tileSceneRect({ x: 60, y: 45, width: -100, height: 50 }), { x: 10, y: 20, w: 100, h: 50 });
  eq(tileSceneRect({ x: 50, y: 25, width: 100, height: 50, rotation: 90 }), { x: 25, y: -25, w: 50, h: 100 });
  const q = tileSceneRect({ x: 50, y: 50, width: 100, height: 100, rotation: 45 });
  near(q.w, 100 * Math.SQRT2, 1e-9); near(q.x + q.w / 2, 50, 1e-9);
  // rotation about a corner anchor: the rect swings around that corner
  eq(tileSceneRect({ x: 0, y: 0, width: 100, height: 50, rotation: 90, texture: { anchorX: 0, anchorY: 0 } }), { x: -50, y: 0, w: 50, h: 100 });
});

t("scene -> screen through the stage (pivot at the screen centre)", () => {
  const v = { pivotX: 500, pivotY: 400, zoom: 2, posX: 960, posY: 540 };
  assert.deepEqual(sceneToScreenRect({ x: 500, y: 400, w: 10, h: 20 }, v), { x: 960, y: 540, w: 20, h: 40 });
});

t("overlap and culling: off screen, off map, hidden, opted out", () => {
  assert.equal(overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }), false, "touching");
  assert.equal(overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 12, y: 0, w: 10, h: 10 }, 3), true, "margin");
  assert.equal(overlaps({ x: 0, y: 0, w: 0, h: 10 }, { x: 0, y: 0, w: 10, h: 10 }), false, "empty");
  const map = { x: 0, y: 0, w: 4000, h: 3000 }, screen = { w: 1920, h: 1080 };
  const view = { pivotX: 960, pivotY: 540, zoom: 1, posX: 960, posY: 540 };
  const tile = (x, y, extra = {}) => ({ visible: true, optOut: false, sceneRect: { x, y, w: 100, h: 100 }, ...extra });
  assert.equal(tileWanted(tile(100, 100), map, screen, view), true);
  assert.equal(tileWanted(tile(100, 100, { visible: false }), map, screen, view), false);
  assert.equal(tileWanted(tile(100, 100, { optOut: true }), map, screen, view), false);
  assert.equal(tileWanted(tile(3000, 2000), map, screen, view), false, "off screen");
  assert.equal(tileWanted(tile(1920 + TILE_MARGIN_PX - 10, 100), map, screen, view), true, "just outside, inside the margin");
  assert.equal(tileWanted(tile(-500, 100), { x: 0, y: 0, w: 4000, h: 3000 }, screen, { ...view, pivotX: 0 }), false, "off the map (no depth)");
});

// a sprite's world transform (rotated, mirrored, scaled, anchored) and its local quad: what calculateSpriteMatrix inverts
function spriteWorld({ zoom = 1.3, rot = 0.4, mirror = -1, tx = 210, ty = -35 } = {}) {
  const c = Math.cos(rot), s = Math.sin(rot);
  return { a: zoom * c * mirror, b: zoom * s * mirror, c: -zoom * s, d: zoom * c, tx, ty };
}

t("screenToUv inverts the sprite transform: local (u - anchor) * orig -> screen -> uv", () => {
  const wt = spriteWorld(), W = 1200, H = 800, ax = 0.5, ay = 0.25, m = screenToUv(wt, W, H, ax, ay);
  for (const [u, v] of [[0, 0], [1, 1], [0.3, 0.7], [0.5, 0.25], [-0.1, 1.2]]) {
    const lx = (u - ax) * W, ly = (v - ay) * H;
    const sx = wt.a * lx + wt.c * ly + wt.tx, sy = wt.b * lx + wt.d * ly + wt.ty;
    const q = applyMat(m, sx, sy);
    near(q.x, u, 1e-9, "u"); near(q.y, v, 1e-9, "v");
  }
  assert.equal(screenToUv({ a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 }, 10, 10), null);
  assert.equal(screenToUv(wt, 0, 10), null);
});

t("the tile's map uv equals the background filter's (calculateSpriteMatrix over the filter frame)", () => {
  // PIXI 7 calculateSpriteMatrix: uv = (inv(wt) * (frameCoord * dest.wh + source.xy)) / orig + anchor, frameCoord = screen
  // position in the filter's normalised input coordinates; the tile reads uv at the screen position directly
  const wt = spriteWorld({ mirror: 1, rot: 0 }), W = 3000, H = 2000, m = screenToUv(wt, W, H, 0, 0);
  const source = { x: 37, y: 12 }, dest = { w: 1920, h: 1080 };
  for (const [fx, fy] of [[0, 0], [0.5, 0.5], [1, 1], [0.2, 0.9]]) {
    const gx = fx * dest.w + source.x, gy = fy * dest.h + source.y;
    const det = wt.a * wt.d - wt.b * wt.c;
    const lx = (wt.d * (gx - wt.tx) - wt.c * (gy - wt.ty)) / det, ly = (-wt.b * (gx - wt.tx) + wt.a * (gy - wt.ty)) / det;
    const q = applyMat(m, gx, gy);
    near(q.x, lx / W, 1e-12); near(q.y, ly / H, 1e-12);
  }
});

t("draped tile = one displacement field: a tile cut from the map shows what the map shows", () => {
  // 1-D scene: floor 0.1, a crate (0.6) at x 40..60. The background shows at s the map at s + d(s); a tile is the map's own
  // colour inside [30, 70] and nothing outside: wherever it shows anything, it is exactly the background's pixel.
  const ground = 0.1, H = (x) => (x >= 40 && x <= 60 ? 0.6 : ground), colour = (x) => Math.floor(x * 7) % 251;
  const inTile = (x) => x >= 30 && x <= 70;
  const k = 0.05, cap = 30, c = 0;
  for (let s = 0; s <= 100; s += 0.5) {
    const L = leanAt({ x: s, y: 0 }, { x: c, y: 0 }, k, 1, cap);
    const h = marchHeight((p) => H(p.x), { x: s, y: 0 }, L, ground, ground, 0.6, 64);
    const src = sourceAt({ x: s, y: 0 }, L, h, ground).x;
    const bg = colour(src);
    const tile = inTile(src) ? colour(src) : null;
    if (tile !== null) assert.equal(tile, bg, `s ${s}`);
    if (s < 20 || s > 85) near(src, s, 1e-3, "floor away from the crate never moves");
  }
});

t("padding follows the lean cap", () => {
  assert.equal(tilePadding(0), 0);
  assert.equal(tilePadding(64.8), 67);
});

t("tile shader variant: draws outside its silhouette, never touches the background program", () => {
  const fs = fragmentSource(true, true), bg = fragmentSource(true, false);
  assert.ok(fs.includes("in vec2 vTileUv;") && VS_TILE.includes("uScreenMap"));
  assert.ok(!bg.includes("vTileUv") && !bg.includes("uAlpha"));
  assert.ok(!fs.includes("if (orig.a <= 0.0)"), "a transparent tile pixel can receive the displaced tile");
  assert.ok(bg.includes("if (orig.a <= 0.0)"));
  assert.ok(fragmentSource(false, true).includes("fragColor = c;"));
  assert.ok(fs.includes("uniform float uTileH;") && !bg.includes("uTileH"), "rigid raised tiles only in the tile program");
});

t("raised tiles: above the level floor; rigid height = the highest map point under them", () => {
  assert.equal(isRaised(0), false); assert.equal(isRaised(20), true); assert.equal(isRaised(10, 10), false); assert.equal(isRaised(11, 10), true);
  // 10 x 10 depth over a 1000 x 1000 map at (100, 100); a 30-texel block of height 200 in the middle
  const w = 10, h = 10, q = new Uint8Array(w * h).fill(20);
  q[5 * w + 5] = 200;
  const map = { x: 100, y: 100, w: 1000, h: 1000 };
  near(raisedHeight(q, w, h, { x: 600, y: 600, w: 100, h: 100 }, map, 0.1), 200 / 255, 1e-12, "covers the block");
  near(raisedHeight(q, w, h, { x: 100, y: 100, w: 200, h: 200 }, map, 0.1), 0.1, 1e-12, "floor only: the ground");
  near(raisedHeight(q, w, h, { x: -500, y: -500, w: 100, h: 100 }, map, 0.1), 0.1, 1e-12, "off the map");
  assert.ok(raisedHeight(new Uint8Array(1000 * 1000).fill(9), 1000, 1000, { x: 100, y: 100, w: 1000, h: 1000 }, map, 0) > 0);
});

t("flat-floor skip (parallax only): block max grid, margin, conservative", () => {
  const w = 64, h = 64, q = new Uint8Array(w * h).fill(30);
  q[40 * w + 40] = 31;   // one raised texel
  const g = blockMax(q, w, h);
  assert.equal(g.mw, w / BLOCK); assert.equal(g.m[(40 / BLOCK | 0) * g.mw + (40 / BLOCK | 0)], 31); assert.equal(g.m[0], 30);
  const map = { x: 0, y: 0, w: 640, h: 640 };   // 10 scene px per texel
  assert.equal(flatUnder(g, w, h, { x: 0, y: 0, w: 100, h: 100 }, map, 0, 30), true, "far from the raised texel");
  assert.equal(flatUnder(g, w, h, { x: 380, y: 380, w: 50, h: 50 }, map, 0, 30), false, "over it");
  assert.equal(flatUnder(g, w, h, { x: 200, y: 200, w: 100, h: 100 }, map, 0, 30), true);
  assert.equal(flatUnder(g, w, h, { x: 200, y: 200, w: 100, h: 100 }, map, 150, 30), false, "the lean margin reaches it");
  assert.equal(flatUnder(null, w, h, { x: 0, y: 0, w: 1, h: 1 }, map, 0, 30), false, "no grid: never skip");
});

console.log(`test-tiles: ${n} passed`);
