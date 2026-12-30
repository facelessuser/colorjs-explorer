// A color picker for everything that takes a color. What is typed is still what counts, this only helps with typing it.

import {clamp, css} from '/common.js'

// What to start from if there is no color yet
const START = 'orange'
const GAP = 8

const split = text => text.split(';')
const round = v => Number(v.toPrecision(5))

function filled(box) {
  // Which parts of a list are not empty
  const parts = split(box.value)
  return [...parts.keys()].filter(i => parts[i].trim())
}

function make(tag, properties = {}, ...children) {
  const e = Object.assign(document.createElement(tag), properties)
  e.append(...children)
  return e
}

function pace([, low, high]) {
  // Steps that are small, but still easy to read
  return 10 ** Math.floor(Math.log10((high - low) / 200))
}

function within([, low, high, hue], value) {
  // Bring a value into the range of its slider, a hue being the same one after a full turn
  if (hue && value !== high) {
    return ((value - low) % (high - low) + high - low) % (high - low) + low
  }
  return clamp(value, low, high)
}

export class Picker {
  constructor({channels, ask, looks, space, marked}) {
    // - `channels`: the name, lowest, and highest value of every channel of every space, and whether it is a hue
    // - `ask`: gets an answer from the server
    // - `looks`: gets what decides how colors are shown
    // - `space`: gets the space to start with if there is no color yet
    // - `marked`: called when another color of a list is picked

    Object.assign(this, {channels, ask, looks, space, marked})
    this.box = null
    this.part = 0
    this.color = null
    // Only the latest answer is of interest
    this.latest = 0
    this.wanted = null
    // What is still going to be written
    this.work = null

    this.sample = make('i')
    this.text = make('output')
    this.about = make('p')
    this.take = make('button', {type: 'button', textContent: 'Use this color', hidden: true})
    this.select = make('select', {ariaLabel: 'Color space'}, ...Object.keys(channels).map(n => new Option(n, n)))
    this.rows = make('div', {className: 'rows'})
    this.element = make(
      'div', {id: 'picker', hidden: true, inert: true},
      make('header', {}, this.sample, this.text), this.take, this.select, this.rows, this.about
    )
    this.element.setAttribute('role', 'dialog')
    this.element.ariaLabel = 'Color picker'
    document.body.append(this.element)
    this.select.onchange = () => this.convert(this.select.value)
    this.take.onclick = () => {
      // This is gone once there is a color, but the keyboard should still be in here
      this.select.focus()
      this.commit(false)
    }

    const inside = target => this.element.contains(target) || this.box?.parentElement.contains(target)
    for (const name of ['pointerdown', 'focusin']) {
      window.addEventListener(name, e => {
        if (this.opened && !inside(e.target)) {
          this.close()
        }
      }, true)
    }
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.opened) {
        e.preventDefault()
        this.close()
        this.box.focus()
      }
    })
    window.addEventListener('scroll', () => this.place(), true)
    window.addEventListener('resize', () => this.place())
  }

  get opened() {
    return !this.element.hidden
  }

  attach(box) {
    // Open it for a box when it is clicked, and follow what is typed
    const under = () => box.dataset.several ? split(box.value.slice(0, box.selectionStart)).length - 1 : 0
    box.addEventListener('click', () => this.open(box, under()))
    box.addEventListener('input', () => {
      if (this.picks(box) && !this.writing) {
        this.part = under()
        this.read()
      }
    })
    box.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        this.open(box, under())
        this.select.focus()
      }
    })
  }

  picks(box, n = null) {
    // Whether it is open for a box, or for one of the colors in it
    if (!this.opened || this.box !== box || n === null) {
      return this.opened && this.box === box
    }
    return filled(box)[n] === this.part
  }

  pick(box, n) {
    // Open it for one of the colors in a box, not counting those that are empty
    this.open(box, box.dataset.several ? filled(box)[n] : 0)
  }

  open(box, part) {
    if (this.opened && this.box === box && this.part === part) {
      return
    }
    this.box = box
    this.part = part
    this.element.hidden = this.element.inert = false
    // What is shown is still about the last one
    this.take.hidden = true
    this.read()
    this.place()
  }

  close() {
    // While it fades away, there is nothing to use anymore
    this.element.hidden = this.element.inert = true
    this.latest++
    this.marked()
  }

  follow() {
    // Controls can be made again at any time, in which case there is another box for the same color
    if (!this.box || this.box.isConnected) {
      this.where = this.box && this.find(this.box)
      return
    }
    const {section, at, count} = this.where || {}
    const boxes = section ? [...section.querySelectorAll('.tint input')] : []
    if (boxes.length !== count) {
      this.close()
      this.box = null
      return
    }
    const {value} = this.box
    this.box = boxes[at]
    if (this.opened) {
      this.place()
      if (this.box.value !== value) {
        this.read()
      }
    }
  }

  find(box) {
    const section = box.closest('#layers, #cut, #drawing')
    const boxes = [...section.querySelectorAll('.tint input')]
    return {section, at: boxes.indexOf(box), count: boxes.length}
  }

  place() {
    // Next to the controls, so that none of them are covered, unless there is no room
    if (!this.opened || !this.box?.isConnected) {
      return
    }
    const box = this.box.getBoundingClientRect()
    const {offsetWidth: width, offsetHeight: height} = this.element
    const {innerWidth, innerHeight} = window
    const beside = this.box.closest('#panel').getBoundingClientRect().left - width - GAP
    let left = beside
    let {top} = box
    if (beside < GAP) {
      left = box.right - width
      top = box.bottom + GAP + height > innerHeight ? box.top - height - GAP : box.bottom + GAP
    }
    Object.assign(this.element.style, {
      left: `${clamp(left, 0, Math.max(0, innerWidth - width))}px`,
      top: `${clamp(top, GAP, Math.max(GAP, innerHeight - height - GAP))}px`
    })
  }

  async answer(request) {
    // Get everything there is to show, unless something else was asked for in the meantime
    const id = ++this.latest
    const found = await this.ask('/pick', {...request, scene: this.looks()})
    return id === this.latest ? found : null
  }

  async read() {
    // Show the color that is typed. If it isn't one, start from what is there.
    this.marked()
    const text = (split(this.box.value)[this.part] || '').trim()
    let note = 'Nothing is set yet, use this color or move a slider'
    if (text) {
      try {
        const found = await this.answer({text})
        if (found) {
          this.show(found, text)
        }
        return
      } catch {
        note = 'This is not a recognized color'
      }
    }
    try {
      const found = await this.answer({text: START, to: this.last || this.space()})
      if (found) {
        this.show(found, '', note)
      }
    } catch (e) {
      this.fail(e)
    }
  }

  async convert(to) {
    // Show the same color in another space. Nobody changed it, so there is nothing to write.
    await this.work
    this.last = to
    const {space, coords, alpha} = this.color
    try {
      const found = await this.answer({space, coords, alpha, to})
      if (found) {
        this.show(found, this.text.textContent, this.note)
      }
    } catch (e) {
      this.fail(e)
    }
  }

  fail(e) {
    this.about.textContent = e.message
  }

  show(found, text, note = '') {
    // Bring all the controls up to date
    const {space, coords, alpha, rgb, outside, tracks} = found
    const {display, fit} = this.looks()
    this.color = {space, coords, alpha}
    this.note = note
    if (this.rows.dataset.space !== space) {
      this.build(space)
    }
    this.select.value = space
    this.text.textContent = text
    if (this.take.hidden !== !note) {
      this.take.hidden = !note
      this.place()
    }
    this.sample.style.setProperty('--shown', css(rgb, display, alpha))
    this.about.textContent = note || (outside ? `Outside ${display}, mapped with ${fit}` : '')
    this.sliders.forEach(({channel, range, number}, i) => {
      const value = i < coords.length ? coords[i] : alpha
      // There is nothing to see in a range that a value isn't in, but the number says what it is
      range.value = within(channel, value ?? 0)
      if (document.activeElement !== number) {
        number.value = value === null ? '' : round(value)
      }
      const colors = i < coords.length ? tracks[i].map(c => c ? css(c, display) : 'transparent') :
        [css(rgb, display, 0), css(rgb, display)]
      range.style.setProperty('--track', `linear-gradient(to right, ${colors.join(', ')})`)
    })
  }

  build(space) {
    // Every space has channels of its own
    this.rows.dataset.space = space
    this.sliders = [...this.channels[space], ['alpha', 0, 1, false]].map((channel, i) => {
      const [name, min, max] = channel
      const step = pace(channel)
      const range = make('input', {type: 'range', min, max, step, ariaLabel: name})
      const number = make('input', {type: 'number', step: 'any', placeholder: 'none', ariaLabel: `Value of ${name}`})
      range.oninput = () => this.slide(i, Number(range.value), true)
      range.onchange = () => this.slide(i, Number(range.value), false)
      number.onchange = () => {
        // Any value is fine here, and hues of grays don't have one
        const value = number.value === '' ? null : Number(number.value)
        this.set(i, i < this.color.coords.length ? value : clamp(value ?? 1, 0, 1), false)
      }
      return {channel, range, number}
    })
    this.rows.replaceChildren(...this.sliders.flatMap(({channel: [name], range, number}) => {
      return [make('span', {textContent: name}), range, number]
    }))
    this.place()
  }

  slide(i, value, dragging) {
    // Whatever is too far out for the sliders is brought in as soon as one of them is used
    const {coords} = this.color
    this.color.coords = coords.map((v, n) => v === null ? null : within(this.sliders[n].channel, v))
    this.set(i, Number(value.toPrecision(6)), dragging)
  }

  set(i, value, dragging) {
    const {space, coords, alpha} = this.color
    const all = [...coords, alpha]
    all[i] = value
    this.color = {space, coords: all.slice(0, -1), alpha: all.at(-1)}
    this.commit(dragging)
  }

  commit(dragging) {
    // Have the current color written
    this.last = this.color.space
    this.wanted = {...this.color, box: this.box, part: this.part, dragging}
    this.work ??= this.write()
  }

  async write() {
    // One after another, skipping those that are already out of date, so that it keeps up with what is dragged
    try {
      while (this.wanted) {
        const {box, part, dragging, ...color} = this.wanted
        this.wanted = null
        const id = ++this.latest
        const found = await this.ask('/pick', {...color, scene: this.looks()})
        if (id === this.latest && !this.wanted) {
          this.show(found, found.text)
        }
        // If the box was made again while waiting, the new one is where it goes
        this.type(box.isConnected ? box : this.box || box, part, found.text, dragging)
      }
    } catch (e) {
      this.fail(e)
    } finally {
      this.work = null
    }
  }

  type(box, part, text, dragging) {
    // Put a color where it would be typed, leaving everything around it as it is
    const parts = split(box.value)
    const [before] = parts[part]?.match(/^\s*/) || []
    parts[part] = `${before || (part ? ' ' : '')}${text}`
    box.value = parts.join(';')
    this.writing = true
    box.dispatchEvent(new Event('input', {bubbles: true}))
    box.dispatchEvent(new CustomEvent('change', {bubbles: true, detail: {dragging}}))
    this.writing = false
  }
}
