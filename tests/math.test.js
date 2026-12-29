// Test the math that is not a part of Color.js, and how the library is used

import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as diagrams from '../src/chromaticity.js'
import {METHODS, SPACES, chromaticity, convert, findSpace, fit, inGamut, make, read, values, write} from '../src/color.js'
import * as contours from '../src/contours.js'
import {Path, ease} from '../src/curves.js'
import {place, probe, sample, unplace} from '../src/geometry.js'
import {CHOICES} from '../src/fields.js'
import {close} from './util.js'

test('positions can be turned back into colors in every space', () => {
  const color = read('color(srgb 0.2 0.5 0.7)')
  for (const space of Object.keys(SPACES)) {
    close(values(unplace(place(color, space), space), 'srgb'), color.coords, 1e-3, space)
  }
})

test('hue goes around', () => {
  close(place(make('oklch', [0.5, 0.2, 90]), 'oklch'), [0, 0.2, 0.5])
  close(place(make('oklab', [0.5, 0.1, -0.2]), 'oklab'), [0.1, -0.2, 0.5])
  assert(probe('oklch', place(read('red'), 'oklch')).endsWith('#ff0000'))
  assert(probe('oklch', [0.4, 0, 0.7]).includes('outside srgb'))
})

test('spaces are known by what CSS calls them', () => {
  assert.equal(findSpace('display-p3'), 'p3')
  assert.equal(findSpace('oklch'), 'oklch')
  assert.equal(findSpace('nope'), undefined)
})

test('text can be read again in every space', () => {
  const rgb = [0.9, 0.5, 0.2]
  for (const space of Object.keys(SPACES)) {
    const text = write(convert(make('srgb', rgb, 0.5), space))
    const color = read(text)
    assert.equal(color.space.id, space, text)
    close([...values(color, 'srgb'), color.alpha], [...rgb, 0.5], 1e-3, text)
  }
})

test('every method maps into the gamut, and leaves the color it is given alone', () => {
  for (const method of METHODS) {
    const color = read('color(display-p3 0 1 0)')
    const before = structuredClone(color.coords)
    assert(inGamut(convert(fit(color, 'srgb', method), 'srgb'), 'srgb', {epsilon: 1e-4}), method)
    assert.deepEqual(color.coords, before, method)
  }
})

test('colors that are nowhere are refused instead of waiting forever', () => {
  for (const coords of [[0.5, Infinity, 30], [0.5, NaN, 30], [0.5, 1e30, 30]]) {
    assert.throws(() => fit(make('oklch', coords), 'srgb', 'css'), RangeError)
  }
})

test('chromaticities are relative to the white of a space', () => {
  // What is known about the primaries of ProPhoto, which has D50, and sRGB, which has D65
  close(chromaticity(make('prophoto-linear', [1, 0, 0])), [0.7347, 0.2653], 1e-4)
  close(chromaticity(make('prophoto-linear', [0, 1, 0])), [0.1596, 0.8404], 1e-4)
  close(chromaticity(make('srgb-linear', [1, 0, 0])), [0.64, 0.33], 1e-4)
  close(diagrams.place([0.64, 0.33], 'uv-1976', 'D65'), [0.4507, 0.5229], 1e-4)
})

test('what can be seen', () => {
  assert(diagrams.visible(0.3127, 0.329))
  assert(!diagrams.visible(0.05, 0.1))
  // The green primary of ProPhoto doesn't exist
  assert(!diagrams.visible(0.1596, 0.8404))
})

test('easings', () => {
  assert.equal(ease('linear')(0.3), 0.3)
  close([ease('ease')(0.5), ease('ease-in-out')(0.5)], [0.8024, 0.5], 1e-4)
  close([ease('ease')(0), ease('ease')(1)], [0, 1])
})

test('paths go through all colors, hues being continuous', () => {
  const colors = ['orange', 'rebeccapurple', 'lime'].map(read)
  const path = new Path(colors, {space: 'oklch', hue: 'longer'})
  const at = [0, 0.5, 1].map(t => values(path.at(t), 'srgb'))
  at.forEach((rgb, i) => close(rgb, values(colors[i], 'srgb'), 1e-4))
})

const far = (x, y) => Math.hypot(x, y)

test('contours are closed, and right everywhere', () => {
  for (const f of [far, (x, y) => far(x, y * 50), (x, y) => Math.max(Math.abs(x), Math.abs(y))]) {
    const lines = contours.follow(f, 0.5, [0, 0], [1, 1])
    assert.equal(lines.length, 1)
    close(lines[0][0], lines[0].at(-1))
    lines[0].forEach(p => close([f(...p)], [0.5], 1e-5))
  }
  assert.deepEqual(contours.follow(far, 50, [0, 0], [1, 1]), [])
})

test('contours can be clipped', () => {
  const lines = contours.clip([[0, 0], [1, 0], [2, 0], [3, 0]], x => x < 0.5 || x > 1.5)
  assert.equal(lines.length, 2)
  close([lines[0].at(-1)[0], lines[1][0][0]], [0.5, 1.5], 1e-5)
  // A closed one that starts in the middle of what is kept stays in one piece
  const square = [[1, 0], [1, 1], [-1, 1], [-1, -1], [1, -1], [1, 0]]
  assert.equal(contours.clip(square, x => x > 0).length, 1)
})

const SOLID = {space: 'xyz-d65', display: 'srgb', fit: 'raytrace', detail: 'draft', gamut: 'srgb', within: '', full: false}
const lights = (options, stop = 1) => sample({...SOLID, ...options}, 0, stop)[0]

test('a peak is the luminance of the white of any gamut', () => {
  for (const gamut of CHOICES.gamuts) {
    const found = lights({gamut, peak: 1000}).filter((v, i) => i % 3 === 1 && Number.isFinite(v))
    close([Math.max(...found) / (1000 / 203)], [1], 1e-4, gamut)
  }
  // It is the same light, only more of it
  const [bright, plain] = [812, null].map(peak => lights({gamut: 'rec2020', peak}, 6))
  assert(plain.some(v => v > 0.5))
  plain.forEach((v, i) => assert(Number.isNaN(v) || Math.abs(bright[i] - v * 4) < 1e-5))
  // What is brighter can be brought back
  const back = lights({space: 'srgb', peak: 1000, within: 'srgb'}).filter(Number.isFinite)
  assert(Math.max(...back) < 1.0001)
})
