// Takes the place of what finds Color.js if there is no server. It is a copy that is next to this.

import * as algorithms from './colorjs/contrast/index.js'
import * as library from './colorjs/index-fn.js'
import Color from './colorjs/index.js'
import adapt from './colorjs/adapt.js'

export {Color, adapt, algorithms, library}
// Filled in when this is built
export const VERSION = '{version}'
