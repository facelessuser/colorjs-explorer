// Check that the version without a server starts, and draws the first scene.
//
// It is built with `build_web.js` first. All that it has in common with the other one is tested there, so this is only
// about whether everything is there, and the page gets along with its workers.

import {existsSync} from 'node:fs'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {extname, join} from 'node:path'
import {text} from 'node:stream/consumers'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {Browser, findBrowser} from '../src/commands.js'

const BUILD = fileURLToPath(new URL('../build/web/', import.meta.url))
// It may not be at the root of a site
const FOLDER = '/web/'
const PATIENCE = 60
const KINDS = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml'}

// This is ahead of everything else in the page, so that nothing that goes wrong is missed
const SCRIPT = `
<script>
{
  const tell = found => fetch('/done', {method: 'POST', body: JSON.stringify(found)})
  const fail = problem => tell({problem: String(problem)})
  // Files that are missing only tell what they were for, and only while it is on its way down
  addEventListener('error', e => fail(e.message || (e.target.src || e.target.href) + ' did not load'), true)
  addEventListener('unhandledrejection', e => fail(e.reason))
  addEventListener('load', async () => {
    const {Renderer} = await import('./renderer.js')
    const {draw} = Renderer.prototype
    Renderer.prototype.draw = function(...args) {
      const result = draw.apply(this, args)
      const {solids} = this
      if (solids.length) {
        tell({sizes: solids.map(s => s.size), took: Math.round(performance.now())})
      }
      return result
    }
    const box = document.getElementById('status')
    const look = () => {
      const shown = box.textContent
      return !shown || ['Loading…', 'Working…'].includes(shown) || fail(shown)
    }
    new MutationObserver(look).observe(box, {childList: true})
    look()
  })
}
</script>
`

async function check() {
  if (!existsSync(join(BUILD, 'index.html'))) {
    return 'There is nothing to check, use build_web.js first'
  }
  // Only what is known first counts, as anything else is likely to follow from it
  let tell = null
  const heard = new Promise(done => { tell = done })
  const server = createServer(async (request, response) => {
    const {pathname: path} = new URL(request.url, 'http://localhost')
    if (request.method === 'POST') {
      tell(JSON.parse(await text(request)))
      response.writeHead(204).end()
      return
    }
    const name = path === FOLDER ? 'index.html' : path.slice(FOLDER.length)
    try {
      if (!path.startsWith(FOLDER)) {
        throw new Error('It is not in the folder')
      }
      const body = await readFile(join(BUILD, name))
      response.writeHead(200, {'Content-Type': `${KINDS[extname(name)]}; charset=utf-8`})
      response.end(name === 'index.html' ? body.toString().replace('<head>', `<head>${SCRIPT}`) : body)
    } catch {
      tell({problem: `${path} is not there`})
      response.writeHead(404).end()
    }
  })
  await new Promise(done => { server.listen(0, '127.0.0.1', done) })
  const profile = await mkdtemp(join(tmpdir(), 'explorer-'))
  const url = `http://127.0.0.1:${server.address().port}${FOLDER}`
  const browser = new Browser(findBrowser(), profile, url, {size: [1000, 700]})
  const late = {problem: `Nothing was drawn within ${PATIENCE} seconds`}
  const {problem, sizes, took} = await Promise.race([
    heard,
    browser.gone.then(() => ({problem: browser.failed})),
    sleep(PATIENCE * 1000, late, {ref: false})
  ])
  await browser.stop()
  server.closeAllConnections()
  server.close()
  // The browser may still be tidying up when it is stopped
  await rm(profile, {recursive: true, force: true, maxRetries: 5}).catch(() => {})
  if (problem) {
    return `The page does not work: ${problem}`
  }
  // The first scene has two gamuts, and the one of Display P3 is larger
  if (sizes.length !== 2 || !(Math.min(...sizes) > 0 && Math.min(...sizes) < Math.max(...sizes))) {
    return `The first scene is not what it should be: ${sizes}`
  }
  process.stdout.write(`The first scene was drawn after ${took} ms\n`)
  return ''
}

const failed = await check()
if (failed) {
  process.stderr.write(`${failed}\n`)
  process.exitCode = 1
}
