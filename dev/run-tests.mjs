// node dev/run-tests.mjs — every dev/test-*.mjs
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL(".", import.meta.url));
let bad = 0;
for (const f of readdirSync(dir).filter((x) => /^test-.*\.mjs$/.test(x)).sort()) {
  const r = spawnSync(process.execPath, [dir + f], { stdio: "inherit" });
  if (r.status !== 0) { bad++; console.error(`FAILED ${f}`); }
}
process.exit(bad ? 1 : 0);
