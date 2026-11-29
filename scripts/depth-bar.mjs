// The Depth layer's bar over the board and the height probe under the cursor (dev/depth-paint.md §2.2, §4.1; phase 1). Plain
// DOM in #interface (no window frame), shown only while the layer is active; imported on the first activation. Phase 2 puts
// the brush tools in front of the preview group.
//   [Depth] | preview [mode] [ramp] contours every [__ m] | opacity ◯ | [x] with the parallax | legend ground … top | status
// The probe: on pointer moves over the board (at most once a frame) the surface the GM sees there (when the map leans: the
// shader's own ray search, depth-view-core hitSurface), the median height of a small disc around it, as scene units above the
// ground (the tokens' elevation scale) and % of the map's height range.
import {
  VIEW_MODES, RAMPS, STEP_RANGE, cleanView, contourStep, heightUnits, fmtUnits, rangeShare, rampCss, sampleLinear, probeMedian, hitSurface
} from "./depth-view-core.mjs";
import { screenToUv, applyMat } from "./tiles.mjs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STATUS_MS = 400;

export function createBar(MODULE_ID, ctl, host) {
  const L = (k, d) => (d ? game.i18n.format(`MMPX.Depth.${k}`, d) : game.i18n.localize(`MMPX.Depth.${k}`));
  const units = () => canvas?.scene?.grid?.units || canvas?.dimensions?.units || "";
  const el = document.createElement("div");
  el.id = "mmpx-depth-bar";
  el.className = "mmpx-depth-bar";
  el.innerHTML = `
    <span class="mmpx-db-title"><i class="fa-solid fa-mountain-sun" inert></i> ${esc(L("Title"))}</span>
    <label class="mmpx-db-field">${esc(L("Preview"))}
      <select data-k="mode">${VIEW_MODES.map((m) => `<option value="${m}">${esc(L(`Mode.${m}`))}</option>`).join("")}</select></label>
    <label class="mmpx-db-field" data-for="ramp">${esc(L("RampLabel"))}
      <select data-k="ramp">${RAMPS.map((m) => `<option value="${m}">${esc(L(`Ramp.${m}`))}</option>`).join("")}</select></label>
    <label class="mmpx-db-field" data-for="contours">${esc(L("Step"))}
      <input type="number" data-k="step" min="${STEP_RANGE[0]}" max="${STEP_RANGE[1]}" step="any" placeholder="${esc(L("Auto"))}"><span class="mmpx-db-units"></span></label>
    <label class="mmpx-db-field" data-for="any">${esc(L("Blend"))}
      <input type="range" data-k="blend" min="0" max="1" step="0.05"></label>
    <label class="mmpx-db-field" data-for="any" data-tooltip="${esc(L("LeanHint"))}"><input type="checkbox" data-k="lean"> ${esc(L("Lean"))}</label>
    <span class="mmpx-db-legend" data-for="legend"><span class="mmpx-db-lo"></span><span class="mmpx-db-grad"></span><span class="mmpx-db-hi"></span></span>
    <span class="mmpx-db-msg"></span>`;
  (document.getElementById("interface") ?? document.body).append(el);
  const probe = document.createElement("div");
  probe.className = "mmpx-depth-probe";
  probe.hidden = true;
  document.body.append(probe);

  const q = (s) => el.querySelector(s);
  const field = (k) => q(`[data-k="${k}"]`);

  // ------------------------------------------------------------ options
  function read() {
    const o = ctl.options();
    return cleanView({
      ...o, mode: field("mode").value, ramp: field("ramp").value, blend: Number(field("blend").value), lean: field("lean").checked,
      step: field("step").value === "" ? null : Number(field("step").value)
    });
  }
  el.addEventListener("change", (ev) => { if (ev.target.dataset?.k) ctl.setOptions({ ...read(), last: field("mode").value !== "off" ? field("mode").value : ctl.options().last }); });
  // the opacity slider live while it is dragged
  field("blend").addEventListener("input", () => ctl.setOptions(read()));
  // keys typed in the bar stay in the bar (the toggle key, Foundry's own shortcuts)
  el.addEventListener("keydown", (ev) => ev.stopPropagation());

  let lastStatus = "";
  /** Fields from the options, the parts the mode needs, the legend and the state of the depth. */
  function refresh() {
    const o = ctl.options(), w = ctl.wanted();
    const mode = w?.mode ?? o.mode;
    field("mode").value = mode; field("ramp").value = o.ramp; field("blend").value = String(o.blend); field("lean").checked = o.lean;
    if (document.activeElement !== field("step")) field("step").value = o.step ?? "";
    q(".mmpx-db-units").textContent = units();
    for (const f of el.querySelectorAll("[data-for]")) {
      const k = f.dataset.for;
      f.hidden = k === "any" ? mode === "off" : k === "legend" ? !(mode === "gray" || mode === "ramp" || mode === "contours") : k !== mode;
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
  function status() {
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
    const h = probeMedian(qd, info.w, info.h, uv.x, uv.y);
    if (h === null) { probe.hidden = true; return; }
    probe.textContent = L("Probe", { h: fmtUnits(heightUnits(h, info.ground, host.distance()), units()), p: rangeShare(h, info) });
    probe.style.transform = `translate(${Math.round(p.x + 16)}px, ${Math.round(p.y + 18)}px)`;
    probe.hidden = false;
  }

  function show(on) { el.hidden = !on; if (!on) probe.hidden = true; }
  function destroy() { clearInterval(timer); cancelAnimationFrame(rq); el.remove(); probe.remove(); }

  refresh();
  return { refresh, pointer, show, destroy, el, probe };
}
