// node dev/test-scene-lights.mjs — Foundry's lights with depth (dev/scene-lights.md): the choice, the light's height, the JS twin of
// the factor (relief, shadow from the heights, fade), the seen-position twin, the patch of Foundry's light shaders and the shared GLSL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  lampChoice, cleanLampFlag, cleanLampHeight, lampHeight, seenAt, patchFragment, plainSource, rampAmount, lampBlock, LAMP_KINDS, LAMP_MODES,
  LAMP_FLAG_KEYS
} from "../scripts/scene-lights-core.mjs";
import {
  lampFactor, lampRelief, lampSteps, shadowVis, shadeAt, LAMP_HEIGHT_DEFAULT, LAMP_HEIGHT_RANGE, LAMP_BOOST, LAMP_STEPS_MIN, LAMP_STEPS_MAX,
  RELIEF_SQUARES, SHADOW_STEPS
} from "../scripts/light.mjs";
import { rigidShift } from "../scripts/tokens.mjs";
import { basicsGlsl, shadowGlsl, TEX1, TEX3 } from "../scripts/shade-glsl.mjs";

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, e = 1e-9, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} vs ${b}`);

t("choice: the world is the master, the scene follows / has its own height / is off, the client's own off", () => {
  assert.deepEqual(lampChoice(), { on: true, height: LAMP_HEIGHT_DEFAULT, why: "" });
  assert.deepEqual(lampChoice({ worldOn: false, flag: { lamps: "own", lampHeight: 3 } }), { on: false, height: 3, why: "world" });
  assert.equal(lampChoice({ flag: { lamps: "off" } }).why, "scene");
  assert.equal(lampChoice({ clientOff: true }).why, "client");
  assert.equal(lampChoice({ worldHeight: 4, flag: { lamps: "world", lampHeight: 1 } }).height, 4, "as in the world: the world's height");
  assert.equal(lampChoice({ worldHeight: 4, flag: { lamps: "own", lampHeight: 1 } }).height, 1, "own height");
  assert.deepEqual(cleanLampFlag({ lamps: "junk", lampHeight: "x" }), { mode: "world", height: LAMP_HEIGHT_DEFAULT });
  assert.equal(cleanLampHeight(99), LAMP_HEIGHT_RANGE[1]); assert.equal(cleanLampHeight(0.6), 0.5);
  assert.deepEqual(LAMP_MODES, ["world", "own", "off"]); assert.deepEqual(LAMP_FLAG_KEYS, ["lamps", "lampHeight"]);
});

t("height: what it stands on + its lift; a higher elevation wins", () => {
  near(lampHeight(0.2, 2.2), 1.2);
  near(lampHeight(0.6, 2.2, 0.3), 1.6, 1e-12, "on a roof: above the roof");
  near(lampHeight(0.2, 2.2, 3), 3, 1e-12, "raised by its elevation");
  near(lampHeight(undefined, 0), 0);
});

// a 600 x 400 screen px map, 1 texel per px; ground 0.2 everywhere, one box 0.6 high at x 140..180, y 100..140
const ground = 0.2, top = 0.6;
const box = (q) => (q.x >= 140 && q.x < 180 && q.y >= 100 && q.y < 140 ? top : ground);
const flat = { x: 0, y: 0 };
const U = { lx: 100, ly: 120, lh: lampHeight(ground, 2), ground, hMax: top, zr: RELIEF_SQUARES * 50, texPerPx: 1, amount: 1 };

t("flat ground is exactly Foundry's (factor 1) wherever the light is", () => {
  for (const P of [{ x: 100, y: 120 }, { x: 60, y: 300 }, { x: 500, y: 20 }]) near(lampFactor(P, ground, flat, () => ground, U).factor, 1, 1e-12);
  near(lampRelief(flat, { x: 400, y: 0 }, ground, U.lh, U), 1, 1e-12, "even far away (grazing)");
});

t("the box shadows the ground behind it, not in front, and the shadow ends", () => {
  const front = lampFactor({ x: 120, y: 120 }, ground, flat, box, U), behind = lampFactor({ x: 200, y: 120 }, ground, flat, box, U);
  near(front.factor, 1, 1e-12, "in front");
  assert.ok(behind.vis < 0.05 && behind.factor < 0.05, `behind ${behind.factor}`);
  // the shadow's length from the geometry: the ray from the light (height lh) over the box's top edge (x 180) meets the ground at
  // 100 + 80 (lh - g) / (lh - top)
  const end = 100 + (80 * (U.lh - ground)) / (U.lh - top);
  assert.ok(lampFactor({ x: end - 25, y: 120 }, ground, flat, box, U).vis < 0.5 && lampFactor({ x: end + 25, y: 120 }, ground, flat, box, U).vis > 0.5, `ends near ${end}`);
  const hi = { ...U, lh: lampHeight(ground, 6) };
  assert.ok(lampFactor({ x: end - 25, y: 120 }, ground, flat, box, hi).vis > 0.5, "a higher light: a shorter shadow");
});

t("relief: a slope facing the light is brighter (capped), one facing away darker; a roof above the light is unlit", () => {
  const P = { x: 160, y: 120 }, v = { x: U.lx - P.x, y: U.ly - P.y };
  const toward = lampRelief({ x: 0.004, y: 0 }, v, ground, U.lh, U), away = lampRelief({ x: -0.004, y: 0 }, v, ground, U.lh, U);
  assert.ok(toward > 1 && toward <= LAMP_BOOST && away < 1, `${toward} ${away}`);
  let most = 0;
  for (const g of [0.001, 0.003, 0.01, 0.03, 0.1, 1]) for (const d of [30, 60, 120, 240, 480]) most = Math.max(most, lampRelief({ x: g, y: 0 }, { x: -d, y: 0 }, ground, U.lh, U));
  near(most, LAMP_BOOST, 1e-12, "the cap is reached and never passed");
  near(lampRelief(flat, v, U.lh + 0.01, U.lh, U), 0, 1e-12, "above the light");
  // far from a low light the relief is blended towards flat (bumps of the depth do not blotch the floor)
  const far = { x: 3000, y: 0 }, nearV = { x: 30, y: 0 };
  const dFar = Math.abs(lampRelief({ x: -0.002, y: 0 }, far, ground, U.lh, U) - 1), dNear = Math.abs(lampRelief({ x: -0.002, y: 0 }, nearV, ground, U.lh, U) - 1);
  assert.ok(dFar < 0.6, `far ${dFar}`);
  assert.ok(dNear > 0, "near: relief");
});

t("the amount fades between Foundry's own (0) and the full factor (1); the steps follow the ray", () => {
  const P = { x: 200, y: 120 };
  const full = lampFactor(P, ground, flat, box, U).factor, half = lampFactor(P, ground, flat, box, { ...U, amount: 0.5 }).factor;
  near(lampFactor(P, ground, flat, box, { ...U, amount: 0 }).factor, 1, 1e-12);
  near(half, 1 + (full - 1) * 0.5, 1e-12);
  assert.equal(lampSteps(0), LAMP_STEPS_MIN); assert.equal(lampSteps(1e6), LAMP_STEPS_MAX); assert.equal(lampSteps(205), 21);
});

t("the cursor light's march is the same function (shadeAt = shadowVis)", () => {
  const u = { lx: 100, ly: 120, radius: 200, lz: 120, zr: 110, ground, hMax: top };
  for (const x of [120, 200, 260]) {
    const P = { x, y: 120 }, s = shadeAt(P, ground, flat, box, u);
    near(s.vis, shadowVis(P, ground, { x: u.lx - x, y: 0 }, ground + u.lz / u.zr, box, u, SHADOW_STEPS), 1e-12);
  }
});

t("seen position: the fixed point of the map's own lean (tokens.mjs rigidShift); the ground and no lean stay", () => {
  const fs = { kz: 0.0012, cap: 40, cx: 960, cy: 540 };
  for (const [q, h] of [[{ x: 200, y: 100 }, 0.7], [{ x: 1700, y: 900 }, 0.5], [{ x: 950, y: 560 }, 0.9]]) {
    const s = seenAt(q, h, ground, fs, 8), r = rigidShift(s, { x: fs.cx, y: fs.cy }, fs.kz, fs.cap, h, ground);
    // the surface shown at s is the flat point s - shift: that must be q
    near(s.x - r.x, q.x, 0.05, "x"); near(s.y - r.y, q.y, 0.05, "y");
    const s3 = seenAt(q, h, ground, fs);   // the shader's 3 steps
    near(s3.x, s.x, 0.05, "3 steps x"); near(s3.y, s.y, 0.05, "3 steps y");
  }
  assert.deepEqual(seenAt({ x: 5, y: 6 }, ground, ground, fs), { x: 5, y: 6 });
  assert.deepEqual(seenAt({ x: 5, y: 6 }, 0.9, ground, { ...fs, kz: 0 }), { x: 5, y: 6 });
});

// a fragment shaped like Foundry's light shaders (AdaptiveIlluminationShader._createFragmentShader)
const FOUNDRY = (kind) => `precision highp float;
uniform vec2 screenDimensions;
uniform sampler2D primaryTexture;
varying vec2 vUvs;
varying vec2 vSamplerUvs;
vec3 computedBackgroundColor;
void main() {
  computedBackgroundColor = vec3(0.1);
  float depth = 1.0;
  vec4 baseColor = true ? texture2D(primaryTexture, vSamplerUvs) : vec4(1.0);
  vec3 finalColor = baseColor.rgb;
  ${kind === "illumination" ? "gl_FragColor = vec4(mix(computedBackgroundColor, finalColor, depth), 1.0);" : "gl_FragColor = vec4(finalColor, 1.0) * depth;"}
}`;

t("patch: Foundry's main runs as is, the factor after it per layer, the picture read where the parallax shows the point", () => {
  for (const kind of LAMP_KINDS) {
    const s = patchFragment(FOUNDRY(kind), kind);
    assert.ok(s, kind);
    assert.equal((s.match(/void main\(\)/g) ?? []).length, 1); assert.equal((s.match(/void mmpxMain\(\)/g) ?? []).length, 1);
    assert.ok(s.indexOf("void mmpxMain()") < s.lastIndexOf("void main()"), "the new main last");
    assert.ok(s.includes("texture2D(primaryTexture, mmpxSeen(vSamplerUvs, screenDimensions))") && !s.includes("texture2D(primaryTexture, vSamplerUvs)"));
    assert.ok(s.indexOf("uniform vec4 mmpxLight;") > s.indexOf("varying vec2 vSamplerUvs;"), "after the varyings");
    assert.ok(s.includes("if (mmpxOn > 0.5 && mmpxLight.w > 0.0)"), "off: Foundry's output untouched");
    assert.equal(patchFragment(s, kind), null, "never twice");
    assert.ok(!/\$\{|undefined|NaN/.test(s), "no unexpanded template");
  }
  assert.ok(patchFragment(FOUNDRY("illumination"), "illumination").includes("computedBackgroundColor + mmpxD * mmpxF(mmpxQ)"));
  assert.ok(patchFragment(FOUNDRY("background"), "background").includes("gl_FragColor *= min(mmpxF(mmpxQ), 1.0)"), "never above Foundry's");
  assert.equal(patchFragment(FOUNDRY("coloration").replace("varying vec2 vSamplerUvs;", ""), "coloration"), null, "unknown shape: untouched");
  assert.equal(patchFragment(`${FOUNDRY("coloration")}\nvoid main(void) {}`, "coloration"), null, "two mains");
  assert.equal(patchFragment(FOUNDRY("coloration"), "darkness"), null, "darkness sources are not shaded");
});

t("PIXI's prefix is taken off before another program is made of the sources", () => {
  assert.equal(plainSource("precision highp float;\n#define SHADER_NAME a-1\nvoid main(){}"), "void main(){}");
  assert.equal(plainSource("#version 300 es\nvoid main(){}"), "#version 300 es\nvoid main(){}");
});

t("ramp", () => {
  near(rampAmount(0, true, 500, 1000), 0.5); near(rampAmount(0.2, false, 500, 1000), 0); near(rampAmount(1, true, 500, 1000), 1);
});

t("one source of the shading: the cursor light's program and Foundry's lights use the same GLSL pieces", () => {
  const block = lampBlock();
  assert.ok(block.includes(basicsGlsl(TEX1)) && block.includes(shadowGlsl(TEX1, "mmpxShadow", LAMP_STEPS_MAX)));
  assert.equal((block.match(/float mmpxShadow\(/g) ?? []).length, 1);
  assert.ok(!block.includes("textureLod"), "GLSL 1");
  const filt = readFileSync(new URL("../scripts/filter.mjs", import.meta.url), "utf8");
  assert.ok(filt.includes('basicsGlsl(TEX3)}${shadowGlsl(TEX3, "mmpxShadow", SHADOW_STEPS)}'), "the cursor light takes them");
  assert.ok(!/fract\(52\.9829189/.test(filt) && !/PEN0\.toFixed/.test(filt), "no copy of the dither or the march left in filter.mjs");
  assert.equal(shadowGlsl(TEX3, "x", 16).replaceAll("textureLod(dep, puv + duv * t, 0.0)", "T").replace("float x(", "float y("),
    shadowGlsl(TEX1, "y", 16).replaceAll("texture2D(dep, puv + duv * t)", "T"), "the same march in both languages");
});

t("the scene tab's and settings' keys exist in both languages", () => {
  const en = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const pl = JSON.parse(readFileSync(new URL("../lang/pl.json", import.meta.url), "utf8"));
  const src = readFileSync(new URL("../scripts/scene-lights.mjs", import.meta.url), "utf8");
  const keys = [...src.matchAll(/"(MMPX\.[A-Za-z.]+[A-Za-z])"/g)].map((m) => m[1]);
  for (const m of src.matchAll(/T\("([A-Za-z.]+)"\)/g)) keys.push(`MMPX.Lamps.${m[1]}`);
  for (const k of LAMP_MODES) keys.push(`MMPX.Lamps.Mode.${k}`);
  assert.ok(keys.length > 12);
  for (const k of keys) { assert.ok(k in en, k); assert.ok(k in pl, k); }
});

t("no name in the injected block is both a uniform and a function (GLSL ES 1.00 refuses it: dev/check-lamps-shader.mjs)", () => {
  const block = lampBlock();
  const uniforms = new Set([...block.matchAll(/uniform\s+\w+\s+(\w+)\s*;/g)].map((m) => m[1]));
  const fns = [...block.matchAll(/^\s*(?:float|vec2|vec3|vec4|void|bool)\s+(\w+)\s*\(/gm)].map((m) => m[1]);
  assert.ok(uniforms.has("mmpxSlope") && fns.includes("mmpxSlopeAt"));
  for (const f of fns) assert.ok(!uniforms.has(f), f);
  assert.equal(new Set(fns).size, fns.length, "each function once");
});

console.log(`test-scene-lights: ${n} passed`);
