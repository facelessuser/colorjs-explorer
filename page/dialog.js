// Ask something on top of everything else, which can't be used until there is an answer.

const $ = id => document.getElementById(id)

// The last question, while it fades away
let fading = null

async function leave(dialog, form) {
  form.inert = true
  dialog.classList.add('leaving')
  // There are none if someone prefers less motion
  await Promise.allSettled(dialog.getAnimations({subtree: true}).map(a => a.finished))
  dialog.classList.remove('leaving')
  form.inert = false
  dialog.close()
}

export async function askName({title, name, label = 'Name', about, action, first = null, other = ''}, use) {
  // Get what `use` makes of the name, or nothing if there is none after all. It gets the name, and what was agreed to. If
  // there is something to agree to first, it has a `problem`, the `action` that agrees, and what to have `agreed` to then.
  // Anything that it fails with is shown, so that the name can be changed. `first` is a problem that is there already.
  // Without a name at all, it is only about whether to do something. If there is something `other` to do, its button gets
  // 'other'.

  await fading
  const dialog = $('dialog')
  if (dialog.open) {
    return ''
  }
  const [form, box, submit, problem] = ['dialog-form', 'dialog-name', 'dialog-submit', 'dialog-problem'].map($)
  const named = name !== undefined
  let agreed = null
  let busy = false

  const usable = () => { submit.disabled = busy || (named && !box.value.trim()) }
  const tell = (found = {}) => {
    problem.textContent = found.problem || ''
    submit.textContent = found.action || action
    agreed = found.agreed || null
    usable()
  }

  $('dialog-title').textContent = title
  $('dialog-about').textContent = about
  $('dialog-label').hidden = box.hidden = !named
  $('dialog-label').textContent = label
  box.value = name ?? ''
  $('dialog-other').hidden = !other
  $('dialog-other').textContent = other
  tell(first || {})

  return new Promise(resolve => {
    let over = false
    const finish = result => {
      if (over) {
        return
      }
      over = true
      // Whoever asked doesn't have to wait until it is gone
      resolve(result)
      fading = leave(dialog, form)
    }
    const cancel = () => busy || finish('')

    // It was agreed to replace that file, and not another one
    box.oninput = () => tell()
    form.onsubmit = async e => {
      e.preventDefault()
      const wanted = box.value.trim()
      if (busy || over || (named && !wanted)) {
        return
      }
      busy = true
      box.readOnly = true
      usable()
      const found = await use(wanted, agreed).catch(error => ({problem: error.message}))
      busy = box.readOnly = false
      if (found.problem) {
        tell(found)
      } else {
        finish(found.done)
      }
    }
    $('dialog-cancel').onclick = cancel
    $('dialog-other').onclick = () => busy || finish('other')
    dialog.oncancel = e => {
      e.preventDefault()
      cancel()
    }
    // Browsers can insist on closing it. This is told late, so it may be about the question before.
    dialog.onclose = () => dialog.open || finish('')

    dialog.showModal()
    if (!named) {
      // Nothing is lost by accident
      $('dialog-cancel').focus()
      return
    }
    // Everything but the folder and the extension is what is most likely to change
    const start = name.search(/[^\\/]*$/)
    const end = name.lastIndexOf('.')
    box.focus()
    box.setSelectionRange(start, end > start ? end : name.length)
  })
}

export function askSure(about) {
  // Get whether to do something, or 'other' if there is something else that can be done, and that is what is wanted
  return askName(about, async () => ({done: true}))
}
