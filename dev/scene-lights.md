# Foundry's lights in relief (scene lights), 2026-12-04

Owner decision: Foundry's own lights must follow the parallax, light the relief from the depth like the cursor light AND cast
shadows from the heights, all at once ("Od razu z cieniami").

## How it works

Files: `scripts/scene-lights.mjs` (runtime), `scripts/scene-lights-core.mjs` (pure: choice, heights, the GLSL block, the patch),
`scripts/shade-glsl.mjs` (the shading GLSL shared with the cursor light), `scripts/light.mjs` (constants + JS twins `lambert`,
`shadowVis`, `lampRelief`, `lampFactor`, `ditherAt`), `scripts/filter.mjs` (`warpSource` / `warpFilterClass`).

1. **The light's meshes.** Each light source's illumination, coloration and background shaders get a patched program (Foundry's
   fragment source with our block injected after `varying vec2 vSamplerUvs;`; its `main` renamed `mmpxMain`, a new `main` multiplies
   what Foundry drew by the factor f). Built once per Foundry program, linked in the background (`warmProgram`, moinen-glwarm), swapped
   in only when linked; Foundry's own program is put back on release. All 36 light shader classes of v14 (every animation)
   patch and compile (checked live, `L.compileAll()`); a source of another shape stays Foundry's (patchFragment returns null).
   - illumination: `bg + (rgb - bg) * f` (the light's part over the darkness background; never below unlit),
   - coloration: `rgb * f`, background: `* min(f, 1)` (the light's alteration of the picture removed in shadow, never enhanced).
2. **The factor** (`mmpxLampFactor`, twin `lampFactor`): at the flat point the mesh draws, the depth gives the height h.
   relief = Lambert of the slope (the cursor light's slope map) over flat ground's Lambert at the ground height, blended to 1
   where the flat ground's light is grazing (`LAMP_REF_MIN`), faded to 0 at and above the light's height (`LAMP_ABOVE`), at most
   `LAMP_BOOST`; x the shadow march (the cursor light's `mmpxShadow`, `LAMP_STEPS_MIN..MAX` steps by ray length) x the surface
   texture's relief at `LAMP_DETAIL` of its gain; `mix(1, that, amount)` (amount ramps in / out over FADE_MS).
   Flat ground = exactly 1: Foundry's look.
3. **The light's height**: ambient = max(map height where it stands + lift, its own elevation as a height); token light = the token's
   foot height + lift. lift = the world's "Height of scene lights" or the scene's own, in grid squares (`RELIEF_SQUARES` squares per
   height unit).
4. **The warp** (`MapParallaxLightWarp`, first filter on illumination, coloration, background.lighting and darkness): the layer's
   pixel s shows what Foundry drew at the flat point the background shows at s (the map's own march), so pools and shadows lean
   with the relief. Only while the map leans (kz > 0); the darkness layer only with darkness sources on the scene.
   Players: where that flat point lies outside the client's vision, the pixel keeps Foundry's own (vision mask gate), and the masking
   filter after it still masks at s.
5. **The picture reads** (`mmpxSeen`): the coloration / background shaders read the scene picture where the parallax shows the point.

## Settings

World: `sceneLights` (on, default true), `sceneLightsHeight` (squares, 0.5-10, default 2). Scene flag: `lamps` = world / own / off,
`lampHeight` (with own). Client: `sceneLightsOff` ("off for me").

## Verification (2026-12-04, lane 20, RTX 3070 Ti, ANGLE D3D11)

- `node dev/run-tests.mjs` (dev/test-scene-lights.mjs: choice, heights, flat = 1, box shadow geometry, relief cap, fade, steps,
  shadeAt = shadowVis, seenAt, patch structure, no uniform/function name clash, lang keys).
- `node dev/check-lamps-shader.mjs`: the GLSL ES 1.00 block on the GPU = the JS twin (mean error 0.0035 = 8-bit readback), the warp
  compiles, mmpxSeen = seenAt (0.39 px). It found the first bug: the uniform `mmpxSlope` and the function `mmpxSlope` clashed (the
  function is now `mmpxSlopeAt`).
- `node dev/check-centre-shader.mjs`: the cursor light after the refactor still = its flat-floor reference.
- Live (dev/lamps-lane.mjs + dev/lamps-rec.mjs, a command loop with the pages kept open): clips in dev/shots/lights/ (gitignored):
  `wh-night-lean.webm` / `wh-night-lean-foundry.webm` (warehouse at night, the camera leaning across the vat, with / without),
  `street-night-lean.webm` / `-foundry.webm`, `wh-day.webm`, `wh-night-tiltshift-cursor.webm` (miniature tilt-shift + cursor light),
  `player-fog-walk.webm` (Test Gracz 1, walls around the vat, the token walking), `street-night-storm.webm` (moinen-maps storm).
- Player vision: on vs off for the player, 0 of 740 017 hidden pixels differ (max 1/255), 70 % of the visible ones do.
- Settings: world off / on, scene off / own (height 4) / back: programs restored and swapped back, warps removed.

## Tuning done live

- `LAMP_DETAIL` 0.1: the texture at its full gain on every pool read as an emboss filter over the whole floor (shots `_n1-on.png`),
  0.2-0.3 still stucco; the map's steady relief is already under the pools.
- `LAMP_STEPS_MIN` 16 and the dither cell = one screen px when zoomed in: a thin occluder next to a lamp gave a magnified
  checkerboard at zoom 3 (`_lamphead-on.png` vs `_lamphead-on-fine.png`).
- The darkness layer's warp skipped without darkness sources (0.73 ms at DPR 2 for an empty layer).

## Cost (GPU ms, DPR 2, RTX 3070 Ti, n = 90 stepped frames, medians; lights 5 squares, coloured)

| scene (zoom) | lights | lighting layers on / off | frame on / off | extra per frame |
|---|---|---|---|---|
| warehouse (0.25, grid 350) | 1 | 0.94 / 0.14 | 2.37 / 1.56 | +0.81 |
| | 5 | 1.80 / 0.30 | 3.27 / 1.66 | +1.61 |
| | 20 | 5.05 / 0.46 | 6.61 / 1.95 | +4.66 |
| street (0.5, grid 100) | 1 | 0.73 / 0.26 | 1.50 / 1.09 | +0.41 |
| | 5 | 0.90 / 0.28 | 1.82 / 1.19 | +0.64 |
| | 20 | 2.19 / 0.40 | 2.99 / 1.36 | +1.63 |

Most of it is the coloration layer (full resolution, every light runs the march: 4.0 of 5.05 ms at 20 big lights), then the
illumination layer (half resolution) and the warps (about 0.5 ms each on illumination / coloration). CPU: `sync` about 0.1 ms per frame.
Not done (would change the look slightly): fewer march steps in the coloration pass.

## Long tasks (dev/stall-load.mjs, MPX_HOME=ZZ-lamps-warehouse, cold join + 2 reloads + scene switches)

No stretch with more than 10 ms of this module's frames (cold; 6 of those samples were the harness polling `api.status`), ~1 ms in
`scene-lights.sync` + glwarm's background link of the 5 patched programs. The long tasks of those windows belong to Foundry's
data model, sequencer, pixel-vfx, ai-gen token coins.

## Not done / limits

- Global light and darkness sources are not shaded (darkness sources are moved by the warp).
- The vision / visionPreferred background containers are not warped.
- The warp clamps at the screen edge: a pool whose flat point lies off screen shows the nearest edge pixel.
- Roofs at a lamp's height get grazing light (darker than ground) - the cursor light's model (no inverse square), kept consistent.
- Not verified live: Map Edge Glow (not installed on the lane), GTX 1080 cost, moinen-maps destruction / puddles specifically.

## Owner confirmation (2026-12-04)

The owner confirmed all provisional choices: on by default in the world; light height 2 squares (token lights 2 squares above the
token's foot); surface texture share 0.1 in Foundry's lights; a player "off for me" switch; grazing light on roofs near a lamp's
height (same model as the cursor light, no inverse-square falloff); coloration keeps the full shadow march steps; darkness sources
and the global light are not shaded; the Polish labels as written.

## Owner confirmation: cameras (2026-12-04)

The owner confirmed all of the tilt-cam agent's provisional choices: the Kamera's virtual cursor drives the cursor light, the surface
texture and the Cursor / Token presets (centre presets stay centred); canvas.mousePosition and the cursor broadcast are untouched;
a group's height is the mean of its tokens; no subject or a planner hold sends the hand to the screen centre; 700 ms travel + 0.18 s
lag; subject floor capped at 0.3 x screen height (also for the GM's Token preset); no blur change at high zoom (open question below);
the real mouse keeps the Cursor glide (tau 0.22); the vignette quad also darkens fog and light colours.

## Depth restart loop with the parallax off (fixed 2026-12-04)

A scene with the parallax and the cursor light off but the lamps on loaded a depth-only view for the lamps; when it went live,
`depth.viewLive` -> depth-layer `apply()` saw no depth preview and gave the view back (its check knew only the tilt-shift), and
`start()` loaded it again for the lamps: a restart loop on every seat (player and GM). Each reader (depth preview, tilt-shift, lamps)
used to decide on its own when to give the view back. Now one decision: `core.mjs depthOnlyMove` + `main.mjs depthReaders /
depthNeed`, used by `start()`, `updateLook()`, depth-layer `apply()` and tiltshift `update()`; a view that serves its readers is
never restarted, a loaded depth is reused. `forLamps` and the tilt-shift's own lamps exception are gone. A view started without the
slope map restarts once when the lamps come (the worker makes the slope map at load); one that asked for it is not loaded again.
Test: dev/test-depth-readers.mjs (real main.mjs on stubs; 64 combinations). Live lane 20: parallax off + lamps on, 60 s after a
scene load: 1 load, 0 restarts (GM and Test Gracz 1); tilt on / off, depth preview on / off: 0 loads; lamps off for me: given back.

## Owner confirmation: tilt-shift zoom (2026-12-04)

Confirmed: absolute rows anchors (3/6/12/24); Kinowy gets a very gentle curve; saturation, contrast and vignette do not change with
zoom; the world setting "follows the zoom" defaults to on; a Kamera cut glides the band over 0.2 s.

## Centre lens with the parallax (owner report 2026-12-06, fixed)

"The middle of the screen gives a lens and lifts the ground." Cause: the lean cap was a clamp of each pixel's own lean
(|k zoom (s - c)| <= cap). With the defaults (strength 0.5, cap 6 %) it bound beyond a radius of cap / (k zoom) = 720 / 360 / 240 px
at zoom 1 / 2 / 3 on a 1080p screen (the screen's half-diagonal is 1101 px). Inside that disc raised surfaces were magnified around
the screen centre by 1 / (1 - k zoom (h - ground)); outside they were only shifted by the cap. A big flat roof (it reads as ground)
swelled in the middle of the screen, with a ring at the disc's edge where the magnification stopped. The ground itself never moved
(0 % of floor pixels moved in the central rings). Not the cursor light (off by default, and it follows the real pointer), not the
virtual cursor (it moves the light and the tilt-shift, never the lean centre), not the tilt-shift (the measurement has none).

Measured: `node dev/centre-lens.mjs` (the real map program, headless GPU, warehouse-interior and industrial-yard, 1920 x 1080). A
plane 0.3 above the ground, radial magnification per ring, zoom 3: before 1.087 / 1.088 / 1.056 inside 240 px, then 0.995
everywhere out to the corner, the shift flat at 19.6 px; after 1.012-1.016 in every ring, the shift growing evenly to 18.4 px at the
corner. Zoom 2: before 1.069 -> 1.002 at 360 px; after 1.019-1.024 everywhere. Film: dev/shots/centre-lens/yard-pan-z2.5.webm
(before | after | flat).

Fix: `core.mjs leanFor` (main.mjs filterState, so every shader and CPU twin gets the same kz / cap). The cap now holds for the whole
screen: kz = min(k zoom, cap / half-diagonal). L stays linear in s, no pixel is ever clamped, raised surfaces scale the same over
the whole screen. Test: dev/test-core.mjs.

## Pending owner decisions (2026-12-06)

1. **How strong the lean is when zoomed in.** With the lens gone, at a 16:9 screen the default cap (6 %) already binds from zoom
   ~0.65: from there zooming in no longer strengthens the lean, and the Strength setting only matters when zoomed out. Next to the
   old code the middle of the screen leans 65 % as far at zoom 1, 33 % at zoom 2, 22 % at zoom 3 (the screen's edges as before).
   Keep the 6 % default, or raise it (9 % gives zoom 1 its old strength in the middle, with the corners leaning 1.5x as far)?
   **Owner confirmed 2026-12-06: keep 6 %** (the owner's own default; a GM can raise "Maximum lean" per world or scene, up to 12 %).

## Tilt-shift: source and strength apart (2026-12-06)

Owner request: "trzeba przebudować też parametry tilt shift. rozdzielić źródło: token, mysz, kamera i siłę". Done in
`scripts/tiltshift-core.mjs` (SOURCES, STRENGTHS, LEGACY, decideTilt / worldChoice / sceneChoice, migrateWorld / migrateSceneFlag,
paramsOf(source, strength)) and `scripts/tiltshift.mjs` (settings, scene tab, migrate(), api).

- Source (Źródło): Kamera (`camera`, the middle of the screen), Mysz (`mouse`, this client's pointer, rack focus, tau 0.22),
  Token (`token`, an oval, rack focus, tau 0.3, x 1.3 band / x 1.1 ramp of the strength). Strength (Siła): Łagodna (`gentle`), Średnia
  (`medium`), Mocna (`strong`), Kinowa (`cinematic`). The zoom curves belong to the strength (Gentle, Strong = old Miniature and
  Cinematic unchanged; Medium between Gentle and Strong). Kinowa's vignette is still the shared multiply quad (version B).
- World: `tiltShift` now holds off / a source (default `camera`), the new `tiltShiftStrength` the strength (default `gentle`): the
  world default stays the old Łagodny look. Scene flags: `tiltShift` (world / off / source) and the new `tiltStrength` (world /
  strength), each on its own. Client: `tiltShiftOff` unchanged (no other client value existed).
- Old values are read as their look wherever they are stored (no wait for the migration): Miniatura = Kamera + Mocna, Łagodny =
  Kamera + Łagodna, Kursor = Mysz + Średnia, Token = Token + Średnia, Kinowy = Kamera + Kinowa. "token" is also a source id: it is
  read as the old preset only where no strength is stored next to it (world: no stored `tiltShiftStrength`; scene: no `tiltStrength`
  key). The active GM rewrites them once at ready (strength first, then source: no hand-over in between; scenes in one
  updateDocuments). api.preview takes (source, strength), {source?, strength?}, "off", or an old preset id.
- Hand-overs: unchanged mechanism (TRANS_MS 700 ms eased numbers, the focus target eased between the old and the new source).
  Offline clips (dev/tiltshift-motion.mjs, TM_OUT=dev/shots/tiltshift-split): no luma jumps in any clip; per-frame steps: focus at
  most 19 px while the source changes (the eased glide; the pointer itself moves up to 20 px a frame in the clip), band at most
  8 px, sigma at most 0.39 px, vignette at most 0.023 a frame.

### Owner decisions (2026-12-06): all provisional answers below ACCEPTED by the owner ("Przyjmuję")

1. Strength as named levels or a slider? Provisional: four named levels (Łagodna, Średnia, Mocna, Kinowa); Kinowa is a look of its
   own (slant, bokeh, muted colours, dark vignette) kept as the fourth "strength" so it combines with every source.
2. Do source and strength combine freely? Provisional: yes, all 12 combinations (e.g. Token + Kinowa, Mysz + Mocna).
3. Default strength per source (switching the source changes the strength too)? Provisional: no, the two are independent; the
   world default is Kamera + Łagodna (the old Łagodny).
4. The old Kursor preset becomes Mysz + Średnia: the band is wider than before (0.1 instead of 0.07 of the screen height) and the
   blur a little lighter (0.7 instead of 0.8), because Średnia sits halfway between Łagodna and Mocna. Old Token = Token + Średnia: the
   oval keeps its size (0.13), its vignette is lighter (0.04 instead of 0.18) and its glow smaller (bokeh 0.08 instead of 0.2).
   Provisional: accept these small changes (the alternative is a per-source look offset).
5. The Token oval is x 1.3 the band's half-width of the same strength (holds about as much of the scene as a band). Provisional: 1.3.
6. Off lives in the source list ("Tilt-shift: źródło: Wyłączony") rather than a separate on / off switch. Provisional: yes.
7. Players choose nothing of their own (only "Wyłącz u mnie tilt-shift"); should a player be able to pick their own source (e.g.
   Mysz) or strength? Provisional: no.
8. On a Kamera client Mysz and Token both focus on the shot's subject (band through it vs oval around it), Kamera stays in the middle
   (as confirmed 2026-12-04 for the old presets). Provisional: keep.
9. Polish names: "Tilt-shift: źródło" / "Tilt-shift: siła" in the world settings, "Źródło" / "Siła" in the scene tab; sources
   Kamera, Mysz, Token; strengths Łagodna, Średnia, Mocna, Kinowa. Provisional: as written.

## Cursor light at night (owner report 2026-12-06, fixed)

"przyciemnienie mapy do nocy, nie powinno przyciemnić światła kursora paralaksy". Cause: the cursor light is drawn by the map
filter on the background (`filter.mjs` fragmentSource, main: `a (amb + GAIN col k) + GLOW col k`), inside canvas.primary. Foundry's
night is its illumination layer (`canvas.effects.illumination`: baseline mix(ambientDaylight, ambientDarkness, darknessLevel), lights
MAXed in, half resolution outside maximum performance), drawn AFTER the primary with blend MULTIPLY. So the light was multiplied by
the darkness colour like everything else (map 3d: darkness 1, colour #303030: the light's part x 0.19). The only night path that
dims it is the scene's darkness (darkness level, colour; also darkness regions). moinen-maps does not set darkness: its day/night
only READS it (lights.mjs nightTarget, clouds, storm); its storm gloom and cloud shadows are multiplies on the primary too, but
weather (already weakened at night x (1 - 0.6 night)), not night, and left as they are. The tilt-shift's Kinowa vignette and the
cursor light's own Shade (darkening outside the light) are the light's own looks.

Fix: the night lift (`scripts/night-light.mjs`, light.mjs `nightLift` / `nightAmbient` / `isNight`, filter.mjs `fragmentSource(...,
glow)`). Where the light reaches, it also lifts Foundry's illumination: a box over the spot in `illumination.lights` runs the map
filter's program in a glow variant (the same lean, the same `direct()` - spot, Lambert, shadow march, surface texture - one source
for both, the `terms` string) and writes, blend MAX_COLOR like Foundry's own lights,
  I = (amb D + Dday w) / (amb + w),  w = GAIN col k  (per channel; nothing where k = 0)
so the map lit by day times I = a (amb D + Dday w): the light's own part exactly as by day (strength and colour), the ambient
around it and the light's shadows as dark as the night. A real light at night: it lights the relief under the cursor, its shadows
stay black.
- Day look unchanged: with the baseline = daylight (darkness 0) nothing is drawn (`isNight` false, box hidden, no GPU work); the
  map programs are byte-equal to d80b439 (dev/test-night-light.mjs). Live: darkness 0, box on vs off pixel-identical.
- Alignment: where scene-lights' warp moves the illumination layer (lamps on, the map leaning) the lift is drawn at the flat points
  (uKZ 0) and the warp moves it like the map; else the box leans itself. Live: lamps on vs "off for me" give the same lit spot.
- Players: the masking filter of the layer masks it to vision like any light. Tokens under the light are lifted too (they are in
  the primary, multiplied by the same illumination), like under a Foundry light.
- Approximations: tiles and moinen-maps' layers are lifted with the map's light at that pixel (a raised tile's own flat-plane light
  may differ slightly); the highlight knee and the "whole map" texture relief are applied to the day value before the lift;
  darkness regions darker than the scene's level are lifted from the scene's level inside the spot.
- Cost: only at night with the light on; one filter over the spot box at the layer's resolution: +0.026 ms GPU (illumination
  layer, 1280 x 800, DPR 1, RTX 3070 Ti). CPU: a few multiplications in the prerender (night-light sync).
- Owner's map 3d keeps its own light at strength 0.15 / radius 2 / shade 0: after the fix it adds the same absolute light as by day,
  which over a dark map is about the night ambient again (subtle). The default strength 1 reads as a lamp.
- Tests: dev/test-night-light.mjs (math, programs, base equality), dev/check-centre-shader.mjs (the glow program on the GPU = the
  JS twin under the light, 0 beyond the spot, parallax = flat on a flat floor).

### Moon shafts at night (owner report 2026-12-06, map 3d, fixed in moinen-maps)

"w nocy nie działają light shafty księżyca (chmury)". Two causes: (1) moinen-maps `weather/clouds.mjs` faded the godrays out
by design from darkness 0.6 and they were gone at 0.95 (`raysK = rays x (1 - ss((night - 0.6) / 0.35))`); map 3d is at darkness 1
with clouds 0.9, mode "shadows", rays on: no shafts at all. (2) The same cause as the cursor light: the shafts are drawn on the
primary (sortLayer 997, additive) and Foundry's darkness multiplies them (x 0.19 on map 3d). The owner's hypothesis holds for (2).
Shared fix (the same principle, not shared code: the cursor light needs the map's shading, the shafts their own field): a light
drawn on the map also lifts Foundry's illumination with MAX_COLOR. clouds.mjs: the shafts stay at night (raysK = rays), and a second
mesh of the same rays program (`raysGlow`, uniform `uEmit` w = 1, in `illumination.lights`, re-attached each tick as the fire and
the storm do) writes baseline + silver x RAYS_EMIT (0.35) x shaft: the moonbeams light the ground under them. By day the baseline is
the daylight: nothing drawn. Pin: moinen-maps dev/weather-depthlink.test.mjs PLAIN (only the listed NIGHTRAYS lines differ).
Settings that would also hide them: the scene's clouds `rays` off, or no cloud cover (clouds presence 0).

Clip (lane 20, map 3d copied from the owner's world, rows day / night own light 0.15 / night default light, columns before |
after; "before" = the old look emulated in the same build: no lift, no shafts at darkness 1): scratchpad night-light-ab.webm.
