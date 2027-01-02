// Draws what is flat: the face of a cut straight on, or a CIE diagram. This decides where everything
// goes, and the renderer does the drawing.

import {AXES, FONT, MONO, TAU, THEMES, angle, angleStep, clamp, css, gray, niceStep, rim, tidy} from '/common.js'
import {between, combine, hem, slice, trim, turning} from '/geometry.js'

// How many numbers there are for a mark
export const MARK_SIZE = 11
// Directions that the edge of a color wheel is sorted by
const BEARINGS = 1440
// How much directions can be off by due to rounding
const SLACK = 1e-5
// How close to the middle there is no hue anymore
const CLOSE = 1e-5
// How many hues a straight line can go through, and how far off they can be halfway, before it has to be split
const WIDE = TAU / 36
const OFF = TAU / 1440

// Which wavelengths to name if there isn't room for all of them
const RANK = [50, 20, 10, 5, 1]
// How far those have to be from any other, in pixels, so that only a closer look shows all of them
const APART = [0, 0, 0, 44, 60]

const inside = (points, x, y) => {
  let result = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [[ax, ay], [bx, by]] = [points[i], points[j]]
    if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) {
      result = !result
    }
  }
  return result
}

const bend = (ax, ay, bx, by) => {
  // How many hues a line goes through if that bends it too much once hue has an axis of its own, or nothing if not
  const a = Math.sqrt(ax * ax + ay * ay)
  const b = Math.sqrt(bx * bx + by * by)
  if (Math.min(a, b) < CLOSE) {
    // The middle is in every direction, so that is straight
    return 0
  }
  const wide = Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by)
  return wide > WIDE || wide * Math.abs(a - b) / (a + b) / 2 > OFF ? wide : 0
}

// For lines in front of all the colors of a CIE diagram, `#606060`
const GRAY = 96 / 255

export class Flat {
  constructor(renderer) {
    this.renderer = renderer
    this.padding = 0
    this.marks = renderer.buffer('mark')
    this.disc = renderer.buffer('solid')
    this.fills = []
    this.paths = []
    // Slices of which every color is mapped, and what those were created from
    this.fields = []
    this.source = null
    // What a CIE diagram has: everything that can be seen, followed by gamuts
    this.lights = []
    this.key = ''
    this.extent = null
    this.frame = null
    // While the cut is dragged, what is shown can grow, but not shrink, as everything would jump around
    this.hold = false
  }

  reset() {
    this.key = ''
  }

  // ---- From three dimensions to two ----

  arrange() {
    // Decide what is across, and what is up

    const {layout: {kind, names, slices, turn}, scene: {cut, plane, proportions}, diagram} = this.renderer
    if (diagram) {
      return {d: 2, names, from: [0, 1], equal: true, chart: true}
    }
    const d = slices[cut.channel]
    if (kind === 'polar' && d === 1) {
      return {d, names: [names[0], names[2]], unrolled: true, tube: true}
    }
    if (d < 0) {
      const a = (cut.at ?? 0) / turn * TAU
      return {
        d,
        names: [kind === 'polar' ? names[1] : 'chroma', names[2]],
        along: [Math.cos(a), Math.sin(a)],
        both: kind !== 'polar' || plane.opposite,
        equal: proportions === 'true'
      }
    }
    if (d === 2) {
      if (kind === 'polar' && !plane.polar) {
        return {d, names: [names[0], names[1]], unrolled: true, even: plane.even}
      }
      const wheel = kind === 'polar'
      return {d, names: [names[0], names[1]], from: [0, 1], wheel, even: wheel && plane.even, equal: kind !== 'rect'}
    }
    return {d, names: [names[1 - d], names[2]], from: [1 - d, 2], equal: proportions === 'true'}
  }

  flatten(p) {
    // Where a point in the color space ends up
    const {along, both, from, unrolled, tube} = this.way
    if (unrolled) {
      const a = Math.atan2(p[1], p[0])
      const r = Math.sqrt(p[0] * p[0] + p[1] * p[1])
      return [(a < 0 ? a + TAU : a) / TAU * this.renderer.layout.turn, tube ? p[2] : this.edge ? r / this.reach(a) : r]
    }
    if (!along) {
      const u = p[from[0]]
      const v = p[from[1]]
      const k = this.edge ? 1 / this.reach(Math.atan2(v, u)) : 1
      return [u * k, v * k]
    }
    const u = p[0] * along[0] + p[1] * along[1]
    if (this.renderer.layout.kind !== 'polar') {
      return [u, p[2]]
    }
    // Colors of another hue are shown by how colorful they are, not by how close to the cut they are
    const r = Math.sqrt(p[0] * p[0] + p[1] * p[1])
    return [both && u < 0 ? -r : r, p[2]]
  }

  unflatten([u, v]) {
    const {along, d, from, unrolled, tube} = this.way
    if (unrolled) {
      const a = u / this.renderer.layout.turn * TAU
      const r = tube ? this.level() : this.edge ? v * this.reach(a) : v
      return [r * Math.cos(a), r * Math.sin(a), tube ? v : this.level()]
    }
    if (along) {
      return [u * along[0], u * along[1], v]
    }
    const k = this.edge ? this.reach(Math.atan2(v, u)) : 1
    const p = [0, 0, 0]
    p[from[0]] = u * k
    p[from[1]] = v * k
    p[d] = this.held()
    return p
  }

  held() {
    // The same, without staying inside, as there channels end at values that matter, such as no ink at all
    const {renderer: {fit, layout, scene: {cut: {at}}}, way: {d}} = this
    return layout.flat && at !== null ? clamp(at, fit.lo[d], fit.hi[d]) : this.level()
  }

  level() {
    // The value that everything on the slice shares
    const {renderer: {fit, scene: {cut: {at}}}, way: {d, tube}} = this
    if (d < 0) {
      return at ?? 0
    }
    return tube ? clamp(at ?? fit.hi[0] / 2, fit.hi[0] * 0.002, fit.hi[0]) : this.renderer.level(d)
  }

  reach(bearing) {
    // How far out the edge is in a direction. It can turn around right at a corner, so leave some
    // room for rounding there.
    const to = ((bearing / TAU % 1) + 1) % 1 * TAU
    const pieces = this.edge[Math.floor(to / TAU * BEARINGS) % BEARINGS]
    let far = 0
    for (const {start, turn, ax, ay, bx, by, high} of pieces) {
      let t = to - start
      t -= Math.round((t - turn / 2) / TAU) * TAU
      if (t < -SLACK || t > turn + SLACK) {
        continue
      }
      const a = start + clamp(t, 0, turn)
      const [x, y, dx, dy] = [Math.cos(a), Math.sin(a), bx - ax, by - ay]
      const across = x * dy - y * dx
      // If it goes straight outward, it is its far end that counts
      far = Math.max(far, turn < SLACK ? high : clamp((ax * dy - ay * dx) / across, 0, high))
    }
    // Pieces should not have anything between them, but if they do, those around it are close enough
    return far || pieces.reduce((most, {high}) => Math.max(most, high), 0)
  }

  measureEdge(outline) {
    // Sort what the edge is made of by direction, there being no edge if the middle isn't inside. It can go
    // almost straight outward, so how far out it is can't be told from the directions next to one.

    this.edge = Array.from({length: BEARINGS}, () => [])
    const {fit} = this.renderer
    for (let i = 0; i < outline.length; i += 12) {
      let [ax, ay, bx, by] = [0, 1, 6, 7].map(k => outline[i + k] / fit.scale[k % 6])
      let turn = Math.atan2(by, bx) - Math.atan2(ay, ax)
      turn -= Math.round(turn / TAU) * TAU
      if (turn < 0) {
        [ax, ay, bx, by, turn] = [bx, by, ax, ay, -turn]
      }
      const start = Math.atan2(ay, ax)
      const high = Math.max(Math.hypot(ax, ay), Math.hypot(bx, by))
      const piece = {start, turn, ax, ay, bx, by, high}
      const [from, to] = [start - SLACK, start + turn + SLACK].map(v => Math.floor(v / TAU * BEARINGS))
      for (let n = from; n <= to; n++) {
        this.edge[((n % BEARINGS) + BEARINGS) % BEARINGS].push(piece)
      }
    }
    if (!this.edge.every((_, n) => this.reach(n / BEARINGS * TAU) > 0)) {
      this.edge = null
    }
  }

  // ---- Preparing ----

  build() {
    const {renderer} = this
    const {scene: {cut, plane}} = renderer
    // Areas are only a part of what is there, so they are on top of it
    const isArea = ({layer}) => layer.type === 'area'
    const solids = [false, true].flatMap(last => renderer.bySize.filter(s => isArea(s) === last))
    const areas = solids.filter(isArea).map(({layer: {ranges, flip}}) => [ranges, flip])
    const key = JSON.stringify([cut, plane.opposite, plane.even, plane.polar, areas])
    if (this.key === key) {
      return
    }
    this.key = key
    ;[...this.fills.flatMap(f => [f.fill, f.outline]), ...this.paths.map(p => p.buffer), ...this.lights.flatMap(l => [l.fill, l.outline])]
      .forEach(b => renderer.release(b))
    this.way = this.arrange()
    this.edge = null

    // Which side is cut away doesn't matter here
    const cuts = this.way.tube ? renderer.tube(this.level(), 1) : renderer.plane()
    const pieces = solids.map(s => ({solid: s, ...slice(s, cuts, s.layer.style !== 'wire')}))
    if (this.way.even) {
      // The first one decides, all others are relative to it
      const first = pieces.find(p => p.solid === renderer.solids[0])
      if (first) {
        this.measureEdge(first.outline)
      }
    }
    const {along, both} = this.way
    const seen = [[], []]
    const {scale: [sx, sy, sz], mid: [mx, my, mz]} = renderer.fit
    const spot = [0, 0, 0]
    const lay = (data, corners, note) => {
      if (this.way.unrolled) {
        return this.unroll(data, corners, note ? seen : null)
      }
      // A line has 2 corners, and a triangle 3, with 6 values each. There are a lot of them for every step that a slice is
      // dragged, so this goes over the numbers directly.
      const out = new Float32Array(data.length)
      const span = corners * 6
      let size = 0
      for (let i = 0; i < data.length; i += span) {
        if (along && !both) {
          let side = 0
          for (let k = i; k < i + span; k += 6) {
            side += data[k] * along[0] + data[k + 1] * along[1]
          }
          if (side < 0) {
            continue
          }
        }
        // Where a cut goes right through a corner, there are pieces of an outline that have no length
        if (corners === 2 && Math.abs(data[i] - data[i + 6]) + Math.abs(data[i + 1] - data[i + 7]) +
            Math.abs(data[i + 2] - data[i + 8]) < 1e-6) {
          continue
        }
        for (let k = i; k < i + span; k += 6) {
          spot[0] = data[k] / sx + mx
          spot[1] = data[k + 1] / sy + my
          spot[2] = data[k + 2] / sz + mz
          const flat = this.flatten(spot)
          out[size] = flat[0]
          out[size + 1] = flat[1]
          out[size + 3] = data[k + 3]
          out[size + 4] = data[k + 4]
          out[size + 5] = data[k + 5]
          size += 6
          if (note) {
            seen[0].push(flat[0])
            seen[1].push(flat[1])
          }
        }
      }
      return out.slice(0, size)
    }

    this.fills = pieces.map(({solid, cap, outline}) => {
      let data = cap ? lay(cap, 3, false) : new Float32Array(0)
      if (this.edge && solid === renderer.solids[0]) {
        this.contain(data)
      }
      const lines = [this.enclose(outline, lay(outline, 2, true))]
      if (isArea(solid)) {
        const limits = this.limit(solid.layer)
        lines.push(hem(data, limits))
        lines[0] = trim(lines[0], 2, limits)
        data = trim(data, 3, limits)
      }
      return {
        solid,
        data,
        fill: renderer.buffer('solid', data),
        outline: renderer.buffer('line', lines.length > 1 ? new Float32Array(lines.flatMap(l => [...l])) : lines[0])
      }
    })
    this.lights = this.way.chart ? this.shine(seen) : []
    this.spread(seen)
    const paths = renderer.lines.map(
      l => this.way.unrolled ? this.unroll(l.data, 2, seen, l.plain) : this.moved(l.data, 6, seen)
    )
    this.paths = renderer.lines.map((l, i) => ({...l, buffer: renderer.buffer('line', paths[i])}))
    // Everything that a legend should stay clear of
    this.spots = renderer.keys.length ? [...this.fills.map(f => f.data), ...paths] : []
    const marks = new Float32Array(renderer.markSets.flatMap(m => [...this.moved(m.data, MARK_SIZE, seen)]))
    for (let i = 6; i < marks.length; i += MARK_SIZE) {
      // Without any depth, they need to be larger to stand out as much
      marks[i] *= 1.3
    }
    renderer.upload(this.marks, marks)
    // Names that are not at a mark may be past everything else, and are left out if they don't fit
    renderer.names.filter(n => n.middle).forEach(n => this.moved(n.set.data.slice(0, 3), 3, seen))
    this.measure(seen)
  }

  limit({ranges, flip}) {
    // Get what the ranges of an area leave, those of channels that are not shown making no difference
    const {both, names, tube, unrolled, wheel} = this.way
    const {kind, turn} = this.renderer.layout
    const reach = bearing => this.edge ? this.reach(bearing) : 1
    const values = [
      u => u,
      wheel ? (u, v) => Math.sqrt(u * u + v * v) * (this.edge ? reach(Math.atan2(v, u)) : 1) :
        unrolled && !tube ? (u, v) => v * reach(u / turn * TAU) : (_, v) => v
    ]
    const parts = names.map((name, i) => {
      const range = ranges[name]
      return !range ? null : kind === 'polar' && name === this.renderer.layout.names[0] ?
        turning(range, turn, wheel) : between(values[i], range, !i && both)
    })
    return combine(parts.filter(Boolean), flip)
  }

  contain(data) {
    // Keep what the edge belongs to inside of it. What it is filled with isn't made of the same pieces, so where the edge
    // goes almost straight outward, it can stick out.
    const {unrolled} = this.way
    for (let i = 0; i < data.length; i += 6) {
      const far = unrolled ? data[i + 1] : Math.hypot(data[i], data[i + 1])
      if (far > 1) {
        data[i] /= unrolled ? 1 : far
        data[i + 1] /= far
      }
    }
  }

  spread(seen) {
    // Fill in everything that was mapped. That is a lot, so only do it again if there is a need to.

    const {renderer, edge, way: {d, wheel, unrolled}} = this
    if (this.source !== renderer.fields || edge || this.bent) {
      this.fields.forEach(f => renderer.release(f.buffer))
      this.source = renderer.fields
      this.bent = Boolean(edge)
      // Until there are new colors, those of another kind of slice have no place in this one
      const fitting = renderer.fields.filter(({options: {lay, channel, unrolled: flat}}) => (
        channel === renderer.scene.cut.channel && lay.slices[channel] === d && flat === Boolean(unrolled)
      ))
      this.fields = fitting.map(field => this.weave(field, wheel))
    }
    this.fields.forEach(({x, y, far}) => {
      // The corners around a color wheel are empty
      seen[0].push(...wheel ? [far, 0] : x)
      seen[1].push(...wheel ? [0, far] : y)
    })
  }

  weave(field, wheel) {
    // Turn rows of colors into triangles

    const {places, color, options: {grid: [cols], lay: {turn}, wheel: round}} = field
    const count = places.length / 2
    const flat = new Float32Array(count * 6)
    const [x, y] = [[Infinity, -Infinity], [Infinity, -Infinity]]
    let far = 0
    for (let i = 0; i < count; i++) {
      let [u, v] = [places[i * 2], places[i * 2 + 1]]
      if (round) {
        const a = u / turn * TAU
        ;[u, v] = [v * Math.cos(a), v * Math.sin(a)]
      }
      if (this.edge) {
        const k = 1 / this.reach(wheel ? Math.atan2(v, u) : u / turn * TAU)
        ;[u, v] = [wheel ? u * k : u, v * k]
      }
      x[0] = Math.min(x[0], u)
      x[1] = Math.max(x[1], u)
      y[0] = Math.min(y[0], v)
      y[1] = Math.max(y[1], v)
      far = Math.max(far, Math.hypot(u, v))
      flat.set([u, v, 0, color[i * 3], color[i * 3 + 1], color[i * 3 + 2]], i * 6)
    }
    const across = cols + 1
    const rows = count / across - 1
    const data = new Float32Array(cols * rows * 36)
    let size = 0
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * across + c
        const corners = [i, i + 1, i + across + 1, i, i + across + 1, i + across]
        // Colors that could not be resolved leave a hole
        if (corners.every(k => Number.isFinite(flat[k * 6 + 3]))) {
          for (const k of corners) {
            data.set(flat.subarray(k * 6, k * 6 + 6), size)
            size += 6
          }
        }
      }
    }
    return {field, x, y, far, buffer: this.renderer.buffer('solid', data.subarray(0, size))}
  }

  enclose(outline, laid) {
    // An outline goes around all of a cut. If only half of it is shown, or if hue has an axis, it is open where the
    // rest of it would be, so add what is missing.

    const {along, both, unrolled} = this.way
    const missing = unrolled ? this.hueEnds(laid) : along && !both ? this.middle(outline) : []
    if (!missing.length) {
      return laid
    }
    const all = new Float32Array(laid.length + missing.length * 12)
    all.set(laid)
    missing.forEach(([[u, v], [p, q]], i) => all.set([u, v, 0, 0, 0, 0, p, q, 0, 0, 0, 0], laid.length + i * 12))
    return all
  }

  hueEnds(laid) {
    // Get the lines that are missing where hue starts and ends, and the one along the bottom if the middle is inside

    const {turn} = this.renderer.layout
    const found = []
    for (let i = 0; i < laid.length; i += 12) {
      const [u, v, p, q] = [laid[i], laid[i + 1], laid[i + 6], laid[i + 7]]
      if (u !== p && Math.min(u, p) <= 0 && Math.max(u, p) >= 0) {
        found.push(v + (q - v) * u / (u - p))
      }
    }
    found.sort((a, b) => a - b)
    // Two pieces can meet right where hue starts
    const spots = found.filter((v, i) => !i || v - found[i - 1] > 1e-4 * found[found.length - 1])
    const lines = []
    if (!this.way.tube && spots.length % 2) {
      spots.unshift(0)
      lines.push([[0, 0], [turn, 0]])
    }
    for (let i = 0; i + 1 < spots.length; i += 2) {
      lines.push(...[0, turn].map(u => [[u, spots[i]], [u, spots[i + 1]]]))
    }
    return lines
  }

  middle(outline) {
    // Get the line through the middle that is missing if only the colors on one side of it are shown

    const {along: [x, y]} = this.way
    let low = null
    let high = null
    for (let i = 0; i < outline.length; i += 12) {
      const a = outline[i] * x + outline[i + 1] * y
      const b = outline[i + 6] * x + outline[i + 7] * y
      // Black and white are often right in the middle, but not exactly
      if (a > 0 === b > 0 && Math.min(Math.abs(a), Math.abs(b)) > 1e-5) {
        continue
      }
      const t = Math.abs(a - b) < 1e-9 ? 0 : clamp(a / (a - b), 0, 1)
      const spot = this.flatten(this.renderer.fromScene(
        [0, 1, 2].map(d => outline[i + d] + (outline[i + 6 + d] - outline[i + d]) * t)
      ))
      low = !low || spot[1] < low[1] ? spot : low
      high = !high || spot[1] > high[1] ? spot : high
    }
    return low ? [[low, high]] : []
  }

  shine(seen) {
    // Prepare what is only in CIE diagrams

    const {renderer, renderer: {diagram: {locus, regions}}} = this
    return [locus, ...regions].map(shape => {
      const {rings, outline} = shape
      const data = []
      const put = ([u, v, ...light]) => data.push(u, v, 0, ...light)
      for (let r = 1; r < rings.length; r++) {
        const [a, b] = [rings[r - 1], rings[r]]
        b.forEach((p, i) => {
          const n = (i + 1) % b.length
          ;[a[i], p, b[n]].forEach(put)
          if (r > 1) {
            // The innermost ring is only a point
            ;[a[i], b[n], a[n]].forEach(put)
          }
        })
      }
      const line = outline.flatMap((p, i) => [...p, 0, 0, 0, 0, ...outline[(i + 1) % outline.length], 0, 0, 0, 0])
      for (const [u, v] of outline) {
        seen[0].push(u)
        seen[1].push(v)
      }
      const values = new Float32Array(data)
      return {
        shape,
        data: values,
        fill: renderer.buffer('light', values),
        outline: renderer.buffer('line', new Float32Array(line))
      }
    })
  }

  split(data) {
    // Straight lines are bent once hue has an axis of its own, the more so the closer to the middle they are. So split
    // triangles until it makes no difference. Those that share a side split it in the same way, as all that matters for
    // that is the side itself. Gray isn't always exactly in the middle, so that can also be inside of a triangle.

    const {scale, mid} = this.renderer.fit
    const [x, y] = [0, 1].map(d => -mid[d] * scale[d])
    const ratio = scale[0] / scale[1]
    const along = (a, b, t) => a.map((v, d) => v + (b[d] - v) * t)
    const far = ([u, v]) => Math.hypot(u - x, (v - y) * ratio)
    const more = []
    const divide = corners => {
      const bent = corners.map(([u, v], k) => {
        const [p, q] = corners[(k + 1) % 3]
        return bend(u - x, (v - y) * ratio, p - x, (q - y) * ratio)
      })
      // The one with the most hues has to be first, or others are split over and over without getting anywhere
      const k = bent.indexOf(Math.max(...bent))
      if (!bent[k]) {
        more.push(...corners.flat())
        return
      }
      const [a, b, c] = [0, 1, 2].map(n => corners[(k + n) % 3])
      // Halfway in between both directions
      const half = along(a, b, far(a) / (far(a) + far(b)))
      divide([a, half, c])
      divide([half, b, c])
    }
    // Almost all of them are left as they are
    const kept = new Float32Array(data.length)
    let size = 0
    for (let i = 0; i < data.length; i += 18) {
      const ax = data[i] - x
      const ay = (data[i + 1] - y) * ratio
      const bx = data[i + 6] - x
      const by = (data[i + 7] - y) * ratio
      const cx = data[i + 12] - x
      const cy = (data[i + 13] - y) * ratio
      if (!bend(ax, ay, bx, by) && !bend(bx, by, cx, cy) && !bend(cx, cy, ax, ay)) {
        for (let k = 0; k < 18; k++) {
          kept[size++] = data[i + k]
        }
        continue
      }
      const corners = [0, 6, 12].map(k => [...data.subarray(i + k, i + k + 6)])
      // How much each corner counts in the middle, all of them being on the same side if it is inside
      const weights = [bx * cy - by * cx, cx * ay - cy * ax, ax * by - ay * bx]
      if (corners.every(p => far(p) >= CLOSE) && (weights.every(w => w > 0) || weights.every(w => w < 0))) {
        const sum = weights[0] + weights[1] + weights[2]
        const middle = corners[0].map((_, d) => corners.reduce((v, p, k) => v + p[d] * weights[k] / sum, 0))
        corners.forEach((p, k) => divide([middle, p, corners[(k + 1) % 3]]))
      } else {
        divide(corners)
      }
    }
    if (size === data.length) {
      return data
    }
    const all = new Float32Array(size + more.length)
    all.set(kept.subarray(0, size))
    all.set(more, size)
    return all
  }

  unroll(given, corners, seen, jumps = true) {
    // Give hue an axis of its own. Hues don't end, but an axis does, so whatever crosses its end is drawn at both ends.

    const {renderer: {fit: {scale, mid}, layout: {turn}}} = this
    const data = corners === 3 ? this.split(given) : given
    const span = corners * 6
    const out = []
    const spots = Array.from({length: corners}, () => [0, 0, 0])
    const put = (i, u, v) => out.push(u, v, 0, data[i + 3], data[i + 4], data[i + 5])
    for (let i = 0; i < data.length; i += span) {
      const radii = spots.map((spot, k) => {
        for (let d = 0; d < 3; d++) {
          spot[d] = data[i + k * 6 + d] / scale[d] + mid[d]
        }
        return Math.sqrt(spot[0] * spot[0] + spot[1] * spot[1])
      })
      // What is in the middle has no hue, so it is wherever the others are
      const isMiddle = r => r * scale[0] < CLOSE
      const middle = radii.findIndex(isMiddle)
      if (corners === 3 && radii.filter(isMiddle).length > 1) {
        // All of it is in a single direction, and next to it is another one that gets everything down to the middle
        continue
      }
      const flat = spots.map(spot => this.flatten(spot))
      const first = middle === 0 ? 1 : 0
      const hue = flat[first][0]
      let low = Infinity
      let high = -Infinity
      flat.forEach((f, k) => {
        if (k === middle) {
          return
        }
        f[0] -= Math.round((f[0] - hue) / turn) * turn
        low = Math.min(low, f[0])
        high = Math.max(high, f[0])
      })
      if (!jumps && high - low > turn / 3) {
        // Going through the middle changes hue all at once, there is nothing in between
        continue
      }
      for (const shift of [0, ...low < 0 ? [turn] : [], ...high > turn ? [-turn] : []]) {
        if (corners === 3 && middle >= 0) {
          // A corner without a hue is an edge
          const [b, c] = [(middle + 1) % 3, (middle + 2) % 3]
          const [hb, hc] = [flat[b][0] + shift, flat[c][0] + shift]
          const v = flat[middle][1]
          const [m, p, q] = [middle, b, c].map(k => i + k * 6)
          put(m, hb, v)
          put(p, hb, flat[b][1])
          put(q, hc, flat[c][1])
          put(m, hb, v)
          put(q, hc, flat[c][1])
          put(m, hc, v)
        } else {
          flat.forEach((f, k) => put(i + k * 6, (k === middle ? hue : f[0]) + shift, f[1]))
        }
      }
      if (seen) {
        seen[0].push(0, turn)
        flat.forEach(f => seen[1].push(f[1]))
      }
    }
    return new Float32Array(out)
  }

  moved(data, stride, seen) {
    // Paths and marks are not cut, all of them are laid flat
    const out = new Float32Array(data)
    for (let i = 0; i < out.length; i += stride) {
      const [u, v] = this.flatten(this.renderer.fromScene([data[i], data[i + 1], data[i + 2]]))
      out.set([u, v, 0], i)
      seen[0].push(u)
      seen[1].push(v)
    }
    return out
  }

  measure([us, vs]) {
    const {along, both, wheel, unrolled, tube, chart} = this.way
    // Wavelengths are named around the outside
    const room = chart ? 0.08 : 0.04
    const bounds = list => list.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity])
    let x = bounds(us)
    let y = bounds(vs)
    if (wheel) {
      const r = us.reduce((max, u, i) => Math.max(max, Math.hypot(u, vs[i])), 0) || 1
      x = [-r, r]
      y = [-r, r]
    } else {
      const roomy = ([a, b]) => a > b ? [0, 1] : b - a < 1e-9 ? [a - 0.5, b + 0.5] : [a - (b - a) * room, b + (b - a) * room]
      x = roomy(x)
      y = roomy(y)
      if (along && !both) {
        x[0] = 0
      }
      if (unrolled) {
        x = [0, this.renderer.layout.turn]
        y[0] = tube ? y[0] : 0
      }
    }
    const old = this.extent
    this.extent = this.hold && old ?
      {x: [Math.min(x[0], old.x[0]), Math.max(x[1], old.x[1])], y: [Math.min(y[0], old.y[0]), Math.max(y[1], old.y[1])]} :
      {x, y}
  }

  // ---- Fitting it to a size ----

  get tied() {
    // Whether both axes have the same scale unless they are stretched, which wheels never are
    return this.way.equal && !this.way.wheel
  }

  get equal() {
    const {stretch, x, y} = this.renderer.scene.plane
    return this.way.equal && !(this.tied && stretch && (x || y))
  }

  look(width, height) {
    const {renderer, way: {wheel, chart}, extent, equal} = this
    const {plane} = renderer.scene
    // A wheel stays round for as long as its middle is the middle of what is shown
    const centered = plane.x && plane.y && plane.x[1] > 0 &&
      [plane.x[0], plane.y[0], -plane.y[1]].every(v => v === -plane.x[1])
    const whole = wheel && (centered || !plane.x && !plane.y)
    const reach = whole ? (plane.x || extent.x)[1] : 0
    const [left, bottom] = whole ? [56, 52] : [72, 60]
    let [top, right] = [76, whole ? 56 : 28]
    this.legend = this.arrangeLegend(width, left, top, right)
    if (this.legend?.place === 'above') {
      // Hues and wavelengths are named past the edge
      top += this.legend.box[3] + (whole || chart ? 22 : 8)
    } else if (this.legend?.place === 'side') {
      right = this.legend.box[2] + (whole ? 60 : 28)
    }
    const w = Math.max(20, width - left - right)
    const h = Math.max(20, height - top - bottom - renderer.foot)
    let x = plane.x || extent.x
    let y = plane.y || extent.y
    if (equal) {
      const unit = Math.max((x[1] - x[0]) / w, (y[1] - y[0]) / h)
      const around = ([a, b], size) => [(a + b - unit * size) / 2, (a + b + unit * size) / 2]
      x = around(x, w)
      y = around(y, h)
    }
    this.frame = {left, top, w, h, x, y, whole, reach}
    const [sx, sy] = [w / (x[1] - x[0]), h / (y[1] - y[0])]
    const place = ([u, v]) => [left + (u - x[0]) * sx, top + h - (v - y[0]) * sy]
    this.place = place

    const matrix = new Float32Array(16)
    const [ox, oy] = place([0, 0])
    matrix[0] = sx / width * 2
    matrix[5] = sy / height * 2
    matrix[12] = ox / width * 2 - 1
    matrix[13] = 1 - oy / height * 2
    matrix[15] = 1
    renderer.view = {
      width,
      height,
      matrix,
      eye: [0, 0, 1],
      project: p => [...place(this.flatten(renderer.fromScene(p))), 1]
    }
  }

  refit() {
    // Take on another range before it is drawn
    if (this.frame) {
      const {width, height} = this.renderer.view
      this.look(width, height)
    }
  }

  arrangeLegend(width, left, top, right) {
    // Decide where the names of gamuts and contours go, and how much room they take

    const {renderer, renderer: {scene: {legend: place}, diagram, keys}} = this
    const entries = [...(diagram?.regions || []).filter(r => r.style !== 'cloud'), ...keys]
    if (place === 'none' || !entries.length) {
      return null
    }
    const pen = renderer.under.getContext('2d')
    pen.font = `13px ${FONT}`
    const sizes = entries.map(r => pen.measureText(r.label).width)
    if (place !== 'above') {
      const wide = Math.max(...sizes) + 48
      const spots = entries.map((_, i) => [10, 6 + (i + 0.5) * 19])
      return {place, entries, spots, box: [width - wide - 12, top, wide, entries.length * 19 + 12]}
    }
    const room = width - left - right
    let [across, down] = [10, 13]
    const spots = sizes.map(size => {
      if (across > 10 && across + size + 38 > room) {
        across = 10
        down += 19
      }
      const spot = [across, down]
      across += size + 46
      return spot
    })
    return {place, entries, spots, box: [left, top - 4, room, down + 13]}
  }

  shows(px, py) {
    const {left, top, w, h, whole, reach} = this.frame
    if (whole) {
      return Math.hypot(...this.at(px, py)) <= reach
    }
    return px >= left && px <= left + w && py >= top && py <= top + h
  }

  canName(x, y, depth, spot, {middle}) {
    // Whether something can be named. What is at a mark is, as marks at the edge are drawn whole.
    return !middle || this.shows(x, y)
  }

  at(px, py) {
    // What is at a position on the screen
    const {left, top, w, h, x, y} = this.frame
    return [x[0] + (px - left) / w * (x[1] - x[0]), y[0] + (top + h - py) / h * (y[1] - y[0])]
  }

  // ---- Drawing ----

  prepare(width, height) {
    this.build()
    this.look(width, height)
  }

  drawShapes(tall, px) {
    const {renderer, frame: {left, top, w, h, x, whole, reach}} = this
    const {gl, scene} = renderer
    const height = tall / px
    const {text, back} = THEMES[scene.theme]
    const ink = [text, text, text, 1]
    const tint = s => s.tint ? [...s.tint, 1] : null
    const paint = (target, look) => renderer.paint(target, look)
    const within = extra => gl.scissor(
      Math.round((left - extra) * px), Math.round((height - top - h - extra) * px),
      Math.round((w + extra * 2) * px), Math.round((h + extra * 2) * px)
    )
    const {unrolled} = this.way
    const hues = extra => {
      // There are no hues past the end, only half of a line that is right on it
      const [a, b] = [0, renderer.layout.turn].map((u, i) => clamp(
        this.place([u, 0])[0] + (i ? extra : -extra), left - Math.min(extra, 1), left + w + Math.min(extra, 1)
      ))
      gl.scissor(
        Math.round(a * px), Math.round((height - top - h - 1) * px), Math.round((b - a) * px), Math.round((h + 2) * px)
      )
    }
    const shown = () => unrolled ? hues(0) : within(1)
    gl.disable(gl.DEPTH_TEST)
    gl.enable(gl.SCISSOR_TEST)
    shown()
    const close = whole && reach < this.extent.x[1]
    if (close) {
      this.confine(reach)
    }
    this.drawLights(paint, ink)
    for (const {field, buffer} of this.fields) {
      paint(buffer, {alpha: field.layer.opacity, tint: null})
    }
    for (const {solid: s, fill} of this.fills) {
      paint(fill, {alpha: s.layer.opacity, tint: tint(s)})
    }
    for (const {solid: s, outline} of this.fills) {
      if (unrolled) {
        hues(s.thick)
      }
      if (s.layer.style === 'wire') {
        paint(outline, {line: 2 * s.thick, round: 1, tint: tint(s) || ink})
      } else if (s.layer.style === 'solid' || s.layer.border) {
        paint(outline, {line: 1.5 * s.thick, round: 1, tint: ink})
      }
    }
    shown()
    // Paths are often on top of their very own colors, and would be lost if they were drawn in them. So use what stands out
    // from everything, and leave it to marks to show the colors.
    // Nothing stands out from every color, but gray is still seen next to white, where white itself would not be.
    const core = this.bright ? GRAY : text > back ? 1 : 0
    for (const {buffer, width: line, thick, casing, plain, tint: own} of this.paths) {
      const size = (plain ? 1.5 : clamp(line / 2, 1.5, 3)) * thick
      const color = own || [core, core, core]
      if (casing) {
        paint(buffer, {line: size + (plain ? 2 : 3), round: 1, tint: [...rim(color, scene.display), 1]})
      }
      paint(buffer, {line: size, round: 1, tint: [...color, 1]})
    }
    // Marks at the edge are drawn whole
    within(12)
    if (close) {
      this.confine(reach + 12 / w * (x[1] - x[0]))
    }
    paint(this.marks, {mode: gl.POINTS, bold: 1.4})
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.SCISSOR_TEST)
  }

  confine(radius) {
    // Leave out everything that is further from the middle of a wheel

    const {renderer, renderer: {gl}} = this
    const data = new Float32Array(BEARINGS / 4 * 18)
    for (let i = 0; i < BEARINGS / 4; i++) {
      for (const k of [0, 1]) {
        const a = (i + k) / BEARINGS * 4 * TAU
        data.set([Math.cos(a) * radius, Math.sin(a) * radius], i * 18 + 6 + k * 6)
      }
    }
    renderer.upload(this.disc, data)
    gl.enable(gl.STENCIL_TEST)
    gl.stencilFunc(gl.ALWAYS, 1, 0xff)
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE)
    gl.colorMask(false, false, false, false)
    renderer.paint(this.disc)
    gl.colorMask(true, true, true, true)
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP)
    gl.stencilFunc(gl.EQUAL, 1, 0xff)
  }

  get backing() {
    // How opaque the background of a CIE diagram is. Unless told otherwise, gamuts stand out from it.
    const {scene, diagram} = this.renderer
    return scene?.diagram.opacity ?? (diagram?.regions.some(r => r.style !== 'wire') ? 0.3 : 1)
  }

  get bright() {
    // Whether there is a CIE diagram with all of its colors behind everything
    const {scene, diagram} = this.renderer
    return Boolean(diagram) && scene.diagram.fill && this.backing === 1
  }

  drawLights(paint, ink) {
    // Draw what is only in CIE diagrams

    if (!this.lights.length) {
      return
    }
    const {gl, scene: {diagram, display, thickness}} = this.renderer
    const [locus, ...gamuts] = this.lights
    const filled = gamuts.filter(({shape}) => shape.style !== 'wire')
    if (diagram.fill) {
      gl.enable(gl.STENCIL_TEST)
      gl.stencilFunc(gl.ALWAYS, 1, 0xff)
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE)
      paint(locus.fill, {alpha: this.backing})
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP)
      for (const {fill, shape: {opacity: alpha}} of filled) {
        // Outside of what can be seen, there are no colors
        gl.stencilFunc(gl.EQUAL, 0, 0xff)
        paint(fill, {alpha, tint: [0.5, 0.5, 0.5, 1]})
        gl.stencilFunc(gl.EQUAL, 1, 0xff)
        paint(fill, {alpha})
      }
      gl.disable(gl.STENCIL_TEST)
    }
    if (diagram.border) {
      paint(locus.outline, {line: 1.5 * thickness, round: 1, tint: ink})
    }
    for (const {outline, shape: {style, color, thick, casing}} of gamuts) {
      if (style !== 'cloud') {
        const [r, g, b] = color || ink
        if (casing) {
          paint(outline, {line: 2.5 * thick + 2, round: 1, tint: [...rim([r, g, b], display), 1]})
        }
        paint(outline, {line: 2.5 * thick, round: 1, tint: [r, g, b, 1]})
      }
    }
  }

  drawText(px) {
    const {renderer} = this
    const {text, back} = THEMES[renderer.scene.theme]
    this.rings = []
    const below = renderer.pen(renderer.under, px)
    this.drawAxes(below)
    const pen = renderer.pen(renderer.over, px)
    // What the rings of a wheel stand for
    const front = renderer.scene.plane['axis-on-top'] ? pen : below
    front.save()
    front.font = `12px ${MONO}`
    front.textAlign = 'center'
    front.lineJoin = 'round'
    front.lineWidth = 3
    front.strokeStyle = gray(back)
    front.fillStyle = gray(text)
    for (const label of this.rings) {
      front.strokeText(...label)
      front.fillText(...label)
    }
    front.restore()
    if (this.way.chart) {
      this.drawNotes(pen)
    }
    this.drawLegend(pen)
    renderer.drawNames(pen)
  }

  drawNotes(pen) {
    // Name wavelengths and temperatures, leaving out those there is no room for

    const {renderer, renderer: {scene, diagram: {locus, notes}}, frame: {left, top, w, h}, place} = this
    const theme = THEMES[scene.theme]
    const taken = []
    pen.save()
    // Colors that have a name go first
    pen.font = `600 13px ${FONT}`
    for (const {text, size, set, at, middle} of renderer.names) {
      const [x, y] = renderer.view.project(set.data.slice(at, at + 3))
      const half = (pen.measureText(text).width + size) / 2
      taken.push([middle ? x : x + half, y, half])
    }
    pen.font = `12px ${MONO}`
    pen.textAlign = 'center'
    pen.lineJoin = 'round'
    pen.strokeStyle = gray(theme.back)
    const shown = ([x, y]) => x >= left && x <= left + w && y >= top && y <= top + h
    const write = (text, [x, y], [dx, dy], gap, dot, apart = 0) => {
      // Put it next to a point, in a direction
      const half = pen.measureText(text).width / 2
      const away = gap + Math.abs(dx) * half + Math.abs(dy) * 6
      const [cx, cy] = [x + dx * away, y + dy * away]
      const blocks = ([ox, oy, other]) => Math.abs(ox - cx) < other + half + 3 && Math.abs(oy - cy) < 13 ||
        Math.hypot(ox - cx, oy - cy) < apart
      const covers = ([ox, oy, other]) => Math.abs(ox - x) < other + 4 && Math.abs(oy - y) < 10
      if (!shown([x, y]) || taken.some(blocks) || (dot && taken.some(covers))) {
        return false
      }
      taken.push([cx, cy, half])
      if (dot) {
        pen.beginPath()
        pen.arc(x, y, 3, 0, TAU)
        pen.lineWidth = 2
        pen.stroke()
        pen.fillStyle = gray(theme.text)
        pen.fill()
      }
      pen.lineWidth = 3
      pen.strokeText(text, cx, cy)
      pen.fillStyle = gray(theme.text)
      pen.fillText(text, cx, cy)
      return true
    }
    const aim = (x, y) => {
      const length = Math.hypot(x, y) || 1
      return [x / length, y / length]
    }
    for (const {text, from, at} of notes) {
      const [a, b] = [place(from), place(at)]
      const [dx, dy] = aim(b[0] - a[0], b[1] - a[1])
      // There may still be room at the other end
      if (!write(text, b, [dx, dy], 4, false)) {
        write(text, a, [-dx, -dy], 4, false)
      }
    }
    if (scene.diagram.wavelengths) {
      const {waves} = locus
      const spots = waves.map(([, u, v]) => place([u, v]))
      const [mx, my] = place(locus.rings[0][0])
      const rank = wave => RANK.findIndex(n => wave % n === 0)
      const order = waves.map((_, i) => i).sort((a, b) => rank(waves[a][0]) - rank(waves[b][0]) || a - b)
      for (const i of order) {
        const [x, y] = spots[i]
        const [a, b] = [spots[Math.max(0, i - 3)], spots[Math.min(spots.length - 1, i + 3)]]
        let [nx, ny] = aim(b[1] - a[1], a[0] - b[0])
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1.5) {
          // The ends hardly move, so there is no telling which way they go
          [nx, ny] = aim(x - mx, y - my)
        } else if (nx * (x - mx) + ny * (y - my) < 0) {
          [nx, ny] = [-nx, -ny]
        }
        write(String(waves[i][0]), spots[i], [nx, ny], 7, true, APART[rank(waves[i][0])])
      }
    }
    pen.restore()
  }

  leastCrowded(width, height) {
    // Get the corner of the plot that has the least in it

    const {renderer: {diagram}, frame: {left, top, w, h, whole}} = this
    // There is room next to a wheel, and hues are named close to it
    const inset = whole ? -44 : 8
    const [right, bottom] = [left + w - width - inset, top + h - height - 8]
    const corners = [[right, top + 8], [right, bottom], [left + inset, top + 8], [left + inset, bottom]]
    const outlines = diagram ? [diagram.locus, ...diagram.regions].map(r => r.outline) : []
    const crowd = ([x, y]) => {
      let count = 0
      if (!diagram) {
        const [[u, v], [u2, v2]] = [this.at(x, y + height), this.at(x + width, y)]
        for (const data of this.spots) {
          for (let i = 0; i < data.length; i += 6) {
            count += data[i] > u && data[i] < u2 && data[i + 1] > v && data[i + 1] < v2 ? 1 : 0
          }
        }
        return count
      }
      for (let i = 0; i <= 8; i++) {
        for (let k = 0; k <= 8; k++) {
          const spot = this.at(x + width * i / 8, y + height * k / 8)
          count += outlines.some(o => inside(o, ...spot)) ? 1 : 0
        }
      }
      return count
    }
    return corners.map(c => [crowd(c), c]).reduce((a, b) => b[0] < a[0] ? b : a)[1]
  }

  drawLegend(pen) {
    // Name gamuts and contours

    if (!this.legend) {
      return
    }
    const {renderer, renderer: {scene}, legend: {place, entries, spots, box}} = this
    const theme = THEMES[scene.theme]
    const within = place === 'inside'
    const [,, width, height] = box
    const [x, y] = within ? this.leastCrowded(width, height) : box
    const {fill, grid, line} = renderer.board(1)
    pen.save()
    pen.font = `13px ${FONT}`
    pen.textAlign = 'left'
    if (fill) {
      // Colors look the same as they do in the plot
      pen.fillStyle = fill
      pen.fillRect(x, y, width, height)
      if (within) {
        pen.strokeStyle = grid
        pen.lineWidth = line
        pen.strokeRect(x, y, width, height)
      }
    } else if (within) {
      pen.globalAlpha = 0.8
      pen.fillStyle = gray(theme.back)
      pen.fillRect(x, y, width, height)
      pen.globalAlpha = 1
    }
    entries.forEach(({label, color, casing}, i) => {
      const [u, v] = spots[i]
      const own = color || [theme.text, theme.text, theme.text]
      if (casing) {
        pen.fillStyle = css(rim(own, scene.display), scene.display)
        pen.fillRect(x + u - 1, y + v - 2.5, 22, 5)
      }
      pen.fillStyle = css(own, scene.display)
      pen.fillRect(x + u, y + v - 1.5, 20, 3)
      pen.fillStyle = gray(theme.text)
      pen.fillText(label, x + u + 28, y + v)
    })
    pen.restore()
  }

  drawAxes(pen) {
    const {renderer, way, frame: {left, top, w, h, x, y, whole, reach: radius}, place} = this
    const {scene, layout: {turn}} = renderer
    const theme = THEMES[scene.theme]
    const write = (text, [px, py], align = 'center', strong = false) => {
      pen.font = strong ? `700 15px ${MONO}` : `12px ${MONO}`
      pen.fillStyle = gray(strong ? theme.text : theme.muted)
      pen.textAlign = align
      pen.fillText(text, px, py)
    }
    const ticks = ([lo, hi], length, room) => {
      const step = niceStep(hi - lo, Math.max(2, length / room))
      const list = []
      for (let n = Math.ceil(lo / step - 1e-6); n * step <= hi + step * 1e-6; n++) {
        list.push(Number((n * step).toPrecision(12)))
      }
      return list
    }

    // The value that everything here shares
    const {channel} = scene.cut
    const value = way.chart ? this.level() : this.held()
    // Only enough digits to read, unless it is a simple part of a turn
    const short = Number(value.toPrecision(4))
    const level = way.d < 0 ? angle(angle(value, turn).includes('π') ? value : short, turn) : tidy(short)
    // Colors of a space with four channels have two of them in common, unless one is what the others leave
    const {flat, all, rest, fixed} = renderer.layout
    const also = flat === 'free' ? `, ${all[rest]} = ${tidy(Number(fixed.toPrecision(4)))}` : ''
    const about = way.chart ? renderer.diagram.name : `${channel} = ${level}${also}`
    write(about, [24, scene.title ? 58 : 34], 'left')

    pen.save()
    const {fill, grid, alpha, line} = renderer.board(0.25)
    if (fill) {
      pen.fillStyle = fill
      pen.beginPath()
      if (whole) {
        const [ox, oy] = place([0, 0])
        pen.arc(ox, oy, place([radius, 0])[0] - ox, 0, TAU)
      } else {
        pen.rect(left, top, w, h)
      }
      pen.fill()
    }
    pen.strokeStyle = grid
    pen.globalAlpha = alpha
    pen.lineWidth = line
    pen.beginPath()
    if (!whole) {
      pen.rect(left, top, w, h)
      pen.clip()
      pen.beginPath()
    }
    if (way.wheel) {
      const [ox, oy] = place([0, 0])
      const unit = place([1, 0])[0] - ox
      const reach = whole ? radius : Math.max(...[...x, ...y].map(Math.abs)) * Math.SQRT2
      const rings = this.edge ? [] : ticks([0, reach], reach * unit, 60).filter(v => v > 0 && v < reach * 0.95)
      // Halfway between two lines at the lower right, like they are in 3D
      const diagonal = Math.SQRT1_2 * unit
      this.rings = whole ? rings.map(r => [tidy(r), ox + r * diagonal, oy + r * diagonal]) : []
      for (const r of [...rings, reach]) {
        pen.moveTo(ox + r * unit, oy)
        pen.arc(ox, oy, r * unit, 0, TAU)
      }
      for (let k = 0; k < 12; k++) {
        const [a, b] = place([Math.cos(k / 12 * TAU) * reach, Math.sin(k / 12 * TAU) * reach])
        pen.moveTo(ox, oy)
        pen.lineTo(a, b)
      }
      pen.stroke()
      pen.restore()
      if (whole) {
        const size = reach * unit
        for (let k = 0; k < 12; k++) {
          const a = k / 12 * TAU
          write(angle(k / 12 * turn, turn), [ox + Math.cos(a) * (size + 24), oy - Math.sin(a) * (size + 16)])
        }
      }
      // The names of what goes around, and what goes outward
      write(way.names.join(', '), [left + w, top + h + (whole ? 36 : 40)], 'right', true)
      if (whole) {
        return
      }
    }
    let across = ticks(x, w, 80)
    const up = ticks(y, h, 60)
    const step = way.unrolled && angleStep((x[1] - x[0]) / Math.max(2, w / 55), turn)
    if (step) {
      across = Array.from(
        {length: Math.floor(x[1] / step + 1e-6) - Math.ceil(x[0] / step - 1e-6) + 1},
        (_, n) => (Math.ceil(x[0] / step - 1e-6) + n) * step
      )
    }
    if (!way.wheel) {
      across.forEach(t => {
        const [px] = place([t, 0])
        pen.moveTo(px, top)
        pen.lineTo(px, top + h)
      })
      up.forEach(t => {
        const [, py] = place([0, t])
        pen.moveTo(left, py)
        pen.lineTo(left + w, py)
      })
      pen.stroke()
      pen.restore()
    }
    pen.strokeStyle = gray(theme.muted)
    pen.lineWidth = 1
    if (!fill) {
      pen.strokeRect(left, top, w, h)
    }
    // Both sides of the middle are equally colorful
    const label = t => tidy(way.along && renderer.layout.kind === 'polar' ? Math.abs(t) : t)
    across.forEach(t => write(way.unrolled ? angle(t, turn) : label(t), [place([t, 0])[0], top + h + 16]))
    up.forEach(t => write(tidy(t), [left - 9, place([0, t])[1]], 'right'))
    if (!way.wheel) {
      write(way.names[0], [left + w / 2, top + h + 40], 'center', true)
      write(way.names[1], [18, top + h / 2], 'center', true)
    }
  }

  // ---- Picking ----

  lookUp(x, y) {
    // Get the light that is at a place in a CIE diagram
    const {data} = this.lights[0]
    for (let i = 0; i < data.length; i += 18) {
      // There can be a lot of them, so quickly skip those that are nowhere near
      if ((data[i] < x && data[i + 6] < x && data[i + 12] < x) || (data[i] > x && data[i + 6] > x && data[i + 12] > x)) {
        continue
      }
      const [ax, ay, bx, by, cx, cy] = [0, 1, 6, 7, 12, 13].map(k => data[i + k])
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
      const s = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / area
      const t = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / area
      if (s >= 0 && t >= 0 && s + t <= 1) {
        return AXES.map(d => data[i + 3 + d] * (1 - s - t) + data[i + 9 + d] * s + data[i + 15 + d] * t)
      }
    }
    return null
  }

  pick(px, py) {
    // Find the color that is on top

    if (!this.shows(px, py)) {
      return null
    }
    const [x, y] = this.at(px, py)
    if (this.way.chart) {
      const light = this.lookUp(x, y)
      if (!light) {
        return null
      }
      const most = Math.max(...light)
      const rgb = light.map(v => Math.max(0, v / most)).map(v => v < 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)
      return {light, color: css(rgb, this.renderer.scene.display)}
    }
    for (const {solid, data} of [...this.fills].reverse()) {
      for (let i = 0; i < data.length; i += 18) {
        const [ax, ay, bx, by, cx, cy] = [0, 1, 6, 7, 12, 13].map(k => data[i + k])
        const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
        const s = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / area
        const t = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / area
        if (s >= 0 && t >= 0 && s + t <= 1) {
          const weights = [1 - s - t, s, t]
          const rgb = solid.tint ||
            AXES.map(d => clamp(weights.reduce((sum, v, k) => sum + data[i + k * 6 + 3 + d] * v, 0), 0, 1))
          return {point: this.unflatten([x, y]), color: css(rgb, this.renderer.scene.display)}
        }
      }
    }
    for (const {field} of [...this.fields].reverse()) {
      const rgb = this.mappedAt(field, x, y)
      if (rgb) {
        return {point: this.unflatten([x, y]), color: css(rgb, this.renderer.scene.display)}
      }
    }
    return null
  }

  mappedAt({color, options: {grid: [cols], lay: {turn}, wheel, x: [x0, x1], y: [y0, y1]}}, x, y) {
    // Find what the color at a position is mapped to
    let [u, v] = [x, y]
    if (wheel) {
      const a = Math.atan2(y, x)
      ;[u, v] = [(a < 0 ? a + TAU : a) / TAU * turn, Math.hypot(x, y) * (this.edge ? this.reach(a) : 1)]
    } else if (this.edge) {
      v *= this.reach(x / turn * TAU)
    }
    const rows = color.length / 3 / (cols + 1) - 1
    const [c, r] = [Math.round((u - x0) / (x1 - x0) * cols), Math.round((v - y0) / (y1 - y0) * rows)]
    if (!(c >= 0 && c <= cols && r >= 0 && r <= rows)) {
      return null
    }
    const i = (r * (cols + 1) + c) * 3
    return Number.isFinite(color[i]) ? [...color.subarray(i, i + 3)] : null
  }
}
