# TouchVTT

Touch screen support for Foundry VTT. If you have a tablet, a PC or a TV with a touch screen and want to play on Foundry, this
module is for you.

It is made for playing in person, with a touch device in the middle of the table to show the game, and for playing on the couch, where a touch device is more convenient than a laptop.

Compatible with Foundry 13. Support for Foundry 14 is in progress (see Templates below). Vesion 12 and older are not offically supported, but the core logic should work just fine.

## Features

### Moving around the map
- Pinch with two fingers to zoom and pan. If you prefer, zoom with two fingers and pan with three.
- The sensitivity of both gestures can be set.
- A finger that touches the canvas while another one is dragging doesn't take the drag over, so a held token stays put.
- Gestures generally feel way smoother than in the old module

### Tokens
- Drag tokens with your finger, just as you would with a mouse.
- Tap an unowned token to target it, one or several at a time.
- Rotate a token with the arrow buttons that are added to its HUD (long-press the token to open it).
- Toggle snap to grid for token movement, and delete the selected token.
- A waypoint button next to the ruler or a dragged token, on the left, on the right or off (in the settings).

### Walls and drawings
- Wall tools that work with touch: toggle chaining, undo the last wall and delete the selected wall.
- Delete the selected drawing.
- Buttons next to the selected drawings (Foundry 13 and 14): a settings button and delete. The settings are a panel with a line section (width up to 200, opacity, color), a fill section (color, opacity, texture) and a text section (text, font, size, color, opacity), and a change applies to all the selected drawings. Only the line section is open at first, and each browser remembers which sections are open. Colors are the same 16 as for templates, and every slider comes with a number field.
- The fill follows from what is set: with a texture it is a pattern, with only a color it is solid, and with neither it is off.
- A button in the drawing controls for the defaults of new drawings, with the same panel. It replaces Foundry 13's drawing configuration button and Foundry 14's palette button.

### Windows and interface
- A long touch on the canvas is a right click, and a longer one is a ping. The same goes for anything else that you would right-click.
- Move windows, scroll their content with two fingers, scroll directories with draggable items and drag and drop with touch.
- A play/pause button for GMs and a UI scale (experimental).
- Foundry's warning that the window is too small can be hidden.

## Settings

Everything above can be adjusted in the module settings. Rarely needed settings (the limits of the sliders, distances and times of the touch handling, the UI scale and debugging) are in an Advanced section at the end. As a GM you can also set the defaults of the settings for newly connecting players, or force a setting so that nobody can change it.

## Installation

In Foundry, open **Add-on Modules**, choose **Install Module** and paste the manifest URL:

```
https://github.com/Pbg4444/touch-vtt-enhanced/releases/latest/download/module.json
```


## Compatibility with other modules

This module changes the behavior of several parts of Foundry by overriding many methods (especially wall and measurement controls).
It requires [libWrapper](https://foundryvtt.com/packages/lib-wrapper/) to do that without conflicting with other modules: Foundry
installs it together with TouchVTT and won't enable TouchVTT without it.

## Development

Everything runs through npm (Node 18 or newer). The scripts read `module.json` and the version of `package.json`.

```
npm ci          # install packages once
npm run dev     # builds into dist/ and rebuilds whenever a file changes
npm run release # builds into dist/ for a release
npm run package # release, and dist/touch-vtt.zip of it
```

To build straight into the modules folder of Foundry instead, set `TOUCHVTT_OUT` to its `touch-vtt` folder (for example `TOUCHVTT_OUT=/path/to/Data/modules/touch-vtt npm run dev`). `npm run dev` and `npm run release` empty the build folder completely before they build (`npm run clean` does only that), so files of an older version don't stay behind. It only does that for an empty folder or one that holds this module.

`dist` is the module as Foundry needs it: `module.json`, `README.md`, `LICENSE`, `templates/`, `styles/` and `scripts/`. Link it into the modules folder of Foundry as `touch-vtt` to develop. A release is made by running `npm run package` and is for distribution only

## About

TouchVTT was created by Oromis ([Oromis/touch-vtt](https://github.com/Oromis/touch-vtt)) and continued by Aioros ([Aioros/touch-vtt](https://github.com/Aioros/touch-vtt)). This repository carries it on from version 3.0. Neither of them is active on this module any more: please do not contact them about it, and report problems in the [issues](https://github.com/Pbg4444/touch-vtt/issues) here instead.

**Disclaimer:** the changes since version 3.0 were written with the help of AI (Claude) and tested by hand in Foundry. They may contain mistakes. The module is provided as is, without warranty, under the GPL-3.0 license.
