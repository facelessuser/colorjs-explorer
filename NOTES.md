# Notes

How this relates to [ColorAide Explorer](https://github.com/facelessuser/coloraide-explorer), and what was left out.

## How it is put together

The window of ColorAide Explorer never does any color math. It asks a local server for everything, as JSON and binary
data, so replacing the server is all it takes. `src` is a port of the Python code, with the same requests and answers.

- `page` is the original. Only `app.js` (what belongs to features that were left out, and names) and the title in
  `index.html` differ, so changes to the original can be copied over.
- `src/color.js` is the only file that uses Color.js directly, and `src/library.js` finds it.
- `src/answers.js` answers everything that is about color. The server is there to use all processors, to read and write
  scenes, and to load any checkout of Color.js.
- `web` has what is different without a server: `backend.js` hands the same requests to workers of the browser, and
  `library.js` uses a copy of Color.js. `tools/build_web.js` puts it together with `page` and what it needs of `src`, and
  `tools/check_web.js` checks that it starts. It has no files, and no `--color`.

## Left out

Color.js has nothing to base these on. Adding the math here would only test the explorer, not Color.js.

| Original | Why |
| --- | --- |
| `average` layer | There is no averaging of colors |
| `mix` layer | `mix()` is between two colors, which is what `at` of the `interpolate` layer shows. There are no weights for more. |
| `harmony` layer | There are no harmonies |
| `black-body`, `temperature` layers | There are no color temperatures |
| `dominant-wavelength` layer | There are no dominant wavelengths |
| `munsell` layer, and its scores | There is no Munsell data |
| `reflectance` layer and view | There is no spectral mixing |
| `easing` layer and view | Color.js takes any function as `progression`, but has none of its own. It would only plot code of the explorer. |
| `filter`, and simulating color vision deficiencies | There are no filters |
| `method` of `interpolate`, such as `natural` and `monotone` | Interpolation is always linear |
| `trace` of `gamut-map` | It replaces functions of ColorAide while it runs, which modules in JavaScript do not allow. It needs a hook in Color.js. |
| Tone mapping: the `tone-map` layer and its charts | There is no tone mapping. `peak` of gamuts, slices, and volumes was ported. |
| Pointer's gamut, MacAdam limits, and the visible spectrum as a gamut | They do not exist |
| CMYK, and holding a second channel in 2D | All spaces of Color.js have three channels |
| `--extras`, and a `Color` class of your own | `--color FOLDER` takes its place |

Also not ported: the documentation site, packaging, and completing scenes of older versions, as there are none.

## Different

- **Names** are those of Color.js, such as `p3` and `prophoto`. What CSS calls a space is accepted as well.
- **Interpolation** is a `range()` between each color and the next, as `range()` takes two. Hues are made continuous over
  all of them. `options` takes `premultiplied`, `outputSpace`, and those of `steps()`.
- **Gamut mapping** has the methods of Color.js. Besides `clip`, `css`, `raytrace`, `hct`, and `hct-tonal`, any chroma can
  be reduced, such as `oklch.c`. New `gamut-map` and `mapped` layers start with `css`, which is its default.
- **Options that Color.js does not know are refused.** It ignores them, which would look like they do nothing.
- **ΔE 2000** differs slightly from ColorAide for the same colors, as Color.js uses CIELab with D50, and ColorAide with
  D65. From `color(display-p3 0 1 0)` to where it is clipped to sRGB, it is 5.21 instead of 5.33. With D65 values, Color.js
  gets 5.33 as well.
- **Contrast** has all algorithms of Color.js, by their names there, such as `WCAG21`. ColorAide itself has two, and more in
  ColorAide Extras. `Lstar` differs slightly, as Color.js uses CIELab with D50. `Weber` has the same value for black
  against anything, and far larger ones just above black.
- **Chromaticities** are relative to the white point of a color's own space, or the primaries of ProPhoto would not be
  where they are known to be. `xy` of Color.js is always relative to D65.
- **HSL, HSV, and HWB are not offered as gamuts.** They have the same gamut as the RGB space they are based on.
- **`acescg`** is shown from 0 to 1. Its actual range is up to 65504, which leaves nothing to look at.
- **The explorer's own data and code**: the CIE 1931 color matching functions, for the outline of CIE diagrams, and CSS
  easings.

## Found in Color.js

Both are in 0.7.1, and in a checkout of 9a8c0fe. They are worked around in `src/color.js`.

- **`lab-d65` cannot read what it writes.** `new Color(new Color("orange").to("lab-d65").toString())` fails, as that is
  `lab-d65(74.934 23.927 78.953)`. `toString({format: "color"})` works.
- **`toGamut()` with `method: "css"` never returns if chroma is infinite**, such as for
  `new Color("oklch", [0.5, Infinity, 30])`.

Also, `deltaE2000` warns with "the unthinkable has happened" whenever a coordinate is `NaN`.

## Ideas

- Comparing two versions of Color.js in one scene, instead of rendering it twice.
- Color spaces that are not a part of Color.js, by loading a module that registers them.
