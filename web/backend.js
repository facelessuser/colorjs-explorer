// Takes the place of the backend of the page if there is no server. The math is done by workers of this browser instead,
// so that the page doesn't stop while they are busy. There are no files.

import {VERSION} from './version.js'

// Leave something for the browser, too
const MOST = 8
const asked = Number(new URLSearchParams(location.search).get('workers'))
const COUNT = asked || Math.max(1, Math.min(MOST, (navigator.hardwareConcurrency || 2) - 1))

const idle = []
// What nobody has started with yet. Those that are quick are ahead of what is only a part of something large.
const quick = []
const parts = []
let alive = 0

// How long everything took, for whoever is curious
export const times = []
window.explorerTimes = times

function share() {
  // Give everyone something to do
  while (idle.length && (quick.length || parts.length)) {
    const worker = idle.pop()
    worker.job = quick.shift() || parts.shift()
    worker.postMessage(worker.job.request)
  }
}

function hire(more = 0) {
  // Start a worker, and more of them once it is there, as by then the browser has all the files that they need
  const worker = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'})
  alive += 1
  worker.onerror = e => {
    const problem = new Error(e.message || 'Color.js could not be started')
    alive -= 1
    worker.terminate()
    worker.job?.reject(problem)
    if (!alive) {
      // Otherwise, the others can do it
      [...quick.splice(0), ...parts.splice(0)].forEach(job => job.reject(problem))
    }
  }
  worker.onmessage = ({data: {started, result, error}}) => {
    if (started) {
      times.push({path: 'start', total: performance.now()})
      Array.from({length: more}, () => hire())
    } else {
      const {resolve, reject} = worker.job
      worker.job = null
      if (error) {
        reject(new Error(error))
      } else {
        resolve(result)
      }
    }
    idle.push(worker)
    share()
  }
}

hire(COUNT - 1)

const send = (queue, request) => new Promise((resolve, reject) => {
  queue.push({request, resolve, reject})
  share()
})

async function timed(path, work) {
  const since = performance.now()
  const result = await work
  times.push({path, waited: performance.now() - since})
  return result
}

export const ask = async (path, body = null) => path === '/describe' ? [] :
  timed(path, send(quick, {path, body, part: 0, parts: 1}))

export const begins = async () => ({...await ask('/info'), files: [], first: '', folder: '', version: VERSION})

export async function numbers(path, body) {
  // Some parts take longer than others, so have more of them than there are workers
  const count = COUNT > 1 ? COUNT * 2 : 1
  const all = Array.from({length: count}, (_, part) => send(parts, {path, body, part, parts: count}))
  const found = await timed(path, Promise.all(all))
  // Each has positions, followed by colors, and so does all of it
  const pieces = [0, 1].flatMap(i => found.map(f => f[i]))
  const result = new Float32Array(pieces.reduce((sum, {length}) => sum + length, 0))
  let at = 0
  for (const piece of pieces) {
    result.set(piece, at)
    at += piece.length
  }
  return result
}
