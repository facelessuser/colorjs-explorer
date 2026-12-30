// Answers what the page asks for, no matter how it asks. It knows nothing about servers, threads, or files.
//
// Solids and slices are a lot of work, which is left to whoever is given as `get`. It is called with the name of what to
// use of `WORK`, its options, and how many there are to do.

import {WHITE_POINTS, describe, encode} from './chromaticity.js'
import {VERSION as LIBRARY} from './color.js'
import {CHOICES, DETAIL, LAYERS, LAYOUTS, SceneError} from './fields.js'
import * as geometry from './geometry.js'
import * as scenes from './scene.js'

const {sample, sampleMapped, sampleSurfaces} = geometry
export const WORK = {sample, sampleMapped, sampleSurfaces}

// What the page starts with
export const info = () => ({...scenes.info(), library: LIBRARY})

// What went wrong, which is only worth more than a few words if nobody expected it
export const explain = e => e instanceof SceneError || e instanceof SyntaxError ? e.message : `${e.name}: ${e.message}`

function layerOf(scene, index) {
  const layer = scene.layers[index]
  if (!layer) {
    throw new SceneError(`There is no layer ${index}`)
  }
  return layer
}

function model({scene: given, layer: index, full}, get) {
  // Get the points of a solid, or of all the surfaces of a layer
  const scene = scenes.normalize(given)
  const layer = layerOf(scene, index)
  const {surfaces} = LAYERS[layer.type]
  if (surfaces) {
    const options = surfaces(layer, scene)
    return get('sampleSurfaces', options, options.grid[0] * options.surfaces.length)
  }
  const {gamut, within, peak = null} = layer
  const looks = Object.fromEntries([...geometry.SHOWN, 'detail'].map(k => [k, scene[k]]))
  return get('sample', {...looks, gamut, within, peak, full: Boolean(full)}, DETAIL[scene.detail][0])
}

function mapped({scene: given, layer, quick}, get) {
  // Get the colors of a slice after they were mapped
  const scene = scenes.normalize(given)
  if (quick) {
    scene.detail = 'draft'
  }
  const options = geometry.lattice(layerOf(scene, layer), scene)
  return get('sampleMapped', options, options.grid[1] + 1)
}

function probe({light, white, display, space, point}) {
  // Describe what is under the pointer
  if (!light) {
    if (!Object.hasOwn(LAYOUTS, space)) {
      throw new SceneError(`There is no color space '${space}'`)
    }
    return {text: geometry.probe(space, point)}
  }
  if (!Object.hasOwn(WHITE_POINTS, white) || !CHOICES.displays.includes(display)) {
    throw new SceneError('There is no such white point or display')
  }
  const most = Math.max(...light)
  return {text: describe(light, white, display), rgb: encode(light.map(v => Math.max(0, v / most)), display)}
}

export function answer(path, data, get) {
  // Answer a request, there being nothing if it is about something else
  switch (path) {
    case '/plot':
      return scenes.plot(scenes.normalize(data))
    case '/complete':
      return scenes.normalize(data)
    case '/model':
      return model(data, get)
    case '/mapped':
      return mapped(data, get)
    case '/probe':
      return probe(data)
    case '/preview':
      return scenes.preview(data.colors, data.scene)
    case '/pick':
      return scenes.pick(data)
    default:
      return undefined
  }
}
