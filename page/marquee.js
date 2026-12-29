// Zooming by dragging: what is selected by a drag, and how that is shown while it lasts

import {clamp} from '/common.js'

// How far to drag before anything is selected, and how far to go sideways before it is no longer a straight line
const LEAST = 8
const STRAIGHT = 20
// The smallest circle in the middle of a wheel
const SMALLEST = 16

const NOTHING = {kind: ''}

function circle(stage, to) {
  // A wheel stays round and in the middle, so all there is to select is how far out it goes
  const {left, top, w, h, reach} = stage.frame
  const middle = [left + w / 2, top + h / 2]
  const whole = Math.min(w, h) / 2
  // It follows wherever it is dragged, stopping at the edge, where everything stays as it is
  const r = clamp(Math.hypot(to[0] - middle[0], to[1] - middle[1]), Math.min(SMALLEST, whole), whole)
  const range = r < whole ? [-reach * r / whole, reach * r / whole] : undefined
  return {kind: 'circle', middle, r, whole, x: range, y: range}
}

export function enclose(stage, from, to, {across, keep, begun}) {
  // Get what is selected by dragging from one place to another. It only depends on those two, so going back to the start
  // starts over. With `across`, there is nothing to select going up. With `keep`,
  // both axes keep the same scale.

  const {left, top, w, h, whole} = stage.frame
  const still = Math.hypot(to[0] - from[0], to[1] - from[1]) < LEAST
  if (whole) {
    // Where it started means nothing to a circle, so once there is one it stays
    return still && !begun ? NOTHING : circle(stage, to)
  }
  if (still) {
    return NOTHING
  }
  const inside = ([x, y]) => [clamp(x, left, left + w), clamp(y, top, top + h)]
  const [a, b] = [inside(from), inside(to)]
  const [dx, dy] = [0, 1].map(d => Math.abs(b[d] - a[d]))
  let kind = 'box'
  // How far it is possible to stray before it is a box
  const stray = Math.min(Math.max(dx, dy) * 0.6, STRAIGHT)
  let [x0, y0, x1, y1] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]
  if (Math.max(dx, across ? 0 : dy) < LEAST) {
    return NOTHING
  }
  if (across || (dx > dy && dy < stray)) {
    kind = 'across'
    ;[y0, y1] = [top, top + h]
  } else if (dy > dx && dx < stray) {
    kind = 'up'
    ;[x0, x1] = [left, left + w]
  }
  const box = [x0, y0, x1, y1]
  if (keep) {
    // What is shown has the shape of the plot. A range takes along what fits around where it is dragged,
    // and a box grows to that shape.
    const size = kind === 'across' ? dx / w : kind === 'up' ? dy / h : Math.max(dx / w, dy / h)
    const [wide, tall] = [w * size, h * size]
    const start = (d, length) => kind === 'box' ? b[d] < a[d] ? a[d] - length : a[d] : a[d] - length / 2
    x0 = kind === 'across' ? x0 : clamp(start(0, wide), left, left + w - wide)
    y0 = kind === 'up' ? y0 : clamp(start(1, tall), top, top + h - tall)
    ;[x1, y1] = [x0 + wide, y0 + tall]
  }
  const [[u0, v0], [u1, v1]] = [stage.at(x0, y1), stage.at(x1, y0)]
  const fits = [x0, y0, x1, y1]
  const near = (v, low, high) => [v - stray, v + stray].map(n => clamp(n, low, high))
  return {
    kind,
    // From where to where to draw the lines of a range
    ends: across ? [top, top + h] : kind === 'across' ? near(a[1], top, top + h) : near(a[0], left, left + w),
    box: kind === 'box' ? fits : box,
    fits,
    // What is not selected stays as it is, which has to be told if it only was that way to keep the scale
    x: kind === 'up' && !stage.equal ? undefined : [u0, u1],
    y: kind === 'across' && !stage.equal ? undefined : [v0, v1]
  }
}

const rect = (x0, y0, x1, y1) => `M${x0} ${y0}H${x1}V${y1}H${x0}Z`
const round = ([x, y], r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`

export function outline({left, top, w, h}, {kind, box, fits, ends, middle, r, whole}) {
  // Get paths for what is not selected, for what is but doesn't fit, and for the lines around what is selected
  if (!kind) {
    return ['', '', '']
  }
  if (kind === 'circle') {
    return [round(middle, whole) + round(middle, r), '', round(middle, r)]
  }
  const [x0, y0, x1, y1] = box
  const [start, end] = ends
  return [
    rect(left, top, left + w, top + h) + rect(...box),
    rect(...box) + rect(...fits),
    {
      box: rect(...box),
      across: `M${x0} ${start}V${end}M${x1} ${start}V${end}`,
      up: `M${start} ${y0}H${end}M${start} ${y1}H${end}`
    }[kind]
  ]
}
