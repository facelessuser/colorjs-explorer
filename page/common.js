// What all the drawing code has in common

export const TAU = Math.PI * 2
export const AXES = [0, 1, 2]
export const FONT = '"Helvetica Neue", Helvetica, "Segoe UI", Arial, sans-serif'
export const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Roboto Mono", monospace'
// The same grays as the 3D demo, and `style.css`. They are achromatic to not bias how colors are perceived.
export const THEMES = {
  // Plots are on something of their own, and their grid has the color of the page, as in the default theme of Plotly
  light: {back: 1, text: 0x16 / 255, muted: 0x4c / 255, plot: '#ebebeb'},
  dark: {back: 0x24 / 255, text: 0xf0 / 255, muted: 0xb4 / 255, plot: '#3c3c3c'}
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const css = (rgb, space = 'srgb', alpha = 1) =>
  `color(${space} ${rgb.map(v => v.toFixed(5)).join(' ')}${alpha < 1 ? ` / ${alpha}` : ''})`
export const gray = v => css([v, v, v])
export const tidy = v => String(Number(v.toPrecision(6)))
export const blend = (a, b, t) => b.map((v, i) => a[i] + (v - a[i]) * t)

const linear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
const encode = v => v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055

const luminance = rgb => dot(rgb.map(linear), [0.2126, 0.7152, 0.0722])

export function contrast(a, b) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

// From what a display shows, as linear light, to luminance, and to and from the LMS of Oklab
const DISPLAYS = {
  'srgb': {
    y: [0.212639, 0.7151687, 0.0721923],
    to: [[0.4122215, 0.5363325, 0.051446], [0.2119035, 0.6806996, 0.107397], [0.0883025, 0.2817188, 0.6299787]],
    from: [[4.0767416, -3.3077115, 0.23097], [-1.268438, 2.6097573, -0.3413194], [-0.0041961, -0.7034186, 1.7076147]]
  },
  'display-p3': {
    y: [0.2289746, 0.6917385, 0.0792869],
    to: [[0.4813799, 0.4621184, 0.0565018], [0.2288319, 0.6532168, 0.1179512], [0.0839458, 0.2241653, 0.691889]],
    from: [[3.127769, -2.2571358, 0.1293668], [-1.091009, 2.4133317, -0.3223227], [-0.0260108, -0.5080413, 1.5340521]]
  }
}
const OKLAB_LIGHTNESS = [0.2104543, 0.7936178, -0.004072]

// How far the edge of a line or point is from its own color in the lightness of CIELab
const RIM = 20

export function rim(rgb, display) {
  // The color for the edge of a line or point: its own, only darker if it is light, and lighter if it is dark
  const {y, to, from} = DISPLAYS[display]
  const light = rgb.map(linear)
  const luminous = dot(light, y)
  const lightness = luminous > 216 / 24389 ? 116 * Math.cbrt(luminous) - 16 : luminous * 24389 / 27
  const target = lightness + (lightness > 50 ? -RIM : RIM)
  // Steps in the lightness of CIELab look alike and have a predictable contrast, but its blues turn purple. So change the
  // color in Oklab instead, giving it the lightness that a gray of the wanted lightness has there. As colors are not grays,
  // this is slightly off, but close enough.
  const wanted = (target + 16) / 116
  const lms = to.map(row => Math.cbrt(dot(row, light)))
  const old = dot(lms, OKLAB_LIGHTNESS)
  const at = chroma => {
    const changed = lms.map(v => (wanted + (v - old) * chroma) ** 3)
    return from.map(row => dot(row, changed))
  }
  // Only be as colorful as the display allows
  const fits = chroma => at(chroma).every(v => v > -1e-4 && v < 1.0001)
  let [low, high] = fits(1) ? [1, 1] : [0, 1]
  while (high - low > 1e-3) {
    const middle = (low + high) / 2
    if (fits(middle)) {
      low = middle
    } else {
      high = middle
    }
  }
  return at(low).map(v => encode(clamp(v, 0, 1)))
}

const DEGREES = [1, 2, 5, 10, 15, 30, 45, 60, 90, 180, 360]
// Hues are not always in degrees. What a full turn is tells what they are in.
const isRadians = turn => Math.abs(turn - TAU) < 1e-9

// The smallest step that suits angles and that is no less than what is needed
export function angleStep(least, turn) {
  const whole = turn === 360 ? 1 : turn / 360
  return turn === 360 || isRadians(turn) ? (DEGREES.find(s => s * whole >= least) || 360) * whole : undefined
}

export function angle(v, turn) {
  if (turn === 360) {
    return `${tidy(v)}°`
  }
  if (!isRadians(turn)) {
    return tidy(v)
  }
  // Whole degrees are simple parts of π, and anything else is better as a number
  const top = Math.round(v / Math.PI * 180)
  if (Math.abs(v / Math.PI * 180 - top) > 1e-6) {
    return `${tidy(v)} rad`
  }
  if (!top) {
    return '0'
  }
  let [a, b] = [Math.abs(top), 180]
  while (b) {
    [a, b] = [b, a % b]
  }
  const [over, under] = [Math.abs(top) / a, 180 / a]
  return `${top < 0 ? '-' : ''}${over === 1 ? '' : over}π${under === 1 ? '' : `/${under}`}`
}

export function niceStep(span, count) {
  const raw = span / count
  const power = 10 ** Math.floor(Math.log10(raw))
  return [1, 2, 2.5, 5, 10].find(m => m * power >= raw * 0.999) * power
}
