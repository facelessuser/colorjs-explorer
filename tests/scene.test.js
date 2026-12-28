// Test scenes, and what is plotted for them

import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {after, test} from 'node:test'
import {read, values} from '../src/color.js'
import {CHOICES, LAYERS, SCENE, SPACELESS, SceneError} from '../src/fields.js'
import {lattice, reach, sampleMapped} from '../src/geometry.js'
import {info, normalize, pick, plot, setDefaults, trim} from '../src/scene.js'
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
    ['cannot be cut along', {cut: {channel: 'a'}}],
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
