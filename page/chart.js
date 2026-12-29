// Draws line charts: panels on top of each other that share what is across, below the colors that go with it

import {FONT, MONO, TAU, THEMES, angle, angleStep, clamp, contrast, css, gray, niceStep, rim, tidy} from '/common.js'

const nearest = (list, v) => {
  // Find the closest in a sorted list
  let [low, high] = [0, list.length - 1]
  while (high - low > 1) {
    const middle = (low + high) >> 1
    ;[low, high] = list[middle] < v ? [middle, high] : [low, middle]
  }
  return v - list[low] < list[high] - v ? low : high
}

// Luminance is better told apart by how many times brighter something is
const logarithm = v => Math.log10(Math.max(v, 1e-9))

function powers([lo, hi], count) {
  // Get values that are easy to read, about evenly spaced no matter how large they are
  const found = steps => {
    const list = []
    for (let n = Math.floor(lo); n <= hi; n++) {
      list.push(...steps.map(s => Number((s * 10 ** n).toPrecision(3))))
    }
    return list.filter(v => logarithm(v) >= lo - 1e-9 && logarithm(v) <= hi + 1e-9)
  }
  const choices = [[1, 2, 5], [1, 3], [1]].map(found)
  if (choices[0].length < 3) {
    // This close, it is about the same as if they were evenly spaced
    const [from, to] = [10 ** lo, 10 ** hi]
    const step = niceStep(to - from, count)
    return Array.from({length: Math.floor(to / step) - Math.ceil(from / step) + 1}, (_, i) => (Math.ceil(from / step) + i) * step)
  }
  return choices.find(c => c.length <= Math.max(2, count)) || choices.at(-1)
}

export class Chart {
  constructor(renderer) {
    this.renderer = renderer
    this.padding = 0
    this.frame = null
  }

  reset() {
    this.frame = null
  }

  // ---- Fitting it to a size ----

  get chart() {
    return this.renderer.chart
  }

  get tied() {
    // Whether both axes have the same scale unless they are stretched
    return this.chart.equal
  }

  get equal() {
    const {stretch, x, y} = this.renderer.scene.plane
    return this.tied && !(stretch && (x || y))
  }

  paint(color, series) {
    // Get the color of a curve, which is either its own or tells what it belongs to
    const {theme, display} = this.renderer.scene
    const own = color || this.chart.palette[series]
    return own ? css(own, display) : gray(series === null ? THEMES[theme].text : THEMES[theme].muted)
  }

  extent({least, range, zero}, curves, dots) {
    // Get the values that a panel shows
    if (range) {
      return range
    }
    let [low, high] = [Infinity, -Infinity]
    for (const {y} of [...curves, {y: dots.map(d => d.y)}]) {
      for (const v of y) {
        if (v !== null) {
          low = Math.min(low, v)
          high = Math.max(high, v)
        }
      }
    }
    if (low > high) {
      return [0, least]
    }
    if (zero) {
      low = Math.min(low, 0)
      high = Math.max(high, 0)
    }
    // Don't make something out of nothing
    const extra = Math.max((high - low) * 0.08, (least - (high - low)) / 2)
    return [low - extra, high + extra]
  }

  refit() {
    // Take on another range before it is drawn
    if (this.frame) {
      const {width, height} = this.renderer.view
      this.prepare(width, height)
    }
  }

  prepare(width, height) {
    const {chart, renderer: {scene: {plane}}} = this
    const pen = this.renderer.under.getContext('2d')
    pen.font = `13px ${FONT}`
    // Strips are named next to them if that is all there is to tell what they are
    const beside = chart.beside ? Math.max(0, ...chart.strips.map(s => pen.measureText(s.label).width)) + 65 : 0
    const [left, right] = [Math.max(72, Math.min(beside, width * 0.4)), 28]
    this.renderer.view = {width, height}
    const w = Math.max(20, width - left - right)
    let x = this.scaled(plane.x || chart.x.range, chart.x.log)

    // What is above the panels: names, and colors
    let top = 76
    pen.font = `13px ${FONT}`
    this.keys = []
    // Curves with colors of their own may be lost on the page, so what names them is on the same as they are
    const pad = this.renderer.board(1).fill && chart.keys.some(k => k.color) ? 10 : 0
    const above = top
    top += pad * 0.6
    let across = left + pad
    for (const key of chart.keys) {
      const size = pen.measureText(key.label).width + 46
      if (across > left + pad && across + size > left + w) {
        across = left + pad
        top += 19
      }
      this.keys.push({...key, at: [across, top + 7]})
      across += size
    }
    this.plate = pad ? [above, top + 14 + pad * 0.6 - above] : null
    top += chart.keys.length ? 25 + pad * 0.6 : 0
    this.strips = chart.strips.map(strip => {
      const at = top + (strip.label && !chart.beside ? 20 : 0)
      const tall = chart.beside ? 16 : 11
      top = at + tall + (chart.beside ? 8 : 11)
      return {...strip, at, tall}
    })

    const count = chart.panels.length
    const gap = 32
    const h = Math.max(10, (height - 60 - top - gap * count) / Math.max(1, count))
    this.panels = chart.panels.map((panel, i) => {
      const curves = chart.curves.filter(c => c.panel === i)
      const dots = chart.dots.filter(d => d.panel === i)
      return {
        ...panel,
        curves,
        dots,
        guides: chart.guides.filter(g => g.panel === i),
        top: top + gap + i * (h + gap),
        h,
        // Several panels have nothing in common that could be zoomed
        y: this.scaled(count === 1 && plane.y || this.extent(panel, curves, dots), panel.log)
      }
    })
    const first = this.panels[0]
    if (this.equal) {
      // Slopes should look as steep as they are
      const unit = Math.max((x[1] - x[0]) / w, (first.y[1] - first.y[0]) / h)
      const around = ([a, b], size) => [(a + b - unit * size) / 2, (a + b + unit * size) / 2]
      x = around(x, w)
      first.y = around(first.y, h)
    }
    this.frame = {left, top: first.top, w, h: height - 60 - first.top, x, y: count === 1 ? first.y : [0, 1]}
  }

  scaled(range, log) {
    return log ? range.map(logarithm) : range
  }

  typed(x, y) {
    // Get ranges as they would be typed
    const back = (range, log) => log && range ? range.map(v => 10 ** clamp(v, -8, 12)) : range
    return [back(x, this.chart.x.log), back(y, this.chart.panels[0].log)]
  }

  across(v) {
    const {left, w, x} = this.frame
    return left + ((this.chart.x.log ? logarithm(v) : v) - x[0]) / (x[1] - x[0]) * w
  }

  at(px, py) {
    const {left, top, w, h, x, y} = this.frame
    return [x[0] + (px - left) / w * (x[1] - x[0]), y[0] + (top + h - py) / h * (y[1] - y[0])]
  }

  // ---- Drawing ----

  drawShapes() {
    // Lines are drawn along with the text, which is already smooth
  }

  drawText(px) {
    const {renderer, chart, frame: {left, w, x}} = this
    const {scene} = renderer
    const theme = THEMES[scene.theme]
    const pen = renderer.pen(renderer.under, px)
    renderer.drawNames(renderer.pen(renderer.over, px))
    const write = (text, tx, ty, align, font, color = theme.text) => {
      pen.font = font
      pen.textAlign = align
      pen.fillStyle = gray(color)
      pen.fillText(text, tx, ty)
    }
    const small = `12px ${MONO}`
    write(chart.name, 24, scene.title ? 58 : 34, 'left', small, theme.muted)

    const key = (label, color, dash, kx, ky) => {
      pen.strokeStyle = color
      pen.lineWidth = 4
      pen.setLineDash(dash ? [6, 4] : [])
      pen.beginPath()
      pen.moveTo(kx, ky)
      pen.lineTo(kx + 22, ky)
      pen.stroke()
      pen.setLineDash([])
      write(label, kx + 29, ky, 'left', `13px ${FONT}`)
    }
    if (this.plate) {
      const [from, tall] = this.plate
      pen.fillStyle = renderer.board(1).fill
      pen.fillRect(left, from, w, tall)
    }
    this.keys.forEach(({label, color, series = null, dash, casing, at}) => {
      // The casing has the same gaps as the line
      pen.setLineDash(dash ? [6, 4] : [])
      this.case(pen, casing && color, 4, () => {
        pen.moveTo(at[0], at[1])
        pen.lineTo(at[0] + 22, at[1])
      })
      key(label, this.paint(color, series), dash, ...at)
    })
    this.strips.forEach(({label, series, x: xs, colors, outside, at, tall}) => {
      if (label && chart.beside && series === null) {
        // Only names what is next to it
        write(label, left - 12, at + tall / 2, 'right', `13px ${FONT}`)
      } else if (label && chart.beside) {
        pen.font = `13px ${FONT}`
        key(label, this.paint(null, series), series < 0, left - 41 - pen.measureText(label).width, at + tall / 2)
      } else if (label) {
        key(label, this.paint(null, series), false, left, at - 11)
      }
      pen.save()
      pen.beginPath()
      pen.rect(left, at, w, tall + 5)
      pen.clip()
      xs.forEach((v, i) => {
        // Every color reaches halfway to the next, and a bit further to not leave a seam
        const [from, to] = [xs[i - 1] ?? v, xs[i + 1] ?? v].map(o => this.across((v + o) / 2))
        if (colors[i]) {
          pen.fillStyle = css(colors[i], scene.display)
          pen.fillRect(from, at, to - from + (i < xs.length - 1 && colors[i + 1] ? 0.7 : 0), tall)
        }
        if (outside?.[i]) {
          pen.fillStyle = gray(theme.text)
          pen.fillRect(from, at + tall + 2, to - from + 0.3, 2)
        }
      })
      pen.restore()
    })

    const ticks = ([lo, hi], count, step = niceStep(hi - lo, count)) => Array.from(
      {length: Math.max(0, Math.floor(hi / step + 1e-6) - Math.ceil(lo / step - 1e-6) + 1)},
      (_, n) => Number(((Math.ceil(lo / step - 1e-6) + n) * step).toPrecision(12))
    )
    const wide = (x[1] - x[0]) / Math.max(2, w / 80)
    const along = chart.x.log ?
      powers(x, w / 60) :
      ticks(x, Math.max(2, w / 80), chart.x.turn ? angleStep(wide, chart.x.turn) : undefined)
    // Low panels still need more than a single value
    const room = chart.beside ? 26 : 45
    this.panels.forEach(({name, note, turn: whole, log, top, h, y, curves, dots, guides}) => {
      const up = v => top + h - ((log ? logarithm(v) : v) - y[0]) / (y[1] - y[0]) * h
      const span = (y[1] - y[0]) / Math.max(2, h / room)
      const values = log ?
        powers(y, h / room) :
        ticks(y, Math.max(2, h / (this.equal ? 80 : room)), whole ? angleStep(span, whole) : undefined)
      write(name, left, top - 13, 'left', `700 14px ${MONO}`)
      if (note) {
        write(note, left + pen.measureText(name).width + 14, top - 13, 'left', small, theme.muted)
      }
      const {fill, grid, alpha, line} = renderer.board(0.18)
      if (fill) {
        pen.fillStyle = fill
        pen.fillRect(left, top, w, h)
      }
      pen.strokeStyle = grid
      pen.globalAlpha = alpha
      pen.lineWidth = line
      pen.beginPath()
      along.forEach(v => {
        pen.moveTo(this.across(v), top)
        pen.lineTo(this.across(v), top + h)
      })
      values.forEach(v => {
        pen.moveTo(left, up(v))
        pen.lineTo(left + w, up(v))
      })
      pen.stroke()
      pen.globalAlpha = 1
      pen.lineWidth = 1
      pen.strokeStyle = gray(theme.muted)
      if (!fill) {
        pen.strokeRect(left, top, w, h)
      }
      values.forEach(v => write(whole ? angle(v, whole) : tidy(v), left - 9, up(v), 'right', small, theme.muted))

      pen.save()
      pen.beginPath()
      pen.rect(left, top, w, h)
      pen.clip()
      pen.lineJoin = 'round'
      const labels = []
      for (const {points: [[ax, ay], [bx, by]], series, width, label} of guides) {
        pen.setLineDash([width * 3, width * 2])
        pen.strokeStyle = this.paint(null, series ?? 0)
        pen.lineWidth = width
        pen.beginPath()
        // Those without a position go from one side to the other
        const [fx, tx] = [ax === null ? left : this.across(ax), bx === null ? left + w : this.across(bx)]
        const [fy, ty] = [ay === null ? top : up(ay), by === null ? top + h : up(by)]
        pen.moveTo(fx, fy)
        pen.lineTo(tx, ty)
        pen.stroke()
        pen.setLineDash([])
        if (label) {
          // Next to the line, on the side with room for it
          pen.font = small
          const size = pen.measureText(label).width + 14
          const past = fx === tx && fx + size > left + w
          const from = past ? fx - size : fx
          // Those that would be on top of each other are, one after another, above the last
          const close = labels.filter(([a, b]) => a < from + size && from < b).map(([, , v]) => v - 16)
          const ly = fx === tx ? Math.min(top + h - 12, ...close) : fy - 10
          if (fx === tx) {
            labels.push([from, from + size, ly])
          }
          write(label, fx + (past ? -7 : 7), ly, past ? 'right' : 'left', small, theme.muted)
        }
      }
      for (const {x: xs, y: ys, color, series, dash, width, casing, turns: [turn, all] = [0, 1]} of curves) {
        const trace = () => {
          let drawing = false
          ys.forEach((v, i) => {
            if (v !== null) {
              pen[drawing ? 'lineTo' : 'moveTo'](this.across(xs[i]), up(v))
            }
            drawing = v !== null
          })
        }
        // Those that are the same take turns
        pen.setLineDash(dash ? [width * 3, width * 2] : all > 1 ? [12, 12 * (all - 1)] : [])
        pen.lineDashOffset = -12 * turn
        this.case(pen, casing && color, width, trace)
        pen.strokeStyle = this.paint(color, series)
        pen.lineWidth = width
        pen.beginPath()
        trace()
        pen.stroke()
        pen.setLineDash([])
        pen.lineDashOffset = 0
      }
      pen.restore()
      // Dots at the edge are drawn whole
      for (const {x: dx, y: dy, color, series, size, pull} of dots) {
        const [cx, cy] = [this.across(dx), up(dy)]
        if (cx < left - 1 || cx > left + w + 1 || cy < top - 1 || cy > top + h + 1) {
          continue
        }
        pen.beginPath()
        pen.arc(cx, cy, size / 2, 0, TAU)
        pen.strokeStyle = gray(theme.back)
        pen.lineWidth = 5
        pen.stroke()
        pen.strokeStyle = gray(theme.text)
        pen.lineWidth = 2
        pen.stroke()
        // The points that pull at a curve are not on it
        pen.fillStyle = this.paint(color, pull ? series ?? 0 : null)
        pen.fill()
      }
    })

    const {top, h} = this.panels[this.panels.length - 1]
    along.forEach(v => write(chart.x.turn ? angle(v, chart.x.turn) : tidy(v), this.across(v), top + h + 16, 'center', small, theme.muted))
    write(chart.x.name, left + w / 2, top + h + 40, 'center', `700 14px ${MONO}`)
    if (!chart.curves.length) {
      const [first] = this.panels
      write(chart.empty, left + w / 2, first.top + first.h / 2, 'center', `14px ${FONT}`, theme.muted)
    }
  }

  edge(color) {
    // Get the color for the edge of a line if its own would be lost in the background
    const {theme, display} = this.renderer.scene
    const {back} = THEMES[theme]
    return color && contrast(color, [back, back, back]) < 2 ? css(rim(color, display), display) : null
  }

  case(pen, color, width, trace) {
    const edge = this.edge(color)
    if (edge) {
      pen.strokeStyle = edge
      pen.lineWidth = width + 1.5
      pen.beginPath()
      trace()
      pen.stroke()
    }
  }

  // ---- Picking ----

  pick(px, py) {
    // Find the value of every curve that is above or below

    const {chart, panels, frame: {left, top, w, h}} = this
    if (px < left || px > left + w || py < top || py > top + h || !chart.curves.length) {
      return null
    }
    const [v] = this.at(px, py)
    const rows = new Map()
    let spot = 0
    chart.curves.forEach(({panel, x, y, label, color, series, casing, row}) => {
      const i = nearest(x, chart.x.log ? 10 ** v : v)
      spot = x[i]
      if (!rows.has(row)) {
        rows.set(row, {label, color: this.paint(color, series), edge: this.edge(casing && color), values: panels.map(() => '')})
      }
      const {turn} = panels[panel]
      const short = y[i] === null ? 0 : Number(y[i].toPrecision(4))
      rows.get(row).values[panel] = y[i] === null ? 'none' : turn ? angle(short, turn) : tidy(short)
    })
    return {
      readout: {
        title: chart.x.turn ? angle(spot, chart.x.turn) : `${tidy(chart.x.log ? Number(spot.toPrecision(4)) : spot)}${chart.x.unit}`,
        names: panels.length > 1 ? panels.map(p => p.name) : [],
        rows: [...rows.values()]
      },
      line: [clamp(this.across(spot), left, left + w), top, h]
    }
  }
}
