// node dev/test-tab-preview.mjs — bughunt 8 (BH8M-2): the depth preview picked in the scene configuration's tab goes when THAT
// window closes (depth-layer.mjs setTab). Closing another scene's configuration called setTab(thatScene, null), which dropped
// the preview of the scene on the board while its window stayed open with the mode still picked.
import assert from "node:assert/strict";

globalThis.game = {
  user: { id: "gm1", isGM: true }, users: { get: () => null, contents: [] },
  settings: { register() {}, get: () => { throw new Error("unset"); }, set: async () => {} }, keybindings: { register() {} }
};
globalThis.foundry = { utils: { mergeObject: (a, b) => ({ ...a, ...b }) }, canvas: { layers: { InteractionLayer: class {} } }, applications: {} };
globalThis.CONFIG = { Canvas: { layers: {} } };
globalThis.canvas = { ready: true, scene: { id: "A", flags: {} } };
globalThis.ui = {};

const { registerDepthLayer } = await import("../scripts/depth-layer.mjs");
const view = { phase: "loading", d: {} };
const ctl = registerDepthLayer("moinens-map-parallax", { view: () => view, refresh() {}, depthNeed: () => false });
ctl.setTab(canvas.scene, "gray");
assert.equal(ctl.wanted()?.mode, "gray");
ctl.setTab({ id: "B" }, null);   // another scene's window closes
assert.equal(ctl.wanted()?.mode, "gray", "the preview of the open window stays");
ctl.setTab(canvas.scene, null);  // its own window closes
assert.equal(ctl.wanted(), null);
console.log("test-tab-preview: 1 ok");
