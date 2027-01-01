// Everything that a scene can contain, and what it can be
//
// Layers are described by `Layer`, and all of them are in `LAYERS` once `layers.js` was imported.

import {CHANNELS, CONTRASTS, DIFFERENCES, DISPLAYS, METHODS, SPACES, findSpace, read} from './color.js'
import {CHARTS as DIAGRAMS, WHITE_POINTS, isLab} from './chromaticity.js'
import {EASINGS} from './curves.js'

// Number of cells around, outward, and upward. Hues are a multiple of 6 and lightness is even to land on RGB corners.
export const DETAIL = {draft: [72, 12, 40], normal: [144, 16, 80], fine: [240, 24, 120]}

// Every field is a kind, a default, and, if it has them, the name of its choices
export const SCENE = {
  'title': ['text', ''],
  'view': ['choice', '3d', 'views'],
  'space': ['choice', 'oklch', 'spaces'],
  'theme': ['choice', 'dark', 'themes'],
  'background': ['color', ''],
  'display': ['choice', 'srgb', 'displays'],
  'fit': ['choice', 'raytrace', 'methods'],
  'fit-options': ['options', {}],
  'detail': ['choice', 'normal', 'details'],
  'projection': ['choice', 'perspective', 'projections'],
  'proportions': ['choice', 'cube', 'proportions'],
  'shading': ['bool', true],
  'walls': ['bool', true],
  'xray': ['bool', true],
  'legend': ['choice', 'inside', 'legends'],
  'thickness': ['times', 1],
  'casing': ['bool', false],
  'size': ['size', [800, 800]],
  'scale': ['number', 1]
}
export const CAMERA = {
  azimuth: ['number', 35],
  elevation: ['number', 25],
  roll: ['number', 0],
  distance: ['number', 5.6],
  focus: ['color', ''],
  // How far away from there the camera looks, along every axis, in the same unit as the distance
  offset: ['numbers', []]
}
export const CUT = {
  channel: ['text', ''],
  at: ['number?', null],
  through: ['color', ''],
  // What is left in 3D, instead of only one side of a single cut
  range: ['span', null],
  flip: ['bool', false],
  // Whether slices and volumes are cut as well
  all: ['bool', false]
}
// How the cut is laid out when it is all there is to see
export const PLANE = {
  polar: ['bool', true],
  opposite: ['bool', false],
  even: ['bool', false],
  // Whether the values of a wheel's rings are on top of everything
  'axis-on-top': ['bool', false],
  x: ['range', null],
  y: ['range', null],
  // Whether those ranges fill the plot, even if both axes would then no longer have the same scale
  stretch: ['bool', false]
}
// What every layer has, the title being what it is called in the window, and in legends
export const COMMON = {visible: ['bool', true], title: ['text', '']}
// How a CIE diagram looks, `white` being what looks white in it
export const DIAGRAM = {
  chromaticity: ['choice', 'xy-1931', 'chromaticities'],
  white: ['choice', 'D65', 'whites'],
  fill: ['bool', true],
  opacity: ['unit?', null],
  border: ['bool', true],
  wavelengths: ['bool', true]
}
// The parts of a scene that have fields of their own
export const PARTS = {camera: CAMERA, cut: CUT, plane: PLANE, diagram: DIAGRAM}
// What the views are called, and what those that are charts need
export const TITLES = {
  '3d': '3D',
  '2d': '2D',
  'cie': 'a CIE diagram',
  'channels': 'a channel chart',
  'mapping': 'a gamut mapping chart',
  'contrast': 'a contrast chart'
}
export const CHARTS = {channels: 'interpolate', mapping: 'gamut-sweep', contrast: 'contrast'}
// Where colors are shown by where they are, which charts don't do
export const SOLID = ['3d', '2d', 'cie']
// Views that are the same in any color space
export const SPACELESS = ['cie', 'contrast']

// Something in a scene does not make sense
export class SceneError extends Error {}

// ---- Layers ----

export class Layer {
  // Everything there is to know about a kind of layer
  //
  // This is all that the rest of the code goes by, here as well as in the window, so nothing has to know a layer by
  // name just because of what it has in common with others.
  //
  // - `plot`: a function that is given a layer and the scene, and gets everything that is drawn
  // - `views`: where it is shown
  // - `fields`: what can be set. What layers have in common is added to it.
  // - `only`: fields that are not in all of these views, and which ones they are in
  // - `lines`: whether it has lines, which can be thicker, and have a border and a color
  // - `points`: whether it has points, which have an edge that can be given a color
  // - `solid`: whether it is, or is cut out of, the solid that its fields `gamut` and `within` describe
  // - `surfaces`: a function that is given a layer and the scene, and gets what is needed to sample its surfaces
  // - `contours`: whether it has lines that need a color to tell them apart from those of other layers
  // - `fills`: whether it fills a slice, no matter what else is on it, and so follows it as well
  // - `follows`: whether what is drawn depends on where the slice is
  // - `through`: a function that is given a layer, and gets the colors that a slice goes through by default

  constructor(plot, views, fields = {}, {
    only = {},
    lines = true,
    points = false,
    solid = false,
    surfaces = null,
    contours = false,
    fills = false,
    follows = false,
    through = null
  } = {}) {
    Object.assign(this, {plot, views, solid, surfaces, contours, fills, follows: follows || fills, through})
    this.fields = {...fields}
    this.only = {}
    const drawn = views.filter(v => !(v in CHARTS))
    if (lines) {
      this.fields.thickness = ['times', 1]
      if (views.join() !== '3d') {
        // In 3D, there is no need for a border
        this.fields.casing = ['bool', false]
        this.only.casing = ['2d', 'cie']
      }
      // What charts draw has colors of its own, and so has what is given a `color`
      if (drawn.length && this.fields.color?.[0] !== 'shade') {
        this.fields.stroke = ['shade', '']
      }
    }
    if (points) {
      this.fields.edge = ['shade', '']
    }
    if (drawn.length < views.length) {
      for (const name of ['stroke', 'edge'].filter(n => n in this.fields)) {
        this.only[name] = drawn
      }
    }
    Object.assign(this.only, only)
  }
}

// Every kind of layer, by its name
export const LAYERS = {}

// ---- What color spaces look like ----

function layout(name) {
  // Describe how a color space is arranged: which channels are x, y, and z, or hue, radius, and z
  const channels = CHANNELS[name]
  let kind = 'rect'
  let order = [0, 1, 2]
  if (SPACES[name].isPolar) {
    // Hue is either the first or the last one, and what is in the middle is chroma, or something like it
    kind = 'polar'
    order = channels[0].hue ? [0, 1, 2] : [2, 1, 0]
  } else if (isLab(name)) {
    kind = 'lab'
    order = [1, 2, 0]
  }
  const names = order.map(i => channels[i].name)

  // The ways that it can be cut open. A cut through hue (axis -1) stands upright and includes the opposite hue. One
  // through chroma, which has no axis either (3), is a tube.
  const flat = kind === 'polar' ?
    {[names[2]]: 2, [names[0]]: -1} :
    {[names[2]]: 2, [names[0]]: 0, [names[1]]: 1, ...kind === 'lab' ? {hue: -1} : {}}
  const cuts = {...flat, ...kind === 'rect' ? {} : {[kind === 'polar' ? names[1] : 'chroma']: 3}}
  return {
    kind,
    order,
    names,
    turn: 360,
    cuts,
    // All colors that are as colorful form a tube, which can only be shown by unrolling it
    slices: kind === 'polar' ? {...flat, [names[1]]: 1} : flat,
    // The achromatic colors of HWB are its shell, not its axis
    shell: name === 'hwb'
  }
}

export const LAYOUTS = Object.fromEntries(Object.keys(SPACES).map(name => [name, layout(name)]))

// Spaces such as HSL have the same gamut as what they are made of, so only offer that one
const GAMUTS = Object.values(SPACES).filter(s => s.gamutSpace === s && !s.isUnbounded)
  .map(s => s.id)

export const CHOICES = {
  'views': Object.keys(TITLES),
  'spaces': Object.keys(SPACES),
  'gamuts': GAMUTS,
  'limits': ['', ...GAMUTS],
  'methods': METHODS,
  'differences': DIFFERENCES,
  'contrasts': CONTRASTS,
  'hues': ['shorter', 'longer', 'increasing', 'decreasing', 'raw'],
  'easings': [...Object.keys(EASINGS), 'cubic-bezier(0.68, -0.6, 0.32, 1.6)'],
  'themes': ['light', 'dark'],
  'displays': Object.keys(DISPLAYS),
  'details': Object.keys(DETAIL),
  'projections': ['perspective', 'orthographic'],
  'proportions': ['fit', 'cube', 'true'],
  'legends': ['inside', 'above', 'side', 'none'],
  'styles': ['solid', 'wire', 'cloud'],
  'chromaticities': DIAGRAMS,
  'whites': Object.keys(WHITE_POINTS)
}

// ---- Checking fields ----

export const isNumber = Number.isFinite
const isText = v => typeof v === 'string'
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const listOf = (v, test) => Array.isArray(v) && v.every(test)
const isWhole = (v, low, high) => Number.isInteger(v) && v >= low && v <= high
const isUnit = v => isNumber(v) && v >= 0 && v <= 1

export const KINDS = {
  'text': [isText, 'text'],
  // Whether it is one that is known is only checked where it is used, as it can also be empty
  'color': [isText, 'a color'],
  // What things are drawn in, which isn't what is being looked at, and may have to differ to stand out
  'shade': [
    v => isText(v) || (isObject(v) && Object.entries(v).every(([k, c]) => CHOICES.themes.includes(k) && isText(c))),
    'a color, or an object with a color for `dark` and `light`'
  ],
  'easing': [isText, 'the name of an easing'],
  'bool': [v => typeof v === 'boolean', 'true or false'],
  'number': [isNumber, 'a number'],
  'count': [v => isWhole(v, 0, 100), 'a whole number from 0 to 100'],
  'times': [v => isNumber(v) && v >= 0.25 && v <= 10, 'a number from 0.25 to 10'],
  'number?': [v => v === null || isNumber(v), 'a number or null'],
  'steps?': [v => v === null || isWhole(v, 6, 100), 'a whole number from 6 to 100, or null'],
  'range': [
    v => v === null || (listOf(v, isNumber) && v.length === 2 && v[0] < v[1]),
    'null, or a list with the lowest and the highest value'
  ],
  // Hues can go past where they start over, so only what they are used for knows which way is up
  'span': [
    v => v === null || (listOf(v, isNumber) && v.length === 2 && v[0] !== v[1]),
    'null, or a list with two different values'
  ],
  'unit': [isUnit, 'a number from 0 to 1'],
  'unit?': [v => v === null || isUnit(v), 'a number from 0 to 1, or null'],
  'numbers': [v => listOf(v, isNumber), 'a list of numbers'],
  'colors': [v => listOf(v, isText), 'a list of colors'],
  'options': [isObject, 'an object'],
  'size': [
    v => listOf(v, n => Number.isInteger(n) && n >= 1) && v.length === 2,
    'a width and height in pixels'
  ]
}

function choose(where, name, value, choices) {
  // Get what was chosen, spaces also being known by their other names, such as `display-p3`
  const allowed = CHOICES[choices]
  if (allowed.includes(value)) {
    return value
  }
  const other = ['spaces', 'gamuts', 'limits'].includes(choices) && isText(value) && findSpace(value)
  if (other && allowed.includes(other)) {
    return other
  }
  throw new SceneError(`${where}: '${name}' cannot be '${value}', only: ${allowed.join(', ')}`)
}

export function check(where, given, fields, others = []) {
  // Check a part of the scene, filling in whatever was left out
  if (!isObject(given)) {
    throw new SceneError(`${where} should be an object`)
  }
  const unknown = Object.keys(given).find(k => !Object.hasOwn(fields, k))
  if (unknown !== undefined) {
    throw new SceneError(
      `${where} does not have '${unknown}', only: ${[...Object.keys(fields), ...others].join(', ')}`
    )
  }
  return Object.fromEntries(Object.entries(fields).map(([name, [kind, standard, choices]]) => {
    const value = Object.hasOwn(given, name) ? given[name] : structuredClone(standard)
    if (choices) {
      if (kind !== 'choices') {
        return [name, choose(where, name, value, choices)]
      }
      if (!Array.isArray(value)) {
        throw new SceneError(`${where}: '${name}' should be a list`)
      }
      return [name, value.map(v => choose(where, name, v, choices))]
    }
    const [test, expected] = KINDS[kind]
    if (!test(value)) {
      throw new SceneError(`${where}: '${name}' should be ${expected}, not ${JSON.stringify(value)}`)
    }
    return [name, value]
  }))
}

export function parse(text) {
  try {
    return read(text.trim())
  } catch {
    throw new SceneError(`'${text}' is not a recognized color`)
  }
}

// Color.js ignores options that it doesn't know, which would look like they do nothing
const MAPPING = ['deltaEMethod', 'jnd', 'blackWhiteClamp']

export function checkMapping(options) {
  const unknown = Object.keys(options).find(k => !MAPPING.includes(k))
  if (unknown !== undefined) {
    throw new SceneError(`Gamut mapping does not have an option '${unknown}', only: ${MAPPING.join(', ')}`)
  }
  const {deltaEMethod: method, jnd} = options
  if (method !== undefined && !DIFFERENCES.some(d => d.toLowerCase() === String(method).toLowerCase())) {
    throw new SceneError(`'deltaEMethod' cannot be '${method}', only: ${DIFFERENCES.join(', ')}`)
  }
  if (jnd !== undefined && !(isNumber(jnd) && jnd >= 0)) {
    throw new SceneError(`'jnd' should be a number that is 0 or more, not ${JSON.stringify(jnd)}`)
  }
}

