// Per-token height in the map's parallax (dev/light.md "Wysokość tokenu"): a "Parallax" tab in the token configuration and in
// the prototype token configuration (an entry in TABS + an empty part in PARTS that the render hook fills, like the scene's
// tab). Three fields, named `flags.<module>.heightMode / heightElev / heightOffset` inside the window's form, so the window's
// own Save writes them (on the prototype: every new token of the actor takes them).
//
// Live: Foundry's token configuration draws a preview clone of the token on the canvas while it is open (PlaceableConfig
// _preview, in the layer's _configPreview) and hides the original; the clone's document takes the form's values. main.mjs
// syncTokens rides that clone like any token and reads the clone's flags, so every change shows at once (a slider while it is
// dragged: the preview is fed on `input` too, not only on Foundry's `change`). Closing without Save destroys the clone: the saved
// token shows again. syncTokens never parses flags per frame: it re-reads a token's settings only when `heightRev()` changed
// (a change here, a saved token update with our flags).
import { HEIGHT_MODES, ELEV_MODES, cleanTokenHeight, offsetRange } from "./tokens.mjs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** The id of our tab and part (namespaced; the same id as the scene's tab). */
const TAB = "mmpx";
/** The flag keys of the settings (tokens.mjs cleanTokenHeight). */
export const HEIGHT_KEYS = ["heightMode", "heightElev", "heightOffset"];
/** The labels of the choices (MMPX.Token.Mode.<k>, MMPX.Token.Elev.<k>). */
const MODE_KEYS = HEIGHT_MODES, ELEV_KEYS = ELEV_MODES;

let rev = 0;
/** Bumped whenever a token's height settings may have changed (main.mjs re-reads them then, not per frame). */
export const heightRev = () => rev;
const bump = () => { rev = (rev + 1) | 0; };

/** Adds the tab to one token configuration class (TokenConfig, PrototypeTokenConfig: each mixin class has its own TABS / PARTS). */
function addTab(cls, MODULE_ID) {
  if (!cls?.TABS?.sheet?.tabs || !cls.PARTS) return false;
  const tabs = cls.TABS.sheet.tabs;
  if (!tabs.some((t) => t.id === TAB)) tabs.push({ id: TAB, icon: "fa-solid fa-mountain-sun", label: "MMPX.Token.Tab" });
  if (!(TAB in cls.PARTS)) {
    // the part list is ordered: the footer stays last (delete + re-add moves it behind our part, same object)
    const footer = cls.PARTS.footer;
    if (footer) delete cls.PARTS.footer;
    cls.PARTS[TAB] = { template: `modules/${MODULE_ID}/templates/token-tab.hbs`, scrollable: [""] };
    if (footer) cls.PARTS.footer = footer;
  }
  return true;
}

/**
 * init. `tokensOn()` = the world switch (tokens ride the parallax at all), shown as a warning line when off.
 */
export function registerTokenConfig(MODULE_ID, { tokensOn = () => true } = {}) {
  const S = foundry.applications?.sheets;
  for (const cls of [S?.TokenConfig, S?.PrototypeTokenConfig]) {
    try { addTab(cls, MODULE_ID); } catch (e) { console.warn(`${MODULE_ID} | token config tab`, e); }
  }
  // a saved change of our flags (any client): the placed token reads its settings again
  Hooks.on("updateToken", (doc, changes) => {
    const f = changes?.flags;
    if (f && (MODULE_ID in f || `-=${MODULE_ID}` in f)) bump();
    else if (changes && "flags.-=" + MODULE_ID in changes) bump();
  });
  // the preview clone goes away with the window (destroyed): the original shows its saved settings; nothing else to undo
  const onClose = () => bump();
  Hooks.on("closeTokenConfig", onClose);
  const fill = (app, element) => {
    try { fillTab(MODULE_ID, app, element, tokensOn); } catch (e) { console.warn(`${MODULE_ID} | token config`, e); }
  };
  Hooks.on("renderTokenConfig", fill);
  Hooks.on("renderPrototypeTokenConfig", fill);
}

function fillTab(MODULE_ID, app, element, tokensOn) {
  const root = element instanceof HTMLElement ? element : element?.[0];
  if (!root) return;
  const tab = root.querySelector(`.tab[data-tab="${TAB}"]`);
  if (!tab || tab.querySelector(".mmpx-token")) return;   // no part of ours (another sheet class), or a partial re-render
  const doc = app.token ?? app.document;
  const c = cleanTokenHeight(doc?.flags?.[MODULE_ID]);
  const distance = doc?.parent?.grid?.distance ?? canvas?.scene?.grid?.distance ?? game.system?.grid?.distance ?? 5;
  const units = doc?.parent?.grid?.units ?? canvas?.scene?.grid?.units ?? "";
  const r = offsetRange(distance);
  const L = (k) => esc(game.i18n.localize(`MMPX.Token.${k}`));
  const n = (k) => `flags.${MODULE_ID}.${k}`;
  const opts = (keys, cur, pre) => keys.map((k) => `<option value="${k}"${k === cur ? " selected" : ""}>${L(`${pre}.${k}`)}</option>`).join("");
  const wrap = document.createElement("div");
  wrap.className = "mmpx-token";
  wrap.innerHTML = `
    <p class="hint">${L("Intro")}</p>
    ${tokensOn() ? "" : `<p class="hint mmpx-token-warn">${L("WorldOff")}</p>`}
    <fieldset>
    <legend>${L("Legend")}</legend>
    <div class="form-group">
      <label>${L("ModeLabel")}</label>
      <div class="form-fields"><select name="${n("heightMode")}">${opts(MODE_KEYS, c.mode, "Mode")}</select></div>
      <p class="hint mmpx-token-mode-hint"></p>
    </div>
    <div class="form-group">
      <label>${L("ElevLabel")}</label>
      <div class="form-fields"><select name="${n("heightElev")}">${opts(ELEV_KEYS, c.elev, "Elev")}</select></div>
      <p class="hint mmpx-token-elev-hint"></p>
    </div>
    <div class="form-group">
      <label>${L("OffsetLabel")}${units ? ` <span class="units">(${esc(units)})</span>` : ""}</label>
      <div class="form-fields"><range-picker name="${n("heightOffset")}" min="${-r.max}" max="${r.max}" step="${r.step}" value="${c.offset}"></range-picker></div>
      <p class="hint">${L("OffsetHint")}</p>
    </div>
    </fieldset>`;
  const modeSel = wrap.querySelector(`[name="${n("heightMode")}"]`), elevSel = wrap.querySelector(`[name="${n("heightElev")}"]`);
  const offEl = wrap.querySelector(`[name="${n("heightOffset")}"]`);
  const modeHint = wrap.querySelector(".mmpx-token-mode-hint"), elevHint = wrap.querySelector(".mmpx-token-elev-hint");
  const hints = () => {
    modeHint.textContent = game.i18n.localize(`MMPX.Token.ModeHint.${modeSel.value}`);
    elevHint.textContent = game.i18n.localize(`MMPX.Token.ElevHint.${elevSel.value}`);
    // "off": the token never moves, elevation and offset do nothing (dimmed, still saved as they are)
    const off = modeSel.value === "off";
    for (const el of [elevSel, offEl]) el.closest(".form-group")?.classList.toggle("mmpx-token-idle", off);
  };
  hints();
  // live: the preview clone takes the values at once (also while a slider is dragged); at most once a frame
  const values = () => {
    const o = Number(offEl.value);
    return { heightMode: modeSel.value, heightElev: elevSel.value, heightOffset: Number.isFinite(o) ? o : 0 };
  };
  let queued = 0;
  const onEdit = () => {
    hints();
    if (queued) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      try { if (app._preview && typeof app._previewChanges === "function") app._previewChanges({ flags: { [MODULE_ID]: values() } }); }
      catch (e) { console.warn(`${MODULE_ID} | token preview`, e); }
      bump();
    });
  };
  wrap.addEventListener("input", onEdit);
  wrap.addEventListener("change", onEdit);
  tab.append(wrap);
}
