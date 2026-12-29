// Use the window like someone would, by working its controls. `window.test.js` adds this to the page.

import {contrast, rim} from '/common.js'
import {Renderer} from '/renderer.js'

const $ = id => document.getElementById(id)
// The window waits for things to calm down before it does some of what it does. That takes up most of the time here.
const {setTimeout: later} = window
window.setTimeout = (action, ms = 0) => later(action, ms > 100 ? ms / 5 : ms)
const wait = ms => new Promise(done => { later(done, ms) })

// How many answers it is waiting for
let waiting = 0
const {fetch: request} = window
window.fetch = async (...args) => {
  waiting++
  try {
    const response = await request(...args)
    // An answer only counts as such once all of it is there
    const body = await response.arrayBuffer()
    return new Response(body, response)
  } finally {
    // Whoever asked gets to use it first
    later(() => { waiting-- }, 0)
  }
}
const post = (path, body) => fetch(path, {
  method: 'POST',
  headers: {'X-Explorer': '1'},
  body: JSON.stringify(body)
})

// Answer the question for a name
const asking = () => $('dialog').open && !$('dialog').matches('.leaving')
const fill = name => {
  $('dialog-name').value = name
  $('dialog-name').dispatchEvent(new Event('input', {bubbles: true}))
}
const agree = () => $('dialog-submit').click()
// Whether to agree to lose changes right away
let careless = false
const sure = () => asking() && $('dialog-name').hidden
new MutationObserver(() => {
  if (careless && sure()) {
    agree()
  }
}).observe($('dialog'), {attributes: true})
async function saveAs(name) {
  // Get what it suggested
  await until(() => !$('dialog').open, 'nothing else is asked')
  $('save-as').click()
  await until(asking, 'it asks for a name')
  const {value} = $('dialog-name')
  fill(name)
  agree()
  return value
}
async function saveOver(name) {
  // The same, no matter whether there is one already
  const value = await saveAs(name)
  await until(() => !asking() || $('dialog-problem').textContent, 'it is saved, or already there')
  if (asking()) {
    agree()
  }
  // Until then, nothing else can be used
  await until(() => !$('dialog').open, 'it is gone')
  return value
}

// The window keeps what it draws with to itself
const found = []
const drawn = () => found[0]
const {draw} = Renderer.prototype
Renderer.prototype.draw = function(...args) {
  found[0] = this
  return draw.apply(this, args)
}

const problems = []
window.addEventListener('error', e => problems.push(e.message))
window.addEventListener('unhandledrejection', e => problems.push(String(e.reason)))

function check(value, text) {
  if (!value) {
    throw new Error(text)
  }
}

function same(value, expected, text) {
  const [a, b] = [value, expected].map(v => JSON.stringify(v))
  check(a === b, `${text}: ${a} should be ${b}`)
}

const near = (a, b, text, off = 1e-6) => check(Math.abs(a - b) <= off, `${text}: ${a} should be ${b}`)

// How many seconds something can take, as not every machine is as fast
const LIMIT = Number(new URLSearchParams(location.search).get('limit'))

async function until(test, text) {
  const end = performance.now() + LIMIT * 1000
  while (performance.now() < end) {
    if (test()) {
      return
    }
    await wait(20)
  }
  throw new Error(`Waited too long until ${text}. ${$('status').textContent}`)
}

// The scene, as everyone gets to see it
const state = () => JSON.parse($('json').value)

let count = 0

async function show(scene) {
  // Start over with another scene
  const title = `test ${++count}`
  $('json').value = JSON.stringify({detail: 'draft', layers: [{type: 'gamut'}], ...scene, title})
  $('apply').click()
  await until(() => drawn()?.scene.title === title && state().title === title, 'the scene is shown')
  await settle()
}

const frames = () => new Promise(done => { requestAnimationFrame(() => requestAnimationFrame(done)) })

async function settle() {
  // Wait for everything that was asked for, and for a while in which nothing else is
  let since = performance.now()
  let last = null
  await until(() => {
    const now = JSON.stringify([drawn().scene, $('json').value, $('status').textContent])
    const busy = waiting || $('status').textContent === 'Working…' || $('status').matches('.fading')
    if (busy || drawn().moving || (drawn().is2D && !drawn().stage.frame) || now !== last) {
      since = performance.now()
    }
    last = now
    return performance.now() - since > 90
  }, 'nothing changes')
  // Including what is only drawn with the next frame
  await frames()
  same($('status').textContent, '', 'status')
}

function control(name, within = 'panel') {
  const label = [...$(within).querySelectorAll('label')].find(l => l.htmlFor && l.textContent === name)
  check(label, `There is no ${name}`)
  return $(label.htmlFor)
}

const has = (name, within = 'panel') => [...$(within).querySelectorAll('label')].some(l => l.textContent === name)

function set(box, value) {
  // Change a control, telling about it like a browser does
  if (box.type === 'checkbox') {
    if (box.checked !== value) {
      box.click()
    }
    return
  }
  box.value = value
  same(box.value, String(value), 'control')
  box.dispatchEvent(new Event('input', {bubbles: true}))
  box.dispatchEvent(new Event('change', {bubbles: true}))
}

function point(type, x, y) {
  const canvas = $('scene')
  const {left, top, width, height} = canvas.getBoundingClientRect()
  canvas.dispatchEvent(new PointerEvent(type, {
    clientX: left + width / 2 + x,
    clientY: top + height / 2 + y,
    pointerId: 1,
    bubbles: true
  }))
}

function drag(dx, dy) {
  point('pointerdown', 0, 0)
  point('pointermove', dx / 2, dy / 2)
  point('pointermove', dx, dy)
  point('pointerup', dx, dy)
}

function scroll(deltaY) {
  const {left, top, width, height} = $('scene').getBoundingClientRect()
  $('scene').dispatchEvent(new WheelEvent('wheel', {
    deltaY,
    clientX: left + width / 2,
    clientY: top + height / 2,
    cancelable: true
  }))
}

const press = key => $('scene').dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true}))

const errors = () => [...document.querySelectorAll('#layers .error')].map(e => e.textContent)

const VIEWS = ['3d', '2d', 'cie', 'channels', 'mapping', 'contrast']

const TESTS = {
  async 'rotate and zoom in 3D'() {
    await show({camera: {azimuth: 30, elevation: 20, distance: 5}})
    drag(20, 40)
    scroll(200)
    press('ArrowRight')
    press('ArrowUp')
    press('+')
    await settle()
    const {camera} = state()
    near(camera.azimuth, 16, 'azimuth')
    near(camera.elevation, 43, 'elevation')
    near(camera.distance, 5 * Math.exp(0.3) / 1.1, 'distance', 0.02)
    same(drawn().scene.camera, camera, 'camera that is drawn')
    same(Number(control('Azimuth').value), camera.azimuth, 'number in the panel')
  },

  async 'a wheel stays round'() {
    await show({view: '2d', space: 'oklch', cut: {channel: 'l', at: 0.7}})
    check(drawn().stage.frame.whole, 'It should start out round')
    const {reach} = drawn().stage.frame
    drag(60, 30)
    await settle()
    check(drawn().stage.frame.whole, 'It should still be round after dragging')
    same(state().plane.x, null, 'range after dragging')
    scroll(-300)
    await settle()
    const {frame} = drawn().stage
    check(frame.whole && frame.reach < reach, 'It should be round after zooming in')
    const {x, y} = state().plane
    same(x, y, 'ranges')
    same(-x[0], x[1], 'both ends')
    $('scene').dispatchEvent(new MouseEvent('dblclick'))
    await settle()
    near(drawn().stage.frame.reach, reach, 'reach after a double click')
  },

  async 'move and zoom in 2D'() {
    await show({view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}})
    const {x, y, w} = drawn().stage.frame
    drag(50, 0)
    await settle()
    const moved = state().plane
    check(moved.x[0] < x[0] && moved.x[1] < x[1], 'Dragging to the right should show what is to the left')
    near(moved.x[1] - moved.x[0], x[1] - x[0], 'width', 1e-3)
    near(moved.y[0], y[0], 'bottom', 1e-3)
    check(w > 0, 'There should be a plot')
    same(drawn().scene.plane, moved, 'plane that is drawn')
    scroll(-300)
    await settle()
    const zoomed = state().plane.x
    check(zoomed[1] - zoomed[0] < (x[1] - x[0]) * 0.7, 'Scrolling should zoom in')
    $('scene').dispatchEvent(new MouseEvent('dblclick'))
    await settle()
    same(state().plane.x, null, 'range after a double click')
  },

  async 'move and zoom in a chart'() {
    await show({view: 'mapping', layers: [{type: 'gamut-sweep'}]})
    // Nothing happens while there is something new to draw
    drawn().stage.reset()
    drag(50, 0)
    scroll(100)
    press('+')
    press('ArrowLeft')
    same(problems, [], 'problems')
    set(control('Theme'), 'light')
    await settle()
    same(state().plane.x, null, 'range')
    const {x} = drawn().stage.frame
    press('+')
    await settle()
    const range = state().plane.x
    near(range[1] - range[0], (x[1] - x[0]) / 1.1, 'width', 0.01)
    press('ArrowLeft')
    await settle()
    check(state().plane.x[0] < range[0], 'It should show what is to the left')
    same(drawn().scene.plane, state().plane, 'range that is drawn')
  },

  async 'moves add up'() {
    // Whether each is drawn or not before the next must not make a difference
    for (const [scene, moves] of [
      [{view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}}, ['ArrowLeft', 'ArrowUp', '+', 'scroll', 'ArrowLeft']],
      // A wheel
      [{view: '2d', space: 'oklch', cut: {channel: 'l', at: 0.7}}, ['+', 'scroll', '+']],
      [{view: 'cie'}, ['ArrowLeft', '+', 'ArrowLeft']]
    ]) {
      const go = move => move === 'scroll' ? scroll(-100) : press(move)
      await show(scene)
      for (const move of moves) {
        go(move)
        await frames()
      }
      await settle()
      const {x, y} = state().plane
      check(x && y, 'It should have moved')
      await show(scene)
      moves.forEach(go)
      await settle()
      const {plane} = state()
      ;[...plane.x, ...plane.y].forEach((v, i) => near(v, [...x, ...y][i], `${scene.view} ${scene.space || ''}`, 1e-3))
      same(drawn().scene.plane, plane, 'range that is drawn')
    }
  },

  async 'changes while waiting'() {
    // What is shown until there is something new must still make sense, and nothing that was changed gets lost
    const layers = [{type: 'gamut'}, {type: 'slice', channel: 'l', at: 0.5}]
    await show({space: 'oklch', cut: {channel: 'h', at: 90}, layers})
    set(control('Space'), 'oklab')
    drag(40, 0)
    same(drawn().scene.space, 'oklch', 'space that is still drawn')
    same(drawn().scene.cut, {channel: 'h', at: 90, through: '', flip: false}, 'cut that is still drawn')
    same(drawn().scene.camera, {...drawn().scene.camera, azimuth: 17}, 'camera')
    await until(() => drawn().scene.space === 'oklab', 'the other space is shown')
    await settle()
    same(state().camera.azimuth, 17, 'azimuth')
    same([drawn().scene.camera, drawn().scene.plane], [state().camera, state().plane], 'what is drawn')
    same(drawn().scene.cut.channel, state().cut.channel, 'cut')
    // Neither does a range mean anything in another space
    const plane = {x: [-0.1, 0.1], y: [-0.1, 0.1]}
    await show({view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}, plane})
    set(control('Space'), 'lab')
    $('upscale').dispatchEvent(new Event('change'))
    same([drawn().scene.space, drawn().scene.plane.x], ['oklab', plane.x], 'range that is still drawn')
    await until(() => drawn().scene.space === 'lab', 'the other space is shown')
    await settle()
    same(drawn().scene.plane.x, null, 'range')
  },

  async 'move a slice'() {
    await show({layers: [{type: 'slice', channel: 'l', at: 0.5}]})
    const range = document.querySelector('#layers .position input[type="range"]')
    set(range, 0.7)
    // Right away, as nothing else is needed
    near(drawn().slices[0].at.at, 0.7, 'slice that is drawn', 0.01)
    await settle()
    same(drawn().slices[0].at.at, state().layers[0].at, 'slice')
    set(control('Through', 'layers'), 'red')
    await settle()
    same(state().layers[0].at, null, 'position of a slice that follows a color')
    near(drawn().slices[0].at.at, 0.628, 'lightness of red', 0.01)
  },

  async 'hide and show the controls'() {
    await show({})
    const canvas = $('scene')
    const view = $('view')
    const room = () => view.clientWidth
    const shown = () => window.getComputedStyle($('panel')).visibility === 'visible'
    const before = room()
    const fits = () => until(() => {
      return Math.abs(canvas.width / canvas.height - room() / view.clientHeight) < 0.01
    }, 'the drawing fits')
    check(shown(), 'The controls are there by default')
    $('fold').click()
    await until(() => !shown() && room() === window.innerWidth, 'the controls are gone')
    same([$('fold').title, $('fold').getAttribute('aria-expanded')], ['Show the controls', 'false'], 'button')
    await fits()
    $('fold').click()
    await until(() => shown() && room() === before, 'the controls are back')
    same([$('fold').title, $('fold').getAttribute('aria-expanded')], ['Hide the controls', 'true'], 'button')
    await fits()
  },

  async 'how opaque a diagram is'() {
    await show({view: 'cie'})
    const range = control('Opacity', 'cut')
    set(range, 0.6)
    same(drawn().scene.diagram.opacity, 0.6, 'opacity that is drawn')
    await settle()
    same([drawn().scene.diagram.opacity, state().diagram.opacity], [0.6, 0.6], 'opacity')
    // It says what that is, also if nobody decided
    const text = () => control('Opacity', 'cut').parentElement.querySelector('output').textContent
    same(text(), '0.6', 'value')
    control('Opacity', 'cut').parentElement.querySelector('input[type="checkbox"]').click()
    await settle()
    same([state().diagram.opacity, text()], [null, '0.3'], 'value that is up to the drawing')
  },

  async 'preview colors'() {
    const green = 'color(display-p3 0 1 0)'
    await show({layers: [{type: 'colors', colors: ['red', green]}, {type: 'slice', through: 'blue'}]})
    const shown = box => [...box.parentElement.querySelectorAll('i')].map(i => i.style.getPropertyValue('--shown'))
    const colors = control('Colors')
    const type = (box, text) => {
      box.value = text
      box.dispatchEvent(new Event('input', {bubbles: true}))
    }
    await until(() => shown(colors).length === 2, 'both colors are there')
    same(shown(colors)[0], 'color(srgb 1.00000 0.00000 0.00000)', 'red')
    const {title} = colors.parentElement.querySelectorAll('i')[1]
    check(title.includes('Outside srgb'), 'It should say that it is mapped')
    const before = shown(colors)[1]
    set(control('Fit'), 'clip')
    await settle()
    await until(() => shown(control('Colors'))[1] !== before, 'it is mapped with something else')

    // While typing, without using it yet
    const background = control('Background')
    same(shown(background), [], 'preview of nothing')
    type(background, '#0000ff80')
    await until(() => shown(background).length, 'it is there while typing')
    check(shown(background)[0].includes('/ 0.50196'), shown(background)[0])
    same(state().background, '', 'background')
    type(background, '#0000ff80 no')
    await until(() => !shown(background).length, 'there is nothing for what is not a color')
    type(background, '')

    // Where one is missing, the others stay where they are
    const list = control('Colors')
    type(list, 'red; nope; blue')
    await until(() => list.parentElement.querySelectorAll('i').length === 3, 'there is a place for all of them')
    same(list.parentElement.querySelector('.unknown').title, 'nope is not a recognized color', 'title')
    type(list, `red; ${green}`)

    // Moving a slice lets go of its color
    const through = control('Through', 'layers')
    await until(() => shown(through).length, 'the slice has a color')
    set(document.querySelector('#layers .position input[type="range"]'), 0.5)
    await until(() => !shown(through).length, 'the slice has none')
    await settle()
  },

  async 'pick a color'() {
    const element = $('picker')
    const say = () => element.querySelector('p').textContent
    const ranges = () => [...element.querySelectorAll('input[type="range"]')]
    const values = () => [...element.querySelectorAll('input[type="number"]')].map(n => n.value)
    const pick = (i, value, name = 'change') => {
      ranges()[i].value = value
      ranges()[i].dispatchEvent(new Event('input', {bubbles: true}))
      if (name === 'change') {
        ranges()[i].dispatchEvent(new Event('change', {bubbles: true}))
      }
    }
    const open = async (box, text) => {
      box.click()
      await until(() => !element.hidden && element.querySelector('output').textContent === text, `it shows ${text}`)
    }
    const colors = () => control('Colors', 'layers')

    // Only one in a list, going by where it was clicked, and leaving the others as they are
    await show({layers: [{type: 'colors', colors: ['red', 'oklch(0.7 0.5 400)', 'blue']}]})
    colors().setSelectionRange(8, 8)
    await open(colors(), 'oklch(0.7 0.5 400)')
    same(element.querySelector('select').value, 'oklch', 'space')
    // It is out of range, which is only so for the sliders
    same(values(), ['0.7', '0.5', '400', '1'], 'values')
    same(ranges().map(r => Number(r.value)), [0.7, 0.4, 40, 1], 'sliders')
    check(say().includes('Outside srgb'), say())
    await until(() => colors().parentElement.querySelector('.picked'), 'it is marked')
    same([...colors().parentElement.querySelectorAll('i')].map(i => i.matches('.picked')), [false, true, false], 'marks')
    // Once one of them is used, it is in range
    pick(0, 0.6)
    await until(() => state().layers[0].colors[1] === 'oklch(60% 0.4 40)', 'it is used')
    same([state().layers[0].colors[0], state().layers[0].colors[2]], ['red', 'blue'], 'others')
    await settle()
    same(drawn().scene.layers[0].colors[1], 'oklch(60% 0.4 40)', 'color that is drawn')

    // Another space is still the same color, until something is changed
    const select = element.querySelector('select')
    select.value = 'hct'
    select.dispatchEvent(new Event('change', {bubbles: true}))
    await until(() => element.querySelector('.rows').dataset.space === 'hct', 'there are other channels')
    same([...element.querySelectorAll('.rows span')].map(s => s.textContent), ['h', 'c', 't', 'alpha'], 'channels')
    same(state().layers[0].colors[1], 'oklch(60% 0.4 40)', 'color')
    pick(3, 0.5)
    await until(() => /^color\(--hct .* \/ 0.5\)$/.test(state().layers[0].colors[1]), 'it is in that space')
    // Any number can be typed
    const number = element.querySelectorAll('input[type="number"]')[1]
    set(number, 200)
    await until(() => state().layers[0].colors[1].includes(' 137.93% '), 'it is out of range')

    // It follows what is typed
    const box = colors()
    box.value = 'red; lime'
    box.setSelectionRange(9, 9)
    box.dispatchEvent(new Event('input', {bubbles: true}))
    await until(() => element.querySelector('output').textContent === 'lime', 'it shows what is typed')
    box.value = 'red; lim'
    box.setSelectionRange(8, 8)
    box.dispatchEvent(new Event('input', {bubbles: true}))
    await until(() => say().includes('not a recognized color'), 'it says so')
    set(box, 'red; lime')
    await settle()

    // Nothing is changed by only looking at it
    const before = state()
    const edge = control('Edge', 'layers')
    edge.click()
    await until(() => say().includes('Nothing is set'), 'it says that there is nothing')
    same(state(), before, 'scene')
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}))
    check(element.hidden, 'It should be closed')
    edge.click()
    point('pointerdown', 0, 0)
    point('pointerup', 0, 0)
    check(element.hidden, 'It should be closed after using something else')

    // It fades both ways, and can't be used on its way out
    const look = () => getComputedStyle(element)
    const gone = () => look().visibility === 'hidden' && look().opacity === '0'
    await until(gone, 'it is gone')
    const fades = !matchMedia('(prefers-reduced-motion: reduce)').matches
    edge.click()
    if (fades) {
      check(Number(look().opacity) < 1, 'It should fade in')
    }
    await until(() => look().opacity === '1' && look().visibility === 'visible', 'it is there')
    element.querySelector('select').focus()
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}))
    check(element.inert && !element.contains(document.activeElement), 'It should not be used anymore')
    if (fades) {
      same(look().visibility, 'visible', 'visibility while it fades out')
    }
    await until(gone, 'it is gone again')
  },

  async 'pick where controls are made again'() {
    const element = $('picker')
    const ranges = () => [...element.querySelectorAll('input[type="range"]')]
    const move = (i, value) => {
      ranges()[i].value = value
      ranges()[i].dispatchEvent(new Event('input', {bubbles: true}))
    }
    const shown = text => until(
      () => !element.hidden && element.querySelector('output').textContent === text, `it shows ${text}`
    )
    // A list is only a part of a layer, and a cut is made again with everything that is drawn
    await show({
      space: 'oklab',
      cut: {channel: 'l', through: 'oklab(0.5 0 0)'},
      layers: [{type: 'gamut'}, {type: 'interpolate', colors: ['oklch(0.5 0.1 0)', 'blue']}]
    })
    for (const [name, get, text] of [
      ['Colors', () => state().layers[1].colors[0], 'oklch(0.5 0.1 0)'],
      ['Through', () => state().cut.through, 'oklab(0.5 0 0)']
    ]) {
      const box = control(name)
      if (box.dataset.several) {
        box.setSelectionRange(0, 0)
      }
      box.click()
      await shown(text)
      for (const value of [0.55, 0.6, 0.65, 0.7]) {
        move(0, value)
        await frames()
      }
      ranges()[0].dispatchEvent(new Event('change', {bubbles: true}))
      await until(() => get().includes('(70% '), `${name} is changed`)
      await settle()
      check(!element.hidden, 'It should still be open')
      check(control(name).value.includes('(70% '), control(name).value)
      // It still is about the same color
      move(0, 0.4)
      ranges()[0].dispatchEvent(new Event('change', {bubbles: true}))
      await until(() => get().includes('(40% '), `${name} is changed again`)
      await settle()
    }
    near(drawn().scene.cut.at, 0.4, 'cut', 1e-3)
    $('undo').click()
    await settle()
    check(!state().cut.through.includes('(40% '), 'It should be undone')
  },

  async 'how opaque a layer is'() {
    await show({layers: [{type: 'gamut', opacity: 0.4}]})
    const text = () => control('Opacity', 'layers').parentElement.querySelector('output').textContent
    same(text(), '0.4', 'value')
    set(control('Opacity', 'layers'), 0.75)
    same(text(), '0.75', 'value while it is dragged')
    await settle()
    same([state().layers[0].opacity, text()], [0.75, '0.75'], 'value')
  },

  async 'go through all views'() {
    await show({space: 'oklch', layers: [{type: 'gamut'}, {type: 'interpolate'}]})
    for (const view of [...VIEWS, '3d']) {
      set(control('View'), view)
      await until(() => drawn().scene.view === view, `${view} is shown`)
      await settle()
      same(state().view, view, 'view')
      same(drawn().is2D, view !== '3d', `whether ${view} is flat`)
      same(has('X-ray'), view === '3d', `whether ${view} has X-ray`)
      same(has('Legend'), ['2d', 'cie'].includes(view), `whether ${view} has a legend`)
    }
    // There is always a cut in 2D, but what was whole still is
    same(state().cut.channel, '', 'cut')
  },

  async 'add every layer to every view'() {
    for (const view of VIEWS) {
      await show({view, space: 'oklab', layers: []})
      const names = [...$('add').options].map(o => o.value).filter(Boolean)
      check(names.length, `There should be layers for ${view}`)
      for (const name of names) {
        set($('add'), name)
      }
      await until(() => drawn().scene.layers.length === names.length, `all layers of ${view} are shown`)
      await settle()
      same(errors(), [], `errors in ${view}`)
      same(state().layers.map(l => l.type), names, 'layers')
    }
  },

  async 'use a layer that it knows nothing about'() {
    await show({space: 'oklab', layers: []})
    set($('add'), 'made-up')
    await until(() => drawn().solids.length === 1, 'its solid is shown')
    await settle()
    same([has('Stroke', 'layers'), has('Edge', 'layers'), has('Extra', 'layers')], [true, true, false], 'fields in 3D')
    same([drawn().lines.length, drawn().markSets[0].data.length > 0], [1, true], 'line and point')
    set(control('View'), '2d')
    await until(() => drawn().scene.view === '2d', '2D is shown')
    await settle()
    same([has('Extra', 'layers'), drawn().solids.length], [true, 1], 'field and solid in 2D')
    near(drawn().scene.cut.at, 0.628, 'lightness of the color it wants to see', 0.01)
    // It is drawn again wherever the slice is moved to
    set(document.querySelector('#cut input[type="range"]'), 0.4)
    await settle()
    same(drawn().names[0].text, '0.40', 'where it was told that the slice is')
  },

  async 'hide and remove layers'() {
    await show({layers: [{type: 'gamut'}, {type: 'gamut', gamut: 'p3', style: 'wire'}, {type: 'colors'}]})
    const boxes = () => [...document.querySelectorAll('#layers header input')]
    boxes()[0].click()
    await settle()
    same(drawn().solids.map(s => s.layer.gamut), ['p3'], 'solids')
    boxes()[0].click()
    document.querySelectorAll('#layers header .remove')[1].click()
    await settle()
    same(drawn().solids.map(s => s.layer.gamut), ['srgb'], 'solids')
    same(state().layers.map(l => l.type), ['gamut', 'colors'], 'layers')
  },

  async 'duplicate layers'() {
    const layers = [{type: 'gamut'}, {type: 'colors', colors: ['red', 'blue'], labels: true}]
    await show({space: 'oklab', layers})
    const before = state().layers
    document.querySelectorAll('#layers .toggle')[0].click()
    document.querySelector('#layers .duplicate').click()
    await settle()
    same(state().layers, [before[0], ...before], 'layers')
    same(drawn().scene.layers.length, 3, 'layers that are drawn')
    // The duplicate is there to be changed
    const toggles = () => [...document.querySelectorAll('#layers .toggle')]
    same(toggles().map(t => t.ariaExpanded), ['false', 'true', 'true'], 'layers that are open')
    same(toggles().indexOf(document.activeElement), 1, 'layer that is in use')

    // From here on, one has nothing to do with the other
    document.querySelectorAll('#layers .duplicate')[2].click()
    const boxes = [...document.querySelectorAll('#layers .layer')]
    const label = [...boxes[3].querySelectorAll('label')].find(l => l.textContent === 'Colors')
    set($(label.htmlFor), 'green')
    await settle()
    same(state().layers.slice(2).map(l => l.colors), [['red', 'blue'], ['green']], 'colors')
    for (let i = 4; i; i--) {
      document.querySelector('#layers .remove').click()
    }
    await settle()
    same(state().layers, [], 'layers, as all are gone')
    same(document.activeElement.id, 'add', 'control that is in use')
  },

  async 'close layers'() {
    await show({layers: [
      {type: 'gamut', gamut: 'p3'},
      {type: 'interpolate', colors: ['red', 'blue'], space: 'oklab'},
      {type: 'colors', colors: ['nope']}
    ]})
    const boxes = () => [...document.querySelectorAll('#layers .layer')]
    const toggles = () => boxes().map(b => b.querySelector('.toggle'))
    const seen = name => boxes().map(b => Boolean(b.querySelector(name)?.checkVisibility()))
    same(seen('.fields'), [true, true, true], 'fields')
    same(seen('.toggle span'), [false, false, false], 'summaries')
    toggles().forEach(t => t.click())
    same(seen('.fields'), [false, false, false], 'fields of layers that are closed')
    // It has to be clear which is which, and what is wrong
    same(toggles().map(t => t.textContent), [
      'gamut · p3 · solid',
      'interpolate · red, blue · oklab',
      'colors · nope'
    ], 'summaries')
    same(seen('.toggle span'), [true, true, true], 'summaries')
    same(seen('.error'), [false, false, true], 'errors')
    // They can still be hidden, and stay closed when others are removed
    boxes()[0].querySelector('header input').click()
    toggles()[1].click()
    boxes()[2].querySelector('header .remove').click()
    await settle()
    same(toggles().map(t => t.ariaExpanded), ['false', 'true'], 'layers that are open')
    same(drawn().solids.length, 0, 'solids')
    check(!$('json').value.includes('closed'), 'It is not a part of the scene')
  },

  async 'change the order of layers'() {
    const names = ['srgb', 'p3', 'rec2020']
    await show({view: '2d', space: 'oklab', layers: names.map(gamut => ({type: 'gamut', gamut}))})
    const order = () => state().layers.map(l => names.indexOf(l.gamut))
    const boxes = () => [...document.querySelectorAll('#layers .layer')]
    const handles = () => boxes().map(b => b.querySelector('.handle'))
    const key = (target, name) => target.dispatchEvent(new KeyboardEvent('keydown', {key: name, bubbles: true}))
    const top = e => e.getBoundingClientRect().top
    const send = (target, type, clientY) => {
      // There is no actual pointer
      target.setPointerCapture = () => {}
      target.dispatchEvent(new PointerEvent(type, {clientY, bubbles: true}))
    }
    boxes()[2].querySelector('.toggle').click()

    handles()[0].focus()
    key(handles()[0], 'ArrowUp')
    same(order(), [0, 1, 2], 'layers, as the first cannot go up')
    key(handles()[0], 'ArrowDown')
    await settle()
    same(order(), [1, 0, 2], 'layers')
    same(drawn().scene.layers.map(l => names.indexOf(l.gamut)), [1, 0, 2], 'layers that are drawn')
    check(document.activeElement === handles()[1], 'It should be possible to go on')
    key(document.activeElement, 'ArrowDown')
    await settle()
    same(order(), [1, 2, 0], 'layers')
    same(boxes().map(b => b.classList.contains('closed')), [false, true, false], 'layers that are closed')

    // Drag the last one to the top
    let handle = handles()[2]
    let y = top(handle)
    send(handle, 'pointerdown', y)
    send(handle, 'pointermove', y - 2)
    check(!$('layers').classList.contains('sorting'), 'It should take more than that to move it')
    send(handle, 'pointermove', y - 10)
    check($('layers').classList.contains('sorting') && !document.querySelector('#layers .fields').checkVisibility(),
      'There should only be headers')
    // Others make room when it is more than half of the way, and go back if it does
    const place = () => boxes().findIndex(b => b.contains(handle))
    const row = top(boxes()[2]) - top(boxes()[1])
    for (const [part, at] of [[0.3, 2], [0.8, 1], [0.2, 2], [1.8, 0]]) {
      send(handle, 'pointermove', y - part * row)
      same(place(), at, `place after ${part} rows`)
    }
    send(handle, 'pointermove', y - 1000)
    same(order(), [1, 2, 0], 'layers until it is dropped')
    send(handle, 'pointerup', y - 1000)
    await settle()
    same(order(), [0, 1, 2], 'layers')
    check(!$('layers').classList.contains('sorting'), 'It should be over')

    // Escape puts it back
    handle = handles()[0]
    y = top(handle)
    send(handle, 'pointerdown', y)
    send(handle, 'pointermove', y + 1000)
    check(boxes()[2].contains(handle), 'It should be the last')
    key(handle, 'Escape')
    send(handle, 'pointerup', y + 1000)
    await settle()
    same(order(), [0, 1, 2], 'layers after changing your mind')
    same(boxes().map(b => b.querySelector('.fields select').value), names, 'layers that can be seen')

    await show({layers: [{type: 'gamut'}]})
    check(!handles()[0].checkVisibility(), 'There is nothing to change')
  },

  async 'close sections'() {
    await show({layers: [{type: 'colors', colors: ['nope']}]})
    const sections = [...document.querySelectorAll('#panel details')]
    const open = () => sections.filter(s => s.open).map(s => s.dataset.name)
    same(open(), ['scene', 'layers', 'cut'], 'sections that are open')
    const heading = sections[1].querySelector('summary')
    const mark = () => getComputedStyle(heading, '::after').content
    same(mark(), 'none', 'mark of a section that is open')
    heading.click()
    same(open(), ['scene', 'cut'], 'sections that are open')
    check(mark().includes('error'), 'It should tell that something is wrong')
    same(JSON.parse(localStorage.getItem('explorer-sections')), {layers: false}, 'what is remembered')
    heading.click()
    same(JSON.parse(localStorage.getItem('explorer-sections')), {layers: true}, 'what is remembered')
  },

  async 'fields follow the style'() {
    await show({})
    check(!has('Face'), 'A solid always has a face')
    set(control('Style'), 'wire')
    await settle()
    check(has('Face'), 'A wire can have a face')
  },

  async 'change how it is drawn'() {
    await show({layers: [{type: 'gamut'}, {type: 'colors', labels: true}]})
    for (const [name, field] of [['Shading', 'shading'], ['Walls', 'walls'], ['X-ray', 'xray'], ['Casing', 'casing']]) {
      if (has(name, 'drawing')) {
        const before = state()[field]
        set(control(name, 'drawing'), !before)
        await settle()
        same([state()[field], drawn().scene[field]], [!before, !before], field)
      }
    }
    set(control('Projection'), 'orthographic')
    set(control('Theme'), 'light')
    await settle()
    same([drawn().scene.projection, drawn().scene.theme], ['orthographic', 'light'], 'drawn')
    same(document.documentElement.style.colorScheme, 'light', 'theme of the window')
    check(/^Color\.js Explorer \d+\.\d+.* · Color\.js \d+\.\d+/.test($('version').textContent), 'It should say which version it is')
  },

  async 'there is room around solids'() {
    // These go all the way to the last tick on every side
    for (const space of ['srgb', 'hsl']) {
      await show({space})
      const {position} = drawn().solids[0]
      const edges = drawn().stage.edges()
      for (const [d, [low, high]] of edges.entries()) {
        const values = position.filter((_, i) => i % 3 === d)
        near(values.reduce((a, b) => Math.min(a, b)) - low, 0.08, `${space}, below ${d}`, 0.01)
        near(high - values.reduce((a, b) => Math.max(a, b)), 0.08, `${space}, above ${d}`, 0.01)
      }
    }
  },

  async 'edges go with their color'() {
    // What ColorAide gets for an Oklab color with the lightness of a gray that is 20 lighter or darker in CIELab
    for (const [rgb, display, expected] of [
      // Lighter blues stay blue
      [[0, 0, 1], 'srgb', [0.2052, 0.4334, 1.0]],
      [[0.8, 0.4, 0], 'srgb', [0.4933, 0.2363, 0.0]],
      [[0.8, 0.4, 0], 'display-p3', [0.4927, 0.2355, 0.0]],
      [[1, 1, 1], 'srgb', [0.7778, 0.7778, 0.7778]],
      [[0, 0, 0], 'srgb', [0.1894, 0.1894, 0.1894]]
    ]) {
      const edge = rim(rgb, display)
      check(edge.every((v, i) => Math.abs(v - expected[i]) < 0.004), `${rgb} has ${edge} around it`)
      check(contrast(edge, rgb) > 1.1, `${rgb} and its casing should not look the same`)
    }
    for (const scene of [{view: '2d', space: 'oklab'}, {view: 'cie'}]) {
      await show({...scene, casing: true, layers: [{type: 'gamut'}, {type: 'interpolate'}]})
    }
  },

  async 'cut it open'() {
    await show({space: 'oklch'})
    set(control('Where'), 'h')
    await settle()
    const range = document.querySelector('#cut input[type="range"]')
    set(range, 90)
    await settle()
    near(state().cut.at, 90, 'cut', 1)
    same(drawn().scene.cut, state().cut, 'cut that is drawn')
    check(drawn().solids[0].capData?.length, 'It should be filled in')
    set(control('Flip'), true)
    await settle()
    same([state().cut.flip, drawn().scene.cut.flip], [true, true], 'flip')
    set(control('Through'), 'blue')
    await settle()
    same(state().cut.at, null, 'position of a cut that follows a color')
    near(drawn().scene.cut.at, 264, 'hue of blue', 1)
    set(control('At'), 40)
    await settle()
    same([state().cut.at, state().cut.through], [40, ''], 'cut that no longer follows it')
  },

  async 'go to another space'() {
    await show({view: '2d', space: 'oklch', cut: {channel: 'h', at: 200}, plane: {x: [0, 0.1], y: [0, 1]}})
    set(control('Space'), 'oklab')
    await settle()
    const {cut, plane} = state()
    check(cut.channel !== '' && cut.at === null, 'There should be a slice of its own')
    same([plane.x, plane.y], [null, null], 'ranges')
  },

  async 'the last value of a slider counts'() {
    await show({})
    const range = control('Opacity')
    // Faster than anything can be drawn
    for (let i = 1; i <= 20; i++) {
      range.value = 1 - i / 40
      range.dispatchEvent(new Event('input'))
    }
    await settle()
    same([state().layers[0].opacity, drawn().solids[0].layer.opacity], [0.5, 0.5], 'opacity')
  },

  async 'options of the gamut mapping'() {
    await show({layers: [{type: 'gamut', gamut: 'rec2020'}]})
    const colors = () => drawn().solids[0].layer && $('scene').toDataURL()
    const plain = colors()
    set(control('Fit'), 'oklch.c')
    await settle()
    const usual = colors()
    check(usual !== plain, 'It should look different with another method')
    set(control('Fit options'), '{"jnd": 20}')
    await settle()
    same(state()['fit-options'], {jnd: 20}, 'options')
    check(colors() !== usual, 'It should look different')
    // Other methods have other options
    $('drawing').parentElement.open = true
    control('Fit').focus()
    set(control('Fit'), 'clip')
    await settle()
    same(state()['fit-options'], {}, 'options of another method')
    same(control('Fit options').value, '', 'control')
    check(document.activeElement === control('Fit'), 'It should still have the focus')
    set(control('Fit options'), '{"adaptive": 2}')
    await until(() => $('status').textContent.includes("does not have an option 'adaptive'"), 'it says what is wrong')
    set(control('Fit options'), '')
    await settle()
  },

  async 'a color for each theme'() {
    await show({})
    const box = document.querySelector('#layers .shade')
    const [dark, light] = box.querySelectorAll('input[type="text"]')
    set(dark, 'red')
    await settle()
    same(state().layers[0].color, 'red', 'color')
    box.querySelector('input[type="checkbox"]').click()
    set(light, 'blue')
    await settle()
    same(state().layers[0].color, {dark: 'red', light: 'blue'}, 'colors')
    same(drawn().solids[0].tint.map(Math.round), [1, 0, 0], 'color that is drawn')
  },

  async 'describe what is under the pointer'() {
    const probe = $('probe')
    for (const scene of [{}, {view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.6}}, {view: 'cie'}]) {
      await show(scene)
      point('pointermove', 0, 0)
      await until(() => !probe.hidden && probe.textContent.trim(), 'the color is described')
      point('pointerleave', 0, 0)
      await until(() => probe.hidden, 'the description is gone')
    }
    await show({view: 'channels', layers: [{type: 'interpolate'}]})
    point('pointermove', 0, 0)
    await until(() => !probe.hidden && probe.querySelector('.value'), 'values are listed')
    point('pointerleave', 0, 0)
    // Lines look the same as they do in the chart
    for (const casing of [true, false]) {
      const layers = [{type: 'interpolate', colors: ['#3c3c3c', '#3c3c3c']}, {type: 'interpolate'}]
      await show({view: 'channels', theme: 'dark', casing, layers})
      point('pointermove', 0, 60)
      await until(() => !probe.hidden && probe.querySelectorAll('i').length === 2, 'curves are listed')
      point('pointerleave', 0, 0)
      await until(() => probe.hidden, 'the values are gone')
    }
  },

  async 'messages fade away'() {
    await show({})
    const seen = []
    const watch = new MutationObserver(() => {
      const {textContent: text, className} = $('status')
      const now = `${text ? text.slice(0, 7) : 'nothing'} ${className}`.trim()
      if (seen.at(-1) !== now) {
        seen.push(now)
      }
    })
    watch.observe($('status'), {attributes: true, childList: true})
    // Something that takes long enough to say so
    const {fetch} = window
    window.fetch = async (...args) => {
      await wait(400)
      return fetch(...args)
    }
    try {
      set(control('Space'), 'oklch')
      await until(() => $('status').textContent === 'Working…', 'it is working')
      await until(() => $('status').matches('.fading'), 'it fades away')
    } finally {
      window.fetch = fetch
    }
    await until(() => !$('status').textContent, 'it is gone')
    // So does what was wrong, once it isn't anymore
    const box = control('Background')
    set(box, 'nope')
    await until(() => $('status').textContent.includes('not a recognized color'), 'it is refused')
    check(!$('status').matches('.fading'), 'It should stay')
    set(box, '')
    await until(() => $('status').matches('.fading'), 'it fades away')
    // Whatever comes next doesn't wait for that
    set(box, 'nope')
    await until(() => $('status').textContent && !$('status').matches('.fading'), 'it is back')
    set(box, '')
    await until(() => !$('status').textContent, 'it is gone')
    watch.disconnect()
    check(seen.includes('Working brief fading'), seen.join(', '))
    await settle()
  },

  async 'say what is wrong'() {
    await show({})
    const {title} = state()
    $('json').value = '{"space": "nope"}'
    $('apply').click()
    await until(() => $('status').textContent.includes("'space' cannot be 'nope'"), 'it is refused')
    $('json').value = '{'
    $('apply').click()
    await until(() => $('status').textContent.includes('JSON'), 'it is refused')
    // Neither is a value that is wrong
    $('json').value = '{"camera": {"focus": "nope"}}'
    $('apply').click()
    await until(() => $('status').textContent.includes('not a recognized color'), 'it is refused')
    same(drawn().scene.title, title, 'title')
    set(control('Color'), 'no color')
    await until(() => errors().length, 'the layer has an error')
    check(errors()[0].includes('no color'), errors()[0])
    set(control('Color'), '')
    await settle()
    same(errors(), [], 'errors')
  },

  async 'save and open'() {
    const about = () => $('dialog-about').textContent
    const said = text => until(() => $('status').textContent.startsWith(text), `it says ${text}`)
    const names = () => [...$('open').options].map(o => o.text)

    await show({space: 'oklab'})
    // It has no name yet
    $('save-scene').click()
    await until(asking, 'it asks for a name')
    fill('first')
    agree()
    await said('Saved first.json')
    // Nothing else has to happen for that to go away
    await until(() => $('status').matches('.fading'), 'it fades away')
    await until(() => !$('status').textContent, 'it stops saying so')
    check(!$('status').matches('.fading'), 'What comes next should be there right away')
    check(names().includes('first'), 'It should be listed')

    set(control('Space'), 'srgb')
    await settle()
    // Neither losing changes, nor replacing another file, without asking
    set($('open'), '')
    await until(sure, 'it asks')
    check(about().startsWith('The changes to first.json'), about())
    check(document.activeElement === $('dialog-cancel'), 'It should not be lost by accident')
    $('dialog-cancel').click()
    await settle()
    same($('open').selectedOptions[0].text, '● first', 'scene that is open')
    same(state().space, 'srgb', 'space')
    const problem = () => $('dialog-problem').textContent
    await saveAs('taken')
    await until(problem, 'it says that there is a problem')
    check(problem().includes('taken.json already exists'), problem())
    same($('dialog-submit').textContent, 'Replace it', 'button')
    // What was agreed to is only about that file
    fill('second')
    same([problem(), $('dialog-submit').textContent], ['', 'Save'], 'problem with another name')
    agree()
    await said('Saved second.json')
    await until(() => !$('dialog').open, 'it is gone')

    $('open').value = [...$('open').options].find(o => o.text === 'first').value
    $('open').dispatchEvent(new Event('change'))
    await until(() => drawn().scene.space === 'oklab', 'the first one is shown')
    check(!$('dialog').open, 'It should not ask, as there is nothing to lose')
    await settle()

    // Go back to what was saved, only asking if there is more to lose than where it is seen from
    const saved = state()
    drag(40, 20)
    await settle()
    check(state().camera.azimuth !== saved.camera.azimuth, 'It should have turned')
    $('reset').click()
    await until(() => state().camera.azimuth === saved.camera.azimuth, 'it is turned back')
    await settle()
    check(!$('dialog').open, 'It should not ask, as it only turned')
    same(state(), saved, 'scene after turning it')
    same(drawn().scene.camera, saved.camera, 'camera that is drawn')

    set(control('Space'), 'srgb')
    await settle()
    $('reset').click()
    await until(sure, 'it asks')
    $('dialog-cancel').click()
    same(state().space, 'srgb', 'space, as the answer was no')
    // The first one is still fading
    $('reset').click()
    await until(sure, 'it asks again')
    agree()
    await until(() => state().space === 'oklab', 'the change is gone')
    await settle()
    same(state(), saved, 'scene after changing it')
    same($('open').selectedOptions[0].text, 'first', 'file that it belongs to')

    // Any other file, which also says that there is something to lose, but only if there is such a file
    set(control('Space'), 'srgb')
    await settle()
    set($('open'), '?')
    await until(asking, 'it asks for a name')
    fill('nowhere')
    agree()
    await until(problem, 'it says that there is a problem')
    check(problem().includes('nowhere.json does not exist'), problem())
    fill('second')
    agree()
    await until(problem, 'it says that there is something to lose')
    check(problem().startsWith('The changes to first.json'), problem())
    agree()
    await until(() => $('open').selectedOptions[0].text === 'second', 'it is open')
    await until(() => !$('dialog').open, 'it is gone')
    set($('open'), '?')
    await until(asking, 'it asks for a name')
    $('dialog-cancel').click()
    await until(() => $('open').selectedOptions[0].text === 'second', 'it is still the same')
    await settle()
  },

  async 'undo and redo'() {
    careless = true
    const types = () => state().layers.map(l => l.type)
    const usable = () => ['undo', 'redo'].map(id => !$(id).disabled)
    const next = () => {
      // What is done with a pointer is always a change of its own
      $('scene').dispatchEvent(new PointerEvent('pointerdown', {button: 1, bubbles: true}))
      $('scene').dispatchEvent(new PointerEvent('pointerup', {button: 1, bubbles: true}))
    }
    set($('open'), '')
    await until(() => $('undo').disabled && state().title !== `test ${count}`, 'a new scene is open')
    await settle()
    same(usable(), [false, false], 'what can be used, as nothing changed')

    await show({space: 'oklab', layers: [{type: 'gamut'}, {type: 'colors', colors: ['red']}]})
    next()
    const first = state()
    document.querySelectorAll('#layers .toggle')[1].click()
    document.querySelector('#layers .remove').click()
    next()
    set(control('Space'), 'srgb')
    await settle()
    same(types(), ['colors'], 'layers')

    // It stays where it is seen from
    drag(40, 20)
    await settle()
    const {camera} = state()
    $('undo').click()
    await settle()
    same([state().space, types()], ['oklab', ['colors']], 'scene without the last change')
    same(state().camera, camera, 'camera')
    same(usable(), [true, true], 'what can be used')
    $('undo').click()
    await settle()
    same(state(), {...first, camera}, 'scene without both changes')
    same(drawn().scene.layers.length, 2, 'layers that are drawn')
    same(
      [...document.querySelectorAll('#layers .layer')].map(l => l.classList.contains('closed')), [false, true],
      'layers that are closed'
    )
    $('redo').click()
    $('redo').click()
    await settle()
    same([state().space, types()], ['srgb', ['colors']], 'scene with both changes')
    same(usable(), [true, false], 'what can be used')

    // Something else takes the place of what was undone
    $('undo').click()
    await settle()
    set(control('Theme'), 'light')
    await settle()
    same(usable(), [true, false], 'what can be used after another change')

    // Everything that a slider goes through is a single change. Without waiting in between, as nobody holds on to it.
    await show({space: 'oklab', cut: {channel: 'l', at: 0.5}, camera: {azimuth: 10, elevation: 10}})
    next()
    const before = state()
    const slider = document.querySelector('#cut input[type="range"]')
    for (const value of [0.6, 0.7, 0.8]) {
      slider.value = value
      slider.dispatchEvent(new Event('input', {bubbles: true}))
    }
    slider.dispatchEvent(new Event('change', {bubbles: true}))
    await settle()
    near(state().cut.at, 0.8, 'cut')
    $('undo').click()
    await settle()
    same(state(), before, 'scene before the slider was moved')
    near(drawn().scene.cut.at, 0.5, 'cut that is drawn')
  },

  async 'undo in every view'() {
    await show({space: 'oklab'})
    const next = () => $('scene').dispatchEvent(new PointerEvent('pointerdown', {button: 1, bubbles: true}))
    const seen = []
    for (const view of VIEWS.slice(1)) {
      next()
      seen.push(state())
      set(control('View'), view)
      await settle()
    }
    const last = state()
    for (const scene of [...seen].reverse()) {
      $('undo').click()
      await settle()
      same(state(), scene, 'scene')
      same(drawn().scene.view, scene.view, 'view that is drawn')
    }
    for (let i = 0; i < seen.length; i++) {
      check(!$('redo').disabled, 'It should still be there')
      $('redo').click()
      await settle()
    }
    same(state(), last, 'scene')
  },

  async 'use the keyboard for undo and to save'() {
    careless = true
    const key = (name, options = {}) => {
      const e = new KeyboardEvent('keydown', {key: name, ctrlKey: true, bubbles: true, cancelable: true, ...options})
      document.activeElement.dispatchEvent(e)
      return e.defaultPrevented
    }
    const shown = () => $('open').selectedOptions[0].text
    const quiet = () => {
      // What it says about saving is fine
      $('status').textContent = ''
      return settle()
    }
    const focus = box => {
      box.focus()
      if (!document.hasFocus()) {
        box.dispatchEvent(new FocusEvent('focusin', {bubbles: true}))
      }
    }
    await show({space: 'oklab'})
    check(key('S', {shiftKey: true}), 'It should not be up to the browser')
    await until(asking, 'it asks for a name')
    // None of this is about the scene anymore, and it doesn't ask twice
    check(!key('z'), 'It should be up to the browser')
    check(key('s'), 'It should not be up to the browser')
    same(state().space, 'oklab', 'space')
    fill('keys')
    agree()
    await until(() => shown() === 'keys', 'it is saved')
    await until(() => !$('dialog').open, 'it is gone')

    // Turning it is nothing to save
    drag(30, 10)
    await quiet()
    same(shown(), 'keys', 'name')
    set(control('Space'), 'srgb')
    await quiet()
    same(shown(), '● keys', 'name of what is not saved')
    check($('open').title.includes('Not saved'), $('open').title)
    key('z')
    await quiet()
    same([state().space, shown()], ['oklab', 'keys'], 'scene after undo')
    key('Z', {shiftKey: true})
    await quiet()
    same([state().space, shown()], ['srgb', '● keys'], 'scene after redo')
    key('z')
    key('y')
    await quiet()
    same(state().space, 'srgb', 'space')
    key('s')
    await until(() => shown() === 'keys', 'it is saved')
    check(!$('dialog').open, 'It should not ask, as it has a name')
    // What was saved can still be undone
    key('z')
    await quiet()
    same([state().space, shown()], ['oklab', '● keys'], 'scene after undo')

    // While typing it is about the text
    const title = control('Title')
    focus(title)
    title.value = 'typed'
    check(!key('z'), 'It should be up to the browser')
    same(state().space, 'oklab', 'space')
    title.dispatchEvent(new Event('change', {bubbles: true}))
    check(key('z'), 'It should be about the scene')
    await quiet()
    check(state().title !== 'typed', 'It should be gone')
    // This cannot be focused while it is closed
    const section = $('json').closest('details')
    const {open} = section
    section.open = true
    focus($('json'))
    check(!key('z'), 'It should be up to the browser')
    section.open = open
    document.activeElement.blur()

    // What was just picked is saved as well, even if it is not there yet
    control('Background').click()
    await until(() => $('picker').querySelector('p').textContent.includes('Nothing is set'), 'it is open')
    const [range] = $('picker').querySelectorAll('input[type="range"]')
    range.value = 0.3
    range.dispatchEvent(new Event('input', {bubbles: true}))
    range.dispatchEvent(new Event('change', {bubbles: true}))
    key('s')
    await until(() => shown() === 'keys' && $('status').textContent.startsWith('Saved'), 'it is saved')
    await quiet()
    check(state().background, 'There should be a background')
    same(shown(), 'keys', 'name, as nothing was left out')
  },

  async 'reset the range in 2D'() {
    careless = true
    await show({view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}, plane: {x: [-0.1, 0.1], y: [-0.1, 0.1]}})
    // One of them may be wider, as both are to scale
    const range = () => [...drawn().stage.frame.x, ...drawn().stage.frame.y]
    const before = range()
    await saveOver('flat')
    await until(() => $('status').textContent.startsWith('Saved flat'), 'it is saved')
    // All of it is shown, which is not what was saved
    $('scene').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))
    await until(() => state().plane.x === null && drawn().stage.frame?.x[0] < before[0], 'everything is shown')
    $('reset').click()
    await until(() => state().plane.x, 'the range is back')
    await settle()
    same(state().plane.x, [-0.1, 0.1], 'range')
    range().forEach((v, i) => near(v, before[i], 'range that is drawn'))
  },

  async 'organize scenes in folders'() {
    const problem = () => $('dialog-problem').textContent
    const groups = () => [...$('open').querySelectorAll('optgroup')]
      .map(g => [g.label, ...[...g.children].map(o => o.text)])
    await show({space: 'oklab'})
    // It could be a typing mistake
    await saveAs('gamut/deep')
    await until(problem, 'it says that there is a problem')
    check(problem().startsWith('There is no') && problem().includes('gamut'), problem())
    $('dialog-cancel').click()
    await settle()
    same(groups(), [], 'folders')
    await saveAs('gamut/deep')
    await until(problem, 'it says that there is a problem')
    agree()
    await until(() => groups().length, 'there is a folder')
    same(groups(), [['gamut', 'deep']], 'folders')
    same($('open').selectedOptions[0].text, 'deep', 'scene that is open')
    // The name it suggests is in the same folder, and any other starts from the folder for scenes
    const suggested = await saveOver('flat')
    await until(() => $('status').textContent.startsWith('Saved flat'), 'it is saved')
    same(suggested, 'gamut/deep.json', 'suggestion')
    check($('open').selectedOptions[0].parentElement === $('open'), 'It should not be in a folder')
  },

  async 'ask for a name'() {
    const dialog = $('dialog')
    const gone = () => !dialog.open
    const files = () => $('open').options.length
    await show({title: 'Some Name', space: 'oklab'})
    const before = [files(), state()]
    $('save-as').focus()
    $('save-as').click()
    await until(asking, 'it asks for a name')
    const box = $('dialog-name')
    check(document.activeElement === box, 'It should be ready to type')
    const [start, end] = [box.selectionStart, box.selectionEnd]
    check(end > start && box.value.slice(end) === '.json', 'All but the extension should be selected')
    check(dialog.matches(':modal'), 'Nothing below should be usable')
    // A name is needed
    fill('  ')
    check($('dialog-submit').disabled, 'It should need a name')
    // Whatever goes wrong is said there, and can be corrected
    const {fetch: usual} = window
    window.fetch = () => Promise.reject(new Error('It broke'))
    fill('broken')
    agree()
    await until(() => $('dialog-problem').textContent === 'It broke', 'it says what is wrong')
    window.fetch = usual
    check(asking() && !$('dialog-submit').disabled, 'It should be possible to try again')
    // Escape is the same as canceling
    const fades = !matchMedia('(prefers-reduced-motion: reduce)').matches
    dialog.dispatchEvent(new Event('cancel', {cancelable: true}))
    if (fades) {
      check(dialog.open && dialog.matches('.leaving'), 'It should fade away')
      check($('dialog-form').inert, 'It should not be used anymore')
    }
    await until(gone, 'it is gone')
    check(document.activeElement === $('save-as'), 'It should go back to where it was')
    await settle()
    same([files(), state()], before, 'files and scene')
    // It starts over the next time
    $('save-as').click()
    await until(asking, 'it asks again')
    same([$('dialog-problem').textContent, $('dialog-form').inert], ['', false], 'what is left of the last time')
    $('dialog-cancel').click()
    await until(gone, 'it is gone again')
  },

  async 'search for scenes'() {
    careless = true
    const box = $('search')
    const results = () => [...$('found').querySelectorAll('button')]
    const names = () => results().map(b => b.firstChild.textContent)
    const key = (target, name) => target.dispatchEvent(new KeyboardEvent('keydown', {key: name, bubbles: true}))
    const type = text => {
      box.value = text
      box.dispatchEvent(new Event('input', {bubbles: true}))
    }
    const focus = target => {
      const from = document.activeElement
      target.focus()
      // Browsers only tell about it if the window itself has the focus, which it may not have in a test
      if (!document.hasFocus()) {
        from.dispatchEvent(new FocusEvent('focusout', {bubbles: true, relatedTarget: target}))
        target.dispatchEvent(new FocusEvent('focusin', {bubbles: true, relatedTarget: from}))
      }
    }
    await show({view: '2d', space: 'oklab'})
    await saveOver('flat')
    await until(() => $('status').textContent.startsWith('Saved flat'), 'it is saved')
    focus(box)
    type('oklab 2D')
    await until(() => results().length, 'there are results')
    // One by what is in it, and one by the folder it is in
    same(names(), ['flat'], 'scenes in 2D')
    type('gamut deep')
    same(names(), ['gamut/deep'], 'scenes in a folder')
    key(box, 'Enter')
    await until(() => $('open').selectedOptions[0].text === 'deep', 'it is open')
    await settle()
    same(results().map(b => b.ariaCurrent), ['true'], 'scene that is open')
    type('no such thing')
    same([results().length, $('found').textContent], [0, 'No scenes found'], 'nothing')

    type('oklab')
    check(names().length > 1, `There should be several, not only ${names()}`)
    focus(box)
    await settle()
    key(box, 'ArrowDown')
    key(document.activeElement, 'ArrowDown')
    check(document.activeElement === results()[1], 'It should go to the second')
    key(document.activeElement, 'ArrowUp')
    key(document.activeElement, 'ArrowUp')
    check(document.activeElement === box, 'It should be back')
    // They cover other things, so they are only there while searching
    const below = $('basics')
    const {top} = below.getBoundingClientRect()
    focus($('reset'))
    same([$('found').hidden, box.value], [true, 'oklab'], 'results after going somewhere else')
    near(below.getBoundingClientRect().top, top, 'place of what is below')
    focus(box)
    check(!$('found').hidden, 'They should be back')
    key(box, 'Escape')
    same([box.value, $('found').hidden, results().length > 0], ['', true, true], 'search that is over')

    // They fade both ways, staying as they are on the way out, and then don't take up any room
    const look = () => getComputedStyle($('found'))
    const gone = () => look().visibility === 'hidden' && look().opacity === '0' && look().maxHeight === '0px'
    const fades = !matchMedia('(prefers-reduced-motion: reduce)').matches
    await until(gone, 'they are gone')
    type('gamut deep')
    if (fades) {
      check(Number(look().opacity) < 1, 'They should fade in')
    }
    await until(() => look().opacity === '1' && look().visibility === 'visible', 'they are there')
    const {height} = $('found').getBoundingClientRect()
    key(box, 'Escape')
    check($('found').inert, 'They should not be used anymore')
    same(names(), ['gamut/deep'], 'results that fade away')
    if (fades) {
      same(look().visibility, 'visible', 'visibility while they fade out')
      near($('found').getBoundingClientRect().height, height, 'height while they fade out')
    }
    await until(gone, 'they are gone again')
  },

  async 'save an image'() {
    await show({size: [120, 90], scale: 2})
    window.showSaveFilePicker = undefined
    let blob = null
    let name = ''
    URL.createObjectURL = given => {
      blob = given
      return '#'
    }
    const {click} = HTMLAnchorElement.prototype
    HTMLAnchorElement.prototype.click = function() { name = this.download }
    try {
      $('save-image').click()
      await until(asking, 'it asks for a name')
      check($('dialog-name').value.endsWith('.png'), $('dialog-name').value)
      fill('image')
      agree()
      await until(() => name, 'it is saved')
    } finally {
      HTMLAnchorElement.prototype.click = click
    }
    same(name, 'image.png', 'name')
    const bytes = new DataView(await blob.arrayBuffer())
    same([bytes.getUint32(16), bytes.getUint32(20)], [240, 180], 'size')
  }
}

const LAST = 'carry on after a reload'

async function reloaded(before) {
  // What there was before is all still there, even without saving it
  await until(() => $('json').value && $('status').textContent.includes('nope'), 'the scene is back')
  same(state(), JSON.parse(before), 'scene')
  same($('open').selectedOptions[0].text, '● first', 'file that it belongs to')
  // Even with something in it that is wrong
  same(control('Focus').value, 'nope', 'focus')
  check($('status').textContent.includes('not a recognized color'), 'It should say what is wrong')
  set(control('Focus'), '')
  await settle()
  same(drawn().scene.camera, state().camera, 'camera that is drawn')
}

async function attempt(name, test, results) {
  // There is no way back from this, and waiting for every test to fail takes minutes. `window.test.js` knows the text.
  const lost = () => drawn()?.gl.isContextLost()
  const LOST = 'There is nothing to draw with anymore'
  if (lost()) {
    results[name] = LOST
    return
  }
  problems.length = 0
  careless = false
  try {
    await test()
    same(problems, [], 'problems')
    results[name] = ''
  } catch (e) {
    results[name] = lost() ? LOST : [e.message, ...problems].join('\n')
  }
}

async function run() {
  // Only real pointers can be captured
  $('scene').setPointerCapture = () => {}
  const kept = sessionStorage.getItem('results')
  const results = JSON.parse(kept || '{}')
  if (kept) {
    await attempt(LAST, () => reloaded(sessionStorage.getItem('scene')), results)
    await post('/results', results)
    return
  }
  await until(() => drawn()?.scene, 'there is something to see')
  // Those that work with files go on where the one before stopped, all others can be done at the same time
  const all = Object.entries(TESTS)
  const files = all.findIndex(([name]) => name === 'save and open')
  const middle = Math.floor(files / 2)
  const part = new URLSearchParams(location.search).get('part')
  for (const [name, test] of all.slice(...{first: [0, middle], second: [middle, files], files: [files]}[part])) {
    await attempt(name, test, results)
    await post('/progress', {name, problem: results[name]})
  }
  if (part !== 'files') {
    await post('/results', results)
    return
  }
  await attempt('prepare a reload', async () => {
    careless = true
    $('open').value = [...$('open').options].find(o => o.text === 'first').value
    $('open').dispatchEvent(new Event('change'))
    await until(() => drawn().scene.title.startsWith('test') && state().size[0] === 800, 'it is open')
    drag(33, 11)
    await settle()
    set(control('Focus'), 'nope')
    await until(() => $('status').textContent && state().camera.focus === 'nope', 'there is something wrong')
  }, results)
  sessionStorage.setItem('results', JSON.stringify(results))
  sessionStorage.setItem('scene', $('json').value)
  location.reload()
}

run().catch(e => post('/results', {window: e.message}))
