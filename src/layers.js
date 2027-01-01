// Every kind of layer, and what plots it
//
// A new one only needs a function that plots it, and an entry in `LAYERS`. The window builds its controls from that.

import {CMFS, START} from './cmfs.js'
import {
  CHANNELS,
  LINEAR,
  convert,
  deltaE,
  fit,
  inGamut,
  luminance,
  make,
  steps,
  values
} from './color.js'
import {WHITE_POINTS, brighten, encode, flatten, lift, region, wavelength} from './chromaticity.js'
import {BEYOND, along, describePath, plotChannels, plotContrast, plotGamutSweep, spots} from './charts.js'
import * as contours from './contours.js'
import {Path, ease} from './curves.js'
import {CHOICES, KINDS, LAYERS, LAYOUTS, Layer, SOLID, SceneError, checkMapping, parse} from './fields.js'
import {
  SDR,
  Surface,
  alike,
  describe,
  flatten as lay,
  gauge,
  height,
  lattice,
  line,
  mark,
  outside,
  place,
  point,
  reach,
  seen,
  shade,
  show,
  spot,
  spread,
  surfaces
} from './geometry.js'
import {brief, mixed, pairwise, range} from './util.js'

// ---- Plotting layers ----

// Get the CIE lightness of a luminance
const dim = y => values(make('xyz-d65', [0, y, 0]), 'lab-d65')[0]

function checkPeak(peak) {
  if (peak !== null && peak <= 0) {
    throw new SceneError(`'peak' should be more than 0, not ${peak}`)
  }
}

function plotGamut(layer, scene) {
  // Solids are sampled separately, all that is needed is their color, if they were given one
  const tint = shade(layer, 'color', scene)
  const {gamut, style, opacity, peak} = layer
  checkPeak(peak)
  if (scene.view !== 'cie') {
    return {tint}
  }
  // Outlines are relative to the brightest white
  const most = peak === null ? 1 : peak / SDR
  const levels = layer.lightness.map(l => {
    if (most === 1) {
      return [l, ` L*=${l}`]
    }
    const y = luminance(make('lab-d65', [l, 0, 0]))
    if (!(y > 0 && y < most)) {
      throw new SceneError(`Lightness should be between 0 and ${brief(dim(most), 4)}, not ${l}`)
    }
    return [dim(y / most), ` L*=${l}`]
  })
  for (const y of layer.luminance) {
    if (!(y > 0 && y < most)) {
      throw new SceneError(`Luminance should be between 0 and ${brief(most, 4)}, not ${y}`)
    }
    levels.push([dim(y / most), ` Y=${y}`])
  }
  const {chromaticity: chart, white} = scene.diagram
  return {
    tint,
    regions: (levels.length ? levels : [[null, '']]).map(([lightness, label]) => ({
      ...region(gamut, lightness, chart, white, scene.display),
      label: (layer.title || gamut + (peak === null ? '' : ` ${peak} cd/m²`)) + label,
      color: tint,
      style,
      opacity
    }))
  }
}

function plotSlice(layer, scene) {
  // Slices are cut out of a gamut that is sampled separately, all that is needed is where, and their color
  const {channel, through, peak} = layer
  checkPeak(peak)
  return {
    tint: shade(layer, 'color', scene),
    slice: {channel, at: through ? reach(channel, through, scene.space) : layer.at}
  }
}

function plotVolume(layer, scene) {
  // Volumes are what a cut leaves of a gamut, which works the same way as the cut of the scene
  const {channel, through, range: span, flip, peak} = layer
  checkPeak(peak)
  if (span && span[0] > span[1] && LAYOUTS[scene.space].cuts[channel] >= 0) {
    throw new SceneError(`'range' should go from the lowest to the highest value of ${channel}, only hues go around`)
  }
  return {
    tint: shade(layer, 'color', scene),
    slice: {channel, at: through ? reach(channel, through, scene.space) : layer.at, range: span, flip}
  }
}

function plotArea(layer, scene) {
  // Areas are what is between some values of the channels that a slice shows, so only check those
  checkPeak(layer.peak)
  const {names, kind} = LAYOUTS[scene.space]
  // A slice through hue shows chroma, which spaces like Oklab don't have as a channel
  const known = [...names, ...kind === 'lab' ? ['chroma'] : []]
  const [test, expected] = KINDS.span
  for (const [name, span] of Object.entries(layer.ranges)) {
    if (!known.includes(name)) {
      throw new SceneError(`'ranges' cannot have '${name}', only: ${known.join(', ')}`)
    }
    if (!test(span)) {
      throw new SceneError(`The range of ${name} should be ${expected}, not ${JSON.stringify(span)}`)
    }
    if (span && span[0] > span[1] && !(kind === 'polar' && name === names[0])) {
      throw new SceneError(`The range of ${name} should go from the lowest to the highest value, only hues go around`)
    }
  }
  return {tint: shade(layer, 'color', scene)}
}

function plotColors(layer, scene) {
  const colors = layer.colors.map(parse)
  return {
    marks: colors.map((c, i) => mark(c, scene, {label: layer.labels ? layer.colors[i] : ''})),
    lines: layer.connect ? [line(colors, scene, 2, true)] : [],
    report: colors.map(c => describe(convert(c, scene.space), scene))
  }
}

// Options that are not about a range, but about the steps to divide it into
const STEPPING = ['maxDeltaE', 'deltaEMethod', 'maxSteps', 'steps']
// All others, apart from what has a field of its own
const RANGING = ['premultiplied', 'outputSpace']

function plotInterpolate(layer, scene) {
  // Plot the path of an interpolation
  const colors = layer.colors.map(parse)
  if (colors.length < 2) {
    throw new SceneError('Interpolation needs at least two colors')
  }
  const unknown = Object.keys(layer.options).find(k => ![...STEPPING, ...RANGING].includes(k))
  if (unknown !== undefined) {
    throw new SceneError(
      `Interpolation does not have an option '${unknown}', only: ${[...RANGING, ...STEPPING].join(', ')}`
    )
  }
  const names = Object.keys(layer.options)
  const only = wanted => Object.fromEntries(names.filter(n => wanted.includes(n)).map(n => [n, layer.options[n]]))
  const options = {space: layer.space, hue: layer.hue, ...only(RANGING)}
  if (layer.easing.trim()) {
    options.progression = ease(layer.easing)
  }
  const [low, high] = layer.extrapolate ? layer.range || BEYOND : [0, 1]
  const marked = spots(layer, low, high)
  const path = new Path(colors, options)

  // Evenly spaced along the interpolation, which is not to say that they look that way
  const between = range(1, layer.steps + 1).map(i => i / (layer.steps + 1))
  let divided = []
  if (names.some(n => STEPPING.includes(n))) {
    if (scene.view === 'channels') {
      throw new SceneError(`Charts can only have 'steps', not what is set by ${STEPPING.join(', ')}`)
    }
    // Color.js can also add as many as it takes to have no more than some difference between them
    divided = pairwise(colors).flatMap(
      ([a, b]) => steps(a, b, {...options, ...only(STEPPING)}).slice(1, -1)
    )
  }
  if (scene.view === 'channels') {
    return plotChannels(colors, path, [low, high], [...between.map(t => [t, 7]), ...marked.map(t => [t, 9])], scene)
  }

  const count = 100 * (colors.length - 1)
  const found = along(low, high, count).map(t => path.at(t))
  const labels = all => i => layer.labels ? all[i] : ''
  const [atLabel, ownLabel] = [labels(marked.map(t => brief(t))), labels(layer.colors)]
  return {
    marks: [
      ...between.map(t => mark(path.at(t), scene)),
      ...divided.map(c => mark(c, scene)),
      ...marked.map((t, i) => mark(path.at(t), scene, {label: atLabel(i)})),
      ...alike(colors, found[0], scene).map((c, i) => mark(c, scene, {label: ownLabel(i)}))
    ],
    lines: [line(found, scene, 6)],
    report: [
      describePath(found.map(c => outside(c, scene)), scene),
      ...divided.length ? [{text: `${divided.length} steps in between`}] : []
    ]
  }
}

function reduction(color, method) {
  // Get the path that a method reduces chroma along, all the way until there is none left. Clipping has none.
  const [space, channel] = {
    'clip': [],
    'css': ['oklch', 'c'],
    'raytrace': ['oklch', 'c'],
    'hct': ['hct', 'c'],
    'hct-tonal': ['hct', 'c']
  }[method] || method.split('.')
  if (!space) {
    return null
  }
  const {coords} = convert(color, space)
  const at = CHANNELS[space].findIndex(c => c.name === channel)
  return range(0, 49).map(i => make(space, coords.with(at, coords[at] * (1 - i / 48))))
}

function plotGamutMap(layer, scene) {
  // Plot where each method takes a color. Lines connect the start and the end, unless the path is to be shown.
  checkMapping(layer.options)
  const [marks, lines, report] = [[], [], []]
  for (const text of layer.colors) {
    const color = parse(text)
    // What is inside of the gamut is already where it ends up
    const away = !inGamut(color, layer.gamut)
    marks.push(mark(color, scene, {shape: away ? 'diamond' : 'circle'}))
    for (const method of layer.methods) {
      const mapped = fit(color, layer.gamut, method, layer.options)
      const path = layer.path && away && reduction(color, method)
      lines.push(line(path || [color, mapped], scene, 2, true))
      marks.push(mark(mapped, scene, {label: layer.labels ? method : ''}))
      const {text: about, rgb} = describe(mapped, scene)
      report.push({text: `${method}: ΔE2000 ${deltaE(color, mapped, '2000').toFixed(2)}\n${about}`, rgb})
    }
  }
  return {marks, lines, report}
}

function plotMapped(layer, scene) {
  // All colors are mapped separately, all that is needed is which ones, and how far they usually go
  checkMapping(layer.options)
  const options = lattice(layer, scene)
  const [x, y] = options.whole
  const across = options.wheel ? [0, 90, 180, 270] : x
  // Later on, a color that fails is only a hole. If the method, or its options, are at fault, this fails right away.
  fit(make('oklch', [0.7, 0.4, 150]), layer.gamut, layer.method, layer.options)
  // This is also how far the slice can be moved
  return {field: {options, corners: across.flatMap(u => y.map(v => spread(options, u, v)))}}
}

function plotSurfaces(layer, scene, options) {
  // Mark the colors that surfaces are around. The surfaces are sampled separately, like gamuts.
  const [marks, labels, report] = [[], [], []]
  for (const color of layer.colors.map(parse)) {
    marks.push(mark(color, scene, {size: 9}))
    report.push(describe(color, scene))
    if (!seen(color)) {
      report.push({text: 'There is nothing around it that can be seen'})
    } else if (layer.labels) {
      for (const far of layer.distances) {
        const shape = new Surface(color, far, options)
        const up = [0, 0, 1]
        labels.push({text: brief(far), point: point(shape.at(up, shape.reach(up, far)), scene)})
      }
    }
  }
  return {marks, labels, report, tint: shade(layer, 'color', scene), surfaces: surfaces(layer, scene)}
}

function plotDeltaE(layer, scene) {
  // Plot where everything is that is just as different from a color
  const {method, distances} = layer
  if (distances.some(d => d <= 0)) {
    throw new SceneError("'distances' should be more than 0")
  }
  const options = {...layer.options, method}
  if (scene.view === '3d') {
    return plotSurfaces(layer, scene, options)
  }
  const [marks, lines, labels, report] = [[], [], [], []]
  for (const color of layer.colors.map(parse)) {
    const area = lay(color, scene)
    const differ = gauge(color, area, options)
    let {start} = area
    let least = differ(...start)
    const away = least > 1e-6 && scene.view !== 'cie'
    if (away) {
      [start, least] = contours.lowest(differ, start, area.size)
    }
    marks.push(mark(color, scene, {size: 9, shape: away ? 'pentagon' : 'circle'}))
    report.push(describe(color, scene))
    if (away) {
      report.push({text: `The slice is at least ${brief(least, 3)} away from it`})
    }
    const rgb = show(color, scene)
    for (const far of distances) {
      const found = far > least ? contours.follow(differ, far, start, area.size) : []
      const parts = found.flatMap(points => contours.clip(points, area.keep))
      if (!parts.length) {
        report.push({text: `Nothing to show is ${far} away`})
        continue
      }
      const places = parts.map(part => part.map(p => [...area.where(...p), ...rgb]))
      lines.push(...places.map(points => ({points, width: 4, plain: false})))
      if (layer.labels) {
        // On top, which is where there is the most room between them
        const top = places.flat().reduce((a, b) => height(b, scene) > height(a, scene) ? b : a)
        labels.push({text: brief(far), point: top})
      }
    }
  }
  // It is only used once all layers are known, but has to be a color
  shade(layer, 'color', scene)
  return {marks, lines, labels, report, keys: layer.labels ? [{label: layer.title || `ΔE ${method}`, color: null}] : []}
}

function plotSpectralLocus(layer, scene) {
  // Plot the spectral locus and the line of purples that closes it
  const {space} = scene
  const waves = range(START, 781).map(w => CMFS[w - START])
  const [first, last] = [waves[0], waves.at(-1)].map(xyz => [...flatten(xyz), xyz[1]])
  const purples = range(0, 50).map(i => {
    const [x, y, bright] = mixed(last, first, i / 49)
    return lift([x, y], bright)
  })
  const points = [...waves, ...purples].map(xyz => {
    const color = wavelength(xyz, space)
    const rgb = brighten(values(color, 'srgb-linear'), false)
    return [...place(color, space), ...encode(values(make('srgb-linear', rgb), LINEAR[scene.display]), scene.display)]
  })
  return {lines: [{points, width: 5, plain: false}]}
}

function plotWhitePoints(layer, scene) {
  const found = layer.whites.map(name => [name, WHITE_POINTS[name], spot(WHITE_POINTS[name], scene)])
  return {
    marks: found.map(([name, , p]) => ({point: p, size: 8, shape: 'circle', label: layer.labels ? name : ''})),
    report: found.map(([name, xy, p]) => ({text: `${name}: ${xy.map(v => v.toFixed(5)).join(' ')}`, rgb: p.slice(3)}))
  }
}

// ---- All of them ----

// Every layer there is, in the order that they are offered
Object.assign(LAYERS, {
  'gamut': new Layer(plotGamut, SOLID, {
    gamut: ['choice', 'srgb', 'gamuts'],
    style: ['choice', 'solid', 'styles'],
    face: ['bool', false],
    opacity: ['unit', 1],
    color: ['shade', ''],
    within: ['choice', '', 'limits'],
    peak: ['number?', null],
    lightness: ['numbers', []],
    luminance: ['numbers', []]
  }, {
    // In 2D, a wire with a face would be the same as a solid
    only: {face: ['3d'], within: ['3d', '2d'], lightness: ['cie'], luminance: ['cie'], casing: ['cie']},
    solid: true
  }),
  // In 2D, a slice is all there is
  'slice': new Layer(plotSlice, ['3d'], {
    gamut: ['choice', 'srgb', 'gamuts'],
    channel: ['text', ''],
    at: ['number?', null],
    through: ['color', ''],
    opacity: ['unit', 1],
    color: ['shade', ''],
    border: ['bool', true],
    within: ['choice', '', 'limits'],
    peak: ['number?', null]
  }, {solid: true}),
  'volume': new Layer(plotVolume, ['3d'], {
    gamut: ['choice', 'srgb', 'gamuts'],
    channel: ['text', ''],
    at: ['number?', null],
    through: ['color', ''],
    range: ['span', null],
    flip: ['bool', false],
    opacity: ['unit', 1],
    color: ['shade', ''],
    border: ['bool', true],
    within: ['choice', '', 'limits'],
    peak: ['number?', null]
  }, {solid: true}),
  'area': new Layer(plotArea, ['2d'], {
    gamut: ['choice', 'srgb', 'gamuts'],
    ranges: ['options', {}],
    flip: ['bool', false],
    opacity: ['unit', 1],
    color: ['shade', ''],
    border: ['bool', true],
    within: ['choice', '', 'limits'],
    peak: ['number?', null],
    thickness: ['times', 1]
  // Its border is that of a gamut, which has no border of its own in 2D either
  }, {lines: false, solid: true}),
  'colors': new Layer(plotColors, SOLID, {
    colors: ['colors', ['red', 'lime', 'blue']],
    connect: ['bool', false],
    labels: ['bool', false]
  }, {points: true}),
  'interpolate': new Layer(plotInterpolate, [...SOLID, 'channels'], {
    colors: ['colors', ['blue', 'yellow']],
    space: ['choice', 'oklab', 'spaces'],
    hue: ['choice', 'shorter', 'hues'],
    easing: ['easing', ''],
    extrapolate: ['bool', false],
    range: ['range', null],
    steps: ['count', 0],
    at: ['numbers', []],
    options: ['options', {}],
    labels: ['bool', false]
  }, {only: {labels: SOLID}, points: true}),
  'gamut-map': new Layer(plotGamutMap, SOLID, {
    colors: ['colors', ['color(display-p3 0 1 0)']],
    gamut: ['choice', 'srgb', 'gamuts'],
    methods: ['choices', ['css'], 'methods'],
    path: ['bool', false],
    options: ['options', {}],
    labels: ['bool', true]
  }, {points: true}),
  'mapped': new Layer(plotMapped, ['2d'], {
    gamut: ['choice', 'srgb', 'gamuts'],
    method: ['choice', 'css', 'methods'],
    options: ['options', {}],
    opacity: ['unit', 1]
  }, {lines: false, fills: true}),
  'gamut-sweep': new Layer((layer, scene) => {
    checkMapping(layer.options)
    return plotGamutSweep(layer, scene)
  }, ['mapping'], {
    color: ['color', 'oklch(70% 0.25 0)'],
    space: ['choice', 'oklch', 'spaces'],
    channel: ['text', 'h'],
    range: ['range', null],
    gamut: ['choice', 'srgb', 'gamuts'],
    methods: ['choices', ['clip', 'css', 'raytrace'], 'methods'],
    options: ['options', {}],
    shift: ['bool', true],
    difference: ['choice', '2000', 'differences']
  }),
  'delta-e': new Layer(plotDeltaE, SOLID, {
    colors: ['colors', ['#5080c0']],
    method: ['choice', '2000', 'differences'],
    distances: ['numbers', [5, 10, 20]],
    style: ['choice', 'solid', 'styles'],
    face: ['bool', false],
    opacity: ['unit', 0.4],
    resolution: ['steps?', null],
    color: ['shade', ''],
    options: ['options', {}],
    labels: ['bool', true]
  }, {
    only: {style: ['3d'], face: ['3d'], opacity: ['3d'], resolution: ['3d']},
    points: true,
    contours: true,
    follows: true,
    through: layer => layer.colors,
    surfaces
  }),
  'contrast': new Layer(plotContrast, ['contrast'], {
    background: ['color', '#3b6fd4'],
    color: ['color', 'oklch(50% 0 0)'],
    space: ['choice', 'oklch', 'spaces'],
    channel: ['text', 'l'],
    range: ['range', null],
    // Whatever there is
    methods: ['choices', CHOICES.contrasts, 'contrasts'],
    levels: ['options', {WCAG21: 4.5}]
  }),
  'spectral-locus': new Layer(plotSpectralLocus, ['3d', '2d']),
  'white-points': new Layer(plotWhitePoints, ['cie'], {
    whites: ['choices', ['D50', 'D65'], 'whites'],
    labels: ['bool', true]
  }, {lines: false, points: true})
})
