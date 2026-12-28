// Chromaticity: where colors are when their lightness doesn't matter, which is what CIE diagrams show
//
// Everything here works with CIE 1931 xy, and is only turned into the coordinates of a diagram at the very end.
// Color.js can tell the chromaticity of a color, but has no way back, so that is done here with its spaces and its
// chromatic adaptation.

import {CMFS, START} from './cmfs.js'
import {
  CHANNELS,
  DISPLAYS,
  LINEAR,
  SPACES,
  WHITES,
  adapt,
  chromaticity,
  convert,
  isRGB,
  luminance,
  make,
  values
} from './color.js'
import {clamp, distance, finite, lerp, memo, mixed, multiply, pairwise, range, sum, transpose} from './util.js'

export function flatten(xyz) {
  const total = sum(xyz)
  return [xyz[0] / total, xyz[1] / total]
}

export const lift = ([x, y], bright = 1) => y ? [x / y * bright, bright, (1 - x - y) / y * bright] : [NaN, NaN, NaN]

// The diagrams that the CIE made, by what they are called and what their axes are
export const STANDARD = {
  'xy-1931': ['CIE 1931', ['x', 'y']],
  'uv-1960': ['CIE 1960 UCS', ['u', 'v']],
  'uv-1976': ['CIE 1976 UCS', ["u'", "v'"]]
}

export function isLab(space) {
  // Whether it has a lightness, and two channels that go both ways from gray
  const [light, ...others] = CHANNELS[space]
  return !SPACES[space].isPolar && light.low === 0 && others.every(c => c.low < 0)
}

// Any space with a lightness can be used in the same way: everything is placed as if it was as bright as white
export const CHARTS = [...Object.keys(STANDARD), ...Object.keys(SPACES).filter(isLab)]
export const WHITE_POINTS = Object.fromEntries(Object.entries(WHITES).map(([name, xyz]) => [name, flatten(xyz)]))

const uv = ([x, y]) => [4 * x / (12 * y - 2 * x + 3), 9 * y / (12 * y - 2 * x + 3)]

export function place(xy, chart, white) {
  // Get where a chromaticity is in a diagram, there being no such place if there is no number for it
  if (chart === 'xy-1931') {
    return [...xy]
  }
  if (chart in STANDARD) {
    const [u, v] = uv(xy)
    return [u, chart === 'uv-1960' ? v * 2 / 3 : v]
  }
  const coords = values(make('xyz-d65', adapt(WHITES[white], WHITES.D65, lift(xy))), chart)
  return coords.slice(1)
}

// ---- Color ----

// Get the matrix that turns XYZ into the light of a display, `white` being what looks white on it
const light = memo((white, display) => transpose([[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(
  axis => values(make('xyz-d65', adapt(WHITES[white], WHITES.D65, axis)), LINEAR[display])
)))

function aim(xy, chart, where = xy) {
  // Get the XYZ of a chromaticity at any brightness
  //
  // In the diagrams of the CIE, this changes in proportion to the coordinates, so if it is known at the corners of a
  // shape, whatever is in between is exact as well.

  const [u, v] = where
  if (chart === 'uv-1960') {
    return [3 * u, 2 * v, 4 - u - 10 * v]
  }
  if (chart === 'uv-1976') {
    return [9 * u, 4 * v, 12 - 3 * u - 20 * v]
  }
  return [...xy, 1 - xy[0] - xy[1]]
}

export function brighten(rgb, clip) {
  // Make light as bright as it can be. What a display has less than none of is either left out, or made up for by
  // white.
  const low = clip ? 0 : Math.min(...rgb, 0)
  const high = Math.max(...rgb) - low
  return rgb.map(v => clamp((v - low) / (high || 1), 0, 1))
}

export function encode(rgb, display) {
  // Get what a display is given to emit some light
  return values(make(LINEAR[display], rgb), DISPLAYS[display]).map(v => clamp(v, 0, 1))
}

export function shade(xy, white, display) {
  // Get the color to show for a chromaticity, being as bright as it can be
  return encode(brighten(multiply(light(white, display), aim(xy, 'xy-1931')), true), display)
}

// ---- Shapes ----

function split(start, stop, strays, depth) {
  // Get where to split up a line, from the start up to but not including the end, so that no part of it strays
  const middle = (start + stop) / 2
  if (!depth || !strays(start, middle, stop)) {
    return [start]
  }
  return [...split(start, middle, strays, depth - 1), ...split(middle, stop, strays, depth - 1)]
}

function bend(points, center, chart, white) {
  // Add points to an outline, and find how far apart rings should be, for a diagram in which straight lines are curves
  //
  // Some spaces stretch a few colors enormously, so points are added wherever connecting them is off by too much.

  const known = points.map(xy => place(xy, chart, white)).filter(finite)
  if (!known.length) {
    return [points, [0, 1]]
  }
  const limit = Math.max(...transpose(known).map(all => Math.max(...all) - Math.min(...all))) * 0.0005

  const strays = (a, b) => (...parts) => {
    const [start, middle, stop] = parts.map(t => place(mixed(a, b, t), chart, white))
    return distance(middle, mixed(start, stop, 0.5)) > limit
  }

  const result = pairwise([...points, points[0]]).flatMap(([a, b]) => {
    const count = Math.max(1, Math.ceil(distance(a, b) / 0.02))
    return range(0, count).flatMap(n => split(n / count, (n + 1) / count, strays(a, b), 6))
      .map(t => mixed(a, b, t))
  })

  // All directions have the same rings, a few directions are enough to tell where those are needed
  const tests = range(0, result.length, Math.max(1, Math.floor(result.length / 48))).map(i => strays(center, result[i]))
  const parts = range(0, 8).flatMap(n => split(n / 8, (n + 1) / 8, (...t) => tests.some(test => test(...t)), 5))
  return [result, [...parts, 1]]
}

function shape(outline, center, chart, white, display) {
  // Get the outline of a closed shape, and rings of points that fill it in
  //
  // A point is a position and the light that is there. Every direction from the center has to cross the outline once.

  const matrix = light(white, display)
  const vertex = xy => {
    const where = place(xy, chart, white)
    return [...where, ...multiply(matrix, aim(xy, chart, where))].map(v => Math.round(v * 1e7) / 1e7)
  }

  // Straight lines are only straight in the diagrams of the CIE
  const [points, parts] = chart in STANDARD ? [outline, [0, 1]] : bend(outline, center, chart, white)
  const spokes = points.map(p => parts.map(t => vertex(mixed(center, p, t)))).filter(spoke => spoke.every(finite))
  if (spokes.length < 3) {
    throw new Error(`This cannot be shown in ${chart}`)
  }
  return {outline: spokes.map(s => s.at(-1).slice(0, 2)), rings: transpose(spokes)}
}

// Past this, nothing changes anymore
const LAST = 780
const WAVES = range(START, LAST + 1)
const EDGE = WAVES.map(w => flatten(CMFS[w - START]))

// Get everything that can be seen, and where the wavelengths are
export const locus = memo((chart, white, display) => ({
  ...shape(EDGE, WHITE_POINTS.D65, chart, white, display),
  waves: WAVES.map((w, i) => [w, ...place(EDGE[i], chart, white)]).filter(finite)
}), 32)

export function visible(x, y) {
  // Check whether a chromaticity can be seen
  let result = false
  EDGE.forEach(([ax, ay], i) => {
    const [bx, by] = EDGE.at(i - 1)
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) {
      result = !result
    }
  })
  return result
}

function hull(points) {
  // Get the smallest shape without any dents that has all points inside
  const half = ordered => {
    const chain = []
    for (const p of ordered) {
      while (chain.length > 1) {
        const [[ax, ay], [bx, by]] = chain.slice(-2)
        if ((bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) > 1e-12) {
          break
        }
        chain.pop()
      }
      chain.push(p)
    }
    return chain.slice(0, -1)
  }
  const ordered = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1])
  return [...half(ordered), ...half(ordered.toReversed())]
}

export function cube(hue, saturation, lightness) {
  // Walk a cube with HSL, all but the hue being from 0 to 1
  return SPACES.hsl.toBase([hue, saturation * 100, lightness * 100])
}

function surface(gamut, hue, lightness) {
  // Get the most saturated color of a gamut that isn't made by adding light
  const channels = CHANNELS[gamut]
  if (SPACES[gamut].isPolar) {
    return make(gamut, [hue, channels[1].high, lightness * channels[2].high])
  }
  return make(gamut, cube(hue, 1, lightness).map((v, i) => lerp(channels[i].low, channels[i].high, v)))
}

function crossing(gamut, hue, target) {
  // Find the most saturated color of a hue that has a luminance
  let [low, high] = [0, 1]
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2
    if (luminance(surface(gamut, hue, middle)) < target) {
      low = middle
    } else {
      high = middle
    }
  }
  return surface(gamut, hue, low)
}

function linear(space) {
  // Get the space that has the light of an RGB space, which is the last one before XYZ
  let found = space
  while (found.base && isRGB(found.base)) {
    found = found.base
  }
  return found.id
}

const boundary = memo((gamut, lightness) => {
  // Get the outline of a gamut and a point inside of it, relative to the gamut's own white
  //
  // With a CIE lightness, it is the outline of only the colors that are that light.

  if (lightness !== null && !(lightness > 0 && lightness < 100)) {
    throw new Error(`Lightness should be between 0 and 100, not ${lightness}`)
  }
  const target = lightness === null ? null : luminance(make('lab-d65', [lightness, 0, 0]))
  const space = SPACES[gamut]

  let colors = []
  if (!isRGB(space)) {
    if (target !== null) {
      return [range(0, 180).map(h => chromaticity(crossing(gamut, h * 2, target))), flatten(space.white)]
    }
    colors = range(0, 72).flatMap(h => range(1, 24).map(l => surface(gamut, h * 5, l / 24)))
  } else {
    const base = linear(space)
    if (target === null) {
      colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(corner => make(base, corner))
    } else {
      // Light simply adds up, so along an edge of the cube, luminance changes evenly
      const corners = range(0, 8).map(n => [n >> 2 & 1, n >> 1 & 1, n & 1])
      for (const a of corners) {
        for (const b of corners) {
          if (sum(b) - sum(a) === 1 && distance(a, b) === 1) {
            const [start, end] = [a, b].map(c => luminance(make(base, c)))
            // Some primaries that aren't real have no luminance at all
            const t = end === start ? -1 : (target - start) / (end - start)
            if (t >= 0 && t <= 1) {
              colors.push(make(base, mixed(a, b, t)))
            }
          }
        }
      }
    }
  }
  // Black has no chromaticity. Luminance can't tell, as primaries that aren't real can have none, or even less.
  const points = hull(colors.filter(c => Math.abs(sum(values(c, 'xyz-d65'))) > 1e-6).map(chromaticity))
  if (points.length < 3) {
    throw new Error(`There is not enough of ${gamut} to outline`)
  }
  return [points, transpose(points).map(all => sum(all) / points.length)]
}, 128)

// Get the shape of a gamut
export const region = memo((gamut, lightness, chart, white, display) =>
  shape(...boundary(gamut, lightness), chart, white, display))

// ---- Looking something up ----

function solve(matrix, v) {
  // Get what a matrix turned into something
  const [a, b, c] = transpose(matrix)
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
  const dot = (p, q) => sum(p.map((n, i) => n * q[i]))
  const whole = dot(a, cross(b, c))
  return [dot(v, cross(b, c)) / whole, dot(a, cross(v, c)) / whole, dot(a, cross(b, v)) / whole]
}

export function describe(shown, white, display) {
  // Describe the chromaticity that has some light
  const xy = flatten(solve(light(white, display), shown))
  const text = pair => pair.map(v => v.toFixed(4)).join(' ')
  return `xy ${text(xy)}\nu'v' ${text(uv(xy))}`
}

export function wavelength(xyz, space) {
  // Get a color from XYZ that is relative to the white of a space
  return convert(make('xyz-d65', adapt(SPACES[space].white, WHITES.D65, xyz)), space)
}
