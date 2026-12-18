// local-media-optimizer with "File picker only" off re-encodes image uploads and renames them (.png -> .webp). Depth maps are stored
// under the path asked for, so uploadPng must opt out with skipOptimize.
import assert from "node:assert/strict";
const sent = [];
globalThis.foundry = { applications: { apps: { FilePicker: { implementation: { createDirectory: async () => {}, upload: async (source, path, file, body, options) => { sent.push(options); return { path: `${path}/${file.name}` }; } } } } } };
const { uploadPng } = await import("../scripts/util.mjs");
await uploadPng("worlds/w/depth/a.png", new Uint8Array(40000));
assert.equal(sent[0]?.skipOptimize, true);
console.log("upload: ok");
