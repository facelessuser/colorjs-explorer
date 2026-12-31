// Scenes: checking what is described, and turning all of it into something that can be drawn
//
// A scene is plain JSON. Everything it can contain is declared in `fields.js`, and its layers in `layers.js`.

import * as chromaticity from './chromaticity.js'
import {CHANNELS, SPACES, alphaOf, convert, make, write} from './color.js'
import {
  CAMERA,
  CHARTS,
  CHOICES,
  COMMON,
  CUT,
  DETAIL,
  DIAGRAM,
  LAYERS,
  LAYOUTS,
  PARTS,
  PLANE,
  SCENE,
  SPACELESS,
  SceneError,
  TITLES,
  check,
  checkMapping,
  parse
} from './fields.js'
import {graph} from './charts.js'
import {PALETTE, STEPS, locate, outside, place, shade, show} from './geometry.js'
import {finite, lerp, range} from './util.js'
import './layers.js'

// What to show when there is nothing to open
const STARTER = {
  layers: [
    {type: 'gamut', gamut: 'srgb'},
    {type: 'gamut', gamut: 'p3', style: 'wire'}
  ]
}
// How many steps there are to what a color picker shows for a channel
const TRACK = 24

const without = (object, names) => Object.fromEntries(Object.entries(object).filter(([k]) => !names.includes(k)))
const OTHERS = [...Object.keys(PARTS), 'layers']

// ---- Checking scenes ----

export function normalize(scene) {
  // Check a scene and fill in the defaults
  if (scene === null || typeof scene !== 'object' || Array.isArray(scene)) {
    throw new SceneError('A scene should be an object')
  }
  const result = check('Scene', without(scene, OTHERS), SCENE, OTHERS)
  if (!('fit-options' in scene) && result.fit !== SCENE.fit[1]) {
    // The default ones are for the default method
    result['fit-options'] = {}
  }
  checkMapping(result['fit-options'])
  if (!(result.scale > 0 && result.scale <= 8)) {
    throw new SceneError("Scene: 'scale' should be more than 0 and no more than 8")
  }
  for (const [name, fields] of Object.entries(PARTS)) {
    result[name] = check(name[0].toUpperCase() + name.slice(1), scene[name] ?? {}, fields)
  }
  const {space, view, camera, cut} = result
  if (camera.distance < 0.3) {
    throw new SceneError("Camera: 'distance' should be at least 0.3")
  }
  if (![0, 3].includes(camera.offset.length)) {
    throw new SceneError("Camera: 'offset' should be three numbers, or none")
  }
  [result.background, camera.focus, cut.through].filter(Boolean).forEach(parse)

  const places = Object.keys(LAYOUTS[space][view === '3d' ? 'cuts' : 'slices'])
  if (cut.channel && !places.includes(cut.channel)) {
    throw new SceneError(`Cut: ${space} cannot be cut along '${cut.channel}', only: ${places.join(', ')}`)
  }
  if (cut.range && cut.range[0] > cut.range[1] && (LAYOUTS[space].cuts[cut.channel] ?? -1) >= 0) {
    throw new SceneError(
      `Cut: 'range' should go from the lowest to the highest value of ${cut.channel}, only hues go around`
    )
  }
  if (view === '2d' && !cut.channel) {
    // There is always something to lay flat
    ;[cut.channel] = places
  }

  const layers = scene.layers ?? []
  if (!Array.isArray(layers)) {
    throw new SceneError("Scene: 'layers' should be a list")
  }
  result.layers = layers.map((layer, i) => {
    const type = layer?.type
    if (typeof type !== 'string' || !Object.hasOwn(LAYERS, type)) {
      throw new SceneError(
        `Layer ${i + 1}: 'type' cannot be ${JSON.stringify(type)}, only: ${Object.keys(LAYERS).join(', ')}`
      )
    }
    const where = `Layer ${i + 1} (${type})`
    const checked = check(where, without(layer, ['type']), {...COMMON, ...LAYERS[type].fields})
    if (['slice', 'volume'].includes(type)) {
      const cuts = Object.keys(LAYOUTS[space].cuts)
      // The first is across what goes up, such as lightness
      checked.channel ||= cuts[0]
      if (!cuts.includes(checked.channel)) {
        throw new SceneError(`${where}: ${space} cannot be cut along '${checked.channel}', only: ${cuts.join(', ')}`)
      }
    }
    return {type, ...checked}
  })
  return result
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function trim(scene, base) {
  // Leave out of a complete scene what the one it is based on left out, unless it is something else by now
  const keep = (changed, given, filled) =>
    Object.fromEntries(Object.entries(changed).filter(([k, v]) => k in given || !same(v, filled[k])))
  const complete = normalize(base)
  const result = keep(without(scene, OTHERS), base, complete)
  for (const name of Object.keys(PARTS)) {
    const part = keep(scene[name], base[name] ?? {}, complete[name])
    if (Object.keys(part).length || name in base) {
      result[name] = part
    }
  }
  result.layers = scene.layers.map((layer, i) => {
    const filled = complete.layers[i]
    return filled?.type === layer.type ? keep(layer, base.layers[i], filled) : layer
  })
  return result
}

export function setDefaults(given) {
  // Change what scenes use when they leave something out
  const checked = check('Defaults', given, SCENE)
  for (const name of Object.keys(given)) {
    SCENE[name][1] = checked[name]
  }
  // Some values are only checked as part of a scene
  normalize({})
}

export function takesText(parents, target, name) {
  // Check if something in a scene can only be text, `parents` being the names that lead to what it is in
  const [first] = parents
  const layer = LAYERS[target.type] && {...COMMON, ...LAYERS[target.type].fields}
  const fields = first === undefined ? SCENE : first === 'layers' ? layer : PARTS[first]
  return ['text', 'color', 'choice', 'easing'].includes(fields?.[name]?.[0])
}

// ---- Drawing scenes ----

function tidy(result) {
  // Drop what cannot be drawn, breaking lines where they lose a point
  const lines = (result.lines || []).flatMap(entry => {
    const runs = [[]]
    for (const p of entry.points) {
      if (finite(p)) {
        runs.at(-1).push(p)
      } else {
        runs.push([])
      }
    }
    return runs.filter(r => r.length > 1).map(points => ({...entry, points}))
  })
  return {
    report: [],
    tint: null,
    regions: [],
    notes: [],
    labels: [],
    keys: [],
    scores: null,
    edge: null,
    ...result,
    marks: (result.marks || []).filter(m => finite(m.point)),
    lines
  }
}

function plotLayer(layer, scene) {
  // A layer that fails doesn't take the others down with it
  if (!layer.visible) {
    return tidy({})
  }
  const {views, plot: draw} = LAYERS[layer.type]
  const {view} = scene
  if (!views.includes(view)) {
    let text = views.length === 1 ? `Only shown in ${TITLES[views[0]]}` : `Not shown in ${TITLES[view]}`
    if (layer.type === 'spectral-locus' && view === 'cie') {
      text = 'Already part of a CIE diagram'
    }
    return tidy({report: [{text}]})
  }
  try {
    const [stroke, edge] = ['stroke', 'edge'].map(name => shade(layer, name, scene))
    const result = tidy(draw(layer, scene))
    if (stroke) {
      result.lines.forEach(entry => { entry.tint = stroke })
    }
    result.edge = edge
    return result
  } catch (e) {
    // Options are handed to Color.js as is, so anything can come back
    return {...tidy({}), error: e.message || String(e)}
  }
}

export function plot(scene) {
  // Plot every layer of a normalized scene
  const plots = scene.layers.map(layer => plotLayer(layer, scene))
  plots.forEach((p, i) => {
    const {thickness = 1, casing = false} = scene.layers[i]
    p.thickness = scene.thickness * thickness
    p.casing = scene.casing || casing
  })
  let next = 0
  const color = () => {
    const colors = PALETTE[scene.theme]
    return show(parse(colors[next++ % colors.length]), scene)
  }
  let diagram = null
  if (scene.view === 'cie') {
    const {chromaticity: chart, white} = scene.diagram
    const [name, axes] = chromaticity.STANDARD[chart] || [chart, CHANNELS[chart].slice(1).map(c => c.name)]
    diagram = {name: `${name}, 2° observer`, axes, locus: chromaticity.locus(chart, white, scene.display)}
    const regions = plots.flatMap(p => p.regions)
    if (regions.length > 1) {
      regions.forEach(r => { r.color ||= color() })
    }
  }
  tellMethods(scene, plots, color)
  const {focus} = scene.camera
  return {
    scene,
    plots,
    diagram,
    chart: scene.view in CHARTS ? graph(plots, scene) : null,
    background: scene.background ? show(parse(scene.background), scene) : null,
    at: locate(scene),
    // The color that the camera looks at, if not at the middle
    focus: focus && scene.view === '3d' ? place(parse(focus), scene.space) : null
  }
}

function tellMethods(scene, plots, color) {
  // Give contours of different layers different colors, and only then say which is which
  const all = plots.map((p, i) => [scene.layers[i], p]).filter(([{type}]) => LAYERS[type].contours)
  const drawn = all.filter(([, p]) => p.lines.length)
  for (const [, p] of all) {
    if (drawn.length < 2 || !p.lines.length) {
      // There is nothing to tell apart, or nothing to see
      p.keys = []
    }
  }
  for (const [layer, p] of drawn) {
    const tint = shade(layer, 'color', scene) || (drawn.length > 1 ? color() : null)
    p.lines.forEach(entry => { entry.tint = tint })
    p.keys.forEach(key => { key.color = tint })
  }
}

function getLooks(given) {
  // Get what decides how colors are shown
  const names = ['display', 'fit', 'fit-options']
  const looks = check('Scene', Object.fromEntries(names.filter(n => n in given).map(n => [n, given[n]])), SCENE)
  checkMapping(looks['fit-options'])
  return looks
}

export function preview(colors, given) {
  // Get what colors look like next to where they are typed, nothing being there for those that aren't one
  const looks = getLooks(given)
  return colors.map(text => {
    try {
      const color = parse(text)
      return {rgb: show(color, looks), alpha: alphaOf(color), outside: outside(color, looks)}
    } catch {
      return null
    }
  })
}

export function pick(given) {
  // Get what a color picker shows for a color, which is either text, or a space with coordinates and alpha
  //
  // If there is a space to convert it `to`, it is that one that is picked in. For every channel, there is a row of what
  // the color would be instead.

  const looks = getLooks(given.scene)
  for (const name of [given.space, given.to]) {
    if (name && !Object.hasOwn(SPACES, name)) {
      throw new SceneError(`There is no color space '${name}'`)
    }
  }
  let color = given.space ? make(given.space, given.coords, given.alpha) : parse(given.text)
  if (given.space && !given.to) {
    // Text is rounded, so make sure that what is shown is what this text is
    color = convert(parse(write(color)), given.space)
  }
  const to = given.to || color.space.id
  color = convert(color, to)

  const look = c => {
    try {
      const rgb = show(c, looks)
      return finite(rgb) ? rgb.map(v => Number(v.toFixed(4))) : null
    } catch {
      return null
    }
  }
  return {
    space: to,
    coords: color.coords.map(v => Number.isFinite(v) ? v : null),
    alpha: alphaOf(color),
    text: write(color),
    rgb: look(color) || [0, 0, 0],
    outside: outside(color, looks),
    tracks: CHANNELS[to].map(({low, high}, i) =>
      range(0, TRACK + 1).map(n => look(make(to, color.coords.with(i, lerp(low, high, n / TRACK)))))
    )
  }
}

export function info() {
  // Describe everything that is available
  const fields = group => Object.fromEntries(Object.entries(group).map(
    ([name, [kind, standard, choices = null]]) => [name, {kind, default: standard, choices}]
  ))
  const layers = Object.entries(LAYERS)
  const each = get => Object.fromEntries(layers.map(([name, layer]) => [name, get(layer)]))
  return {
    spaces: LAYOUTS,
    choices: CHOICES,
    channels: Object.fromEntries(Object.entries(CHANNELS).map(
      ([name, all]) => [name, all.map(c => [c.name, c.low, c.high, c.hue])]
    )),
    detail: DETAIL,
    steps: STEPS,
    fields: fields(SCENE),
    camera: fields(CAMERA),
    cut: fields(CUT),
    plane: fields(PLANE),
    diagram: fields(DIAGRAM),
    views: {
      ...each(layer => layer.views),
      ...Object.fromEntries(layers.flatMap(
        ([name, layer]) => Object.entries(layer.only).map(([field, views]) => [`${name}.${field}`, views])
      ))
    },
    charts: CHARTS,
    spaceless: SPACELESS,
    starter: normalize(STARTER),
    // Every chart starts with what it is about
    starters: Object.fromEntries(Object.keys(TITLES).map(
      view => [view, normalize(view in CHARTS ? {layers: [{type: CHARTS[view]}]} : STARTER).layers]
    )),
    layers: each(layer => fields(layer.fields)),
    // What the window has to know about layers
    traits: each(({solid, fills, follows}) => ({solid, fills, follows}))
  }
}
