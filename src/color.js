// Everything that is used of Color.js, which is where all color math is done.
//
// It is the installed one, unless `EXPLORER_COLOR` is the folder of another, such as a checkout that is being worked
// on.
//
// Colors are the plain objects of its procedural API, `{space, coords, alpha}`, as creating an instance of `Color` for
// each of the hundreds of thousands of points of a solid takes too long. The functions behind both are the same.

import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {clamp} from './util.js'

export const NAME = process.env.EXPLORER_COLOR || ''
const BASE = NAME ? pathToFileURL(`${resolve(NAME)}/`) : new URL('../', import.meta.resolve('colorjs.io/src/index.js'))

async function load(path) {
  try {
    return await import(new URL(path, BASE))
  } catch (e) {
    throw new Error(`Could not use Color.js from ${fileURLToPath(BASE)}: ${e.message}`, {cause: e})
  }
}

// The first one registers all color spaces and everything else that is optional
const {default: Color} = await load('src/index.js')
const library = await load('src/index-fn.js')
const {default: adaptWhite} = await load('src/adapt.js')
const algorithms = await load('src/contrast/index.js')

export const SOURCE = fileURLToPath(BASE)
export const VERSION = JSON.parse(readFileSync(new URL('package.json', BASE), 'utf-8')).version
export const {WHITES} = Color
export const {deltaE, inGamut, range, steps} = library

// ---- Spaces ----

export const isRGB = space => !space.isPolar && ['r', 'g', 'b'].every(c => c in space.coords)

// All spaces by their ID, without aliases
export const SPACES = Object.fromEntries(
  library.ColorSpace.all.map(s => [s.id, s]).sort(([a], [b]) => a < b ? -1 : 1)
)

function describeChannels(space) {
  return Object.entries(space.coords).map(([name, {range: bounds, refRange, type}]) => {
    const [low, high] = bounds || refRange || [0, 1]
    // Linear ACES goes far beyond white, which leaves nothing to look at
    return {name, low, high: isRGB(space) && high > 1000 ? 1 : high, hue: type === 'angle'}
  })
}

// The name and range of every channel of every space, and whether it is a hue
export const CHANNELS = Object.fromEntries(Object.entries(SPACES).map(([name, s]) => [name, describeChannels(s)]))

export function findSpace(name) {
  // Get the ID of a space, which can also be given by an alias, or by what CSS calls it
  if (Object.hasOwn(SPACES, name)) {
    return name
  }
  return Object.values(SPACES).find(s => s.cssId === name || s.aliases?.includes(name))?.id
}

// What there is to map colors with. Any coordinate can be reduced, and doing that makes sense for chroma.
export const METHODS = [
  'clip',
  'css',
  'raytrace',
  'hct',
  'hct-tonal',
  ...Object.values(SPACES).filter(s => s.isPolar && s.isUnbounded)
    .map(s => `${s.id}.${CHANNELS[s.id].filter(c => !c.hue)[s.hueIndex === 0 ? 0 : 1].name}`)
]
export const DIFFERENCES = Object.keys(library.deltaEMethods).map(name => name.replace(/^deltaE/, ''))
export const CONTRASTS = Object.keys(algorithms).map(name => name.replace(/^contrast/, ''))

// ---- Colors ----

export const make = (space, coords, alpha = 1) => ({space: SPACES[space], coords: [...coords], alpha})

export function read(text) {
  // Get a color from text, there being an error if it isn't one
  const {space, coords, alpha} = library.getColor(text)
  return {space, coords: [...coords], alpha}
}

export function convert(color, space) {
  const target = SPACES[space]
  return {space: target, coords: [...target.from(color.space, color.coords)], alpha: color.alpha}
}

export function values(color, space = color.space.id) {
  // Get coordinates to do math with, `none` being 0
  return convert(color, space).coords.map(v => v ?? 0)
}

function isReadable(space) {
  try {
    return Boolean(read(library.serialize(make(space, [0.5, 0.5, 0.5]))))
  } catch {
    return false
  }
}

// Color.js writes some of its spaces in a way that it doesn't read, `lab-d65(50 0 0)` that is, but has another for those
const UNREADABLE = Object.keys(SPACES).filter(name => !isReadable(name))

export function write(color, precision = 5) {
  const format = UNREADABLE.includes(color.space.id) ? {format: 'color'} : {}
  return library.serialize(color, {precision, inGamut: false, ...format})
}

export const hex = color => library.serialize(color, {format: 'hex', inGamut: false, collapse: false})
export const contrast = (text, background, algorithm) => library.contrast(background, text, algorithm)
export const luminance = color => values(color, 'xyz-d65')[1]

// Colors that are further away than this from a gamut are of no interest to anyone
const FAR = 1e6

export function fit(color, gamut, method, options = {}) {
  // Bring a color into a gamut, leaving the one that is given as it is
  //
  // The `css` method of Color.js never returns if chroma is infinite, so colors like that have to be sorted out.

  if (!values(color, gamut).every(v => Math.abs(v) < FAR)) {
    throw new RangeError(`${write(color)} is too far away from ${gamut} to be mapped`)
  }
  return library.toGamut(
    {space: color.space, coords: [...color.coords], alpha: color.alpha}, {...options, method, space: SPACES[gamut]}
  )
}

export const alphaOf = color => clamp(color.alpha ?? 0, 0, 1)

// ---- Light ----

// Displays are called what browsers call them
export const DISPLAYS = {'srgb': 'srgb', 'display-p3': 'p3'}
export const LINEAR = {'srgb': 'srgb-linear', 'display-p3': 'p3-linear'}

export const adapt = (from, to, xyz) => adaptWhite(from, to, xyz)

export function chromaticity(color) {
  // Get the CIE 1931 xy of a color, relative to the white of its own space
  //
  // The one of Color.js is always relative to D65, by which the primaries of ProPhoto would not be where they are known
  // to be.
  const [x, y, z] = adapt(WHITES.D65, color.space.white, values(color, 'xyz-d65'))
  const total = x + y + z
  return [x / total, y / total]
}
