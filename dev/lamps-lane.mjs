// Harness suite "lamps-lane": Foundry's own lights in relief (dev/scene-lights.md) live on a lane, GM "claude" + player "Test Gracz 1"
// (at most these two pages). A command loop: the pages stay open while commands come in as files, so a look, a clip or a cost
// run does not reload Foundry each time.
//   node dev-shared/harness/run.mjs ../../../modules/moinens-map-parallax/dev/lamps-lane --port 30020 --agent <holder> --angle
// Env: LAMPS_DIR (the command folder, required). A file <n>.gm.js / <n>.pl.js there is run on the GM / the player page (an async
//   function body; `L` = dev/lamps-rec.mjs, imported fresh each command) and answered by <n>.out.json; <n>.pull.json ({page, file})
//   pulls the page's kept recording (L.rec keep) into dev/shots/lights/<file> with a frame strip; <n>.shot.json ({page, file}) a
//   screenshot there; a command returning {pngs: {file: base64}} (L.snap) writes those files there; "quit" ends it. Changes the lane world (lights, scenes, settings): lane-prep down restores it.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Page, newContext, sleep } from "../../../dev-shared/harness/lib/cdp.mjs";

const MPX = "moinens-map-parallax";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, "shots", "lights");
export const scenarios = ["repl"];

export async function run({ b, opts, log }) {
  const port = opts.lanePort ?? 30020, DIR = process.env.LAMPS_DIR;
  if (!DIR) throw new Error("LAMPS_DIR is required");
  fs.mkdirSync(SHOTS, { recursive: true });
  const probe = new Page(b, undefined, "probe"); await probe.open(`http://127.0.0.61:${port}/join`);
  let users = [];
  for (let i = 0; i < 40 && !users.length; i++) { await sleep(500); users = await probe.ev("return [...document.querySelectorAll('select[name=userid] option')].map((o) => [o.value, o.textContent.trim()])").catch(() => []); }
  await probe.close();
  const uid = (n) => users.find(([, x]) => x === n)?.[0];
  if (!uid("claude")) throw new Error("no GM claude");
  const pages = {};
  const open = async (key) => {
    if (pages[key] && !pages[key].dead) return pages[key];
    const P = new Page(b, await newContext(b), key); await P.open();
    await P.join(`http://127.0.0.61:${port}`, uid(key === "gm" ? "claude" : "Test Gracz 1"));
    await P.s("Page.bringToFront").catch(() => {});
    pages[key] = P;
    return P;
  };
  await open("gm");
  log("gm joined; waiting for commands in " + DIR);
  const L = `const L = await import("/modules/${MPX}/dev/lamps-rec.mjs?v=" + Date.now());`;
  const done = new Set();
  for (;;) {
    const files = fs.readdirSync(DIR).filter((f) => !done.has(f)).sort((a, c) => parseInt(a) - parseInt(c));
    if (files.includes("quit")) break;
    const f = files.find((x) => /^\d+\.(gm|pl)\.js$|^\d+\.(pull|shot|close)\.json$/.test(x));
    if (!f) { await sleep(300); continue; }
    done.add(f);
    const n = parseInt(f), out = path.join(DIR, `${n}.out.json`);
    const t0 = Date.now();
    let res;
    try {
      if (/\.js$/.test(f)) {
        const key = f.includes(".gm.") ? "gm" : "pl", P = await open(key);
        await P.s("Page.bringToFront").catch(() => {});
        res = await P.ev(`${L}\n${fs.readFileSync(path.join(DIR, f), "utf8")}`, 600000);
        // {pngs: {file: base64}} (L.snap): written to dev/shots/lights/
        for (const [k, b64] of Object.entries(res?.pngs ?? {})) { fs.writeFileSync(path.join(SHOTS, k), Buffer.from(b64, "base64")); res.pngs[k] = b64.length; }
      } else {
        const a = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")), P = await open(a.page ?? "gm");
        if (f.includes(".close.")) { await P.close(); delete pages[a.page]; res = "closed"; }
        else if (f.includes(".shot.")) { await P.shot(path.join(SHOTS, a.file)); res = a.file; }
        else {
          const nb = await P.ev(`return window.__recBlob?.length ?? 0`), bufs = [];
          for (let i = 0; i < nb; i += 2 << 20) bufs.push(Buffer.from(await P.ev(`${L}\nreturn L.recChunk(${i});`), "base64"));
          await P.ev(`window.__recBlob = null; return 1;`);
          const dst = path.join(SHOTS, a.file);
          fs.writeFileSync(dst, Buffer.concat(bufs));
          spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", dst, "-vf", `fps=8/${(a.ms ?? 7000) / 1000},scale=640:-1,tile=4x2`, "-frames:v", "1", dst.replace(/\.webm$/, "-strip.jpg")]);
          res = { file: dst, bytes: nb };
        }
      }
      fs.writeFileSync(out, JSON.stringify({ ok: true, ms: Date.now() - t0, res }, null, 1));
    } catch (e) {
      fs.writeFileSync(out, JSON.stringify({ ok: false, ms: Date.now() - t0, error: String(e?.message ?? e) }, null, 1));
    }
    log(`${f} -> ${Date.now() - t0} ms`);
  }
  for (const P of Object.values(pages)) await P.close();
  return { results: {} };
}
