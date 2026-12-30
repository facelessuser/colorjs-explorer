// A thread that samples a part of something

import {parentPort} from 'node:worker_threads'
import {WORK} from './answers.js'

parentPort.on('message', ({work, options, start, stop}) => {
  try {
    const found = WORK[work](options, start, stop)
    parentPort.postMessage({found}, found.map(f => f.buffer))
  } catch (e) {
    parentPort.postMessage({error: e.message})
  }
})
