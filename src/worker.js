// A thread that samples a part of something

import {parentPort} from 'node:worker_threads'
import * as geometry from './geometry.js'
// Surfaces and such are only known once layers are
import './layers.js'

const {sample, sampleMapped, sampleSurfaces} = geometry
const WORK = {sample, sampleMapped, sampleSurfaces}

parentPort.on('message', ({work, options, start, stop}) => {
  try {
    const found = WORK[work](options, start, stop)
    parentPort.postMessage({found}, found.map(f => f.buffer))
  } catch (e) {
    parentPort.postMessage({error: e.message})
  }
})
