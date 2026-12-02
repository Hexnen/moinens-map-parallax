// Node tests: ai-gen's libraries (required, scripts/aigen.mjs) from the moinens-ai-gen checkout next to this one, the same files
// its api.parallaxLib / api.imgLib load on the page; import this file first. No copies: an ai-gen change reaches the tests here.
import { useLibs } from "../scripts/aigen.mjs";

const AG = new URL("../../moinens-ai-gen/scripts/", import.meta.url);
export const parallax = Object.freeze({ ...(await import(new URL("parallax/parallax-march.mjs", AG))), ...(await import(new URL("parallax/gl-warm.mjs", AG))) });
export const img = await import(new URL("img/img-lib.mjs", AG));
useLibs({ parallax, img, imgUrl: img.IMG_LIB_URL });
