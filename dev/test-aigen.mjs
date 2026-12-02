// node dev/test-aigen.mjs — Moinen's AI Gen is required and reached only through its public libraries (scripts/aigen.mjs,
// 2026-12-02): the gate (which ai-gen can serve this module), the library check, the manifest, and that no copy of ai-gen code
// is left in scripts/ (the ray search, the PNG code, the worker client, the program link).
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { aigenWhy, useLibs, aigen, NEEDED, PARALLAX_LIB_MIN, IMG_LIB_MIN, AIGEN_ID } from "../scripts/aigen.mjs";
import { parallax, img } from "./aigen-libs.mjs";

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

await t("gate: inactive / not ready / a library missing or too old / ok", () => {
  const ok = { parallaxLib: { version: PARALLAX_LIB_MIN, load() {} }, imgLib: { version: IMG_LIB_MIN, url: "x", load() {} } };
  assert.equal(aigenWhy({ active: false, api: ok }), "inactive");
  assert.equal(aigenWhy({ active: true, api: null }), "notReady");
  assert.equal(aigenWhy({ active: true, api: { ...ok, parallaxLib: { version: 1, load() {} } } }), "parallaxLib", "v1 has no marchGlsl");
  assert.equal(aigenWhy({ active: true, api: { ...ok, parallaxLib: undefined } }), "parallaxLib");
  assert.equal(aigenWhy({ active: true, api: { ...ok, imgLib: undefined } }), "imgLib");
  assert.equal(aigenWhy({ active: true, api: { ...ok, imgLib: { version: 1, load() {} } } }), "imgLib", "no url for the worker");
  assert.equal(aigenWhy({ active: true, api: ok }), "");
  assert.equal(aigenWhy({ active: true, api: { ...ok, parallaxLib: { version: 3, load() {} } } }), "", "a newer, additive version");
});

await t("useLibs: the real ai-gen files have every member used here; a library without one is refused", () => {
  for (const k of NEEDED.parallax) assert.equal(typeof parallax[k], "function", k);
  for (const k of NEEDED.img) assert.ok(img[k] !== undefined, k);
  assert.equal(aigen.parallax, parallax); assert.equal(aigen.img, img);
  assert.throws(() => useLibs({ parallax: { marchGlsl() {} } }), /lacks firstSurface/);
  assert.throws(() => useLibs({ img: {} }), /lacks pngInfo/);
  assert.equal(aigen.parallax, parallax, "a refused library leaves the loaded one");
  assert.ok(img.version >= IMG_LIB_MIN);
});

await t("manifest: ai-gen required with the version that has parallaxLib 2 / imgLib 1; no 'recommends' left", () => {
  const m = JSON.parse(read("module.json"));
  const r = m.relationships?.requires?.find((x) => x.id === AIGEN_ID);
  assert.ok(r, "requires moinens-ai-gen");
  assert.equal(r.type, "module");
  assert.equal(r.compatibility?.minimum, "0.1.12");
  assert.ok(!(m.relationships?.recommends ?? []).some((x) => x.id === AIGEN_ID));
  const agPath = new URL("../../moinens-ai-gen/module.json", import.meta.url);
  if (existsSync(agPath)) {
    const ag = JSON.parse(readFileSync(agPath, "utf8"));
    const v = (s) => s.split(".").map(Number), [a, b] = [v(ag.version), v(r.compatibility.minimum)];
    assert.ok(a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] >= b[2]))), `ai-gen ${ag.version} >= ${r.compatibility.minimum}`);
  }
});

await t("no copy of ai-gen code in scripts/: no vendored files, no ray-search loop, no PNG / worker / link code of our own", () => {
  assert.ok(!existsSync(new URL("../scripts/vendor", import.meta.url)), "scripts/vendor is gone");
  for (const f of ["png16.mjs", "gl-warm.mjs"]) assert.ok(!existsSync(new URL(`../scripts/${f}`, import.meta.url)), `${f} is gone`);
  const files = readdirSync(new URL("../scripts/", import.meta.url)).filter((f) => f.endsWith(".mjs"));
  for (const f of files) {
    const src = read(`scripts/${f}`);
    assert.doesNotMatch(src, /vendor\/aigen|png16\.mjs|gl-warm\.mjs/, `${f} imports a removed copy`);
    assert.doesNotMatch(src, /float hh = |hPrev = hh|COMPLETION_STATUS_KHR|new CompressionStream|const CRC_TABLE|pending = new Map\(\)/, `${f}: ai-gen code re-implemented`);
  }
  // the shader's march comes from parallaxLib.marchGlsl, the CPU twin from firstSurface
  assert.match(read("scripts/filter.mjs"), /lib\("parallax"\)\.marchGlsl\(/);
  assert.match(read("scripts/filter.mjs"), /h = march\(L, uHMax, uHMin, n, hit, hitTop\);/);
  assert.match(read("scripts/core.mjs"), /lib\("parallax"\)\.firstSurface\(/);
});

await t("the worker gets ai-gen's imgLib by URL (it cannot reach the api); a missing library sends the job to the page", () => {
  const w = read("scripts/depth-worker.mjs"), m = read("scripts/main.mjs");
  assert.match(w, /new URL\(import\.meta\.url\)\.searchParams\.get\("img"\)/);
  assert.match(w, /noCanvas: true/);
  assert.match(m, /url\.searchParams\.set\("img", aigen\.imgUrl\)/);
  assert.match(m, /lib\("img"\)\.workerClient\(url,/);
  assert.doesNotMatch(m, /game\.modules\.get\(AIGEN_ID\)\?\.active/, "no 'without ai-gen' path left");
});

await t("every program variant (map / tile x light) carries ai-gen's march text once, with the map's steps and bisections", async () => {
  const { fragmentSource } = await import("../scripts/filter.mjs");
  const { MAX_STEPS, BISECT } = await import("../scripts/core.mjs");
  const m = parallax.marchGlsl({ name: "march", params: "vec2 L", at: (hh) => `uvOf(-L * (${hh} - uGround))`, maxSteps: MAX_STEPS, bisect: BISECT });
  for (const light of [false, true]) for (const tile of [false, true]) {
    const s = fragmentSource(light, tile);
    assert.equal(s.split(m).length, 2, `${light} ${tile}`);
    assert.ok(s.indexOf("vec2 uvOf(") < s.indexOf("float march(") && s.indexOf("float march(") < s.indexOf("vec4 lean("));
  }
});

console.log(`test-aigen: ${n} passed`);
