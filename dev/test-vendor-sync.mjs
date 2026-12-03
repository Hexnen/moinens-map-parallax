// node dev/test-vendor-sync.mjs — the vendored shared libraries equal their MANIFEST.json: the moinen-sync copy (scripts/shared/sync/,
// cleanup MPX-3/MPX-6; Data/dev-shared/moinen-sync/sync.mjs --check) and the moinen-glwarm copy (scripts/shared/glwarm/, the
// background program link, stall fix 2026-12-03; Data/dev-shared/moinen-glwarm/sync.mjs --check). A tool that is not next to this
// checkout (a clone of this repo alone) is skipped.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let n = 0;
for (const lib of ["moinen-sync", "moinen-glwarm"]) {
  const tool = path.resolve(mod, `../../dev-shared/${lib}/sync.mjs`);
  if (!existsSync(tool)) { console.log(`test-vendor-sync: ${lib} skipped (${tool} not found)`); continue; }
  const r = spawnSync(process.execPath, [tool, "--check", mod], { encoding: "utf8" });
  assert.equal(r.status, 0, `${lib}: ${r.stdout ?? ""}${r.stderr ?? ""}`);
  n++;
}
console.log(`test-vendor-sync: ${n} passed`);
