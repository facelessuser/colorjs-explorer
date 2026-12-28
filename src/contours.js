// Contours: lines along which something is the same, such as how different everything is from a color
//
// They are followed step by step, and every point is solved for, instead of being estimated from a grid. That is exact
// no matter how small or stretched they are.

import {clamp, lerp, pairwise} from './util.js'

// How far to look ahead for where a contour goes, and how much it may turn from one step to the next, both as angles
const [AHEAD, TURN] = [0.2, 0.08]
// The longest and the shortest step, relative to the size of the contour
const [LONGEST, SHORTEST] = [0.08, 0.0005]
// When to give up
const LIMIT = 3000

const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]

export function lowest(f, start, size) {
  // Find where the lowest value is, by looking around in smaller and smaller steps
  let [best, at] = [f(...start), [...start]]
  let step = 0.1
  for (let i = 0; i < 300 && step >= 1e-7; i++) {
    let [value, spot] = [Infinity, at]
    for (const [x, y] of AROUND) {
      const p = [at[0] + size[0] * step * x, at[1] + size[1] * step * y]
      const v = f(...p)
      if (v < value) {
        [value, spot] = [v, p]
      }
    }
    // Getting only a little closer is not worth another look with steps as large
    const better = value < best * (1 - step / 100)
    if (value < best) {
      [best, at] = [value, spot]
    }
    if (!better) {
      step /= 2
    }
  }
  return [at, best]
}

export function solve(f, start, stop) {
  // Find where a value changes its sign, which can also be a jump
  let [a, b] = [start, stop]
  let [fa, fb] = [f(a), f(b)]
  let last = NaN
  let side = 0
  for (let i = 0; i < 100; i++) {
    if (Math.abs(b - a) < 1e-10) {
      break
    }
    // A line through both ends gets there quickly, unless one of them is infinite
    let x = (a * fb - b * fa) / (fb - fa)
    if (!Number.isFinite(x) || x < Math.min(a, b) || x > Math.max(a, b)) {
      x = (a + b) / 2
    }
    const fx = f(x)
    if (fx === 0 || Math.abs(x - last) < 1e-10) {
      return x
    }
    last = x
    if ((fx < 0) === (fa < 0)) {
      [a, fa] = [x, fx]
      // Don't let the other end stay where it is
      fb = side === 1 ? fb / 2 : fb
      side = 1
    } else {
      [b, fb] = [x, fx]
      fa = side === -1 ? fa / 2 : fa
      side = -1
    }
  }
  return (a + b) / 2
}

function reach(f, level, start, way, size) {
  // Get how far it is to where a level is first reached in a direction, if it ever is
  const off = r => f(start[0] + way[0] * size[0] * r, start[1] + way[1] * size[1] * r) - level
  let [near, far] = [0, 1e-4]
  while (off(far) < 0) {
    [near, far] = [far, far * 1.3]
    if (far > 1) {
      return null
    }
  }
  const r = solve(off, near, far)
  // Where there is nothing to compare with is not where it is reached
  return off(r + (far - near) * 1e-6) === Infinity ? null : r
}

function walk(f, level, start, first, side, size) {
  // Follow a contour until it is back at its start, or leaves the area, also giving which of the two it was
  //
  // What is lower is on the left if the side is 1, and on the right if it is -1.

  const points = [start]
  let [x, y] = [0, 0]
  let [step, turned, gone] = [0.03, 0, 0]
  let heading = first
  const off = (a, far = step) => f(
    start[0] + (x + far * Math.cos(a)) * size[0],
    start[1] + (y + far * Math.sin(a)) * size[1]
  ) - level

  while (points.length < LIMIT) {
    const aim = heading + turned * 0.5
    let found = null
    let corner = false
    if (off(aim + AHEAD * side) < 0 && off(aim - AHEAD * side) >= 0) {
      found = solve(off, aim - AHEAD * side, aim + AHEAD * side)
    } else if (step <= SHORTEST) {
      // There is a corner. Look all around, from where it came from, over what is higher, to what is lower. Where there
      // are jumps, it may take a larger step to get past the very tip.
      for (const far of [1, 4, 16, 64]) {
        const angles = Array.from({length: 71}, (_, n) => heading + side * Math.PI * ((n + 1) / 36 - 1))
        const all = angles.map(a => off(a, step * far))
        const n = all.findIndex((v, i) => i && v < 0 && all[i - 1] >= 0)
        if (n > 0) {
          step *= far
          corner = true
          found = solve(off, angles[n - 1], angles[n])
          break
        }
      }
      if (!corner) {
        return [points, false]
      }
    }
    if (found === null || (Math.abs(found - heading) > TURN && step > SHORTEST && !corner)) {
      step = Math.max(step / 2, SHORTEST)
      turned = 0
      continue
    }
    if (off(found - side * 1e-5) === Infinity) {
      // This is only the end of the area
      return [points, false]
    }
    const [dx, dy] = [Math.cos(found), Math.sin(found)]
    // The start is right ahead
    if (gone > step * 2 && Math.hypot(x, y) <= step && x * dx + y * dy < 0) {
      return [[...points, start], true]
    }
    turned = found - heading
    x += step * dx
    y += step * dy
    heading = found
    gone += step
    points.push([start[0] + x * size[0], start[1] + y * size[1]])
    if (Math.abs(turned) < TURN / 2) {
      // It can turn out to be much larger than it seemed
      step = Math.min(step * 1.5, LONGEST * Math.max(1, Math.hypot(x, y)))
    }
    if (!Number.isFinite(f(...points.at(-1)))) {
      return [points.slice(0, -1), false]
    }
  }
  return [points, false]
}

function apart(point, lines, size) {
  // Get how far a point is from lines
  let best = Infinity
  for (const points of lines) {
    for (const ends of pairwise(points)) {
      const [[ax, ay], [bx, by]] = ends.map(end => end.map((v, i) => (v - point[i]) / size[i]))
      const [dx, dy] = [bx - ax, by - ay]
      const t = clamp(-(ax * dx + ay * dy) / ((dx * dx + dy * dy) || 1), 0, 1)
      best = Math.min(best, Math.hypot(ax + dx * t, ay + dy * t))
    }
  }
  return best
}

export function follow(f, level, start, size) {
  // Get the contours that are around a position, which has to be lower than the level
  const ways = [[1, 0], [0, 1], [-1, 0], [0, -1]]
  const found = ways.map(way => reach(f, level, start, way, size))
  if (!found.some(Boolean)) {
    return []
  }
  // Walk as if it was as wide as it is tall
  const most = Math.max(...found)
  const [wide, tall] = [0, 1].map(i => (Math.max(found[i], found[i + 2]) || most) * size[i])
  const lines = []
  ways.forEach(([dx, dy], i) => {
    const r = found[i]
    const spot = [start[0] + dx * size[0] * (r || 0), start[1] + dy * size[1] * (r || 0)]
    if (!r || apart(spot, lines, [wide, tall]) < 0.02) {
      return
    }
    // Set off to where lower values are on the left, first finding out which way that is
    const away = Math.atan2(dy, dx) + Math.PI / 2
    const off = a => f(
      spot[0] + Math.cos(a) * SHORTEST * wide,
      spot[1] + Math.sin(a) * SHORTEST * tall
    ) - level
    const heading = solve(off, away - Math.PI / 2, away + Math.PI / 2)
    const [points, whole] = walk(f, level, spot, heading, 1, [wide, tall])
    if (whole) {
      lines.push(points)
      return
    }
    const [back] = walk(f, level, spot, heading + Math.PI, -1, [wide, tall])
    lines.push([...back.slice(1).reverse(), ...points])
  })
  return lines
}

export function clip(points, keep) {
  // Leave out the parts of a line that shouldn't be there, ending the others right where those begin
  const lines = []
  let run = []
  for (const [a, b] of pairwise(points)) {
    const [inside, other] = [keep(...a), keep(...b)]
    if (inside && !run.length) {
      run = [a]
    }
    if (inside !== other) {
      let [low, high] = inside ? [a, b] : [b, a]
      for (let i = 0; i < 30; i++) {
        const middle = low.map((v, n) => lerp(v, high[n], 0.5))
        if (keep(...middle)) {
          low = middle
        } else {
          high = middle
        }
      }
      run.push(low)
      if (inside) {
        lines.push(run)
        run = []
      }
    }
    if (other) {
      run.push(b)
    }
  }
  if (run.length) {
    const [first, last] = [points[0], points.at(-1)]
    if (lines.length && first.every((v, i) => v === last[i]) && keep(...first)) {
      // It started in the middle
      lines[0] = [...run, ...lines[0].slice(1)]
    } else {
      lines.push(run)
    }
  }
  return lines
}
