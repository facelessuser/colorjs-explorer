// Draws a scene. It knows nothing about controls or where the numbers come from, so that a window and an image that is
// created without one are drawn by exactly the same code.

import {AXES, FONT, TAU, THEMES, blend, clamp, css, gray, niceStep, rim} from '/common.js'
import {Chart} from '/chart.js'
import {Flat, MARK_SIZE} from '/flat.js'
import {NEAR, globe, lattice, turned, volume} from '/geometry.js'
import {Spatial} from '/spatial.js'

// How long shapes take to move to where they belong, in milliseconds
const DURATION = 900

// Browsers smooth edges with only a few samples for each pixel, and not at all where a shader decides what to leave out. So
// what is still is drawn this many times, a fraction of a pixel apart, and averaged. With up to 8, sums are always exact, as
// they are whole numbers that fit in half floats.
const PASSES = 8
const SHIFTS = [[0, 0], [1, -3], [-1, 3], [-3, -1], [3, 2], [-2, -4], [2, 1], [-4, -2]].map(s => s.map(v => v / 8))

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])

// Every value that is fed to a shader is fed twice, where it was and where it will be. What a shader sees under the name
// of the value is somewhere in between.

// Leave out what is beyond any of two planes, or only what is beyond both of them
const CLIP = `
      // Tubes have no direction, only a distance from the middle
      vec2 off = (where.xy - hub.xy) * vec2(1.0, hub.z);
      vec4 over = vec4(dot(where, cut.xyz), dot(where, other.xyz), dot(where, outer.xyz), dot(where, last.xyz));
      over += tubes * length(off) - vec4(cut.w, other.w, outer.w, last.w);
      bool beyond = over.x > 0.0, past = over.y > 0.0;
      if (both > 0.0 ? beyond && past : beyond || past) discard;
      // What has a cut of its own can also be cut by that of the scene, and may be right on it
      beyond = over.z > ${NEAR};
      past = over.w > ${NEAR};
      if (either > 0.0 ? beyond && past : beyond || past) discard;`

const SOLID = {
  attributes: [['position', 3], ['color', 3]],
  vertex: `
    uniform mat4 camera;
    uniform float size;
    out vec3 where, paint;
    void main() {
      where = position;
      paint = color;
      gl_Position = camera * vec4(position, 1.0);
      gl_PointSize = size;
    }`,
  fragment: `
    in vec3 where, paint;
    uniform vec4 cut, other, outer, last, tint, tubes;
    uniform float both, either;
    uniform vec3 eye, hub;
    uniform float alpha, shade, size, wall, toward;
    out vec4 result;
    void main() {
      ${CLIP}
      // The wall of a tube goes around, so some of it faces the other way
      vec3 away = vec3(off * vec2(1.0, hub.z), 0.0);
      if (toward != 0.0 && dot(away, eye - where) * toward < 0.0) discard;
      if (size > 0.0 && length(gl_PointCoord - 0.5) > 0.5) discard;
      vec3 c = mix(paint, tint.rgb, tint.a);
      if (shade > 0.0) {
        vec3 n = wall > 0.0 ? away : cross(dFdx(where), dFdy(where));
        float len = length(n);
        float facing = len > 0.0 ? abs(dot(n / len, normalize(eye - where))) : 1.0;
        c *= mix(1.0, mix(0.75, 1.0, facing), shade);
      }
      result = vec4(c * alpha, alpha);
    }`
}

// What is behind a CIE diagram. Colors are given as light, as only light is in between when it is mixed. Every pixel is then
// made as bright as the display can.
const LIGHT = {
  attributes: [['position', 3], ['color', 3]],
  vertex: `
    uniform mat4 camera;
    out vec3 paint;
    void main() {
      paint = color;
      gl_Position = camera * vec4(position, 1.0);
    }`,
  fragment: `
    in vec3 paint;
    uniform vec4 tint;
    uniform float alpha, steps;
    uniform highp sampler3D table;
    out vec4 result;
    void main() {
      vec3 c = max(paint, 0.0);
      c /= max(max(c.r, c.g), max(c.b, 1e-9));
      if (steps > 0.0) c = clamp(texture(table, (c * (steps - 1.0) + 0.5) / steps).rgb, 0.0, 1.0);
      c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
      result = vec4(mix(c, tint.rgb, tint.a) * alpha, alpha);
    }`
}

// WebGL only has hairlines, so every segment is a rectangle that faces the screen
const LINE = {
  attributes: [['from', 3], ['fromColor', 3], ['to', 3], ['toColor', 3]],
  instanced: true,
  vertex: `
    uniform mat4 camera;
    uniform vec2 viewport;
    uniform float width, round;
    out vec3 where, paint;
    flat out vec2 a, b;
    const vec2 corners[6] = vec2[6](
      vec2(0, -1), vec2(1, -1), vec2(1, 1), vec2(0, -1), vec2(1, 1), vec2(0, 1)
    );
    void main() {
      vec4 p = camera * vec4(from, 1.0);
      vec4 q = camera * vec4(to, 1.0);
      vec3 start = from;
      vec3 end = to;
      // Shorten lines that go behind the camera
      const float near = 0.1;
      if (p.w < near && q.w < near) {
        gl_Position = vec4(2, 2, 2, 1);
        return;
      }
      if (p.w < near) {
        float t = (near - p.w) / (q.w - p.w);
        p = mix(p, q, t);
        start = mix(from, to, t);
      } else if (q.w < near) {
        float t = (near - q.w) / (p.w - q.w);
        q = mix(q, p, t);
        end = mix(to, from, t);
      }
      a = (p.xy / p.w * 0.5 + 0.5) * viewport;
      b = (q.xy / q.w * 0.5 + 0.5) * viewport;
      vec2 along = b - a;
      float len = length(along);
      along = len > 1e-4 ? along / len : vec2(1, 0);
      vec2 corner = corners[gl_VertexID];
      vec2 place = mix(a, b, corner.x) + along * (corner.x * 2.0 - 1.0) * width * 0.5 * round;
      place += vec2(-along.y, along.x) * corner.y * width * 0.5;
      where = mix(start, end, corner.x);
      paint = mix(fromColor, toColor, corner.x);
      // Float slightly in front of whatever it lies on
      float depth = mix(p.z / p.w, q.z / q.w, corner.x) - 0.0002;
      // Keep how far away it is, or what is halfway of a long line would not be where it is seen
      float w = mix(p.w, q.w, corner.x);
      gl_Position = vec4(place / viewport * 2.0 - 1.0, depth, 1.0) * w;
    }`,
  fragment: `
    in vec3 where, paint;
    flat in vec2 a, b;
    uniform vec4 cut, other, outer, last, tint, tubes;
    uniform vec3 hub;
    uniform float both, either;
    uniform float alpha, width, round;
    out vec4 result;
    void main() {
      ${CLIP}
      if (round > 0.0) {
        // Only the ends need to be made round, the sides are already straight, and are smoother if left alone
        vec2 ab = b - a;
        float t = dot(gl_FragCoord.xy - a, ab) / max(dot(ab, ab), 1e-6);
        if ((t < 0.0 || t > 1.0) && distance(gl_FragCoord.xy, a + ab * clamp(t, 0.0, 1.0)) > width * 0.5) discard;
      }
      result = vec4(mix(paint, tint.rgb, tint.a) * alpha, alpha);
    }`
}

// What marks can look like. Shaders know them by where they are in here.
const SHAPES = ['circle', 'hollow', 'diamond', 'pentagon']

const MARK = {
  attributes: [['position', 3], ['color', 3], ['diameter', 1], ['shape', 1], ['edge', 3]],
  vertex: `
    uniform mat4 camera;
    uniform float px;
    out vec3 paint;
    flat out float span, dots;
    flat out int kind;
    flat out vec3 around;
    void main() {
      paint = color;
      around = edge;
      dots = px;
      kind = int(shape + 0.5);
      // Those with corners have to be larger to cover as much as a circle, and so look the same size
      span = diameter * (kind == 2 ? 1.253 : kind == 3 ? 1.149 : 1.0);
      gl_Position = camera * vec4(position, 1.0);
      gl_Position.z -= 0.0006 * gl_Position.w;
      gl_PointSize = span * px;
    }`,
  fragment: `
    in vec3 paint;
    flat in float span, dots;
    flat in int kind;
    flat in vec3 around;
    uniform float alpha, bold;
    out vec4 result;
    void main() {
      // Distance from the edge
      vec2 at = gl_PointCoord - 0.5;
      float side = abs(at.x), d = 0.5 - length(at);
      if (kind == 2) d = (0.5 - side - abs(at.y)) * 0.7071;
      // The bottom, the lower sides, and the upper ones
      if (kind == 3) d = 0.4045 - max(at.y, max(side * 0.9511 + at.y * 0.309, side * 0.5878 - at.y * 0.809));
      d *= span;
      float ring = kind == 1 ? 1.0 : 0.0;
      // How far past a distance this is, being in between for the one pixel that it goes through
      #define PAST(at) clamp((d - (at)) * dots + 0.5, 0.0, 1.0)
      float cover = PAST(0.0) * (1.0 - ring * PAST(4.2 * bold));
      if (cover <= 0.0) discard;
      // Outline markers so they stand out against similar colors
      vec3 c = mix(around, paint, PAST(bold));
      c = mix(c, around, ring * PAST(3.4 * bold));
      result = vec4(c, 1.0) * alpha * cover;
    }`
}

// Covers everything with a picture, multiplied by something
const PICTURE = {
  attributes: [],
  vertex: `
    void main() {
      gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
    }`,
  fragment: `
    uniform highp sampler2D picture;
    uniform float factor;
    out vec4 result;
    void main() {
      result = texelFetch(picture, ivec2(gl_FragCoord.xy), 0) * factor;
    }`
}

export class Renderer {
  constructor(under, canvas, over) {
    // Labels that belong to the axes are underneath the model, and those that belong to colors are on top
    this.canvas = canvas
    this.under = under
    this.over = over
    const gl = canvas.getContext('webgl2', {antialias: true, alpha: true, stencil: true, preserveDrawingBuffer: true})
    if (!gl) {
      throw new Error('WebGL 2 is not available in this browser')
    }
    this.gl = gl
    this.programs = {
      solid: this.compile(SOLID),
      line: this.compile(LINE),
      mark: this.compile(MARK),
      picture: this.compile(PICTURE),
      light: this.compile(LIGHT)
    }
    // Averaging needs more precision than a screen has
    this.smooths = Boolean(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
    this.passes = 0
    // How large the table of a filter is, if there is one
    this.steps = 0
    this.average = null
    this.shift = [0, 0]
    this.solids = []
    this.slices = []
    this.lines = []
    this.scene = null
    this.fit = null
    this.view = null
    this.markSets = []
    this.names = []
    // What is written below everything else, and how much room that takes
    this.scores = []
    this.foot = 0
    this.target = {to: [0, 0, 0], was: null}
    this.start = 0
    this.moving = false
    this.paper = null
    // Each of these arranges and draws one kind of scene, and has the same methods as the others
    this.spatial = new Spatial(this)
    this.sheet = new Flat(this)
    this.graph = new Chart(this)
  }

  // ---- WebGL ----

  compile({attributes, vertex, fragment, instanced = false}) {
    const {gl} = this
    const program = gl.createProgram()
    const types = {1: 'float', 3: 'vec3'}
    const inputs = attributes.map(([name, size]) => `in ${types[size]} old_${name}, new_${name};`)
    const mixes = attributes.map(([name, size]) => `${types[size]} ${name} = mix(old_${name}, new_${name}, morph);`)
    const main = 'void main() {'
    const moving = [...inputs, 'uniform float morph;', vertex.replace(main, [main, ...mixes].join('\n'))].join('\n')
    for (const [type, text] of [[gl.VERTEX_SHADER, moving], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, `#version 300 es\nprecision highp float;\n${text}`)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader))
      }
      gl.attachShader(program, shader)
    }
    attributes.forEach(([name], i) => {
      gl.bindAttribLocation(program, i, `new_${name}`)
      gl.bindAttribLocation(program, i + attributes.length, `old_${name}`)
    })
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program))
    }
    const uniforms = {}
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const {name} = gl.getActiveUniform(program, i)
      uniforms[name] = gl.getUniformLocation(program, name)
    }
    const stride = attributes.reduce((sum, [, size]) => sum + size, 0)
    return {program, uniforms, attributes, instanced, stride}
  }

  buffer(kind, data = null, was = null) {
    // Values that are fed to one of the programs, and optionally, the values that they are coming from
    const {gl} = this
    const target = {kind, vao: gl.createVertexArray(), buffer: gl.createBuffer(), old: null, count: 0}
    this.connect(target, 0, target.buffer)
    this.connect(target, 1, target.buffer)
    if (data) {
      this.upload(target, data, was)
    }
    return target
  }

  connect(target, set, buffer) {
    const {gl} = this
    const {attributes, instanced, stride} = this.programs[target.kind]
    gl.bindVertexArray(target.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    let offset = 0
    attributes.forEach(([, size], i) => {
      const at = i + set * attributes.length
      gl.enableVertexAttribArray(at)
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride * 4, offset * 4)
      gl.vertexAttribDivisor(at, instanced ? 1 : 0)
      offset += size
    })
    gl.bindVertexArray(null)
  }

  upload(target, data, was = null) {
    const {gl} = this
    this.still(target)
    const values = data instanceof Float32Array ? data : new Float32Array(data)
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.DYNAMIC_DRAW)
    target.count = values.length / this.programs[target.kind].stride
    if (was) {
      target.old = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, target.old)
      gl.bufferData(gl.ARRAY_BUFFER, was, gl.STATIC_DRAW)
      this.connect(target, 1, target.old)
    }
  }

  still(target) {
    // Without anywhere to come from, a target is simply where it belongs
    if (target.old) {
      this.connect(target, 1, target.buffer)
      this.gl.deleteBuffer(target.old)
      target.old = null
    }
  }

  release(target) {
    this.still(target)
    this.gl.deleteVertexArray(target.vao)
    this.gl.deleteBuffer(target.buffer)
  }

  elements(faces) {
    // How the points of a solid connect
    const {gl} = this
    const buffer = gl.createBuffer()
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, faces, gl.STATIC_DRAW)
    return {buffer, count: faces.length}
  }

  sift(table) {
    // Take on a table that light is filtered with
    const {gl} = this
    this.steps = table ? table.steps : 0
    if (!table) {
      return
    }
    const {steps, values} = table
    const texels = new Float32Array(steps ** 3 * 4)
    for (let i = 0; i < values.length / 3; i++) {
      texels.set([values[i * 3], values[i * 3 + 1], values[i * 3 + 2], 1], i * 4)
    }
    this.table = this.table || gl.createTexture()
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_3D, this.table)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, steps, steps, steps, 0, gl.RGBA, gl.FLOAT, texels)
    for (const name of ['WRAP_S', 'WRAP_T', 'WRAP_R']) {
      gl.texParameteri(gl.TEXTURE_3D, gl[`TEXTURE_${name}`], gl.CLAMP_TO_EDGE)
    }
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.activeTexture(gl.TEXTURE0)
  }

  // ---- Fitting everything in ----

  update({scene, layout, detail, models, plots, diagram, table = null, chart = null, background, focus, keys = [], animate = false}) {
    // Take on a scene. Models are given in the same order as the layers, with nothing for those that have none. Keys, one
    // for each layer, tell which layers are the same as before, and if animated, those move from where they were.

    const before = {solids: this.solids, slices: this.slices, lines: this.lines, marks: this.markSets, target: this.target}
    const t = this.progress()
    this.scene = scene
    this.layout = layout
    this.diagram = diagram && {...diagram, regions: plots.flatMap(p => p.regions.map(r => ({...r, thick: p.thickness, casing: p.casing}))), notes: plots.flatMap(p => p.notes)}
    // What line has which meaning, if there are several. Charts have their own.
    this.keys = plots.flatMap(({keys: own = [], casing}) => own.map(k => ({...k, casing})))
    this.scores = plots.map(p => p.scores).filter(Boolean)
    this.chart = chart
    this.sift(table)
    this.background = background

    const shown = scene.layers.flatMap((layer, i) => {
      const {tint, thickness: thick, slice: at} = plots[i]
      // Most layers have a single solid, or none, and others have one for each surface
      const given = [models[i]].flat()
      return given.filter(Boolean).map((model, n) => {
        const {grid} = model
        const topology = grid ? globe(grid) : lattice(detail, layout.shell)
        const key = grid ? `${keys[i]}|surface|${n}` : keys[i]
        return {layer, model, tint, thick, at, topology, key, detail: grid || detail}
      })
    })
    // All the colors of a slice, mapped
    this.fields = plots.map((p, i) => p.field && {...p.field, layer: scene.layers[i]}).filter(Boolean)
    const points = plots.flatMap(
      p => [...p.marks.map(m => m.point), ...p.lines.flatMap(l => l.points), ...p.field?.corners || []]
    )
    this.fit = this.measure(shown, points)

    const shapes = shown.map(({layer, model, tint, thick, key, at, topology, detail: grid}) => {
      const position = this.pose(model.position)
      const size = volume(position, topology.faces)
      return {
        layer,
        tint,
        thick,
        key,
        at,
        position,
        volume: size,
        topology,
        detail: grid,
        round: Boolean(model.grid),
        color: model.color,
        full: model.full,
        size: Math.abs(size)
      }
    })
    // A slice is all that is shown of what it is cut out of, and so is a volume
    const solids = shapes.filter(s => !s.at)
    const slices = shapes.filter(s => s.at)
    const lines = plots.flatMap((p, i) => p.lines.map((l, n) => {
      const at = l.points.map(q => this.toScene(q))
      const data = []
      for (let k = 1; k < at.length; k++) {
        data.push(...at[k - 1], ...l.points[k - 1].slice(3), ...at[k], ...l.points[k].slice(3))
      }
      return {key: `${keys[i]}|${n}`, data: new Float32Array(data), width: l.width, thick: p.thickness, casing: p.casing, plain: l.plain, tint: l.tint}
    }))
    const marks = plots.map((p, i) => ({
      key: keys[i],
      data: new Float32Array(p.marks.flatMap(
        m => [...this.toScene(m.point), ...m.point.slice(3), m.size, SHAPES.indexOf(m.shape), ...p.edge || rim(m.point.slice(3), scene.display)]
      ))
    }))
    this.target = {to: focus ? this.toScene(focus) : [0, 0, 0], was: null}

    if (animate) {
      this.depart(before, {solids, lines, marks, target: this.target}, t)
    }
    this.moving = [...solids, ...lines, ...marks, this.target].some(m => m.was)

    // Just like a cut, a slice isn't there until what it belongs to is where it should be
    const known = [...before.slices, ...before.solids]
    for (const s of slices) {
      const found = this.moving && known.find(o => same(o.position, s.position))
      s.waits = this.moving && (!found || Boolean(found.was || found.waits))
    }

    this.solids = solids
    this.slices = slices.sort((a, b) => b.size - a.size)
    this.lines = lines
    this.markSets = marks
    // The largest is first
    this.bySize = [...solids].sort((a, b) => b.size - a.size)
    this.names = plots.flatMap(
      (p, i) => p.marks.map((m, n) => ({text: m.label, set: marks[i], at: n * MARK_SIZE, size: m.size})).filter(m => m.text)
    )
    // Lines are named right where they are, instead of next to it
    this.names.push(...plots.flatMap(p => p.labels.map(({text, point}) => (
      {text, set: {data: new Float32Array(this.toScene(point))}, at: 0, size: 0, middle: true}
    ))))
    this.stage.reset()
  }

  get stage() {
    // What arranges and draws the scene
    return !this.is2D ? this.spatial : this.chart ? this.graph : this.sheet
  }

  get fading() {
    // Whether something that is written has yet to get to where it belongs
    return this.stage === this.spatial && this.spatial.fading
  }

  get is2D() {
    // Whether it is flat, CIE diagrams are as well
    return Boolean(this.scene) && this.scene.view !== '3d'
  }

  // ---- Moving ----

  progress() {
    // How far everything has moved, starting and stopping gently
    const t = this.moving ? clamp((performance.now() - this.start) / DURATION, 0, 1) : 1
    return t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2
  }

  depart(before, after, t) {
    // Decide where everything comes from, `t` being how far along things were if they were already moving

    const now = (m, name) => m.was ? blend(name ? m.was[name] : m.was, name ? m[name] : m.data, t) : name ? m[name] : m.data
    const match = (m, list) => list.find(o => o.key === m.key)
    const pairs = []
    for (const s of after.solids) {
      const found = match(s, before.solids)
      // Something new grows out of what is already there
      const from = found || before.solids[0]
      if (!from) {
        pairs.push([s, null, {position: s.position.map(v => v * 0.02), color: s.color}])
      } else if (from.position.length === s.position.length && (from.full || s.layer.style !== 'cloud')) {
        pairs.push([s, found, null, from])
      }
    }
    const settled = pairs.every(([s, found]) => found && same(s.position, found.position)) &&
      [[after.lines, before.lines], [after.marks, before.marks]].every(([list, old]) => list.every(m => {
        const found = match(m, old)
        return !found || found.data.length !== m.data.length || same(m.data, found.data)
      })) && same(after.target.to, before.target.to)

    // If nothing is headed anywhere else, let anything that is already on its way carry on
    const flat = [[after.lines, before.lines], [after.marks, before.marks]]
    for (const [s, found, given, from] of pairs) {
      const was = settled ? found.was :
        given || {position: now(from, 'position'), color: now(from, 'color')}
      s.was = was && !(same(was.position, s.position) && same(was.color, s.color)) ? was : null
    }
    for (const [list, old] of flat) {
      for (const m of list) {
        const found = match(m, old)
        const was = found && found.data.length === m.data.length ? settled ? found.was : now(found) : null
        m.was = was && !same(was, m.data) ? was : null
      }
    }
    const {to, was} = before.target
    const from = settled ? was : was ? blend(was, to, t) : to
    after.target.was = from && !same(from, after.target.to) ? from : null
    if (!settled) {
      this.start = performance.now()
    }
  }

  settle() {
    // Put everything where it belongs

    if (this.moving) {
      this.moving = false
      this.solids.forEach(s => { s.was = null })
      this.slices.forEach(s => { s.waits = false })
      this.lines.forEach(l => { l.was = null })
      this.markSets.forEach(m => { m.was = null })
      this.target.was = null
      // Only what is in 3D moves
      this.spatial.settle()
    }
  }

  measure(shapes, points) {
    // Decide how the units of the color space fit into the scene

    const {kind} = this.layout
    const values = [[], [], [], []]
    for (const {model: {position}, topology} of shapes) {
      for (const i of topology.surface) {
        const p = AXES.map(d => position[i * 3 + d])
        p.forEach((v, d) => values[d].push(v))
        values[3].push(Math.hypot(p[0], p[1]))
      }
    }
    // Everything has to fit, even if it makes no sense, as otherwise nobody would see that it doesn't
    const bounds = (list, d) => {
      const plotted = points.map(p => d < 3 ? p[d] : Math.hypot(p[0], p[1]))
      let [min, max] = [Infinity, -Infinity]
      for (const v of list) {
        min = Math.min(min, v)
        max = Math.max(max, v)
      }
      for (const v of plotted) {
        min = Math.min(min, v)
        max = Math.max(max, v)
      }
      if (min > max) {
        return [0, 1]
      }
      // Lone colors still need some room around them
      return max - min > 1e-6 ? [min, max] : [min - 0.5, max + 0.5]
    }

    const lo = [0, 0, 0]
    const hi = [0, 0, 0]
    ;[lo[2], hi[2]] = bounds(values[2], 2)
    if (kind === 'polar') {
      hi[0] = hi[1] = Math.max(1e-6, bounds(values[3], 3)[1])
      lo[0] = lo[1] = -hi[0]
    } else {
      [lo[0], hi[0]] = bounds(values[0], 0)
      ;[lo[1], hi[1]] = bounds(values[1], 1)
      if (kind === 'lab' && !(this.scene.view === '3d' && this.scene.proportions === 'cube')) {
        // Hues are only where they should be if both have the same scale
        const reach = Math.max(...[...lo.slice(0, 2), ...hi.slice(0, 2)].map(Math.abs))
        lo[0] = lo[1] = -reach
        hi[0] = hi[1] = reach
      }
    }
    const ends = []
    const steps = lo.map((v, d) => {
      const step = niceStep(hi[d] - v, d < 2 && kind !== 'rect' ? 8 : 5)
      // The plot ends where the colors do, so that there is always the same room around them, or if that is right next to
      // a whole step, there. The padding has room for what is slightly beyond it.
      ends.push([v, hi[d]].map(end => {
        const whole = Math.round(end / step)
        return Math.abs(end / step - whole) < 0.05 ? whole * step : end
      }))
      // What can be cut goes to whole steps, so that the middle is a value that is easy to read
      lo[d] = Math.floor(v / step + 0.02) * step
      hi[d] = Math.ceil(hi[d] / step - 0.02) * step
      return step
    })
    const spans = ends.map(([a, b]) => b - a)
    // Padding is part of the size, so that everything still fits
    const room = this.stage.padding
    const flat = (kind === 'polar' ? 2 : 1.65) - room * 2
    let scale = spans.map((s, d) => (d < 2 ? flat : 1.6 - room) / s)
    if (this.scene.proportions === 'true') {
      const even = Math.min(...spans.map(s => flat / s))
      scale = [even, even, even]
    }
    return {kind, lo, hi, ends, steps, scale, mid: ends.map(([a, b]) => (a + b) / 2)}
  }

  along(v, d) {
    return (v - this.fit.mid[d]) * this.fit.scale[d]
  }

  toScene(p) {
    return AXES.map(d => this.along(p[d], d))
  }

  fromScene(p) {
    return AXES.map(d => p[d] / this.fit.scale[d] + this.fit.mid[d])
  }

  pose(position) {
    // Place a solid in the scene
    const {mid, scale} = this.fit
    return position.map((v, i) => (v - mid[i % 3]) * scale[i % 3])
  }

  // ---- Cutting ----

  span(d) {
    // The values that a channel can be cut at, the one after all axes being how far it is from the middle
    const {lo, hi} = this.fit
    return d < 3 ? [lo[d], hi[d]] : [0, Math.max(...[...lo.slice(0, 2), ...hi.slice(0, 2)].map(Math.abs))]
  }

  tube(at, side) {
    // A cut that is just as far from the middle everywhere
    const {mid, scale} = this.fit
    return [0, 0, 0, at * scale[0] * side, side, -mid[0] * scale[0], -mid[1] * scale[1], scale[0] / scale[1]]
  }

  across(d, at, side) {
    return d === 3 ? this.tube(at, side) : [...AXES.map(i => i === d ? side : 0), this.along(at, d) * side]
  }

  plane({channel, at, flip} = this.scene.cut) {
    // Everything on the positive side of the plane is removed

    if (!channel) {
      return null
    }
    const {layout} = this
    const d = layout.cuts[channel]
    if (d === undefined) {
      return null
    }
    const side = flip ? -1 : 1
    if (d < 0) {
      const a = (at === null ? 0 : at) / layout.turn * TAU
      // It goes through what is neutral, which isn't in the middle if axes don't have the same scale
      const {mid, scale} = this.fit
      const [x, y] = [Math.sin(a) / scale[0], -Math.cos(a) / scale[1]]
      const k = side / Math.hypot(x, y)
      return [x * k, y * k, 0, -(Math.sin(a) * mid[0] - Math.cos(a) * mid[1]) * k]
    }
    return this.across(d, this.level(d, at), side)
  }

  leaves(d, at, side) {
    // Whether a cut across a channel is so close to the end that there is nothing to remove
    const [lo, hi] = this.span(d)
    const near = (hi - lo) * 0.002001
    return at !== null && (side < 0 ? at <= lo + near : at >= hi - near)
  }

  opening({channel, at, range, flip} = this.scene.cut) {
    // The planes that something is cut open at in 3D, if there is anything to remove, the same way as `bounds`
    const d = this.layout.cuts[channel]
    if (d === undefined) {
      return {clip: [], both: false}
    }
    if (!range) {
      return {clip: d >= 0 && this.leaves(d, at, flip ? -1 : 1) ? [] : [this.plane({channel, at, flip})], both: false}
    }
    const kept = this.bounds({channel, range})
    return flip ? this.others(kept) : kept
  }

  others({clip, both}) {
    // What takes away everything that others keep, which is nothing at all if that was everything
    return clip.length ? {clip: clip.map(turned), both: clip.length > 1 && !both} :
      {clip: [[0, 0, 0, -1]], both: false}
  }

  bounds({channel, range}) {
    // The planes that a range is in between of, and whether only what is beyond both of them is removed
    const {cuts, turn} = this.layout
    const d = cuts[channel]
    if (d >= 0) {
      const [low, high] = range
      const ends = [[low, -1], [high, 1]].filter(([at, side]) => !this.leaves(d, at, side))
      return {clip: ends.map(([at, side]) => this.across(d, at, side)), both: false}
    }
    const [from, to] = range
    const wide = (((to - from) % turn) + turn) % turn
    if (Math.abs(to - from) >= turn || !wide) {
      return {clip: [], both: false}
    }
    // A plane leaves the half that comes after its hue, or if it is flipped, the one before
    const start = this.plane({channel, at: from, flip: false})
    if (Math.abs(wide - turn / 2) < turn * 1e-6) {
      return {clip: [start], both: false}
    }
    return {clip: [start, this.plane({channel, at: to, flip: true})], both: wide > turn / 2}
  }

  level(d, at = this.scene.cut.at) {
    // Where a cut across a channel is, staying slightly inside so there is always something left
    const [lo, hi] = this.span(d)
    return clamp(at === null ? (lo + hi) / 2 : at, lo + (hi - lo) * 0.002, hi - (hi - lo) * 0.002)
  }

  slide(key, {type, channel, at, range, ranges, flip}) {
    // Move a slice, volume, or area, without having to get everything again
    if (type === 'area') {
      const area = this.solids.find(s => s.key === key)
      if (area) {
        area.layer = {...area.layer, ranges: structuredClone(ranges), flip}
      }
      return
    }
    const slice = this.slices.find(s => s.key === key)
    const to = type === 'volume' ? {channel, at, range, flip} : {channel, at}
    if (slice && slice.at.channel === channel && JSON.stringify(slice.at) !== JSON.stringify(to)) {
      slice.at = to
    }
  }

  // ---- What is written ----

  board(alpha, line = 1.5) {
    // What plots are on, and how to draw their grid. What belongs to a theme may not suit any other background.
    const {text, back, plot} = THEMES[this.scene.theme]
    return plot && !this.background ? {fill: plot, grid: gray(back), alpha: 1, line} :
      {fill: null, grid: gray(text), alpha, line: 1}
  }

  arrange(width) {
    // Lay out scores in as many columns as there is room for. Gives how high all of it is.

    const pen = this.over.getContext('2d')
    pen.save()
    pen.font = `600 13px ${FONT}`
    const texts = this.scores.flatMap(s => s.rows.map(([name, score]) => `${name}  ${score}`))
    const wide = Math.max(...texts.map(text => pen.measureText(text).width)) + 24
    pen.restore()
    const columns = clamp(Math.floor((width - 24) / wide), 1, 3)
    let y = 12
    this.cells = this.scores.map(({title, rows}) => {
      const down = Math.ceil(rows.length / columns)
      const place = i => [24 + (i % columns) * wide, y + 20 * (1 + Math.floor(i / columns))]
      const block = {title, y, cells: rows.map((row, i) => [...row, ...place(i)])}
      y += 20 * (1 + down) + 8
      return block
    })
    return this.scores.length ? y : 0
  }

  drawScores(pen) {
    // Write scores below everything else

    const theme = THEMES[this.scene.theme]
    const above = this.view.height - this.foot
    pen.textAlign = 'left'
    for (const {title, y, cells} of this.cells) {
      pen.font = `600 13px ${FONT}`
      pen.fillStyle = gray(theme.text)
      pen.fillText(title, 24, above + y)
      for (const [name, score, x, down] of cells) {
        pen.font = `13px ${FONT}`
        pen.fillStyle = gray(theme.muted)
        pen.fillText(`${name}  `, x, above + down)
        const {width} = pen.measureText(`${name}  `)
        pen.font = `600 13px ${FONT}`
        pen.fillStyle = gray(theme.text)
        pen.fillText(score, x + width, above + down)
      }
    }
  }

  drawNames(pen) {
    // Name colors, and the scene itself

    const theme = THEMES[this.scene.theme]
    pen.lineJoin = 'round'
    pen.textAlign = 'left'
    pen.font = `600 13px ${FONT}`
    const taken = []
    const places = this.names.map(n => {
      // Follow the color as it moves
      const {data, was} = n.set
      const at = data.slice(n.at, n.at + 3)
      const spot = was ? blend(was.slice(n.at, n.at + 3), at, this.morph) : at
      return [...this.view.project(spot), n, spot]
    }).filter(([x, y, depth, name, spot]) => this.stage.canName(x, y, depth, spot, name))
      .sort((a, b) => a[1] - b[1])
    for (let i = 0, k = 1; k <= places.length; k++) {
      // Those that are as good as level keep the order that they were given in
      if (k === places.length || places[k][1] - places[k - 1][1] > 4) {
        const level = places.slice(i, k)
        level.sort((a, b) => this.names.indexOf(a[3]) - this.names.indexOf(b[3]))
        places.splice(i, k - i, ...level)
        i = k
      }
    }
    for (const [spot, middle, , {text, size, middle: on}] of places) {
      // Move down until it is clear of other names. What counts as clear is less than how far it moves, as rounding could
      // otherwise leave it just short of clear, forever.
      const {width} = pen.measureText(text)
      // To the left of it if there is no room to the right
      const across = size + 10 + width
      const past = !on && spot + across - size / 2 > this.view.width - 4 && spot + size / 2 > across
      const x = on ? spot - width / 2 - 5 : past ? spot - across : spot
      const blocks = ([left, right, line]) => left < x + width && x < right && Math.abs(line - y) < 15
      let y = middle
      for (let other = taken.find(blocks); other; other = taken.find(blocks)) {
        y = other[2] + 16
      }
      taken.push([x, x + width, y])
      pen.lineWidth = 4
      pen.strokeStyle = gray(theme.back)
      pen.strokeText(text, x + size / 2 + 5, y)
      pen.fillStyle = gray(theme.text)
      pen.fillText(text, x + size / 2 + 5, y)
    }
    if (this.scene.title) {
      pen.font = `700 20px ${FONT}`
      pen.fillStyle = gray(theme.text)
      pen.fillText(this.scene.title, 24, 34, this.view.width - 48)
    }
    this.drawScores(pen)
  }

  // ---- Rendering ----

  pen(canvas, px) {
    const pen = canvas.getContext('2d')
    pen.setTransform(px, 0, 0, px, 0, 0)
    pen.clearRect(0, 0, canvas.width / px, canvas.height / px)
    pen.textBaseline = 'middle'
    return pen
  }

  draw(width, height, px) {
    // Draw at a size, with so many real pixels for every one asked for

    const {gl, scene, fit} = this
    if (!fit) {
      return
    }
    const [w, h] = [Math.round(width * px), Math.round(height * px)]
    for (const canvas of [this.under, this.canvas, this.over]) {
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
    }
    if (gl.isContextLost()) {
      throw new Error('The browser lost its connection to the graphics card')
    }
    if (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) {
      throw new Error(`${w}x${h} is larger than this machine can draw`)
    }
    if ('drawingBufferColorSpace' in gl) {
      gl.drawingBufferColorSpace = scene.display
    }
    this.confirm(gl.drawingBufferColorSpace)
    if (this.moving && performance.now() - this.start >= DURATION) {
      this.settle()
    }
    this.morph = this.progress()
    this.foot = this.arrange(width)
    this.paper = {w, h, px}
    this.stage.prepare(width, height)
    // Charts are not drawn with shapes, so there is nothing to smooth
    this.passes = this.chart ? 0 : 1
    this.shift = SHIFTS[0]
    this.drawShapes()
    this.stage.drawText(px)
  }

  refine() {
    // Smooth what was drawn last a little more. Gives whether there is more to be done.

    const {gl, paper} = this
    if (!this.smooths || !this.passes || this.passes >= PASSES || this.moving) {
      return false
    }
    const {w, h} = paper
    if (this.average?.w !== w || this.average?.h !== h) {
      this.forget()
      const [last, sum] = [gl.RGBA8, gl.RGBA16F].map(format => {
        const texture = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
        return texture
      })
      const frame = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sum, 0)
      const usable = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      this.average = {w, h, last, sum, frame}
      if (!usable) {
        this.smooths = false
        this.forget()
        return false
      }
    }
    if (this.passes === 1) {
      this.collect(true)
    }
    this.shift = SHIFTS[this.passes]
    this.drawShapes()
    this.collect(false)
    this.passes++
    // Show what there is so far
    gl.disable(gl.BLEND)
    this.cover(this.average.sum, 1 / (255 * this.passes))
    return this.passes < PASSES
  }

  forget() {
    const {gl, average} = this
    if (average) {
      gl.deleteTexture(average.last)
      gl.deleteTexture(average.sum)
      gl.deleteFramebuffer(average.frame)
      this.average = null
    }
  }

  collect(first) {
    // Add what is on the canvas to the sum
    const {gl, average: {w, h, last, frame}} = this
    gl.bindTexture(gl.TEXTURE_2D, last)
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h)
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
    if (first) {
      gl.disable(gl.BLEND)
    } else {
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)
    }
    this.cover(last, 255)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  cover(texture, factor) {
    const {gl, programs: {picture: {program, uniforms}}} = this
    gl.disable(gl.DEPTH_TEST)
    gl.useProgram(program)
    gl.uniform1i(uniforms.picture, 0)
    gl.uniform1f(uniforms.factor, factor)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.bindVertexArray(null)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  drawShapes() {
    // Draw everything but text and axes

    const {gl, paper: {w, h, px}} = this
    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 0)
    gl.depthMask(true)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT)
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    this.stage.drawShapes(h, px)
    gl.bindVertexArray(null)
    gl.depthMask(true)
  }

  paint(target, {
    elements = null,
    mode = this.gl.TRIANGLES,
    alpha = 1,
    shade = 0,
    size = 0,
    line = 0,
    round = 0,
    tint = null,
    bold = 1,
    clip = [],
    both = false,
    also = {clip: [], both: false},
    wall = false,
    toward = 0,
    write = alpha === 1,
    hidden = false
  } = {}) {
    // Draw one of the buffers

    if (!target.count) {
      return
    }
    const {gl, paper: {w, h, px}} = this
    const {program, uniforms: u, instanced} = this.programs[target.kind]
    gl.useProgram(program)
    const matrix = [...this.view.matrix]
    for (let i = 0; i < 16; i += 4) {
      matrix[i] += this.shift[0] * 2 / w * matrix[i + 3]
      matrix[i + 1] += this.shift[1] * 2 / h * matrix[i + 3]
    }
    gl.uniformMatrix4fv(u.camera, false, matrix)
    gl.uniform3fv(u.eye || null, this.view.eye)
    gl.uniform2f(u.viewport || null, w, h)
    gl.uniform1f(u.px || null, px)
    gl.uniform1f(u.morph, this.morph)
    gl.uniform1f(u.alpha, alpha)
    if (u.table) {
      gl.uniform1i(u.table, 1)
      gl.uniform1f(u.steps, this.steps)
    }
    gl.uniform1f(u.shade || null, shade)
    gl.uniform1f(u.size || null, size * px)
    gl.uniform1f(u.width || null, line * px)
    gl.uniform1f(u.round || null, round)
    gl.uniform1f(u.bold || null, bold)
    gl.uniform4fv(u.tint || null, tint || [0, 0, 0, 0])
    const [cut, other] = clip
    const flat = c => c?.slice(0, 4) || [0, 0, 0, 1]
    gl.uniform4fv(u.cut || null, flat(cut))
    gl.uniform4fv(u.other || null, flat(other))
    gl.uniform1f(u.both || null, both ? 1 : 0)
    const [outer, last] = also.clip
    gl.uniform4fv(u.outer || null, flat(outer))
    gl.uniform4fv(u.last || null, flat(last))
    gl.uniform1f(u.either || null, also.both ? 1 : 0)
    gl.uniform4fv(u.tubes || null, [cut, other, outer, last].map(c => c?.[4] || 0))
    gl.uniform3fv(u.hub || null, [cut, other, outer, last].find(c => c?.[4])?.slice(5) || [0, 0, 1])
    gl.uniform1f(u.wall || null, wall ? 1 : 0)
    gl.uniform1f(u.toward || null, toward)
    gl.depthMask(write && !hidden)
    gl.depthFunc(hidden ? gl.GREATER : gl.LEQUAL)
    gl.bindVertexArray(target.vao)
    if (elements) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements.buffer)
      gl.drawElements(mode, elements.count, gl.UNSIGNED_INT, 0)
    } else if (instanced) {
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, target.count)
    } else {
      gl.drawArrays(mode, 0, target.count)
    }
  }

  confirm(space = 'srgb') {
    // Browsers ignore color spaces that they don't support, and then every color would be wrong
    const {display} = this.scene
    if (space !== display) {
      throw new Error(`This browser cannot draw in ${display}, use a Chromium based one or set display to srgb`)
    }
  }

  backdrop() {
    return this.background ? css(this.background, this.scene.display) : gray(THEMES[this.scene.theme].back)
  }

  image() {
    // Draw the scene at the size it asks for, smoothing it by drawing it larger than needed

    const {size: [width, height], scale, display} = this.scene
    this.settle()
    const extra = Math.max(width, height) * scale * 2 <= this.gl.getParameter(this.gl.MAX_RENDERBUFFER_SIZE) ? 2 : 1
    this.draw(width, height, scale * extra)
    while (this.refine()) {
      // Keep going until it is as smooth as it gets
    }
    const target = document.createElement('canvas')
    target.width = Math.round(width * scale)
    target.height = Math.round(height * scale)
    const pen = target.getContext('2d', {colorSpace: display})
    this.confirm(pen.getContextAttributes?.().colorSpace)
    pen.imageSmoothingQuality = 'high'
    pen.fillStyle = this.backdrop()
    pen.fillRect(0, 0, target.width, target.height)
    for (const layer of [this.under, this.canvas, this.over]) {
      pen.drawImage(layer, 0, 0, target.width, target.height)
    }
    return new Promise((resolve, reject) => {
      target.toBlob(blob => blob ? resolve(blob) : reject(new Error('The image could not be created')), 'image/png')
    })
  }

  // ---- Picking ----

  pick(x, y) {
    // Find what is at a position
    return this.moving ? null : this.stage.pick(x, y)
  }
}
