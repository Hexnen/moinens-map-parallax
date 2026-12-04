# Moinen's Map Parallax

Depth effects for whole scene maps in Foundry VTT v14, per client (nothing is synced while you play):

- **Parallax**: the background leans with the camera. Ground pixels never move, so tokens, walls, grid and fog stay aligned; roofs and crates lean away from the middle of the screen as you pan and zoom.
- **Cursor light**: each person's own pointer lights the map from its depth (shading, soft shadows, an optional surface texture).
- **Tilt-shift**: a miniature / selective-focus look with several presets (below).

Requires **Moinen's AI Gen** (its shared parallax ray search, PNG code and worker client). A scene needs a depth map (white = high, black = low) for the parallax and the light; the tilt-shift works on any scene and uses the depth map when there is one.

## Tilt-shift

A sharp band (or spot) of focus; the rest of the scene is blurred more the farther it is from it, as in a photo of a model town taken with a tilted lens. With a depth map the blur also follows height: the camera looks down at the table at a slant, so on the near side of the band (below it on screen) raised things blur first, on the far side (above it) they come into focus, and a tall building standing in the band itself softens.

### Presets

| Preset (en / pl) | Focus | Character |
|---|---|---|
| Miniature / Miniatura | narrow horizontal band, stays in the middle of the screen (follows the camera) | strong blur above and below, richer colours and contrast, a faint vignette: the classic toy-town photo |
| Gentle / Łagodny | wide horizontal band in the middle | light blur only towards the top and bottom edges, colours unchanged: meant to stay on for whole sessions |
| Cursor / Kursor | horizontal band that follows each person's own pointer | rack focus: the focal plane moves to the height of what you point at (a roof or the street below it) |
| Token / Token | an oval around your token (the one you control, else your character's token; without one, the middle of the screen) | the oval glides after the token and focuses at the token's height; switching tokens racks the focus over |
| Cinematic / Kinowy | narrow band slanted by 15 degrees, in the middle | wide horizontal blur with glowing highlights (bokeh), muted colours, a dark vignette: openings and cutscenes |

Every change eases: switching on or off, from one preset to another, the focus point following the cursor or a token, and the focal height.

### Who controls it

- **World setting "Tilt-shift"** (GM): the preset every scene uses, default **Off**.
- **Scene configuration, Parallax tab, "Tilt-shift"** (GM): *As in the world*, *Off* or any preset. The choice is shown at once on the GM's own screen (live preview) and saved with the scene.
- **World setting "Players may turn the tilt-shift off"** (GM): default **on**.
- **Client setting "Turn the tilt-shift off for me"**: for a GM always, for players only while the GM allows it.
- **Client setting "Map parallax quality"**: *Light* also makes the tilt-shift cheaper (a quarter-resolution blur with fewer taps).

### What is blurred

The tilt-shift is one filter on Foundry's primary canvas group, after this module's own parallax and light. Blurred: the map, tiles, drawings, token images, weather, and other modules' meshes in that group (moinen-maps' destruction, weather ground and puddles, Map Edge Glow). Foundry's lighting and fog read that same picture, so they agree with it. Sharp: the grid, token borders, bars, names and targets, rulers, templates, the fog's own shapes and every piece of HTML interface.

### API

`game.modules.get("moinens-map-parallax").api.tiltShift`:

- `presets`: the preset ids (`miniature`, `gentle`, `cursor`, `token`, `cinematic`).
- `status()`: what this client shows now (`preset`, `why` it is off, `focus`, `focusHeight`, `sigma`, `quality`, ...).
- `preview(id)`: this client only, never saved: show preset `id` (or `"off"`) whatever the world and scene say; `preview(null)` goes back to them.

## Surface texture (cursor light)

Bricks, roof tiles, cobbles and planks catch the cursor light: fine bumps read from the map and tile pictures, used only for the light (nothing moves). The GM decides it for everyone; details in `dev/surface-detail.md`.

- **World setting "Surface texture" / "Faktura powierzchni"** (GM): on / off for every scene, default **on**. Off here = off on every scene.
- **World setting "Surface texture strength" / "Siła faktury"** (GM): 0.05-1, default **0.8**, for scenes without their own.
- **Scene configuration, Parallax tab, light look, "Surface texture"** (GM): *As in world* (default), *Own strength* (with its own "Texture strength") or *Off*. Shown at once on the GM's screen (live preview), saved with the scene.
- **Client setting "Turn the surface texture off for me" / "Wyłącz u mnie fakturę powierzchni"**: for weaker computers.

A change of strength reaches every client at once (a shader uniform: no reload, no new bake); switching it on or off restarts the view. Up to 0.2.6 both were client settings: an old client "off" becomes "off for me", the old client strength is dropped.
`api.status().surfaceTexture` = `{on, strength, why}` (why: `client`, `world` or `scene` when off).
