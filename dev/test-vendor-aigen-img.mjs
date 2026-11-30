// node dev/test-vendor-aigen-img.mjs — the PNG helpers vendored from moinens-ai-gen (cleanup MPX-2) still equal their
// MANIFEST.json and, when the ai-gen checkout is next to this one, the source (dev/sync-aigen-img.mjs --check).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const r = spawnSync(process.execPath, [fileURLToPath(new URL("./sync-aigen-img.mjs", import.meta.url)), "--check"], { encoding: "utf8" });
assert.equal(r.status, 0, (r.stdout ?? "") + (r.stderr ?? ""));
console.log("test-vendor-aigen-img: 1 passed");
