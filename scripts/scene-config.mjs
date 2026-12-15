// GM switches of one scene, in the scene configuration's own Parallax tab: parallax on / off and the cursor light on / off
// (together they give the mode: both, parallax only, light only), the depth map (empty = found automatically), the ground
// level (empty = the most common height), the gentle clean-up, the stored alignment with a button to align again, strength
// and lean cap (empty = the world's), the look of the cursor light (strength, radius, shade outside the light, colour) and its
// surface texture (as in the world, its own strength, or off; where it shows: as in the world, only in the light, the whole map;
// light.mjs detailChoice).
// The tab is a real ApplicationV2 tab: an entry in SceneConfig.TABS and a part in SceneConfig.PARTS (an empty template that
// the render hook fills), so Foundry switches, remembers and re-renders it like its own. The inputs are named
// `flags.<module>.<key>` and sit inside the window's form, so the window's own Save writes them; nothing else is touched.
// Every change is also shown at once on this client only (live preview, main.mjs setPreview); closing without Save puts the
// saved values back. The preview writes nothing.
import { cleanFlag, autoEntryOf, sceneMapSrc, forgetAutoPatch, STRENGTH_RANGE, CAP_RANGE } from "./core.mjs";
import {
  cleanLight, LIGHT_STRENGTH_RANGE, LIGHT_RADIUS_RANGE, LIGHT_SHADE_RANGE, cleanDetailFlag, detailChoice, DETAIL_MODES, DETAIL_STRENGTH_RANGE,
  DETAIL_KEY, DETAIL_STRENGTH_KEY, DETAIL_WHERE_KEY, DETAIL_WHERE_MODES, DETAIL_WHERE_DEFAULT, cleanDetailWhere
} from "./light.mjs";
import { settingGet } from "./sync/settings.mjs";
import { VIEW_MODES } from "./depth-view-core.mjs";
import { esc, escTextOf } from "./util.mjs";
import { flagPatch } from "./sync/lib.mjs";
import { sceneDepthApi, levelOf, hasDepth, runOf, onRun, cancelRun, runSceneDepth } from "./map-depth.mjs";
import { bakedOf } from "./depth-shape-core.mjs";
import { sceneDepthRunKind } from "./map-depth-core.mjs";


/** The id of our tab and part in the scene configuration (namespaced: other modules add tabs too). */
const TAB = "mmpx";

/** Adds the Parallax tab to SceneConfig once (init): its part goes before the footer, its tab after Foundry's own tabs. */
function addSceneTab(MODULE_ID) {
  const SC = foundry.applications?.sheets?.SceneConfig;
  if (!SC?.TABS?.sheet?.tabs || !SC.PARTS) return false;
  const tabs = SC.TABS.sheet.tabs;
  if (!tabs.some((t) => t.id === TAB)) {
    // right after Foundry's own tabs (before other modules' ones): the tab row scrolls sideways when it gets too long, and
    // this keeps ours in the visible part of a 600 px window
    const misc = tabs.findIndex((t) => t.id === "misc");
    tabs.splice(misc < 0 ? tabs.length : misc + 1, 0, { id: TAB, icon: "fa-solid fa-mountain-sun", label: "MMPX.Scene.Tab" });
  }
  if (!(TAB in SC.PARTS)) {
    // the part list is ordered: keep the footer last (delete + re-add moves it behind our part, same object)
    const footer = SC.PARTS.footer;
    if (footer) delete SC.PARTS.footer;
    SC.PARTS[TAB] = { template: `modules/${MODULE_ID}/templates/scene-tab.hbs`, scrollable: [""] };
    if (footer) SC.PARTS.footer = footer;
  }
  return true;
}

/**
 * `setPreview(scene, flag | null)` (main.mjs): the tab's unsaved values shown live on this client; null = the saved ones again
 * (the window closed or the tab was drawn again from the saved scene).
 */
export function registerSceneConfig(MODULE_ID, { setPreview = null, depth = null, viewpoint = null } = {}) {
  let tabbed = false;
  try { tabbed = addSceneTab(MODULE_ID); } catch (e) { console.warn(`${MODULE_ID} | scene config tab`, e); }
  const unpreview = (scene) => { try { setPreview?.(scene, null); } catch (e) { console.warn(`${MODULE_ID} | preview`, e); } };
  // closed without saving: the saved values again; after Save they are the same values, so nothing changes. The tab's depth
  // preview (depth-layer.mjs) lasts as long as the window.
  Hooks.on("closeSceneConfig", (app) => {
    unpreview(app.document);
    try { depth?.setTab(app.document, null); } catch (e) { console.warn(`${MODULE_ID} | depth preview`, e); }
  });
  Hooks.on("renderSceneConfig", (app, element) => {
    try {
      const root = element instanceof HTMLElement ? element : element?.[0];
      const scene = app.document;
      if (!root || !scene) return;
      let tab = root.querySelector(`.tab[data-tab="${TAB}"]`);
      if (!game.user?.isGM) {
        // players who own a scene see no empty tab
        root.querySelector(`nav [data-tab="${TAB}"]`)?.remove();
        tab?.remove();
        return;
      }
      // a sheet class that does not use Foundry's tabs (no part of ours): fall back to the end of the first tab
      if (!tab && !tabbed) tab = root.querySelector('[data-application-part="basics"]') ?? root.querySelector('.tab[data-tab="basics"]');
      if (!tab || tab.querySelector(".mmpx-scene")) return;   // a partial re-render that left our part in place
      const f = cleanFlag(scene.flags?.[MODULE_ID]), lt = cleanLight(scene.flags?.[MODULE_ID]), dt = cleanDetailFlag(scene.flags?.[MODULE_ID]);
      // the world's surface texture (what "as in the world" gives; the world switch is the master)
      const dw = detailChoice({ worldOn: settingGet(DETAIL_KEY, true, MODULE_ID) !== false, worldStrength: settingGet(DETAIL_STRENGTH_KEY, undefined, MODULE_ID) });
      // the depth preview and the Depth layer work on the scene on the board only
      const onCanvas = !!canvas?.ready && canvas.scene?.id === scene.id;
      const range = (k, [min, max, step], v) => `<range-picker name="${n(k)}" min="${min}" max="${max}" step="${step}" value="${v}"></range-picker>`;
      const raw = scene.flags?.[MODULE_ID] ?? {};
      const L = escTextOf("Scene");
      const n = (k) => `flags.${MODULE_ID}.${k}`;
      // the alignment of the scene's map (stored per map since bughunt r4), else the older scene-wide one; the map is the
      // level on the board when this scene is, else the initial level's (v14 has no Scene#background)
      const a = autoEntryOf(raw, sceneMapSrc(scene, onCanvas ? canvas.level : null)).align ?? f.align;
      const stored = raw.align !== undefined || (raw.auto && typeof raw.auto === "object" && Object.keys(raw.auto).length > 0);
      const alignText = a
        ? game.i18n.format("MMPX.Scene.AlignStored", { sx: a.sx.toFixed(4), sy: a.sy.toFixed(4), tx: a.tx.toFixed(1), ty: a.ty.toFixed(1) })
        : game.i18n.localize("MMPX.Scene.AlignNone");
      const box = (k, on, label, hint) => `
        <div class="form-group">
          <label>${L(label)}</label>
          <div class="form-fields"><input type="checkbox" name="${n(k)}" ${on ? "checked" : ""}></div>
          ${hint ? `<p class="hint">${L(hint)}</p>` : ""}
        </div>`;
      const wrap = document.createElement("div");
      wrap.className = "mmpx-scene";
      wrap.innerHTML = `
        <p class="hint mmpx-intro">${L("Intro")}</p>
        <fieldset class="mmpx-mode">
        <legend>${L("ModeLegend")}</legend>
        ${box("enabled", f.enabled, "Enabled", "EnabledHint")}
        ${box("light", lt.on, "Light", "LightHint")}
        <p class="hint mmpx-mode-now"></p>
        </fieldset>
        <fieldset class="mmpx-depth">
        <legend>${L("DepthLegend")}</legend>
        <div class="form-group">
          <label>${L("Depth")}</label>
          <div class="form-fields"><file-picker name="${n("depth")}" type="image" value="${esc(f.depth)}" placeholder="${L("Auto")}"></file-picker></div>
          <p class="hint">${L("DepthHint")}</p>
        </div>
        <div class="form-group mmpx-gen">
          <label>${L("Gen")}</label>
          <div class="form-fields">
            <button type="button" class="mmpx-gen-run" ${sceneDepthApi() ? "" : "disabled"}><i class="fa-solid fa-wand-magic-sparkles" inert></i> <span>${L("GenRun")}</span></button>
            <button type="button" class="mmpx-gen-cancel" hidden><i class="fa-solid fa-xmark" inert></i> ${L("GenCancel")}</button>
          </div>
          <div class="mmpx-gen-progress" hidden><progress max="1"></progress><span class="mmpx-gen-status"></span></div>
          <p class="hint">${L(!sceneDepthApi() ? "GenNoApi" : sceneDepthRunKind(sceneDepthApi()) === "choose" ? "GenHintChoose" : "GenHint")} ${sceneDepthApi() ? `<a class="mmpx-gen-settings"><i class="fa-solid fa-sliders" inert></i> ${L("GenSettings")}</a>` : ""}</p>
        </div>
        <div class="form-group">
          <label>${L("Ground")}</label>
          <div class="form-fields"><input type="number" name="${n("ground")}" min="0" max="1" step="0.005" value="${f.ground ?? ""}" placeholder="${L("Auto")}"></div>
          <p class="hint">${L("GroundHint")}</p>
        </div>
        ${box("clean", f.clean, "Clean", "CleanHint")}
        <div class="form-group">
          <label>${L("Align")}</label>
          <div class="form-fields"><span class="mmpx-align">${esc(alignText)}</span>
            <button type="button" class="mmpx-realign" ${stored ? "" : "disabled"}><i class="fa-solid fa-arrows-to-dot" inert></i> ${L("Realign")}</button></div>
          <p class="hint">${L("AlignHint")}</p>
        </div>
        </fieldset>
        ${depth ? `<fieldset class="mmpx-paint">
        <legend>${L("PaintLegend")}</legend>
        <div class="form-group">
          <label>${L("DepthView")}</label>
          <div class="form-fields"><select class="mmpx-depth-view">${VIEW_MODES.filter((m) => m !== "diff").map((m) => `<option value="${m}"${depth.tabMode(scene) === m ? " selected" : ""}>${esc(game.i18n.localize(`MMPX.Depth.Mode.${m}`))}</option>`).join("")}</select></div>
          <p class="hint">${L(onCanvas ? "DepthViewHint" : "DepthViewOther")}</p>
        </div>
        <div class="form-group">
          <label>${L("EditDepth")}</label>
          <div class="form-fields"><button type="button" class="mmpx-edit-depth" ${onCanvas ? "" : "disabled"}><i class="fa-solid fa-paintbrush" inert></i> ${L("EditDepthButton")}</button></div>
          <p class="hint">${L("EditDepthHint")}</p>
        </div>
        </fieldset>` : ""}
        <fieldset class="mmpx-lean">
        <legend>${L("LeanLegend")}</legend>
        ${viewpoint ? `<div class="form-group">
          <label>${L("Viewpoint")}</label>
          <div class="form-fields"><span class="mmpx-vp-now">${esc(viewpoint.text(scene))}</span>
            <button type="button" class="mmpx-vp-open" ${onCanvas ? "" : "disabled"}><i class="fa-solid fa-circle-dot" inert></i> ${L("ViewpointSet")}</button>
            <button type="button" class="mmpx-vp-centre" ${viewpoint.api.get(scene) ? "" : "disabled"}><i class="fa-solid fa-arrows-to-circle" inert></i> ${L("ViewpointCentre")}</button></div>
          <p class="hint">${L(onCanvas ? "ViewpointHint" : "ViewpointOther")}</p>
        </div>` : ""}
        <div class="form-group">
          <label>${L("Strength")}</label>
          <div class="form-fields"><input type="number" name="${n("strength")}" min="${STRENGTH_RANGE[0]}" max="${STRENGTH_RANGE[1]}" step="${STRENGTH_RANGE[2]}" value="${f.strength ?? ""}" placeholder="${L("World")}"></div>
          <p class="hint">${L("StrengthHint")}</p>
        </div>
        <div class="form-group">
          <label>${L("Cap")}</label>
          <div class="form-fields"><input type="number" name="${n("cap")}" min="${CAP_RANGE[0]}" max="${CAP_RANGE[1]}" step="${CAP_RANGE[2]}" value="${f.cap ?? ""}" placeholder="${L("World")}"></div>
          <p class="hint">${L("CapHint")}</p>
        </div>
        </fieldset>
        <fieldset class="mmpx-light">
        <legend>${L("LightLegend")}</legend>
        <div class="form-group">
          <label>${L("LightStrength")}</label>
          <div class="form-fields">${range("lightStrength", LIGHT_STRENGTH_RANGE, lt.strength)}</div>
        </div>
        <div class="form-group">
          <label>${L("LightRadius")}</label>
          <div class="form-fields">${range("lightRadius", LIGHT_RADIUS_RANGE, lt.radius)}</div>
          <p class="hint">${L("LightRadiusHint")}</p>
        </div>
        <div class="form-group">
          <label>${L("LightShade")}</label>
          <div class="form-fields">${range("lightShade", LIGHT_SHADE_RANGE, lt.shade)}</div>
          <p class="hint">${L("LightShadeHint")}</p>
        </div>
        <div class="form-group">
          <label>${L("LightColor")}</label>
          <div class="form-fields"><color-picker name="${n("lightColor")}" value="${esc(lt.color)}"></color-picker></div>
        </div>
        <div class="form-group">
          <label>${L("Detail")}</label>
          <div class="form-fields"><select name="${n("detail")}">${DETAIL_MODES.map((m) => `<option value="${m}"${dt.mode === m ? " selected" : ""}>${L(`DetailMode.${m}`)}</option>`).join("")}</select></div>
        </div>
        <div class="form-group">
          <label>${L("DetailStrength")}</label>
          <div class="form-fields">${range("detailStrength", DETAIL_STRENGTH_RANGE, dt.mode === "own" ? dt.strength : dw.strength)}</div>
          <p class="hint">${dw.on ? esc(game.i18n.format("MMPX.Scene.DetailWorld", { strength: dw.strength })) : L("DetailWorldOff")}</p>
        </div>
        <div class="form-group">
          <label>${L("DetailWhere")}</label>
          <div class="form-fields"><select name="${n("detailWhere")}">${DETAIL_WHERE_MODES.map((m) => `<option value="${m}"${dt.where === m ? " selected" : ""}>${m === "world" ? L("DetailMode.world") : game.i18n.localize(`MMPX.Settings.DetailWhere.${m}`)}</option>`).join("")}</select></div>
          <p class="hint">${esc(game.i18n.format("MMPX.Scene.DetailWhereWorld", { where: game.i18n.localize(`MMPX.Settings.DetailWhere.${cleanDetailWhere(settingGet(DETAIL_WHERE_KEY, DETAIL_WHERE_DEFAULT, MODULE_ID))}`) }))}</p>
        </div>
        </fieldset>
        <fieldset class="mmpx-others">
        <legend>${L("OthersLegend")}</legend>
        <p class="hint">${L("OthersHint")}</p>
        </fieldset>`;
      // the mode the two boxes give, said in words and kept current while they are ticked (before Save)
      const pBox = wrap.querySelector(`input[name="${n("enabled")}"]`), lBox = wrap.querySelector(`input[name="${n("light")}"]`);
      const modeNow = wrap.querySelector(".mmpx-mode-now");
      const showMode = () => {
        const k = pBox.checked ? (lBox.checked ? "Both" : "ParallaxOnly") : (lBox.checked ? "LightOnly" : "Off");
        modeNow.textContent = game.i18n.localize(`MMPX.Scene.Mode${k}`);
      };
      pBox.addEventListener("change", showMode);
      lBox.addEventListener("change", showMode);
      showMode();
      // the texture's own strength only with "own" (a disabled field is not saved: the scene keeps its stored one)
      const dSel = wrap.querySelector(`select[name="${n("detail")}"]`), dStr = wrap.querySelector(`[name="${n("detailStrength")}"]`);
      const showDetail = () => { if (dStr) dStr.disabled = dSel?.value !== "own"; };
      dSel?.addEventListener("change", showDetail);
      showDetail();
      // live preview: every change of the tab's fields, at most once a frame, goes to this client's view (nothing is written)
      const prefix = `flags.${MODULE_ID}.`;
      const values = () => {
        const o = {};
        for (const el of wrap.querySelectorAll(`[name^="${prefix}"]`)) o[el.name.slice(prefix.length)] = el.type === "checkbox" ? el.checked : el.value;
        return o;
      };
      let queued = 0;
      const onEdit = () => {
        if (queued) return;
        queued = requestAnimationFrame(() => {
          queued = 0;
          try { setPreview?.(scene, values()); } catch (e) { console.warn(`${MODULE_ID} | preview`, e); }
        });
      };
      wrap.addEventListener("input", onEdit);
      wrap.addEventListener("change", onEdit);
      unpreview(scene);   // drawn from the saved scene: drop a preview of an earlier drawing
      wrap.querySelector(".mmpx-realign")?.addEventListener("click", async (ev) => {
        ev.preventDefault();
        // the button before the await: currentTarget is null once the click has finished dispatching (bughunt r3)
        const btn = ev.currentTarget;
        btn.disabled = true;
        // every map's alignment and auto-found depth (per map) and the older scene-wide alignment, in one update (bakes stay)
        try { await flagPatch(scene, forgetAutoPatch(scene.flags?.[MODULE_ID])); }
        catch (e) { btn.disabled = false; console.warn(`${MODULE_ID} | realign`, e); return; }
        wrap.querySelector(".mmpx-align").textContent = game.i18n.localize("MMPX.Scene.AlignNone");
        ui.notifications?.info(game.i18n.localize("MMPX.Scene.RealignDone"));
      });
      // the viewpoint: its dot on the map (the window out of the way, the unsaved values saved first), or back to the middle
      wrap.querySelector(".mmpx-vp-open")?.addEventListener("click", async (ev) => {
        ev.preventDefault();
        const btn = ev.currentTarget;
        btn.disabled = true;
        try { await app.submit(); }
        catch (e) { btn.disabled = false; console.warn(`${MODULE_ID} | save before the viewpoint`, e); return; }
        try { await app.close(); } catch { /* closed */ }
        viewpoint.api.open();
      });
      wrap.querySelector(".mmpx-vp-centre")?.addEventListener("click", async (ev) => {
        ev.preventDefault();
        const btn = ev.currentTarget;
        btn.disabled = true;
        try { await viewpoint.api.set(null, scene); }
        catch (e) { btn.disabled = false; console.warn(`${MODULE_ID} | viewpoint`, e); return; }
        const now = wrap.querySelector(".mmpx-vp-now");
        if (now) now.textContent = viewpoint.text(scene);
      });
      // "Generate depth" (map-depth.mjs, ai-gen api.depth v3; v5+: ai-gen's run window): the run's state lives per scene (it
      // survives this window's re-renders: the attach at its end updates the scene); the button says "Generate again" when the
      // map has a depth
      const gen = { run: wrap.querySelector(".mmpx-gen-run"), cancel: wrap.querySelector(".mmpx-gen-cancel"), box: wrap.querySelector(".mmpx-gen-progress") };
      const { level: genLevel, src: genSrc } = levelOf(scene);
      let genHas = false;
      const paintGen = () => {
        if (!gen.run?.isConnected) return;
        const st = runOf(scene.id);
        gen.run.hidden = !!st; gen.cancel.hidden = !st || !!st.noCancel; gen.box.hidden = !st;
        gen.run.querySelector("span").textContent = game.i18n.localize(`MMPX.Scene.${genHas ? "GenAgain" : "GenRun"}`);
        if (st) {
          gen.box.querySelector(".mmpx-gen-status").textContent = st.text ?? "";
          const bar = gen.box.querySelector("progress");
          if (st.pct === null || st.pct === undefined) bar.removeAttribute("value"); else bar.value = st.pct;
        }
      };
      if (!genSrc && gen.run) gen.run.disabled = true;
      const offRun = onRun((id) => { if (id === scene.id) { if (!gen.run?.isConnected) offRun(); else paintGen(); } });
      if (genSrc) hasDepth(MODULE_ID, scene, genSrc).then((v) => { genHas = v; paintGen(); });
      paintGen();
      gen.run?.addEventListener("click", async (ev) => {
        ev.preventDefault();
        if (runOf(scene.id)) return;
        if (genHas) {
          const baked = !!bakedOf(scene.flags?.[MODULE_ID], genSrc);
          const ok = await foundry.applications.api.DialogV2.confirm({
            window: { title: game.i18n.localize("MMPX.Scene.GenAgain") }, rejectClose: false, modal: true,
            content: `<p>${L("GenAgainText")}</p>${baked ? `<p>${L("GenAgainBaked")}</p>` : ""}`
          });
          if (!ok) return;
        }
        // the tab's unsaved values first (as "On the map" does): the attach at the end updates the scene and redraws the window
        try { await app.submit(); } catch (e) { console.warn(`${MODULE_ID} | save before generating`, e); }
        runSceneDepth(scene, genLevel?.id ?? "");
      });
      gen.cancel?.addEventListener("click", (ev) => { ev.preventDefault(); cancelRun(scene.id); });
      wrap.querySelector(".mmpx-gen-settings")?.addEventListener("click", (ev) => { ev.preventDefault(); sceneDepthApi()?.scene.openSettings(scene); });
      // depth preview (this client only, never saved: the select has no name) and the way to the Depth layer
      const viewSel = wrap.querySelector(".mmpx-depth-view");
      if (viewSel && !onCanvas) viewSel.disabled = true;
      viewSel?.addEventListener("change", (ev) => {
        ev.stopPropagation();
        try { depth?.setTab(scene, viewSel.value); } catch (e) { console.warn(`${MODULE_ID} | depth preview`, e); }
      });
      wrap.querySelector(".mmpx-edit-depth")?.addEventListener("click", async (ev) => {
        ev.preventDefault();
        const btn = ev.currentTarget, mode = viewSel?.value ?? "off";
        btn.disabled = true;
        // the tab's unsaved values are saved first (dev/depth-paint.md P7): the map is edited as the GM sees it now
        try { await app.submit(); }
        catch (e) { btn.disabled = false; console.warn(`${MODULE_ID} | save before the Depth layer`, e); return; }
        // (not app.rendered: the save re-renders the window, which is not "rendered" while that runs; close() waits for it)
        try { await app.close(); } catch { /* closed */ }
        depth?.openLayer(mode);
      });
      tab.append(wrap);
    } catch (e) { console.warn(`${MODULE_ID} | scene config`, e); }
  });
}

/**
 * The per-tile opt-out (tiles.mjs, provisional): a box in the tile configuration's Appearance tab, GM only, named
 * `flags.<module>.tileOff` so the window's own Save writes it. Tiles take the map's effects by default.
 */
export function registerTileConfig(MODULE_ID) {
  Hooks.on("renderTileConfig", (app, element) => {
    try {
      if (!game.user?.isGM) return;
      const root = element instanceof HTMLElement ? element : element?.[0];
      const tile = app.document;
      if (!root || !tile || root.querySelector(".mmpx-tile")) return;
      const tab = root.querySelector('[data-application-part="appearance"]') ?? root.querySelector('.tab[data-tab="appearance"]');
      if (!tab) return;
      const L = escTextOf("Tile");
      const fs = document.createElement("fieldset");
      fs.className = "mmpx-tile";
      fs.innerHTML = `
        <legend>${L("Legend")}</legend>
        <div class="form-group">
          <label>${L("Off")}</label>
          <div class="form-fields"><input type="checkbox" name="flags.${MODULE_ID}.tileOff" ${tile.flags?.[MODULE_ID]?.tileOff === true ? "checked" : ""}></div>
          <p class="hint">${L("OffHint")}</p>
        </div>`;
      tab.append(fs);
    } catch (e) { console.warn(`${MODULE_ID} | tile config`, e); }
  });
}
