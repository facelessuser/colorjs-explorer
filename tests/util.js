// What tests have in common

import assert from 'node:assert/strict'
import {normalize, plot} from '../src/scene.js'

export function close(a, b, off = 1e-6, message = '') {
  // Compare lists of numbers, where nothing is only the same as nothing
  assert.equal(a.length, b.length, message)
  a.forEach((v, i) => {
    assert(v === b[i] || Math.abs(v - b[i]) <= off, `${message} ${JSON.stringify(a)} should be ${JSON.stringify(b)}`)
  })
}

export function draw(layers, scene = {}) {
  // Plot layers, none of which should fail
  const result = plot(normalize({...scene, layers}))
  result.plots.forEach(({error}, i) => assert.equal(error, undefined, `${layers[i].type}: ${error}`))
  return result
}
