// Finds Color.js. Without a server, there is another one of these in its place, which has to have the same things.
//
// It is the installed one, unless `EXPLORER_COLOR` is the folder of another, such as a checkout that is being worked
// on.

import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'

const NAME = process.env.EXPLORER_COLOR || ''
const BASE = NAME ? pathToFileURL(`${resolve(NAME)}/`) : new URL('../', import.meta.resolve('colorjs.io/src/index.js'))

async function load(path) {
  try {
    return await import(new URL(path, BASE))
  } catch (e) {
    throw new Error(`Could not use Color.js from ${fileURLToPath(BASE)}: ${e.message}`, {cause: e})
  }
}

// The first one registers all color spaces and everything else that is optional
export const {default: Color} = await load('src/index.js')
export const library = await load('src/index-fn.js')
export const {default: adapt} = await load('src/adapt.js')
export const algorithms = await load('src/contrast/index.js')

export const SOURCE = fileURLToPath(BASE)
export const VERSION = JSON.parse(readFileSync(new URL('package.json', BASE), 'utf-8')).version
