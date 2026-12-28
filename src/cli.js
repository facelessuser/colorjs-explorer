#!/usr/bin/env node
// Explore color spaces with Color.js

import {parseArgs} from 'node:util'

const HELP = `Explore color spaces with Color.js.

  colorjs-explorer explore [scene.json]             Open an interactive window
  colorjs-explorer render scene.json -o image.png   Draw scenes to images without a window

Both
  -f, --scenes FOLDER     Folder for scenes, \`scenes\` in the current folder being the default
      --color FOLDER      Use the Color.js in this folder, such as a checkout. Also: EXPLORER_COLOR
  -h, --help              Show this

explore
  -p, --port PORT         Port to use, 0 being any that is free (8791)
  -n, --no-open           Don't open a browser

render, which reads a scene from standard input if it is given as \`-\`
  -a, --all               Draw all the scenes in the folder for scenes
  -o, --output PATH       Image to create, or a folder to put images in
  -s, --set NAME=VALUE    Change something in every scene: space=oklab, camera.azimuth=30, layers.0.gamut=rec2020
      --theme THEME       light, dark, or both, which adds the theme to the name of the images
      --suffix TEXT       Add something to the name of every image
  -b, --browser PATH      Chromium based browser, or Firefox, to draw with. Also: EXPLORER_BROWSER
  -t, --timeout SECONDS   How long to wait on an image (120)
`

const text = {type: 'string'}
const flag = {type: 'boolean'}
const COMMON = {scenes: {...text, short: 'f'}, color: text, help: {...flag, short: 'h'}}
const OPTIONS = {
  explore: {port: {...text, short: 'p', default: '8791'}, 'no-open': {...flag, short: 'n'}},
  render: {
    all: {...flag, short: 'a'},
    output: {...text, short: 'o'},
    set: {...text, short: 's', multiple: true, default: []},
    theme: text,
    suffix: text,
    browser: {...text, short: 'b'},
    timeout: {...text, short: 't', default: '120'}
  }
}

async function main([command, ...args]) {
  if (!Object.hasOwn(OPTIONS, command || '')) {
    const asked = [undefined, 'help', '-h', '--help'].includes(command)
    process[asked ? 'stdout' : 'stderr'].write(asked ? HELP : `There is no command '${command}'\n\n${HELP}`)
    return asked ? 0 : 2
  }
  let parsed
  try {
    parsed = parseArgs({args, options: {...COMMON, ...OPTIONS[command]}, allowPositionals: true})
    if (command === 'explore' && parsed.positionals.length > 1) {
      throw new Error('Only one scene can be opened')
    }
  } catch (e) {
    process.stderr.write(`Error: ${e.message}\n`)
    return 2
  }
  const {values, positionals} = parsed
  if (values.help) {
    process.stdout.write(HELP)
    return 0
  }
  if (values.color) {
    // Threads that do some of the math need it as well
    process.env.EXPLORER_COLOR = values.color
  }
  // Everything after this depends on which one it is
  let commands
  try {
    commands = await import('./commands.js')
  } catch (e) {
    process.stderr.write(`Error: ${e.message}\n`)
    return 1
  }
  return commands.run(command, values, positionals)
}

process.exitCode = await main(process.argv.slice(2))
