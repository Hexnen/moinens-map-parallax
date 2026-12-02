// Moinen's AI Gen (required, owner 2026-12-02), reached only through its public, versioned libraries: api.parallaxLib (the
// ray search every parallax renderer builds its shader from, its CPU twin, the background program link) and api.imgLib (PNG
// code, the worker client, the 12-bit depth rounding). Nothing of ai-gen is copied here: a missing piece is added in ai-gen.
// This file holds the loaded libraries for the pure files (no Foundry at import): the page fills it on the first view
// (`loadAigen`), the depth worker from the URL main.mjs gives it (`useLibs`), the Node tests from the ai-gen checkout.
export const AIGEN_ID = "moinens-ai-gen";
/** The library versions this module is written for (ai-gen 0.1.12: parallaxLib 2, imgLib 1). */
export const PARALLAX_LIB_MIN = 2;
export const IMG_LIB_MIN = 1;
/** The parallaxLib / imgLib members used here: a library without one of them is refused. */
export const NEEDED = Object.freeze({
  parallax: ["marchGlsl", "firstSurface", "warmProgram", "warmReady"],
  img: ["pngInfo", "decodePng", "inflateZlib", "encodeDepthPng16Samples", "workerClient"]
});

/** The loaded libraries ({parallax, img}; null until loaded). */
export const aigen = { parallax: null, img: null, imgUrl: "" };

const missing = (lib, names) => names.filter((k) => lib?.[k] === undefined);

/** Put loaded libraries in place (the worker, the Node tests). Throws on a library that lacks a needed member. */
export function useLibs({ parallax, img, imgUrl } = {}) {
  if (parallax) { const m = missing(parallax, NEEDED.parallax); if (m.length) throw new Error(`ai-gen parallaxLib lacks ${m.join(", ")}`); aigen.parallax = parallax; }
  if (img) { const m = missing(img, NEEDED.img); if (m.length) throw new Error(`ai-gen imgLib lacks ${m.join(", ")}`); aigen.img = img; }
  if (imgUrl) aigen.imgUrl = imgUrl;
  return aigen;
}

/** The libraries, or throws when they are not loaded yet (a bug: every user runs after loadAigen / useLibs). */
export function lib(kind) {
  const l = aigen[kind];
  if (!l) throw new Error(`${AIGEN_ID} ${kind} library not loaded`);
  return l;
}

/**
 * Why ai-gen cannot serve this module ("" = it can): not active, no api yet (its `ready` has not finished), or a library
 * missing / too old. Pure (api = game.modules.get(AIGEN_ID)?.api).
 */
export function aigenWhy({ active = false, api = null } = {}) {
  if (!active) return "inactive";
  if (!api) return "notReady";
  const p = api.parallaxLib, i = api.imgLib;
  if (!p || typeof p.load !== "function" || !(Number(p.version) >= PARALLAX_LIB_MIN)) return "parallaxLib";
  if (!i || typeof i.load !== "function" || !i.url || !(Number(i.version) >= IMG_LIB_MIN)) return "imgLib";
  return "";
}

let loading = null;
/**
 * Load both libraries once (page only). Waits for ai-gen's api (set at the end of its `ready`, hook "aiImageGen.ready").
 * @returns {Promise<typeof aigen>} rejects with a reason when ai-gen cannot serve this module (it is required: nothing runs then)
 */
export function loadAigen() {
  loading ??= (async () => {
    const mod = () => game.modules.get(AIGEN_ID);
    if (!mod()?.active) throw new Error(`${AIGEN_ID} is not active (required)`);
    if (!mod().api) await new Promise((res) => { const id = Hooks.on("aiImageGen.ready", () => { Hooks.off("aiImageGen.ready", id); setTimeout(res, 0); }); });
    const why = aigenWhy({ active: !!mod()?.active, api: mod()?.api });
    if (why) throw new Error(`${AIGEN_ID} ${mod()?.version ?? "?"}: ${why} missing or too old (needs parallaxLib >= ${PARALLAX_LIB_MIN}, imgLib >= ${IMG_LIB_MIN})`);
    const api = mod().api;
    const [parallax, img] = await Promise.all([api.parallaxLib.load(), api.imgLib.load()]);
    return useLibs({ parallax, img, imgUrl: api.imgLib.url });
  })().catch((e) => { loading = null; throw e; });
  return loading;
}
