# Moinen's Map Parallax

[![Foundry VTT v14](https://img.shields.io/badge/Foundry_VTT-v14-f06a2f)](https://foundryvtt.com)
[![Latest release](https://img.shields.io/github/v/release/Hexnen/moinens-map-parallax?label=release)](https://github.com/Hexnen/moinens-map-parallax/releases/latest)

Depth for flat scene maps. With a depth map (white = high, black = low), roofs and crates lean away from the middle of the
screen as you pan and zoom, while the ground never moves, so tokens, walls, grid and fog stay aligned. The same depth
drives a light that follows each person's cursor, Foundry's lights in relief, and a tilt-shift miniature look.
Everything is drawn per client; nothing is synced while you play.

![The Depth layer: the depth map as a colour ramp over the map, with the painting tools](docs/images/depth-layer.webp)
<sub>The Depth layer with the Colour ramp preview (red = high) and the Raise / lower brush. The village is a sample map with a depth map made for these screenshots.</sub>

## Features

| | |
|---|---|
| **Parallax** | Tall things lean with the camera; the lean is capped for the whole screen, never clamped pixel by pixel |
| **Cursor light** | Each person's pointer lights the map from its depth: shading, short shadows, surface texture |
| **Scene lights in relief** | Foundry's own lights follow the lean, light slopes and cast shadows from the heights |
| **Tilt-shift** | A band or oval of focus from the camera, the mouse or your token, at five strengths |
| **Depth painting** | Preview the depth, fix it with brushes, roofs, ramps and stamps; versions and undo |
| **Tokens and tiles** | Tokens ride the surface they stand on (a roof, a pit); tiles lean with the map under them |
| **Viewpoint** | For maps not drawn from straight above their middle |

## Parallax and light

![The village map without and with the lean, at the edge of the screen](docs/images/lean.webp)
<sub>Near the top-left corner of the screen. Left: the map as Foundry draws it. Right: with parallax the roofs lean away from the middle of the screen and show their walls.</sub>

![The cursor light on the village map](docs/images/cursor-light.webp)
<sub>The cursor light over the square: slopes facing it brighten, tall things cast short shadows, and here **Darken the rest** is raised.</sub>

## Tilt-shift

A sharp band (or spot) of focus; the rest of the scene is blurred more the farther it is, as in a photo of a model town.
With a depth map the blur also follows height. Pick a **source** (Camera, Mouse, Token) and a **strength** (Minimal,
Gentle, Medium, Strong, Cinematic) for the world, and override either per scene. The look follows the zoom: far out a
stronger miniature, close in almost no blur. Players may switch it off for themselves when the GM allows it.

![Tilt-shift at strength Strong on the village map](docs/images/tilt-shift.webp)
<sub>Source Camera, strength Strong: a narrow sharp band across the middle of the screen.</sub>

The tilt-shift works on any scene; without a depth map it blurs by screen position only.

## Scene settings

Each scene's configuration has a **Parallax** tab: parallax and cursor light on or off, the depth map (found
automatically, picked by hand, or made with **Generate depth**), ground level, lean strength, light look, scene lights,
tilt-shift, viewpoint, and the button that opens the Depth layer.

![The Parallax tab of the scene configuration](docs/images/scene-tab.webp)
<sub>Left: what runs on this scene and where its depth map comes from. Right, further down: the scene's tilt-shift and scene lights.</sub>

## Installation

In Foundry: **Add-on Modules → Install Module**, paste this manifest URL and click **Install**:

```
https://github.com/Hexnen/moinens-map-parallax/releases/latest/download/module.json
```

Then enable **Moinen's Map Parallax** in your world.

**Requirements**

- Foundry VTT **v14**.
- **Moinen's AI Gen** 0.1.12 or newer (required): its shared depth code and worker, and **Generate depth**.
- A depth map per scene, for the parallax and the lights: generate one (free in the browser with WebGPU, or a paid
  engine), or put a file next to the map named `<map>_depth.webp` (or `.png`, `.jpg`).
- Optional: **Moinen's Maps** (its water, damage and districts lean with the map), **Moinen's Map Edge Glow**,
  theripper93's **Splatter** (blood lies on the relief).

## Getting started

1. Open a scene, then its configuration, **Parallax** tab.
2. No depth map yet: press **Generate depth** (or put `<map>_depth.png` next to the map picture).
3. Switch on **Parallax** and **Cursor light**, then **Save**. Pan and zoom to see the lean.
4. Optional: **Edit depth on the map** opens the Depth layer to fix what the depth map got wrong.

## For module developers

`game.modules.get("moinens-map-parallax").api` has the tilt-shift's status and a local preview (`api.tiltShift`), the
viewpoint (`api.viewpoint`) and a virtual cursor for camera clients that nobody moves the mouse on (`api.subject`), used
by Moinen's OBS Director. Every option and how each part works: [docs/REFERENCE.md](docs/REFERENCE.md).

Interface languages: English and Polish.

## Credits

Made by Hexnen. Bugs and ideas: [issues](https://github.com/Hexnen/moinens-map-parallax/issues).
