// node dev/test-scene-depth-run.mjs — the Parallax tab's "Generate depth" with a stub ai-gen (scripts/map-depth.mjs, 2026-12-09):
// api.depth 5+ opens ai-gen's run window (scene.choose), older ai-gen runs scene.run with the type's settings; the attach hook
// "moinensAiGen.sceneDepthSaved" takes a Now run's map and a Batch result's (why "batch", saved later by ai-gen's handler)
// the same way. No Foundry, no ai-gen, no paid call.
import assert from "node:assert/strict";

const hooks = new Map(), notes = [];
globalThis.game = {
  i18n: { localize: (k) => k, format: (k) => k, has: () => false },
  modules: new Map(), user: { id: "gm", isGM: true }, world: { id: "w" }
};
globalThis.Hooks = { on: (name, fn) => hooks.set(name, fn) };
globalThis.foundry = { applications: { instances: new Map() }, utils: {} };
globalThis.ui = { notifications: { info: (m) => notes.push(["info", m]), error: (m) => notes.push(["error", m]), warn: (m) => notes.push(["warn", m]) } };

const MOD = "moinens-map-parallax";
const { sceneDepthRunKind } = await import("../scripts/map-depth-core.mjs");
const { runSceneDepth, runOf, onRun, cancelRun, registerMapDepth, sceneDepthApi, attachSavedDepth } = await import("../scripts/map-depth.mjs");

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const setAiGen = (depth) => game.modules.set("moinens-ai-gen", { active: true, api: { depth } });
const scene = (id = "s1") => ({ id, name: id, flags: {}, updates: [], update(c) { this.updates.push(c); return Promise.resolve(this); } });

/** A stub api.depth of `version`; `choose` resolves to `chooseResult` (or waits for `gate`). */
function stubDepth(version, { chooseResult = { depthPath: "d.png" }, gate = null, withChoose = true } = {}) {
  const calls = { run: [], choose: [] };
  const d = {
    version, calls,
    scene: {
      run: async (o) => { calls.run.push(o); return { depthPath: "d.png" }; },
      statusText: () => "", openSettings: () => {}
    }
  };
  if (withChoose) d.scene.choose = async (sc, o) => { calls.choose.push([sc, o]); if (gate) await gate; return chooseResult; };
  return d;
}

await t("sceneDepthRunKind: v5 with choose = the window; v3/v4 (or v5 without choose) = run; nothing usable = ''", () => {
  assert.equal(sceneDepthRunKind(stubDepth(5)), "choose");
  assert.equal(sceneDepthRunKind(stubDepth(6)), "choose");
  assert.equal(sceneDepthRunKind(stubDepth(4)), "run");
  assert.equal(sceneDepthRunKind(stubDepth(3)), "run");
  assert.equal(sceneDepthRunKind(stubDepth(5, { withChoose: false })), "run");
  assert.equal(sceneDepthRunKind(stubDepth(2)), "");
  assert.equal(sceneDepthRunKind({ version: 5 }), "");
  assert.equal(sceneDepthRunKind(null), "");
  assert.equal(sceneDepthRunKind(undefined), "");
});

await t("api.depth 5: the button opens ai-gen's run window (choose with the level), never scene.run", async () => {
  const d = stubDepth(5); setAiGen(d);
  const sc = scene();
  assert.equal(await runSceneDepth(sc, "lv1"), true);
  assert.equal(d.calls.run.length, 0);
  assert.equal(d.calls.choose.length, 1);
  assert.equal(d.calls.choose[0][0], sc);
  assert.deepEqual(d.calls.choose[0][1], { levelId: "lv1" });
  assert.equal(runOf(sc.id), null);
});

await t("api.depth 5: while the window is open the tab shows a run without its own cancel; a second click does nothing", async () => {
  let open; const gate = new Promise((r) => { open = r; });
  const d = stubDepth(5, { gate }); setAiGen(d);
  const sc = scene("s2"), seen = [];
  const off = onRun((id) => seen.push([id, !!runOf(id)]));
  const p = runSceneDepth(sc);
  await Promise.resolve();
  const st = runOf(sc.id);
  assert.ok(st?.busy && st.noCancel);
  assert.equal(await runSceneDepth(sc), false);
  assert.equal(d.calls.choose.length, 1);
  cancelRun(sc.id);   // no controller: must not throw
  open();
  assert.equal(await p, true);
  off();
  assert.deepEqual(seen, [["s2", true], ["s2", false]]);
});

await t("api.depth 5: a batch sent or a closed window = nothing made now; a thrown error is said once", async () => {
  setAiGen(stubDepth(5, { chooseResult: { batch: { id: "b" } } }));
  assert.equal(await runSceneDepth(scene("s3")), false);
  setAiGen(stubDepth(5, { chooseResult: null }));
  assert.equal(await runSceneDepth(scene("s4")), false);
  const d = stubDepth(5); d.scene.choose = async () => { throw new Error("boom"); }; setAiGen(d);
  notes.length = 0;
  const err = console.error; console.error = () => {};
  try { assert.equal(await runSceneDepth(scene("s5")), false); } finally { console.error = err; }
  assert.deepEqual(notes, [["error", "MMPX.Scene.GenFailed"]]);
  assert.equal(runOf("s5"), null);
});

await t("older ai-gen (api.depth 3/4): the old scene.run with this tab's progress and cancel", async () => {
  for (const v of [3, 4]) {
    const d = stubDepth(v); setAiGen(d);
    const sc = scene(`old${v}`);
    assert.equal(await runSceneDepth(sc, "lv"), true);
    assert.equal(d.calls.choose.length, 0);
    assert.equal(d.calls.run.length, 1);
    const o = d.calls.run[0];
    assert.equal(o.scene, sc); assert.equal(o.levelId, "lv"); assert.ok(o.signal instanceof AbortSignal);
  }
  setAiGen(stubDepth(2));
  assert.equal(sceneDepthApi(), null);
  assert.equal(await runSceneDepth(scene("none")), false);
});

await t("the attach takes a Now run's map and a Batch result's alike (registered on moinensAiGen.sceneDepthSaved)", async () => {
  registerMapDepth(MOD, { runJob: async () => null, urlOf: (p) => p });
  assert.equal(typeof hooks.get("moinensAiGen.sceneDepthSaved"), "function");
  const writes = [], write = async (doc, entries) => { writes.push([doc, entries]); };
  for (const why of ["button", "batch"]) {
    writes.length = 0;
    const sc = scene(`h-${why}`), depth = `maps/a_depth.${why}.png`;
    assert.equal(await attachSavedDepth(MOD, { scene: sc, levelId: "", src: "maps/a.webp", depth, rev: 1, format: "png16", why, mode: "map" }, { write }), true);
    assert.equal(writes.length, 1);
    assert.equal(writes[0][0], sc);
    const e = writes[0][1], key = Object.keys(e).find((k) => k.startsWith("auto.") && k.endsWith(".depth"));
    assert.ok(key, `${why}: an auto.<map>.depth entry`);
    assert.equal(e[key], depth);
  }
  // not a GM / nothing to attach: no write
  writes.length = 0;
  assert.equal(await attachSavedDepth(MOD, { scene: scene("x"), src: "maps/a.webp" }, { write }), false);
  game.user.isGM = false;
  assert.equal(await attachSavedDepth(MOD, { scene: scene("y"), src: "maps/a.webp", depth: "d.png", why: "batch" }, { write }), false);
  game.user.isGM = true;
  assert.equal(writes.length, 0);
});

console.log(`ok test-scene-depth-run (${n})`);
