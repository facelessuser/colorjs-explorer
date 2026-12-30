// Test the server, and what the command line does with files

import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import http from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after, before, test} from 'node:test'
import {change, outputs} from '../src/commands.js'
import {DETAIL, LAYERS, SceneError} from '../src/fields.js'
import * as geometry from '../src/geometry.js'
import {info, normalize} from '../src/scene.js'
import {Jobs, Server, find} from '../src/server.js'
import {close} from './util.js'

let [folder, server] = ['', null]

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'explorer-test-'))
  server = await new Server({folder: join(folder, 'scenes')}).listen()
})

after(async () => {
  await server.close()
  await rm(folder, {recursive: true, force: true})
})

function request(method, path, {body = null, headers = {}} = {}) {
  // Not with `fetch`, as that doesn't allow for another host
  return new Promise((done, reject) => {
    const asked = http.request({host: '127.0.0.1', port: server.port, method, path, headers}, response => {
      const parts = []
      response.on('data', part => parts.push(part))
      response.on('end', () => done({status: response.statusCode, body: Buffer.concat(parts)}))
    })
    asked.on('error', reject)
    asked.end(body)
  })
}

const send = (path, data) => request('POST', path, {body: JSON.stringify(data), headers: {'X-Explorer': '1'}})

async function ask(path, data, expected = 200) {
  const {status, body} = await send(path, data)
  assert.equal(status, expected, body.toString().slice(0, 200))
  return JSON.parse(body)
}

const bytes = parts => Buffer.concat(parts.map(p => new Uint8Array(p.buffer)))

test('the page', async () => {
  const {status, body} = await request('GET', '/')
  assert.equal(status, 200)
  for (const [, path] of body.toString().matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    assert.equal((await request('GET', path)).status, 200, path)
  }
  for (const path of ['/nope', '/../package.json', '/constructor']) {
    assert.equal((await request('GET', path)).status, 404, path)
  }
})

test('other sites are not answered', async () => {
  assert.equal((await request('GET', '/info', {headers: {Host: 'example.com'}})).status, 403)
  assert.equal((await request('POST', '/plot', {body: '{}'})).status, 403)
  const headers = {'X-Explorer': '1', 'Host': 'example.com'}
  assert.equal((await request('POST', '/plot', {body: '{}', headers})).status, 403)
})

test('plot, and complete', async () => {
  const {plots} = await ask('/plot', {layers: [{type: 'colors', colors: ['red']}]})
  assert.equal(plots[0].marks.length, 1)
  assert((await ask('/plot', {space: 'nope'}, 400)).error.includes('nope'))
  assert.deepEqual(await ask('/complete', {layers: [{type: 'gamut'}]}), normalize({layers: [{type: 'gamut'}]}))
  await ask('/job', {}, 404)
  for (const [view, layers] of Object.entries(info().starters)) {
    // There is something to see in every view
    const scene = await ask('/complete', {view, layers})
    assert.deepEqual(scene.layers, layers)
    assert(layers.every(layer => LAYERS[layer.type].views.includes(view)), view)
    assert(!(await ask('/plot', scene)).plots.some(p => p.error), view)
  }
})

test('what is sampled in parts is the same as what is not', async () => {
  const solid = normalize({detail: 'draft', layers: [{type: 'gamut'}]})
  const {space, display, fit} = solid
  const options = {space, display, fit, 'fit-options': {}, 'detail': 'draft', 'gamut': 'srgb', 'within': '', 'full': false}
  for (const peak of [null, 1000]) {
    const scene = {...solid, layers: [{...solid.layers[0], peak}]}
    const {body} = await send('/model', {scene, layer: 0, full: false})
    assert(body.equals(bytes(geometry.sample({...options, peak}, 0, DETAIL.draft[0]))))
  }

  const surfaces = normalize({layers: [{type: 'delta-e', colors: ['red', 'blue'], resolution: 8}]})
  const around = geometry.surfaces(surfaces.layers[0], surfaces)
  const found = await send('/model', {scene: surfaces, layer: 0})
  assert(found.body.equals(bytes(geometry.sampleSurfaces(around, 0, around.grid[0] * around.surfaces.length))))

  const mapped = normalize({view: '2d', detail: 'draft', layers: [{type: 'mapped'}]})
  const slice = geometry.lattice(mapped.layers[0], mapped)
  const all = await send('/mapped', {scene: mapped, layer: 0, quick: true})
  assert(all.body.equals(bytes(geometry.sampleMapped(slice, 0, slice.grid[1] + 1))))
})

test('look something up', async () => {
  assert((await ask('/probe', {space: 'srgb', point: [1, 0, 0]})).text.includes('#ff0000'))
  const found = await ask('/probe', {light: [2, 2, 2], white: 'D65', display: 'srgb'})
  assert(found.text.includes('0.3127'), found.text)
  close(found.rgb, [1, 1, 1], 1e-3)
})

test('what colors look like', async () => {
  const green = 'color(display-p3 0 1 0)'
  const found = await ask('/preview', {colors: ['red', '#0000ff80', 'nope', '', green], scene: {fit: 'clip'}})
  assert.deepEqual(found[0], {rgb: [1, 0, 0], alpha: 1, outside: false})
  close([found[1].alpha], [128 / 255])
  assert.deepEqual(found.slice(2, 4), [null, null])
  assert(found[4].outside)
  await ask('/preview', {colors: ['red'], scene: {'fit-options': {adaptive: 1}}}, 400)
  await ask('/pick', {text: 'nope', scene: {}}, 400)
})

test('save, and open again', async () => {
  const {path} = await ask('/save', {scene: {title: 'Mine'}, name: 'mine'})
  assert.equal((await ask('/open', {name: path})).scene.title, 'Mine')
  assert.equal((await ask('/save', {scene: {title: 'Other'}, name: 'mine'})).exists, path)
  assert((await ask('/save', {scene: {}, name: 'new/one'})).missing.endsWith('new'))
  assert((await ask('/open', {name: 'nope'}, 400)).error.includes('does not exist'))
  const [first] = await ask('/describe', {})
  assert.deepEqual([first.name, first.title, first.about], ['mine', 'Mine', ['3d', 'oklch']])
})

test('scenes are found in folders, except hidden ones', async () => {
  const place = join(folder, 'many')
  for (const name of ['b.json', 'a/c.json', '.git/d.json', '.hidden.json', 'no.txt']) {
    await mkdir(join(place, name, '..'), {recursive: true})
    await writeFile(join(place, name), '{}')
  }
  assert.deepEqual(await find(place), ['b.json', join('a', 'c.json')].map(name => join(place, name)))
})

test('jobs can be done over', async () => {
  const jobs = new Jobs(['a', 'b'])
  assert.deepEqual([jobs.take(), jobs.take(), jobs.take()], [{id: 0, scene: 'a'}, {id: 1, scene: 'b'}, {done: true}])
  jobs.finish(1, {error: 'failed', lost: true})
  jobs.resume(1)
  assert.equal(await jobs.wait(1, 10, new Promise(() => {})), undefined)
  assert.deepEqual(jobs.take(), {id: 1, scene: 'b'})
})

test('change something from the command line', () => {
  const scene = {layers: [{type: 'gamut'}]}
  change(scene, 'camera.azimuth=30')
  change(scene, 'layers.0.gamut=rec2020')
  change(scene, 'title=2020')
  assert.deepEqual(scene, {layers: [{type: 'gamut', gamut: 'rec2020'}], camera: {azimuth: 30}, title: '2020'})
  assert.throws(() => change(scene, 'layers.3.gamut=srgb'), SceneError)
})

test('where images go', () => {
  assert.deepEqual(outputs({output: 'x.png', theme: 'both'}, ['a.json']), ['x-dark.png', 'x-light.png'])
  assert.deepEqual(outputs({output: 'out'}, ['a.json', 'b.json']), [join('out', 'a.png'), join('out', 'b.png')])
  assert.throws(() => outputs({output: 'x.png'}, ['a.json', 'b.json']), SceneError)
  assert.throws(() => outputs({}, ['a.json', join('b', 'a.json')]), SceneError)
})
