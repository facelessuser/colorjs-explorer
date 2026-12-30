// Test the window, by having a browser work its controls. What it does is in `window.js`.
//
// This needs a browser. Without one it is skipped, except where tests are automated, as nobody would notice there.

import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFile, readdir, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after, before, test} from 'node:test'
import {Browser, findBrowser, load} from '../src/commands.js'
import {LAYERS, Layer, parse} from '../src/fields.js'
import {line, mark} from '../src/geometry.js'
import {Server} from '../src/server.js'

// What it says if there are no graphics anymore
const LOST = 'There is nothing to draw with anymore'
const SCRIPT = new URL('window.js', import.meta.url)
// How many seconds the window can take for something. Where tests are automated, there is no graphics card.
const LIMIT = process.env.CI ? 60 : 10
// How long there can be no progress, a single test waiting for many things
const PATIENCE = process.env.CI ? 240000 : 90000

function plotMadeUp(layer, scene) {
  // Only what is asked for again tells where the slice is by now
  const label = scene.view === '3d' ? '' : (scene.cut.at || 0).toFixed(2)
  const color = parse(layer.mark)
  return {marks: [mark(color, scene, {label})], lines: [line([color, parse('white')], scene)]}
}

// A kind of layer that has a bit of everything, as if someone just added it. The window doesn't know about this one,
// other than by what it is told.
const MADE_UP = new Layer(plotMadeUp, ['2d', '3d'], {
  gamut: ['choice', 'p3', 'gamuts'],
  within: ['choice', '', 'limits'],
  mark: ['text', 'red'],
  extra: ['bool', false]
}, {only: {extra: ['2d']}, points: true, solid: true, follows: true, through: layer => [layer.mark]})

class WindowServer extends Server {
  // Serve the window as usual, along with what works its controls

  constructor(options) {
    super(options)
    this.heard = () => {}
    this.reached = 'the start'
    this.results = null
  }

  async serve(path) {
    if (path === '/window.js') {
      return {page: await readFile(SCRIPT), kind: 'text/javascript'}
    }
    const found = await super.serve(path)
    if (path !== '/') {
      return found
    }
    // Ahead of the window, so that it sees everything
    const first = '<script type="module" src="/app.js">'
    const page = found.page.toString()
    assert(page.includes(first))
    return {...found, page: Buffer.from(page.replace(first, `<script type="module" src="/window.js"></script>${first}`))}
  }

  async answer(path, body) {
    if (['/progress', '/results', '/copied'].includes(path)) {
      const data = JSON.parse(body.toString())
      if (path === '/results') {
        this.results = data
      } else if (path === '/copied') {
        Object.assign(copied, data)
      } else {
        this.reached = data.name
        if (process.env.VERBOSE) {
          process.stderr.write(`${data.problem ? '✖' : '✔'} ${data.name} ${data.problem}\n`)
        }
      }
      this.heard()
      return {}
    }
    return super.answer(path, body)
  }

  async finished() {
    while (!this.results) {
      let timer = null
      await new Promise((done, reject) => {
        this.heard = done
        timer = setTimeout(() => reject(new Error(`Nothing happened after: ${this.reached}`)), PATIENCE)
      }).finally(() => clearTimeout(timer))
    }
    return this.results
  }
}

function browserFor() {
  try {
    return findBrowser()
  } catch (e) {
    if (process.env.CI) {
      throw e
    }
    return null
  }
}

const found = browserFor()
const skip = found ? false : 'There is no browser to test with'
const names = [...(await readFile(SCRIPT, 'utf-8')).matchAll(/^ {2}async '(.+?)'\(\)/gm)].map(m => m[1])
const results = {}
// Commands, and the title of the scene that is in them
const copied = {}
let [temp, folder] = ['', '']

async function attempt(part, software) {
  // Have a browser do a part of it
  const scenes = join(temp, part)
  await rm(scenes, {recursive: true, force: true})
  await mkdir(scenes)
  await writeFile(join(scenes, 'taken.json'), '{"title": "taken"}')
  const server = await new WindowServer({folder: scenes}).listen()
  // Large enough to not have the controls below the scene
  const url = `${server.url}?part=${part}&limit=${LIMIT}`
  const profile = join(temp, `profile-${part}${software ? '-software' : ''}`)
  const browser = new Browser(found, profile, url, {software, size: [1000, 700]})
  try {
    return await server.finished()
  } finally {
    await browser.stop()
    await server.close()
  }
}

async function work(part) {
  // If the graphics card cannot be used, start over without it, like `render` does
  const done = await attempt(part, false)
  return Object.values(done).includes(LOST) ? attempt(part, true) : done
}

before(async () => {
  // Do everything at the same time, as it takes a while. Without a graphics card, several browsers are too much, and
  // lose what they draw with.
  if (skip) {
    return
  }
  LAYERS['made-up'] = MADE_UP
  temp = await mkdtemp(join(tmpdir(), 'explorer-test-'))
  const parts = ['first', 'second', 'files']
  if (process.env.CI) {
    for (const part of parts) {
      Object.assign(results, await work(part))
    }
  } else {
    Object.assign(results, ...await Promise.all(parts.map(work)))
  }
  folder = join(temp, 'files')
})

after(async () => {
  delete LAYERS['made-up']
  if (temp) {
    // The browser may still be tidying up when it is stopped
    await rm(temp, {recursive: true, force: true, maxRetries: 5}).catch(() => {})
  }
})

for (const name of [...names, 'prepare a reload', 'carry on after a reload']) {
  test(name, {skip}, () => assert.equal(results[name], ''))
}

const windows = process.platform === 'win32'
const POWERSHELL = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File']
const SHELLS = [
  ['bash', 'Bash, Zsh', ['-c'], !windows],
  ['zsh', 'Bash, Zsh', ['-c'], !windows],
  ['pwsh', 'PowerShell', POWERSHELL, true],
  ['powershell', 'PowerShell', POWERSHELL, windows],
  ['cmd', 'Command Prompt', null, windows]
]

for (const [shell, label, start, usual] of SHELLS) {
  const missing = () => !usual || spawnSync(shell, windows && !start ? ['/c', 'exit'] : ['-c', 'exit']).error
  test(`command for ${shell}`, {skip: skip || (missing() ? `There is no ${shell}` : false)}, async () => {
    // It only has to tell what it was given
    const place = join(temp, `shell-${shell}`)
    await mkdir(join(place, 'src'), {recursive: true})
    await writeFile(join(place, 'src', 'cli.js'), `
      import {readFileSync, writeFileSync} from 'node:fs'
      writeFileSync('given', readFileSync(0))
      writeFileSync('told.json', JSON.stringify(process.argv.slice(2)))
    `)
    await writeFile(join(place, 'package.json'), '{"type": "module"}')
    let command = copied.copied[label]
    if (label === 'PowerShell') {
      await writeFile(join(place, 'command.ps1'), command)
      command = join(place, 'command.ps1')
    }
    const options = {cwd: place, encoding: 'utf-8', timeout: 60000}
    const done = start ?
      spawnSync(shell, [...start, command], options) :
      spawnSync(command.trim(), {...options, shell: true})
    assert.equal(done.status, 0, done.stderr)
    const args = JSON.parse(await readFile(join(place, 'told.json'), 'utf-8'))
    const given = await readFile(join(place, 'given'))
    let scene = null
    assert.doesNotThrow(
      () => { scene = load(join(place, 'given')) },
      `${JSON.stringify(given.subarray(0, 60).toString('latin1'))} ${done.stderr}`
    )
    assert.deepEqual(args.slice(0, 3), ['render', '-', '-o'])
    assert.match(args[3], /\.png$/)
    assert.equal(scene.title, copied.title)
    assert(scene.layers)
  })
}

test('files that were saved', {skip}, async () => {
  const saved = {}
  for (const name of (await readdir(folder)).filter(n => n.endsWith('.json'))) {
    saved[name] = JSON.parse(await readFile(join(folder, name), 'utf-8'))
  }
  const expected = ['empty', 'first', 'flat', 'full', 'keys', 'lean', 'second', 'starter', 'taken']
  assert.deepEqual(Object.keys(saved).sort(), expected.map(name => `${name}.json`))
  assert.deepEqual([saved['first.json'].space, saved['second.json'].space], ['oklab', 'srgb'])
  await readFile(join(folder, 'gamut', 'deep.json'))
  // It was not replaced, as nobody agreed to that
  assert.deepEqual(saved['taken.json'], {title: 'taken'})
})
