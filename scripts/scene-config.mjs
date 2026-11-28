// GM switches of one scene, in the scene's own configuration window (Basics tab): parallax on / off, the depth map (empty =
// found automatically), the ground level (empty = the most common height), strength and lean cap (empty = the world's), the
// gentle clean-up, the stored alignment with a button to align again, and the cursor light (on / off, strength, radius, shade
// outside the light, colour). The inputs are named `flags.<module>.<key>`, so the
// window's own Save writes them; nothing else is touched.
import { cleanFlag, autoEntryOf, STRENGTH_RANGE, CAP_RANGE } from "./core.mjs";
import { cleanLight, LIGHT_STRENGTH_RANGE, LIGHT_RADIUS_RANGE, LIGHT_SHADE_RANGE } from "./light.mjs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function registerSceneConfig(MODULE_ID) {
  Hooks.on("renderSceneConfig", (app, element) => {
    try {
      if (!game.user?.isGM) return;
      const root = element instanceof HTMLElement ? element : element?.[0];
      const scene = app.document;
      if (!root || !scene || root.querySelector(".mmpx-fieldset")) return;
      const tab = root.querySelector('[data-application-part="basics"]') ?? root.querySelector('.tab[data-tab="basics"]');
      if (!tab) return;
      const f = cleanFlag(scene.flags?.[MODULE_ID]), lt = cleanLight(scene.flags?.[MODULE_ID]);
      const range = (k, [min, max, step], v) => `<range-picker name="${n(k)}" min="${min}" max="${max}" step="${step}" value="${v}"></range-picker>`;
      const raw = scene.flags?.[MODULE_ID] ?? {};
      const L = (k) => esc(game.i18n.localize(`MMPX.Scene.${k}`));
      const n = (k) => `flags.${MODULE_ID}.${k}`;
      // the alignment of the scene's map (stored per map since bughunt r4), else the older scene-wide one
      const a = autoEntryOf(raw, scene.background?.src).align ?? f.align;
      const stored = raw.align !== undefined || (raw.auto && typeof raw.auto === "object" && Object.keys(raw.auto).length > 0);
      const alignText = a
        ? game.i18n.format("MMPX.Scene.AlignStored", { sx: a.sx.toFixed(4), sy: a.sy.toFixed(4), tx: a.tx.toFixed(1), ty: a.ty.toFixed(1) })
        : game.i18n.localize("MMPX.Scene.AlignNone");
      const fs = document.createElement("fieldset");
      fs.className = "mmpx-fieldset";
      fs.innerHTML = `
        <legend>${L("Legend")}</legend>
        <div class="form-group">
          <label>${L("Enabled")}</label>
          <div class="form-fields"><input type="checkbox" name="${n("enabled")}" ${f.enabled ? "checked" : ""}></div>
          <p class="hint">${L("EnabledHint")}</p>
        </div>
        <div class="form-group">
          <label>${L("Depth")}</label>
          <div class="form-fields"><file-picker name="${n("depth")}" type="image" value="${esc(f.depth)}"></file-picker></div>
          <p class="hint">${L("DepthHint")}</p>
        </div>
        <div class="form-group">
          <label>${L("Ground")}</label>
          <div class="form-fields"><input type="number" name="${n("ground")}" min="0" max="1" step="0.005" value="${f.ground ?? ""}" placeholder="${L("Auto")}"></div>
          <p class="hint">${L("GroundHint")}</p>
        </div>
        <div class="form-group">
          <label>${L("Strength")}</label>
          <div class="form-fields"><input type="number" name="${n("strength")}" min="${STRENGTH_RANGE[0]}" max="${STRENGTH_RANGE[1]}" step="${STRENGTH_RANGE[2]}" value="${f.strength ?? ""}" placeholder="${L("World")}"></div>
        </div>
        <div class="form-group">
          <label>${L("Cap")}</label>
          <div class="form-fields"><input type="number" name="${n("cap")}" min="${CAP_RANGE[0]}" max="${CAP_RANGE[1]}" step="${CAP_RANGE[2]}" value="${f.cap ?? ""}" placeholder="${L("World")}"></div>
          <p class="hint">${L("CapHint")}</p>
        </div>
        <div class="form-group">
          <label>${L("Clean")}</label>
          <div class="form-fields"><input type="checkbox" name="${n("clean")}" ${f.clean ? "checked" : ""}></div>
          <p class="hint">${L("CleanHint")}</p>
        </div>
        <div class="form-group">
          <label>${L("Align")}</label>
          <div class="form-fields"><span class="mmpx-align">${esc(alignText)}</span>
            <button type="button" class="mmpx-realign" ${stored ? "" : "disabled"}><i class="fa-solid fa-arrows-to-dot"></i> ${L("Realign")}</button></div>
          <p class="hint">${L("AlignHint")}</p>
        </div>
        <fieldset class="mmpx-light">
        <legend>${L("LightLegend")}</legend>
        <div class="form-group">
          <label>${L("Light")}</label>
          <div class="form-fields"><input type="checkbox" name="${n("light")}" ${lt.on ? "checked" : ""}></div>
          <p class="hint">${L("LightHint")}</p>
        </div>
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
        </fieldset>`;
      fs.querySelector(".mmpx-realign")?.addEventListener("click", async (ev) => {
        ev.preventDefault();
        // the button before the await: currentTarget is null once the click has finished dispatching (bughunt r3)
        const btn = ev.currentTarget;
        btn.disabled = true;
        // every map's alignment and auto-found depth (per map) and the older scene-wide alignment, in one update
        try { await scene.update({ flags: { [MODULE_ID]: { align: _del, auto: _del } } }); }
        catch (e) { btn.disabled = false; console.warn(`${MODULE_ID} | realign`, e); return; }
        fs.querySelector(".mmpx-align").textContent = game.i18n.localize("MMPX.Scene.AlignNone");
        ui.notifications?.info(game.i18n.localize("MMPX.Scene.RealignDone"));
      });
      tab.append(fs);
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
      const L = (k) => esc(game.i18n.localize(`MMPX.Tile.${k}`));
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
