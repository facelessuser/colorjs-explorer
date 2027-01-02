// Draws what is in 3D: solids, everything in and around them, and the grid and walls behind them

import {AXES, MONO, TAU, THEMES, angle, blend, clamp, css, dot, gray, tidy} from '/common.js'
import {beyond, center, crossing, seam, segments, slice, strike, turned, weave} from '/geometry.js'

// How much room the title takes at the top
const TITLE = 56
// How much room there is between what can be plotted and the grid and walls around it
const PADDING = 0.08
// How long it takes what rings stand for to fade from one place to the next, in milliseconds
const FADE = 200

// Whether a gamut is filled in where it is cut
export const faced = ({type, style, face}) =>
  ['slice', 'volume', 'area'].includes(type) || style === 'solid' || (style === 'wire' && face)

// Whether it is all that is between two cuts, instead of only where it is cut
const isVolume = s => s.at && 'range' in s.at

// Whether a plane keeps only the side that others remove, so that nothing but the plane itself would be left
const opposed = (plane, {clip, both}) => !both && clip.some(p => turned(p).every((v, i) => Math.abs(v - plane[i]) < 1e-6))

// The wall of a tube has no corners or edges to tell that it is round
const walled = ({plane}) => Boolean(plane[4])

// How to draw only what faces toward the camera, or away from it, if that is a part of it, or nothing if it is not
const faces = ({plane}, eye, front) =>
  walled({plane}) ? {toward: front ? 1 : -1} : beyond(plane, eye) > 0 === front ? {} : null

// Go from one direction toward another one that is at a right angle to it
const lean = (a, b, by) => a.map((v, d) => v * Math.cos(by) + b[d] * Math.sin(by))

function rings(cut) {
  // All that tubes divide a scene into, from the middle to the outside, and whether the cut leaves it
  const edges = cut.clip.map(c => c[4] > 0 ? c : turned(c)).sort((a, b) => a[3] - b[3])
  return [...edges, null].map((edge, i) => {
    const inner = edges[i - 1]
    const clip = [...inner ? [turned(inner)] : [], ...edge ? [edge] : []]
    // Somewhere in it, which is all that matters for the cut
    const far = ((inner?.[3] ?? 0) + (edge?.[3] ?? inner[3] + 2)) / 2
    const gone = ([, , , nd, side]) => far * side > nd
    return {clip, both: false, kept: !(cut.both ? cut.clip.every(gone) : cut.clip.some(gone))}
  })
}

export function aim({azimuth, elevation, roll}) {
  // Which way is toward the camera, and what is to the right and up for it
  const [yaw, pitch, tilt] = [azimuth, elevation, roll].map(v => v * Math.PI / 180)
  const back = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)]
  const right = [-Math.sin(yaw), Math.cos(yaw), 0]
  const up = [-Math.sin(pitch) * Math.cos(yaw), -Math.sin(pitch) * Math.sin(yaw), Math.cos(pitch)]
  return [back, lean(right, up, tilt), lean(up, right, -tilt)]
}

export function swing([back, right, up], x, y) {
  // Go around by degrees toward what is to the right and up for the camera, wherever that is
  const far = Math.hypot(x, y)
  if (!far) {
    return [back, right, up]
  }
  // All at once, so that going back the same way ends where it started
  const [a, b] = [x / far, y / far]
  const way = right.map((v, d) => v * a + up[d] * b)
  const by = far * Math.PI / 180
  const change = lean(way, back, -by).map((v, d) => v - way[d])
  return [lean(back, way, by), right.map((v, d) => v + change[d] * a), up.map((v, d) => v + change[d] * b)]
}

export function angles([back, right]) {
  // The other way around
  const degrees = v => v * 180 / Math.PI
  const elevation = degrees(Math.asin(clamp(back[2], -1, 1)))
  const azimuth = degrees(Math.atan2(back[1], back[0]))
  const [, level, up] = aim({azimuth, elevation, roll: 0})
  return {azimuth, elevation, roll: degrees(Math.atan2(dot(right, up), dot(right, level)))}
}

export class Spatial {
  constructor(renderer) {
    this.renderer = renderer
    this.padding = PADDING
    this.marks = renderer.buffer('mark')
    // Everything else that was created for a scene
    this.buffers = []
    this.elements = new Map()
    this.built = false
    // The planes that the scene is cut at, if it is
    this.cut = {clip: [], both: false}
    // The same for slices and volumes, which are usually left alone
    this.also = {clip: [], both: false}
    // How visible what the rings stand for is in every place that it is in, as it fades from one to the next
    this.places = new Map()
    this.faded = 0
  }

  reset() {
    this.built = false
    // Something new is there right away
    this.places.clear()
  }

  get fading() {
    return this.places.size > 1
  }

  fade(place) {
    // Get closer to only having what the rings stand for in one place
    const {places} = this
    const now = performance.now()
    // It was not on its way before this, no matter how long ago that was
    const step = this.fading ? (now - this.faded) / FADE : 0
    this.faded = now
    if (!places.size) {
      places.set(place, 1)
    }
    if (!places.has(place)) {
      places.set(place, 0)
    }
    for (const [k, v] of [...places]) {
      const level = clamp(v + (k === place ? step : -step), 0, 1)
      if (level || k === place) {
        places.set(k, level)
      } else {
        places.delete(k)
      }
    }
  }

  // ---- Preparing ----

  buffer(...args) {
    const buffer = this.renderer.buffer(...args)
    this.buffers.push(buffer)
    return buffer
  }

  build() {
    // Create everything that is drawn

    const {renderer, renderer: {solids, slices, lines, markSets}} = this
    if (!this.built) {
      this.built = true
      this.buffers.forEach(b => renderer.release(b))
      this.buffers = []
      for (const {topology} of [...solids, ...slices.filter(isVolume)]) {
        if (!this.elements.has(topology)) {
          this.elements.set(topology, renderer.elements(topology.faces))
        }
      }
      for (const s of [...solids, ...slices]) {
        // With a range, they are cut twice
        s.sides = [0, 1].map(() => ({cap: this.buffer('solid'), contour: this.buffer('line')}))
        s.seam = this.buffer('line')
      }
      for (const s of slices) {
        // Where the cut of the scene goes through them, and where that meets their own
        s.outer = {sides: [0, 1].map(() => ({cap: this.buffer('solid'), contour: this.buffer('line')})), shown: []}
        s.outer.seam = this.buffer('line')
        s.meets = [0, 1, 2, 3].map(() => ({line: this.buffer('line'), clip: null}))
      }
      for (const s of solids) {
        const {was, topology} = s
        const wire = (p, c) => s.layer.style === 'wire' ? segments(topology.wire, p, c) : new Float32Array(0)
        s.mesh = this.buffer('solid', weave(s.position, s.color), was && weave(was.position, was.color))
        s.wire = this.buffer('line', wire(s.position, s.color), was && wire(was.position, was.color))
      }
      for (const s of slices) {
        s.mesh = isVolume(s) ? this.buffer('solid', weave(s.position, s.color)) : null
      }
      lines.forEach(l => { l.buffer = this.buffer('line', l.data, l.was) })
      const join = get => new Float32Array(markSets.flatMap(m => [...get(m)]))
      renderer.upload(this.marks, join(m => m.data), markSets.some(m => m.was) ? join(m => m.was || m.data) : null)
    }
    for (const s of slices) {
      // Slices can be moved, without having to get everything again
      if (s.opened !== s.at) {
        s.opened = s.at
        this.carve(s, isVolume(s) ? renderer.opening(s.at) : {clip: [renderer.plane(s.at)], both: false})
        const [{plane, capData}] = s.sides
        s.center = center(plane && capData)
      }
    }
  }

  settle() {
    // Put everything where it belongs
    [...this.buffers, this.marks].forEach(b => this.renderer.still(b))
  }

  open(solid, cut, side) {
    // Close a solid where it has been cut, and outline it
    const {cap, outline} = slice(solid, cut, faced(solid.layer))
    if (cap) {
      side.capData = cap
      this.renderer.upload(side.cap, cap)
    }
    this.renderer.upload(side.contour, outline)
  }

  carve(solid, {clip, both}, s = solid) {
    // Close something at every plane that it is cut at
    Object.assign(s, {clip, both})
    s.sides.forEach((side, i) => {
      const [plane, other] = [clip[i], clip[1 - i]]
      // Each side ends where it meets the other. If more is left than what is between them, it is on the outside of it.
      side.clip = other ? [both ? turned(other) : other] : []
      side.plane = plane
      const key = plane?.join()
      // Usually, only one of them is moved
      if (plane && side.key !== key) {
        this.open(solid, plane, side)
      }
      side.key = key
    })
    const [first] = s.sides
    s.shown = s.sides.filter(side => side.plane)
    // Only those through hue meet
    const meets = clip.length > 1 && first.capData && Math.abs(clip[0][0] * clip[1][1] - clip[0][1] * clip[1][0]) > 1e-9
    this.renderer.upload(s.seam, meets ? seam(first.capData, clip[1]) : new Float32Array(0))
  }

  join(s) {
    // Cut a slice or volume the same way as the rest of the scene
    const {also} = this
    const key = JSON.stringify([also, s.clip, s.both])
    if (s.joined === key) {
      return
    }
    s.joined = key
    this.carve(s, isVolume(s) ? also : {clip: [], both: false}, s.outer)
    s.outer.shown = s.outer.shown.filter(({plane}) => !opposed(plane, s))
    s.shown = s.sides.filter(({plane}) => plane && !(isVolume(s) && opposed(plane, also)))
    s.meets.forEach((meet, i) => {
      const [side, plane, other] = [s.sides[i >> 1], also.clip[i % 2], also.clip[1 - i % 2]]
      const there = side.plane && plane && s.shown.includes(side)
      this.renderer.upload(meet.line, there ? crossing(side.capData, plane) : new Float32Array(0))
      meet.look = {
        clip: side.clip,
        also: {clip: other ? [also.both ? turned(other) : other] : [], both: false}
      }
    })
  }

  prepare(width, height) {
    this.build()
    this.cut = this.renderer.opening()
    this.also = this.renderer.scene.cut.all ? this.cut : {clip: [], both: false}
    this.renderer.slices.forEach(s => this.join(s))
    this.look(width, height)
  }

  refit() {
    // Take on another camera before it is drawn
    if (this.renderer.view) {
      const {width, height} = this.renderer.view
      this.look(width, height)
    }
  }

  // ---- Camera ----

  look(width, height) {
    const {renderer} = this
    const {camera, projection} = renderer.scene
    const {distance} = camera
    const flat = projection === 'orthographic'
    const [back, right, up] = aim(camera)
    const {to, was} = renderer.target
    const target = (was ? blend(was, to, renderer.morph) : to).map((v, d) => v + (camera.offset[d] ?? 0))
    const eye = back.map((v, d) => v * distance + target[d])
    // Fit the scene to the narrowest side
    const tall = height - renderer.foot
    const sy = 3.4 * Math.min(1, width / tall) * tall / height
    const sx = sy * height / width
    const [near, far] = [0.1, 100]
    const rows = [[...right.map(v => v * sx), 0], [...up.map(v => v * sy), 0]]
    if (flat) {
      // Depth is relative to the middle of the scene
      rows.push([...back.map(v => -v / 10 * distance), 0], [0, 0, 0, distance])
    } else {
      const k = (far + near) / (far - near)
      rows.push([...back.map(v => -v * k), distance * k - 2 * far * near / (far - near)], [...back.map(v => -v), distance])
    }
    rows.forEach(r => { r[3] -= dot(r, target) })
    let lift = 0
    const raise = by => {
      lift += by
      rows[1] = rows[1].map((v, i) => v + by * rows[3][i])
    }
    // Move it up to the middle of what is left of the height
    raise(renderer.foot / height)
    const project = p => {
      const w = dot(rows[3], p) + rows[3][3]
      return [((dot(rows[0], p) + rows[0][3]) / w + 1) / 2 * width, (1 - (dot(rows[1], p) + rows[1][3]) / w) / 2 * height, w]
    }
    const ray = (x, y) => {
      const nx = (x / width * 2 - 1) / sx
      const ny = (1 - y / height * 2 - lift) / sy
      return flat ?
        [eye.map((v, d) => v + (right[d] * nx + up[d] * ny) * distance), back.map(v => -v)] :
        [eye, right.map((v, d) => v * nx + up[d] * ny - back[d])]
    }
    // How far to go to move what the camera looks at by pixels
    const across = (dx, dy) => right.map((v, d) => 2 * distance * (v * dx / width / sx - up[d] * dy / height / sy))
    renderer.view = {width, height, back, right, across, eye: flat ? back.map(v => v * 1000) : eye, project, ray}
    if (renderer.scene.title && camera.elevation < 0) {
      // The grid is on top, so keep what is written around it out of the title, unless it takes more than a bit
      const highest = Math.min(...this.signs().map(({point}) => project(point))
        .filter(([, , w]) => w > 0.1)
        .map(([, y]) => y))
      raise(-clamp(TITLE - highest, 0, TITLE * 1.5) / height * 2)
    }
    const matrix = new Float32Array(16)
    rows.forEach((r, i) => r.forEach((v, j) => { matrix[j * 4 + i] = v }))
    renderer.view.matrix = matrix
  }

  // ---- Axes ----

  ticks(d) {
    // The whole steps that are between the ends of the plot
    const {ends, steps: {[d]: step}} = this.renderer.fit
    const first = Math.ceil(ends[d][0] / step - 1e-6)
    const count = Math.floor(ends[d][1] / step + 1e-6) - first + 1
    return Array.from({length: count}, (_, n) => Number(((first + n) * step).toPrecision(6)))
  }

  ground() {
    // The grid is always behind everything, which is above it when seen from below
    const [bottom, top] = this.edges()[2]
    return this.renderer.scene.camera.elevation < 0 ? top : bottom
  }

  edges() {
    // Where the grid and the walls end along every axis, which is a bit further out than the colors
    return this.renderer.fit.ends.map(
      ([lo, hi], d) => [this.renderer.along(lo, d) - PADDING, this.renderer.along(hi, d) + PADDING]
    )
  }

  drawGrid(pen) {
    const {fit, scene: {walls}, view: {project, back}} = this.renderer
    const along = (v, d) => this.renderer.along(v, d)
    const z = this.ground()
    const NEAR = 0.1
    const trace = (points, joined = false) => {
      // Leave out what is behind the camera
      let last = null
      let drawing = joined
      for (const p of points) {
        const [x, y, w] = project(p)
        if (last && (w > NEAR) !== (last.w > NEAR)) {
          const t = (NEAR - last.w) / (w - last.w)
          const [cx, cy] = project(blend(last.p, p, t))
          pen[drawing ? 'lineTo' : 'moveTo'](cx, cy)
          drawing = joined || w > NEAR
        }
        if (w > NEAR) {
          pen[drawing ? 'lineTo' : 'moveTo'](x, y)
          drawing = true
        }
        last = {p, w}
      }
    }
    const sides = this.edges()
    // Walls go from the grid to the other end
    const ends = sides[2]
    const levels = this.ticks(2).map(t => along(t, 2))
    const lines = []
    const outlines = []
    if (fit.kind === 'polar') {
      const [, reach] = sides[0]
      const at = (a, r, h = z) => [r * Math.cos(a), r * Math.sin(a), h]
      const arc = (r, from, to, h = z) => Array.from({length: 121}, (_, k) => at(from + (to - from) * k / 120, r, h))
      const ring = r => arc(r, 0, TAU)
      lines.push(...this.ticks(0).filter(v => v > 0)
        .map(t => ring(along(t, 0))))
      lines.push(...Array.from({length: 12}, (_, k) => [at(0, 0), at(k / 12 * TAU, reach)]))
      outlines.push(ring(reach))
      if (walls) {
        // Half of a cylinder, on the side that is away from the camera
        const from = Math.atan2(back[1], back[0]) + TAU / 4
        const to = from + TAU / 2
        outlines.push([...arc(reach, from, to, ends[0]), ...arc(reach, to, from, ends[1]), at(from, reach, ends[0])])
        lines.push(...levels.map(h => arc(reach, from, to, h)))
        lines.push(...[from, to].map(a => ends.map(h => at(a, reach, h))))
        for (let k = Math.ceil(from / TAU * 12); k <= to / TAU * 12; k++) {
          lines.push(ends.map(h => at(k / 12 * TAU, reach, h)))
        }
      }
    } else {
      const [[x0, x1], [y0, y1]] = sides
      lines.push(...this.ticks(0).map(t => [[along(t, 0), y0, z], [along(t, 0), y1, z]]))
      lines.push(...this.ticks(1).map(t => [[x0, along(t, 1), z], [x1, along(t, 1), z]]))
      outlines.push([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], [x0, y0, z]])
      for (const d of walls ? [0, 1] : []) {
        // The two sides that are away from the camera
        const far = sides[d][back[d] > 0 ? 0 : 1]
        const at = (v, h) => d ? [v, far, h] : [far, v, h]
        const [a, b] = sides[1 - d]
        outlines.push([at(a, ends[0]), at(b, ends[0]), at(b, ends[1]), at(a, ends[1]), at(a, ends[0])])
        lines.push(...levels.map(h => [at(a, h), at(b, h)]))
        lines.push(...this.ticks(1 - d).map(t => ends.map(h => at(along(t, 1 - d), h))))
      }
    }
    const {fill, grid, alpha, line} = this.renderer.board(0.35, 2)
    pen.save()
    if (fill) {
      pen.fillStyle = fill
      for (const o of outlines) {
        pen.beginPath()
        trace(o, true)
        pen.fill()
      }
    }
    pen.strokeStyle = grid
    pen.globalAlpha = alpha
    pen.lineWidth = line
    pen.beginPath()
    lines.forEach(l => trace(l))
    pen.stroke()
    pen.restore()
  }

  place() {
    // Which two hues what the rings stand for is between, at the front right
    const {back} = this.renderer.view
    return (Math.floor((Math.atan2(back[1], back[0]) + 0.75) / (TAU / 12)) + 12) % 12
  }

  signs() {
    // Everything that is written around the grid, and where

    const {fit, layout: {names, turn}, view: {back}} = this.renderer
    const along = (v, d) => this.renderer.along(v, d)
    const z = this.ground()
    const list = []
    const write = (text, point, strong = false, level = 1) => list.push({text, point, strong, level})
    if (fit.kind === 'polar') {
      const [, reach] = this.edges()[0]
      const ring = (a, r) => [Math.cos(a) * r, Math.sin(a) * r, z]
      for (let k = 0; k < 12; k++) {
        write(angle(k / 12 * turn, turn), ring(k / 12 * TAU, reach * 1.1))
      }
      // Name the channels on the side that faces the camera
      const a = Math.atan2(back[1], back[0])
      write(names[0], ring(a, reach * 1.27), true)
      // Halfway between two lines, so that the name is never in line with the number of a hue
      for (const [place, level] of this.fading ? this.places : [[this.place(), 1]]) {
        const between = (place + 0.5) * TAU / 12
        this.ticks(0).filter(v => v > 0)
          .forEach(t => write(tidy(t), ring(between, along(t, 0)), false, level))
        write(names[1], ring(between, reach * 1.13), true, level)
      }
    } else {
      const [x, y] = this.edges()
      const near = [x, y].map((side, d) => side[back[d] > 0 ? 1 : 0])
      const out = near.map(Math.sign)
      this.ticks(0).forEach(t => write(tidy(t), [along(t, 0), near[1] + out[1] * 0.12, z]))
      this.ticks(1).forEach(t => write(tidy(t), [near[0] + out[0] * 0.12, along(t, 1), z]))
      write(names[0], [(x[0] + x[1]) / 2, near[1] + out[1] * 0.32, z], true)
      write(names[1], [near[0] + out[0] * 0.32, (y[0] + y[1]) / 2, z], true)
    }
    return list
  }

  drawAxes(pen) {
    const {fit, layout: {names}, scene: {theme: name, walls}, view: {project, back, right}} = this.renderer
    const along = (v, d) => this.renderer.along(v, d)
    const theme = THEMES[name]
    const z = this.ground()
    this.drawGrid(pen)
    pen.textAlign = 'center'
    const taken = []
    if (fit.kind === 'polar') {
      this.fade(this.place())
    }
    for (const {text, point, strong, level} of this.signs()) {
      const [x, y, w] = project(point)
      if (w > 0.1) {
        pen.font = strong ? `700 15px ${MONO}` : `12px ${MONO}`
        pen.fillStyle = gray(strong ? theme.text : theme.muted)
        pen.globalAlpha = level
        pen.fillText(text, x, y)
        pen.globalAlpha = 1
        const half = pen.measureText(text).width / 2
        taken.push([x - half, x + half, y])
      }
    }

    let corner = null
    if (fit.kind === 'polar') {
      const [, reach] = this.edges()[0]
      // One end of the wall, whichever is on the left
      const a = Math.atan2(back[1], back[0])
      const side = [-Math.sin(a), Math.cos(a)]
      const way = side[0] * right[0] + side[1] * right[1] < 0 ? 1 : -1
      corner = side.map(v => v * way * reach * (walls ? 1 : 1.2))
    } else {
      const [x, y] = this.edges()
      // The corner that is furthest left, where it can't cover the solid
      corner = x.flatMap(a => y.map(b => [a, b])).sort((a, b) => project([...a, 0])[0] - project([...b, 0])[0])[0]
    }

    const [bottom, top] = this.edges()[2]
    const [x0, y0] = project([...corner, bottom])
    const [x1, y1] = project([...corner, top])
    // Looking straight down, there is no height to label
    if (Math.hypot(x1 - x0, y1 - y0) > 60) {
      // It may lie on its side if the camera is tilted, with everything below it instead of to the left
      const lying = Math.abs(x1 - x0) > Math.abs(y1 - y0)
      const marks = this.ticks(2).map(t => [t, ...project([...corner, along(t, 2)])])
      pen.strokeStyle = gray(theme.muted)
      pen.lineWidth = 1
      pen.beginPath()
      pen.moveTo(x0, y0)
      pen.lineTo(x1, y1)
      for (const [, x, y] of marks) {
        pen.moveTo(x, y)
        pen.lineTo(lying ? x : x - 5, lying ? y + 5 : y)
      }
      if (!walls) {
        // Otherwise, the edge of a wall is right there
        pen.stroke()
      }
      pen.font = `12px ${MONO}`
      pen.fillStyle = gray(theme.muted)
      pen.textAlign = lying ? 'center' : 'right'
      marks.forEach(([t, x, y]) => {
        if (lying) {
          pen.fillText(tidy(t), x, y + 14)
          return
        }
        // Go past what is already there
        const {width} = pen.measureText(tidy(t))
        const other = walls && taken.find(([a, b, line]) => a < x - 5 && b > x - 13 - width && Math.abs(line - y) < 13)
        pen.fillText(tidy(t), other ? other[0] - 8 : x - 9, y)
      })
      pen.font = `700 15px ${MONO}`
      pen.fillStyle = gray(theme.text)
      pen.textAlign = 'center'
      // On the side that is away from the grid
      const [[ax, ay], [bx, by]] = z > 0 ? [[x1, y1], [x0, y0]] : [[x0, y0], [x1, y1]]
      const far = 16 / Math.hypot(bx - ax, by - ay)
      pen.fillText(names[2], bx + (bx - ax) * far, by + (by - ay) * far)
    }
  }

  // ---- Drawing ----

  drawShapes() {
    const {renderer, renderer: {gl, scene}, cut} = this
    const {text} = THEMES[scene.theme]
    const ink = [text, text, text, 1]
    // Lines have the colors that they go through, unless they stand for something else
    const own = l => l.tint ? [...l.tint, 1] : l.plain ? ink : null
    const paint = (...args) => renderer.paint(...args)

    const solid = renderer.bySize.filter(s => s.layer.style === 'solid')
    const opaque = solid.filter(s => s.layer.opacity === 1)
    const clear = solid.filter(s => s.layer.opacity < 1)
    const wires = renderer.bySize.filter(s => s.layer.style === 'wire')
    const clouds = renderer.bySize.filter(s => s.layer.style === 'cloud')
    const shade = scene.shading ? 1 : 0
    const tint = s => s.tint ? [...s.tint, 1] : null
    const fill = (s, look) => paint(
      s.mesh, {elements: this.elements.get(s.topology), tint: tint(s), ...cut, ...look}
    )

    opaque.forEach(s => fill(s, {shade}))
    clouds.filter(s => s.layer.opacity === 1).forEach(
      s => paint(s.mesh, {mode: gl.POINTS, size: 2.6, tint: tint(s), ...cut})
    )

    // It takes too long to fill in a solid for every frame, so wait until it stops
    const closed = cut.clip.length ? renderer.bySize.filter(s => !s.was) : []
    const key = JSON.stringify(cut)
    closed.filter(s => s.cutKey !== key).forEach(s => {
      s.cutKey = key
      this.carve(s, cut)
    })
    const caps = (list, front = null, some = () => true) => {
      gl.enable(gl.POLYGON_OFFSET_FILL)
      list.forEach(s => {
        // All of them are cut at the same planes, so stack them with the smallest on top
        const i = renderer.bySize.indexOf(s)
        gl.polygonOffset(-i, -i * 2)
        const alpha = s.layer.opacity === 1 ? 1 : 0.5 + s.layer.opacity / 2
        for (const side of s.shown.filter(some)) {
          const look = front === null ? {} : faces(side, renderer.view.eye, front)
          if (look) {
            const wall = walled(side)
            paint(side.cap, {tint: tint(s), alpha, shade: wall ? shade : 0, wall, clip: side.clip, write: true, ...look})
          }
        }
      })
      gl.disable(gl.POLYGON_OFFSET_FILL)
    }
    const outline = list => {
      // The face of a solid is enough when it is the only one, but wires don't have a face
      const outlined = renderer.solids.length > 1 ? ['solid', 'wire'] : ['wire']
      list.filter(s => outlined.includes(s.layer.style)).forEach(s => {
        const look = {line: 1.5 * s.thick, tint: ink}
        s.shown.forEach(side => paint(side.contour, {...look, clip: side.clip}))
        paint(s.seam, look)
      })
    }
    // What is behind faces that can be seen through has to be there first
    const [firm, sheer] = [true, false].map(full => closed.filter(s => (s.layer.opacity === 1) === full))
    caps(firm)
    outline(firm)

    const volumes = renderer.slices.filter(s => isVolume(s) && !s.waits)
    const {also} = this
    const part = (s, look) => fill(s, {shade, clip: s.clip, both: s.both, also, ...look})
    volumes.filter(s => s.layer.opacity === 1).forEach(s => part(s))
    this.drawSlices(renderer.slices.filter(s => !s.waits && (s.layer.opacity === 1 || isVolume(s))), paint, tint, ink)

    if (scene.xray) {
      // What is plotted can be seen through solids, but only faintly
      gl.enable(gl.STENCIL_TEST)
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR)
      gl.stencilFunc(gl.EQUAL, 0, 0xff)
      for (const l of renderer.lines) {
        // Pieces of a line overlap, so only allow a pixel to be drawn on once
        gl.clear(gl.STENCIL_BUFFER_BIT)
        paint(l.buffer, {line: l.width * l.thick, round: 1, hidden: true, alpha: 0.4, tint: own(l)})
      }
      gl.disable(gl.STENCIL_TEST)
      paint(this.marks, {mode: gl.POINTS, hidden: true, alpha: 0.45})
    }
    renderer.lines.forEach(l => paint(l.buffer, {line: l.width * l.thick, round: 1, tint: own(l)}))
    paint(this.marks, {mode: gl.POINTS})
    this.drawClouds(clouds.filter(s => s.layer.opacity > 0 && s.layer.opacity < 1).reverse(), paint, tint)

    // Draw what is seen through from back to front
    const inside = renderer.slices.filter(s => !s.waits && s.layer.opacity < 1 && (s.layer.opacity > 0 || !isVolume(s)))
    const halves = (list, far, look = {}) => list.forEach(s => {
      gl.cullFace((s.volume > 0) === far ? gl.FRONT : gl.BACK)
      fill(s, {shade, alpha: s.layer.opacity, write: false, ...look})
    })
    // Gamuts are around each other, and around surfaces, which are next to each other, or around the same color
    const around = clear.filter(s => !s.round)
    const surfaces = look => {
      gl.enable(gl.CULL_FACE)
      for (const list of this.nested(clear.filter(s => s.round))) {
        halves(list, true, look)
        halves([...list].reverse(), false, look)
      }
      gl.disable(gl.CULL_FACE)
    }
    const hollow = sheer.length > 0 && cut.clip.some(plane => walled({plane}))
    if (hollow) {
      // Tubes are around each other, so what faces away on any of them is behind all that is further inside, and what
      // faces the camera is in front of it. That makes it possible to draw one after the other.
      const parts = rings(cut)
      for (const front of [false, true]) {
        for (const {clip, kept} of front ? parts : [...parts].reverse()) {
          const look = {clip, both: false, toward: front ? 1 : -1}
          const wall = out => kept && caps(sheer, front, ({plane}) => (
            plane[4] > 0 === out && clip.some(c => c[3] === plane[3] && c[4] === plane[4])
          ))
          wall(!front)
          if (kept) {
            gl.enable(gl.CULL_FACE)
            halves(around, true, look)
            gl.disable(gl.CULL_FACE)
          }
          if (kept || !also.clip.length) {
            this.drawSheer(inside, part, paint, tint, ink, look)
          }
          if (kept) {
            surfaces(look)
            gl.enable(gl.CULL_FACE)
            halves([...around].reverse(), false, look)
            gl.disable(gl.CULL_FACE)
          }
          wall(front)
        }
      }
      outline(sheer)
    } else {
      // If the cut leaves volumes alone, some of them is on one side of these faces, and some on the other
      const split = sheer.length > 0 && !also.clip.length
      const front = cut.clip.some(plane => beyond(plane, renderer.view.eye) > 0)
      const others = () => split && this.drawSheer(inside, part, paint, tint, ink, renderer.others(cut))
      if (!front) {
        others()
      }
      caps(sheer, false)
      gl.enable(gl.CULL_FACE)
      halves(around, true)
      gl.disable(gl.CULL_FACE)
      this.drawSheer(inside, part, paint, tint, ink, split ? cut : also)
      surfaces()
      caps(sheer, true)
      outline(sheer)
      gl.enable(gl.CULL_FACE)
      halves([...around].reverse(), false)
      gl.disable(gl.CULL_FACE)
      if (front) {
        others()
      }
    }

    for (const s of wires) {
      const look = {line: s.thick, tint: tint(s) || [text, text, text, 0.35], ...cut}
      if (scene.xray) {
        paint(s.wire, {...look, alpha: 0.12 * s.layer.opacity, hidden: true})
      }
      paint(s.wire, {...look, alpha: 0.6 * s.layer.opacity, write: false})
      fill(s, {alpha: 0.06 * s.layer.opacity, write: false})
    }
  }

  nested(surfaces) {
    // Group surfaces by the color that they are around, from back to front, with the largest of each first
    const {back} = this.renderer.view
    const groups = new Map()
    for (const s of surfaces) {
      // The first point of the lattice is in the middle
      const middle = s.position.slice(0, 3)
      const key = middle.join()
      if (!groups.has(key)) {
        groups.set(key, {depth: dot(back, middle), list: []})
      }
      groups.get(key).list.push(s)
    }
    return [...groups.values()].sort((a, b) => a.depth - b.depth).map(g => g.list)
  }

  drawClouds(clouds, paint, tint) {
    // Draw points that can be seen through, with the smallest cloud first

    const {gl} = this.renderer
    for (const s of clouds) {
      // There are so many points that all of them together would still be solid, so only have those in front
      const look = {mode: gl.POINTS, size: 2.6, tint: tint(s), alpha: s.layer.opacity, ...this.cut}
      gl.colorMask(false, false, false, false)
      paint(s.mesh, {...look, write: true})
      gl.colorMask(true, true, true, true)
      // Several can be in the same place
      gl.clear(gl.STENCIL_BUFFER_BIT)
      gl.enable(gl.STENCIL_TEST)
      paint(s.mesh, look)
      gl.disable(gl.STENCIL_TEST)
    }
  }

  drawSheer(list, part, paint, tint, ink, also) {
    // Draw slices and volumes that can be seen through, from back to front, and all of what each is made of as well

    const {gl, scene, view: {back, eye}} = this.renderer
    // Only what faces one way, if that is all that is wanted
    const {toward = 0} = also
    const depth = s => dot(back, s.center)
    // Faces can point either way
    gl.disable(gl.CULL_FACE)
    for (const s of [...list].sort((a, b) => depth(a) - depth(b))) {
      if (!isVolume(s)) {
        this.drawSlices([s], paint, tint, ink, also)
        continue
      }
      const {opacity: alpha} = s.layer
      const half = inside => {
        gl.enable(gl.CULL_FACE)
        gl.cullFace((s.volume > 0) === inside ? gl.FRONT : gl.BACK)
        part(s, {alpha, write: false, also, toward})
        gl.disable(gl.CULL_FACE)
      }
      half(true)
      const sides = [...s.shown.map(o => [o, also]), ...s.outer.shown.map(o => [o, s])]
      for (const front of [false, true]) {
        for (const [side, rest] of sides) {
          const some = faces(side, eye, front)
          if (some && !(toward && some.toward && some.toward !== toward)) {
            const wall = walled(side)
            const look = {tint: tint(s), alpha, shade: wall && scene.shading ? 1 : 0, wall, clip: side.clip, also: rest}
            paint(side.cap, {...look, write: false, toward, ...some})
          }
        }
      }
      half(false)
    }
  }

  drawSlices(shown, paint, tint, ink, also = this.also) {
    // Draw what is inside of everything else, which the cut of the scene usually has nothing to do with. This is
    // only the border of volumes that can be seen through, as all else they are made of has an order of its own.

    const {gl, scene, solids, slices} = this.renderer
    gl.enable(gl.POLYGON_OFFSET_FILL)
    for (const s of shown.filter(o => o.layer.opacity === 1 || !isVolume(o))) {
      // Several can be in the same place, and so can the cut, so have the smallest on top
      const i = solids.length + slices.indexOf(s)
      gl.polygonOffset(-i, -i * 2)
      const look = {tint: tint(s), alpha: s.layer.opacity, write: true}
      const face = (side, rest) => {
        const wall = walled(side)
        const {toward = 0} = also
        paint(side.cap, {...look, shade: wall && scene.shading ? 1 : 0, wall, toward, clip: side.clip, also: rest})
      }
      s.shown.forEach(side => face(side, also))
      s.outer.shown.forEach(side => face(side, s))
    }
    gl.disable(gl.POLYGON_OFFSET_FILL)
    for (const s of shown.filter(o => o.layer.border)) {
      const look = {line: 1.5 * s.thick, tint: ink}
      s.shown.forEach(side => paint(side.contour, {...look, clip: side.clip, also}))
      paint(s.seam, {...look, also})
      s.outer.shown.forEach(side => paint(side.contour, {...look, clip: side.clip, also: s}))
      paint(s.outer.seam, {...look, also: s})
      s.meets.forEach(meet => paint(meet.line, {...look, ...meet.look}))
    }
  }

  drawText(px) {
    const {renderer} = this
    this.drawAxes(renderer.pen(renderer.under, px))
    renderer.drawNames(renderer.pen(renderer.over, px))
  }

  // ---- Picking ----

  pick(x, y) {
    // Find the closest visible color on an opaque solid

    const {renderer} = this
    const found = this.strike(...renderer.view.ray(x, y))
    if (!found) {
      return null
    }
    const {at, corners, weights, target: {colors, shift}} = found
    const rgb = AXES.map(d => clamp(corners.reduce((sum, c, i) => sum + colors[c + shift + d] * weights[i], 0), 0, 1))
    return {point: renderer.fromScene(at), color: css(rgb, renderer.scene.display)}
  }

  canName(x, y, depth, spot) {
    // Whether something can be named. Without its color, a name would seem to belong to what is in front.
    return depth > 0.1 && (this.renderer.scene.xray || !this.covered(spot))
  }

  covered(spot) {
    // Check if something opaque is in front of a spot, other than what it is right on

    const {projection} = this.renderer.scene
    const {eye, back} = this.renderer.view
    const toward = projection === 'orthographic' ? back : AXES.map(d => eye[d] - spot[d])
    const far = Math.hypot(...toward)
    const unit = AXES.map(d => toward[d] / far)
    return Boolean(this.strike(
      AXES.map(d => spot[d] + unit[d] * 0.02), unit, projection === 'orthographic' ? Infinity : far
    ))
  }

  strike(origin, direction, within = null) {
    // Find the closest place on something opaque that a ray gets to, or any that is within a distance

    const {solids, slices} = this.renderer
    const cut = this.renderer.opening()
    const targets = []
    const face = ({capData, clip}, also) => targets.push(
      {list: capData, stride: 6, clip, also, colors: capData, shift: 3}
    )
    const mesh = (s, clip, both, also) => targets.push(
      {list: s.position, stride: 3, faces: s.topology.faces, clip, both, also, colors: s.color, shift: 0}
    )
    for (const s of solids) {
      if (!faced(s.layer) || s.layer.opacity < 1) {
        continue
      }
      // Only the cut of a wire can have a face
      if (s.layer.style === 'solid') {
        mesh(s, cut.clip, cut.both)
      }
      if (cut.clip.length) {
        s.shown?.filter(side => side.capData).forEach(side => face(side))
      }
    }
    for (const s of slices.filter(o => !o.waits && o.layer.opacity === 1 && o.sides)) {
      s.shown.filter(side => side.capData).forEach(side => face(side, this.also))
      s.outer.shown.filter(side => side.capData).forEach(side => face(side, s))
      if (isVolume(s)) {
        mesh(s, s.clip, s.both, this.also)
      }
    }
    return strike(targets, origin, direction, within)
  }
}
