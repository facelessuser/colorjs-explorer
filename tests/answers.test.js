// Test answering what the page asks for

import assert from 'node:assert/strict'
import {test} from 'node:test'
import {WORK, answer, info} from '../src/answers.js'

test('all parts together are the same as doing it at once', () => {
  for (const [path, layer, more] of [
    ['/model', {type: 'gamut'}, {}],
    ['/model', {type: 'delta-e', colors: ['red', 'blue']}, {space: 'oklab'}],
    ['/mapped', {type: 'mapped'}, {view: '2d'}]
  ]) {
    const data = {scene: {detail: 'draft', layers: [layer], ...more}, layer: 0, full: false}
    const share = (part, parts) => answer(path, data, (work, options, count) =>
      WORK[work](options, ...[part, part + 1].map(i => Math.floor(count * i / parts))))
    const whole = share(0, 1)
    const found = Array.from({length: 7}, (_, i) => share(i, 7))
    assert(whole[0].length, layer.type)
    whole.forEach((all, i) => assert.deepEqual(found.flatMap(f => [...f[i]]), [...all], layer.type))
  }
})

test('what is not about color is left to others', () => {
  assert.equal(answer('/save', {}), undefined)
  assert(info().library)
})
