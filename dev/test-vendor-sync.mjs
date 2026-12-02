// node dev/test-vendor-sync.mjs — the moinen-sync copy (scripts/shared/sync/, cleanup MPX-3/MPX-6) equals its MANIFEST.json
// (Data/dev-shared/moinen-sync/sync.mjs --check). Skipped when that tool is not next to this checkout (a clone of this repo alone).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tool = path.resolve(mod, "../../dev-shared/moinen-sync/sync.mjs");
if (!existsSync(tool)) {
  console.log(`test-vendor-sync: skipped (${tool} not found)`);
} else {
  const r = spawnSync(process.execPath, [tool, "--check", mod], { encoding: "utf8" });
  assert.equal(r.status, 0, (r.stdout ?? "") + (r.stderr ?? ""));
  console.log("test-vendor-sync: 1 passed");
}
