// The shapes that solids are made of, cutting them open, and finding what a ray gets to. All of it is only numbers, and
// it knows nothing about scenes, or how anything is drawn.

import {AXES, dot} from '/common.js'

// How many triangles are looked at together to find those that a ray gets to
const BUNDLE = 16
// How many of those bundles are first looked at together
const BATCH = 32

// A cube split into tetrahedra around one of its diagonals
const TETRAHEDRA = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]]

// Put two empty bits in front of each of the 10 bits of a number
const spread = n => {
  let v = n & 0x3ff
  v = (v | v << 16) & 0x30000ff
  v = (v | v << 8) & 0x300f00f
  v = (v | v << 4) & 0x30c30c3
  return (v | v << 2) & 0x9249249
}

// ---- Shapes ----

const topologies = new Map()

function remember(key, {at, faces, wire}) {
  // Keep how points connect, as that is the same for all solids that are just as fine
  const result = {at, faces: new Uint32Array(faces), wire, surface: [...new Set(faces)]}
  topologies.set(key, result)
  return result
}

export function lattice([H, R, L], shell) {
  // How the points of a lattice connect

  const key = `${H}|${R}|${L}|${shell}`
  if (topologies.has(key)) {
    return topologies.get(key)
  }
  const at = (h, r, l) => ((h % H) * (R + 1) + r) * (L + 1) + l
  const faces = []
  const wire = []
  const quad = (a, b, c, d) => faces.push(a, b, c, a, c, d)
  // Draw the same number of wires no matter how fine the lattice is
  const [hueStep, lightStep, radiusStep] = [H / 24, L / 10, R / 4]
  for (let h = 0; h < H; h++) {
    const upright = h % hueStep === 0
    for (let l = 0; l < L; l++) {
      quad(at(h, R, l), at(h + 1, R, l), at(h + 1, R, l + 1), at(h, R, l + 1))
      if (shell) {
        quad(at(h, 0, l), at(h, 0, l + 1), at(h + 1, 0, l + 1), at(h + 1, 0, l))
      }
      if (upright) {
        wire.push(at(h, R, l), at(h, R, l + 1))
      }
    }
    for (let r = 0; r < R; r++) {
      quad(at(h, r, 0), at(h + 1, r, 0), at(h + 1, r + 1, 0), at(h, r + 1, 0))
      quad(at(h, r, L), at(h, r + 1, L), at(h + 1, r + 1, L), at(h + 1, r, L))
      if (upright) {
        wire.push(at(h, r, 0), at(h, r + 1, 0), at(h, r, L), at(h, r + 1, L))
      }
    }
    for (let l = 0; l <= L; l += lightStep) {
      wire.push(at(h, R, l), at(h + 1, R, l))
    }
    for (let r = radiusStep; r < R; r += radiusStep) {
      wire.push(at(h, r, 0), at(h + 1, r, 0), at(h, r, L), at(h + 1, r, L))
    }
  }
  return remember(key, {at, faces, wire})
}

export function globe([H, R, L]) {
  // The same for a ball, where everything meets at the top and bottom, so it is already closed there

  const key = `${H}|${R}|${L}|globe`
  if (topologies.has(key)) {
    return topologies.get(key)
  }
  const at = (h, r, l) => ((h % H) * (R + 1) + r) * (L + 1) + l
  const faces = []
  const wire = []
  const even = (count, size) => new Set(Array.from({length: count}, (_, i) => Math.round(i * size / count)))
  const [upright, level] = [even(12, H), even(8, L)]
  for (let h = 0; h < H; h++) {
    for (let l = 0; l < L; l++) {
      const [a, b, c, d] = [at(h, R, l), at(h + 1, R, l), at(h + 1, R, l + 1), at(h, R, l + 1)]
      faces.push(a, b, c, a, c, d)
      if (upright.has(h)) {
        wire.push(a, d)
      }
      if (l && level.has(l)) {
        wire.push(a, b)
      }
    }
  }
  return remember(key, {at, faces, wire})
}

export function weave(position, color) {
  const count = position.length / 3
  const data = new Float32Array(count * 6)
  for (let i = 0; i < count; i++) {
    for (let d = 0; d < 3; d++) {
      data[i * 6 + d] = position[i * 3 + d]
      data[i * 6 + 3 + d] = color[i * 3 + d]
    }
  }
  return data
}

export function segments(pairs, position, color) {
  const data = new Float32Array(pairs.length * 6)
  pairs.forEach((p, i) => {
    for (let d = 0; d < 3; d++) {
      data[i * 6 + d] = position[p * 3 + d]
      data[i * 6 + 3 + d] = color[p * 3 + d]
    }
  })
  return data
}

export function volume(p, faces) {
  // The sign tells which way the faces are turned
  let sum = 0
  for (let i = 0; i < faces.length; i += 3) {
    const [a, b, c] = [faces[i] * 3, faces[i + 1] * 3, faces[i + 2] * 3]
    sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) +
      p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  return sum / 6
}

// ---- Cutting ----

export function center(cap) {
  // Get the middle of what fills in a cut
  const sum = [0, 0, 0]
  const count = (cap?.length || 0) / 6
  for (let i = 0; i < count; i++) {
    AXES.forEach(d => { sum[d] += cap[i * 6 + d] / count })
  }
  return sum
}

// Cuts are a direction and how far away they are in it, and everything further than that is removed. Tubes have no
// direction. Instead, the next number is how much it counts how far something is from the middle, which is what the
// others are about: where that is, and how much longer the second axis would have to be to have the same scale as the first.

export function beyond([nx, ny, nz, nd, tube = 0, x = 0, y = 0, ratio = 1], p, i = 0) {
  // How far something is beyond a cut, which is less than 0 if it isn't
  const v = p[i] * nx + p[i + 1] * ny + p[i + 2] * nz - nd
  return tube ? v + tube * Math.hypot(p[i] - x, (p[i + 1] - y) * ratio) : v
}

// The same cut, but what it removes is what it kept
export const turned = cut => cut.map((v, i) => i < 5 ? -v : v)

export function slice(solid, cut, fill) {
  // Get the triangles that fill in a solid where it has been cut, if asked to, and the segments of its outline

  // This runs for every step that a cut is dragged, so it avoids creating anything that it doesn't have to

  const {position, color, detail: [H, R, L], topology: {faces}} = solid
  const [nx, ny, nz, nd] = cut
  const [, , , , tube = 0, mx, my, ratio] = cut
  const total = position.length / 3
  const side = new Float32Array(total)
  for (let i = 0, p = 0; i < total; i++, p += 3) {
    side[i] = position[p] * nx + position[p + 1] * ny + position[p + 2] * nz - nd
    if (tube) {
      const x = position[p] - mx
      const y = (position[p + 1] - my) * ratio
      side[i] += tube * Math.sqrt(x * x + y * y)
    }
  }
  const round = (p, q) => {
    // How far along an edge it gets to the wall of a tube, which isn't the same as if it was flat
    const x = position[p] - mx
    const y = (position[p + 1] - my) * ratio
    const u = position[q] - mx - x
    const v = (position[q + 1] - my) * ratio - y
    const a = u * u + v * v
    const b = x * u + y * v
    const c = x * x + y * y - nd * nd
    const root = Math.sqrt(Math.max(b * b - a * c, 0))
    // One end is inside, and the other outside
    return Math.min(Math.max((c > 0 ? -b - root : -b + root) / a, 0), 1)
  }

  let out = new Float32Array(1 << 16)
  let size = 0
  const emit = (a, b, plain) => {
    if (size + 6 > out.length) {
      const larger = new Float32Array(out.length * 2)
      larger.set(out)
      out = larger
    }
    const p = a * 3
    const q = b * 3
    const t = tube ? round(p, q) : side[a] / (side[a] - side[b])
    for (let d = 0; d < 3; d++) {
      out[size + d] = position[p + d] + (position[q + d] - position[p + d]) * t
      out[size + 3 + d] = plain ? 0 : color[p + d] + (color[q + d] - color[p + d]) * t
    }
    size += 6
  }

  let cap = null
  if (fill && solid.full) {
    const across = R + 1
    const up = L + 1
    const cell = new Uint32Array(8)
    const above = new Uint32Array(4)
    const below = new Uint32Array(4)
    for (let h = 0; h < H; h++) {
      const here = h * across * up
      const next = (h + 1) % H * across * up
      for (let r = 0; r < R; r++) {
        for (let l = 0; l < L; l++) {
          const a = here + r * up + l
          const b = next + r * up + l
          const first = side[a] > 0
          if (first === side[b] > 0 && first === side[a + up] > 0 && first === side[b + up] > 0 &&
              first === side[a + 1] > 0 && first === side[b + 1] > 0 &&
              first === side[a + up + 1] > 0 && first === side[b + up + 1] > 0) {
            continue
          }
          cell[0] = a
          cell[1] = b
          cell[2] = a + up
          cell[3] = b + up
          for (let k = 0; k < 4; k++) {
            cell[k + 4] = cell[k] + 1
          }
          for (const tetrahedron of TETRAHEDRA) {
            let n = 0
            let m = 0
            for (let k = 0; k < 4; k++) {
              const c = cell[tetrahedron[k]]
              if (side[c] > 0) {
                above[n++] = c
              } else {
                below[m++] = c
              }
            }
            if (n === 2) {
              emit(above[0], below[0])
              emit(above[0], below[1])
              emit(above[1], below[1])
              emit(above[0], below[0])
              emit(above[1], below[1])
              emit(above[1], below[0])
            } else if (n === 1) {
              emit(above[0], below[0])
              emit(above[0], below[1])
              emit(above[0], below[2])
            } else if (m === 1) {
              emit(above[0], below[0])
              emit(above[1], below[0])
              emit(above[2], below[0])
            }
          }
        }
      }
    }
    cap = out.slice(0, size)
    size = 0
  }

  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i]
    const b = faces[i + 1]
    const c = faces[i + 2]
    const [x, y, z] = [side[a] > 0, side[b] > 0, side[c] > 0]
    if (x === y && y === z) {
      continue
    }
    if (x !== y) {
      emit(a, b, true)
    }
    if (y !== z) {
      emit(b, c, true)
    }
    if (z !== x) {
      emit(c, a, true)
    }
  }
  return {cap, outline: out.slice(0, size)}
}

// ---- Trimming ----

// What is left of something flat is told by pieces, each being a list of functions that are 0 or more for everything that
// is in all of them. Pieces never overlap, and everything that is in any of them is left. Borders are where one function is
// 0 while others, if there are any, are 0 or more.

const not = f => (u, v) => -f(u, v)

export function between(value, [low, high], mirrored = false) {
  // Everything for which a value is in a range, or if it is mirrored, in the same range below 0
  const [above, below] = [(u, v) => value(u, v) - low, (u, v) => high - value(u, v)]
  if (!mirrored) {
    return {inside: [[above, below]], outside: [[not(above)], [not(below)]], borders: [[above], [below]]}
  }
  const [over, under] = [(u, v) => -value(u, v) - low, (u, v) => high + value(u, v)]
  const far = {outside: [[not(below)], [not(under)]], borders: [[below], [under]]}
  return low <= 0 ? {inside: [[below, under]], ...far} : {
    inside: [[above, below], [over, under]],
    outside: [[not(above), not(over)], ...far.outside],
    borders: [[above], [over], ...far.borders]
  }
}

export function turning([from, to], turn, wheel) {
  // Everything that is between two hues, which are either directions, or if it isn't a wheel, go from left to right

  const wrap = v => (v % turn + turn) % turn
  const [start, wide] = [wrap(from), wrap(to - from)]
  if (Math.abs(to - from) >= turn || !wide) {
    return null
  }
  if (!wheel) {
    const end = start + wide
    const [after, before] = [u => u - start, u => (end > turn ? end - turn : end) - u]
    const [one, several] = [[[after, before]], [[after], [before]]]
    const [rest, others] = [[[not(after), not(before)]], [[not(after)], [not(before)]]]
    return end > turn ? {inside: several, outside: rest, borders: several} : {inside: one, outside: others, borders: several}
  }
  const ray = hue => {
    const [x, y] = [Math.cos(hue / turn * Math.PI * 2), Math.sin(hue / turn * Math.PI * 2)]
    return [(u, v) => x * v - y * u, (u, v) => x * u + y * v]
  }
  const [[after, ahead], [past, forward]] = [ray(from), ray(to)]
  const before = not(past)
  const wedge = (a, b, narrow) => narrow ? [[a, b]] : [[a], [not(a), b]]
  return {
    inside: wedge(after, before, wide <= turn / 2),
    outside: wedge(past, not(after), wide >= turn / 2),
    borders: [[after, ahead], [past, forward]]
  }
}

export function combine(parts, flip) {
  // What is in all parts, or if it is flipped, everything else
  const both = (a, b) => a.flatMap(p => b.map(q => [...p, ...q]))
  const all = {inside: [[]], outside: [], borders: []}
  const {inside, outside, borders} = parts.reduce((a, b) => ({
    inside: both(a.inside, b.inside),
    outside: [...a.outside, ...both(a.inside, b.outside)],
    borders: [...both(a.borders, b.inside), ...both(b.borders, a.inside)]
  }), all)
  return {pieces: flip ? outside : inside, borders}
}

function meet(a, b, f, high, low) {
  // Get where a function is 0 on the way from one corner to another, going the same way for all that share both of them
  if (high < low) {
    return meet(b, a, f, low, high)
  }
  let [t0, t1, f0, f1] = [0, 1, high, low]
  let t = 0
  for (let i = 0; i < 8; i++) {
    t = t0 + (t1 - t0) * f0 / (f0 - f1)
    const at = f(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
    // Most are straight, and already there
    if (Math.abs(at) <= 1e-6 * (high - low)) {
      break
    }
    ;[t0, f0, t1, f1] = at > 0 ? [t, at, t1, f1] : [t0, f0, t, at]
  }
  return a.map((v, d) => v + (b[d] - v) * t)
}

function keep(corners, piece) {
  // Get what a piece leaves of a polygon, or of a line if there are only two corners
  let left = corners
  for (const f of piece) {
    const values = left.map(([u, v]) => f(u, v))
    if (values.every(v => v >= 0)) {
      continue
    }
    if (values.every(v => v <= 0)) {
      return []
    }
    const next = []
    for (let i = 0; i < left.length; i++) {
      if (values[i] >= 0) {
        next.push(left[i])
      }
      const n = (i + 1) % left.length
      // A line doesn't go back to where it started
      if ((left.length > 2 || !i) && (values[i] > 0 && values[n] < 0 || values[i] < 0 && values[n] > 0)) {
        next.push(meet(left[i], left[n], f, values[i], values[n]))
      }
    }
    left = next
  }
  return left
}

function tally(data, start, corners, f) {
  // How many corners a function keeps
  let kept = 0
  for (let k = start; k < start + corners * 6; k += 6) {
    kept += f(data[k], data[k + 1]) >= 0
  }
  return kept
}

const shapeAt = (data, start, corners) => (
  Array.from({length: corners}, (_, k) => [...data.subarray(start + k * 6, start + k * 6 + 6)])
)

export function trim(data, corners, {pieces}) {
  // Trim triangles, or lines, which have 6 values for each of their corners. This runs for every step that something is
  // dragged, and almost all of them are either left as they are, or gone, so only take apart those that are neither.

  const out = []
  const span = corners * 6
  for (let i = 0; i < data.length; i += span) {
    for (const piece of pieces) {
      let whole = true
      let gone = false
      for (const f of piece) {
        const kept = tally(data, i, corners, f)
        whole &&= kept === corners
        gone ||= !kept
        if (gone) {
          break
        }
      }
      if (gone) {
        continue
      }
      if (whole) {
        for (let k = i; k < i + span; k++) {
          out.push(data[k])
        }
        break
      }
      const left = keep(shapeAt(data, i, corners), piece)
      for (let k = corners - 1; k < left.length; k++) {
        out.push(...left[0], ...corners === 3 ? left[k - 1] : [], ...left[k])
      }
    }
  }
  return new Float32Array(out)
}

export function hem(data, {borders}) {
  // Get the lines along which triangles are trimmed
  const out = []
  for (let i = 0; i < data.length; i += 18) {
    for (const [f, ...others] of borders) {
      if (tally(data, i, 3, f) % 3 === 0) {
        continue
      }
      const shape = shapeAt(data, i, 3)
      const values = shape.map(([u, v]) => f(u, v))
      const ends = shape.flatMap((a, k) => {
        const n = (k + 1) % 3
        return values[k] >= 0 === values[n] >= 0 ? [] : [meet(a, shape[n], f, values[k], values[n])]
      })
      const left = keep(ends, others)
      if (left.length === 2) {
        out.push(...left.flatMap(([u, v]) => [u, v, 0, 0, 0, 0]))
      }
    }
  }
  return new Float32Array(out)
}

// ---- Finding ----

// Triangles grouped by where they are, by the places of their corners
const groups = new WeakMap()

function spheres(total, size, place, reach) {
  // Get the center and the squared radius of a sphere around every so many things in a row

  const around = new Float64Array(Math.ceil(total / size) * 4)
  for (let i = 0, n = 0; i < total; i += size, n += 4) {
    const low = [Infinity, Infinity, Infinity]
    const high = [-Infinity, -Infinity, -Infinity]
    for (let k = i; k < Math.min(i + size, total); k++) {
      const room = reach(k)
      for (let d = 0; d < 3; d++) {
        const at = place(k, d)
        low[d] = Math.min(low[d], at - room)
        high[d] = Math.max(high[d], at + room)
      }
    }
    // A little more, so that rounding never leaves anything out
    const radius = Math.hypot(...AXES.map(d => high[d] - low[d])) / 2 + 1e-6
    around.set([...AXES.map(d => (low[d] + high[d]) / 2), radius * radius], n)
  }
  return around
}

function bundle(list, stride, faces) {
  // Sort triangles by where they are, and get spheres around every so many of them, and around batches of those

  if (!groups.has(list)) {
    const total = (faces ? faces.length : list.length / stride) / 3
    const corner = (k, d) => list[(faces ? faces[k] : k) * stride + d]
    const low = [Infinity, Infinity, Infinity]
    const high = [-Infinity, -Infinity, -Infinity]
    for (let k = 0; k < total * 3; k++) {
      for (let d = 0; d < 3; d++) {
        const at = corner(k, d)
        low[d] = Math.min(low[d], at)
        high[d] = Math.max(high[d], at)
      }
    }
    // With the bits of all axes taking turns, those that are close to each other mostly end up close in order as well
    const fine = 1023 / Math.max(...AXES.map(d => high[d] - low[d]), 1e-9)
    const keys = new Float64Array(total)
    for (let i = 0; i < total; i++) {
      let key = 0
      for (let d = 0; d < 3; d++) {
        key |= spread((corner(i * 3, d) - low[d]) * fine) << d
      }
      keys[i] = key * total + i
    }
    const order = Uint32Array.from(keys.sort(), key => key % total)
    const small = spheres(
      total * 3, BUNDLE * 3, (k, d) => corner(order[Math.floor(k / 3)] * 3 + k % 3, d), () => 0
    )
    const large = spheres(small.length / 4, BATCH, (k, d) => small[k * 4 + d], k => Math.sqrt(small[k * 4 + 3]))
    groups.set(list, {order, small, large})
  }
  return groups.get(list)
}

export function seam(cap, plane) {
  // Get the line on which what fills in a cut meets another plane, or nothing if it doesn't
  let [first, last, low, high] = [null, null, Infinity, -Infinity]
  const side = i => beyond(plane, cap, i)
  for (let i = 0; i < cap.length; i += 18) {
    for (const [a, b] of [[i, i + 6], [i + 6, i + 12], [i + 12, i]]) {
      const [u, v] = [side(a), side(b)]
      if (u > 0 !== v > 0) {
        const at = AXES.map(d => cap[a + d] + (cap[b + d] - cap[a + d]) * u / (u - v))
        // Only cuts through hue meet, and they do so upright
        if (at[2] < low) {
          [first, low] = [at, at[2]]
        }
        if (at[2] > high) {
          [last, high] = [at, at[2]]
        }
      }
    }
  }
  return first ? new Float32Array([...first, 0, 0, 0, ...last, 0, 0, 0]) : new Float32Array(0)
}

export function crossing(cap, plane) {
  // Get the segments on which what fills in a cut goes through another plane
  const data = []
  const side = i => beyond(plane, cap, i)
  for (let i = 0; i < cap.length; i += 18) {
    const ends = [[i, i + 6], [i + 6, i + 12], [i + 12, i]].flatMap(([a, b]) => {
      const [u, v] = [side(a), side(b)]
      return u > 0 === v > 0 ? [] : [AXES.map(d => cap[a + d] + (cap[b + d] - cap[a + d]) * u / (u - v))]
    })
    ends.forEach(p => data.push(...p, 0, 0, 0))
  }
  return new Float32Array(data)
}

// How close to the cut of the scene something with a cut of its own is still on it
export const NEAR = 1e-4

export function strike(targets, origin, direction, within = null) {
  // Find the closest place on any of the targets that a ray gets to, or any that is within a distance. Targets
  // have a list of numbers, how many there are for each corner, and if corners are shared, the faces they belong to.
  // What is beyond any of the planes that they are clipped by is gone, or if it says so, what is beyond both of them.

  const [ox, oy, oz] = origin
  const [dx, dy, dz] = direction
  let best = null
  const test = (target, a, b, c) => {
    const {list, clip = [], both = false, also = null} = target
    const [ax, ay, az] = [list[a], list[a + 1], list[a + 2]]
    const [ux, uy, uz] = [list[b] - ax, list[b + 1] - ay, list[b + 2] - az]
    const [vx, vy, vz] = [list[c] - ax, list[c + 1] - ay, list[c + 2] - az]
    const [px, py, pz] = [dy * vz - dz * vy, dz * vx - dx * vz, dx * vy - dy * vx]
    const det = ux * px + uy * py + uz * pz
    if (Math.abs(det) < 1e-12) {
      return
    }
    const [tx, ty, tz] = [ox - ax, oy - ay, oz - az]
    const v = (tx * px + ty * py + tz * pz) / det
    const [qx, qy, qz] = [ty * uz - tz * uy, tz * ux - tx * uz, tx * uy - ty * ux]
    const w = (dx * qx + dy * qy + dz * qz) / det
    const t = (vx * qx + vy * qy + vz * qz) / det
    if (v < 0 || w < 0 || v + w > 1 || t <= 0 || (best && t >= best.t) || (within !== null && t >= within)) {
      return
    }
    const at = [ox + dx * t, oy + dy * t, oz + dz * t]
    const gone = plane => beyond(plane, at) > 0
    if (clip.length && (both ? clip.every(gone) : clip.some(gone))) {
      return
    }
    const past = plane => beyond(plane, at) > NEAR
    if (also?.clip.length && (also.both ? also.clip.every(past) : also.clip.some(past))) {
      return
    }
    best = {t, at, corners: [a, b, c], weights: [1 - v - w, v, w], target}
  }
  const length = dx * dx + dy * dy + dz * dz
  const near = (around, n) => {
    const [x, y, z] = [around[n] - ox, around[n + 1] - oy, around[n + 2] - oz]
    const along = x * dx + y * dy + z * dz
    return x * x + y * y + z * z - along * along / length <= around[n + 3]
  }
  for (const target of targets) {
    // Test all triangles, other than those that are in a sphere that the ray is nowhere near
    const {list, stride, faces = null} = target
    const {order, small, large} = bundle(list, stride, faces)
    const bundles = small.length / 4
    for (let i = 0; i < bundles; i++) {
      if (i % BATCH === 0 && !near(large, i / BATCH * 4)) {
        i += BATCH - 1
        continue
      }
      if (!near(small, i * 4)) {
        continue
      }
      const end = Math.min((i + 1) * BUNDLE, order.length)
      for (let n = i * BUNDLE; n < end; n++) {
        const k = order[n] * 3
        const [a, b, c] = faces ? [faces[k], faces[k + 1], faces[k + 2]] : [k, k + 1, k + 2]
        test(target, a * stride, b * stride, c * stride)
        if (best && within !== null) {
          return best
        }
      }
    }
  }
  return best
}
