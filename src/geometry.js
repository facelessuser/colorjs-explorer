// Turn colors into positions, and into what is drawn there: points, lines, solids, surfaces, and slices

import {
  CHANNELS,
  DISPLAYS,
  SPACES,
  WHITES,
  adapt,
  chromaticity,
  convert,
  deltaE,
  fit,
  hex,
  inGamut,
  isRGB,
  luminance,
  make,
  values,
  write
} from './color.js'
import * as diagrams from './chromaticity.js'
import {DETAIL, LAYERS, LAYOUTS, parse} from './fields.js'
import {TAU, clamp, finite, lerp, memo, range, sum} from './util.js'

// Hue and saturation are lost at the very ends of a solid, so stay a hair away from them
const EPS = 1e-7
// How far black and white have to be for a color to still have a saturation, the first one that is enough being used.
// Any closer, and Color.js can take it for gray. How close that is depends on the space.
const FAINT = [1e-5, 1e-4, 3e-4]
// Spaces with a cube root make a lot out of very little light, so to get to their black, it has to be far closer to it.
// Even closer, and Color.js takes some colors of sRGB for gray, but not others, which leaves notches.
const DARK = 1e-10
// Luminance of the white that everything is relative to, in cd/m²
export const SDR = 203
// Number of steps from top to bottom of a surface that has everything that is just as different from a color
export const STEPS = {draft: 16, normal: 28, fine: 48}
// Its cells outward. Colors hardly change on the way, so a few are enough to fill in a cut.
const SHELLS = 4
// What decides how colors are shown
export const SHOWN = ['space', 'display', 'fit', 'fit-options']
// How many steps there are across and up if all of a slice is mapped
const GRID = {draft: [120, 90], normal: [320, 240], fine: [400, 300]}
// Tells gamuts, contours, and curves apart when there are several, and none of them was given a color. Hues are similar
// in both themes. The first six are also distinct with color vision deficiencies.
// Dark is based on the palette by Okabe and Ito, https://jfly.uni-koeln.de/color/.
export const PALETTE = {
  dark: [
    '#56b4e9',
    '#e69f00',
    '#f0e442',
    '#cc79a7',
    '#009e73',
    '#d55e00',
    '#b7a5ff',
    '#ffffff',
    '#0072b2',
    '#999999'
  ],
  light: [
    '#2363ea',
    '#b2661e',
    '#59530f',
    '#c20195',
    '#1c884b',
    '#b9100c',
    '#6529d0',
    '#161616',
    '#1d19ba',
    '#707070'
  ]
}

const pick = (from, names) => Object.fromEntries(names.map(n => [n, from[n]]))
const wrap = (v, turn) => ((v % turn) + turn) % turn

// ---- Colors to positions ----

export function place(color, space) {
  // Get the position of a color, treating polar spaces as cylinders
  const {kind, order, turn} = LAYOUTS[space]
  const coords = values(color, space)
  const [x, y, z] = order.map(i => coords[i])
  if (kind !== 'polar') {
    return [x, y, z]
  }
  const a = x / turn * TAU
  return [y * Math.cos(a), y * Math.sin(a), z]
}

export function unplace([x, y, z], space) {
  // Get the color at a position
  const {kind, order, turn} = LAYOUTS[space]
  const found = kind === 'polar' ? [wrap(Math.atan2(y, x), TAU) / TAU * turn, Math.hypot(x, y), z] : [x, y, z]
  const coords = [0, 0, 0]
  order.forEach((i, n) => { coords[i] = found[n] })
  return make(space, coords)
}

function reads(text) {
  try {
    return Boolean(parse(text))
  } catch {
    return false
  }
}

function aim(scene) {
  // Get the color that the cut has to go through, if any
  const {through, at} = scene.cut
  if (through || at !== null || scene.view !== '2d') {
    return through
  }
  // Differences are from a color. Without being told otherwise, that is what to look at. Those that are not a color are
  // reported by their layer.
  return scene.layers.filter(l => l.visible && LAYERS[l.type].through)
    .flatMap(l => LAYERS[l.type].through(l))
    .find(reads) || ''
}

export function locate(scene) {
  // Get where the cut has to be to go through the color it was given
  const {space, view, cut: {channel, at}} = scene
  const through = aim(scene)
  if (!channel || !['3d', '2d'].includes(view)) {
    return null
  }
  if (through) {
    return reach(channel, through, space)
  }
  if (at === null && scene.layers.some(l => l.visible && LAYERS[l.type].fills)) {
    // Usually, this is up to the gamuts, but here there is more than those
    const {slices, order} = LAYOUTS[space]
    const axis = slices[channel]
    const {low, high} = CHANNELS[space][order.at(axis)]
    return axis < 0 ? 0 : (low + high) / 2
  }
  return null
}

export function reach(channel, through, space) {
  // Get where a cut along a channel goes through a color
  const {kind, slices, turn} = LAYOUTS[space]
  const position = place(parse(through), space)
  const axis = slices[channel] ?? 3
  if (axis < 0) {
    return wrap(Math.atan2(position[1], position[0]), TAU) / TAU * turn
  }
  return axis === 3 || (kind === 'polar' && axis === 1) ? Math.hypot(position[0], position[1]) : position[axis]
}

// ---- How colors are shown ----

export function show(color, scene) {
  // Get the color as the display can show it
  const display = DISPLAYS[scene.display]
  let c = convert(color, display)
  if (!inGamut(c, c.space, {epsilon: 0})) {
    c = fit(c, display, scene.fit, scene['fit-options'])
  }
  return values(c).map(v => clamp(v, 0, 1))
}

export const outside = (color, scene) => !inGamut(color, DISPLAYS[scene.display])

export function point(color, scene) {
  // Get a color's position and appearance
  if (scene.view === 'cie') {
    return spot(chromaticity(color), scene, show(color, scene))
  }
  return [...place(color, scene.space), ...show(color, scene)]
}

export function spot(xy, scene, rgb = null) {
  // Get the position and appearance of a chromaticity
  const {chromaticity: chart, white} = scene.diagram
  return [...diagrams.place(xy, chart, white), 0, ...rgb || diagrams.shade(xy, white, scene.display)]
}

export function alike(colors, other, scene) {
  // Give colors the same white point as another, if it matters
  //
  // Chromaticities are relative to the white point of a color's space, so a path starts next to the colors it is
  // between if it is in a space that has another.

  return scene.view === 'cie' ? colors.map(c => convert(c, other.space.id)) : colors
}

// Describe a color with text and a swatch
export const describe = (color, scene) => ({text: write(color, 4), rgb: show(color, scene)})

export function probe(space, position) {
  // Describe the color at a position
  const c = unplace(position, space)
  const s = convert(c, 'srgb')
  return `${write(c, 4)}\n${inGamut(s, 'srgb', {epsilon: 0.001}) ? hex(s) : 'outside srgb'}`
}

// ---- Solids ----

function gather(hue) {
  // Move a hue closer to the nearest corner of a cube, which is every 60 degrees, if it is no more than 15 away
  //
  // In spaces such as Oklab, surfaces can bend a lot right next to their edges, and more so for dark colors. What is
  // halfway between two corners is a lot more even, and wires, which are 15 degrees apart, stay where they are.
  const corner = Math.round(hue / 60) * 60
  const away = Math.abs(hue - corner) / 15
  return away >= 1 ? hue : corner + Math.sign(hue - corner) * 15 * away ** 1.5
}

function seed(gamut, h, r, l) {
  // Get the color at a position in a gamut's lattice, all positions being from 0 to 1
  const light = clamp(l, DARK, 1 - EPS)
  const channels = CHANNELS[gamut]
  if (SPACES[gamut].isPolar) {
    // Those that are a gamut of their own all have the hue first, and what is colorful second
    return make(gamut, [h * 360, r * channels[1].high, light * channels[2].high])
  }
  // Any cube shaped gamut can be walked with HSL
  const rgb = diagrams.cube(gather(h * 360), r, light)
  return make(gamut, isRGB(SPACES[gamut]) ? rgb : rgb.map((v, i) => lerp(channels[i].low, channels[i].high, v)))
}

// Get how many times more light there has to be in a gamut for its white to have a luminance. Some have a white that is
// far brighter than that of SDR already, which has to be brought down.
const boost = memo((gamut, peak) => peak / SDR / luminance(seed(gamut, 0, 0, 1)))

// Get whether there are colors that are as saturated as can be all the way to black, which is 0, or white, which is 1.
// Everywhere else, they get less colorful on the way there.
const saturated = memo((space, end) => {
  const [near, far] = [1, 10].map(v => {
    const [x, y] = place(seed('srgb', 0, 1, Math.abs(end - v * FAINT.at(-1))), space)
    return Math.hypot(x, y)
  })
  return LAYOUTS[space].kind === 'polar' && near > far * 0.9
}, 256)

export function sample(options, start, stop) {
  // Sample a gamut's lattice for a range of hues, returning the positions and the colors
  //
  // Points that are not wanted, or that a color space cannot resolve, are NaN.

  const [hues, radii, lights] = DETAIL[options.detail]
  const {space, gamut, full, within, peak} = options
  const more = peak ? boost(gamut, peak) : 1
  const {shell} = LAYOUTS[space]
  const nothing = Array(6).fill(NaN)

  const resolve = (h, r, l, faint = 0) => {
    try {
      let color = seed(gamut, h / hues, shell ? Math.max(r / radii, 1e-4) : r / radii, l / lights)
      if (more !== 1) {
        color = make('xyz-d65', values(color, 'xyz-d65').map(v => v * more))
      }
      if (within && !inGamut(color, within, {epsilon: 0})) {
        color = fit(color, within, options.fit, options['fit-options'])
      }
      const found = point(color, options)
      const end = Math.round(l / lights)
      const gray = !found[0] && !found[1]
      if (r && gray && faint < FAINT.length && (faint || l === end * lights) && saturated(space, end)) {
        // Otherwise, it would end in a tip
        return resolve(h, r, Math.abs(end - FAINT[faint]) * lights, faint + 1)
      }
      // They become 32 bit floats, anything beyond what those can hold is as good as infinite
      return found.every(v => Number.isFinite(Math.fround(v))) ? found : nothing
    } catch (e) {
      if (e instanceof RangeError) {
        return nothing
      }
      throw e
    }
  }

  // The axis is the same for every hue
  const axis = shell ? null : range(0, lights + 1).map(l => resolve(0, 0, l))
  const count = (stop - start) * (radii + 1) * (lights + 1) * 3
  const [positions, colors] = [new Float32Array(count), new Float32Array(count)]
  let at = 0
  for (let h = start; h < stop; h++) {
    for (let r = 0; r <= radii; r++) {
      for (let l = 0; l <= lights; l++) {
        const wanted = full || r === 0 || r === radii || l === 0 || l === lights
        const found = r === 0 && axis ? axis[l] : wanted ? resolve(h, r, l) : nothing
        positions.set(found.slice(0, 3), at)
        colors.set(found.slice(3), at)
        at += 3
      }
    }
  }
  return [positions, colors]
}

// ---- Slices of which every color is mapped ----

export function lattice(layer, scene) {
  // Decide which colors of a slice are mapped
  //
  // Everything in the range that is shown, or if there is none, as far as channels usually go. A color wheel is walked
  // by hue and radius, unless only a part of it is shown.

  const {cut, plane, space} = scene
  const lay = LAYOUTS[space]
  const axis = lay.slices[cut.channel]
  const polar = lay.kind === 'polar'
  const limits = lay.order.map(i => CHANNELS[space][i]).map(c => [c.low, c.high])
  const far = Math.max(...(polar ? limits[1] : [...limits[0], ...limits[1]]).map(Math.abs))
  const hues = [0, lay.turn]
  let wheel = false
  let lowest = -Infinity
  let [x, y] = limits.filter((_, n) => n !== axis)
  if (axis < 0) {
    [x, y] = [[!polar || plane.opposite ? -far : 0, far], limits[2]]
    lowest = x[0] ? -Infinity : 0
  } else if (polar) {
    wheel = axis === 2 && plane.polar && (plane.even || !(plane.x && plane.y))
    ;[x, y] = [hues, axis === 1 ? limits[2] : [0, far]]
    if (axis === 2 && plane.polar && !wheel) {
      x = y = [-far, far]
    }
  }
  const whole = [x, y]

  if (!wheel) {
    const flat = axis === 2 && (lay.kind === 'lab' || (polar && plane.polar))
    ;[x, y] = [plane.x || x, plane.y || y]
    const equal = flat || (scene.proportions === 'true' && !(polar && axis >= 0))
    // What is left of a color wheel is never stretched
    if (plane.x && plane.y && equal && (!plane.stretch || (flat && polar))) {
      // Both have the same scale, so one of them shows more than it was asked to
      const {size} = scene
      const half = Math.max(x[1] - x[0], y[1] - y[0]) * Math.max(...size) / Math.min(...size) * 0.6
      ;[x, y] = [x, y].map(([a, b]) => [(a + b) / 2 - half, (a + b) / 2 + half])
    }
    // Nothing has less chroma than gray, goes around more than once, or is darker than black
    x = x.map(v => Math.max(v, lowest))
    if (polar && axis >= 0 && !flat) {
      x = x.map(v => clamp(v, ...hues))
      if (axis === 2) {
        y = y.map(v => Math.max(v, 0))
      }
    }
    if (lay.kind !== 'rect' && axis !== 2) {
      y = y.map(v => clamp(v, ...limits[2]))
    }
  }
  return {
    ...pick(scene, SHOWN),
    ...pick(layer, ['gamut', 'method', 'options']),
    lay,
    channel: cut.channel,
    at: locate(scene) ?? cut.at,
    wheel,
    unrolled: polar && (axis === 1 || (axis === 2 && !plane.polar)),
    x,
    y,
    whole,
    grid: GRID[scene.detail]
  }
}

export function spread({space, at, channel, wheel, unrolled}, u, v) {
  // Get the position of what is somewhere on a slice
  const {slices, turn} = LAYOUTS[space]
  const axis = slices[channel]
  if (axis < 0) {
    const a = at / turn * TAU
    return [u * Math.cos(a), u * Math.sin(a), v]
  }
  if (wheel || unrolled) {
    const a = u / turn * TAU
    const [r, z] = axis === 1 ? [at, v] : [v, at]
    return [r * Math.cos(a), r * Math.sin(a), z]
  }
  return [u, v].toSpliced(axis, 0, at)
}

export function sampleMapped(options, start, stop) {
  // Map the colors of some rows of a slice, returning where they are on it, and the colors
  //
  // Colors that a color space cannot resolve are NaN.

  const {x, y, grid: [cols, rows], gamut, method} = options
  const count = (stop - start) * (cols + 1)
  const [places, colors] = [new Float32Array(count * 2), new Float32Array(count * 3)]
  let at = 0
  for (let r = start; r < stop; r++) {
    const v = lerp(...y, r / rows)
    for (let c = 0; c <= cols; c++) {
      const u = lerp(...x, c / cols)
      let rgb = [NaN, NaN, NaN]
      try {
        const color = convert(unplace(spread(options, u, v), options.space), gamut)
        rgb = show(fit(color, gamut, method, options.options), options)
      } catch (e) {
        if (!(e instanceof RangeError)) {
          throw e
        }
      }
      places.set([u, v], at * 2)
      colors.set(rgb, at * 3)
      at++
    }
  }
  return [places, colors]
}

// ---- Points and lines ----

export function mark(color, scene, {size = 11, label = '', shape = 'circle'} = {}) {
  // Mark a color
  //
  // A `circle` is a color that is where it is shown, a `diamond` is one that is outside of a gamut, and a `pentagon` is
  // one that is not on the slice.

  return {point: point(color, scene), size, shape, label}
}

export function line(colors, scene, width = 2, plain = false) {
  // Connect colors. Plain lines are drawn in the color of the text.
  return {points: colors.map(c => point(c, scene)), width, plain}
}

export function shade(layer, name, scene) {
  // Get the color to draw something in, if it was given one for the theme
  const given = layer[name] || ''
  // Don't wait for the other theme to find out that something is wrong with its color
  const colors = Object.entries(typeof given === 'string' ? {[scene.theme]: given} : given)
    .filter(([, text]) => text)
    .map(([theme, text]) => [theme, show(parse(text), scene)])
  return Object.fromEntries(colors)[scene.theme] || null
}

// ---- What is just as different from a color ----

export function seen(color) {
  // Check whether there is anyone who could see a color
  const xyz = values(color, 'xyz-d65')
  // Black has no chromaticity of its own, and there is no such thing as less light than none
  return Math.min(...xyz) > -1e-9 && diagrams.visible(...sum(xyz) ? diagrams.flatten(xyz) : diagrams.WHITE_POINTS.D65)
}

export function flatten(color, scene) {
  // Get what there is to know about the flat area that a color is shown on
  //
  // That is where the color is, how large the area is, where a position is in the scene, which color it has, and
  // whether it should be shown.

  if (scene.view === 'cie') {
    // Everything else is as bright as the color
    const {white} = color.space
    const bright = adapt(WHITES.D65, white, values(color, 'xyz-d65'))[1]
    return {
      start: chromaticity(color),
      size: [1, 1],
      where: (x, y) => spot([x, y], scene, [0.5, 0.5, 0.5]).slice(0, 3),
      get: (x, y) => y > 1e-4 ? make('xyz-d65', adapt(white, WHITES.D65, diagrams.lift([x, y], bright))) : null,
      keep: diagrams.visible
    }
  }

  const {space} = scene
  const {slices, order, kind, turn} = LAYOUTS[space]
  const axis = slices[scene.cut.channel]
  const at = locate(scene) ?? scene.cut.at ?? 0
  const channels = order.map(i => CHANNELS[space][i])
  const spans = channels.map(c => Math.max(Math.abs(c.low), Math.abs(c.high)) * 3)
  const position = place(color, space)
  const [x, y, z] = position
  const polar = kind === 'polar'
  // Nothing is darker than black
  const low = kind === 'rect' ? -Infinity : channels[2].low
  let found

  if (axis < 0) {
    const a = at / turn * TAU
    const both = !polar || scene.plane.opposite
    found = {
      start: [x * Math.cos(a) + y * Math.sin(a), z],
      size: spans.slice(1),
      where: (u, v) => [u * Math.cos(a), u * Math.sin(a), v],
      fits: (u, v) => v >= low && (both || u >= 0)
    }
  } else if (polar && axis === 1) {
    // Unrolled, going around no more than once
    found = {
      start: [Math.atan2(y, x), z],
      size: [Math.PI, spans[2]],
      where: (u, v) => [at * Math.cos(u), at * Math.sin(u), v],
      fits: (u, v) => v >= low
    }
  } else {
    const [i, k] = [0, 1, 2].filter(n => n !== axis)
    found = {
      start: [position[i], position[k]],
      size: polar ? [spans[1], spans[1]] : [spans[i], spans[k]],
      where: (u, v) => [u, v].toSpliced(axis, 0, at),
      fits: (u, v) => k !== 2 || v >= low
    }
  }
  const {start, size, where, fits} = found
  const get = (u, v) => unplace(where(u, v), space)
  // Differences can hardly grow anymore far out, so contours may go on well past any color that can be seen
  return {start, size, where, get, keep: (u, v) => fits(u, v) && seen(get(u, v))}
}

function compare(color, other, options) {
  // Get how different two colors are, anything that has no answer being infinitely different
  if (!other || !finite(values(other, 'xyz-d65'))) {
    // There is no such color, which Color.js would complain about every time
    return Infinity
  }
  const value = deltaE(color, other, options)
  if (Number.isFinite(value)) {
    return value
  }
  // Practically the same color can come out as less than no difference, which there is no root of
  const same = values(color, 'xyz-d65').every((v, i) => Math.abs(v - values(other, 'xyz-d65')[i]) < 1e-9)
  return same ? 0 : Infinity
}

export function gauge(color, {get, start, size}, options) {
  // Get what tells how different from a color the one at a position is
  return (...spots) => {
    // Too far away is as good as infinitely different
    if (spots.some((p, i) => Math.abs(p - start[i]) > size[i] * 1.0001)) {
      return Infinity
    }
    return compare(color, get(...spots), options)
  }
}

// How far to go, for what has no end in sight, such as colors that are brighter than white
const LIMIT = 300

export class Surface {
  // Everything that is just as different from a color, in all directions
  //
  // Directions are those in `lab-d65`, which has all colors, and no hue that starts over. Colors that nobody can see
  // are left out, as differences can hardly grow anymore far out, and might never get there.

  constructor(color, far, options) {
    // `options` are those of the difference
    Object.assign(this, {color, far, options})
    this.middle = values(color, 'lab-d65')
    this.shape = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  }

  at([a, b, l], far) {
    // Get the color that is so far away in some direction
    const m = this.middle
    return make('lab-d65', [m[0] + l * far, m[1] + a * far, m[2] + b * far])
  }

  reach(way, guess) {
    // Get how far it goes in a direction
    const goal = this.far
    const measure = far => compare(this.color, this.at(way, far), this.options)
    let [low, below] = [0, 0]
    let high = clamp(guess, 1e-3, LIMIT)
    let above = measure(high)
    while (above < goal && high < LIMIT) {
      [low, below] = [high, above]
      high = Math.min(high * clamp(above ? goal / above * 1.05 : 2, 1.1, 2), LIMIT)
      above = measure(high)
    }
    if (above > goal) {
      for (let i = 0; i < 24 && high - low >= high * 1e-3; i++) {
        // Differences grow almost evenly, unless there is none to speak of
        const share = Number.isFinite(above) ? clamp((goal - below) / (above - below), 0.02, 0.98) : 0.5
        const middle = lerp(low, high, share)
        const value = measure(middle)
        if (Math.abs(value - goal) < goal * 1e-3) {
          high = middle
          break
        }
        if (value < goal) {
          [low, below] = [middle, value]
        } else {
          [high, above] = [middle, value]
        }
      }
    }
    if (seen(this.at(way, high))) {
      return high
    }
    low = 0
    for (let i = 0; i < 12; i++) {
      const middle = (low + high) / 2
      if (seen(this.at(way, middle))) {
        low = middle
      } else {
        high = middle
      }
    }
    return low
  }

  aim(around, up) {
    // Get a direction, and about how far it goes, both `around` and `up` going from 0 to 1
    //
    // Most surfaces are long and flat, so directions are stretched the same way. Otherwise, hardly any would end up at
    // the tips.

    const [a, b] = [around * TAU, (up - 0.5) * Math.PI]
    const ball = [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)]
    const end = this.shape.map(row => sum(row.map((m, i) => m * ball[i])))
    const far = Math.hypot(...end)
    return [end.map(v => v / far), far]
  }

  stretch() {
    // Find out which way it is stretched, by looking at how far a few directions go, and then a few better ones
    const ways = range(0, 6).flatMap(i => range(0, 8).map(h => [(h + i % 2 / 2) / 8, (i + 0.5) / 6]))
    for (let n = 0; n < 4; n++) {
      let total = 0
      const ends = ways.map(([h, up]) => {
        const [way, far] = this.aim(h, up)
        const r = this.reach(way, far)
        // There are more directions than there should be close to the top and bottom
        const weight = Math.cos((up - 0.5) * Math.PI)
        total += weight
        return [way.map(v => v * r), weight]
      })
      const spreads = [0, 1, 2].map(i => [0, 1, 2].map(k => 3 * sum(ends.map(([p, w]) => p[i] * p[k] * w)) / total))
      // The root of it is what turns a ball into something that has the same spread. This one leaves up as it is.
      const root = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
      for (let i = 0; i < 3; i++) {
        for (let k = 0; k <= i; k++) {
          const left = spreads[i][k] - sum(range(0, k).map(m => root[i][m] * root[k][m]))
          root[i][k] = i === k ? Math.sqrt(Math.max(left, 1e-4)) : left / root[k][k]
        }
      }
      this.shape = root
    }
    return this
  }
}

// Get a surface, the color being text so that it can be remembered
const surface = memo((color, far, options) => new Surface(parse(color), far, options).stretch())

export function surfaces(layer, scene) {
  // Get what is needed to sample all the surfaces of a layer
  const steps = layer.resolution || STEPS[scene.detail]
  return {
    ...pick(scene, SHOWN),
    surfaces: layer.colors.filter(text => seen(parse(text))).flatMap(text => layer.distances.map(d => [text, d])),
    options: {...layer.options, method: layer.method},
    grid: [steps * 2, SHELLS, steps]
  }
}

export function sampleSurfaces(options, start, stop) {
  // Sample surfaces the same way as gamuts, one after the other, for a range of what goes around each of them
  const [around, shells, steps] = options.grid
  const count = (stop - start) * (shells + 1) * (steps + 1) * 3
  const [positions, colors] = [new Float32Array(count), new Float32Array(count)]
  let n = 0
  for (let i = start; i < stop; i++) {
    const shape = surface(...options.surfaces[Math.floor(i / around)], options.options)
    const ends = range(0, steps + 1).map(l => {
      const [way, far] = shape.aim(i % around / around, l / steps)
      return [way, shape.reach(way, far)]
    })
    for (let r = 0; r <= shells; r++) {
      for (const [way, far] of ends) {
        const found = point(shape.at(way, far * r / shells), options)
        positions.set(found.slice(0, 3), n)
        colors.set(found.slice(3), n)
        n += 3
      }
    }
  }
  return [positions, colors]
}

export function height(p, scene) {
  // Get how far up a position on a slice is shown
  if (scene.view === 'cie') {
    return p[1]
  }
  const {slices, kind} = LAYOUTS[scene.space]
  if (slices[scene.cut.channel] === 2) {
    return kind === 'polar' && !scene.plane.polar ? Math.hypot(p[0], p[1]) : p[1]
  }
  return p[2]
}
