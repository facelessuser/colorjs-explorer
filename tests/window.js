// Use the window like someone would, by working its controls. `window.test.js` adds this to the page.

import {contrast, rim} from '/common.js'
import {direct} from '/link.js'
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

function point(type, x, y, options = {}) {
  const canvas = $('scene')
  const {left, top, width, height} = canvas.getBoundingClientRect()
  canvas.dispatchEvent(new PointerEvent(type, {
    clientX: left + width / 2 + x,
    clientY: top + height / 2 + y,
    pointerId: 1,
    bubbles: true,
    ...options
  }))
}

function drag(dx, dy, options = {}) {
  point('pointerdown', 0, 0, options)
  point('pointermove', dx / 2, dy / 2, options)
  point('pointermove', dx, dy, options)
  point('pointerup', dx, dy, options)
}

// What dragging is about to select
const marked = () => $('marquee').hasAttribute('hidden') ? '' : document.querySelector('#marquee .line').getAttribute('d')
const using = name => document.querySelector(`#tools [data-tool="${name}"]`)
const extent = ([a, b]) => b - a
// Ranges are only as exact as they need to be
const alike = (a, b, text) => a.forEach((v, i) => near(v, b[i], text, extent(b) * 2e-3))

function scroll(deltaY, options = {}) {
  const {left, top, width, height} = $('scene').getBoundingClientRect()
  $('scene').dispatchEvent(new WheelEvent('wheel', {
    deltaY,
    clientX: left + width / 2,
    clientY: top + height / 2,
    cancelable: true,
    ...options
  }))
}

const squeeze = deltaY => scroll(deltaY, {ctrlKey: true})

const press = (key, options = {}) => $('scene').dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true, ...options}))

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

  async 'rotate by itself in 3D'() {
    const play = $('spin')
    const angle = () => drawn().scene.camera.azimuth
    const box = () => Number(control('Azimuth').value)
    const spins = async () => {
      const before = angle()
      await until(() => angle() !== before, 'it rotates')
    }
    // It starts close to where it goes from 0 to 360 degrees
    await show({camera: {azimuth: 0.5, elevation: 20, distance: 5}})
    play.click()
    same([play.ariaPressed, play.title], ['true', 'Stop rotating'], 'button while it rotates')
    await until(() => box() > 300 && box() < 359, 'it went past 0')
    near(((angle() - box() + 540) % 360) - 180, 0, 'number in the panel', 0.0501)

    // It waits for as long as someone holds on to it, and can still be dragged
    point('pointerdown', 0, 0)
    await frames()
    const before = angle()
    await wait(100)
    same(angle(), before, 'angle while holding on to it')
    point('pointermove', 100, 0)
    await frames()
    near(((before - angle() + 540) % 360) - 180, 45, 'dragged', 0.11)
    point('pointerup', 100, 0)
    await spins()
    scroll(200)
    await spins()

    // It stays where it is, and nothing else changed
    play.click()
    const stopped = box()
    await settle()
    const {camera} = state()
    same([play.ariaPressed, camera.azimuth, angle()], ['false', stopped, stopped], 'after it stopped')
    same([camera.elevation, camera.roll], [20, 0], 'other angles')
    // Undo goes to what was there before this scene, so rotating is not a change
    const {title} = state()
    $('undo').click()
    await settle()
    check(state().title !== title, 'There should be nothing else to undo')
    $('redo').click()
    await settle()
    same(state().title, title, 'scene after redo')

    // Others that stop it
    play.click()
    await spins()
    $('home').click()
    await settle()
    same(play.ariaPressed, 'false', 'button after going back')
    play.click()
    await spins()
    set(control('View'), '2d')
    await until(() => drawn().is2D, 'it is flat')
    await settle()
    check(play.hidden, 'There is nothing to rotate')
    set(control('View'), '3d')
    await settle()
    same([play.hidden, play.ariaPressed], [false, 'false'], 'button after coming back')
  },

  async 'zoom and move with tools in 3D'() {
    const camera = {azimuth: 30, elevation: 20, distance: 4}
    await show({camera})
    const shown = () => ['turn', 'zoom', 'move'].map(name => using(name).ariaPressed)
    same([shown(), $('scene').dataset.tool], [['true', 'false', 'false'], 'turn'], 'tools')
    check($('lock').hidden && !using('turn').hidden, 'There are no proportions to lock, but it can rotate')

    // Going up gets closer, and going back undoes that
    using('zoom').click()
    same([shown(), $('scene').dataset.tool], [['false', 'true', 'false'], 'closer'], 'tools for zooming')
    drag(30, -100)
    await settle()
    const larger = $('scene').clientWidth / drawn().view.width
    near(state().camera.distance, 4 * Math.exp(-0.6 / larger), 'distance', 0.011)
    same([state().camera.azimuth, state().camera.elevation], [30, 20], 'angles after zooming')
    point('pointerdown', 0, 0)
    point('pointermove', 0, 90)
    point('pointermove', 0, 0)
    point('pointerup', 0, 0)
    drag(0, 2000)
    await settle()
    same(state().camera.distance, 16, 'distance as far away as possible')

    // What is under the pointer follows it
    const follows = async (move, dx, dy) => {
      const before = drawn().view.project(drawn().target.to)
      move()
      await settle()
      const after = drawn().view.project(drawn().target.to)
      near(after[0] - before[0], dx / larger, 'moved across', 0.1)
      near(after[1] - before[1], dy / larger, 'moved down', 0.1)
    }
    await show({camera})
    await follows(() => drag(40, 30, {shiftKey: true}), 40, 30)
    same(state().camera.distance, 4, 'distance after moving')
    same(control('Offset').value, state().camera.offset.join('; '), 'offset in the panel')
    using('move').click()
    await follows(() => drag(-60, 20), -60, 20)
    const {offset} = state().camera
    // Shift rotates now
    drag(20, 0, {shiftKey: true})
    await settle()
    same([state().camera.azimuth, state().camera.offset], [21, offset], 'camera after rotating with Shift')
    press('ArrowLeft', {shiftKey: true})
    await settle()
    check(state().camera.offset.join() !== offset.join(), 'It should move with the keyboard')
    same(state().camera.azimuth, 21, 'azimuth after moving with the keyboard')

    // Back to where it started, which is the default for a new scene
    const reset = {azimuth: 35, elevation: 25, roll: 0, distance: 5.6, focus: '', offset: []}
    check(!$('home').disabled, 'It can go back')
    $('home').click()
    await settle()
    same(state().camera, reset, 'camera after going back')
    check($('home').disabled, 'It is already there')
    drag(50, 0)
    $('scene').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))
    await settle()
    same(state().camera, reset, 'camera after a double-click')

    // Nothing at all
    using('move').click()
    same(shown(), ['false', 'false', 'false'], 'tools after turning it off')
    drag(50, 50)
    await settle()
    same(state().camera, reset, 'camera without a tool')
    using('turn').click()
  },

  async 'orbit in any direction'() {
    const angles = () => [state().camera.azimuth, state().camera.elevation, Math.abs(state().camera.roll)]
    const place = {azimuth: 30, elevation: 20, distance: 5}
    await show({camera: {...place, elevation: 0}})
    using('orbit').click()
    same([using('orbit').ariaPressed, $('scene').dataset.tool], ['true', 'orbit'], 'tool')
    // It is no different from rotating if it is level
    drag(20, 0)
    await settle()
    same(angles(), [21, 0, 0], 'angles after going sideways')
    press('ArrowLeft')
    press('ArrowUp')
    await settle()
    same(angles(), [26, 5, 0], 'angles after using the keyboard')

    // Over the top, where it is upside down
    await show({camera: place})
    drag(0, 200)
    await settle()
    same(angles(), [210, 70, 180], 'angles after going over the top')
    same(Number(control('Roll').value), state().camera.roll, 'number in the panel')

    // It ends where it started, no matter in how many steps, but going around tilts it
    const along = async (...corners) => {
      let [x, y] = [0, 0]
      point('pointerdown', x, y)
      for (const [nx, ny] of corners) {
        for (let i = 1; i <= 9; i++) {
          point('pointermove', x + (nx - x) * i / 9, y + (ny - y) * i / 9)
        }
        [x, y] = [nx, ny]
      }
      point('pointerup', x, y)
      await settle()
    }
    await show({camera: place})
    await along([137, 91], [0, 0])
    same(angles(), [30, 20, 0], 'angles after going back')
    await along([100, 0], [100, 100], [0, 100], [0, 0])
    check(angles()[2] > 5, 'It should be tilted after going around')
    scroll(-50)
    await settle()
    check(angles()[2] > 5, 'It should still be tilted after zooming')
    $('home').click()
    await settle()
    same(state().camera.roll, 0, 'roll after going back')

    // Rotating is around the vertical axis, so choosing that levels it
    await show({camera: {...place, roll: 40}})
    using('turn').click()
    await settle()
    same(angles(), [30, 20, 0], 'angles after choosing to rotate')
    // A scene can still be tilted, and then it follows the pointer
    await show({camera: {...place, roll: 90}})
    drag(20, 0)
    await settle()
    same(angles(), [30, 11, 90], 'angles of a scene on its side')
  },

  async 'look somewhere else'() {
    await show({space: 'oklab', camera: {offset: [0.5, 0, 0.25]}})
    const {eye} = drawn().view
    set(control('Offset'), '')
    await settle()
    ;[0.5, 0, 0.25].forEach((v, d) => near(eye[d] - drawn().view.eye[d], v, 'where the camera is', 1e-6))
    set(control('Offset'), '1; 0.5')
    await settle()
    same(state().camera.offset, [1, 0.5, 0], 'offset without the last number')

    // Other spaces have something else there, but it is back along with this one
    set(control('Space'), 'srgb')
    await settle()
    same([state().camera.offset, control('Offset').value], [[], ''], 'offset in another space')
    drag(40, 0, {shiftKey: true})
    await settle()
    $('undo').click()
    await settle()
    same([state().space, state().camera.offset], ['oklab', [1, 0.5, 0]], 'offset after going back')
    // A color to look at is in the middle
    set(control('Focus'), 'red')
    await settle()
    same(state().camera.offset, [], 'offset after choosing a color')
  },

  async 'pinch'() {
    const [one, two] = [1, 2].map(pointerId => ({pointerId, pointerType: 'touch'}))
    const pinch = () => {
      // Twice as far apart, and to the right
      point('pointerdown', -40, 0, one)
      point('pointerdown', 40, 0, two)
      point('pointermove', -60, 0, one)
      point('pointermove', 100, 0, two)
    }
    const rest = () => {
      // The finger that is left does nothing, until it is used again
      point('pointerup', -60, 0, one)
      point('pointermove', 0, 90, two)
      point('pointerup', 0, 90, two)
    }
    await show({camera: {azimuth: 30, elevation: 20, distance: 4}})
    pinch()
    await settle()
    const {camera} = state()
    near(camera.distance, 2, 'distance', 0.011)
    same([camera.azimuth, camera.elevation], [30, 20], 'angles')
    check(camera.offset.length, 'It should have moved')
    rest()
    await settle()
    same(state().camera, camera, 'camera after one finger is gone')
    drag(20, 0, one)
    await settle()
    same(state().camera.azimuth, 21, 'azimuth after rotating again')
    await wait(500)
    for (let i = 0; i < 2; i++) {
      point('pointerdown', 0, 0, one)
      point('pointerup', 0, 0, one)
    }
    await settle()
    same([state().camera.distance, state().camera.offset], [5.6, []], 'camera after tapping twice')

    await show({view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}})
    const {x, y} = drawn().stage.frame
    pinch()
    same(marked(), '', 'selection')
    await settle()
    const {plane} = state()
    near(extent(plane.x), extent(x) / 2, 'range going across', 1e-3)
    near(extent(plane.y), extent(y) / 2, 'range going up', 1e-3)
    same(plane.stretch, false, 'stretched')
    rest()
    await settle()
    same(state().plane, plane, 'ranges after one finger is gone')

    // The first one may be the one that stays, and it can also be interrupted
    pinch()
    point('pointercancel', 100, 0, two)
    await settle()
    const after = state().plane
    point('pointermove', 50, 50, one)
    point('pointerup', 50, 50, one)
    await settle()
    same(state().plane, after, 'ranges after it was interrupted')
  },

  async 'a wheel stays round'() {
    await show({view: '2d', space: 'oklch', cut: {channel: 'l', at: 0.7}})
    check(drawn().stage.frame.whole, 'It should start out round')
    const {reach} = drawn().stage.frame
    // There is nowhere to move it to
    check(using('move').disabled && $('lock').disabled, 'It can only be zoomed')
    drag(60, 30, {shiftKey: true})
    await settle()
    check(drawn().stage.frame.whole, 'It should still be round after dragging')
    same(state().plane.x, null, 'range after dragging')

    // The circle goes through the pointer, no matter where it started
    const {left, top, w, h} = drawn().stage.frame
    const middle = $('scene').getBoundingClientRect()
    const larger = middle.width / drawn().view.width
    const [mx, my] = [(left + w / 2) * larger - middle.width / 2, (top + h / 2) * larger - middle.height / 2]
    const edge = Math.min(w, h) / 2 * larger
    const to = (type, part) => point(type, mx + edge * part, my)
    to('pointerdown', 0.5)
    same(marked(), '', 'selection before it moved')
    to('pointermove', 0.7)
    // It stays when going back to where it started, and when going too far
    for (const part of [0.6, 0.5, 0.4, 0, 0.9, 1, 1.2]) {
      to('pointermove', part)
      check(marked(), `There should be a circle at ${part}`)
    }
    to('pointerup', 1.2)
    await settle()
    same(state().plane.x, null, 'range after going too far')
    to('pointerdown', 0.8)
    to('pointermove', 0.5)
    to('pointerup', 0.5)
    await settle()
    check(drawn().stage.frame.whole, 'It should be round after selecting a circle')
    near(drawn().stage.frame.reach, reach / 2, 'reach of the circle', reach * 1e-3)
    same(marked(), '', 'selection afterward')
    $('home').click()
    await settle()
    scroll(-300)
    await settle()
    near(drawn().stage.frame.reach, reach, 'reach after scrolling', reach * 1e-6)
    squeeze(-15)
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
    drag(50, 0, {shiftKey: true})
    await settle()
    const moved = state().plane
    check(moved.x[0] < x[0] && moved.x[1] < x[1], 'Dragging to the right should show what is to the left')
    near(moved.x[1] - moved.x[0], x[1] - x[0], 'width', 1e-3)
    near(moved.y[0], y[0], 'bottom', 1e-3)
    check(w > 0, 'There should be a plot')
    same(drawn().scene.plane, moved, 'plane that is drawn')
    scroll(-300)
    await settle()
    same(state().plane, moved, 'plane after scrolling')
    scroll(-300, {metaKey: true})
    await settle()
    const zoomed = state().plane.x
    check(zoomed[1] - zoomed[0] < (x[1] - x[0]) * 0.7, 'Scrolling should zoom in with a key')
    // Mice that scroll in large steps don't go too far
    scroll(-300, {ctrlKey: true})
    await settle()
    near(extent(state().plane.x) / extent(zoomed), Math.exp(-0.15), 'how much closer a single step gets', 0.01)
    $('scene').dispatchEvent(new MouseEvent('dblclick'))
    await settle()
    same(state().plane.x, null, 'range after a double click')
  },

  async 'zoom by dragging'() {
    const scene = {view: '2d', space: 'hsl', proportions: 'cube', cut: {channel: 'h', at: 30}}
    await show(scene)
    const {frame} = drawn().stage
    check($('lock').disabled, 'There are no proportions to keep')
    check($('home').disabled, 'Everything is shown')
    // How it goes depends on where the pointer is, so it can change until it is released
    point('pointerdown', 0, 0)
    point('pointermove', 3, 2)
    same(marked(), '', 'selection before it moved')
    point('pointermove', 100, 5)
    check(/^M\S+ \S+V\S+M\S+ \S+V\S+$/.test(marked()), `There should be two upright lines: ${marked()}`)
    point('pointermove', 5, 100)
    check(/^M\S+ \S+H\S+M\S+ \S+H\S+$/.test(marked()), `There should be two level lines: ${marked()}`)
    point('pointermove', 100, 80)
    check(marked().endsWith('Z'), 'There should be a box')
    point('pointermove', 1, 1)
    same(marked(), '', 'selection back at the start')
    point('pointerup', 1, 1)
    await settle()
    same(state().plane.x, null, 'range after going back')

    // As there is only so much room for a finger to stray, that is how long the lines are
    point('pointerdown', 0, 0)
    point('pointermove', 100, 0)
    const [, from, to] = marked().match(/^M\S+ (\S+)V([^M]+)M/)
    near(to - from, 40, 'length of the lines')
    point('pointerup', 100, 0)
    await settle()
    const {x} = state().plane
    const larger = $('view').clientWidth / drawn().view.width
    near(extent(x) / extent(frame.x), 100 / larger / frame.w, 'part across', 5e-3)
    same([state().plane.y, state().plane.stretch], [null, false], 'what goes up, and whether it is stretched')
    alike(drawn().stage.frame.y, frame.y, 'range going up that is drawn')
    drag(3, 80)
    await settle()
    same(state().plane.x, x, 'range going across')
    check(extent(state().plane.y) < extent(frame.y) / 2, 'It should show less going up')
    drag(-60, -50)
    await settle()
    check(extent(state().plane.x) < extent(x) / 2, 'It should show less after a box')
    check(!$('home').disabled, 'Not everything is shown')
    // There is an end to it, before numbers run out of digits
    for (let i = 0; i < 9; i++) {
      drag(20, 20)
      await frames()
    }
    await settle()
    check(state().plane.x[0] < state().plane.x[1], 'There should still be a range')
    $('home').click()
    await settle()
    same([state().plane.x, state().plane.y], [null, null], 'ranges after showing everything')

    // Escape, another finger, or the system can put an end to it
    for (const end of [
      () => window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'})),
      () => point('pointerdown', 50, 50, {pointerId: 2}),
      () => point('pointercancel', 100, 80)
    ]) {
      point('pointerdown', 0, 0)
      point('pointermove', 100, 80)
      check(marked(), 'There should be a box')
      end()
      same(marked(), '', 'selection after it ended')
      point('pointermove', 120, 80)
      same(marked(), '', 'selection after moving on')
      point('pointerup', 50, 50, {pointerId: 2})
      point('pointerup', 120, 80)
      await settle()
      same(state().plane.x, null, 'range after it ended')
    }

    // Panels on top of each other only share what is across
    await show({view: 'channels', layers: [{type: 'interpolate'}]})
    drag(0, 80)
    await settle()
    same(state().plane.x, null, 'range after going up')
    drag(80, 80)
    await settle()
    check(state().plane.x && state().plane.y === null, 'It should show less going across')
  },

  async 'keep the proportions'() {
    const flat = {view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}}
    const shape = ({x, y, w, h}) => extent(x) / w / (extent(y) / h)
    for (const scene of [flat, {view: 'cie'}]) {
      await show(scene)
      const {frame} = drawn().stage
      near(shape(frame), 1, 'shape', 1e-6)
      same([$('lock').disabled, $('lock').ariaPressed], [false, 'false'], 'lock')
      // Moving, and zooming everything, doesn't stretch
      drag(20, 0, {shiftKey: true})
      squeeze(-5)
      await settle()
      same(state().plane.stretch, false, 'stretched after moving')
      $('home').click()
      await settle()
      drag(100, 0)
      await settle()
      same(state().plane.stretch, true, 'stretched')
      check(extent(drawn().stage.frame.x) < extent(frame.x) / 2, 'It should show less going across')
      alike(drawn().stage.frame.y, frame.y, `range going up in ${scene.view}`)

      // This is what it was asked to show, along with what there is room for
      const {x} = state().plane
      $('lock').click()
      await settle()
      same([$('lock').ariaPressed, state().plane.stretch, state().plane.x], ['true', false, x], 'after locking it')
      near(shape(drawn().stage.frame), 1, 'shape after locking it', 1e-6)
      $('home').click()
      await settle()
      drag(100, 0)
      await settle()
      near(shape(drawn().stage.frame), 1, 'shape after zooming', 1e-6)
      alike(drawn().stage.frame.x, x, 'range going across')
      check(extent(drawn().stage.frame.y) < extent(frame.y) / 2, 'What goes up should follow')
      drag(4, 60)
      await settle()
      near(shape(drawn().stage.frame), 1, 'shape after zooming again', 1e-6)
      $('lock').click()
      same($('lock').ariaPressed, 'false', 'lock after using it again')
      $('home').click()
      await settle()
      same(state().plane.stretch, false, 'stretched after showing everything')
    }
    // It is a part of the scene, but not of other axes
    await show({...flat, plane: {x: [-0.1, 0.1], y: [-0.3, 0.3], stretch: true}})
    alike(drawn().stage.frame.x, [-0.1, 0.1], 'range of a scene')
    alike(drawn().stage.frame.y, [-0.3, 0.3], 'range of a scene')
    set(control('Space'), 'lab')
    await until(() => drawn().scene.space === 'lab', 'the other space is shown')
    await settle()
    same([state().plane.x, state().plane.stretch], [null, false], 'after choosing another space')
  },

  async 'choose what dragging does'() {
    const tools = () => ['zoom', 'move'].map(name => using(name).ariaPressed)
    // Another one is chosen in 3D
    await show({})
    using('move').click()
    await show({view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}})
    check(!$('tools').hidden && using('turn').hidden, 'There should be tools in 2D, but nothing to rotate')
    same([tools(), $('scene').dataset.tool], [['true', 'false'], 'zoom'], 'tools')
    // The other one is used for as long as Shift is held
    const shift = type => window.dispatchEvent(new KeyboardEvent(type, {key: 'Shift'}))
    shift('keydown')
    same(tools(), ['false', 'true'], 'tools with Shift')
    shift('keyup')
    same(tools(), ['true', 'false'], 'tools without Shift')

    const size = () => extent(drawn().stage.frame.x)
    const before = size()
    using('move').click()
    same(tools(), ['false', 'true'], 'tools after choosing the other')
    drag(50, 0)
    await settle()
    near(size(), before, 'size after moving', before * 1e-3)
    check(state().plane.x, 'It should have moved')
    drag(100, 0, {shiftKey: true})
    await settle()
    check(size() < before, 'It should zoom with Shift')
    point('pointermove', 0, 0)
    point('pointerleave', 0, 0)
    same(tools(), ['false', 'true'], 'tools afterward')

    // Neither
    using('move').click()
    same([tools(), $('scene').dataset.tool], [['false', 'false'], 'none'], 'tools after turning it off')
    const {plane} = state()
    drag(60, 40)
    await settle()
    same(state().plane, plane, 'ranges')
    using('zoom').click()
    same(tools(), ['true', 'false'], 'tools at the end')
    await show({})
    same($('scene').dataset.tool, 'move', 'tool in 3D')
    using('turn').click()
  },

  async 'tap twice'() {
    const plane = {x: [-0.1, 0.1], y: [-0.1, 0.1]}
    const finger = {pointerType: 'touch'}
    const tap = (x = 0) => {
      point('pointerdown', x, 0, finger)
      point('pointerup', x, 0, finger)
    }
    await show({view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}, plane})
    // Neither of these is
    tap()
    tap(120)
    await wait(500)
    tap(120)
    point('pointerdown', 0, 0)
    point('pointerup', 0, 0)
    point('pointerdown', 0, 0)
    point('pointerup', 0, 0)
    await settle()
    same(state().plane.x, plane.x, 'range')
    await wait(500)
    tap()
    tap(5)
    await settle()
    same(state().plane.x, null, 'range after tapping twice')
  },

  async 'choose an easing'() {
    const own = 'cubic-bezier(0.42, 0.0, 0.58, 1)'
    await show({view: 'channels', layers: [{type: 'interpolate', colors: ['red', 'blue'], easing: own}]})
    const list = () => control('Easing').parentElement.querySelector('select')
    same(control('Easing').value, own, 'easing')
    // Whatever is there, everything can be chosen
    same([...list().options].map(o => o.value).slice(0, 3), ['linear', 'ease', 'ease-in'], 'choices')
    same(list().selectedIndex, -1, 'choice for something else')
    set(list(), 'ease-in')
    await settle()
    same([control('Easing').value, state().layers[0].easing], ['ease-in', 'ease-in'], 'easing that was chosen')
    set(control('Easing'), 'ease')
    await settle()
    same([list().value, state().layers[0].easing], ['ease', 'ease'], 'easing that was typed')
    set(control('Easing'), own)
    await settle()
    same([list().selectedIndex, state().layers[0].easing], [-1, own], 'easing that is not a choice')
    same(problems, [], 'problems')
  },

  async 'move and zoom in a chart'() {
    await show({view: 'mapping', layers: [{type: 'gamut-sweep'}]})
    // Nothing happens while there is something new to draw
    drawn().stage.reset()
    drag(50, 0)
    squeeze(10)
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
      [{view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}}, ['ArrowLeft', 'ArrowUp', '+', 'pinch', 'ArrowLeft']],
      // A wheel
      [{view: '2d', space: 'oklch', cut: {channel: 'l', at: 0.7}}, ['+', 'pinch', '+']],
      [{view: 'cie'}, ['ArrowLeft', '+', 'ArrowLeft']]
    ]) {
      const go = move => move === 'pinch' ? squeeze(-10) : press(move)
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
    same(drawn().scene.cut, {channel: 'h', at: 90, through: '', range: null, flip: false, all: false}, 'cut that is still drawn')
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

  async 'colors that are far away from others'() {
    // Everything fits, no matter how few of them there are, and nothing is moved to where it isn't
    const gamut = {type: 'gamut', gamut: 'prophoto'}
    for (const layers of [[{type: 'gamut'}, gamut], [{type: 'gamut'}, {...gamut, type: 'slice', channel: 'h', at: 23}]]) {
      await show({layers})
      const {fit: {hi}, solids, slices} = drawn()
      check(hi[0] > 1.4, `Chroma should go up to all that there is, not ${hi[0]}`)
      const {position} = [...solids, ...slices].find(s => s.layer.gamut === 'prophoto')
      let most = 0
      for (let i = 0; i < position.length; i += 3) {
        const [a, b] = drawn().fromScene(position.subarray(i, i + 3))
        most = Math.max(most, Math.hypot(a, b))
      }
      near(most, 1.485, 'highest chroma', 0.02)
    }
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

  async 'cut around the middle'() {
    // Everything that is pointed at on the wall of a tube has the same chroma, even if axes don't have the same scale
    const wall = (chroma, text) => {
      const {point: [a, b]} = drawn().pick(...drawn().view.project(drawn().toScene([0, 0, 0.6])))
      near(Math.hypot(a, b), chroma, text, 1e-3)
    }
    for (const scene of [{space: 'oklch'}, {space: 'oklab'}, {space: 'oklab', proportions: 'cube'}]) {
      const channel = scene.space === 'oklch' ? 'c' : 'chroma'
      await show({...scene, cut: {channel, at: 0.08}})
      await settle()
      wall(0.08, `${scene.space} with a single cut`)
      set(document.querySelector('#cut input[type="range"]'), 0.1)
      await settle()
      wall(state().cut.at, `${scene.space} after moving it`)
      set($('cut-range'), true)
      await settle()
      same(state().cut.range, [0, state().cut.at], 'range')
    }
    await show({layers: [{type: 'volume', channel: 'c', range: [0.03, 0.07]}]})
    wall(0.07, 'volume')
    await show({cut: {channel: 'c', through: 'oklch(0.5 0.09 30)'}})
    wall(0.09, 'cut through a color')
  },

  async 'change the range of a volume'() {
    await show({layers: [{type: 'gamut', opacity: 0.2}, {type: 'volume', channel: 'l'}]})
    const parts = () => [...document.querySelectorAll('#layers .span input')]
    const pull = (i, value) => {
      parts()[i].value = value
      parts()[i].dispatchEvent(new Event('input', {bubbles: true}))
    }
    const range = () => drawn().slices[0].at.range
    const at = () => drawn().slices[0].at
    same([state().layers[1].range, parts().length, has('Between', 'layers')], [null, 0, false], 'range to start with')
    // What is cut open can be pointed at
    const top = async lightness => {
      await settle()
      const [x, y] = drawn().view.project(drawn().toScene([0, 0, lightness]))
      near(drawn().pick(x, y).point[2], lightness, 'lightness that is pointed at', 0.01)
    }
    await top(0.5)

    // Without a range, it works like a slice, only that everything below is left as well
    set(document.querySelector('#layers .position input[type="range"]'), 0.6)
    same(at().at, 0.6, 'where it is drawn')
    await top(0.6)
    same(state().layers[1].at, 0.6, 'where it is cut')
    set(control('Flip', 'layers'), true)
    await until(() => at().flip, 'it is flipped')
    await settle()
    same(drawn().pick(...drawn().view.project(drawn().toScene([0, 0, 0.1]))), null, 'what is left below')
    set(control('Flip', 'layers'), false)
    set(control('Through', 'layers'), 'oklab(0.4 0 0)')
    await until(() => !at().flip && Math.abs(at().at - 0.4) < 1e-3, 'it goes through a color')
    await top(0.4)

    // A range starts out as the same
    control('Range', 'layers').focus()
    set(control('Range', 'layers'), true)
    await until(() => range(), 'it has a range')
    same([range(), has('At', 'layers'), document.activeElement.checked], [[0, 0.4], false, true], 'range that was added')
    pull(2, 0.7)
    same([range(), parts()[0].value], [[0, 0.7], '0; 0.7'], 'range that is drawn')
    await top(0.7)
    same(state().layers[1].range, [0, 0.7], 'range')
    // One doesn't go past the other
    pull(1, 0.9)
    check(range()[0] < 0.7 && range()[1] === 0.7, `It should stop at the other one, not be ${range()}`)

    // Unless they are hues, and those of another channel mean nothing
    set(control('Channel', 'layers'), 'h')
    await settle()
    same(state().layers[1].range, [0, 180], 'range of another channel')
    pull(1, 300)
    await settle()
    const [from, to] = state().layers[1].range
    near(from, 300, 'first hue', 0.5)
    near(to, 180, 'last hue', 0.5)
    same(drawn().slices[0].both, true, 'whether it is more than half')
    set(parts()[0], '20; 60')
    await settle()
    same(range(), [20, 60], 'range that was typed')
    parts().slice(1)
      .forEach((end, i) => near(Number(end.value), [20, 60][i], 'slider', 0.5))
    // Steps of one slider make no difference for the other end
    pull(1, 30)
    await settle()
    same(state().layers[1].range[1], 60, 'end that was not dragged')
    // What is in between can be taken out instead
    set(control('Flip', 'layers'), true)
    await until(() => at().flip, 'the range is flipped')
    // It is only cut once it is drawn
    await settle()
    same(drawn().slices[0].both, true, 'whether what is in between is gone')
    // Without any values, it is cut once again
    set(parts()[0], '')
    await until(() => !range(), 'it has no range')
    same([has('At', 'layers'), control('Range', 'layers').checked], [true, false], 'controls without a range')
    set(control('Range', 'layers'), true)
    await until(() => range(), 'it has a range again')
    set(control('Space'), 'oklab')
    await settle()
    same([state().layers[1].channel, state().layers[1].range], ['l', null], 'volume in another space')
  },

  async 'call things the same'() {
    const named = () => [
      $('cut-title').textContent,
      document.querySelector('#layers .toggle').textContent,
      control('Style', 'layers').selectedOptions[0].text
    ]
    await show({layers: [{type: 'gamut', style: 'cloud'}]})
    same(named(), ['Cut', 'gamut · srgb · cloud', 'cloud'], 'names in 3D')
    set(control('View'), '2d')
    await settle()
    same(named(), ['Cut', 'gamut · srgb · fill', 'fill'], 'names in 2D')
  },

  async 'limit an area'() {
    const layers = [{type: 'gamut', color: 'gray', opacity: 0.3}, {type: 'area'}]
    await show({view: '2d', space: 'oklch', cut: {channel: 'h', at: 30}, layers})
    const parts = () => [...document.querySelectorAll('#layers .span input')]
    const pull = (i, value) => {
      parts()[i].value = value
      parts()[i].dispatchEvent(new Event('input', {bubbles: true}))
    }
    const ranges = () => state().layers[1].ranges
    const data = () => drawn().sheet.fills.find(f => f.solid.layer.type === 'area').data
    const ends = d => {
      const values = [...data()].filter((_, i) => i % 6 === d)
      return [Math.min(...values), Math.max(...values)]
    }
    same([ranges(), parts().length, has('Limit c', 'layers'), has('Limit h', 'layers')], [{}, 0, true, false], 'limits')

    // Only what is shown can be limited, and each channel on its own
    control('Limit l', 'layers').focus()
    set(control('Limit l', 'layers'), true)
    await settle()
    same([ranges(), parts().length, document.activeElement.checked], [{l: [0.25, 0.75]}, 3, true], 'first limit')
    set(control('Limit c', 'layers'), true)
    await settle()
    same([Object.keys(ranges()), parts().length], [['l', 'c'], 6], 'both limits')
    ends(1).forEach((v, i) => near(v, [0.25, 0.75][i], 'lightness that is drawn', 1e-3))

    // Dragging doesn't need anything else, and one end stops at the other
    pull(1, 0.1)
    pull(2, 0.12)
    await settle()
    same(ranges().c, [0.1, 0.12], 'range that was dragged')
    ends(0).forEach((v, i) => near(v, [0.1, 0.12][i], 'chroma that is drawn', 1e-3))
    pull(1, 0.2)
    await settle()
    check(ranges().c[0] < 0.12 && ranges().c[1] === 0.12, `It should stop at the other one, not be ${ranges().c}`)
    set(parts()[0], '0.05; 0.1')
    await settle()
    ends(0).forEach((v, i) => near(v, [0.05, 0.1][i], 'chroma that was typed', 1e-3))
    near(Number(parts()[1].value), 0.05, 'slider', 1e-3)
    set(parts()[0], '0.1; 0.05')
    await settle()
    check($('layers').textContent.includes('from the lowest to the highest'), 'It should say what is wrong')
    set(parts()[0], '0.05; 0.1')
    await settle()

    // What is held by another slice isn't shown, but still there once it is
    set($('cut-channel'), 'l')
    await settle()
    same([has('Limit l', 'layers'), has('Limit h', 'layers'), has('Limit c', 'layers')], [false, true, true], 'others')
    same([ranges().l, ranges().c], [[0.25, 0.75], [0.05, 0.1]], 'what is kept')
    // Hues go around
    set(control('Limit h', 'layers'), true)
    await settle()
    set(parts()[0], '330; 90')
    await settle()
    same(ranges().h, [330, 90], 'hues')
    check(ends(0)[0] > -1e-3, 'Only hues on the right should be drawn')

    // Without a value, there is no limit
    set(parts()[0], '')
    await settle()
    same([ranges().h, control('Limit h', 'layers').checked], [undefined, false], 'limit that is gone')
    set(control('Limit c', 'layers'), false)
    await settle()
    same(Object.keys(ranges()), ['l'], 'limit that was turned off')
    set(control('Space'), 'oklab')
    await settle()
    same(ranges(), {}, 'limits in another space')
    set($('cut-channel'), 'hue')
    await settle()
    set(control('Limit chroma', 'layers'), true)
    await settle()
    check(ranges().chroma[1] > ranges().chroma[0], 'Chroma should have a limit')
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

  async 'make the controls wider'() {
    await show({})
    const edge = $('widen')
    const width = () => $('panel').offsetWidth
    const saved = () => localStorage.getItem('explorer-width')
    const type = key => edge.dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true}))
    if (window.innerWidth <= 760) {
      check(!edge.checkVisibility(), 'There is no room for it')
      return
    }
    // Synthetic pointers can't be captured
    edge.setPointerCapture = () => {}
    const at = window.innerWidth - width() - 2
    const send = (name, x) => edge.dispatchEvent(new PointerEvent(name, {clientX: x, button: 0}))
    const most = Math.max(340, window.innerWidth * 0.6)
    same(width(), 340, 'width')
    send('pointerdown', at)
    send('pointermove', at - 40)
    near(width(), Math.min(380, most), 'width while it is dragged', 1)
    send('pointermove', 0)
    near(width(), most, 'width, which has to leave some room', 1)
    near($('view').clientWidth, window.innerWidth - width(), 'room that is left', 1)
    send('pointermove', window.innerWidth)
    same(width(), 340, 'width, which is never less than usual')
    send('pointermove', at - 40)
    send('pointerup', at - 40)
    const wide = width()
    near(parseFloat(saved()), wide, 'what is remembered', 1)
    send('pointermove', at - 90)
    same(width(), wide, 'width after letting go')
    type('ArrowRight')
    near(width(), Math.max(340, wide - 20), 'width after using a key', 1)
    same(edge.ariaValueNow, String(width()), 'value')
    // There is nothing to change while they are hidden
    $('fold').click()
    check(!edge.checkVisibility(), 'It should be hidden as well')
    $('fold').click()
    edge.dispatchEvent(new MouseEvent('dblclick'))
    same([saved(), edge.ariaValueNow], ['', '340'], 'width after a reset')
    delete edge.setPointerCapture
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
    let edge = control('Edge', 'layers')
    edge.click()
    await until(() => say().includes('Nothing is set'), 'it says that there is nothing')
    same(state(), before, 'scene')
    // What is shown can be used as it is, in the space that is selected
    const take = element.querySelector('button')
    check(take.checkVisibility(), 'It should offer to use that color')
    select.value = 'oklab'
    select.dispatchEvent(new Event('change', {bubbles: true}))
    await until(() => element.querySelector('.rows').dataset.space === 'oklab', 'it is in Oklab')
    check(take.checkVisibility(), 'It should still offer it')
    same(state(), before, 'scene after selecting another space')
    const seen = values()
    take.click()
    await until(() => state().layers[0].edge.startsWith('oklab('), 'it is used')
    check(!take.checkVisibility() && !say().includes('Nothing is set'), 'It should not offer it anymore')
    // Text is rounded
    values().forEach((v, i) => near(Number(v), Number(seen[i]), 'value that was used', 1e-5))
    check(element.contains(document.activeElement), 'It should still be possible to use the keyboard')
    await settle()
    $('undo').click()
    await settle()
    same(state(), before, 'scene after undoing it')
    control('Edge', 'layers').click()
    await until(() => take.checkVisibility(), 'it offers it again')
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}))
    check(element.hidden, 'It should be closed')
    edge = control('Edge', 'layers')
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
        const {top, bottom} = $('layers').lastElementChild.querySelector('header').getBoundingClientRect()
        check(top > -1 && bottom < window.innerHeight + 1, `${name} should be in sight once it is added`)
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

  async 'layers that are not shown'() {
    const types = () => state().layers.map(l => l.type)
    const shown = () => [...document.querySelectorAll('#layers .toggle strong')].map(e => e.textContent)
    const listed = () => [...document.querySelectorAll('#away-list strong')].map(e => e.textContent)
    const layers = ['gamut', 'interpolate', 'colors', 'interpolate', 'gamut-map'].map(type => ({type}))
    layers[1].colors = ['red', 'blue']
    layers[3].colors = ['lime', 'white']
    await show({view: 'channels', layers})
    same(shown(), ['interpolate', 'interpolate'], 'layers')
    same($('away-toggle').textContent, '3 layers not shown in this view', 'summary')
    check(!$('away-list').checkVisibility(), 'They should be out of the way')
    $('away-toggle').click()
    same([$('away-list').checkVisibility(), $('away-toggle').ariaExpanded], [true, 'true'], 'list')
    same(listed(), ['gamut', 'colors', 'gamut-map'], 'layers that are not shown')
    check(document.querySelector('#away-list li').title.startsWith('Not shown'), 'It should tell why')

    // Everything that is done to those that are shown leaves the others where they are
    const key = document.querySelectorAll('#layers .handle')[0]
    key.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', cancelable: true}))
    await settle()
    same(types(), layers.map(l => l.type), 'types after moving one')
    same([1, 3].map(i => state().layers[i].colors[0]), ['lime', 'red'], 'order')
    document.querySelectorAll('#layers .duplicate')[1].click()
    await settle()
    same(types(), ['gamut', 'interpolate', 'colors', 'interpolate', 'interpolate', 'gamut-map'], 'types with a duplicate')
    check(document.activeElement === document.querySelectorAll('#layers .toggle')[2], 'It should go to the duplicate')
    document.querySelectorAll('#layers .remove')[0].click()
    await settle()
    same(types(), ['gamut', 'colors', 'interpolate', 'interpolate', 'gamut-map'], 'types after removing one')

    // One of them, or all
    document.querySelectorAll('#away-list .remove')[1].click()
    await settle()
    same(types(), ['gamut', 'interpolate', 'interpolate', 'gamut-map'], 'types without the colors')
    $('away-remove').click()
    await settle()
    same(types(), ['interpolate', 'interpolate'], 'types that are left')
    check($('away').hidden, 'There should be nothing to tell')
    $('undo').click()
    await settle()
    same(types(), ['gamut', 'interpolate', 'interpolate', 'gamut-map'], 'types after undoing it')

    // They are back where they can be shown
    set(control('View'), '2d')
    await until(() => drawn().scene.view === '2d', '2D is shown')
    await settle()
    const names = ['gamut', 'interpolate 1', 'interpolate 2', 'gamut-map']
    same([shown(), $('away').hidden], [names, true], 'layers in 2D')
    $('away-toggle').click()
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

  async 'name layers'() {
    const layers = [{type: 'gamut'}, {type: 'gamut'}, {type: 'gamut', gamut: 'rec2020'}, {type: 'colors', colors: ['red']}]
    await show({space: 'oklab', layers})
    const boxes = () => [...document.querySelectorAll('#layers .layer')]
    const names = () => boxes().map(b => b.querySelector('.toggle').textContent)
    const type = key => document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true})
    )
    same(names(), ['gamut 1 · srgb · solid', 'gamut 2 · srgb · solid', 'gamut · rec2020 · solid', 'colors · red'], 'names')
    same(boxes()[1].querySelector('.remove').ariaLabel, 'Remove gamut 2', 'label')

    // Use the pencil
    boxes()[1].querySelector('.rename').click()
    same(document.activeElement.placeholder, 'gamut', 'placeholder')
    document.activeElement.value = ' Monitor '
    type('Enter')
    await settle()
    same(names().slice(0, 2), ['gamut · srgb · solid', 'Monitor · gamut · srgb · solid'], 'names with a title')
    same(state().layers.map(l => l.title), ['', 'Monitor', '', ''], 'titles')
    check(document.activeElement === boxes()[1].querySelector('.toggle'), 'It should still be in use')

    // Select it twice, and change your mind
    boxes()[1].querySelector('.toggle').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))
    document.activeElement.value = 'Nope'
    type('Escape')
    same(names()[1], 'Monitor · gamut · srgb · solid', 'name that was kept')

    // Going elsewhere keeps it, and what was used for that still works
    boxes()[2].querySelector('.rename').click()
    document.activeElement.value = 'TV'
    const other = boxes()[3].querySelector('header input')
    const input = document.activeElement
    other.focus()
    if (input.isConnected) {
      // Firefox doesn't tell if its window isn't in use
      input.dispatchEvent(new FocusEvent('blur'))
    }
    other.click()
    await settle()
    same([state().layers[2].title, state().layers[3].visible], ['TV', false], 'title, and a layer that was hidden')

    // Without a title, it is numbered again
    boxes()[1].querySelector('.rename').click()
    document.activeElement.value = ''
    type('Enter')
    await settle()
    same(names().slice(0, 2), ['gamut 1 · srgb · solid', 'gamut 2 · srgb · solid'], 'names without a title')
    $('undo').click()
    await settle()
    same(names()[1], 'Monitor · gamut · srgb · solid', 'name after undoing it')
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
    // The first two go all the way to the last tick on every side, others end somewhere in between
    const spaces = [
      ['srgb', 'srgb', 0.01],
      ['hsl', 'srgb', 0.01],
      ['srgb', 'display-p3', 0.03],
      ['lab-d65', 'srgb', 0.03],
      ['oklch', 'srgb', 0.03],
      ['hct', 'srgb', 0.03],
      ['okhsv', 'srgb', 0.03]
    ]
    for (const [space, gamut, slack] of spaces) {
      await show({space, layers: [{type: 'gamut', gamut}]})
      const {position} = drawn().solids[0]
      const {stage, fit: {ends, steps, kind}} = drawn()
      for (const [d, [low, high]] of stage.edges().entries()) {
        const name = `${gamut} in ${space}, ${d}`
        const ticks = stage.ticks(d)
        check(ticks.length > 1, `${name}, there should be more than one tick`)
        ticks.map(t => t / steps[d]).forEach(n => near(n, Math.round(n), `${name}, whole steps`, 1e-4))
        check(ticks[0] >= ends[d][0] - 1e-4 && ticks.at(-1) <= ends[d][1] + 1e-4, `${name}, ticks have to be inside`)
        if (kind === 'polar' && d < 2) {
          // Wheels are as large as what is furthest from their axis, wherever that is
          const far = position.reduce((a, v, i) => i % 3 ? a : Math.max(a, Math.hypot(v, position[i + 1]) || 0), 0)
          near(high - far, 0.08, `${name}, outside`, slack)
          near(low, -high, `${name}, other side`, 1e-6)
          continue
        }
        const values = position.filter((v, i) => i % 3 === d && !Number.isNaN(v))
        near(values.reduce((a, b) => Math.min(a, b)) - low, 0.08, `${name}, below`, slack)
        near(high - values.reduce((a, b) => Math.max(a, b)), 0.08, `${name}, above`, slack)
      }
    }
  },

  async 'every ring has a number'() {
    for (const [space, name, rings] of [['oklch', 'c', ['0.1', '0.2', '0.3']], ['hsv', 's', ['25', '50', '75', '100']]]) {
      for (const azimuth of [0, 100, 200, 290]) {
        await show({space, camera: {azimuth}})
        const {stage, view: {project}} = drawn()
        const signs = stage.signs()
        // What they are for is after the last one
        const axis = signs.slice(-rings.length - 1)
        same(axis.map(s => s.text), [...rings, name], `rings of ${space}`)
        same(signs.filter(s => s.text === name).length, 1, `names in ${space}`)
        for (const {text, point: at} of axis) {
          // Halfway between two hues, which are 30 degrees apart
          const hue = Math.atan2(at[1], at[0]) * 180 / Math.PI
          near((hue + 360) % 30, 15, `hue of ${text} at ${azimuth}`, 0.01)
          // In front of the middle, and to the right of it
          const [x, y] = project(at)
          const [middle, level] = project([0, 0, at[2]])
          check(x > middle && y > level, `${text} should be at the front right at ${azimuth}`)
        }
      }
      // They are in the same place in 2D
      await show({view: '2d', space})
      const {stage} = drawn()
      const [ox, oy] = stage.place([0, 0])
      check(stage.rings.length > 1, `${space} should have rings in 2D`)
      for (const [text, x, y] of stage.rings) {
        near(Math.atan2(y - oy, x - ox) * 180 / Math.PI, 45, `direction of ${text} in 2D`, 0.01)
        near(Math.hypot(x - ox, y - oy), stage.place([Number(text), 0])[0] - ox, `distance of ${text} in 2D`, 0.5)
      }
    }
  },

  async 'numbers of rings fade to the next place'() {
    const names = () => {
      const signs = drawn().stage.signs()
      return signs.filter(s => s.text === 'c').map(s => s.level)
    }
    // They go somewhere else right before 17 degrees
    await show({space: 'oklch', camera: {azimuth: 18}})
    same(names(), [1], 'at first')
    const box = control('Azimuth')
    set(box, 19)
    await frames()
    same(names(), [1], 'in the same place')
    const seen = []
    set(box, 16)
    await until(() => {
      const levels = names()
      seen.push(levels)
      return seen.some(s => s.length > 1) && levels.length === 1
    }, 'only the next place is left')
    for (const levels of seen.filter(s => s.length > 1)) {
      near(levels[0] + levels[1], 1, 'both of them together')
    }
    same(names(), [1], 'in the end')
    check(!drawn().fading, 'It should be done')
    // Something new is not on its way from anywhere
    await show({space: 'oklch', camera: {azimuth: 50}})
    same(names(), [1], 'in another scene')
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
    check(drawn().solids[0].sides[0].capData?.length, 'It should be filled in')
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

  async 'cut out a range'() {
    await show({space: 'oklch', layers: [{type: 'gamut'}], cut: {channel: 'l', at: 0.6}})
    const range = () => drawn().scene.cut.range
    const ends = () => [...document.querySelectorAll('#cut .span input')]
    const top = lightness => {
      const [x, y] = drawn().view.project(drawn().toScene([0, 0, lightness]))
      near(drawn().pick(x, y).point[2], lightness, 'lightness that is pointed at', 0.01)
    }
    set(control('Range'), true)
    await settle()
    // It starts out as what the cut left
    same([range(), has('At')], [[0, 0.6], false], 'range to start with')
    top(0.6)
    const pull = (i, value) => {
      ends()[i].value = value
      ends()[i].dispatchEvent(new Event('input', {bubbles: true}))
    }
    pull(2, 0.8)
    pull(1, 0.3)
    await settle()
    same([range(), state().cut.range, ends()[0].value], [[0.3, 0.8], [0.3, 0.8], '0.3; 0.8'], 'range that was dragged')
    top(0.8)
    set(control('Flip'), true)
    await settle()
    same([drawn().stage.cut.both, state().cut.flip], [true, true], 'whether what is in between is gone')
    // What makes no sense is not used
    set(ends()[0], '0.8; 0.3')
    same([state().cut.range, ends()[0].value], [[0.3, 0.8], '0.3; 0.8'], 'range that goes the wrong way')

    // Hues go around, and another channel has a range of its own
    set(control('Where'), 'h')
    await settle()
    same(range(), [0, 180], 'range of another channel')
    set(ends()[0], '330; 90')
    await settle()
    same(range(), [330, 90], 'range that goes past where hues start over')
    // In between of them is what is missing, which is what is looked at
    near(state().camera.azimuth, 30, 'where it is seen from', 0.1)

    // In 2D, there is only one slice
    set(control('View'), '2d')
    await until(() => drawn().scene.view === '2d', '2D is shown')
    await settle()
    same([has('Range'), has('At')], [false, true], 'controls in 2D')
    set(control('View'), '3d')
    await until(() => drawn().scene.view === '3d', '3D is shown')
    await settle()
    same(state().cut.range, [330, 90], 'range after going to 2D and back')
    set(control('Range'), false)
    await settle()
    same([state().cut.range, has('At')], [null, true], 'cut without a range')
  },

  async 'have the axis of a wheel on top'() {
    await show({view: '2d', space: 'oklch', cut: {channel: 'l', at: 0.7}})
    const name = 'Axis on top'
    const image = id => $(id).toDataURL()
    const [under, over] = ['under', 'over'].map(image)
    same([has(name, 'cut'), control(name).checked], [true, false], 'option')
    set(control(name), true)
    await settle()
    same(state().plane['axis-on-top'], true, 'plane')
    check(image('under') !== under && image('over') !== over, 'It should have moved')
    // It is only there if there are rings
    control('Even').focus()
    set(control('Even'), true)
    await settle()
    check(!has(name, 'cut'), 'An even wheel has none')
    check(document.activeElement === control('Even'), 'It should still be in use')
    set(control('Even'), false)
    await settle()
    check(has(name, 'cut'), 'It should be back')
    set(control('Polar'), false)
    await settle()
    check(!has(name, 'cut'), 'It is not a wheel')
  },

  async 'an even wheel is round'() {
    // Close to blue, the edge of this gamut goes almost straight outward, and hues even leave it and come back
    const layers = [{type: 'gamut', gamut: 'rec2020'}]
    const cut = {channel: 'l', at: 0.334}
    await show({view: '2d', space: 'oklch', cut, plane: {even: true}, layers})
    for (const at of [0.334, 0.3, 0.45, 0.7]) {
      set(document.querySelector('#cut input[type="range"]'), at)
      await settle()
      const {fills: [{data}]} = drawn().sheet
      const ends = Array.from({length: data.length / 6}, (_, i) => Math.hypot(data[i * 6], data[i * 6 + 1]))
      near(ends.reduce((a, b) => Math.max(a, b)), 1, `how far out it goes at ${at}`, 1e-5)
    }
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

  async 'load from a link'() {
    const gist = 'https://gist.githubusercontent.com/me/1a2b/raw'
    for (const [link, expected] of [
      ['https://gist.github.com/me/1a2b', gist],
      ['https://gist.github.com/me/1a2b#file-scene-json', gist],
      ['https://gist.github.com/me/1a2b/raw/3c/scene.json', `${gist}/3c/scene.json`],
      ['https://github.com/me/it/blob/main/a/b.json', 'https://raw.githubusercontent.com/me/it/main/a/b.json'],
      [gist, gist],
      ['https://example.com/blob/scene.json?a=1', 'https://example.com/blob/scene.json?a=1']
    ]) {
      same(direct(link), expected, link)
    }

    await show({space: 'oklab'})
    const before = $('json').value
    const {fetch: usual} = window
    const asked = []
    const there = {
      'https://example.com/scene.json': () => new Response('{"title": "linked", "detail": "draft", "space": "srgb"}'),
      'https://example.com/page': () => new Response('<html>'),
      'https://example.com/wrong': () => new Response('{"space": "nope"}'),
      'https://example.com/broken': () => new Response('', {status: 500}),
      'https://example.com/private': () => { throw new TypeError('Failed to fetch') }
    }
    window.fetch = async (path, options) => {
      if (!path.startsWith('https:')) {
        return usual(path, options)
      }
      asked.push([path, options.credentials])
      return there[path] ? there[path]() : new Response('', {status: 404})
    }
    try {
      $('from-link').click()
      await until(asking, 'it asks for a link')
      same($('dialog-label').textContent, 'Link', 'label')
      check($('dialog-submit').disabled, 'It should need a link')
      for (const [link, expected] of [
        ['scene.json', 'not a link'],
        ['file:///scene.json', 'not a link'],
        ['https://example.com/gone', 'nothing at this link'],
        ['https://example.com/page', 'not JSON'],
        ['https://example.com/wrong', "'space' cannot be 'nope'"],
        ['https://example.com/broken', '500'],
        ['https://example.com/private', 'does not let other pages']
      ]) {
        fill(link)
        agree()
        await until(() => $('dialog-problem').textContent.includes(expected), `it says what is wrong with ${link}`)
        same($('json').value, before, 'scene')
      }
      fill(' https://example.com/scene.json ')
      agree()
      await until(() => state().title === 'linked' && drawn().scene.title === 'linked', 'it is loaded')
    } finally {
      window.fetch = usual
    }
    same(asked.length, 6, 'how often it asked')
    same(asked.at(-1), ['https://example.com/scene.json', 'omit'], 'what it asked for')
    same(state().space, 'srgb', 'space')
    await until(() => !$('dialog').open, 'it is gone')
    await settle()
    $('undo').click()
    await until(() => $('json').value === before, 'it is undone')
    await settle()
  },

  async 'copy a command'() {
    // Everything that could mean something to what it is pasted into
    const title = 'It\'s "100%" of $HOME `~` \\ \\" %PATH% !x! ^ & | < > é ° 😀\n\'@\nSCENE'
    await show({})
    $('json').value = JSON.stringify({...state(), title})
    const copied = {}
    let text = ''
    const {clipboard} = navigator
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: v => { text = v }}})
    try {
      const choose = async button => {
        $('copy').click()
        check($('shells').matches(':popover-open'), 'It should offer them')
        text = ''
        button.click()
        await until(() => $('status').textContent, 'it says something')
        check(!$('shells').matches(':popover-open'), 'It should be gone')
      }
      const buttons = [...$('shells').querySelectorAll('button')]
      for (const button of buttons) {
        await choose(button)
        check(text.includes('node src/cli.js render - -o '), text)
        copied[button.textContent] = text
      }
      same(Object.keys(copied), ['Bash, Zsh', 'PowerShell', 'Command Prompt'], 'shells')
      // Those are tried by `window.test.js`, but not every computer has all of these shells
      for (const command of Object.values(copied)) {
        same(JSON.parse(command.slice(command.indexOf('{'), command.lastIndexOf('}') + 1)).title, title, 'title')
        check(/^[\n -~]*$/.test(command), 'It should be nothing but ASCII')
      }
      check(/^echo [^\n%!^&<>]* \| [^\n|]*\n$/.test(copied['Command Prompt']), copied['Command Prompt'])
      await post('/copied', {title, copied})
      $('json').value = JSON.stringify({title: 'x'.repeat(9000)})
      await choose(buttons[2])
      same(text, '', 'one that is too long')
      check($('status').textContent.includes('too long'), $('status').textContent)
      $('json').value = '{'
      await choose(buttons[0])
      same(text, '', 'one that is not JSON')
    } finally {
      Object.defineProperty(navigator, 'clipboard', {configurable: true, value: clipboard})
    }
    await show({})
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
    // Icons have to say what they do, and to which file
    const told = [...$('steps').querySelectorAll('button')].map(b => b.title.replace(/ \(.*\)$/, ''))
    same(told, ['Save to first.json', 'Save scene as…', 'Save image', 'Undo', 'Redo'], 'what the buttons do')
    check([...$('steps').querySelectorAll('button')].every(b => b.ariaLabel), 'They should have a name')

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

  async 'layers of a new scene go with the view'() {
    careless = true
    const types = () => state().layers.map(l => l.type)
    const go = async view => {
      set(control('View'), view)
      await until(() => drawn().scene.view === view, `${view} is shown`)
      await settle()
    }
    await show({})
    set($('open'), '')
    await until(() => $('open').value === '' && !state().title, 'there is a new scene')
    await settle()
    const start = state().layers
    same(types(), ['gamut', 'gamut'], 'layers of a new scene')
    for (const [view, type] of [['mapping', 'gamut-sweep'], ['contrast', 'contrast'], ['channels', 'interpolate']]) {
      await go(view)
      same(types(), [type], `layers of ${view}`)
      check($('away').hidden, 'There should be nothing that is not shown')
      check(drawn().scene.layers.length === 1 && !errors().length, `There should be something in ${view}`)
    }
    // It is a part of changing the view
    $('undo').click()
    await settle()
    same([state().view, types()], ['contrast', ['contrast']], 'what it was before')
    await go('cie')
    same(state().layers, start, 'layers after coming back')

    // Once something is changed, it is up to whoever did
    set(control('Gamut', 'layers'), 'a98rgb')
    await settle()
    await go('mapping')
    same(types(), ['gamut', 'gamut'], 'layers that were changed')
    check(!$('away').hidden, 'It should tell that they are not shown')
    // Having none is a change as well
    $('away-remove').click()
    await settle()
    await go('contrast')
    same(types(), [], 'layers after removing all of them')

    // This is only about scenes that have no file
    await show({layers: start})
    await saveOver('starter')
    await go('contrast')
    same(types(), ['gamut', 'gamut'], 'layers of a file')
  },

  async 'leave out layers when saving'() {
    const types = () => state().layers.map(l => l.type)
    const question = () => $('dialog-name').hidden ? $('dialog-title').textContent : ''
    const name = () => $('open').selectedOptions[0].text
    const quiet = async () => {
      await until(() => !$('dialog').open, 'it is gone')
      await until(() => !$('status').textContent, 'it stops saying so')
      await settle()
    }
    const saved = async () => {
      // It only says so once everything is drawn again, which can take longer than the question takes to be gone
      await until(() => $('status').textContent.startsWith('Saved'), 'it is saved')
      await quiet()
    }
    const ask = async (id = 'save-as') => {
      await until(() => !$('dialog').open, 'nothing else is asked')
      $(id).click()
      await until(asking, 'it asks')
    }
    const finish = async (file, id = '') => {
      if (id) {
        // What it is about comes before the name
        $(id).click()
        await until(() => asking() && !question(), 'it asks for a name')
      }
      fill(file)
      $('status').textContent = ''
      agree()
      await until(() => $('dialog-problem').textContent || !asking(), 'it is saved, or already there')
      if (asking()) {
        agree()
      }
      await saved()
    }
    const answer = async id => {
      $('status').textContent = ''
      $(id).click()
      await (id === 'dialog-cancel' ? quiet() : saved())
    }
    const saves = async why => {
      // Save it without being asked
      $('status').textContent = ''
      $('save-scene').click()
      await until(() => asking() || $('status').textContent.startsWith('Saved'), 'it is saved')
      check(!$('dialog').open, `It should not ask ${why}`)
      await quiet()
    }
    const go = async view => {
      set(control('View'), view)
      await until(() => drawn().scene.view === view, `${view} is shown`)
      await settle()
    }
    const layers = [{type: 'gamut'}, {type: 'interpolate'}, {type: 'colors', visible: false}, {type: 'gamut-map'}]
    const all = layers.map(l => l.type)

    // Only if there is something to leave out
    await show({layers})
    await ask()
    check(!question() && $('dialog-other').hidden, 'All of them are shown')
    $('dialog-cancel').click()
    // If that is everything, there would be nothing left, so that is not what is suggested
    await show({view: 'contrast', layers})
    await ask()
    same(question(), 'Keep 3 layers not shown in this view?', 'question about everything')
    same([$('dialog-submit').textContent, $('dialog-other').textContent], ['Keep', 'Leave out'], 'what is suggested')
    check($('dialog-about').textContent.startsWith('No layer is shown'), 'It should tell what that means')
    await answer('dialog-cancel')
    same(types(), all, 'layers without an answer')
    await ask()
    await finish('full', 'dialog-submit')
    same(types(), all, 'layers that nobody wanted to lose')
    await saves('about what was kept')
    // Another file is something else
    await ask()
    check(question(), 'It should ask again for a copy')
    await finish('empty', 'dialog-other')
    same(types(), ['colors'], 'layers that are left, as they are hidden')
    $('undo').click()
    await settle()
    same(types(), all, 'layers that are back')

    await show({view: 'channels', layers})
    await ask()
    same(question(), 'Keep 2 layers not shown in this view?', 'question')
    same([$('dialog-submit').textContent, $('dialog-other').textContent], ['Leave out', 'Keep'], 'what is suggested')
    await finish('lean', 'dialog-submit')
    // What was hidden on purpose stays
    same(types(), ['interpolate', 'colors'], 'layers that are left')
    same(name(), 'lean', 'there is nothing to save')
    same(drawn().scene.layers.length, 2, 'layers that are drawn')
    $('undo').click()
    await settle()
    same([types(), name()], [all, '● lean'], 'layers after undoing it')

    // They are not in the file, so putting them there is something else
    await ask('save-scene')
    same($('dialog-title').textContent, 'Keep 2 layers not shown in this view?', 'question')
    await answer('dialog-cancel')
    same([types(), name()], [all, '● lean'], 'layers without an answer')
    await ask('save-scene')
    await answer('dialog-other')
    same([types(), name()], [all, 'lean'], 'layers that were kept')
    await saves('again')

    // Neither looking at something else, nor what a layer is like, makes a difference
    await go('3d')
    set(control('Thickness', 'layers'), 2)
    await settle()
    await go('channels')
    await saves('about layers that were changed')
    $('apply').click()
    await settle()
    await saves('about the same layers')

    // One that is new does, even if another one is gone. Only that one is left out.
    await go('3d')
    document.querySelector('#layers .remove').click()
    await settle()
    await go('contrast')
    set($('add'), 'contrast')
    await settle()
    await go('channels')
    await ask('save-scene')
    same($('dialog-title').textContent, 'Keep 1 layer not shown in this view?', 'question about a new layer')
    await answer('dialog-submit')
    same([types(), name()], [['interpolate', 'colors', 'gamut-map'], 'lean'], 'layers without the new one')

    // So does another view
    await go('contrast')
    await go('channels')
    await saves('after looking at another view')
    await go('mapping')
    await ask('save-scene')
    await answer('dialog-submit')
    same([types(), name()], [['interpolate', 'colors', 'gamut-map'], 'lean'], 'layers that were kept with another view')
    await go('channels')
    await ask('save-scene')
    await answer('dialog-submit')
    same(types(), ['interpolate', 'colors'], 'layers that are left with another view')

    // A new scene has no file, so saving it asks about that first, and then for a name
    careless = true
    set($('open'), '')
    await until(() => $('open').value === '' && state().title === '', 'a new scene is open')
    await settle()
    careless = false
    const opacity = control('Opacity', 'layers')
    set(opacity, 0.5)
    await settle()
    await go('mapping')
    set($('add'), 'gamut-sweep')
    await settle()
    const {length} = types()
    await ask('save-scene')
    same(question(), `Keep ${length - 1} layers not shown in this view?`, 'question for a new scene')
    await finish('full', 'dialog-submit')
    same([types(), name()], [['gamut-sweep'], 'full'], 'layers of a new scene')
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

  async 'go back to the initial view'() {
    careless = true
    const home = $('home')
    const save = async scene => {
      await show(scene)
      await saveOver('flat')
      await until(() => !$('status').textContent, 'it stops saying so')
      await settle()
    }
    const camera = {azimuth: 50, elevation: 30, roll: 10, distance: 4, focus: '', offset: [0.2, 0, 0]}
    await save({space: 'oklab', camera})
    check(home.disabled, 'It was just saved like this')
    drag(40, 30)
    drag(40, 30, {shiftKey: true})
    scroll(100)
    set(control('Theme'), 'light')
    await settle()
    check(!home.disabled, 'It is seen from somewhere else')
    home.click()
    await settle()
    same([state().camera, state().theme], [camera, 'light'], 'camera, and what else was changed')
    // This is somewhere else in another space
    set(control('Space'), 'srgb')
    await settle()
    drag(40, 30, {shiftKey: true})
    await settle()
    home.click()
    await settle()
    same(state().camera, {...camera, offset: []}, 'camera in another space')

    // What is saved may only be a part of it, so it can also show everything
    const [x, y] = [[-0.1, 0.1], [-0.2, 0.2]]
    const ranges = () => [state().plane.x, state().plane.y, state().plane.stretch]
    await save({view: '2d', space: 'oklab', cut: {channel: 'l', at: 0.7}, plane: {x, y, stretch: true}})
    drag(60, 40)
    await settle()
    check(home.title.startsWith('Back'), home.title)
    home.click()
    await settle()
    same(ranges(), [x, y, true], 'ranges')
    check(home.title.startsWith('Show everything'), home.title)
    home.click()
    await settle()
    same(ranges(), [null, null, false], 'ranges after doing it again')
    $('scene').dispatchEvent(new MouseEvent('dblclick', {bubbles: true}))
    await settle()
    same(ranges(), [x, y, true], 'ranges after a double-click')
    // These are other axes
    set(control('Hold'), 'a')
    await settle()
    check(home.disabled, 'Everything is shown')
    drag(60, 40)
    await settle()
    home.click()
    await settle()
    same(ranges(), [null, null, false], 'ranges of another slice')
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
  // Nothing was drawn yet, as there was something wrong with it
  await until(() => drawn()?.scene, 'there is something to see')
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
