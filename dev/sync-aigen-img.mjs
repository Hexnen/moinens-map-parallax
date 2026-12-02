// node dev/sync-aigen-img.mjs [--check] — the PNG helpers vendored from moinens-ai-gen (cleanup MPX-2, 2026-11-30).
// Source of truth: ../moinens-ai-gen/scripts/img/<file>; copy: scripts/vendor/aigen-img/<file> (map-parallax only
// "recommends" ai-gen, so it cannot import it by URL). Edit the file in ai-gen, then run this script here.
//   (no flag)  copy every file of the manifest from ai-gen and rewrite MANIFEST.json (sha256 per file)
//   --check    exit 1 when a copy differs from MANIFEST.json, or (when the ai-gen checkout is next to this one) from the source
// Hashes are taken over the text with CRLF -> LF, so a git checkout's line endings never count as drift.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VENDOR = path.join(ROOT, "scripts/vendor/aigen-img");
const SOURCE = path.resolve(ROOT, "..", "moinens-ai-gen/scripts/img");
const MANIFEST = path.join(VENDOR, "MANIFEST.json");
const FILES = ["png.mjs", "worker-client.mjs"];

const hash = (file) => createHash("sha256").update(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex");
const hasSource = fs.existsSync(SOURCE);

if (process.argv.includes("--check")) {
  const m = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
  const bad = [];
  for (const f of FILES) {
    const copy = path.join(VENDOR, f);
    if (!fs.existsSync(copy)) { bad.push(`${f}: missing`); continue; }
    const h = hash(copy);
    if (h !== m.files?.[f]) bad.push(`${f}: differs from MANIFEST.json`);
    if (hasSource && fs.existsSync(path.join(SOURCE, f)) && hash(path.join(SOURCE, f)) !== h) bad.push(`${f}: differs from moinens-ai-gen/scripts/img (run: node dev/sync-aigen-img.mjs)`);
  }
  const extra = Object.keys(m.files ?? {}).filter((f) => !FILES.includes(f));
  for (const f of extra) bad.push(`${f}: in MANIFEST.json but not synced`);
  if (bad.length) { console.error(`aigen-img: DRIFT\n  ${bad.join("\n  ")}`); process.exit(1); }
  console.log(`aigen-img: ${FILES.length} file(s) equal to MANIFEST.json${hasSource ? " and to moinens-ai-gen" : " (ai-gen checkout not found: source not compared)"}`);
} else {
  if (!hasSource) { console.error(`aigen-img: source not found: ${SOURCE}`); process.exit(1); }
  const files = {};
  for (const f of FILES) {
    fs.copyFileSync(path.join(SOURCE, f), path.join(VENDOR, f));
    files[f] = hash(path.join(VENDOR, f));
  }
  fs.writeFileSync(MANIFEST, JSON.stringify({ source: "moinens-ai-gen/scripts/img", note: "vendored copy, do not edit here: node dev/sync-aigen-img.mjs", files }, null, 2) + "\n");
  console.log(`aigen-img: synced ${FILES.length} file(s) from ${SOURCE}`);
}
