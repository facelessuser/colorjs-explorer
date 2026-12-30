// Build a version of Color.js Explorer that doesn't need a server, only something that serves its files.
//
// Everything is the same, except for what the page asks: the math is done by workers of the browser. It has a copy of the
// Color.js that is installed, or of the one in `EXPLORER_COLOR`.

import {cp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {extname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {SOURCE, VERSION as LIBRARY} from '../src/library.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const OUTPUT = join(ROOT, 'build', 'web')
const MATH = join(OUTPUT, 'math')
// These are only about the server, and running it. Color.js is found in another way.
const LEFT_OUT = ['cli.js', 'commands.js', 'library.js', 'server.js', 'worker.js']

const {version} = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf-8'))
await rm(OUTPUT, {recursive: true, force: true})
await cp(join(ROOT, 'page'), OUTPUT, {recursive: true})
await cp(join(ROOT, 'web'), OUTPUT, {recursive: true})
await rm(join(OUTPUT, 'library.js'))

// It may not be at the root of a site
for (const name of await readdir(OUTPUT)) {
  if (['.js', '.html'].includes(extname(name))) {
    const path = join(OUTPUT, name)
    const text = (await readFile(path, 'utf-8')).replace(/(from '|href="|src=")\/(?=\w)/g, '$1./')
    await writeFile(path, text.replace('</head>', '  <link rel="stylesheet" href="./web.css">\n</head>'))
  }
}
await writeFile(join(OUTPUT, 'version.js'), `export const VERSION = '${version}'\n`)

await mkdir(MATH)
for (const name of await readdir(join(ROOT, 'src'))) {
  if (!LEFT_OUT.includes(name)) {
    await cp(join(ROOT, 'src', name), join(MATH, name))
  }
}
const library = await readFile(join(ROOT, 'web', 'library.js'), 'utf-8')
await writeFile(join(MATH, 'library.js'), library.replace('{version}', LIBRARY))
await cp(join(SOURCE, 'src'), join(MATH, 'colorjs'), {recursive: true, filter: path => !path.endsWith('.ts')})
await cp(join(SOURCE, 'LICENSE'), join(MATH, 'colorjs', 'LICENSE'))

process.stdout.write(`${OUTPUT}: Color.js ${LIBRARY} from ${SOURCE}\n`)
