// What the command line does

import {spawn} from 'node:child_process'
import {existsSync, readFileSync, statSync} from 'node:fs'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, delimiter, dirname, extname, join, parse as parsePath, relative} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {SceneError} from './fields.js'
import {SOURCE, VERSION} from './library.js'
import {normalize, plot, setDefaults, takesText} from './scene.js'
import {SCENES, Server, find} from './server.js'

// Belongs to whoever is using this, so it is wherever they are working
const DEFAULTS = 'defaults.json'
const COMMANDS = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'chrome',
  'msedge',
  'brave-browser',
  'firefox',
  'firefox-esr'
]
const APPS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Firefox.app/Contents/MacOS/firefox',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Mozilla Firefox\\firefox.exe'
]

const say = text => process.stdout.write(`${text}\n`)
const complain = text => process.stderr.write(`${text}\n`)
const isFolder = path => Boolean(statSync(path, {throwIfNoEntry: false})?.isDirectory())

export function findBrowser() {
  // Find a browser to draw with
  const folders = (process.env.PATH || '').split(delimiter)
  const found = process.env.EXPLORER_BROWSER || APPS.find(existsSync) ||
    COMMANDS.flatMap(name => folders.map(f => join(f, name))).find(existsSync)
  if (!found) {
    throw new SceneError('Could not find Chrome, Chromium, Edge, Brave, or Firefox. Use --browser to say where one is.')
  }
  return found
}

// All others are based on Chromium
const isFirefox = browser => basename(browser).toLowerCase()
  .includes('firefox')

export class Browser {
  // A browser that nobody sees, with a profile of its own, and if asked to, without using the graphics card

  constructor(path, profile, url, {software = false, size = null} = {}) {
    const options = isFirefox(path) ? ['--headless', '--no-remote', '--profile', profile] : [
      '--headless=new',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--force-color-profile=srgb',
      '--enable-unsafe-swiftshader',
      ...software ? ['--use-angle=swiftshader'] : [],
      ...size ? [`--window-size=${size.join()}`] : []
    ]
    this.failed = null
    this.process = spawn(path, [...options, url], {stdio: 'ignore'})
    this.gone = new Promise(done => {
      this.process.once('exit', code => {
        this.failed ||= code ? `${path} stopped` : null
        // Some start another process and are done themselves, so that is no reason to stop waiting
        if (code) {
          done()
        }
      })
      this.process.once('error', e => {
        this.failed = `Could not start ${path}: ${e.message}`
        done()
      })
    })
  }

  async stop() {
    const {process: child} = this
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      return
    }
    const exited = new Promise(done => { child.once('exit', done) })
    child.kill()
    await Promise.race([exited, sleep(10000, null, {ref: false}).then(() => child.kill('SIGKILL'))])
  }
}

export function change(scene, setting) {
  // Apply a change such as `camera.azimuth=30` or `layers.0.gamut=rec2020`
  const at = setting.indexOf('=')
  if (at < 0) {
    throw new SceneError(`'${setting}' should look like name=value`)
  }
  const [path, text] = [setting.slice(0, at), setting.slice(at + 1)]
  let value = text
  try {
    value = JSON.parse(text)
  } catch { /* Anything that isn't JSON is text */ }
  const parents = path.split('.')
  const last = parents.pop()
  let target = scene
  for (const name of parents) {
    if (!Array.isArray(target) && !Object.hasOwn(target, name)) {
      target[name] = {}
    }
    target = Object.hasOwn(target, name) ? target[name] : null
    if (target === null || typeof target !== 'object') {
      throw new SceneError(`There is no '${path}' to set`)
    }
  }
  if (Array.isArray(target) && !Object.hasOwn(target, last)) {
    throw new SceneError(`There is no '${path}' to set`)
  }
  // Some text happens to be JSON as well
  target[last] = !Array.isArray(target) && takesText(parents, target, last) && typeof value !== 'string' ? text : value
}

export function load(source, settings = []) {
  // Load a scene from a file, or from standard input
  try {
    // Windows PowerShell can put a byte order mark in front of what it passes on, and so do some editors
    const scene = JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf-8').replace(/^\uFEFF/, ''))
    settings.forEach(s => change(scene, s))
    return normalize(scene)
  } catch (e) {
    throw new SceneError(`${source}: ${e.message}`)
  }
}

function getFolder({scenes}) {
  if (scenes && !isFolder(scenes)) {
    // Only the usual one is created when needed, as this is more likely to be a typing mistake
    throw new SceneError(`${scenes} is not a folder`)
  }
  return scenes || SCENES
}

function openPage(url) {
  // Open a page in the browser that is usually used
  const [command, ...options] = {darwin: ['open'], win32: ['cmd', '/c', 'start', '']}[process.platform] || ['xdg-open']
  const child = spawn(command, [...options, url], {stdio: 'ignore', detached: true})
  child.on('error', () => complain(`Could not open a browser, go to ${url}`))
  child.unref()
}

async function explore(options, [first]) {
  // Open the window
  const folder = getFolder(options)
  if (first && existsSync(first)) {
    load(first)
  } else if (first && extname(first) !== '.json') {
    throw new SceneError(`${first} should end with .json`)
  }
  const port = Number(options.port)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new SceneError(`'${options.port}' is not a port`)
  }
  const server = new Server({first, folder})
  try {
    await server.listen(port)
  } catch {
    throw new SceneError(`Port ${port} is not available, use --port to pick another`)
  }
  // There can be more than one, and which it is depends on how this is run
  say(`Using Color.js ${VERSION} from ${SOURCE}`)
  say(`Exploring at ${server.url} (Ctrl+C to stop)`)
  if (!options['no-open']) {
    openPage(server.url)
  }
  await new Promise(done => {
    process.once('SIGINT', done)
    process.once('SIGTERM', done)
  })
  await server.close()
  return 0
}

export function outputs({output, all, suffix = '', theme}, sources, folders = {}) {
  // Decide where each image goes. If `folders` has one for a source, the image goes into a folder like that.
  if (/[\\/]/.test(suffix)) {
    throw new SceneError(`'${suffix}' is added to the name of images, so it can't have a folder in it`)
  }
  const themes = theme === 'both' ? ['-dark', '-light'] : ['']
  const isImage = path => extname(path).toLowerCase() === '.png'
  let paths
  if (sources.length === 1 && !all && output && !isFolder(output)) {
    if (!isImage(output)) {
      throw new SceneError('Images are always PNG, so the output should end with .png')
    }
    paths = [output]
  } else {
    if (output && isImage(output)) {
      throw new SceneError('The output needs to be a folder when there is more than one scene')
    }
    paths = sources.map(
      s => join(output || '.', folders[s] || '', s === '-' ? 'scene.png' : `${parsePath(s).name}.png`)
    )
  }
  if (new Set(paths).size !== paths.length) {
    throw new SceneError('Some of the scenes have the same name and would overwrite each other')
  }
  return paths.flatMap(path => {
    const {dir, name, ext} = parsePath(path)
    return themes.map(t => join(dir, `${name}${suffix}${t}${ext}`))
  })
}

async function render(options, given) {
  // Draw scenes without opening a window
  const folder = getFolder(options)
  const own = options.all ? await find(folder) : []
  const sources = [...given, ...own]
  if (!sources.length) {
    throw new SceneError('There is nothing to render, give a scene or use --all')
  }
  if (options.theme && !['light', 'dark', 'both'].includes(options.theme)) {
    throw new SceneError(`'theme' cannot be '${options.theme}', only: light, dark, both`)
  }
  const timeout = Number(options.timeout)
  if (!(timeout > 0)) {
    throw new SceneError(`'${options.timeout}' is not a number of seconds`)
  }
  const paths = outputs(options, sources, Object.fromEntries(own.map(s => [s, relative(folder, dirname(s))])))
  const scenes = sources.map(s => load(s, options.set))

  // Find out about bad colors and options before drawing anything
  scenes.forEach((scene, n) => plot(scene).plots.forEach(({error}, i) => {
    if (error) {
      throw new SceneError(`${sources[n]}: Layer ${i + 1} (${scene.layers[i].type}): ${error}`)
    }
  }))
  const {theme} = options
  const themes = theme === 'both' ? ['dark', 'light'] : theme ? [theme] : [null]
  const jobs = scenes.flatMap(scene => themes.map(t => t ? {...scene, theme: t} : scene))
  return draw(options.browser || findBrowser(), jobs, paths, timeout)
}

export async function draw(path, jobs, paths, timeout) {
  // Have a browser draw scenes, returning an exit code
  const server = await new Server({jobs}).listen()
  const url = `${server.url}?render`
  const profile = await mkdtemp(join(tmpdir(), 'explorer-'))
  let browser = null
  let software = false
  let failed = 0
  try {
    // Each has a profile of its own, as one that was just stopped may not be done with it
    const start = async name => {
      await mkdir(join(profile, name))
      return new Browser(path, join(profile, name), url, {software})
    }
    browser = await start('first')
    for (const [i, output] of paths.entries()) {
      let result = await server.jobs.wait(i, timeout * 1000, browser.gone)
      if (server.jobs.lost && !software && !isFirefox(path)) {
        // Not every machine has graphics that work, but it can always be done slowly
        complain('The graphics card cannot be used, continuing without it')
        software = true
        await browser.stop()
        server.jobs.resume(i)
        browser = await start('second')
        result = await server.jobs.wait(i, timeout * 1000, browser.gone)
      }
      if (!result) {
        complain(`${output}: ${browser.failed || `gave up after ${timeout} seconds`}`)
        failed += paths.length - i
        break
      }
      if (result.error) {
        complain(`${output}: ${result.error}`)
        failed++
        if (server.jobs.lost) {
          failed += paths.length - i - 1
          break
        }
        continue
      }
      await mkdir(dirname(output), {recursive: true})
      await writeFile(output, result.image)
      say(output)
    }
  } finally {
    await browser?.stop()
    await server.close()
    // The browser may still be tidying up when it is stopped
    await rm(profile, {recursive: true, force: true, maxRetries: 5}).catch(() => {})
  }
  return failed ? 1 : 0
}

export async function run(command, options, rest) {
  // Run a command, returning an exit code
  try {
    if (existsSync(DEFAULTS)) {
      try {
        setDefaults(JSON.parse(readFileSync(DEFAULTS, 'utf-8')))
      } catch (e) {
        throw new SceneError(`${DEFAULTS}: ${e.message}`)
      }
    }
    return await {explore, render}[command](options, rest)
  } catch (e) {
    if (!(e instanceof SceneError)) {
      throw e
    }
    complain(`Error: ${e.message}`)
    return 1
  }
}
