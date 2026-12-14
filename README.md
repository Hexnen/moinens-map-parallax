# Moinen's Map Parallax

Depth effects for whole scene maps in Foundry VTT v14, per client (nothing is synced while you play):

- **Parallax**: the background leans with the camera. Ground pixels never move, so tokens, walls, grid and fog stay aligned; roofs and crates lean away from the middle of the screen as you pan and zoom. The lean is one camera over the whole screen: zooming in strengthens it until the screen's corner leans the **Maximum lean**, and from there it holds (the strength is lowered for the whole screen, never clamped pixel by pixel, so there is no magnifying lens in the middle of the screen).
- **Cursor light**: each person's own pointer lights the map from its depth (shading, soft shadows, an optional surface texture).
- **Tilt-shift**: a miniature / selective-focus look: a source of the focus and a strength, chosen apart (below).

Requires **Moinen's AI Gen** (its shared parallax ray search, PNG code and worker client). A scene needs a depth map (white = high, black = low) for the parallax and the light; the tilt-shift works on any scene and uses the depth map when there is one.

## Viewpoint (maps not drawn from straight above their middle)

The parallax assumes a map picture drawn from straight above its middle: things lean away from the middle of the screen. Some pictures are drawn from a little to one side (often from below, so the south walls show). For such a scene the GM sets the **viewpoint** (Polish: **Punkt widzenia**) with a dot on the map.

- **Setting it** (GM): scene configuration, Parallax tab, **Viewpoint**, **Set on the map**. The window closes, an orange dot appears on the map (a small ring marks the middle of the map) with a small bar at the top. Drag the dot: the lean changes while you drag (on your screen); letting go saves it with the scene and every player gets it at once, gliding over, without a reload. **Centre** (in the bar or in the tab), or dropping the dot on the ring, goes back to the middle; **Done** closes the dot. No keys.
- **What it means**: the point on the screen that things lean away from sits at the same relative place as the dot on the map (dot 70 % down the map: 70 % down the screen; it stays there while you pan and zoom). So the lean follows the camera as before, plus one constant tilt, the same everywhere: with the dot below the middle everything raised also leans a little up. When the whole map fills the screen, things lean away from the dot itself.
- The **Maximum lean** still holds for the whole screen: it is now measured to the corner farthest from that point, so a viewpoint far off the middle makes the pan-and-zoom part of the lean a little weaker (dot at the very bottom: about three quarters on a 16:9 screen, once the cap binds). Nothing is clamped pixel by pixel.
- A scene without a viewpoint looks exactly as before. Everything that follows the lean follows the viewpoint: tiles, tokens, the cursor light, Foundry's lights in relief, the tilt-shift's depth, blood, moinen-maps' elements, `api.surface`.
- Stored as the scene flag `viewpoint` = `{x, y}` (shares of the map from its left / top), one per scene (all levels). `api.viewpoint.get(scene)`, `.set({x, y} | null, scene)`, `.open()`, `.close()`.

## Tilt-shift

A sharp band (or spot) of focus; the rest of the scene is blurred more the farther it is from it, as in a photo of a model town taken with a tilted lens. With a depth map the blur also follows height: the camera looks down at the table at a slant, so on the near side of the band (below it on screen) raised things blur first, on the far side (above it) they come into focus, and a tall building standing in the band itself softens.

### Source and strength

Two separate choices (since 2026-12-06; before, five presets mixed them).

| Source (en / pl) | The sharp zone |
|---|---|
| Camera / Kamera | a horizontal band across the middle of the screen: it stays there as the camera moves |
| Mouse / Mysz | a horizontal band that follows each person's own pointer; rack focus: the focal plane moves to the height of what you point at (a roof or the street below it) |
| Token / Token | an oval around your token (the one you control, else your character's token; without one, the middle of the screen); it glides after the token and focuses at the token's height; switching tokens racks the focus over |

| Strength (en / pl) | Look |
|---|---|
| Minimal / Minimalna | half of Gentle: the same sharp zone, half the blur, half the effect of the map's heights and of the colour lift |
| Gentle / Łagodna | a wide sharp zone, light blur only towards the edges, colours unchanged: meant to stay on for whole sessions (the default) |
| Medium / Średnia | a narrower sharp zone, a clear blur, slightly richer colours |
| Strong / Mocna | the classic toy-town photo: a narrow sharp zone, strong blur above and below, richer colours and contrast, a faint vignette |
| Cinematic / Kinowa | a narrow band slanted by 15 degrees, a wide horizontal blur with glowing highlights (bokeh), muted colours, a dark vignette: openings and cutscenes |

The height the tilt-shift reads is softened over about two grid squares: thin tall things (walls) do not cut the sharp zone into a ragged edge that would crawl with a slow pan, large things (roofs) keep their height.

Any source goes with any strength. The Token oval is a little larger than a band of the same strength (x 1.3 its half-width) so it holds as much of the scene. The old presets are read as: Miniature = Camera + Strong, Gentle = Camera + Gentle, Cursor = Mouse + Medium, Token = Token + Medium, Cinematic = Camera + Cinematic (a world or scene that stored one keeps its look; the GM's client rewrites the stored values once at start).

Every change eases (0.7 s): switching on or off, another source (the focus glides from where it was to the new one: the middle, the pointer or the token), another strength, both at once, the focus point following the cursor or a token, and the focal height.

Under a moving camera: a focus on the map (the Token oval) moves with the map when you pan or zoom, so it never trails behind its token; the Mouse band stays on your pointer, which keeping still under a keyboard pan or a wheel zoom keeps the band still too. A token that leaves the screen leaves the oval waiting at the edge. The sharp zone never gets smaller than the token it holds: zoomed in close (zoom 3) the whole token stays sharp.

A strength's vignette (Strong faintly, Cinematic darkly) darkens the whole screen, not only the map: the padding, the margin past it (Moinen's Map Edge Glow draws there, when it is on) and the fog all darken the same way, so no step shows at the map's edge when you zoom out. The grid, token borders, bars and names, rulers and the UI stay as they are.

### Following the zoom

The look follows how far the camera is (an artistic choice, not optics). Far out, over the whole map, it is the full miniature: a narrower band and a stronger blur. At the zoom people play at it is the strength as described above. Zoomed in close the band widens and the blur fades to almost nothing at Foundry's maximum zoom, so it reads as a focus on the scene, not a blurred screen. Cinematic changes only a little (it is for openings, not play).

Distance is measured in **grid squares seen over the screen height**, so it means the same on every scene, grid size and screen: Foundry's maximum zoom always shows 3 squares, its default view about 22 on a 1080 px screen. The band, the ramp and the blur are multiplied by each strength's curve, the same for every source (smooth and monotone through the anchors, flat past both ends):

| Squares over the screen height | 3 (max zoom) | 6 | 12 (play) | 24+ (overview) |
|---|---|---|---|---|
| Minimal: band / blur | x2.4 / x0.15 | x1.5 / x0.55 | x1 / x1 | x0.85 / x1.25 |
| Gentle: band / blur | x2.4 / x0.15 | x1.5 / x0.55 | x1 / x1 | x0.85 / x1.25 |
| Medium | x3 / x0.12 | x1.7 / x0.52 | x1 / x1 | x0.8 / x1.27 |
| Strong | x4 / x0.1 | x1.9 / x0.5 | x1 / x1 | x0.75 / x1.3 |
| Cinematic | x1.4 / x0.75 | x1.15 / x0.9 | x1 / x1 | x1 / x1.05 |

A wheel step (a 5% jump of the picture) is glided over 0.2 s; an animated pan, a camera client's moves and a hand-over to another source or strength stay smooth too (the curves ease with the rest of the look). The world setting **"Tilt-shift follows the zoom"** (default on) and the scene's **"Follows the zoom"** (Parallax tab: *As in the world*, *On*, *Off*) keep a constant look instead; switching fades over 0.7 s.

### Camera clients (virtual cursor)

A client that nobody moves the mouse on (moinens-obs-director's **Kamera**, a recording player browser) can hand this module the subject of its current shot. Its pointer then becomes **virtual**: an invisible hand that travels to the subject on an eased path when the shot changes (from wherever it is, never jumping), then stays on it with a short lag while it walks; it rides with the map when the camera pans or zooms, and keeps its place on the screen across a cut. Everything here that follows a pointer takes the hand: the **cursor light** and its surface texture, the **Mouse** source's band and the **Token** source's oval (which then holds the whole subject and focuses at its height: the tokens' mean). The **Camera** source is unchanged: the camera already frames the action in the middle. On a Kamera client Mouse and Token therefore both focus on the shot's subject (a band through it, or an oval around it); the strength is the same choice as everywhere. Nothing is drawn, and Foundry's own pointer (hover, the cursor other users see) is never touched. Without a subject (the director's take-over) the hand goes to the middle of the screen.

### Who controls it

- **World settings "Tilt-shift: source"** (*Off*, *Camera*, *Mouse*, *Token*; default **Camera**) and **"Tilt-shift: strength"** (*Minimal*, *Gentle*, *Medium*, *Strong*, *Cinematic*; default **Gentle**) (GM): what every scene uses.
- **Scene configuration, Parallax tab, Tilt-shift: "Source"** (*As in the world*, *Off* or a source) and **"Strength"** (*As in the world* or a strength) (GM): each one on its own, so a scene can keep the world's source and change only the strength, or the other way round. The choice is shown at once on the GM's own screen (live preview) and saved with the scene.
- **World setting "Tilt-shift follows the zoom"** (GM): default **on**; **scene configuration, Parallax tab, "Follows the zoom"**: *As in the world*, *On* or *Off* (see *Following the zoom*).
- **World setting "Players may turn the tilt-shift off"** (GM): default **on**.
- **Client setting "Turn the tilt-shift off for me"**: for a GM always, for players only while the GM allows it.
- **Client setting "Map parallax quality"**: *Light* also makes the tilt-shift cheaper (a quarter-resolution blur with fewer taps).

### What is blurred

The tilt-shift is one filter on Foundry's primary canvas group, after this module's own parallax and light. Blurred: the map, tiles, drawings, token images, weather, and other modules' meshes in that group (moinen-maps' destruction, weather ground and puddles, Map Edge Glow). Foundry's lighting and fog read that same picture, so they agree with it. Sharp: the grid, token borders, bars, names and targets, rulers, templates, the fog's own shapes and every piece of HTML interface.

### API

`game.modules.get("moinens-map-parallax").api.tiltShift`:

- `sources`: `camera`, `mouse`, `token`; `strengths`: `minimal`, `gentle`, `medium`, `strong`, `cinematic`; `presets`: the old preset ids (`miniature`, `gentle`, `cursor`, `token`, `cinematic`), still taken by `preview`.
- `status()`: what this client shows now (`source`, `strength`, `preset` = `"source.strength"`, `why` it is off, `focus`, `focusHeight`, `sigma`, `band`, `ramp`, `zoom` {`on`, `weight`, `rows`, `band`, `ramp`, `blur`}, `quality`, ...).
- `preview(source, strength)`: this client only, never saved, whatever the world and scene say: `preview("mouse", "strong")`, one of them alone `preview({ strength: "cinematic" })` (the other as the world and scene have it), `preview("off")`, an old preset `preview("miniature")`; `preview(null)` goes back to them.

`game.modules.get("moinens-map-parallax").api`:

- `subject(fn, who)`: make this client's pointer virtual. `fn()` is called once per frame and returns the subject of the shot, `{ key, x, y, w, h, tokens }` in scene px (`key` names it: a new key = a new subject to travel to; `w`, `h` the framed size; `tokens` the token ids in it, for the height), or `null` (no subject now: the middle of the screen). `subject(null)` gives the real pointer back. Neither module requires the other: a caller checks `typeof api?.subject === "function"`.
- `hand()`: the virtual cursor now (`owner`, `key`, `x`, `y`, `travelling`), or `null`.

## Surface texture (cursor light)

Bricks, roof tiles, cobbles and planks catch the cursor light: fine bumps read from the map and tile pictures, used only for the light (nothing moves). The GM decides it for everyone; details in `dev/surface-detail.md`.

- **World setting "Surface texture" / "Faktura powierzchni"** (GM): on / off for every scene, default **on**. Off here = off on every scene.
- **World setting "Surface texture strength" / "Siła faktury"** (GM): 0.05-1, default **0.8**, for scenes without their own.
- **Scene configuration, Parallax tab, light look, "Surface texture"** (GM): *As in world* (default), *Own strength* (with its own "Texture strength") or *Off*. Shown at once on the GM's screen (live preview), saved with the scene.
- **Client setting "Turn the surface texture off for me" / "Wyłącz u mnie fakturę powierzchni"**: for weaker computers.

A change of strength reaches every client at once (a shader uniform: no reload, no new bake); switching it on or off restarts the view. Up to 0.2.6 both were client settings: an old client "off" becomes "off for me", the old client strength is dropped.
`api.status().surfaceTexture` = `{on, strength, why}` (why: `client`, `world` or `scene` when off).

## Scene lights (Foundry's lights in relief)

Foundry's own ambient and token lights follow the parallax (a light pool on a roof leans with the roof), light the relief from the depth like the cursor light (slopes facing a light brighter, facing away darker; flat ground exactly as Foundry draws it) and cast shadows from the heights (a tall building between a lamp and the street darkens the street). Walls, colours, coloration, animations, darkness and the players' vision stay Foundry's: nothing a wall or a player's vision hides is ever lit. Details, cost and verification in `dev/scene-lights.md`.

- **World setting "Scene lights with depth" / "Światła sceny z głębią"** (GM): on / off for every scene, default **on**.
- **World setting "Height of scene lights" / "Wysokość świateł sceny"** (GM): grid squares a light hangs above what it stands on, 0.5-10, default **2** (a light raised higher with its own elevation hangs there; a token's light hangs this far above the token).
- **Scene configuration, Parallax tab, "Scene lights" / "Światła sceny"** (GM): *As in world* (default), *Own height* (with its own "Light height") or *Off*.
- **Client setting "Turn the scene lights' depth off for me" / "Wyłącz u mnie głębię świateł sceny"**: for weaker computers (Foundry's lights then look as without this module).

`api.status().sceneLights` = `{on, height, why, amount, engaged, programs, warp, warps, lights, shaders, ...}` (why: `client`, `world` or `scene` when off).

## Splatter (blood)

With theripper93's **Splatter** active (optional; nothing here needs it), its blood becomes part of the map on every client:

- **Ground blood lies on the relief**: each of Splatter's blood layers carries the same draping filter as moinen-maps' damage, so a splat on a roof leans with the roof, a roof leaning over the street hides the blood under it, the cursor light and the tilt-shift treat it like the surface it lies on. No filter when no blood is in view, or (parallax only) when all of it lies on flat ground.
- **Blood on a token** (Splatter's token overlay) is drawn with the token's picture, so it follows the token's parallax shift and lift as it is.
- **Falls to the floor**: blood of a token flying within the viewed level goes onto that level's floor (Splatter keeps one layer per token elevation, which drew a flying token's blood over every token below it). Not with the Levels module.
- **Goes with destroyed ground** (moinen-maps): a splat whose ground breaks away after it was spilled (damage level 2 or 3: blasted, collapsed, flooded) is hidden with that ground, when the crater's entry starts; undoing or erasing the damage brings it back. Blood spilled onto damage that is already there stays on the rubble (draped into the pit). Cracks keep the blood.

`api.splatter.status()`: the blood layers, splats, buried splats and draped areas on this client. Nothing of Splatter's files or settings is changed. For the Invincible system, invincible-plus-ultra lets Splatter read Health (`scripts/gore/splatter.mjs`).
