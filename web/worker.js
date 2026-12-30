// Does the color math if there is no server, answering one request after the other. There can be several of these.

import {WORK, answer, explain, info} from './math/answers.js'

onmessage = ({data: {path, body, part, parts}}) => {
  let split = false
  // Only do a part of solids and slices, whoever asked puts all of them together
  const get = (work, options, count) => {
    split = true
    const [start, stop] = [part, part + 1].map(i => Math.floor(count * i / parts))
    return WORK[work](options, start, stop)
  }
  try {
    const result = path === '/info' ? info() : answer(path, body, get)
    if (result === undefined) {
      throw new SyntaxError('This only works with a server')
    }
    if (split) {
      postMessage({result}, result.map(r => r.buffer))
    } else {
      // What a server sends is JSON, which has no NaN and leaves out what is undefined, and the page counts on that
      postMessage({result: JSON.parse(JSON.stringify(result))})
    }
  } catch (e) {
    postMessage({error: explain(e)})
  }
}

postMessage({started: true})
