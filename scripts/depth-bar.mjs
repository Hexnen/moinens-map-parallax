// The Depth layer's bar over the board and the height probe under the cursor (dev/depth-paint.md §2.2, §4.1; phases 1-2). Plain
// DOM in #interface (no window frame), shown only while the layer is active; imported on the first activation.
//   [Depth] | tool  size [__]  strength ◯  softness ◯  height [__ m] [dropper] | undo redo save [x] autosave  state |
//   preview [mode] [ramp] contours every [__ m] | opacity ◯ | [x] with the parallax | legend ground … top | status
// The brush group shows with a brush tool or the eyedropper (scene controls); its values are the client's (depth-layer.mjs).
// The probe: on pointer moves over the board (at most once a frame) the surface the GM sees there (when the map leans: the
// shader's own ray search, depth-view-core hitSurface), the median height of a small disc around it, as scene units above the
// ground (the tokens' elevation scale) and % of the map's height range; with a paint session also the generated height there.
import {
  VIEW_MODES, RAMPS, STEP_RANGE, cleanView, contourStep, heightUnits, fmtUnits, rangeShare, rampCss, sampleLinear, probeMedian, hitSurface,
  unitsPerHeight
} from "./depth-view-core.mjs";
import { BRUSHES, SHAPES, SIZE_RANGE, ROOFS, CURVES, BUILTIN_STAMPS, BUILTIN, RISE_RANGE, EDGE_RANGE } from "./depth-edit-core.mjs";
import { stampLabel } from "./depth-shape-core.mjs";
import { screenToUv, applyMat } from "./tiles.mjs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STATUS_MS = 400;

export function createBar(MODULE_ID, ctl, host) {
  const L = (k, d) => (d ? game.i18n.format(`MMPX.Depth.${k}`, d) : game.i18n.localize(`MMPX.Depth.${k}`));
  const units = () => canvas?.scene?.grid?.units || canvas?.dimensions?.units || "";
  const btn = (k, icon, tip) => `<button type="button" class="mmpx-db-btn" data-act="${k}" data-tooltip="${esc(L(tip))}" aria-label="${esc(L(tip))}"><i class="${icon}" inert></i></button>`;
  const el = document.createElement("div");
  el.id = "mmpx-depth-bar";
  el.className = "mmpx-depth-bar";
  el.innerHTML = `
    <span class="mmpx-db-title"><i class="fa-solid fa-mountain-sun" inert></i> ${esc(L("Title"))}</span>
    <span class="mmpx-db-group mmpx-db-brush" data-brush>
      <span class="mmpx-db-tool"></span>
      <label class="mmpx-db-field" data-tools="${[...BRUSHES, "ramp", "stamp"].join(" ")}" data-tooltip="${esc(L("SizeHint"))}">${esc(L("Size"))}
        <input type="number" data-b="size" min="${SIZE_RANGE[0]}" max="${SIZE_RANGE[1]}" step="0.1"></label>
      <label class="mmpx-db-field" data-tools="${BRUSHES.join(" ")}" data-tooltip="${esc(L("StrengthHint"))}">${esc(L("Strength"))} <input type="range" data-b="strength" min="0.05" max="1" step="0.05"></label>
      <label class="mmpx-db-field" data-tools="${[...BRUSHES, "ramp"].join(" ")}">${esc(L("Soft"))} <input type="range" data-b="soft" min="0" max="1" step="0.05"></label>
      <label class="mmpx-db-field" data-tools="set pick rect poly stamp" data-tooltip="${esc(L("TargetHint"))}">${esc(L("Target"))}
        <input type="number" data-b="target" step="any"><span class="mmpx-db-units"></span></label>
      <label class="mmpx-db-field" data-tools="rect poly" data-tooltip="${esc(L("RoofHint"))}">${esc(L("Roof"))}
        <select data-b="roof">${ROOFS.map((m) => `<option value="${m}">${esc(L(`RoofKind.${m}`))}</option>`).join("")}</select></label>
      <label class="mmpx-db-field" data-tools="rect poly stamp" data-rise data-tooltip="${esc(L("RiseHint"))}">${esc(L("Rise"))}
        <input type="number" data-b="rise" min="0" step="any"><span class="mmpx-db-units"></span></label>
      <label class="mmpx-db-field" data-tools="rect poly" data-tooltip="${esc(L("EdgeHint"))}">${esc(L("Edge"))}
        <input type="number" data-b="edge" min="${EDGE_RANGE[0]}" max="${EDGE_RANGE[1]}" step="0.1"></label>
      <label class="mmpx-db-field" data-tools="ramp" data-tooltip="${esc(L("CurveHint"))}">${esc(L("Curve"))}
        <select data-b="curve">${CURVES.map((m) => `<option value="${m}">${esc(L(`CurveKind.${m}`))}</option>`).join("")}</select></label>
      <label class="mmpx-db-field" data-tools="stamp" data-tooltip="${esc(L("StampHint"))}">${esc(L("Stamp"))}
        <select data-b="stamp"></select></label>
      <span data-tools="stamp">${btn("addStamp", "fa-solid fa-file-arrow-up", "AddStamp")}</span>
      <label class="mmpx-db-field" data-tools="stamp">${esc(L("Angle"))}
        <input type="number" data-b="angle" min="-360" max="360" step="15"></label>
      <span class="mmpx-db-field mmpx-db-hint" data-tools="poly">${esc(L("PolyHint"))}</span>
      <span data-tools="${[...BRUSHES, ...SHAPES].join(" ")} pick">${btn("pick", "fa-solid fa-eye-dropper", "PickHint")}</span>
      <span class="mmpx-db-sep"></span>
      ${btn("undo", "fa-solid fa-rotate-left", "Undo")}${btn("redo", "fa-solid fa-rotate-right", "Redo")}${btn("save", "fa-solid fa-floppy-disk", "Save")}
      <label class="mmpx-db-field" data-tooltip="${esc(L("AutosaveHint"))}"><input type="checkbox" data-b="autosave"> ${esc(L("Autosave"))}</label>
      ${btn("versions", "fa-solid fa-clock-rotate-left", "Versions")}${btn("clear", "fa-solid fa-trash-can", "ClearAll")}${btn("bake", "fa-solid fa-fire", "Bake")}
      <span data-baked>${btn("unbake", "fa-solid fa-fire-flame-simple", "Unbake")}</span>
      <span class="mmpx-db-state"></span>
      <span class="mmpx-db-lock" hidden><span class="mmpx-db-lock-who"></span> ${btn("take", "fa-solid fa-hand", "Take")}</span>
    </span>
    <span class="mmpx-db-gen" hidden><i class="fa-solid fa-triangle-exclamation" inert></i> ${esc(L("Regenerated"))}
      <button type="button" class="mmpx-db-txt" data-act="genKeep">${esc(L("GenKeep"))}</button>
      <button type="button" class="mmpx-db-txt" data-act="genOffsets">${esc(L("GenOffsets"))}</button>
      <button type="button" class="mmpx-db-txt" data-act="genAll">${esc(L("GenAll"))}</button></span>
    <label class="mmpx-db-field">${esc(L("Preview"))}
      <select data-k="mode">${VIEW_MODES.map((m) => `<option value="${m}">${esc(L(`Mode.${m}`))}</option>`).join("")}</select></label>
    <label class="mmpx-db-field" data-for="ramp">${esc(L("RampLabel"))}
      <select data-k="ramp">${RAMPS.map((m) => `<option value="${m}">${esc(L(`Ramp.${m}`))}</option>`).join("")}</select></label>
    <label class="mmpx-db-field" data-for="contours">${esc(L("Step"))}
      <input type="number" data-k="step" min="${STEP_RANGE[0]}" max="${STEP_RANGE[1]}" step="any" placeholder="${esc(L("Auto"))}"><span class="mmpx-db-units"></span></label>
    <label class="mmpx-db-field" data-for="any">${esc(L("Blend"))}
      <input type="range" data-k="blend" min="0" max="1" step="0.05"></label>
    <label class="mmpx-db-field" data-for="lean" data-tooltip="${esc(L("LeanHint"))}"><input type="checkbox" data-k="lean"> ${esc(L("Lean"))}</label>
    <label class="mmpx-db-field" data-for="any" data-tooltip="${esc(L("TopHint"))}"><input type="checkbox" data-k="top"> ${esc(L("Top"))}</label>
    <label class="mmpx-db-field" data-damage data-tooltip="${esc(L("HideDamageHint"))}"><input type="checkbox" data-k="hideDamage"> ${esc(L("HideDamage"))}</label>
    <span class="mmpx-db-legend" data-for="legend"><span class="mmpx-db-lo"></span><span class="mmpx-db-grad"></span><span class="mmpx-db-hi"></span></span>
    <span class="mmpx-db-msg"></span>`;
  (document.getElementById("interface") ?? document.body).append(el);
  const probe = document.createElement("div");
  probe.className = "mmpx-depth-probe";
  probe.hidden = true;
  document.body.append(probe);

  const q = (s) => el.querySelector(s);
  const field = (k) => q(`[data-k="${k}"]`);
  const bf = (k) => q(`[data-b="${k}"]`);

  // ------------------------------------------------------------ options
  function read() {
    const o = ctl.options();
    return cleanView({
      ...o, mode: field("mode").value, ramp: field("ramp").value, blend: Number(field("blend").value), lean: field("lean").checked, top: field("top").checked,
      hideDamage: field("hideDamage").checked,
      step: field("step").value === "" ? null : Number(field("step").value)
    });
  }
  el.addEventListener("change", (ev) => { if (ev.target.dataset?.k) ctl.setOptions({ ...read(), last: field("mode").value !== "off" ? field("mode").value : ctl.options().last }); });
  // the opacity slider live while it is dragged
  field("blend").addEventListener("input", () => ctl.setOptions(read()));
  // the brush: taken at once (sliders while dragged), the height in scene units above the ground
  const brushIn = (ev) => {
    const k = ev.target.dataset?.b;
    if (!k) return;
    if (k === "autosave") { ctl.setBrush({ autosave: ev.target.checked }); return; }
    if (k === "roof" || k === "curve" || k === "stamp") { ctl.setBrush({ [k]: ev.target.value }); return; }
    if (ev.target.value === "") return;
    const n = Number(ev.target.value);
    if (!Number.isFinite(n)) return;
    ctl.setBrush({ [k]: k === "target" || k === "rise" ? n / unitsPerHeight(host.distance()) : n });
  };
  el.addEventListener("input", (ev) => { if (ev.target.type === "range" && ev.target.dataset?.b) brushIn(ev); });
  el.addEventListener("change", brushIn);
  el.addEventListener("click", (ev) => {
    const a = ev.target.closest?.("[data-act]")?.dataset.act;
    if (!a) return;
    if (a === "undo") ctl.undo();
    else if (a === "redo") ctl.redo();
    else if (a === "save") ctl.saveNow();
    else if (a === "pick") ui.controls?.activate?.({ control: "mmpxDepth", tool: "pick" });
    else if (a === "versions") ctl.versionsDialog();
    else if (a === "clear") ctl.clearAll(true);
    else if (a === "bake") ctl.bake(true);
    else if (a === "unbake") ctl.unbake(true);
    else if (a === "take") ctl.takeOver(true);
    else if (a === "addStamp") ctl.addStampDialog();
    else if (a === "genKeep") ctl.genAnswer("keep");
    else if (a === "genOffsets") ctl.genAnswer("offsets");
    else if (a === "genAll") ctl.genAnswer("all");
    refresh();
  });
  // keys typed in the bar stay in the bar (the layer's keys, Foundry's own shortcuts)
  el.addEventListener("keydown", (ev) => ev.stopPropagation());

  let lastStatus = "";
  /** Fields from the options, the parts the mode needs, the legend and the state of the depth. */
  function refresh() {
    const o = ctl.options(), w = ctl.wanted();
    const mode = w?.mode ?? o.mode;
    brushRefresh();
    field("mode").value = mode; field("ramp").value = o.ramp; field("blend").value = String(o.blend); field("lean").checked = o.lean; field("top").checked = o.top;
    field("hideDamage").checked = o.hideDamage;
    if (document.activeElement !== field("step")) field("step").value = o.step ?? "";
    for (const u of el.querySelectorAll(".mmpx-db-units")) u.textContent = units();
    for (const f of el.querySelectorAll("[data-for]")) {
      const k = f.dataset.for;
      f.hidden = k === "any" ? mode === "off" : k === "legend" ? !(mode === "gray" || mode === "ramp" || mode === "contours")
        : k === "lean" ? mode === "off" || mode === "diff" : k !== mode;
    }
    const v = host.view(), info = v?.phase === "live" ? v.info : null;
    if (info) {
      const d = host.distance(), u = units();
      q(".mmpx-db-lo").textContent = fmtUnits(0, u);
      q(".mmpx-db-hi").textContent = fmtUnits(heightUnits(info.hMax, info.ground, d), u);
      q(".mmpx-db-grad").style.background = rampCss(mode === "ramp" ? o.ramp : "gray");
      if (mode === "contours") field("step").placeholder = `${L("Auto")} ${fmtUnits(contourStep({ ...o, step: null }, info, d).units)}`;
    }
    status();
  }
  /** The brush group: shown with a brush / the eyedropper; values, the undo / redo / save buttons, the save state. */
  function brushRefresh() {
    const t = ctl.paintTool(), on = BRUSHES.includes(t) || SHAPES.includes(t) || t === "pick", g = q("[data-brush]");
    g.hidden = !on;
    extras();
    if (!on) return;
    const b = ctl.brush(), s = ctl.session(), act = document.activeElement, uph = unitsPerHeight(host.distance());
    q(".mmpx-db-tool").textContent = L(`Tool.${t}`);
    if (act !== bf("size")) bf("size").value = String(b.size);
    bf("strength").value = String(b.strength); bf("soft").value = String(b.soft); bf("autosave").checked = b.autosave;
    if (act !== bf("target")) bf("target").value = fmtUnits(b.target * uph);
    // phase 3: the shapes' fields, each shown with the tools it serves
    for (const f of g.querySelectorAll("[data-tools]")) f.hidden = !f.dataset.tools.split(" ").includes(t);
    q("[data-rise]").hidden ||= (t === "rect" || t === "poly") && b.roof === "flat";
    bf("roof").value = b.roof; bf("curve").value = b.curve;
    if (act !== bf("rise")) bf("rise").value = fmtUnits(b.rise * uph);
    if (act !== bf("edge")) bf("edge").value = String(b.edge);
    if (act !== bf("angle")) bf("angle").value = String(b.angle);
    if (t === "stamp") {
      const ids = [...BUILTIN_STAMPS.map((n) => `${BUILTIN}${n}`), ...ctl.stampList()];
      if (!ids.includes(b.stamp)) ids.push(b.stamp);
      const key = ids.join("|");
      if (bf("stamp").dataset.key !== key) {
        bf("stamp").dataset.key = key;
        bf("stamp").innerHTML = ids.map((id) => `<option value="${esc(id)}">${esc(id.startsWith(BUILTIN) ? L(`StampKind.${stampLabel(id)}`) : stampLabel(id))}</option>`).join("");
      }
      bf("stamp").value = b.stamp;
    }
    q("[data-baked]").hidden = !ctl.isBaked();
    const busy = !!s?.busy;
    for (const k of ["versions", "clear", "bake"]) q(`[data-act="${k}"]`).disabled = busy || s?.phase === "error";
    q('[data-act="undo"]').disabled = !s?.canUndo;
    q('[data-act="redo"]').disabled = !s?.canRedo;
    q('[data-act="save"]').disabled = !s?.unsaved || s.saving;
    const k = !s ? "" : s.phase === "prep" || s.phase === "reload" ? "Prep" : s.phase === "error" ? "PaintError" : s.saving ? "Saving" : s.unsaved ? "Unsaved" : "Saved";
    const st = q(".mmpx-db-state");
    st.textContent = k ? L(`State.${k}`) : "";
    st.dataset.state = k;
  }
  /** The lock, the "generated again" warning, the destruction toggle (cheap: compared with what is shown). */
  let extrasKey = "";
  function extras() {
    const lk = ctl.lockInfo(), gen = ctl.genWarning(), dmg = ctl.hasDamage();
    const key = `${lk.state}|${lk.name}|${gen}|${dmg}`;
    if (key === extrasKey) return;
    extrasKey = key;
    const box = q(".mmpx-db-lock");
    box.hidden = lk.state !== "other";
    q(".mmpx-db-lock-who").textContent = lk.state === "other" ? L("PaintingNow", { name: lk.name }) : "";
    q(".mmpx-db-gen").hidden = !gen;
    q("[data-damage]").hidden = !dmg;
  }
  function status() {
    extras();
    const v = host.view();
    let k = "";
    if (!canvas?.scene) k = "NoScene";
    else if (!v || v.phase === "off") {
      const why = v?.d?.why ?? "";
      k = v?.status === "noDepth" ? "NoDepth" : v?.status === "error" ? "Error" : why === "video" ? "Video" : why === "noBackground" ? "NoMap"
        : ctl.wanted() ? "Loading" : "";
    } else if (v.phase !== "live") k = "Loading";
    const s = k ? L(`Status.${k}`, { error: v?.error ?? "" }) : "";
    if (s !== lastStatus) { lastStatus = s; q(".mmpx-db-msg").textContent = s; q(".mmpx-db-msg").hidden = !s; if (!k) refreshLegend(); }
    // (the save state changes on its own: autosave, the upload)
    const ps = ctl.session(), st = q(".mmpx-db-state")?.dataset.state ?? "";
    const want = !ps ? "" : ps.phase === "prep" || ps.phase === "reload" ? "Prep" : ps.phase === "error" ? "PaintError" : ps.saving ? "Saving" : ps.unsaved ? "Unsaved" : "Saved";
    if (want !== st && !q("[data-brush]").hidden) brushRefresh();
  }
  // a status turning "live" also needs the legend
  let refreshing = false;
  function refreshLegend() { if (!refreshing) { refreshing = true; queueMicrotask(() => { refreshing = false; refresh(); }); } }
  const timer = setInterval(status, STATUS_MS);

  // ------------------------------------------------------------ probe
  let rq = 0;
  function pointer(p) {
    if (rq) return;
    rq = requestAnimationFrame(() => { rq = 0; measure(p); });
  }
  function measure(p) {
    const v = host.view(), info = v?.info, qd = v?.base?.resource?.data, m = host.background();
    if (!p.over || !ctl.onLayer || v?.phase !== "live" || !info || !qd || !m || m.destroyed) { probe.hidden = true; return; }
    const o = m._texture?.orig, wt = m.worldTransform;
    const view = canvas.app.view.getBoundingClientRect();
    const M = o?.width ? screenToUv(wt, o.width, o.height, m.anchor?.x ?? 0, m.anchor?.y ?? 0) : null;
    if (!M) { probe.hidden = true; return; }
    const s = { x: p.x - view.left, y: p.y - view.top };
    const heightAt = (pt) => { const uv = applyMat(M, pt.x, pt.y); return sampleLinear(qd, info.w, info.h, uv.x, uv.y); };
    // the surface the GM sees: leaning with the map, unless a flat preview covers it
    const fs = host.frameState(), shown = ctl.wanted();
    const lean = fs?.kz > 0 && (!shown || shown.lean) ? fs : null;
    const screenW = Math.hypot(wt.a, wt.b) * o.width;
    const hit = hitSurface(s, lean, heightAt, { ground: info.ground, hMin: info.hMin, hMax: info.hMax, texPerPx: screenW > 0 ? info.w / screenW : 1 });
    const uv = applyMat(M, hit.src.x, hit.src.y);
    // with a paint session: its 16-bit heights, and what the model made there
    const ps = ctl.session(), tp = { x: uv.x * info.w, y: uv.y * info.h };
    const hp = ps?.phase === "ready" ? ps.heightAt(tp) : null;
    const h = hp ?? probeMedian(qd, info.w, info.h, uv.x, uv.y);
    if (h === null) { probe.hidden = true; return; }
    const d = host.distance(), u = units(), gen = hp !== null ? ps.generatedAt(tp) : null;
    probe.textContent = gen !== null && Math.abs(gen - h) > 0.5 / 255
      ? L("ProbeEdit", { h: fmtUnits(heightUnits(h, info.ground, d), u), g: fmtUnits(heightUnits(gen, info.ground, d), u) })
      : L("Probe", { h: fmtUnits(heightUnits(h, info.ground, d), u), p: rangeShare(h, info) });
    probe.style.transform = `translate(${Math.round(p.x + 16)}px, ${Math.round(p.y + 18)}px)`;
    probe.hidden = false;
  }

  function show(on) { el.hidden = !on; if (!on) probe.hidden = true; }
  function destroy() { clearInterval(timer); cancelAnimationFrame(rq); el.remove(); probe.remove(); }

  refresh();
  return { refresh, pointer, show, destroy, el, probe };
}
