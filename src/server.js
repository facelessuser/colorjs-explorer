// A local server that does the color math for the page, whether someone is looking at the page or not

import {readFileSync} from 'node:fs'
import {access, mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {homedir, availableParallelism} from 'node:os'
import {basename, dirname, extname, join, relative, resolve, sep} from 'node:path'
import {Worker} from 'node:worker_threads'
import {WHITE_POINTS, describe, encode} from './chromaticity.js'
import {VERSION as LIBRARY} from './color.js'
import {CHOICES, DETAIL, LAYERS, LAYOUTS, SPACELESS, SceneError} from './fields.js'
import * as geometry from './geometry.js'
import * as scenes from './scene.js'

export const {version: VERSION} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'))
// Belongs to whoever is using this, so unless they say otherwise, it is wherever they are working
export const SCENES = 'scenes'
const KINDS = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml'}
const PAGE = Object.fromEntries([
  'index.html',
  'style.css',
  'app.js',
  'renderer.js',
  'chart.js',
  'flat.js',
  'spatial.js',
  'geometry.js',
  'picker.js',
  'dialog.js',
  'marquee.js',
  'common.js',
  'logo.svg'
].map(name => [name === 'index.html' ? '/' : `/${name}`, name]))
// Large enough for an image of any size that is likely to be asked for
const LIMIT = 512 * 1024 * 1024

const exists = path => access(path).then(() => true, () => false)
const compare = (a, b) => a < b ? -1 : Number(a > b)

export async function find(folder) {
  // Find the scenes in a folder, followed by those in each of the folders in it. Hidden ones are left alone.
  let entries
  try {
    entries = await readdir(folder, {withFileTypes: true})
  } catch {
    return []
  }
  const shown = entries.filter(e => !e.name.startsWith('.')).sort((a, b) => compare(a.name, b.name))
  const own = shown.filter(e => e.isFile() && e.name.endsWith('.json')).map(e => join(folder, e.name))
  const others = await Promise.all(shown.filter(e => e.isDirectory()).map(e => find(join(folder, e.name))))
  return [...own, ...others.flat()]
}

class Files {
  // The scenes that can be opened: those in the folder for scenes, and any others that were used

  constructor(first, folder) {
    this.folder = resolve(folder || SCENES)
    this.first = first ? resolve(first) : ''
    this.others = first ? [this.first] : []
  }

  async list() {
    // List all the scenes. Those in the folder for scenes have a group, which is the folder within it.
    const own = await find(this.folder)
    return [
      ...this.others.filter(p => !own.includes(p)).map(path => ({path, name: basename(path), group: null})),
      ...own.map(path => ({
        path,
        name: basename(path, '.json'),
        group: relative(this.folder, dirname(path)).replaceAll(sep, '/')
      }))
    ]
  }

  async describe() {
    // List all the scenes, along with what they can be found by. Those that are broken only have a name.
    return Promise.all((await this.list()).map(async file => {
      try {
        const {title, view, space, layers} = scenes.normalize(await this.read(file.path) || {})
        const kinds = new Set(layers.map(l => l.type))
        return {...file, title, about: [view, ...SPACELESS.includes(view) ? [] : [space], ...kinds]}
      } catch {
        return {...file, title: '', about: []}
      }
    }))
  }

  locate(name, beside = '') {
    // Get the path for a name that someone typed
    //
    // It starts at the folder for scenes, or if the given scene isn't anywhere in there, at the folder of that one.

    const folder = !beside || beside.startsWith(this.folder + sep) ? this.folder : dirname(beside)
    const path = resolve(folder, name.replace(/^~(?=$|[\\/])/, homedir()))
    return extname(path).toLowerCase() === '.json' ? path : `${path}.json`
  }

  async used(path) {
    // Describe a scene that was just used, along with all that there are now
    if (!this.others.includes(path)) {
      this.others.push(path)
    }
    return {path, file: basename(path), files: await this.list()}
  }

  async read(path) {
    // Read a scene, there being nothing if it doesn't exist yet
    try {
      return JSON.parse(await readFile(path, 'utf-8'))
    } catch (e) {
      if (e.code === 'ENOENT') {
        return null
      }
      throw new SceneError(`${path}: ${e.message}`)
    }
  }

  async open(name, beside) {
    const path = this.locate(name, beside)
    const scene = await this.read(path)
    if (scene === null && !this.others.includes(path)) {
      throw new SceneError(`${path} does not exist`)
    }
    return {scene: scene && scenes.normalize(scene), ...await this.used(path)}
  }

  async save({scene, name, current = '', overwrite = false, create = false}) {
    // Save a scene, asking first if it would replace one that isn't the current one, or needs a new folder
    const path = this.locate(name, current)
    if (!overwrite && await exists(path)) {
      return {exists: path}
    }
    // The usual folder is always fine, but any other could be a typing mistake
    const parent = dirname(path)
    if (!create && parent !== this.folder && !await exists(parent)) {
      return {missing: parent}
    }
    let saved = scenes.normalize(scene)
    if (current) {
      try {
        const base = await this.read(current)
        saved = base ? scenes.trim(saved, base) : saved
      } catch (e) {
        // Whatever it was, it is no longer of any use
        if (!(e instanceof SceneError)) {
          throw e
        }
      }
    }
    try {
      await mkdir(parent, {recursive: true})
      await writeFile(path, `${JSON.stringify(saved, null, 2)}\n`)
    } catch (e) {
      throw new SceneError(`${path}: ${e.message}`)
    }
    return this.used(path)
  }
}

class Models {
  // Sample solids and slices using all available processors, remembering the most recent

  constructor(size = 24) {
    this.size = size
    this.count = Math.max(1, availableParallelism() - 1)
    this.cache = new Map()
    this.idle = []
    this.workers = []
    this.queue = []
    this.closed = false
  }

  start() {
    // Start another thread, the first ones only once there is something to do
    const worker = new Worker(new URL('worker.js', import.meta.url))
    this.workers.push(worker)
    worker.on('message', ({found, error}) => {
      const {task} = worker
      worker.task = null
      this.idle.push(worker)
      if (error) {
        task.reject(new SceneError(error))
      } else {
        task.resolve(found)
      }
      this.next()
    })
    worker.on('error', e => {
      this.workers.splice(this.workers.indexOf(worker), 1)
      worker.task?.reject(e)
      this.next()
    })
    return worker
  }

  next() {
    while (this.queue.length && !this.closed) {
      const worker = this.idle.pop() || (this.workers.length < this.count ? this.start() : null)
      if (!worker) {
        return
      }
      worker.task = this.queue.shift()
      worker.postMessage(worker.task.message)
    }
  }

  run(message) {
    return new Promise((done, reject) => {
      this.queue.push({message, resolve: done, reject})
      this.next()
    })
  }

  async get(work, options, count) {
    // Get the positions, followed by the colors, of what there is a certain count of
    const key = JSON.stringify([work, options])
    let parts = this.cache.get(key)
    if (parts) {
      this.cache.delete(key)
    } else {
      const pieces = this.count * 2
      const edges = [...new Set(Array.from({length: pieces + 1}, (_, i) => Math.floor(count * i / pieces)))]
      parts = Promise.all(edges.slice(1).map((stop, i) => this.run({work, options, start: edges[i], stop})))
      parts.catch(() => this.cache.delete(key))
    }
    this.cache.set(key, parts)
    if (this.cache.size > this.size) {
      this.cache.delete(this.cache.keys().next().value)
    }
    const found = await parts
    return Buffer.concat([0, 1].flatMap(i => found.map(p => new Uint8Array(p[i].buffer))))
  }

  close() {
    this.closed = true
    return Promise.all(this.workers.map(w => w.terminate()))
  }
}

export class Jobs {
  // Scenes that are waiting for a page to draw them

  constructor(jobs) {
    this.jobs = jobs
    this.next = 0
    this.results = new Map()
    this.waiting = new Map()
    // Whether the page has nothing to draw with anymore, and gave up
    this.lost = false
  }

  take() {
    if (this.next >= this.jobs.length) {
      return {done: true}
    }
    const id = this.next++
    return {id, scene: this.jobs[id]}
  }

  finish(index, {image = null, error = null, lost = false}) {
    this.lost = lost
    this.results.set(index, {image, error})
    this.waiting.get(index)?.()
  }

  resume(index) {
    // Hand out scenes again, starting with one that failed
    this.next = index
    this.lost = false
    this.results.clear()
  }

  async wait(index, timeout, gone) {
    // Wait for the outcome of a scene, there being none if it takes too long, or if the browser is gone
    if (!this.results.has(index)) {
      let timer = null
      await Promise.race([
        new Promise(done => { this.waiting.set(index, done) }),
        new Promise(done => { timer = setTimeout(done, timeout) }),
        gone
      ])
      clearTimeout(timer)
      this.waiting.delete(index)
    }
    const found = this.results.get(index)
    this.results.delete(index)
    return found
  }
}

async function receive(request) {
  const parts = []
  let size = 0
  for await (const part of request) {
    size += part.length
    if (size > LIMIT) {
      throw new SceneError('That is too much')
    }
    parts.push(part)
  }
  return Buffer.concat(parts)
}

function layerOf(scene, index) {
  const layer = scene.layers[index]
  if (!layer) {
    throw new SceneError(`There is no layer ${index}`)
  }
  return layer
}

export class Server {
  // `first` is the file of the scene to start with, and `jobs` are scenes to draw

  constructor({first = null, jobs = null, folder = null} = {}) {
    this.models = new Models()
    this.files = new Files(first, folder)
    this.jobs = jobs && new Jobs(jobs)
    this.http = createServer((request, response) => {
      this.handle(request, response).catch(() => response.destroy())
    })
    this.url = ''
  }

  listen(port = 0) {
    return new Promise((done, reject) => {
      this.http.once('error', reject)
      this.http.listen(port, '127.0.0.1', () => {
        this.port = this.http.address().port
        this.url = `http://127.0.0.1:${this.port}/`
        done(this)
      })
    })
  }

  async close() {
    this.http.closeAllConnections()
    await Promise.all([this.models.close(), new Promise(done => { this.http.close(done) })])
  }

  trusted({method, headers}) {
    // Only answer this machine, and not other sites that happen to be open in the same browser
    if (![`127.0.0.1:${this.port}`, `localhost:${this.port}`].includes(headers.host)) {
      return false
    }
    // Other sites cannot set this without permission, which is never given
    return method === 'GET' || headers['x-explorer'] === '1'
  }

  async handle(request, response) {
    const respond = (body, kind = 'application/json', status = 200) => {
      const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))
      response.writeHead(status, {
        'Content-Type': kind.startsWith('text/') ? `${kind}; charset=utf-8` : kind,
        'Content-Length': data.length,
        'Cache-Control': 'no-store'
      })
      response.end(data)
    }
    const {pathname: path} = new URL(request.url, 'http://localhost')
    if (!this.trusted(request) || !['GET', 'POST'].includes(request.method)) {
      response.setHeader('Connection', 'close')
      respond({error: 'Not allowed'}, undefined, 403)
      return
    }
    try {
      const found = request.method === 'GET' ?
        await this.serve(path) :
        await this.answer(path, await receive(request))
      if (found === undefined) {
        respond({error: 'Not found'}, undefined, 404)
      } else if (found.page) {
        respond(found.page, found.kind)
      } else {
        respond(found, Buffer.isBuffer(found) ? 'application/octet-stream' : undefined)
      }
    } catch (e) {
      const known = e instanceof SceneError || e instanceof SyntaxError
      respond({error: known ? e.message : `${e.name}: ${e.message}`}, undefined, known ? 400 : 500)
    }
  }

  async serve(path) {
    if (Object.hasOwn(PAGE, path)) {
      const name = PAGE[path]
      return {page: await readFile(new URL(`../page/${name}`, import.meta.url)), kind: KINDS[extname(name)]}
    }
    if (path === '/info') {
      const {files} = this
      return {
        ...scenes.info(),
        files: await files.list(),
        first: files.first,
        folder: files.folder,
        version: VERSION,
        library: LIBRARY
      }
    }
    return undefined
  }

  async answer(path, body) {
    // Answer a request that came with data
    const {jobs, files} = this
    if (jobs && path.startsWith('/image/')) {
      jobs.finish(Number(path.split('/').pop()), {image: body})
      return {}
    }
    const data = JSON.parse(body.toString() || 'null')
    switch (path) {
      case '/plot':
        return scenes.plot(scenes.normalize(data))
      case '/complete':
        return scenes.normalize(data)
      case '/model':
        return this.model(data)
      case '/mapped': {
        const scene = scenes.normalize(data.scene)
        if (data.quick) {
          scene.detail = 'draft'
        }
        const options = geometry.lattice(layerOf(scene, data.layer), scene)
        return this.models.get('sampleMapped', options, options.grid[1] + 1)
      }
      case '/probe':
        return this.probe(data)
      case '/preview':
        return scenes.preview(data.colors, data.scene)
      case '/pick':
        return scenes.pick(data)
      case '/open':
        return files.open(data.name, data.current)
      case '/describe':
        return files.describe()
      case '/save':
        return files.save(data)
      case '/job':
        return jobs?.take()
      case '/failed':
        jobs?.finish(data.id, {error: data.error, lost: data.lost})
        return jobs ? {} : undefined
      default:
        return undefined
    }
  }

  async model({scene: given, layer: index, full}) {
    const scene = scenes.normalize(given)
    const layer = layerOf(scene, index)
    const {surfaces} = LAYERS[layer.type]
    if (surfaces) {
      const options = surfaces(layer, scene)
      const count = options.grid[0] * options.surfaces.length
      return count ? this.models.get('sampleSurfaces', options, count) : Buffer.alloc(0)
    }
    const {gamut, within, peak = null} = layer
    const looks = Object.fromEntries([...geometry.SHOWN, 'detail'].map(k => [k, scene[k]]))
    return this.models.get('sample', {...looks, gamut, within, peak, full: Boolean(full)}, DETAIL[scene.detail][0])
  }

  probe({light, white, display, space, point}) {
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
}
