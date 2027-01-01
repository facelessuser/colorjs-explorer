// Test scenes, and what is plotted for them

import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {after, test} from 'node:test'
import {reaches, tame} from '../src/charts.js'
import {CONTRASTS, contrast, read, values} from '../src/color.js'
import {CHOICES, DETAIL, LAYERS, SCENE, SPACELESS, SceneError} from '../src/fields.js'
import {lattice, reach, sample, sampleMapped} from '../src/geometry.js'
import {info, normalize, pick, plot, setDefaults, takesText, trim} from '../src/scene.js'
import {find} from '../src/server.js'
import {close, draw} from './util.js'

const before = {...SCENE}
after(() => Object.assign(SCENE, before))

test('examples can be drawn, and only contain what is needed', async () => {
  const paths = await find(fileURLToPath(new URL('../examples', import.meta.url)))
  assert(paths.length > 10)
  for (const path of paths) {
    const scene = JSON.parse(await readFile(path, 'utf-8'))
    draw(scene.layers, scene)
    assert.deepEqual(trim(normalize(scene), scene), scene, path)
  }
})

test('completing a scene twice changes nothing', () => {
  const scene = normalize({view: '2d', layers: Object.keys(LAYERS).map(type => ({type}))})
  assert.deepEqual(normalize(scene), scene)
  assert.notEqual(scene.cut.channel, '')
  const {starter} = info()
  assert.deepEqual(normalize(starter), starter)
})

test('what makes no sense is refused', () => {
  for (const [text, scene] of [
    ['should be an object', []],
    ["does not have 'nope'", {nope: 1}],
    ["does not have 'filter'", {filter: {name: 'deutan'}}],
    ["'space' cannot be 'nope'", {space: 'nope'}],
    ["'scale' should be", {scale: true}],
    ["'size' should be", {size: [0, 10]}],
    ['not a recognized color', {background: 'nope'}],
    ['not a recognized color', {camera: {focus: 'nope'}}],
    ["'offset' should be three numbers", {camera: {offset: [0, 1]}}],
    ["'offset' should be a list of numbers", {camera: {offset: ['a', 0, 0]}}],
    ['cannot be cut along', {cut: {channel: 'a'}}],
    ["'range' should be null, or a list", {cut: {channel: 'l', range: [0.5, 0.5]}}],
    ['from the lowest to the highest value of l', {cut: {channel: 'l', range: [0.5, 0.2]}}],
    ["'layers' should be a list", {layers: {}}],
    ["Layer 1: 'type' cannot be", {layers: [{type: 'nope'}]}],
    ["Layer 1: 'type' cannot be", {layers: [{type: 'constructor'}]}],
    ["Layer 2 (gamut): 'gamut' cannot be", {layers: [{type: 'gamut'}, {type: 'gamut', gamut: ''}]}],
    ["'methods' should be a list", {layers: [{type: 'gamut-map', methods: 'clip'}]}],
    ["does not have an option 'adaptive'", {'fit-options': {adaptive: 1}}]
  ]) {
    assert.throws(() => normalize(scene), e => e instanceof SceneError && e.message.includes(text), text)
  }
})

test('only what was changed is added when saving', () => {
  const base = {layers: [{type: 'gamut'}]}
  const changed = normalize(base)
  changed.space = 'oklab'
  changed.cut.flip = true
  changed.layers[0].gamut = 'rec2020'
  assert.deepEqual(
    trim(changed, base), {space: 'oklab', cut: {flip: true}, layers: [{type: 'gamut', gamut: 'rec2020'}]}
  )
})

test('defaults can be changed', () => {
  setDefaults({theme: 'light'})
  assert.equal(normalize({}).theme, 'light')
  assert.equal(normalize({theme: 'dark'}).theme, 'dark')
  assert.throws(() => setDefaults({theme: 'nope'}), SceneError)
})

test('every layer in every space and view', () => {
  for (const view of CHOICES.views) {
    const layers = Object.keys(LAYERS).filter(type => LAYERS[type].views.includes(view))
      .map(type => ({type}))
    for (const space of SPACELESS.includes(view) ? ['oklch'] : CHOICES.spaces) {
      const result = plot(normalize({view, space, layers}))
      result.plots.forEach(({error}, i) => assert.equal(error, undefined, `${layers[i].type}, ${view}, ${space}`))
      assert(!JSON.stringify(result.plots).includes('Infinity'))
    }
  }
})

test('a layer that fails says so, without taking others with it', () => {
  const {plots} = plot(normalize({layers: [{type: 'colors', colors: ['nope']}, {type: 'colors'}]}))
  assert(plots[0].error.includes('not a recognized color'))
  assert.equal(plots[1].marks.length, 3)
  const [{error}] = plot(normalize({layers: [{type: 'gamut-map', options: {nope: 1}}]})).plots
  assert(error.includes("'nope'"))
})

test('cuts go through a color', () => {
  close([reach('l', 'red', 'oklch'), reach('h', 'red', 'oklch')], [0.628, 29.23], 0.01)
})

test('contours are as far away as they say', () => {
  // Color.js measures this one with D50, in which it is a circle
  const scene = {view: '2d', space: 'lab', cut: {channel: 'l'}}
  const [{lines}] = draw([{type: 'delta-e', method: '76', distances: [10]}], scene).plots
  const [, a, b] = values(read('#5080c0'), 'lab')
  lines[0].points.forEach(([x, y]) => close([Math.hypot(x - a, y - b)], [10], 0.05))
})

test('everything on a slice is mapped', () => {
  const scene = normalize({view: '2d', space: 'oklch', cut: {channel: 'h', at: 150}, detail: 'draft', layers: [{type: 'mapped'}]})
  const options = lattice(scene.layers[0], scene)
  const [places, colors] = sampleMapped(options, 0, 4)
  assert.equal(places.length / 2, colors.length / 3)
  assert(colors.every(v => v >= 0 && v <= 1))
  // The window has to know how the space is arranged
  assert.equal(options.lay.kind, 'polar')
})

test('ranges of a slice are only stretched if asked to', () => {
  const plane = {x: [0.1, 0.2], y: [0, 0.3]}
  const ranges = (space, more) => {
    const scene = normalize({view: '2d', space, cut: {channel: 'l', at: 0.7}, plane: {...plane, ...more}, layers: [{type: 'mapped'}]})
    const {x, y} = lattice(scene.layers[0], scene)
    return [x, y]
  }
  // If both axes have the same scale there is more to see
  assert(ranges('oklab')[0][0] < 0)
  assert.deepEqual(ranges('oklab', {stretch: true}), [plane.x, plane.y])
  // What is left of a color wheel never is
  assert.deepEqual(ranges('oklch', {stretch: true}), ranges('oklch'))
})

test('colors can be picked in every space, even if they are far out of range', () => {
  for (const to of CHOICES.spaces) {
    for (const text of ['orange', 'black', 'white', 'color(srgb 3 -1 0)']) {
      const found = pick({text, to, scene: {}})
      assert.deepEqual(found.tracks.map(t => t.length), [25, 25, 25])
      const {space, coords, alpha} = found
      assert.equal(pick({space, coords, alpha, scene: {}}).space, to)
    }
  }
})

const contrasts = (...layers) => {
  // Draw a contrast chart
  const {plots, chart} = draw(layers.map(l => ({type: 'contrast', ...l})), {view: 'contrast'})
  return {chart, reports: plots.map(p => p.report.map(r => r.text))}
}

test('contrasts are those of Color.js, the row being the text', () => {
  assert(CONTRASTS.includes('WCAG21') && CONTRASTS.includes('APCA'))
  const {chart} = contrasts({color: 'oklch(50% 0.1 30)', background: 'navy'})
  assert.deepEqual(chart.panels.map(p => p.name), CONTRASTS)
  for (const {panel, x, y} of chart.curves) {
    for (const i of [0, 60, 120, 180, 240]) {
      const text = read(`oklch(${x[i]} 0.1 30)`)
      close([y[i]], [contrast(text, read('navy'), CONTRASTS[panel])], 1e-6, CONTRASTS[panel])
    }
  }
  // Dark text on something light is positive, and light text on something dark is negative
  close([contrast(read('black'), read('white'), 'APCA'), contrast(read('white'), read('black'), 'APCA')], [106.04, -107.88], 0.01)
})

test('contrast says where a level is reached', () => {
  const layer = {background: 'white', methods: ['WCAG21'], levels: {WCAG21: 4.5, APCA: 60}}
  const {chart, reports} = contrasts(layer)
  const edge = Number(reports[0][0].split(' to ').at(-1))
  close([contrast(read(`oklch(${edge} 0 0)`), read('white'), 'WCAG21')], [4.5], 0.05)
  // Only what is there has a line
  assert.deepEqual(chart.guides.map(g => g.points), [[[0, 4.5], [1, 4.5]]])
  assert.deepEqual(chart.panels.map(p => p.note), ['dashed: 4.5'])
  assert(contrasts({...layer, background: '#777', levels: {WCAG21: 7}}).reports[0][0].includes('Never as much as 7'))

  // On both sides of 0 if there is something on both
  const {guides} = contrasts({background: '#777', methods: ['APCA'], levels: {APCA: 30}}).chart
  assert.deepEqual(guides.map(g => g.points[0][1]), [30, -30])
  assert.deepEqual(reaches([0, 1, 2, 3, 4], [4, 2, 0, -2, -4], 3), [[0, 0.5], [3.5, 4]])
  assert.deepEqual(reaches([0, 1], [1, 1], 3), [])
})

test('contrast that goes through the roof leaves room for the rest', () => {
  const [{range}] = contrasts({methods: ['Weber']}).chart.panels
  assert(range[1] < 1000)
  assert.equal(contrasts({methods: ['WCAG21']}).chart.panels[0].range, null)
  assert.equal(tame([]), null)
})

test('contrasts are named by what is different, and the rest is only there once', () => {
  for (const [layers, expected, keyed] of [
    [[{}], ['text', 'background'], []],
    [[{background: 'white'}, {background: 'black'}], ['text', 'white', 'black'], ['white', 'black']],
    [[{color: 'red'}, {color: 'blue'}], ['background', 'red', 'blue'], ['red', 'blue']],
    [
      [{color: 'red', background: 'white'}, {color: 'blue', background: 'black'}],
      ['text', 'red on white', 'text', 'blue on black'],
      ['red on white', 'blue on black']
    ]
  ]) {
    const {strips} = contrasts(...layers).chart
    assert.deepEqual(strips.map(s => s.label), expected)
    // Only those that say which curves are theirs look like one
    assert.deepEqual(strips.filter(s => s.series !== null).map(s => s.label), keyed)
  }
  // Methods that layers share are in the same panel
  const {chart} = contrasts({methods: ['WCAG21']}, {methods: ['Lstar', 'WCAG21'], background: 'white'})
  assert.deepEqual(chart.panels.map(p => p.name), ['WCAG21', 'Lstar'])
  assert.deepEqual(chart.curves.map(c => c.panel), [0, 1, 0])
})

test('legends use the title of a layer, and what it is, or what is different, without one', () => {
  const regions = draw([
    {type: 'gamut', gamut: 'rec2020', title: 'TV', peak: 1000},
    {type: 'gamut', title: 'Old', lightness: [50, 70]},
    {type: 'gamut'}
  ], {view: 'cie'}).plots.flatMap(p => p.regions.map(r => r.label))
  assert.deepEqual(regions, ['TV', 'Old L*=50', 'Old L*=70', 'srgb'])
  const keys = draw([{type: 'delta-e', title: 'Strict'}, {type: 'delta-e', method: '76'}], {view: '2d'})
    .plots.flatMap(p => p.keys.map(k => k.label))
  assert.deepEqual(keys, ['Strict', 'ΔE 76'])

  // These have nothing to tell apart if there is only one
  for (const [view, expected, type, ...own] of [
    ['channels', ['Mine', 'oklab'], 'interpolate', {space: 'srgb'}, {space: 'oklab'}],
    ['contrast', ['text', 'Mine', 'black'], 'contrast', {background: 'white'}, {background: 'black'}],
    [
      'mapping',
      ['original', 'clip, Mine', 'clip, p3'],
      'gamut-sweep',
      {methods: ['clip'], gamut: 'srgb'},
      {methods: ['clip'], gamut: 'p3'}
    ]
  ]) {
    const layers = own.map((o, i) => ({type, ...o, title: i ? '' : 'Mine'}))
    const labels = given => draw(given, {view}).chart.strips.map(s => s.label)
    assert.deepEqual(labels(layers), expected, view)
    assert(!labels([layers[0]]).some(l => l.includes('Mine')), view)
  }
})

test('a title can only be text', () => {
  const scene = normalize({layers: [{type: 'gamut'}]})
  assert(takesText(['layers', '0'], scene.layers[0], 'title'))
  assert(!takesText(['layers', '0'], scene.layers[0], 'visible'))
})

test('contrasts that make no sense are refused', () => {
  const failed = (...layers) =>
    plot(normalize({view: 'contrast', layers: layers.map(l => ({type: 'contrast', ...l}))})).plots.at(-1).error
  for (const [text, ...layers] of [
    ['at least one method', {methods: []}],
    ["no contrast 'nope'", {levels: {nope: 1}}],
    ['more than 0', {levels: {WCAG21: 0}}],
    ['more than 0', {levels: {WCAG21: 'AA'}}],
    ["does not have a channel 'nope'", {channel: 'nope'}],
    ['Every row needs the same', {}, {channel: 'c'}]
  ]) {
    assert(failed(...layers)?.includes(text), text)
  }
})

test('a brighter gamut has more colors that are just as bright', () => {
  const outline = layer =>
    plot(normalize({view: 'cie', layers: [{type: 'gamut', gamut: 'rec2020', ...layer}]})).plots[0]
  const shape = layer => ({...outline(layer).regions[0], label: ''})
  const rounded = value => JSON.stringify(value, (_, v) => typeof v === 'number' ? Number(v.toFixed(5)) : v)
  // Four times the light at four times the peak is the same
  assert.equal(rounded(shape({peak: 812, luminance: [0.8]})), rounded(shape({luminance: [0.2]})))
  const [, bright] = values(read('color(--lab-d65 120 0 0)'), 'xyz-d65')
  assert.equal(rounded(shape({peak: 812, lightness: [120]})), rounded(shape({luminance: [bright / 4]})))
  // Without either, it is only about chromaticity
  assert.deepEqual(shape({peak: 1000}), shape({}))
  assert.equal(outline({peak: 1000}).regions[0].label, 'rec2020 1000 cd/m²')
  // There is nothing past the peak, and nothing that has none
  assert(outline({peak: 812, luminance: [4]}).error.includes('between 0 and 4,'))
  assert(outline({peak: 812, lightness: [180]}).error.includes('Lightness should be between 0 and'))
  assert(outline({peak: 0}).error.includes('more than 0'))
  for (const [type, view] of [['slice', '3d'], ['volume', '3d'], ['area', '2d']]) {
    const [bad, good] = [0, 1000].map(peak => plot(normalize({view, space: 'oklch', layers: [{type, peak}]})).plots[0])
    assert(bad.error.includes('more than 0'), type)
    assert(!good.error, type)
  }
})

test('slices can go without a border', () => {
  const [on, off] = [{}, {border: false}].map(v => normalize({layers: [{type: 'slice', ...v}]}).layers[0].border)
  assert.deepEqual([on, off], [true, false])
})

test('volumes know what they are between', () => {
  const get = (space, options) => plot(normalize({space, layers: [{type: 'volume', ...options}]})).plots[0]
  assert.deepEqual(get('oklch', {}).slice, {channel: 'l', at: null, range: null, flip: false})
  assert.deepEqual(get('oklch', {at: 0.3, flip: true}).slice, {channel: 'l', at: 0.3, range: null, flip: true})
  assert(Math.abs(get('oklch', {through: 'blue'}).slice.at - 0.452) < 1e-3)
  assert.deepEqual(normalize({cut: {channel: 'h', range: [330, 90]}}).cut.range, [330, 90])
  assert.equal(normalize({}).cut.all, false)
  assert.deepEqual(get('oklch', {range: [0.2, 0.5]}).slice.range, [0.2, 0.5])
  // Only hues go around
  assert.deepEqual(get('oklch', {channel: 'h', range: [330, 90]}).slice.range, [330, 90])
  assert.deepEqual(get('oklab', {channel: 'hue', range: [330, 90]}).slice.range, [330, 90])
  assert(get('oklch', {range: [0.5, 0.2]}).error.includes('from the lowest to the highest value of l'))
  for (const range of [[0.5, 0.5], [0.5], ['a', 1], 0.5]) {
    assert.throws(() => get('oklch', {range}), /'range' should be null, or a list/)
  }
  assert.throws(() => get('oklch', {channel: 'x'}), /Layer 1 \(volume\): oklch cannot be cut along 'x'/)
})

test('chroma can be cut, but only laid flat if it is a channel', () => {
  for (const view of ['3d', '2d']) {
    assert.equal(normalize({view, space: 'oklch', cut: {channel: 'c'}}).cut.channel, 'c')
  }
  const scene = {space: 'oklab', cut: {channel: 'chroma'}}
  assert.equal(normalize(scene).cut.channel, 'chroma')
  assert.throws(() => normalize({view: '2d', ...scene}), /cannot be cut along/)
  assert.throws(() => normalize({...scene, space: 'srgb'}), /cannot be cut along/)
  close([reach('c', 'red', 'oklch'), reach('chroma', 'red', 'oklab')], [0.2577, 0.2577], 1e-3)
})

test('areas know what they can be limited by', () => {
  const problem = (space, ranges) =>
    plot(normalize({view: '2d', space, layers: [{type: 'area', ranges}]})).plots[0].error
  for (const [space, ranges] of [
    ['oklch', {}],
    ['oklch', {l: [0.2, 0.5], c: [0, 0.1], h: [330, 90]}],
    ['oklch', {c: null}],
    ['oklab', {chroma: [0.1, 0.2], a: [-0.1, 0.1]}],
    ['srgb', {r: [0, 0.5]}]
  ]) {
    assert.equal(problem(space, ranges), undefined, `${space} ${JSON.stringify(ranges)}`)
  }
  for (const [space, ranges, text] of [
    ['oklch', {x: [0, 1]}, "cannot have 'x', only: h, c, l"],
    ['oklch', {chroma: [0, 1]}, "cannot have 'chroma'"],
    ['oklch', {l: [0.5, 0.2]}, 'The range of l should go from the lowest to the highest value'],
    ['oklab', {chroma: [0.5, 0.2]}, 'The range of chroma should go from the lowest'],
    ['oklch', {l: [0.5]}, 'The range of l should be null, or a list'],
    ['oklch', {l: 0.5}, 'The range of l should be null, or a list']
  ]) {
    assert(problem(space, ranges)?.includes(text), `${space} ${JSON.stringify(ranges)}: ${problem(space, ranges)}`)
  }
})

test('the fold next to blue is found in all rows, or a slice through it has a spike in some', () => {
  const blue = values(read('blue'), 'oklch')[2]
  const [hues, radii, lights] = DETAIL.normal
  const options = {space: 'oklch', display: 'srgb', fit: 'clip', 'fit-options': {}, detail: 'normal', full: false}
  const start = hues * 2 / 3
  for (const gamut of ['srgb', 'srgb-linear']) {
    const [positions] = sample({...options, gamut}, start - 1, start + 1)
    for (let l = 1; l < lights / 2; l++) {
      const [beside, at] = [0, 1].map(n => {
        const i = ((n * (radii + 1) + radii) * (lights + 1) + l) * 3
        return (Math.atan2(positions[i + 1], positions[i]) / Math.PI * 180 + 360) % 360
      })
      assert(Math.abs(at - blue) < 1e-3, `${gamut} ${l}: ${at}`)
      // Hues go up at first on the way to cyan
      assert(beside > blue + 0.02, `${gamut} ${l}: ${beside}`)
    }
  }
})

test("solids don't end in a tip if colors are just as saturated all the way to black and white", () => {
  const [hues, radii, lights] = DETAIL.draft
  const options = {display: 'srgb', fit: 'clip', 'fit-options': {}, detail: 'draft', full: false}
  const spaces = {'hsl': [100, 0, 1], 'hsluv': [100, 0, 1], 'okhsl': [1, 0, 1], 'hsv': [100, 0], 'oklch-srgb': [1, 1]}
  for (const [space, [high, ...ends]] of Object.entries(spaces)) {
    for (const gamut of ['srgb', 'srgb-linear']) {
      const [positions] = sample({...options, space, gamut}, 0, hues)
      for (const end of ends) {
        for (let h = 0; h < hues; h++) {
          const i = ((h * (radii + 1) + radii) * (lights + 1) + end * lights) * 3
          const reached = Math.hypot(positions[i], positions[i + 1]) / high
          assert(Math.abs(positions[i + 2] / high - end) < 0.002, `${space} ${gamut} ${end}: not at the end`)
          // Color.js is less exact this close to white, but a tip would be 0
          assert(reached > 0.75 && reached < 1.01, `${space} ${gamut} ${end}: ${reached}`)
        }
      }
    }
  }
  // Everywhere else, that is where they do end
  const [positions] = sample({...options, space: 'oklch', gamut: 'srgb'}, 0, 1)
  const top = (radii * (lights + 1) + lights) * 3
  assert(Math.hypot(positions[top], positions[top + 1]) < 0.001)
})

test('solids go down to black, or the darkest slice, which is at 0.002, would be cut open', () => {
  const [hues, , lights] = DETAIL.draft
  const options = {space: 'oklch', display: 'srgb', fit: 'clip', 'fit-options': {}, detail: 'draft', full: false}
  for (const gamut of ['srgb', 'srgb-linear', 'rec2020', 'prophoto']) {
    const [positions] = sample({...options, gamut}, 0, hues)
    const lowest = positions.filter((v, i) => i % (3 * (lights + 1)) === 2 && !Number.isNaN(v))
    assert.ok(lowest.length && Math.max(...lowest) < 0.001, gamut)
  }
  // None of them may be taken for gray, as others next to them are not
  const [positions] = sample({...options, detail: 'normal', gamut: 'srgb'}, 0, DETAIL.normal[0])
  const [count, across, up] = DETAIL.normal
  for (let h = 0; h < count; h++) {
    const i = (h * (across + 1) + across) * (up + 1) * 3
    assert.ok(Math.hypot(positions[i], positions[i + 1]) > 0, `hue ${h}`)
  }
})

test('only what is infinite is missing, no matter how large anything else is', () => {
  const options = {
    space: 'xyz-abs-d65',
    gamut: 'srgb',
    display: 'srgb',
    fit: 'clip',
    'fit-options': {},
    detail: 'draft',
    full: true
  }
  // This is brighter than anything, but still only light
  const [positions] = sample({...options, peak: 1e7}, 0, 1)
  assert(positions.every(Number.isFinite))
  assert(positions.reduce((a, b) => Math.max(a, b)) > 5e6)
  assert(sample({...options, peak: Infinity}, 0, 1)[0].some(Number.isNaN))
  assert(!sample({...options, peak: Infinity}, 0, 1)[0].some(v => Math.abs(v) === Infinity))
})
