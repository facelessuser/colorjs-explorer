// The window: controls that edit a scene, or, when asked to render, a page that nobody sees and that draws what it is given

import {ask, begins, numbers} from '/backend.js'
import {css} from '/common.js'
import {askName, askSure} from '/dialog.js'
import {enclose, outline} from '/marquee.js'
import {readLink} from '/link.js'
import {Picker} from '/picker.js'
import {Renderer} from '/renderer.js'
import {aim, angles, faced, swing} from '/spatial.js'

const $ = id => document.getElementById(id)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

let info = null
let renderer = null
let picker = null

// ---- Getting what is needed to draw ----

function recall(saved, most, key, get) {
  // Only get what isn't there yet, and keep the most recent
  const found = saved.get(key)
  if (found) {
    return found
  }
  const promise = get()
  saved.set(key, promise)
  promise.catch(() => saved.delete(key))
  if (saved.size > most) {
    saved.delete(saved.keys().next().value)
  }
  return promise
}

const models = new Map()

function model(scene, index, inside) {
  // The inside of a solid is only of interest if something reveals it

  const layer = scene.layers[index]
  const full = inside || layer.style === 'cloud' || (faced(layer) && Boolean(scene.cut.channel))
  const key = [
    scene.space,
    layer.gamut,
    layer.within,
    layer.peak,
    scene.display,
    scene.fit,
    JSON.stringify(scene['fit-options']),
    scene.detail
  ].join('|')
  // One that has an inside is good for everything
  return models.get(`${key}|true`) || recall(models, 24, `${key}|${full}`, async () => {
    const values = await numbers('/model', {scene, layer: index, full})
    const half = values.length / 2
    const [position, color] = [values.slice(0, half), values.slice(half)]
    // Points that couldn't be resolved borrow from their neighbor
    for (let i = 0; i < half; i++) {
      if (!Number.isFinite(position[i])) {
        position[i] = i > 2 ? position[i - 3] : 0
        color[i] = i > 2 ? color[i - 3] : 0.5
      }
    }
    return {position, color, full}
  })
}

const surfaces = new Map()

function surround(scene, index, options) {
  // Get every surface of a layer, all of which are solids of their own
  return recall(surfaces, 24, JSON.stringify(options), async () => {
    const values = await numbers('/model', {scene, layer: index})
    const {grid, surfaces: {length: count}} = options
    const half = values.length / 2
    const size = half / count
    return Array.from({length: count}, (_, i) => ({
      position: values.slice(i * size, (i + 1) * size),
      color: values.slice(half + i * size, half + (i + 1) * size),
      full: true,
      grid
    }))
  })
}

const mapped = new Map()

function mapColors(scene, index, field, quick) {
  // Get all the colors of a slice once they were mapped, which can be a rough version while something is dragged

  const key = `${JSON.stringify({...field.options, grid: null})}|${scene.detail}`
  const get = async () => {
    const values = await numbers('/mapped', {scene, layer: index, quick})
    const count = values.length / 5
    return {places: values.subarray(0, count * 2), color: values.subarray(count * 2)}
  }
  // A rough version isn't worth keeping
  return quick && !mapped.has(key) ? get() : recall(mapped, 8, key, get)
}

async function prepare(raw, quick = false) {
  // Get everything that is needed to draw a scene

  const plotted = await ask('/plot', raw)
  const {scene, plots} = plotted
  // A CIE diagram has nothing to cut, and neither has a chart
  const layout = plotted.diagram || plotted.chart ?
    {kind: 'rect', order: [0, 1, 2], names: plotted.diagram?.axes || ['x', 'y', 'z'], turn: 360, cuts: {}, slices: {}, shell: false} :
    info.spaces[scene.space]
  const shapes = await Promise.all(scene.layers.map(
    (layer, i) => {
      if (plots[i].surfaces) {
        return surround(scene, i, plots[i].surfaces)
      }
      const shaped = info.traits[layer.type].solid && info.views[layer.type].includes(scene.view)
      const drawn = shaped && !plotted.diagram && !plotted.chart && layer.visible && !plots[i].error
      return drawn ? model(scene, i, Boolean(plots[i].slice)) : null
    }
  ))
  await Promise.all(plots.map(async (p, i) => {
    if (p.field) {
      try {
        Object.assign(p.field, await mapColors(scene, i, p.field, quick))
      } catch (e) {
        // Options are only known to be wrong once a color has to be mapped
        p.error = e.message
        p.field = null
      }
    }
  }))
  if (plotted.at !== null) {
    scene.cut.at = plotted.at
  }
  return {...plotted, models: shapes, layout, detail: info.detail[scene.detail]}
}

// ---- Rendering without a window ----

async function work() {
  while (true) {
    const job = await ask('/job')
    if (job.done) {
      return
    }
    try {
      renderer.update(await prepare(job.scene))
      const image = await renderer.image()
      await ask(`/image/${job.id}`, image)
    } catch (e) {
      const lost = renderer.gl.isContextLost()
      await ask('/failed', {id: job.id, error: e.message, lost})
      if (lost) {
        // Nothing else will work either
        return
      }
    }
  }
}

// ---- The window ----

let state = null
let results = []
let latest = 0
let dirty = false
// The frame that was asked for to do so
let awaited = 0
// Whether it rotates by itself, when it last did, by how much it is ahead of the camera, which is rounded, and whether
// someone is holding on to it
let spinning = false
let spun = 0
let ahead = 0
let held = false
let busy = false
let behind = false

// How long to show that something was done, and how long messages take to fade away, which is also in the style sheet
const NOTICE = 3000
const FADE = 400
// This would otherwise look like it takes longer than it does
const BRIEF = 200
const WORKING = 'Working…'

let noticed = 0

function status(text) {
  // This stays until there is something else to say, which is there right away. If there is nothing, it fades away.
  const box = $('status')
  if (!text && (!box.textContent || box.matches('.fading'))) {
    return
  }
  clearTimeout(noticed)
  box.classList.toggle('fading', !text)
  if (text) {
    box.classList.toggle('brief', text === WORKING)
    box.textContent = text
    return
  }
  noticed = setTimeout(() => {
    box.textContent = ''
    box.classList.remove('fading')
  }, box.matches('.brief') ? BRIEF : FADE)
}

function notice(text) {
  // Say that something was done, which nobody needs to know for long
  status(text)
  if (text) {
    noticed = setTimeout(() => status(''), NOTICE)
  }
}

// The size up to which lines and text look right as they are
const ROOM = 900
const UPSCALE = 'explorer-upscale'
const FOLDED = 'explorer-folded'
// How wide the controls are, if not as usual
const WIDTH = 'explorer-width'
const SECTIONS = 'explorer-sections'
const TOOL = 'explorer-tool'
const TOOL_3D = 'explorer-tool-3d'
const LOCKED = 'explorer-locked'

function upscale() {
  // Get how much larger to draw everything. What fits a small window is lost in a large one.
  const {clientWidth, clientHeight} = $('view')
  return Number($('upscale').value) || clamp(Math.min(clientWidth, clientHeight) / ROOM, 1, 3)
}

let rest = 0

function refine() {
  // Once nothing changes there is time to draw everything more smoothly, a frame at a time so that nothing has to wait
  try {
    if (!dirty && renderer.refine()) {
      requestAnimationFrame(refine)
    }
  } catch (e) {
    status(e.message)
  }
}

// Whether what is drawn has the same axes as the scene, which it doesn't until others were asked for
const alike = scene => ['space', 'view'].every(name => scene[name] === state[name])

function cutPosition() {
  // Where the cut is. If that is up to a color, or to nobody, only what is drawn can tell.
  const {channel, at, through} = state.cut
  if (!through && at !== null) {
    return at
  }
  const {scene} = renderer
  return scene && alike(scene) && scene.cut.channel === channel ? scene.cut.at : null
}

function sync(scene = renderer.scene, at = scene?.cut.at) {
  // Pass on everything that can change without having to get anything again. Nothing else changes what is drawn, so all
  // that others have to do is to change the scene, and to draw it again.

  if (!scene) {
    return
  }
  const {camera, cut, plane, diagram, layers} = state
  scene.camera = {...camera, azimuth: camera.azimuth + ahead}
  if (!alike(scene)) {
    return
  }
  scene.plane = structuredClone(plane)
  scene.diagram.opacity = diagram.opacity
  if (scene.cut.channel === cut.channel) {
    scene.cut = {...cut, at: cut.through || cut.at === null ? at : cut.at}
  }
  if (scene === renderer.scene) {
    const movable = layers.filter(l => l.type === 'area' || (['slice', 'volume'].includes(l.type) && (!l.through || l.range)))
    movable.forEach(l => renderer.slide(identify(l), l))
  }
}

function paint() {
  // Draw right away
  dirty = false
  cancelAnimationFrame(awaited)
  spin()
  const view = $('view')
  const {moving} = renderer
  try {
    // There are as many pixels as ever, they are only used for a smaller drawing
    const larger = upscale()
    const px = Math.max(2, window.devicePixelRatio || 1) * larger
    renderer.draw(view.clientWidth / larger, view.clientHeight / larger, px)
    showTools()
    if (renderer.moving || renderer.fading || spinning) {
      redraw()
    } else if (moving) {
      look()
    }
    clearTimeout(rest)
    rest = setTimeout(refine, 100)
  } catch (e) {
    status(e.message)
  }
}

function redraw() {
  sync()
  clearTimeout(rest)
  if (!dirty) {
    dirty = true
    awaited = requestAnimationFrame(() => {
      if (dirty) {
        paint()
      }
    })
  }
}

// Layers are recognized from one drawing to the next, even if others are added or removed
const calm = window.matchMedia('(prefers-reduced-motion: reduce)')
const identities = new WeakMap()
let identity = 0

function identify(layer) {
  if (!identities.has(layer)) {
    identities.set(layer, identity++)
  }
  return identities.get(layer)
}

// The file that the scene belongs to, empty if it was never saved, and what the scene was when it was opened or saved
let current = ''
let original = ''
// All of that scene, for where it was seen from
let initial = null
// Layers that are in that file, and not hidden there, however they are changed later on
let written = new Set()

function grouped(files) {
  // Scenes in a folder of the folder for scenes are below its name. All others come first.
  const options = []
  let group = null
  for (const file of files) {
    const option = new Option(file.name, file.path)
    if (!file.group) {
      options.push(option)
      continue
    }
    if (group?.label !== file.group) {
      group = element('optgroup', {label: file.group})
      options.push(group)
    }
    group.append(option)
  }
  return options
}

// What to press for something, as it is written on this computer
const apple = /Mac|iP/.test(navigator.platform)
const shortcut = (key, shift) => apple ? `${shift ? '⇧' : ''}⌘${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`

function belongs(path, files = info.files) {
  current = path
  info.files = files
  $('open').replaceChildren(
    new Option('New scene', ''), ...grouped(files), new Option('Another file…', '?')
  )
  $('open').value = path
  $('open').title = path
  $('save-scene').title = `${path ? `Save to ${baseName(path)}` : 'Save scene'} (${shortcut('S')})`
  mark()
}

// All scenes, with what they can be found by
let described = []
// Whether someone is searching, as the scenes that are found cover other things
let searching = false

function mark() {
  // Show which of the scenes that were found is open
  for (const button of $('found').querySelectorAll('button')) {
    button.ariaCurrent = String(button.value === current)
  }
}

function seek() {
  // Show the scenes that have all the words that were typed, or parts of them, somewhere
  const words = $('search').value.toLowerCase().match(/\S+/g) || []
  $('found').hidden = $('found').inert = !searching || !words.length
  if ($('found').hidden) {
    // What was found stays as it is while it fades away
    return
  }
  const found = described.filter(({group, name, title, about}) => {
    const text = [group, name, title, ...about].join('\n').toLowerCase()
    return words.every(w => text.includes(w))
  })
  $('found').replaceChildren(...found.map(({path, group, name, title, about}) => {
    // Everything that it can be found by is there, so that it is clear why it was
    const details = [title, about.join(', ')].filter(Boolean)
    const button = element(
      'button', {type: 'button', value: path}, group ? `${group}/${name}` : name,
      ...details.map(d => element('small', {textContent: d}))
    )
    button.onclick = () => choose(path)
    return element('li', {}, button)
  }), ...found.length ? [] : [element('li', {textContent: 'No scenes found'})])
  mark()
}

async function describe() {
  described = await ask('/describe', {})
  seek()
}

function search() {
  // Scenes can also be changed by others, so look at them again whenever someone starts to search
  const tell = e => status(e.message)
  const finder = $('finder')
  finder.addEventListener('focusin', () => {
    if (!searching) {
      searching = true
      seek()
      describe().catch(tell)
    }
  })
  finder.addEventListener('focusout', e => {
    // It is still the active element if it is only the window that was left
    if (!finder.contains(e.relatedTarget) && !finder.contains(document.activeElement)) {
      searching = false
      seek()
    }
  })
  // Not all browsers focus buttons that are clicked, in which case the button would be gone before the click
  $('found').onmousedown = e => {
    if (e.target.closest('button')) {
      e.preventDefault()
    }
  }
  $('search').oninput = seek
  finder.addEventListener('keydown', e => {
    const buttons = [...$('found').querySelectorAll('button')]
    const at = buttons.indexOf(e.target)
    if (e.target !== $('search') && at < 0) {
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = at + (e.key === 'ArrowDown' ? 1 : -1)
      if (next < 0) {
        $('search').focus()
      } else {
        buttons[next]?.focus()
      }
    } else if (e.key === 'Enter' && at < 0) {
      buttons[0]?.click()
    } else if (e.key === 'Escape') {
      $('search').value = ''
      seek()
      $('search').focus()
    } else {
      return
    }
    e.preventDefault()
  })
}

function baseName(path) {
  return path.split(/[\\/]/).pop()
}

function essence(scene) {
  // Looking at a scene from another side is not worth a warning
  return JSON.stringify({
    ...scene,
    camera: {...scene.camera, azimuth: 0, elevation: 0, roll: 0, distance: 0, offset: []},
    plane: {...scene.plane, x: null, y: null, stretch: false}
  })
}

function begin(scene) {
  // From here on, there are only changes if it is not this scene
  original = essence(scene)
  initial = structuredClone(scene)
  written = new Set()
}

const matches = (a, b, about) => JSON.stringify(about(a)) === JSON.stringify(about(b))
// Whether ranges, and places to look at, mean the same in both scenes
const sameAxes = (a, b) => matches(a, b, ({view, space, cut, diagram, plane}) =>
  [view, space, cut.channel, diagram, plane.polar, plane.opposite, plane.even])
const samePlace = (a, b) => matches(a, b, ({space, camera}) => [space, camera.focus])

function flag(changed) {
  // Show next to the name of the scene whether there is something to save
  const option = [...$('open').options].find(o => o.value === current)
  const text = option.text.replace(/^● /, '')
  const wanted = changed ? `● ${text}` : text
  if (option.text !== wanted) {
    option.text = wanted
    $('open').title = [current, ...changed ? ['Not saved'] : []].join('\n').trim()
  }
}

// ---- Undo ----

// How many changes can be undone, and for how long nothing can change before what comes next is another change
const STEPS = 200
const PAUSE = 500

// What the scene was before each change, what it was before each of them was undone, and what it is now
const undone = []
const done = []
let present = null
let settling = null

// Layers are still the same ones afterwards, so that they are recognized
const snapshot = () => ({
  essence: essence(state),
  scene: JSON.stringify(state),
  keys: state.layers.map(identify),
  uncut
})

function offer(pending = false) {
  // Only offer what there is
  const buttons = [
    ['undo', 'redo', pending || done.length],
    ['redo', 'undo', !pending && undone.length]
  ]
  for (const [id, other, available] of buttons) {
    const focused = document.activeElement === $(id)
    $(id).disabled = !available
    if (focused && !available) {
      $(other).focus()
    }
  }
}

function settle() {
  // Whatever changed until now is a single change
  clearTimeout(settling)
  if (essence(state) !== present.essence) {
    done.push(present)
    done.splice(0, done.length - STEPS)
    undone.length = 0
    present = snapshot()
  }
  offer()
}

function rested() {
  // Resting while still holding on to a slider is not the end of it
  if (document.querySelector('input[type="range"]:active')) {
    settling = setTimeout(rested, PAUSE)
  } else {
    settle()
  }
}

function record() {
  // Keep track of changes. Where it is seen from is not one, but it is what to come back to.
  clearTimeout(settling)
  const changed = present && essence(state) !== present.essence
  if (changed) {
    settling = setTimeout(rested, PAUSE)
  } else {
    present = snapshot()
  }
  offer(changed)
}

function forget() {
  // Another scene has nothing to go back to
  clearTimeout(settling)
  done.length = undone.length = 0
  present = null
}

function travel(from, to) {
  // Go to the last scene in one of the lists, from where the other one leads back

  if (!present || document.querySelector('#layers.sorting, input[type="range"]:active')) {
    // Something is still being dragged
    return
  }
  settle()
  if (!from.length) {
    return
  }
  to.push(present)
  present = from.pop()
  const next = JSON.parse(present.scene)

  // Keep looking at it from the same side, unless that is something that changed along with it
  if (matches(next, state, s => [s.view, s.cut])) {
    const {azimuth, elevation, roll, distance, offset} = state.camera
    Object.assign(next.camera, {azimuth, elevation, roll, distance})
    if (samePlace(next, state)) {
      next.camera.offset = offset
    }
  }
  if (sameAxes(next, state)) {
    const {x, y, stretch} = state.plane
    Object.assign(next.plane, {x, y, stretch})
  }

  const keys = state.layers.map(identify)
  next.layers.forEach((layer, i) => identities.set(layer, present.keys[i]))
  results = present.keys.map(key => results[keys.indexOf(key)])
  state = next
  ;({uncut} = present)

  // All controls are made again, but the one in use is still in use if it is there
  const boxes = () => [...$('panel').querySelectorAll('input, select, button, textarea')]
  const before = boxes()
  const at = before.indexOf(document.activeElement)
  build()
  const after = boxes()
  if (after.length === before.length) {
    after[at]?.focus()
  }
  offer()
  refresh()
}

let remembering = null
function remember() {
  flag(essence(state) !== original)
  record()
  preview()
  // Survive a reload
  clearTimeout(remembering)
  remembering = setTimeout(() => {
    history.replaceState({path: current}, '', `#${encodeURIComponent(JSON.stringify(state))}`)
    if (document.activeElement !== $('json')) {
      $('json').value = JSON.stringify(state, null, 2)
    }
  }, 200)
}

function element(tag, properties = {}, ...children) {
  const e = Object.assign(document.createElement(tag), properties)
  e.append(...children)
  return e
}

let counter = 0

// How each kind of value is edited, `apply` being called with the new value
const split = text => text.split(';').map(v => v.trim())
  .filter(Boolean)
const parsed = {
  text: [v => v, v => v],
  color: [v => v, v => v],
  easing: [v => v, v => v.trim()],
  colors: [v => v.join('; '), split],
  range: [v => v ? v.join('; ') : '', text => {
    const values = split(text).map(Number)
    if (values.length && !(values.length === 2 && values[0] < values[1])) {
      throw new Error('A range is the lowest and the highest value, such as 0; 1')
    }
    return values.length ? values : null
  }],
  'number?': [v => v ?? '', text => {
    if (text.trim() && !Number.isFinite(Number(text))) {
      throw new Error('That should be a number, or nothing')
    }
    return text.trim() ? Number(text) : null
  }],
  numbers: [v => v.join('; '), text => {
    const values = split(text).map(Number)
    if (!values.every(Number.isFinite)) {
      throw new Error('Those should be numbers, such as 1; 2; 3')
    }
    return values
  }],
  span: [v => v ? v.join('; ') : '', text => {
    const values = split(text).map(Number)
    if (values.length && !(values.length === 2 && values.every(Number.isFinite) && values[0] !== values[1])) {
      throw new Error('That should be where it starts and where it ends, such as 0; 1')
    }
    return values.length ? values : null
  }],
  options: [v => Object.keys(v).length ? JSON.stringify(v) : '', text => text.trim() ? JSON.parse(text) : {}]
}

// Charts with several panels, which have nothing in common going up
const stacked = ['channels', 'mapping', 'contrast']

const hints = {
  range: 'all of it',
  color: 'its own colors',
  background: 'from the theme',
  focus: 'the middle',
  offset: '0; 0; 0',
  through: 'a color',
  x: 'all of it',
  y: 'all of it',
  easing: 'linear',
  lightness: 'any',
  luminance: 'any',
  peak: 'its own white'
}

// There is only room for so many digits next to a slider
const concise = value => String(Number(Number(value).toFixed(2)))

function suggest(box, values) {
  // Anything can be typed, but there is something to start from. Browsers have suggestions of their own, but only show
  // those that contain what is already there.

  const select = element('select', {ariaLabel: 'Suggestions', title: 'Suggestions'}, ...values.map(v => new Option(v, v)))
  const follow = () => { select.selectedIndex = values.indexOf(box.value.trim()) }
  select.onchange = () => {
    box.value = select.value
    box.dispatchEvent(new Event('change'))
  }
  box.addEventListener('change', follow)
  follow()
  return element('div', {className: 'suggest'}, box, select)
}

// Whether a color is changed by something that is still being dragged
const midway = e => Boolean(e?.detail?.dragging)

function shade(value, hint, apply) {
  // A color for both themes, or one for each

  const each = typeof value === 'object'
  const boxes = ['dark', 'light'].map(theme => element('input', {
    type: 'text',
    value: (each ? value[theme] : value) || '',
    placeholder: hint,
    spellcheck: false,
    autocomplete: 'off'
  }))
  const [first, second] = boxes
  const names = ['Dark', 'Light'].map(textContent => element('span', {textContent}))
  const toggle = element('input', {type: 'checkbox', checked: each})
  const rows = boxes.map((box, i) => element('label', {}, names[i], tint(box)))
  const arrange = () => { names[0].hidden = rows[1].hidden = !toggle.checked }
  const change = e => apply(toggle.checked ? {dark: first.value, light: second.value} : first.value, midway(e))
  toggle.onchange = () => {
    // Nothing should look different until one of them is changed
    if (toggle.checked) {
      second.value = first.value
    } else if (state.theme === 'light') {
      first.value = second.value
    }
    arrange()
    change()
  }
  boxes.forEach(box => { box.onchange = change })
  arrange()
  return element('div', {className: 'shade'}, ...rows, element('label', {}, toggle, 'Per theme'))
}

// What colors look like, by how they were typed, and what they were brought into the display with
const previews = new Map()
let previewed = ''
let previewing = false

function preview() {
  // Show colors next to where they are typed. This is asked for whenever one could have changed, so do it all at once.
  if (!previewing) {
    previewing = true
    queueMicrotask(() => {
      previewing = false
      picker.follow()
      // Nothing depends on it, and if there is something wrong with the scene, it already says so
      showPreviews().catch(() => {})
    })
  }
}

async function showPreviews() {
  const {display, fit, 'fit-options': options} = state
  const looks = JSON.stringify([display, fit, options])
  if (looks !== previewed || previews.size > 1000) {
    previewed = looks
    previews.clear()
  }
  const boxes = [...$('panel').querySelectorAll('.tint input')]
  const typed = box => box.dataset.several ? split(box.value) : [box.value.trim()].filter(Boolean)
  const fill = () => {
    for (const box of boxes) {
      const texts = typed(box)
      // Until all of them are known, what is there is as good as nothing
      if (texts.every(t => previews.has(t))) {
        box.nextElementSibling.replaceChildren(...texts.map((t, i) => sample(t, box, i)).filter(Boolean))
      }
    }
  }
  fill()
  const missing = [...new Set(boxes.flatMap(typed))].filter(t => !previews.has(t))
  if (missing.length) {
    const found = await ask('/preview', {colors: missing, scene: {display, fit, 'fit-options': options}})
    if (looks === previewed) {
      missing.forEach((text, i) => previews.set(text, found[i]))
      fill()
    }
  }
}

function sample(text, box, i) {
  // Show a color, or if it isn't one, only that there is one missing between the others
  const found = previews.get(text)
  if (!found) {
    if (!box.dataset.several) {
      return null
    }
    const unknown = element('i', {className: 'unknown', title: `${text} is not a recognized color`})
    unknown.onclick = () => picker.pick(box, i)
    return unknown
  }
  const {rgb, alpha, outside} = found
  const about = `Outside ${state.display}, so this is what it is mapped to with ${state.fit}`
  const e = element('i', {title: outside ? `${text}\n${about}` : text})
  e.style.setProperty('--shown', css(rgb, state.display, alpha))
  e.onclick = () => picker.pick(box, i)
  e.classList.toggle('picked', Boolean(box.dataset.several) && picker.picks(box, i))
  return e
}

function tint(box, several = false) {
  // Add a preview to where a color is typed, or several of them
  if (several) {
    box.dataset.several = 'yes'
  }
  box.addEventListener('input', preview)
  picker.attach(box)
  preview()
  return element('div', {className: several ? 'tint several' : 'tint'}, box, element('div', {className: 'swatches'}))
}

// What to call a style. There are no points on a slice, it is just filled in.
const nameStyle = style => style === 'cloud' && state.view !== '3d' ? 'fill' : style

// What to call a cut along a channel
const crossing = ([name, d]) => new Option(d < 0 ? `Through ${name}` : d === 3 ? `Around ${name}` : `Across ${name}`, name)

function widget(name, {kind, choices}, target, apply) {
  // Create a control, `apply` also being told if it is in the middle of being dragged

  const value = target[name]
  if (kind === 'shade') {
    return shade(value, info.traits[target.type].solid ? hints.color : 'automatic', apply)
  }
  if (['slice', 'volume'].includes(target.type) && name === 'channel') {
    const {cuts} = info.spaces[state.space]
    const select = element('select', {}, ...Object.entries(cuts).map(crossing))
    select.value = value
    select.onchange = () => apply(select.value)
    return select
  }
  if (choices) {
    const several = kind === 'choices'
    const select = element('select', {multiple: several}, ...info.choices[choices].map(c => {
      return new Option(choices === 'styles' ? nameStyle(c) : c, c)
    }))
    select.dataset.choices = choices
    if (several) {
      select.size = 5
    }
    for (const option of select.options) {
      option.selected = several ? value.includes(option.value) : option.value === value
    }
    select.onchange = () => apply(several ? [...select.selectedOptions].map(o => o.value) : select.value)
    return select
  }
  if (kind === 'bool') {
    const box = element('input', {type: 'checkbox', checked: value})
    box.onchange = () => apply(box.checked)
    return box
  }
  if (kind === 'unit') {
    const range = element('input', {type: 'range', min: 0, max: 1, step: 0.01, value})
    const text = element('output', {textContent: concise(value)})
    range.oninput = () => {
      text.textContent = concise(range.value)
      apply(Number(range.value), true)
    }
    return element('div', {className: 'auto'}, range, text)
  }
  if (kind === 'unit?') {
    // What it is when nobody decides is up to the drawing
    const range = element('input', {type: 'range', min: 0, max: 1, step: 0.01})
    const text = element('output')
    const auto = element('input', {type: 'checkbox'})
    const follow = () => {
      auto.checked = target[name] === null
      range.value = target[name] ?? renderer.sheet.backing
      text.textContent = concise(target[name] ?? renderer.sheet.backing)
    }
    range.ariaLabel = name
    range.oninput = () => {
      apply(Number(range.value), true)
      follow()
    }
    auto.onchange = () => {
      apply(auto.checked ? null : Number(range.value))
      follow()
    }
    follow()
    return element('div', {className: 'auto'}, range, text, element('label', {}, auto, 'Auto'))
  }
  if (kind === 'steps?') {
    // Nobody remembers what the range is, or what the detail of the scene comes down to
    const range = element('input', {type: 'range', min: 6, max: 100, step: 1})
    const text = element('output')
    const auto = element('input', {type: 'checkbox'})
    const follow = () => {
      auto.checked = target[name] === null
      range.value = text.textContent = target[name] ?? info.steps[state.detail]
    }
    range.oninput = () => {
      apply(Number(range.value), true)
      follow()
    }
    auto.onchange = () => {
      apply(auto.checked ? null : Number(range.value))
      follow()
    }
    follow()
    sliders.push(follow)
    return element('div', {className: 'auto'}, range, text, element('label', {}, auto, 'Auto'))
  }
  if (['number', 'count', 'times'].includes(kind)) {
    const box = element('input', {type: 'number', step: 'any', value})
    if (kind === 'count') {
      Object.assign(box, {step: 1, min: 0, max: 100})
    } else if (kind === 'times') {
      // Steps are counted from the lowest
      Object.assign(box, {step: 0.25, min: 0.25, max: 10})
    }
    box.onchange = () => {
      if (box.value !== '') {
        apply(Number(box.value))
      }
    }
    return box
  }
  if (kind === 'size') {
    const boxes = value.map(v => element('input', {type: 'number', min: 1, step: 1, value: v}))
    boxes[0].ariaLabel = 'Width'
    boxes[1].ariaLabel = 'Height'
    boxes.forEach(b => { b.onchange = () => apply(boxes.map(box => Number(box.value))) })
    return element('div', {className: 'pair'}, ...boxes)
  }
  const [write, read] = parsed[kind]
  const box = element('input', {type: 'text', value: write(value), spellcheck: false, autocomplete: 'off'})
  const hint = name === 'range' && target.type === 'interpolate' ? '-0.5; 1.5' : hints[name]
  box.placeholder = hint || {colors: 'red; blue', options: '{"name": value}', numbers: 'none'}[kind] || ''
  box.onchange = event => {
    try {
      apply(read(box.value), midway(event))
    } catch (e) {
      status(kind === 'options' ? `That is not valid JSON: ${box.value}` : e.message)
    }
  }
  if (kind === 'color' || kind === 'colors') {
    return tint(box, kind === 'colors')
  }
  return kind === 'easing' ? suggest(box, info.choices.easings) : box
}

function controls(target, fields, names, change, called = {}) {
  // Create the controls for part of the scene

  return names.flatMap(name => {
    const id = `field-${counter++}`
    const control = widget(name, fields[name], target, (value, dragging = false) => {
      target[name] = value
      change(name, dragging)
    })
    // Some are made of several, the first being what the label belongs to
    ;(control.querySelector('input') || control).id = id
    const label = element('label', {htmlFor: id, textContent: called[name] || name[0].toUpperCase() + name.slice(1)})
    return [label, control]
  })
}

function report(i) {
  const {report: entries = [], error} = results[i] || {}
  const parts = []
  if (error) {
    parts.push(element('p', {className: 'error', textContent: error}))
  }
  if (entries.length) {
    parts.push(element('ul', {className: 'report'}, ...entries.map(({text, rgb}) => {
      if (!rgb) {
        return element('li', {className: 'plain', textContent: text})
      }
      const swatch = element('i')
      swatch.style.background = `color(${state.display} ${rgb.join(' ')})`
      return element('li', {}, swatch, element('span', {textContent: text}))
    })))
  }
  return parts
}

// Which layers can be shown in this view, or which ones can't
const places = fits => [...state.layers.keys()].filter(i => suits(state.layers[i].type) === fits)

function showReports() {
  const [shown, away] = [true, false].map(places)
  document.querySelectorAll('#layers .results').forEach((e, at) => e.replaceChildren(...report(shown[at])))
  // All that there is to say about these is why they aren't shown
  document.querySelectorAll('#away-list li').forEach((e, at) => { e.title = results[away[at]]?.report?.[0]?.text || '' })
}

function suits(name) {
  // Whether a layer, or one of its fields, makes sense for what is shown
  return !info.views[name] || info.views[name].includes(state.view)
}

// Whether something that can be seen has a trait
const some = trait => state.layers.some(l => l.visible && info.traits[l.type][trait])

// What brings sliders up to date with what is shown
let sliders = []

function layerPosition(layer) {
  // Where a slice or volume is cut. If that is up to a color, only what is drawn can tell.
  return layer.at ?? (layer.through ? renderer.slices.find(s => s.key === identify(layer))?.at.at : null) ?? null
}

function tie(layer, names, made) {
  // A cut is either at a position or goes through a color, so changing one lets go of the other

  const [at, color] = ['at', 'through'].map(name => made[names.indexOf(name) * 2 + 1])
  const through = color.querySelector('input')
  const range = element('input', {type: 'range', ariaLabel: `Position of the ${layer.type}`})
  const turns = () => info.spaces[state.space].cuts[layer.channel] < 0
  const follow = () => {
    const [lo, hi] = cutRange(layer.channel)
    const value = layerPosition(layer) ?? (turns() ? 0 : (lo + hi) / 2)
    Object.assign(range, {min: lo, max: hi, step: Number(((hi - lo) / 500).toPrecision(2)), value})
  }
  const fill = () => {
    at.value = layer.at ?? ''
    through.value = layer.through
    at.placeholder = layer.through ? 'where the color is' : turns() ? '0' : 'the middle'
    follow()
  }
  range.oninput = () => {
    layer.at = Number(Number(range.value).toPrecision(4))
    layer.through = through.value = ''
    at.value = layer.at
    moved()
  }
  made[names.indexOf('at') * 2 + 1] = element('div', {className: 'position'}, at, range)
  sliders.push(follow)
  fill()
  return name => {
    if (name === 'channel' || (name === 'through' && layer.through)) {
      layer.at = null
    } else if (name === 'at' && layer.at !== null) {
      layer.through = ''
    }
    fill()
  }
}

function tieRange(layer, names, made, change = null) {
  // Where a volume starts and ends can also be dragged, and so can what a cut leaves, which has its own way to `change`

  const place = names.indexOf('range') * 2 + 1
  const box = made[place]
  const ends = ['Start', 'End'].map(name => element('input', {type: 'range', ariaLabel: `${name} of the range`}))
  const turns = () => info.spaces[state.space].cuts[layer.channel] < 0
  const follow = () => {
    const [lo, hi] = cutRange(layer.channel)
    const step = Number(((hi - lo) / 500).toPrecision(2))
    ends.forEach((range, i) => Object.assign(range, {min: lo, max: hi, step, value: layer.range[i]}))
  }
  const fill = () => {
    box.value = parsed.span[0](layer.range)
    follow()
  }
  ends.forEach((range, i) => {
    range.oninput = () => {
      // Sliders only have so many steps, so the other end stays exactly what it was
      const values = [...layer.range]
      values[i] = Number(Number(range.value).toPrecision(4))
      if (turns() ? values[0] === values[1] : values[0] >= values[1]) {
        // One can't go past the other, unless it goes around
        const step = Number(range.step)
        const [lo, hi] = [Number(range.min), Number(range.max)]
        values[1 - i] = clamp(values[1 - i], lo + step, hi - step)
        values[i] = Number((values[1 - i] + (i ? step : -step)).toPrecision(4))
        ends.forEach((end, n) => { end.value = values[n] })
      }
      layer.range = values
      box.value = parsed.span[0](values)
      if (change) {
        change()
      } else if (renderer.slices.some(s => s.key === identify(layer))) {
        moved()
      } else {
        // There was something wrong with it
        refresh({animate: false, dragging: true})
      }
    }
  })
  made[place] = element('div', {className: 'span'}, box, ...ends)
  if (!change) {
    sliders.push(follow)
  }
  fill()
  return name => {
    if (name === 'channel') {
      Object.assign(layer, {at: null, range: openRange(layer.channel)})
    }
    if (layer.range) {
      fill()
    }
  }
}

function shownChannels() {
  // The channels that a slice shows, what is across being first

  const {names, slices, kind, flat} = info.spaces[state.space]
  const {cut: {channel}, plane} = state
  if (flat === 'free') {
    return names.filter(n => n !== channel && !(n in plane.fixed))
  }
  if (flat) {
    // One of the channels is what the others leave
    return channel === names[0] ? names.slice(1, 3) : [names[channel === names[1] ? 2 : 1], names[0]]
  }
  return slices[channel] < 0 ? [kind === 'polar' ? names[1] : 'chroma', names[2]] : names.filter(n => n !== channel)
}

function limitArea(layer, rebuild) {
  // Create what limits an area to a range of each of the channels that are shown

  return shownChannels().flatMap(channel => {
    const box = element('input', {type: 'checkbox', checked: Boolean(layer.ranges[channel]), id: `field-${counter++}`})
    const change = range => {
      layer.ranges = {...layer.ranges, [channel]: range}
      if (!range) {
        delete layer.ranges[channel]
      }
    }
    box.onchange = () => {
      // Half of it, so that there is something to drag on both ends
      const [lo, hi] = cutRange(channel)
      change(box.checked && [0.25, 0.75].map(t => Number((lo + (hi - lo) * t).toPrecision(4))))
      rebuild()
      refresh({animate: false})
    }
    const made = [element('label', {htmlFor: box.id, textContent: `Limit ${channel}`}), box]
    if (box.checked) {
      // To what creates the controls, each is a layer with a single range
      const part = {
        type: 'area',
        channel,
        get range() { return layer.ranges[channel] },
        set range(range) { change(range) }
      }
      const pair = controls(part, {range: {kind: 'span'}}, ['range'], () => {
        if (!part.range) {
          rebuild()
        }
        refresh({animate: false})
      }, {range: 'Between'})
      const fill = tieRange(part, ['range'], pair, () => {
        if (renderer.solids.some(s => s.key === identify(layer))) {
          moved()
        } else {
          // There was something wrong with it
          refresh({animate: false, dragging: true})
        }
      })
      sliders.push(() => {
        if (part.range) {
          fill('range')
        }
      })
      made.push(...pair)
    }
    return made
  })
}

function ranging(layer, rebuild) {
  // Create what turns the cut of a volume into two, and back
  const box = element('input', {type: 'checkbox', checked: Boolean(layer.range), id: `field-${counter++}`})
  box.onchange = () => {
    // Where a single cut is stays what it was, for when it is needed again
    layer.range = box.checked ? openRange(layer.channel, layerPosition(layer)) : null
    rebuild()
    refresh({animate: false})
  }
  return [element('label', {htmlFor: box.id, textContent: 'Range'}), box]
}

// Layers that only show their header, which is of no interest to anyone else, so it isn't a part of the scene
const closed = new Set()

function summarize(layer) {
  // Tell layers of the same type apart by the first two things that are text, which are what they are about
  return Object.keys(info.layers[layer.type])
    .slice(0, 3)
    .map(name => [name === 'style' ? nameStyle(layer.style) : layer[name]].flat())
    .filter(values => values.length && values.every(v => v && typeof v === 'string'))
    .slice(0, 2)
    .map(values => values.join(', '))
    .join(' · ')
}

function entitle() {
  // What layers are called, and what is said about them. Those that would look the same are numbered, which doesn't
  // depend on layers that are listed somewhere else.
  const shown = new Set(places(true))
  const all = state.layers.map(layer => {
    const about = summarize(layer)
    return [layer.title || layer.type, [layer.title && layer.type, about].filter(Boolean).join(' · ')]
  })
  const same = all.map((own, k) => all.flatMap((other, i) => other.join('\n') === own.join('\n') && shown.has(i) === shown.has(k) ? [i] : []))
  return all.map(([name, about], i) => ({
    name: same[i].length > 1 ? `${name} ${same[i].indexOf(i) + 1}` : name,
    about
  }))
}

function reorder(from, to) {
  // This is only about layers that are shown. All others stay where they are.
  const all = places(true)
  for (const list of [state.layers, results]) {
    const sorted = all.map(i => list[i])
    sorted.splice(to, 0, ...sorted.splice(from, 1))
    all.forEach((i, at) => { list[i] = sorted[at] })
  }
  buildLayers()
  document.querySelectorAll('#layers .handle')[to].focus()
  refresh()
}

function grip(box, i, count) {
  // What a layer is dragged by, `i` being its place among those that are shown

  const list = $('layers')
  const handle = element('button', {
    type: 'button',
    className: 'handle',
    textContent: '\u283F',
    title: 'Drag to change the order, or use the up and down arrow keys'
  })
  const middle = e => {
    const {top, height} = e.getBoundingClientRect()
    return top + height / 2
  }
  // Where the pointer went down, and where the layer was at that time
  let from = null
  let home = null

  const stop = () => {
    const dragged = home !== null
    from = home = null
    list.classList.remove('sorting')
    box.classList.remove('moving')
    return dragged
  }
  const cancel = () => {
    if (stop()) {
      buildLayers()
      document.querySelectorAll('#layers .handle')[i].focus()
    }
  }
  handle.onpointerdown = e => {
    if (e.button === 0) {
      handle.setPointerCapture(e.pointerId)
      // Not all browsers do that, and then it could not be put back
      handle.focus()
      from = e.clientY
    }
  }
  handle.onpointermove = e => {
    if (from === null || (home === null && Math.abs(e.clientY - from) < 4)) {
      return
    }
    if (home === null) {
      // Only headers are shown meanwhile, as it would be a long way otherwise. Keep this one where it is, if possible.
      const {top} = handle.getBoundingClientRect()
      list.classList.add('sorting')
      box.classList.add('moving')
      $('panel').scrollTop += handle.getBoundingClientRect().top - top
      home = middle(box)
    }
    const at = home + e.clientY - from
    // Others move out of the way once it covers half of them, as the pointer would be lost if this one was moved
    const half = box.offsetHeight / 2
    while (box.nextSibling && at + half > middle(box.nextSibling)) {
      box.before(box.nextSibling)
    }
    while (box.previousSibling && at - half < middle(box.previousSibling)) {
      box.after(box.previousSibling)
    }
    const before = $('panel').scrollTop
    box.scrollIntoView({block: 'nearest'})
    home -= $('panel').scrollTop - before
  }
  handle.onpointerup = () => {
    const to = [...list.children].indexOf(box)
    if (stop()) {
      if (to === i) {
        handle.scrollIntoView({block: 'nearest'})
      } else {
        reorder(i, to)
      }
    }
  }
  handle.onpointercancel = cancel
  handle.onkeydown = e => {
    const to = i + ({ArrowUp: -1, ArrowDown: 1}[e.key] || 0)
    if (e.key === 'Escape') {
      cancel()
    } else if (to !== i) {
      e.preventDefault()
      if (from === null && to >= 0 && to < count) {
        reorder(i, to)
      }
    }
  }
  return handle
}

// Lines of icons, on a grid of 16 by 16
const ICONS = {
  rename: 'M3 13l.6-2.8 7.4-7.4 2.2 2.2-7.4 7.4zM9.5 4.3l2.2 2.2',
  duplicate: 'M6 5.5h7.5v8H6zM10.5 5.5v-3h-8v8H6',
  remove: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.6 9h6.8l.6-9M6.7 7v4M9.3 7v4'
}

function iconButton(name, type, action) {
  // A button for something that is done to a layer
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  path.setAttribute('d', ICONS[name])
  svg.append(path)
  const title = name[0].toUpperCase() + name.slice(1)
  const button = element(
    'button', {type: 'button', className: `icon ${name}`, title, ariaLabel: `${title} ${type}`}, svg
  )
  button.onclick = action
  return button
}

function goTo(i) {
  // Go to a layer that is shown, or to where one can be added if there are none
  const toggles = document.querySelectorAll('#layers .toggle')
  const next = toggles[Math.min(i, toggles.length - 1)] || $('add')
  next.focus()
}

function drop(unwanted) {
  // Remove layers
  state.layers = state.layers.filter((_, i) => !unwanted.includes(i))
  results = results.filter((_, i) => !unwanted.includes(i))
  buildLayers()
}

// Whether to list the layers that can't be shown
let listed = false

function buildAway() {
  // Layers that can't be shown in this view are out of the way, but still there for when going back to another one
  const all = places(false)
  $('away').hidden = !all.length
  $('away-toggle').textContent = `${all.length} ${all.length === 1 ? 'layer' : 'layers'} not shown in this view`
  $('away-toggle').ariaExpanded = String(listed)
  $('away-list').hidden = !listed
  const titles = entitle()
  $('away-list').replaceChildren(...all.map((i, at) => {
    const {name, about} = titles[i]
    const remove = iconButton('remove', name, () => {
      drop([i])
      const next = $('away-list').querySelectorAll('button')
      ;(next[Math.min(at, next.length - 1)] || $('add')).focus()
      refresh()
    })
    return element(
      'li', {},
      element('div', {}, element('strong', {textContent: name}), about && ` · ${about}`),
      remove
    )
  }))
  showReports()
}

function restart() {
  // Nobody asked for the layers of a new scene, so as long as they are what it started with, they go with the view
  const same = layers => JSON.stringify(layers) === JSON.stringify(state.layers)
  const next = info.starters[state.view]
  if (!current && !same(next) && Object.values(info.starters).some(same)) {
    state.layers = structuredClone(next)
    results = []
  }
}

function rename(layer, toggle, apply) {
  // Edit the title of a layer right where it is

  const input = element('input', {
    type: 'text',
    className: 'title',
    value: layer.title,
    placeholder: layer.type,
    ariaLabel: `Title of ${layer.type}`
  })
  let editing = true
  const close = (wanted, focus) => {
    // Taking it away makes it lose focus, which gets here again
    if (!editing) {
      return
    }
    editing = false
    input.replaceWith(toggle)
    if (focus) {
      toggle.focus()
    }
    const title = input.value.trim()
    if (wanted && title !== layer.title) {
      layer.title = title
      apply()
    }
  }
  input.onblur = () => close(input.isConnected, false)
  input.onkeydown = e => {
    if (['Enter', 'Escape'].includes(e.key) && !e.isComposing) {
      e.preventDefault()
      e.stopPropagation()
      close(e.key === 'Enter', true)
    }
  }
  toggle.replaceWith(input)
  input.focus()
  input.select()
}

function buildLayers() {
  sliders = []
  const all = places(true)
  // What a layer is called can depend on all others
  const updates = []
  const updateAll = () => {
    const now = entitle()
    updates.forEach(update => update(now))
  }
  $('add').replaceChildren(
    new Option('Choose…', ''), ...Object.keys(info.layers).filter(suits)
      .map(n => new Option(n, n))
  )
  $('layers').replaceChildren(...all.map((i, at) => {
    const layer = state.layers[i]
    const visible = element('input', {type: 'checkbox', checked: layer.visible})
    visible.onchange = () => {
      layer.visible = visible.checked
      refresh()
    }
    const duplicate = iconButton('duplicate', '', () => {
      state.layers.splice(i + 1, 0, structuredClone(layer))
      results.splice(i + 1, 0, results[i])
      buildLayers()
      goTo(at + 1)
      refresh()
    })
    const remove = iconButton('remove', '', () => {
      drop([i])
      goTo(at)
      refresh()
    })
    const [heading, summary] = [element('strong'), element('span')]
    const toggle = element('button', {type: 'button', className: 'toggle'}, heading, summary)
    const box = element('div', {className: 'layer'})
    const handle = grip(box, at, all.length)
    const edit = () => rename(layer, toggle, () => {
      // Whatever was clicked to get here has to stay
      updateAll()
      refresh({animate: false})
    })
    const pencil = iconButton('rename', '', edit)
    toggle.ondblclick = edit
    const update = now => {
      const {name, about} = now[i]
      heading.textContent = name
      summary.textContent = about && ` · ${about}`
      toggle.title = [name, about].filter(Boolean).join(' · ')
      visible.ariaLabel = `Show ${name}`
      handle.ariaLabel = `Move ${name}, ${at + 1} of ${all.length}`
      ;[pencil, duplicate, remove].forEach(b => { b.ariaLabel = `${b.title} ${name}` })
      toggle.ariaExpanded = String(!closed.has(identify(layer)))
      box.classList.toggle('closed', closed.has(identify(layer)))
    }
    toggle.onclick = () => {
      if (!closed.delete(identify(layer))) {
        closed.add(identify(layer))
      }
      updateAll()
    }
    updates.push(update)
    const fields = info.layers[layer.type]
    const names = Object.keys(fields).filter(
      name => suits(`${layer.type}.${name}`) && (name !== 'face' || layer.style === 'wire') &&
        // Each channel has a range of its own
        name !== 'ranges' &&
        // A volume is cut either once or twice
        (layer.type !== 'volume' || !(layer.range ? ['at', 'through'] : ['range']).includes(name))
    )
    const rebuild = () => {
      // Which controls there are has changed, but only after the one in use, so that stays where it is
      const inputs = () => [...$('layers').querySelectorAll('input, select')]
      const used = inputs().indexOf(document.activeElement)
      buildLayers()
      inputs()[used]?.focus()
    }
    let changed = null
    const made = controls(layer, fields, names, (name, dragging) => {
      changed?.(name)
      updateAll()
      if (name === 'style' || (layer.type === 'volume' && name === 'range' && !layer.range)) {
        // Only wires can go without a face, and a volume without a range has a single cut
        rebuild()
      }
      refresh({animate: !dragging, dragging})
    }, layer.type === 'volume' ? {range: 'Between'} : {})
    if (layer.type === 'slice' && names.length) {
      changed = tie(layer, names, made)
    } else if (layer.type === 'volume' && names.length) {
      changed = (layer.range ? tieRange : tie)(layer, names, made)
      made.splice(names.indexOf('channel') * 2 + 2, 0, ...ranging(layer, rebuild))
    } else if (layer.type === 'area' && names.length) {
      made.splice(names.indexOf('gamut') * 2 + 2, 0, ...limitArea(layer, rebuild))
    }
    box.append(
      element('header', {}, handle, visible, toggle, pencil, duplicate, remove),
      element('div', {className: 'fields'}, ...made),
      element('div', {className: 'results'}, ...report(i))
    )
    return box
  }))
  updateAll()
  buildAway()
}

function cutRange(channel = state.cut.channel) {
  // The values that a cut can be moved through
  const {turn: whole, slices, kind} = info.spaces[state.space]
  const d = slices[channel]
  const {fit} = renderer
  if (d === undefined) {
    // The chroma of spaces that have no channel for it
    return [0, fit ? Math.max(...[...fit.lo.slice(0, 2), ...fit.hi.slice(0, 2)].map(Math.abs)) : 1]
  }
  if (fit && kind === 'polar' && d === 1) {
    return [0, fit.hi[0]]
  }
  return d < 0 || !fit ? [0, whole] : [fit.lo[d], fit.hi[d]]
}

function buildDiagram() {
  // What a CIE diagram has in place of a cut
  const {diagram, plane} = state
  $('cut-title').textContent = 'Diagram'
  $('cut').replaceChildren(
    ...controls(diagram, info.diagram, Object.keys(info.diagram), name => {
      if (name === 'chromaticity') {
        // The axes are not the same anymore
        showAll()
      } else if (name === 'opacity') {
        moved()
        return
      }
      refresh()
    }),
    ...controls(plane, info.plane, ['x', 'y'], moved)
  )
}

function buildAxes() {
  // What a chart has in place of a cut, only one that has a single panel can be zoomed up and down
  $('cut-title').textContent = 'Range'
  $('cut').replaceChildren(...controls(state.plane, info.plane, stacked.includes(state.view) ? ['x'] : ['x', 'y'], moved))
}

function rangeCut() {
  // Create what sets the range that a cut leaves

  const {cut} = state
  let before = cut.range
  const drag = () => {
    // Turn with what is taken away, so that it always stays in view. Each end only moves it half as far.
    const {cuts, turn: whole} = info.spaces[state.space]
    const by = cuts[cut.channel] < 0 ? cut.range.reduce((sum, v, i) => sum + v - before[i], 0) / 2 : 0
    before = cut.range
    turn(state.camera.azimuth + by / whole * 360, state.camera.elevation)
  }
  const made = controls(cut, info.cut, ['range'], () => {
    if (!cut.range) {
      // Without one, there is a single cut again
      buildCut()
      faceCut()
      return
    }
    const [from, to] = cut.range
    if (from > to && info.spaces[state.space].cuts[cut.channel] >= 0) {
      cut.range = before
      fill('range')
      throw new Error('This should go from the lowest to the highest value, only hues go around')
    }
    before = cut.range
    fill('range')
    faceCut()
  }, {range: 'Between'})
  const fill = tieRange(cut, ['range'], made, drag)
  return made
}

function openRange(channel = state.cut.channel, at = null) {
  // A range that leaves the same as a single cut does
  const {cuts, turn: whole} = info.spaces[state.space]
  const short = v => Number(v.toPrecision(4))
  if (cuts[channel] < 0) {
    const from = at ?? 0
    return [short(from), short(((from + whole / 2) % whole + whole) % whole || whole)]
  }
  const [lo, hi] = cutRange(channel)
  return [short(lo), short(clamp(at ?? (lo + hi) / 2, lo + (hi - lo) / 500, hi))]
}

function limitAreas() {
  // What areas can be limited to depends on the channels that are shown
  if (state.layers.some(l => l.type === 'area')) {
    buildLayers()
  }
}

function buildCut() {
  if (state.view in info.charts) {
    buildAxes()
    return
  }
  if (state.view === 'cie') {
    buildDiagram()
    return
  }
  const {cut, plane} = state
  const flat = state.view === '2d'
  $('cut-title').textContent = 'Cut'
  const {cuts, slices, names, kind: arranged} = info.spaces[state.space]
  const others = n => slices[n] < 0 ?
    `${arranged === 'polar' ? names[1] : 'chroma'}, ${names[2]}` :
    names.filter(name => name !== n).join(', ')
  const select = element(
    'select', {id: 'cut-channel'},
    ...flat ? Object.keys(slices).map(n => new Option(`${n} (shows ${others(n)})`, n)) : [
      new Option('Leave whole', ''),
      ...Object.entries(cuts).map(crossing)
    ]
  )
  select.value = cut.channel
  select.onchange = () => {
    cut.channel = select.value
    cut.at = null
    cut.range &&= flat || !cut.channel ? null : openRange()
    showAll()
    fillSlices(state)
    limitAreas()
    refresh()
    buildCut()
    faceCut()
  }
  const parts = [element('label', {htmlFor: 'cut-channel', textContent: flat ? 'Hold' : 'Where'}), select]
  const flip = element('input', {type: 'checkbox', checked: cut.flip, id: 'cut-flip'})
  flip.onchange = () => {
    cut.flip = flip.checked
    faceCut()
  }
  const last = [element('label', {htmlFor: 'cut-flip', textContent: 'Flip'}), flip]
  if (state.layers.some(l => ['slice', 'volume'].includes(l.type))) {
    // Others are always cut
    const every = element('input', {type: 'checkbox', checked: cut.all, id: 'cut-all'})
    every.onchange = () => {
      cut.all = every.checked
      moved()
    }
    last.push(element('label', {htmlFor: 'cut-all', textContent: 'Cut all'}), every)
  }
  if (cut.channel && !flat) {
    const ranged = element('input', {type: 'checkbox', checked: Boolean(cut.range), id: 'cut-range'})
    ranged.onchange = () => {
      // Where a single cut is stays what it was, for when it is needed again, or in 2D
      cut.range = ranged.checked ? openRange(cut.channel, cutPosition()) : null
      buildCut()
      $('cut-range').focus()
      faceCut()
    }
    parts.push(element('label', {htmlFor: 'cut-range', textContent: 'Range'}), ranged)
  }
  if (cut.channel && !flat && cut.range) {
    parts.push(...rangeCut(), ...last)
  } else if (cut.channel) {
    const [lo, hi] = cutRange()
    const step = Number(((hi - lo) / 500).toPrecision(2))
    const hue = slices[cut.channel] < 0
    const at = cutPosition()
    const value = at === null ? hue ? 0 : (lo + hi) / 2 : at
    const range = element('input', {type: 'range', min: lo, max: hi, step, value, ariaLabel: 'Position of the cut'})
    const number = element('input', {type: 'number', step: 'any', value: Number(value.toPrecision(4)), id: 'cut-at'})
    let through = null
    const move = v => {
      const turned = hue ? (v - (cutPosition() || 0)) / info.spaces[state.space].turn * 360 : 0
      cut.at = v
      // It no longer follows a color
      cut.through = ''
      through.value = ''
      if (flat) {
        moved()
        if (some('follows')) {
          // What is just as different, and what colors are mapped, depends on where the slice is
          refresh({dragging: true})
        }
        return
      }
      // Turn with the cut so that it always stays in view
      turn(state.camera.azimuth + turned, state.camera.elevation)
    }
    range.oninput = () => {
      renderer.sheet.hold = true
      number.value = Number(Number(range.value).toPrecision(4))
      move(Number(number.value))
    }
    range.onchange = () => {
      renderer.sheet.hold = false
      renderer.sheet.reset()
      redraw()
    }
    number.onchange = () => {
      if (number.value !== '') {
        range.value = number.value
        move(Number(number.value))
      }
    }
    range.className = 'wide'
    const [label, color] = controls(cut, info.cut, ['through'], (_, dragging) => {
      cut.at = null
      refresh({dragging}).then(() => {
        buildCut()
        faceCut()
      })
    })
    through = color.querySelector('input')
    parts.push(element('label', {htmlFor: 'cut-at', textContent: 'At'}), number, range, label, color)
    if (flat) {
      const {kind} = info.spaces[state.space]
      // Only offer what makes a difference
      const fields = [
        ...kind === 'polar' && hue ? ['opposite'] : [],
        ...kind === 'polar' && slices[cut.channel] === 2 ? ['polar', 'even'] : [],
        // An even wheel has no rings
        ...kind === 'polar' && slices[cut.channel] === 2 && plane.polar && !plane.even ? ['axis-on-top'] : [],
        'x',
        'y'
      ]
      parts.push(...controls(plane, info.plane, fields, name => {
        if (name === 'polar') {
          // The axes are not the same anymore
          showAll()
        }
        if (['polar', 'even'].includes(name)) {
          // What can be set depends on it, but what is in use stays where it is
          const inputs = () => [...$('cut').querySelectorAll('input, select')]
          const used = inputs().indexOf(document.activeElement)
          buildCut()
          inputs()[used]?.focus()
        }
        moved()
      }, {'axis-on-top': 'Axis on top'}))
    } else {
      parts.push(...last)
    }
  }
  $('cut').replaceChildren(...parts)
}

function buildDrawing() {
  const camera = info.camera
  const flat = state.view !== '3d'
  $('drawing').replaceChildren(
    ...flat ? [] : controls(state.camera, camera, Object.keys(camera), (name, dragging) => {
      if (name === 'focus') {
        // Look right at it
        state.camera.offset = []
        showCamera()
        refresh({dragging})
        return
      }
      const {distance, offset} = state.camera
      state.camera.distance = clamp(distance, 0.3, 16)
      state.camera.offset = offset.length ? [0, 1, 2].map(d => offset[d] ?? 0) : []
      turn(state.camera.azimuth, state.camera.elevation)
    }),
    ...controls(
      state, info.fields,
      [
        ...flat ? [] : ['projection', 'shading', 'walls', 'xray'],
        ...state.view === 'cie' || state.view in info.charts ? [] : ['proportions', 'detail'],
        ...['2d', 'cie'].includes(state.view) ? ['legend'] : [],
        'thickness',
        // Nothing else has lines with an edge
        ...['3d', ...stacked].includes(state.view) ? [] : ['casing'],
        'display',
        'fit',
        'fit-options',
        'background',
        'size',
        'scale'
      ],
      (name, dragging) => {
        if (name === 'fit') {
          // Every method has its own
          state['fit-options'] = {}
          const place = [...$('drawing').children].indexOf(document.activeElement)
          buildDrawing()
          $('drawing').children[place]?.focus()
        }
        refresh({dragging})
      },
      {xray: 'X-ray', 'fit-options': 'Fit options'}
    )
  )
}

// Whether solids are whole in 3D, and only have a cut as there is always one in 2D
let uncut = false

function fillSlices(scene) {
  // In 2D, there is always a slice to look at
  if (scene.view === '2d' && !scene.cut.channel) {
    scene.cut.channel = Object.keys(info.spaces[scene.space].slices)[0]
  }
  // And one that is a layer is always across something
  scene.layers.filter(l => ['slice', 'volume'].includes(l.type) && !l.channel).forEach(l => {
    l.channel = Object.keys(info.spaces[scene.space].cuts)[0] || ''
  })
  return scene
}

function overlook() {
  // What was under the pointer is no longer there
  looking++
  $('probe').hidden = true
}

let filling = 0

function moved() {
  // Something changed that only takes drawing it again
  overlook()
  remember()
  redraw()
  if (state.view === '2d' && some('fills')) {
    // Mapped colors are only those that were in sight, so get the others once this comes to rest
    clearTimeout(filling)
    filling = setTimeout(() => refresh({animate: false}), 250)
  }
}

function showAll() {
  // Ranges mean nothing once the axes are others
  Object.assign(state.plane, {x: null, y: null, stretch: false})
}

function leaveSpace() {
  // Values of one space mean nothing in another
  state.camera.offset = []
  showCamera()
  Object.assign(state.cut, {at: null, range: null})
  showAll()
  state.layers.filter(l => ['slice', 'volume'].includes(l.type)).forEach(l => {
    Object.assign(l, {at: null, ...l.type === 'volume' && {range: null}})
    if (!(l.channel in info.spaces[state.space].cuts)) {
      l.channel = ''
    }
  })
  state.layers.filter(l => l.type === 'area').forEach(l => { l.ranges = {} })
}

function build() {
  // Create all the controls

  // Where colors are in a CIE diagram has nothing to do with the space
  const names = ['title', 'view', ...info.spaceless.includes(state.view) ? [] : ['space'], 'theme']
  $('basics').replaceChildren(...controls(state, info.fields, names, name => {
    if (name === 'space') {
      // Channels differ from one space to the next
      if (!(state.cut.channel in info.spaces[state.space][state.view === '2d' ? 'slices' : 'cuts'])) {
        state.cut.channel = ''
      }
      leaveSpace()
      fillSlices(state)
      buildLayers()
      buildCut()
    } else if (name === 'view') {
      // What was shown of one is not what is shown of the other
      showAll()
      if (state.view === '2d' && !state.cut.channel) {
        uncut = true
      } else if (state.view === '3d') {
        if (uncut || !(state.cut.channel in info.spaces[state.space].cuts)) {
          // What was whole still is, and a tube cannot be cut out of a solid
          Object.assign(state.cut, {channel: '', at: null, through: '', range: null})
        }
        uncut = false
      }
      restart()
      fillSlices(state)
      build()
      $('basics').querySelector('select')
        .focus()
    }
    refresh()
  }))
  buildLayers()
  buildCut()
  buildDrawing()
}

async function refresh({animate = true, dragging = false} = {}) {
  // While something is dragged, finish drawing before looking at where it is now, or nothing would ever be drawn
  if (dragging && busy) {
    behind = true
    return
  }
  behind = false
  // Bring the drawing up to date with the scene

  document.documentElement.style.colorScheme = state.theme
  remember()
  const id = ++latest
  busy = true
  // Don't flicker if it won't take long
  const slow = setTimeout(() => {
    // Nobody would take it away again if something newer is already done
    if (id === latest) {
      status(WORKING)
    }
  }, 250)
  const keys = state.layers.map(identify)
  // There is nothing in between two slices
  const still = state.view !== '3d' || renderer.is2D
  try {
    const ready = {...await prepare(state, dragging), keys, animate: animate && !still && !calm.matches}
    if (id !== latest) {
      return
    }
    // The camera, the cut, slices, volumes, and areas can be moved while waiting
    sync(ready.scene, ready.at)
    renderer.update(ready)
    sliders.forEach(follow => follow())
    results = ready.plots
    showReports()
    overlook()
    if (!$('cut').contains(document.activeElement)) {
      buildCut()
    }
    $('view').style.background = renderer.backdrop()
    $('scene').ariaLabel = renderer.is2D ?
      `${{'2d': 'Slice of a color space', cie: 'CIE diagram'}[state.view] || `Chart of ${state.view}`}. Use the arrow keys to move, plus and minus to zoom.` :
      '3D model. Use the arrow keys to rotate, plus and minus to zoom.'
    status('')
    redraw()
  } catch (e) {
    if (id === latest) {
      status(e.message)
    }
  } finally {
    clearTimeout(slow)
    if (id === latest) {
      busy = false
      if (behind) {
        refresh({animate: false, dragging: true})
      }
    }
  }
}

// Fill in what a scene leaves out, which is only known once it makes sense
const complete = scene => ask('/complete', scene)

function load(scene) {
  // Show another scene, which has to be complete
  state = scene
  uncut = false
  results = []
  // These are all new, so what they are is the only way to recognize those of the file
  const known = new Set(initial.layers.map(l => JSON.stringify(l)))
  state.layers.filter(l => l.visible && known.has(JSON.stringify(l))).forEach(l => written.add(identify(l)))
  build()
  // A different scene has nothing in common with the last
  return refresh({animate: false})
}

// ---- Camera ----

function showCamera() {
  // Show where the camera is in the panel, unless that is about to be made again for another view
  const {azimuth, elevation, roll, distance, offset} = state.camera
  const label = [...$('drawing').querySelectorAll('label')].find(l => l.textContent === 'Offset')
  if (label) {
    const boxes = $('drawing').querySelectorAll('input[type="number"]')
    ;[azimuth, elevation, roll, distance].forEach((v, i) => { boxes[i].value = v })
    $(label.htmlFor).value = offset.join('; ')
  }
}

const wrap = azimuth => Math.round((((azimuth % 360) + 360) % 360) * 10) / 10 % 360

function turn(azimuth, elevation, roll = state.camera.roll) {
  const {camera} = state
  camera.azimuth = wrap(azimuth)
  camera.elevation = Math.round(clamp(elevation, -90, 90) * 10) / 10
  // No tilt is 0, and it can go either way from there
  camera.roll = Math.round(((((roll + 180) % 360) + 360) % 360 - 180) * 10) / 10
  showCamera()
  moved()
}

function approach(distance, offset = state.camera.offset) {
  // Look at something from another distance, or at something else
  state.camera.distance = Math.round(clamp(distance, 0.3, 16) * 100) / 100
  state.camera.offset = offset.some(v => v) ? offset.map(v => Math.round(clamp(v, -2, 2) * 1e5) / 1e5) : []
  turn(state.camera.azimuth, state.camera.elevation)
}

const zoom = factor => approach(state.camera.distance * factor)

function slide(dx, dy) {
  // Move what the camera looks at by pixels of the drawing. It may have turned or zoomed since that was drawn.
  sync()
  renderer.stage.refit()
  const by = renderer.view.across(dx, dy)
  approach(state.camera.distance, by.map((v, d) => (state.camera.offset[d] ?? 0) - v))
}

function rotate(x, y) {
  // Go around the vertical axis by degrees, following a drag even if the camera is tilted
  const {azimuth, elevation, roll} = state.camera
  const [c, s] = [Math.cos(roll * Math.PI / 180), Math.sin(roll * Math.PI / 180)]
  turn(azimuth - x * c - y * s, elevation + y * c - x * s)
}

function orbit(x, y, from = aim(state.camera)) {
  // Go around in any direction, which may tilt the camera. Rounding would add up, so this also gives where exactly it is.
  const to = swing(from, -x, y)
  const {azimuth, elevation, roll} = angles(to)
  turn(azimuth, elevation, roll)
  return to
}

// How many degrees it rotates by itself in a second
const SPIN = 20

function spin() {
  // Rotate by itself for as long as it took since the last frame, but not while someone is holding on to it

  if (!spinning) {
    return
  }
  if (renderer.is2D) {
    stopSpinning()
    return
  }
  const now = performance.now()
  // Nothing is drawn while the window is hidden, and it should carry on from there
  const time = Math.min(now - spun, 100) / 1000
  spun = now
  if (held || $('dialog').open) {
    return
  }
  const {camera} = state
  const exact = camera.azimuth + ahead - time * SPIN
  camera.azimuth = wrap(exact)
  // Without what rounding leaves out, it would not be smooth, or not move at all
  ahead = (exact - camera.azimuth + 540) % 360 - 180
  // Nobody could type if that changed all the time
  if (!$('drawing').contains(document.activeElement)) {
    showCamera()
  }
  // What is below the pointer is something else all the time
  overlook()
  sync()
}

function stopSpinning() {
  // Stay where it is by now, which is only remembered once it stops
  if (spinning) {
    spinning = false
    ahead = 0
    showCamera()
    remember()
    redraw()
  }
}

function faceCut() {
  // Turn toward the inside of the solid

  if (state.view !== '3d') {
    redraw()
    return
  }
  const {channel, range, flip} = state.cut
  const at = cutPosition()
  if (channel) {
    const {cuts, turn: whole} = info.spaces[state.space]
    const d = cuts[channel]
    if (range) {
      // Look right at what is missing, or if it is above and below, or in between, from where both ends can be seen
      const wide = ((range[1] - range[0]) % whole + whole) % whole
      const middle = range[0] + wide / 2 + (flip ? 0 : whole / 2)
      const [angle, up] = d < 0 ? [middle / whole * 360, 20] :
        d >= 2 ? [state.camera.azimuth, flip ? 15 : 35] : [d * 90 + (flip ? 65 : 30), 20]
      turn(angle, up, 0)
      return
    }
    if (d === 2) {
      turn(state.camera.azimuth, Math.max(35, Math.abs(state.camera.elevation)) * (flip ? -1 : 1), 0)
      return
    }
    if (d === 3) {
      // What is left is either in the middle, or around it
      turn(state.camera.azimuth, flip ? 50 : 20, 0)
      return
    }
    const angle = d < 0 ? (at || 0) / whole * 360 - 90 : d * 90 + 30
    turn(angle + (flip ? 180 : 0), 20, 0)
    return
  }
  redraw()
}

// ---- Tools ----

// What dragging does in 2D and in 3D, which can be `none`. Holding Shift moves, or if it already does, it does what is usual.
const USUAL = {flat: 'zoom', solid: 'turn'}
const tools = {...USUAL}
const kind = () => renderer.is2D ? 'flat' : 'solid'
// Whether zooming keeps the same scale for both axes, if they have that
let locked = false
let shifted = false

const dragged = () => {
  const tool = tools[kind()]
  const wanted = !shifted ? tool : tool === 'move' ? USUAL[kind()] : 'move'
  // A wheel can't be moved
  return wanted === 'move' && renderer.is2D && renderer.stage.frame?.whole ? 'none' : wanted
}

function homeRanges() {
  // The ranges that the scene was opened or saved with, unless they were for other axes
  const {x, y, stretch} = sameAxes(initial, state) ? initial.plane : {x: null, y: null, stretch: false}
  return {x, y, stretch}
}

function homeCamera() {
  // Where the scene was seen from. A color to look at is not a part of that.
  const {azimuth, elevation, roll, distance, offset} = initial.camera
  return {azimuth, elevation, roll, distance, offset: samePlace(initial, state) ? [...offset] : []}
}

function atHome() {
  const [home, now] = renderer.is2D ? [homeRanges(), state.plane] : [homeCamera(), state.camera]
  return Object.keys(home).every(name => JSON.stringify(home[name]) === JSON.stringify(now[name]))
}

function showTools() {
  // Tell what dragging does
  $('tools').hidden = !renderer.scene
  if (!renderer.scene) {
    return
  }
  const flat = renderer.is2D
  const now = dragged()
  $('scene').dataset.tool = !flat && now === 'zoom' ? 'closer' : now
  const {frame, tied, equal} = flat ? renderer.stage : {}
  const whole = Boolean(frame?.whole)
  const tool = tools[kind()]
  const other = tool === 'move' ? USUAL[kind()] : 'move'
  const does = {turn: 'rotate', orbit: 'rotate in any direction', zoom: flat ? 'zoom' : 'zoom, up to get closer', move: 'move'}
  for (const button of $('tools').querySelectorAll('[data-tool]')) {
    const {tool: name} = button.dataset
    button.ariaPressed = String(name === now)
    button.hidden = flat && ['turn', 'orbit'].includes(name)
    button.disabled = name === 'move' && whole
    button.title = button.disabled ? 'A color wheel stays in the middle' :
      `Drag to ${does[name]}${name === tool ? ', click to turn it off' : name === other ? ' (or hold Shift)' : ''}`
  }
  const play = $('spin')
  play.hidden = flat
  play.ariaPressed = String(spinning)
  play.title = spinning ? 'Stop rotating' : 'Keep rotating'
  const lock = $('lock')
  lock.hidden = !flat
  lock.disabled = !frame || !tied
  lock.ariaPressed = String(!lock.disabled && locked && Boolean(equal))
  lock.title = whole ? 'A color wheel stays round' : lock.disabled ? 'These axes have no scale in common' :
    lock.ariaPressed === 'true' ? 'Zooming keeps the proportions, click to let it stretch' : 'Keep the proportions'
  const home = $('home')
  const arrived = atHome()
  home.disabled = arrived && !(flat && (state.plane.x || state.plane.y))
  home.title = `${arrived && !home.disabled ? 'Show everything' : 'Back to the initial view'} (double-click)`
}

function goHome() {
  // Look at it like when it was opened or saved. If that is only a part in 2D, doing it again shows everything.
  if (renderer.is2D) {
    Object.assign(state.plane, atHome() ? {x: null, y: null, stretch: false} : homeRanges())
    if (!$('cut').contains(document.activeElement)) {
      buildCut()
    }
  } else {
    stopSpinning()
    Object.assign(state.camera, homeCamera())
    showCamera()
  }
  moved()
  renderer.stage.refit()
}

function setupTools() {
  tools.flat = ['move', 'none'].find(name => name === kept(TOOL)) || USUAL.flat
  tools.solid = ['orbit', 'zoom', 'move', 'none'].find(name => name === kept(TOOL_3D)) || USUAL.solid
  const pick = e => {
    const {tool: name} = e.currentTarget.dataset
    tools[kind()] = tools[kind()] === name ? 'none' : name
    keep(renderer.is2D ? TOOL : TOOL_3D, tools[kind()])
    if (name === 'turn' && state.camera.roll) {
      // This goes around the vertical axis, so have that upright again
      turn(state.camera.azimuth, state.camera.elevation, 0)
    }
    showTools()
  }
  for (const button of $('tools').querySelectorAll('[data-tool]')) {
    button.onclick = pick
  }
  $('spin').onclick = () => {
    if (spinning) {
      stopSpinning()
    } else {
      spinning = true
      spun = performance.now()
      redraw()
    }
    showTools()
  }
  locked = kept(LOCKED) === 'yes'
  $('lock').onclick = () => {
    locked = $('lock').ariaPressed !== 'true'
    keep(LOCKED, locked ? 'yes' : '')
    if (locked && !renderer.stage.equal) {
      // What is shown grows until it has the right proportions again
      state.plane.stretch = false
      moved()
    }
    showTools()
  }
  $('home').onclick = goHome
  const hold = down => {
    if (shifted !== down) {
      shifted = down
      showTools()
    }
  }
  window.addEventListener('keydown', e => e.key === 'Shift' && hold(true))
  window.addEventListener('keyup', e => e.key === 'Shift' && hold(false))
  window.addEventListener('blur', () => hold(false))
  // It may have been pressed while something else had the focus
  $('scene').addEventListener('pointermove', e => hold(e.shiftKey))
  $('scene').addEventListener('pointerdown', e => hold(e.shiftKey))
}

// ---- Getting around in 2D ----

function round(range) {
  // Leave out digits that make no difference for a range this wide
  const [a, b] = range
  const digits = Math.ceil(Math.log10(Math.max(Math.abs(a), Math.abs(b)) / (b - a))) + 4
  return range.map(v => Number(v.toPrecision(clamp(digits, 5, 15))))
}

// Whether there is still something to see, as numbers only have so many digits
const visible = range => !range || range[1] - range[0] > Math.max(...range.map(Math.abs)) * 1e-5

function show(x, y, stretch = state.plane.stretch) {
  // Show other ranges, everything if they are `null`, and the same as before if they are not given
  const {plane} = state
  if (!visible(x) || !visible(y)) {
    return
  }
  const pick = (range, old) => range === undefined ? old : range && round(range)
  Object.assign(plane, {x: pick(x, plane.x), y: stacked.includes(state.view) ? null : pick(y, plane.y)})
  plane.stretch = stretch && Boolean(plane.x || plane.y)
  if (!$('cut').contains(document.activeElement)) {
    buildCut()
  }
  moved()
  // The next move may come before this one is drawn
  renderer.stage.refit()
}

function pan(dx, dy) {
  // Move by pixels of the drawing
  const {x, y, w, h, whole} = renderer.stage.frame
  if (whole || (!dx && !dy)) {
    // A wheel stays in the middle, and a click is not a move
    return
  }
  const [u, v] = [dx / w * (x[1] - x[0]), dy / h * (y[1] - y[0])]
  show(x.map(n => n - u), y.map(n => n + v))
}

function magnify(factor, px, py) {
  // Keep what is under the pointer where it is
  if (!renderer.stage.frame) {
    // A new scene is about to be drawn
    return
  }
  const {x, y, whole, reach} = renderer.stage.frame
  if (whole) {
    // A wheel stays round, and only changes how far out it goes
    const range = [-reach * factor, reach * factor]
    show(range, range)
    return
  }
  const [u, v] = renderer.stage.at(px, py)
  show(x.map(n => u + (n - u) * factor), y.map(n => v + (n - v) * factor))
}

// ---- Interaction ----

let pointer = null
let looking = 0

async function inspect() {
  // Describe the color under the pointer

  const id = ++looking
  const found = pointer && !busy && renderer.view && renderer.pick(...pointer.map(v => v / upscale()))
  if (!found) {
    $('probe').hidden = true
    return
  }
  const box = $('probe')
  if (found.readout) {
    // Charts already have every value
    const {title, names, rows} = found.readout
    const table = element('div', {className: 'readout'}, element('b', {textContent: title}), ...names.map(
      n => element('b', {textContent: n})
    ))
    table.style.gridTemplateColumns = `repeat(${(names.length || 1) + 1}, auto)`
    if (!names.length) {
      table.append(element('b'))
    }
    for (const {label, color, edge, values} of rows) {
      const swatch = element('i')
      swatch.style.background = color
      if (edge) {
        swatch.style.boxShadow = `0 0 0 1px ${edge}`
      }
      table.append(
        element('span', {}, swatch, label), ...values.map(v => element('span', {className: 'value', textContent: v}))
      )
    }
    const hair = element('u')
    box.replaceChildren(table, hair)
    beside(box)
    const [px, py, tall] = found.line.map(v => v * upscale())
    Object.assign(hair.style, {left: `${px - box.spot[0] - 1}px`, top: `${py - box.spot[1] - 1}px`, height: `${tall}px`})
    return
  }
  const {text, rgb} = await ask('/probe', {
    space: state.space,
    point: found.point,
    light: found.light,
    white: state.diagram.white,
    display: state.display
  })
  if (id !== looking || !pointer) {
    return
  }
  const swatch = element('i')
  swatch.style.background = rgb ? css(rgb, state.display) : found.color
  box.replaceChildren(swatch, element('span', {textContent: text}))
  beside(box)
}

function beside(box) {
  // Show something next to the pointer, on the other side if there is no room
  box.hidden = false
  const {clientWidth, clientHeight} = $('view')
  const past = pointer[0] + 18 + box.offsetWidth + 8 > clientWidth
  const x = past ? Math.max(8, box.querySelector('u') ? pointer[0] - 18 - box.offsetWidth : clientWidth - box.offsetWidth - 8) :
    pointer[0] + 18
  const y = Math.max(8, Math.min(pointer[1] + 18, clientHeight - box.offsetHeight - 8))
  box.spot = [x, y]
  box.style.transform = `translate(${x}px, ${y}px)`
}

let queued = false
function look() {
  if (!queued) {
    queued = true
    requestAnimationFrame(() => {
      queued = false
      inspect().catch(() => { $('probe').hidden = true })
    })
  }
}

function interact() {
  const canvas = $('scene')
  let last = null
  // What the drag that is going on does, whether that is in 2D, by which finger, and for a zoom, where it started, what it
  // selects, and how far away the camera was
  let doing = ''
  let flat = false
  let finger = null
  let from = null
  let chosen = null
  let began = 0
  // Where exactly the camera is while it orbits
  let aimed = null
  // All fingers that are down, and for two of them, where their middle was, and how far apart they were
  const fingers = new Map()
  let pair = null
  // When and where a finger last tapped, and whether what it does now can be a tap
  let tapped = null
  let alone = true
  const place = e => {
    const box = canvas.getBoundingClientRect()
    return [(e.clientX - box.left) / upscale(), (e.clientY - box.top) / upscale()]
  }
  const measure = () => {
    const [[ax, ay], [bx, by]] = fingers.values()
    return {middle: [(ax + bx) / 2, (ay + by) / 2], apart: Math.max(20, Math.hypot(ax - bx, ay - by))}
  }
  const pinch = () => {
    // Follow two fingers, which can move and zoom at the same time
    const {middle: [x, y], apart} = measure()
    const [dx, dy] = [x - pair.middle[0], y - pair.middle[1]]
    if (flat && renderer.stage.frame) {
      pan(dx, dy)
      magnify(pair.apart / apart, x, y)
    } else if (!flat) {
      slide(dx, dy)
      approach(began / apart)
    }
    pair = {middle: [x, y], apart}
  }
  const highlight = selected => {
    chosen = selected
    const {frame} = renderer.stage
    const svg = $('marquee')
    svg.toggleAttribute('hidden', !selected?.kind)
    if (selected?.kind) {
      svg.setAttribute('viewBox', `0 0 ${canvas.clientWidth / upscale()} ${canvas.clientHeight / upscale()}`)
      const [gone, cropped, line] = outline(frame, selected)
      svg.querySelector('.gone').setAttribute('d', gone)
      svg.querySelector('.cropped').setAttribute('d', cropped)
      svg.querySelectorAll('.under, .line').forEach(path => path.setAttribute('d', line))
    }
  }
  const stop = () => {
    last = null
    doing = ''
    held = false
    fingers.clear()
    finger = null
    from = null
    highlight(null)
  }
  canvas.addEventListener('pointerdown', e => {
    if (doing && e.pointerId !== finger) {
      // Another finger doesn't zoom, but nobody wants what the first one selected by accident
      alone = false
      highlight(null)
      if (e.pointerType === 'touch' && fingers.size === 1 && doing !== 'none' && flat === renderer.is2D) {
        canvas.setPointerCapture(e.pointerId)
        fingers.set(e.pointerId, place(e))
        doing = 'pinch'
        pair = measure()
        began = state.camera.distance * pair.apart
      } else if (doing === 'zoom') {
        doing = 'none'
      }
      return
    }
    // It may never have been told that the last one ended
    stop()
    if (renderer.is2D && e.button) {
      return
    }
    finger = e.pointerId
    held = true
    alone = true
    flat = renderer.is2D
    doing = dragged()
    began = state.camera.distance
    aimed = null
    pointer = null
    look()
    canvas.setPointerCapture(e.pointerId)
    last = [e.clientX, e.clientY]
    from = place(e)
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, from)
    }
  })
  canvas.addEventListener('pointermove', e => {
    if (doing === 'pinch' && fingers.has(e.pointerId) && flat === renderer.is2D) {
      fingers.set(e.pointerId, place(e))
      pinch()
      return
    }
    if (doing && (e.pointerId !== finger || doing === 'none')) {
      return
    }
    if (doing && flat !== renderer.is2D) {
      // Something else is shown by now
      stop()
      return
    }
    if (doing === 'zoom' && flat) {
      const {frame, tied, equal} = renderer.stage
      const keeps = equal && (locked || !tied)
      highlight(frame ? enclose(renderer.stage, from, place(e), {
        across: stacked.includes(state.view),
        keep: keeps,
        begun: chosen?.kind === 'circle'
      }) : null)
      return
    }
    if (doing === 'zoom') {
      // From where it started, as steps this small would get lost
      approach(began * Math.exp((place(e)[1] - from[1]) * 0.006))
      return
    }
    if (doing === 'move') {
      if (!flat || renderer.stage.frame) {
        ;(flat ? pan : slide)((e.clientX - last[0]) / upscale(), (e.clientY - last[1]) / upscale())
      }
      last = [e.clientX, e.clientY]
      return
    }
    if (last) {
      const by = [e.clientX - last[0], e.clientY - last[1]].map(v => v * 0.45)
      if (doing === 'orbit') {
        aimed = orbit(...by, aimed || undefined)
      } else {
        rotate(...by)
      }
      last = [e.clientX, e.clientY]
      return
    }
    const box = canvas.getBoundingClientRect()
    pointer = [e.clientX - box.left, e.clientY - box.top]
    look()
  })
  const lift = e => {
    // Once one of two fingers is gone, the other doesn't do anything anymore
    if (doing === 'pinch' && fingers.has(e.pointerId)) {
      fingers.delete(e.pointerId)
      doing = 'none'
      finger = [...fingers.keys()][0]
      return true
    }
    return e.pointerId !== finger
  }
  canvas.addEventListener('pointerup', e => {
    if (lift(e)) {
      return
    }
    // Not every browser tells about a double tap
    const at = place(e)
    const close = (p, far) => p && Math.hypot(at[0] - p[0], at[1] - p[1]) * upscale() < far
    const tap = e.pointerType === 'touch' && alone && close(from, 10) && {time: e.timeStamp, at}
    const twice = tap && tapped && tap.time - tapped.time < 400 && close(tapped.at, 40)
    tapped = tap && !twice ? tap : null
    const selected = doing === 'zoom' && flat && renderer.is2D && renderer.stage.frame && chosen
    stop()
    if (selected?.kind) {
      const {tied, equal} = renderer.stage
      show(selected.x, selected.y, Boolean(tied && !(equal && locked)))
    } else if (twice) {
      goHome()
    }
  })
  canvas.addEventListener('pointercancel', e => {
    if (!lift(e)) {
      stop()
    }
  })
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && doing === 'zoom' && flat) {
      // The rest of this drag does nothing
      doing = 'none'
      highlight(null)
    }
  })
  canvas.addEventListener('pointerleave', () => {
    pointer = null
    look()
  })
  canvas.addEventListener('wheel', e => {
    // Dragging is what zooms in 2D, so only scrolling doesn't, as it is easy to do by accident. Browsers say that Ctrl is
    // held when pinching on a trackpad, which comes in a lot smaller steps than those of a mouse that scrolls.
    const wanted = e.ctrlKey || e.metaKey
    if (renderer.is2D && !wanted) {
      return
    }
    e.preventDefault()
    const factor = Math.exp(e.ctrlKey ? clamp(e.deltaY * 0.01, -0.15, 0.15) : e.deltaY * 0.0015)
    if (renderer.is2D) {
      const box = canvas.getBoundingClientRect()
      magnify(factor, (e.clientX - box.left) / upscale(), (e.clientY - box.top) / upscale())
    } else {
      zoom(factor)
    }
  }, {passive: false})
  canvas.addEventListener('dblclick', () => {
    goHome()
  })
  canvas.addEventListener('keydown', e => {
    const turns = {ArrowLeft: [5, 0], ArrowRight: [-5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5]}
    if (renderer.is2D) {
      if (!renderer.stage.frame) {
        return
      }
      const {left, top, w, h} = renderer.stage.frame
      if (e.key in turns) {
        e.preventDefault()
        const [x, y] = turns[e.key]
        pan(x * 6, y * 6)
      } else if (['+', '=', '-'].includes(e.key)) {
        magnify(e.key === '-' ? 1.1 : 1 / 1.1, left + w / 2, top + h / 2)
      }
      return
    }
    if (e.key in turns && e.shiftKey) {
      e.preventDefault()
      slide(...turns[e.key].map(v => v * 6))
    } else if (e.key in turns) {
      e.preventDefault()
      const [x, y] = turns[e.key]
      ;(tools.solid === 'orbit' ? orbit : rotate)(-x, y)
    } else if (['+', '=', '-'].includes(e.key)) {
      zoom(e.key === '-' ? 1.1 : 1 / 1.1)
    }
  })
  // What was drawn for another size would be stretched until the next frame, so don't wait for that
  new ResizeObserver(() => {
    sync()
    paint()
  }).observe($('view'))
}

function download(blob, name) {
  const link = element('a', {href: URL.createObjectURL(blob), download: name})
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}

async function saveImage() {
  // Ask where to save before creating anything, as browsers only allow asking right after a click

  // This is what it should look like
  stopSpinning()
  const create = async () => {
    const image = await renderer.image()
    redraw()
    return image
  }
  const suggestion = `${fileName()}.png`
  if (window.showSaveFilePicker) {
    let file = null
    try {
      file = await window.showSaveFilePicker({
        suggestedName: suggestion,
        types: [{accept: {'image/png': ['.png']}}]
      })
    } catch (e) {
      if (e.name === 'AbortError') {
        return ''
      }
      // It is there, but not allowed, so ask for a name instead
    }
    if (file) {
      const blob = await create()
      const stream = await file.createWritable()
      await stream.write(blob)
      await stream.close()
      return `Saved ${file.name}`
    }
  }

  // Not all browsers let a page choose the folder
  let name = await askName({
    title: 'Save image as',
    name: suggestion,
    about: 'It goes to where this browser puts downloads.',
    action: 'Save'
  }, async wanted => ({done: wanted}))
  if (!name) {
    return ''
  }
  if (!name.toLowerCase().endsWith('.png')) {
    name += '.png'
  }
  download(await create(), name)
  return `Saving ${name}`
}

function fileName() {
  const base = current ? baseName(current).replace(/\.json$/i, '') : state.title || `${state.space}-scene`
  return base.toLowerCase().replace(/[^\w.-]+/g, '-')
}

function within() {
  // Get the name of the current scene, starting at the folder for scenes, if it is anywhere in there
  const {folder} = info
  const own = current.startsWith(folder) && '\\/'.includes(current.charAt(folder.length) || ' ')
  return own ? current.slice(folder.length + 1).replaceAll('\\', '/') : ''
}

// Where names of files start from
const startsFrom = () => current && !within() ? current.slice(0, -baseName(current).length - 1) : info.folder

// Layers that can't be shown in this view, and that nobody hid on purpose
const unused = () => places(false).filter(i => state.layers[i].visible)

function undecided() {
  // Those that nobody decided to keep yet. Saving them with the same view before was such a decision.
  const all = unused()
  return initial.view === state.view ? all.filter(i => !written.has(identify(state.layers[i]))) : all
}

async function sift(all) {
  // Ask what to do with layers that aren't shown, and get those to leave out, or nothing if it shouldn't be saved at all

  if (!all.length) {
    return []
  }
  // Without anything else, there would be nothing to see, so that shouldn't be what is suggested
  const others = places(true).length > 0
  const [action, other] = others ? ['Leave out', 'Keep'] : ['Keep', 'Leave out']
  const answer = await askSure({
    title: `Keep ${all.length} ${all.length === 1 ? 'layer' : 'layers'} not shown in this view?`,
    about: others ? 'If left out, undo brings them back in the window.' : 'No layer is shown in this view, so there would be nothing to see without them.',
    action,
    other
  })
  return answer ? (answer === 'other') === others ? [] : all : null
}

async function store(name, agreed, unwanted = []) {
  // Save the scene without the layers that are unwanted, or tell what has to be agreed to first

  // What was just picked may not be there yet
  await picker.work
  const scene = structuredClone(state)
  const wanted = state.layers.filter((l, i) => l.visible && !unwanted.includes(i)).map(identify)
  scene.layers = scene.layers.filter((_, i) => !unwanted.includes(i))
  const allowed = {overwrite: false, create: false, ...agreed}
  const saved = await ask('/save', {scene, name, current, ...allowed})
  if (saved.exists) {
    return {
      problem: `${saved.exists} already exists.`,
      action: 'Replace it',
      agreed: {...allowed, overwrite: true}
    }
  }
  if (saved.missing) {
    return {
      problem: `There is no folder ${saved.missing} yet.`,
      action: 'Create it and save',
      agreed: {...allowed, create: true}
    }
  }
  begin(scene)
  written = new Set(wanted)
  showTools()
  belongs(saved.path, saved.files)
  if (unwanted.length) {
    // This can be undone, but not together with something else
    settle()
    drop(unwanted)
    await refresh({animate: false})
  } else {
    remember()
  }
  return {done: `Saved ${saved.file}`}
}

async function saveAs() {
  // Another file is another decision, no matter what was kept before
  const unwanted = await sift(unused())
  return unwanted ? nameIt(unwanted) : ''
}

function nameIt(unwanted, first = null) {
  return askName({
    title: 'Save scene as',
    name: current ? within() || baseName(current) : `${fileName()}.json`,
    about: `Saved in ${startsFrom()}. The name can include a folder.`,
    action: 'Save',
    first
  }, (name, agreed) => store(name, agreed, unwanted))
}

async function save() {
  const unwanted = await sift(undecided())
  if (!unwanted) {
    return ''
  }
  const found = await store(current, {overwrite: true}, unwanted)
  // Its folder could be gone
  return found.done || nameIt(unwanted, found)
}

async function open(name) {
  // Go to another scene, or a new one if there is no name. If it is the current one, it is read again.

  const lost = essence(state) !== original
  const about = `The changes to ${current ? baseName(current) : 'this scene'} are not saved.`
  let found = {path: ''}
  if (name === '?') {
    found = await askName({
      title: 'Open scene',
      name: '',
      about: `Starts from ${startsFrom()}. The name can include a folder.`,
      action: 'Open'
    }, async (wanted, agreed) => {
      const answer = await ask('/open', {name: wanted, current})
      return lost && !agreed ? {problem: about, action: 'Discard them and open', agreed: true} : {done: answer}
    })
    if (!found) {
      return
    }
  } else {
    if (lost && !await askSure({title: 'Discard changes?', about, action: 'Discard'})) {
      return
    }
    if (name) {
      found = await ask('/open', {name, current})
    }
  }
  const {scene, path, files} = found
  const next = scene || structuredClone(info.starter)
  begin(next)
  if (path !== current) {
    forget()
  }
  belongs(path, files)
  await load(next)
}

async function loadLink() {
  // The same as pasting what is there as JSON and applying it
  const scene = await askName({
    title: 'Load JSON from a link',
    label: 'Link',
    name: '',
    about: 'It replaces the scene as if it was pasted, which can be undone. Links to a gist, or to a file on GitHub, work as well.',
    action: 'Load'
  }, async link => {
    const text = await readLink(link)
    try {
      JSON.parse(text)
    } catch (e) {
      throw new Error(`What is there is not JSON: ${e.message}`, {cause: e})
    }
    return {done: await complete(JSON.parse(text))}
  })
  if (scene) {
    await load(scene)
  }
}

function act(id, action) {
  $(id).addEventListener('click', async () => {
    try {
      notice(await action())
    } catch (e) {
      status(e.message)
    }
  })
}

// Commands that draw a scene, for whatever they are pasted into. It is not known what that is, as it doesn't have to be
// on this computer.

const escaped = c => `\\u${(0x10000 + c.charCodeAt(0)).toString(16).slice(1)}`
// Not everything passes on more than ASCII as it is
const plain = (scene, indent) => JSON.stringify(scene, null, indent).replace(/[^\n -~]/g, escaped)
const SHELLS = {
  'Bash, Zsh': (command, scene) => `${command} <<'SCENE'\n${plain(scene, 2)}\nSCENE\n`,
  PowerShell: (command, scene) => `@'\n${plain(scene, 2)}\n'@ | ${command}\n`,
  'Command Prompt': (command, scene) => {
    // It only takes a single line, where quotes can't be escaped, and some characters mean something even in quotes
    const text = plain(scene).replace(/\\["\\]|[%!^&|<>]/g, c => escaped(c.at(-1)))
    const line = `echo ${text} | ${command}\n`
    if (line.length > 8000) {
      throw new Error('This scene is too long for Command Prompt, but PowerShell can take it')
    }
    return line
  }
}

function offerCommands() {
  const menu = $('shells')
  for (const [name, write] of Object.entries(SHELLS)) {
    const button = element('button', {type: 'button', textContent: name})
    button.onclick = async () => {
      menu.hidePopover()
      try {
        // What is in the box counts, even if it is not applied
        const scene = JSON.parse($('json').value)
        // It is not installed anywhere, so this is for the folder that it is in
        await navigator.clipboard.writeText(write(`node src/cli.js render - -o ${fileName()}.png`, scene))
        notice(`Copied a command for ${name}`)
      } catch (e) {
        status(e.message)
      }
    }
    menu.append(button)
  }
  menu.addEventListener('beforetoggle', () => {
    // Usually above, as there is little below
    const {left, top, bottom} = $('copy').getBoundingClientRect()
    const above = top > 200
    menu.style.left = `${left}px`
    menu.style.top = above ? 'auto' : `${bottom + 4}px`
    menu.style.bottom = above ? `${innerHeight - top + 4}px` : 'auto'
  })
  // It would stay where it is
  $('panel').addEventListener('scroll', () => menu.hidePopover())
}

// What is about the screen, and not about the scene, is kept by the browser

function kept(name) {
  try {
    return localStorage.getItem(name) || ''
  } catch {
    // It may not be allowed to keep anything
    return ''
  }
}

function keep(name, value) {
  try {
    localStorage.setItem(name, value)
  } catch { /* Then it only lasts until the window is closed */ }
}

function fold(folded) {
  // Hide the controls, or show them again. What is drawn follows, as there is more room or less.
  $('fold').ariaExpanded = String(!folded)
  $('fold').title = folded ? 'Show the controls' : 'Hide the controls'
}

function setupWidth() {
  // Have the controls be as wide as wanted, but leave some of the window to what is drawn

  const edge = $('widen')
  const [usual, most] = [340, () => Math.max(340, Math.floor(window.innerWidth * 0.6))]
  // This may be too much for now, but not for a larger window
  let wanted = parseFloat(kept(WIDTH)) || usual
  const width = () => clamp(wanted, usual, most())
  const apply = () => {
    document.documentElement.style.setProperty('--panel', `${width()}px`)
    Object.assign(edge, {ariaValueMin: String(usual), ariaValueMax: String(most()), ariaValueNow: String(width())})
  }
  const widen = value => {
    wanted = clamp(Math.round(value), usual, most())
    apply()
  }
  const keepWidth = () => keep(WIDTH, wanted === usual ? '' : String(wanted))

  apply()
  window.addEventListener('resize', apply)

  // How far the pointer is from the edge
  let off = null
  edge.onpointerdown = e => {
    if (e.button === 0) {
      edge.setPointerCapture(e.pointerId)
      off = window.innerWidth - width() - e.clientX
      document.body.classList.add('widening')
    }
  }
  edge.onpointermove = e => {
    if (off !== null) {
      widen(window.innerWidth - e.clientX - off)
    }
  }
  edge.onpointerup = edge.onpointercancel = () => {
    if (off !== null) {
      off = null
      document.body.classList.remove('widening')
      keepWidth()
    }
  }
  edge.ondblclick = () => {
    widen(usual)
    keepWidth()
  }
  edge.onkeydown = e => {
    const step = {ArrowLeft: 20, ArrowRight: -20}[e.key]
    if (step) {
      e.preventDefault()
      widen(width() + step)
      keepWidth()
    }
  }
}

function sections() {
  // Open and close sections like they were the last time
  let saved = {}
  try {
    saved = JSON.parse(kept(SECTIONS) || '{}')
  } catch { /* Then they are how they usually are */ }
  for (const section of document.querySelectorAll('#panel details')) {
    const {name} = section.dataset
    section.open = saved[name] ?? section.open
    section.querySelector('summary').addEventListener('click', () => {
      // It is about to change
      saved[name] = !section.open
      keep(SECTIONS, JSON.stringify(saved))
    })
  }
}

// Text that is typed, but not used yet
let typed = {}

// Whether there is any of that
const typing = () => typed.box === document.activeElement && typed.box.value !== typed.value

function shortcuts() {
  // Do what everyone is used to
  $('undo').title = `Undo (${shortcut('Z')})`
  $('redo').title = `Redo (${shortcut('Z', true)})`
  $('save-as').title = `Save scene as… (${shortcut('S', true)})`

  const note = e => {
    typed = e.target.matches('input:is([type="text"], [type="number"])') ? {box: e.target, value: e.target.value} : {}
  }
  window.addEventListener('focusin', note)
  window.addEventListener('change', note)
  // Things that are done quickly one after another are still different changes
  window.addEventListener('pointerdown', () => present && settle(), true)
  window.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) {
      return
    }
    const key = e.key.toLowerCase()
    if (key === 's') {
      e.preventDefault()
    }
    if ($('dialog').open) {
      // Undo is only about what is typed there
      return
    }
    if (key === 's') {
      if (e.repeat) {
        return
      }
      if (typing()) {
        // This is what makes use of what was typed
        const {box} = typed
        box.blur()
        box.focus()
      }
      $(e.shiftKey ? 'save-as' : 'save-scene').click()
    } else if ((key === 'z' || (key === 'y' && e.ctrlKey)) && !typing() &&
        // Neither JSON nor what to search for is a part of the scene, so there it is up to the browser
        !['json', 'search'].includes(document.activeElement.id)) {
      e.preventDefault()
      $(key === 'y' || e.shiftKey ? 'redo' : 'undo').click()
    }
  })
}

async function choose(path) {
  try {
    await open(path)
  } catch (e) {
    status(e.message)
  }
  // It may not have been opened after all
  $('open').value = current
}

function setup() {
  picker = new Picker({
    channels: info.channels,
    ask,
    looks: () => ({display: state.display, fit: state.fit, 'fit-options': state['fit-options']}),
    space: () => state.space,
    marked: preview
  })
  $('open').onchange = e => choose(e.target.value)
  search()
  act('reset', () => open(current))
  $('undo').onclick = () => travel(done, undone)
  $('redo').onclick = () => travel(undone, done)
  shortcuts()
  $('upscale').value = kept(UPSCALE)
  if ($('upscale').selectedIndex < 0) {
    $('upscale').value = ''
  }
  $('upscale').onchange = e => {
    keep(UPSCALE, e.target.value)
    overlook()
    redraw()
  }
  $('away-toggle').onclick = () => {
    listed = !listed
    buildAway()
  }
  $('away-remove').onclick = () => {
    drop(places(false))
    $('add').focus()
    refresh()
  }
  setupTools()
  sections()
  setupWidth()
  fold(kept(FOLDED) === 'yes')
  $('fold').onclick = () => {
    const folded = $('fold').ariaExpanded === 'true'
    // From here on it is animated, but not when the window opens
    document.body.classList.add('folding')
    fold(folded)
    keep(FOLDED, folded ? 'yes' : '')
  }
  $('add').onchange = e => {
    const type = e.target.value
    e.target.value = ''
    if (type) {
      const fields = Object.entries(info.layers[type]).map(([n, f]) => [n, structuredClone(f.default)])
      state.layers.push({type, visible: true, title: '', ...Object.fromEntries(fields)})
      fillSlices(state)
      buildLayers()
      // It is below all others, which may be out of sight. There may not be enough room for more than its name.
      const added = $('layers').lastElementChild
      ;[added, added.querySelector('header')].forEach(part => part.scrollIntoView({block: 'nearest'}))
      refresh()
    }
  }
  act('apply', async () => load(await complete(JSON.parse($('json').value))))
  act('from-link', loadLink)
  act('save-image', saveImage)
  act('save-scene', () => current ? save() : saveAs())
  act('save-as', () => saveAs())
  offerCommands()
  interact()
}

async function start() {
  info = await begins()
  $('version').textContent = `Color.js Explorer ${info.version} · Color.js ${info.library}`
  const working = new URLSearchParams(location.search).has('render')
  try {
    renderer = new Renderer($('under'), $('scene'), $('over'))
  } catch (e) {
    if (working) {
      // Someone is waiting for this
      const job = await ask('/job')
      await ask('/failed', {id: job.id, error: e.message, lost: true})
    }
    throw e
  }
  if (working) {
    await work()
    return
  }
  setup()
  // After a reload, carry on with the same file
  let scene = null
  let path = info.first
  if (location.hash) {
    try {
      scene = JSON.parse(decodeURIComponent(location.hash.slice(1)))
      path = history.state?.path || ''
      // If something in it is wrong, then that is still there to be fixed
      scene = await complete(scene).catch(() => scene)
    } catch {
      // Not one of ours
    }
  }
  let opened = {path: ''}
  let problem = ''
  try {
    opened = path ? await ask('/open', {name: path, current: ''}) : opened
  } catch (e) {
    problem = e.message
  }
  const source = opened.scene || info.starter
  begin(source)
  belongs(opened.path, opened.files)
  try {
    await load(scene || source)
  } catch {
    await load(source)
  }
  if (problem) {
    status(problem)
  }
}

start().catch(e => status(e.message))
