// Everything that is in charts: the layers that only charts have, and what they are drawn on

import {CHANNELS, CONTRASTS, contrast, convert, deltaE, fit, inGamut, make} from './color.js'
import * as curves from './curves.js'
import {CHARTS, SceneError, parse} from './fields.js'
import {PALETTE, outside, show} from './geometry.js'
import {brief, lerp, memo, range, sum} from './util.js'

// How far interpolations go if they are extrapolated
export const BEYOND = [-0.5, 1.5]
// How many colors there are in a row
const SWEEP = 240
// Curves do without white, black, and gray, as those are used for text, and for what others are compared to
const isGray = c => c.slice(1, 3) === c.slice(3, 5) && c.slice(3, 5) === c.slice(5)
const CURVES = Object.fromEntries(Object.entries(PALETTE).map(([theme, all]) => [theme, all.filter(c => !isGray(c))]))

const hueOf = space => CHANNELS[space].findIndex(c => c.hue)
const underlined = plots => plots.some(p => p.strips?.some(s => s.outside?.some(Boolean)))

// ---- Positions along a line ----

export function spots(layer, low, high) {
  // Get the exact positions to mark
  const away = layer.at.find(t => t < low || t > high)
  if (away !== undefined) {
    throw new SceneError(`There is nothing at ${away}, 'at' can only have positions from ${low} to ${high}`)
  }
  return layer.at
}

export function along(low, high, count) {
  // Get positions to draw a path at, `count` being how many steps there are from 0 to 1, within reason
  const steps = Math.max(count, Math.ceil(count * Math.min(high - low, 10)))
  return range(0, steps + 1).map(i => lerp(low, high, i / steps))
}

// How much of a path a display can't show
export function describePath(away, scene) {
  const share = sum(away.map(Number)) / away.length
  return {
    text: share ?
      `${Math.ceil(share * 100)}% of the path is outside ${scene.display}` :
      `The whole path is inside ${scene.display}`
  }
}

// ---- Layers ----

export function plotChannels(colors, path, [low, high], places, scene) {
  // Plot every channel of the scene's space along an interpolation, `places` being the positions to mark, with a size
  const across = along(low, high, 200 * (colors.length - 1))
  const found = across.map(t => path.at(t))
  const lines = curves.channels(found, scene.space)
  const away = found.map(c => outside(c, scene))

  const marked = [
    ...places.map(([t, size]) => [t, null, size]),
    ...path.stops(low, high).map((t, i) => [t, colors[i], 11])
      .filter(([t]) => t !== null)
  ]
  const dots = marked.flatMap(([t, color, size]) => {
    // Hues can only be told apart from those that are a turn away by what is around them
    const i = Math.round((t - low) / (high - low) * (across.length - 1))
    const here = path.at(t)
    return curves.channels([found[i], here], scene.space).flatMap(([a, b], panel) => {
      const near = lines[panel][i]
      return [near, a, b].includes(null) ? [] : [{
        panel,
        x: t,
        y: near + b - a,
        color: show(color || here, scene),
        size
      }]
    })
  })
  return {
    curves: lines.map((y, panel) => ({panel, x: across, y, width: 2.5})),
    dots,
    strips: [{x: across, colors: found.map(c => show(c, scene)), outside: away}],
    report: [describePath(away, scene)]
  }
}

function getRow(layer) {
  // Get what tells rows of colors apart
  const {color, space, channel} = layer
  const found = CHANNELS[space].find(c => c.name === channel)
  if (!found) {
    const names = CHANNELS[space].map(c => c.name).join(', ')
    throw new SceneError(`${space} does not have a channel '${channel}', only: ${names}`)
  }
  return [color, space, channel, ...layer.range || [found.low, found.high]]
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Get a row of colors that only differ in one channel
const sweep = memo((text, space, channel, low, high) => {
  const {coords, alpha} = convert(parse(text), space)
  const at = CHANNELS[space].findIndex(c => c.name === channel)
  return range(0, SWEEP + 1).map(i => make(space, coords.with(at, lerp(low, high, i / SWEEP)), alpha))
}, 16)

// Map a row of colors, some methods taking a while
const mapRow = memo((row, gamut, method, options) => sweep(...row).map(c => fit(c, gamut, method, options)))

function matchRows(layer, scene) {
  // Get all layers that are shown like this one, all of which need to have the same thing across
  const shown = scene.layers.filter(l => l.type === layer.type && l.visible)
  if (!same(getRow(layer).slice(1), getRow(shown[0]).slice(1))) {
    throw new SceneError('Every row needs the same space, channel, and range as the first')
  }
  if (!layer.methods.length) {
    throw new SceneError('There needs to be at least one method')
  }
  return shown
}

function nameRows(scene) {
  // Name everything that rows are mapped with, layers by what is different about them
  const layers = scene.layers.map((layer, i) => [i, layer]).filter(([, l]) => l.type === 'gamut-sweep')
  const differ = ['gamut', 'color', 'options'].filter(n => layers.some(([, l]) => !same(l[n], layers[0][1][n])))
  const names = {}
  let count = 0
  for (const [i, layer] of layers) {
    const extra = layer.title && layers.length > 1 ?
      [layer.title] :
      differ.map(n => n === 'options' ? nameOptions(layer[n]) : layer[n])
    for (const method of layer.methods) {
      // Colors stay with a method when other layers are hidden
      names[`${i}|${method}`] = [count++, [method, ...extra].filter(Boolean).join(', ')]
    }
  }
  return names
}

const nameOptions = options =>
  Object.entries(options).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
    .join(', ')

export function plotGamutSweep(layer, scene) {
  // Plot what each method makes of a row of colors
  const shown = matchRows(layer, scene)
  const [first] = shown
  const row = getRow(layer)
  const names = nameRows(scene)
  const index = scene.layers.indexOf(layer)
  const {space} = scene
  const {gamut} = layer
  const [, , , low, high] = row
  const across = range(0, SWEEP + 1).map(i => lerp(low, high, i / SWEEP))
  const colors = sweep(...row)
  const count = CHANNELS[space].length
  const before = curves.channels(colors, space).slice(0, count)
  const hue = hueOf(space)
  const [lines, strips, report] = [[], [], []]

  // Nothing is gained from showing colors that a display has none of
  const away = colors.map(c => outside(c, scene))
  const isNew = !shown.slice(0, shown.indexOf(layer)).some(l => same(getRow(l), row))
  if (isNew && !away.every(Boolean)) {
    strips.push({
      // Bringing those in that are outside would make it look as if one of the methods was perfect
      x: across,
      colors: colors.map((c, i) => away[i] ? null : show(c, scene)),
      outside: away,
      label: 'original',
      series: -1
    })
  }
  if (isNew && !first.shift) {
    lines.push(...before.map((y, panel) => ({
      panel,
      x: across,
      y,
      series: -1,
      label: 'original',
      row: `${index}`,
      width: 2,
      dash: true
    })))
  }
  const share = colors.filter(c => !inGamut(c, gamut)).length / colors.length
  report.push({text: `${Math.round(share * 100)}% of the colors are outside ${gamut}`})
  for (const method of layer.methods) {
    const [series, label] = names[`${index}|${method}`]
    const mapped = mapRow(row, gamut, method, layer.options)
    const changed = curves.shifts(colors, mapped, space)
    const apart = colors.map((c, i) => deltaE(c, mapped[i], {method: first.difference}))
    let found = changed
    if (!first.shift) {
      found = curves.channels(mapped, space).slice(0, count)
      if (hue >= 0) {
        // Stay next to the original instead of jumping to the other end
        found[hue] = found[hue].map((v, i) => {
          const [a, b] = [before[hue][i], changed[hue][i]]
          return a === null || b === null ? v : a + b
        })
      }
    }
    lines.push(...[...found, apart].map((y, panel) => ({
      panel,
      x: across,
      y,
      series,
      label,
      row: `${index}|${method}`,
      width: 2.5
    })))
    strips.push({
      x: across,
      colors: mapped.map(c => show(c, scene)),
      outside: mapped.map(c => outside(c, scene)),
      label,
      series
    })
    const average = brief(sum(apart) / apart.length, 3)
    let text = `${method}: ΔE ${first.difference} ${average} on average, ${brief(Math.max(...apart), 3)} at most`
    if (hue >= 0) {
      text += `\n${space} hue shifts by up to ${brief(Math.max(0, ...changed[hue].map(Math.abs)), 3)}°`
    }
    report.push({text})
  }
  return {curves: lines, strips, report}
}

export function reaches(across, found, level) {
  // Get where values are at least as far from 0 as a level, from where to where
  const runs = []
  let last = null
  across.forEach((x, i) => {
    const over = Math.abs(found[i]) - level
    if (last && over >= 0 !== last[1] >= 0) {
      const edge = lerp(last[0], x, last[1] / (last[1] - over))
      if (over >= 0) {
        runs.push([edge, x])
      } else {
        runs.at(-1)[1] = edge
      }
    } else if (over >= 0) {
      if (!last) {
        runs.push([x, x])
      }
      runs.at(-1)[1] = x
    }
    last = [x, over]
  })
  return runs
}

function checkLevels(levels) {
  for (const [method, level] of Object.entries(levels)) {
    if (!CONTRASTS.includes(method)) {
      throw new SceneError(`There is no contrast '${method}', only: ${CONTRASTS.join(', ')}`)
    }
    if (!Number.isFinite(level) || level <= 0) {
      throw new SceneError(`The level of '${method}' should be a number that is more than 0, not ${JSON.stringify(level)}`)
    }
  }
}

function plotContrastStrips(layer, shown, colors, across, [series, name], scene) {
  // Show the colors. What layers have in common is only there once, and what is different says which curves are whose.
  const isFirst = shown[0] === layer
  const rows = shown.some(l => l.color !== shown[0].color)
  const grounds = !rows || shown.some(l => l.background !== shown[0].background)
  // Without anything to tell apart, there is no need for that
  const own = shown.length > 1 ? series : null
  const strips = []
  if (rows || isFirst) {
    const away = colors.map(c => outside(c, scene))
    strips.push({
      x: across,
      colors: colors.map((c, i) => away[i] ? null : show(c, scene)),
      outside: away,
      label: grounds ? 'text' : name,
      series: grounds ? null : own
    })
  }
  if (grounds || isFirst) {
    const color = show(parse(layer.background), scene)
    strips.push({
      x: [across[0], across.at(-1)],
      colors: [color, color],
      outside: null,
      label: grounds ? name : 'background',
      series: grounds ? own : null
    })
  }
  // What is shared comes first
  return grounds ? strips : strips.reverse()
}

export function plotContrast(layer, scene) {
  // Plot how much a row of colors stands out from a background, according to each method
  const shown = matchRows(layer, scene)
  const {levels, channel} = layer
  checkLevels(levels)
  const background = parse(layer.background)
  const row = getRow(layer)
  const [, , , low, high] = row
  const across = range(0, SWEEP + 1).map(i => lerp(low, high, i / SWEEP))
  const colors = sweep(...row)
  const [series, name] = nameContrasts(scene)[scene.layers.indexOf(layer)]
  const panels = panelMethods(shown)

  const [lines, guides, report] = [[], [], []]
  for (const method of new Set(layer.methods)) {
    const found = colors.map(c => contrast(c, background, method))
    const [least, most] = [Math.min(...found), Math.max(...found)]
    const panel = panels.indexOf(method)
    lines.push({panel, x: across, y: found, series, label: name, row: `${series}`, width: 2.5})
    let text = `${method}: ${brief(least, 3)} to ${brief(most, 3)}`
    if (Object.hasOwn(levels, method)) {
      const level = levels[method]
      // Light text on something dark is negative for some
      const sides = [...most > 0 ? [level] : [], ...least < 0 ? [-level] : []]
      guides.push(...sides.map(y => ({panel, points: [[low, y], [high, y]], series: -1})))
      const runs = reaches(across, found, level).map(ends => ends.map(v => brief(v, 3)).join(' to '))
        .join(', ')
      text += runs ? `\nAt least ${level} where ${channel} is ${runs}` : `\nNever as much as ${level}`
    }
    report.push({text})
  }
  return {
    curves: lines,
    strips: plotContrastStrips(layer, shown, colors, across, [series, name], scene),
    guides,
    report
  }
}

// ---- Charts ----

function nameContrasts(scene) {
  // Name contrasts by what is different about them
  const layers = scene.layers.map((layer, i) => [i, layer]).filter(([, l]) => l.type === 'contrast')
  const differ = ['color', 'background'].filter(n => layers.some(([, l]) => l[n] !== layers[0][1][n]))
  // Colors stay with a layer when others are hidden
  return Object.fromEntries(layers.map(([i, layer], n) => {
    const title = layers.length > 1 && layer.title
    return [i, [n, title || differ.map(d => layer[d]).join(' on ') || 'background']]
  }))
}

// Every method that has a panel, in order
const panelMethods = layers => [...new Set(layers.flatMap(l => l.methods))]

function tellApart(scene) {
  // Name interpolations by what is different about them
  const layers = scene.layers.map((layer, i) => [i, layer]).filter(([, l]) => l.type === 'interpolate')
  if (layers.length < 2) {
    return Object.fromEntries(layers.map(([i]) => [i, [null, '']]))
  }
  const words = {
    colors: l => l.colors.join(', '),
    options: l => nameOptions(l.options),
    easing: l => l.easing.trim() || 'linear',
    extrapolate: l => l.extrapolate ? 'extrapolated' : 'not extrapolated',
    range: l => l.extrapolate ? (l.range || BEYOND).join(' to ') : '',
    hue: l => `${l.hue} hue`,
    space: l => l.space
  }
  const differ = ['space', 'hue', 'colors', 'easing', 'extrapolate', 'range', 'options']
    .filter(name => layers.some(([, l]) => !same(l[name], layers[0][1][name])))
  // Colors stay with a layer when others are hidden
  return Object.fromEntries(layers.map(([i, layer], n) => {
    const label = differ.map(name => words[name](layer)).filter(Boolean)
      .join(', ')
    return [i, [n, layer.title || label || `interpolation ${n + 1}`]]
  }))
}

function overlap(a, b) {
  // Check if curves are the same
  return a.length === b.length && a.every((x, i) => {
    const y = b[i]
    return x === null || y === null ? x === y : Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x), Math.abs(y))
  })
}

function describeRow(drawn, plots, words, scene) {
  // Describe the row of colors that charts have across, `words` being what is done with it
  if (!drawn.length) {
    return {
      name: '',
      x: {name: '', unit: '', range: [0, 1]},
      panels: [{name: '', turn: null, least: 1, range: null}]
    }
  }
  const [first] = drawn
  const {space, channel} = first
  const [, , , low, high] = getRow(first)
  let name = `${channel} of ${space}`
  if (drawn.every(l => l.color === first.color)) {
    const {coords} = convert(parse(first.color), space)
    const parts = CHANNELS[space].map((c, i) => {
      return c.name === channel ? channel : coords[i] === null ? 'none' : brief(coords[i], 4)
    })
    name = `${space}(${parts.join(' ')})`
  }
  name += words
  if (underlined(plots)) {
    name += ` · underlined colors are outside ${scene.display}`
  }
  return {
    name,
    x: {
      name: `${channel} (${space})`,
      unit: '',
      range: [low, high],
      turn: CHANNELS[space].find(c => c.name === channel).hue ? 360 : null
    },
    beside: true
  }
}

function describeSweep(plots, scene) {
  // Describe the axes of a gamut mapping chart
  const drawn = scene.layers.filter((l, i) => l.type === 'gamut-sweep' && plots[i].curves)
  const [first] = drawn
  const alone = new Set(drawn.map(l => l.gamut)).size === 1
  const result = describeRow(drawn, plots, alone ? ` mapped into ${first.gamut}` : '', scene)
  if (!first) {
    return result
  }
  const {shift} = first
  const [low, high] = result.x.range
  const panels = CHANNELS[scene.space].map(c => ({
    name: shift ? `${c.name} shift` : c.name,
    turn: c.hue ? c.high : null,
    least: (c.high - c.low) * (shift ? 0.01 : 0.05),
    range: null,
    zero: shift
  }))
  panels.push({name: `ΔE ${first.difference}`, turn: null, least: 0.01, range: null, zero: true})
  return {
    ...result,
    panels,
    guides: panels.flatMap(
      ({zero}, panel) => zero ? [{panel, points: [[low, 0], [high, 0]], series: -1, width: 1}] : []
    )
  }
}

export function tame(found) {
  // Get a range that leaves out where values go through the roof, or nothing if they don't
  const sizes = found.map(Math.abs).sort((a, b) => a - b)
  const usual = sizes[Math.floor(sizes.length * 3 / 4)]
  if (!usual || sizes.at(-1) <= 5 * usual) {
    return null
  }
  // Some divide by the luminance of the darker color, and there would be nothing else to see
  const top = 3 * usual
  return [Math.max(Math.min(0, ...found), -top) * 1.08, Math.min(Math.max(0, ...found), top) * 1.08]
}

function describeContrast(plots, scene) {
  // Describe the axes of a contrast chart
  const drawn = scene.layers.filter((l, i) => l.type === 'contrast' && plots[i].curves)
  const alone = new Set(drawn.map(l => l.background)).size === 1
  const result = describeRow(drawn, plots, alone ? ` on ${drawn[0].background}` : '', scene)
  if (!drawn.length) {
    return result
  }
  const lines = plots.flatMap(p => p.curves || [])
  // Panels go by all that are visible, even if something is wrong with one of them
  const methods = panelMethods(scene.layers.filter(l => l.type === 'contrast' && l.visible))
  return {
    ...result,
    panels: methods.map((method, i) => {
      const levels = drawn.filter(l => l.methods.includes(method) && Object.hasOwn(l.levels, method))
        .map(l => l.levels[method])
      return {
        name: method,
        note: levels.length ? `dashed: ${[...new Set(levels)].sort((a, b) => a - b).join(', ')}` : '',
        turn: null,
        least: 0.01,
        range: tame(lines.filter(c => c.panel === i).flatMap(c => c.y)),
        zero: true
      }
    })
  }
}

function describeChannels(plots, scene) {
  // Describe the axes of a channel chart
  const lines = plots.flatMap(p => p.curves || [])
  const panels = [
    ...CHANNELS[scene.space].map(c => ({
      // Whatever changes less than this is flat
      name: c.name,
      turn: c.hue ? c.high : null,
      least: (c.high - c.low) * 0.05,
      range: null
    })),
    {name: 'alpha', turn: null, least: 0.05, range: null}
  ]
  if (lines.filter(c => c.panel === panels.length - 1).every(c => c.y.every(v => v === 1))) {
    panels.pop()
  }
  const ends = lines.length ? lines.flatMap(c => [c.x[0], c.x.at(-1)]) : [0, 1]
  return {
    name: scene.space + (underlined(plots) ? ` · underlined colors are outside ${scene.display}` : ''),
    x: {name: 'position', unit: '', range: [Math.min(...ends), Math.max(...ends)]},
    panels
  }
}

export function graph(plots, scene) {
  // Put together everything that is in a chart
  const describe = {mapping: describeSweep, contrast: describeContrast}[scene.view]
  const names = describe ? {} : tellApart(scene)
  const result = {
    curves: [],
    dots: [],
    guides: [],
    strips: [],
    keys: [],
    equal: false,
    empty: `Add a layer: ${CHARTS[scene.view]}`,
    // What a `series` is the position in
    palette: CURVES[scene.theme].map(c => show(parse(c), scene)),
    ...(describe || describeChannels)(plots, scene)
  }
  const last = result.panels.length

  plots.forEach((p, i) => {
    const [series, label] = names[i] || [null, '']
    const {curves: lines = [], dots = [], guides = [], strips = []} = p
    for (const c of lines.filter(({panel}) => panel < last)) {
      result.curves.push({
        color: null,
        series,
        label,
        dash: false,
        casing: p.casing,
        row: `${i}`,
        ...c,
        width: c.width * p.thickness
      })
    }
    result.dots.push(...dots.filter(d => d.panel < last).map(d => ({series, ...d})))
    result.guides.push(...guides.map(g => ({series, width: 2 * p.thickness, ...g})))
    result.strips.push(...strips.map(s => ({series, label, ...s})))
    delete p.curves
    delete p.dots
    delete p.guides
    delete p.strips
  })

  // Paths often share some of their channels, and all but the last would be hidden
  result.curves.forEach((c, i) => {
    if (!c.turns) {
      const twins = result.curves.slice(i).filter(o => o.panel === c.panel && overlap(c.y, o.y))
      twins.forEach((o, n) => { o.turns = [n, twins.length] })
    }
  })
  return result
}
