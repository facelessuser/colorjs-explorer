<p align="center">
  <img src="page/logo.svg" alt="Color.js Explorer logo" width="128">
</p>

# Color.js Explorer

An environment to explore color spaces with [Color.js](https://github.com/color-js/color.js), and to regenerate what is
found from the command line. It is [ColorAide Explorer](https://github.com/facelessuser/coloraide-explorer) with all of
its color math replaced. It needs Node 26 or later, and a browser.

**[Try it in your browser](https://facelessuser.github.io/colorjs-explorer/)**, without installing anything.

![The window, with slices of sRGB inside the wires of Display P3 in 3D and its controls](images/screenshot.png)

```
npm install
```

```
node src/cli.js explore                       # Open the window
node src/cli.js explore mine.json             # Open a scene, creating it when saved
node src/cli.js explore --scenes examples     # Start with the examples
node src/cli.js render mine.json -o mine.png  # Draw a scene without a window
```

`--color` uses another copy of Color.js, such as a checkout with a change that is not released yet:

```
node src/cli.js explore --color ../color.js
node src/cli.js render mine.json -o after.png --color ../color.js
```

It is read when the tool starts, so start it again after changing something.

What is shown is a scene, which is a small JSON file:

```json
{
  "space": "oklch",
  "cut": {"channel": "h", "at": 30},
  "camera": {"azimuth": 300, "elevation": 20},
  "layers": [
    {"type": "gamut", "gamut": "srgb"},
    {"type": "gamut", "gamut": "p3", "style": "wire"},
    {"type": "gamut-map", "colors": ["color(display-p3 0 1 0)"], "methods": ["clip", "css", "raytrace"]}
  ]
}
```

| Layer | Views | What it shows |
| --- | --- | --- |
| `gamut` | 3D, 2D, CIE | All colors of a gamut, or of a brighter one with a `peak` luminance, such as in HDR |
| `slice` | 3D | A slice through a gamut, with or without a `border` |
| `volume` | 3D | What is left of a gamut after cutting it, with the same fields as `cut` |
| `area` | 2D | A part of a gamut, with `ranges` for the channels that the slice shows |
| `colors` | 3D, 2D, CIE | Colors, which can be connected |
| `interpolate` | 3D, 2D, CIE, channels | What `range()` and `steps()` do |
| `gamut-map` | 3D, 2D, CIE | Where `toGamut()` takes colors |
| `mapped` | 2D | Everything on a slice after `toGamut()` |
| `gamut-sweep` | mapping | How much each method of `toGamut()` changes, for every hue or any other channel |
| `contrast` | contrast | How much text stands out from a background, for each algorithm of `contrast()` |
| `delta-e` | 3D, 2D, CIE | Everything that is just as different from a color, for each `deltaE()` |
| `spectral-locus` | 3D, 2D | Where single wavelengths are |
| `white-points` | CIE | The white points that Color.js has |

In 3D, `cut` opens up every `gamut`, at a value of a channel, or `through` a color. With a `range`, such as `[330, 90]` for
hues, it leaves only what is in between. `flip` shows the other side, or everything but the range.
Chroma, or saturation, is cut all the way around, which leaves the middle, or with a range, a ring. Spaces like Oklab have
`chroma` for that.
Slices and volumes have cuts of their own, and with `all`, that of the scene cuts them as well.

In 2D, an `area` can have a range for each channel, such as `"ranges": {"l": [0.45, 0.7], "c": [0.08, 0.16]}`, and `flip`
shows everything but that. Spaces like Oklab also have `chroma` for slices through hue. Areas are on top of gamuts, so one
with a low `opacity` shows where the area is.

Every layer can have a `title`, which is what it is called in the window, and in legends. In the window, use its pencil, or
double-click its name. The edge of the controls can be dragged to make them wider.

Saving scenes and images is at the top of the controls. If there are layers that are not shown in the current view, saving
asks whether to keep them. Below "Scene as JSON" is "Copy command", which copies a command that draws that JSON without a
window, for Bash and Zsh, PowerShell, or Command Prompt. Use it in the folder of this project. "Load JSON from a link"
replaces the scene with one from somewhere else, such as a gist or a file on GitHub. The site has to let other pages read it.

To look around, drag, scroll, or use two fingers. In everything but 3D, scrolling only zooms while holding Ctrl or Cmd. The tools in the corner of the window decide what dragging does: rotate,
orbit, zoom, or move in 3D, and zoom to a range or a box, or move, in everything else. Holding Shift moves with any of them.
In 3D, the play button keeps rotating the scene around the vertical axis, until it is used again.

The house, or a double-click, goes back to how the scene was seen when it was opened or last saved.

What is different from ColorAide Explorer, and what was left out, is in [NOTES.md](NOTES.md).

## Without a Server

There is also a version that runs entirely in the browser, which is at
https://facelessuser.github.io/colorjs-explorer/. Any server for files can host it. It has no files of its own, so to keep
a scene, copy its JSON, and paste it or load it from a link to bring it back.

```
npm run web         # Build it in `build/web`
npm run web:check   # Build it, and check that it starts
```

It has a copy of Color.js. To use another, set `EXPLORER_COLOR` to its folder when building it. The `publish` workflow puts
it on GitHub Pages, for every tag, or when it is started by hand.

## Development

```
npm test
npm run lint
```

`tests/window.test.js` has a browser work the controls of the window. It is skipped if there is no browser.

## License

MIT
