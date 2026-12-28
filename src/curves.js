// Curves: how fast an interpolation goes, and what every channel does along it

import {CHANNELS, convert, range as interpolate} from './color.js'
import {clamp, finite, pairwise} from './util.js'

// Easings that have a name, as CSS calls them. Color.js takes any function as `progression`, but doesn't come with any.
export const EASINGS = {
  'linear': [0, 0, 1, 1],
  'ease': [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1]
}

function bezier(x1, y1, x2, y2) {
  const curve = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
  // Beyond its ends, it goes on in the direction that it had there
  const before = x1 ? y1 / x1 : !y1 && x2 ? y2 / x2 : 0
  const after = x2 < 1 ? (y2 - 1) / (x2 - 1) : y2 === 1 && x1 < 1 ? (y1 - 1) / (x1 - 1) : 0
  return x => {
    if (x <= 0) {
      return x * before
    }
    if (x >= 1) {
      return 1 + (x - 1) * after
    }
    let [low, high] = [0, 1]
    for (let i = 0; i < 50; i++) {
      const middle = (low + high) / 2
      if (curve(x1, x2, middle) < x) {
        low = middle
      } else {
        high = middle
      }
    }
    return curve(y1, y2, (low + high) / 2)
  }
}

export function ease(text) {
  // Get an easing function from its name, or from how it is made
  const name = text.trim().toLowerCase()
  if (name === 'linear') {
    return t => t
  }
  const found = Object.hasOwn(EASINGS, name) ?
    EASINGS[name] :
    name.match(/^cubic-bezier\(([^()]*)\)$/)?.[1].split(',').map(v => v.trim() ? Number(v) : NaN)
  if (found?.length !== 4 || !finite(found) || [found[0], found[2]].some(x => x < 0 || x > 1)) {
    throw new Error(
      `'${text}' is not an easing, only: ${Object.keys(EASINGS).join(', ')}, and cubic-bezier(x1, y1, x2, y2), ` +
      'with both x from 0 to 1'
    )
  }
  return bezier(...found)
}

export class Path {
  // An interpolation, the first color being at 0 and the last at 1.
  //
  // Color.js interpolates between two colors, so with more of them there is a range between each and the next.

  constructor(colors, options) {
    // Ranges write to their options
    this.parts = pairwise(colors).map(([a, b]) => interpolate(a, b, {...options}))
    // Every range starts with hues of its own, which can be a turn away from where the last one ended
    this.turns = [0]
    for (const [a, b] of pairwise(this.parts)) {
      const [end, start] = [a(1), b(0)]
      const {hueIndex} = end.space
      const off = hueIndex < 0 ? 0 : Math.round((end.coords[hueIndex] - start.coords[hueIndex]) / 360) * 360
      this.turns.push(this.turns.at(-1) + (off || 0))
    }
  }

  at(t) {
    const {parts, turns} = this
    const i = clamp(Math.floor(t * parts.length), 0, parts.length - 1)
    const color = parts[i](t * parts.length - i)
    const {hueIndex} = color.space
    const coords = [...color.coords]
    if (hueIndex >= 0 && coords[hueIndex] !== null) {
      coords[hueIndex] += turns[i]
    }
    return {space: color.space, coords, alpha: color.alpha}
  }

  stops(low = 0, high = 1) {
    // Get the position of every color, nothing for those that are not reached
    return Array.from({length: this.parts.length + 1}, (_, i) => {
      const t = i / this.parts.length
      return t >= low - 1e-9 && t <= high + 1e-9 ? t : null
    })
  }
}

// Turn a list of rows into a list of columns
const columns = (rows, count) => Array.from({length: count}, (_, i) => rows.map(row => row[i]))
const hueOf = space => CHANNELS[space].findIndex(c => c.hue)
const known = v => v === null || Number.isNaN(v) ? null : v

export function shifts(colors, others, space) {
  // Get how much every channel changes from one list of colors to the other, hues going the shorter way
  const hue = hueOf(space)
  return columns(colors.map((color, n) => {
    const [a, b] = [color, others[n]].map(c => convert(c, space).coords)
    const row = a.map((v, i) => v === null || b[i] === null ? null : known(b[i] - v))
    if (hue >= 0 && row[hue] !== null) {
      row[hue] -= Math.round(row[hue] / 360) * 360
    }
    return row
  }), CHANNELS[space].length)
}

export function channels(colors, space) {
  // Get the values of every channel, and of alpha
  //
  // Hues are kept from jumping from one end to the other, unless they already are what was interpolated. Channels that
  // are `none` have no value.

  const hue = hueOf(space)
  let last = null
  return columns(colors.map(color => {
    const same = color.space.id === space
    const row = convert(color, space).coords.map(known)
    if (hue >= 0 && !same && row[hue] !== null) {
      if (last !== null) {
        row[hue] -= Math.round((row[hue] - last) / 360) * 360
      }
      last = row[hue]
    }
    return [...row, known(color.alpha)]
  }), CHANNELS[space].length + 1)
}
