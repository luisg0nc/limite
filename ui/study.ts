// The Study panel: the values of a study.json a person may change without asking the agent (each load's size, a force's
// way, the safety factor, the mesh's size, the print settings the study says), as controls with their units, and what
// it is of as plain facts. A change is staged: nothing is written until Apply, whose press asks the main side to have
// the app write the file (`studyApply`), and the study then builds again. The panel follows the file: when it changes
// outside (the agent, an editor, a Go back) the controls show the new values, and what the person staged that still
// differs stays staged. On a MOLDA before 1.3 the app changes no source for a toolkit, and the values are only shown.

import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { type Field, fileValue, formOf, meshCost, type Staged, stagingOf, type StudyForm } from '../main/studyEdit'
import type { StudySource } from '../main/window'

const CSS = `
.limite-study {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--ink);
  font-family: var(--font-ui);
}
.limite-study p {
  margin: 0;
}
.limite-study fieldset {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.limite-study legend {
  padding: 0;
  margin-bottom: 8px;
  color: var(--ink);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.limite-fields {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(128px, 1fr));
  gap: 10px 12px;
}
.limite-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.limite-field .molda-field {
  width: 100%;
  min-width: 0;
}
.limite-field input.molda-field {
  padding: 0 10px;
}
.limite-field select.molda-field {
  padding: 0 6px;
}
.limite-unit {
  display: flex;
  align-items: center;
  gap: 6px;
}
.limite-unit .molda-field {
  flex: 1;
}
.limite-unit > span {
  flex: none;
  min-width: 2em;
  color: var(--muted);
  font-weight: 400;
}
.limite-staged .limite-name::before {
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-right: 6px;
  border-radius: 50%;
  background: var(--accent);
  vertical-align: 1px;
  content: '';
}
.limite-was {
  color: var(--muted);
  font-size: 12px;
}
.limite-wrong {
  color: var(--fail);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.limite-facts {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.limite-quiet {
  color: var(--muted);
}
.limite-apply {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.limite-presses {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.limite-study dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 12px;
  margin: 0;
}
.limite-study dt {
  color: var(--muted);
}
.limite-study dd {
  margin: 0;
  overflow-wrap: anywhere;
}
`

/** Words with each number held to its unit, so that no line breaks between them. */
const held = (words: string): string => words.replace(/(\d) (N|mm|MPa|s|%)(?=[\s.,;:)]|$)/g, '$1\u00a0$2')

/** What the panel says once the app has written the person's change. */
export const WRITTEN = 'Written. The study builds again.'
export const OLDER = 'Changing these here needs MOLDA 1.3 or later.'

function mount(host: UiHost, el: HTMLElement, ctx: ViewContext): () => void {
  const doc = el.ownerDocument
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, words = '', className = ''): HTMLElementTagNameMap[K] => {
    const made = doc.createElement(tag)
    if (words) made.textContent = words
    if (className) made.className = className
    return made
  }
  const body = make('div', '', 'limite-study')
  el.replaceChildren(make('style', CSS), body)
  const item = ctx.item.id
  const say = (words: string): void => void body.replaceChildren(make('p', words, 'limite-quiet'))

  if (ctx.compare) {
    say("A side of Compare shows the result alone: change the study on its own page.")
    return () => void el.replaceChildren()
  }

  let mounted = true
  /** The file as last read, and its form. */
  let source: StudySource | null = null
  let form: StudyForm | null = null
  /** What the person left in each control, by field id: kept across reads of the file while it still differs. */
  let staged: Staged = {}
  /** The words of the last press, until something else is staged. */
  let told: { words: string; failed: boolean } | null = null
  /** While Apply's answer is awaited. */
  let applying = false
  /** Each read counts it up: an answer to an earlier one is let be. */
  let turn = 0

  /** The controls drawn for the file as it is, by field id, and what `update` sets on them. */
  let controls = new Map<string, { wrap: HTMLElement; input: HTMLInputElement | HTMLSelectElement; was: HTMLElement; wrong: HTMLElement }>()
  let line: HTMLElement | null = null
  let cost: HTMLElement | null = null
  let apply: HTMLButtonElement | null = null
  let reset: HTMLButtonElement | null = null
  let outcome: HTMLElement | null = null

  const idOf = (field: Field): string => `limite-study-${item}-${field.id.replace(/[^a-z0-9]+/gi, '-')}`

  function stage(field: Field, raw: string): void {
    staged = { ...staged, [field.id]: raw }
    told = null
    update()
  }

  function fieldOf(field: Field): HTMLElement {
    const wrap = make('div', '', 'limite-field')
    const label = make('label', '', 'molda-field-label')
    const id = idOf(field)
    let input: HTMLInputElement | HTMLSelectElement
    if (field.kind === 'choice') {
      const select = make('select', '', 'molda-field')
      for (const option of field.options) {
        const one = make('option', option.words)
        one.value = option.value
        if (option.value === '') one.disabled = true
        select.append(one)
      }
      select.addEventListener('change', () => stage(field, select.value))
      input = select
    } else {
      const text = make('input', '', 'molda-field')
      text.type = 'text'
      text.inputMode = 'decimal'
      text.autocomplete = 'off'
      text.spellcheck = false
      text.addEventListener('change', () => stage(field, text.value))
      // Enter stages what is typed, and never applies.
      text.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        stage(field, text.value)
      })
      if (field.value === null && field.fallback !== undefined) text.placeholder = String(field.fallback)
      input = text
    }
    input.id = id
    // Named outright: the label holds the field and its unit, which a reader would run together with its value.
    input.setAttribute('aria-label', field.kind === 'number' && field.unit ? `${field.label}, ${field.unit}` : field.label)
    input.value = staged[field.id] ?? fileValue(field)
    const was = make('p', '', 'limite-was')
    was.id = `${id}-was`
    const wrong = make('p', '', 'limite-wrong')
    wrong.id = `${id}-wrong`
    input.setAttribute('aria-describedby', `${was.id} ${wrong.id}`)
    // Every field has the column of a unit, empty for none, so that all of them end at one edge.
    const row = make('span', '', 'limite-unit')
    const unit = make('span', field.kind === 'number' ? field.unit : '')
    if (!unit.textContent) unit.setAttribute('aria-hidden', 'true')
    row.append(input, unit)
    label.append(make('span', field.label, 'limite-name'), row)
    wrap.append(label, was, wrong)
    controls.set(field.id, { wrap, input, was, wrong })
    return wrap
  }

  /** The values as plain facts, where nothing can be changed here. */
  function factsOf(fields: Field[]): HTMLElement {
    const list = make('dl')
    for (const field of fields) {
      const value = field.kind === 'choice' ? (field.options.find((one) => one.value === field.value)?.words ?? field.value) : fileValue(field)
      const unit = field.kind === 'number' && field.unit ? ` ${field.unit}` : ''
      list.append(make('dt', field.label), make('dd', `${value}${unit}${field.kind === 'number' && field.value === null ? ' (not set)' : ''}`))
    }
    return list
  }

  /** Draws the file's form anew, keeping the focus on the control it was on. */
  function draw(): void {
    if (!source || !form) return
    const focused = [...controls].find(([, one]) => one.input === doc.activeElement)?.[0]
    controls = new Map()
    line = cost = apply = reset = outcome = null
    if (form.unread !== undefined) return say(form.unread)
    const editable = source.sha256 !== undefined
    const parts: HTMLElement[] = []
    if (form.facts.length > 0) {
      const facts = make('div', '', 'limite-facts')
      facts.append(...form.facts.map((one) => make('p', one, 'limite-quiet')))
      parts.push(facts)
    }
    for (const group of form.groups) {
      const set = make('fieldset')
      set.append(make('legend', group.title))
      if (group.fields.length > 0) {
        if (editable) {
          const fields = make('div', '', 'limite-fields')
          fields.append(...group.fields.map(fieldOf))
          set.append(fields)
        } else set.append(factsOf(group.fields))
      }
      set.append(...group.facts.map((one) => make('p', one, 'limite-quiet')))
      parts.push(set)
    }
    if (editable) {
      const foot = make('div', '', 'limite-apply')
      line = make('p')
      line.id = `limite-study-${item}-line`
      cost = make('p', '', 'limite-quiet')
      const presses = make('div', '', 'limite-presses')
      apply = make('button', 'Apply', 'molda-button molda-button-ink')
      apply.type = 'button'
      apply.setAttribute('aria-describedby', line.id)
      apply.addEventListener('click', onApply)
      reset = make('button', 'Reset', 'molda-button')
      reset.type = 'button'
      reset.addEventListener('click', () => {
        staged = {}
        told = null
        for (const [id, one] of controls) {
          const field = form!.groups.flatMap((group) => group.fields).find((each) => each.id === id)!
          one.input.value = fileValue(field)
        }
        update()
      })
      presses.append(apply, reset)
      outcome = make('p')
      outcome.setAttribute('role', 'status')
      foot.append(line, cost, presses, outcome)
      parts.push(foot)
    } else parts.push(make('p', OLDER, 'limite-quiet'))
    body.replaceChildren(...parts)
    update()
    if (focused) controls.get(focused)?.input.focus()
  }

  /** Sets what the staged values come to on the controls drawn: marks, problems, the line and Apply. */
  function update(): void {
    if (!source || !form || !line || !apply || !reset || !outcome || !cost) return
    const staging = stagingOf(source.text, staged)
    const fields = form.groups.flatMap((group) => group.fields)
    for (const field of fields) {
      const one = controls.get(field.id)
      if (!one) continue
      const differs = staging.differs.includes(field.id)
      one.wrap.classList.toggle('limite-staged', differs)
      const now = field.kind === 'choice' ? (field.options.find((each) => each.value === field.value)?.words ?? field.value) : fileValue(field)
      one.was.textContent = differs ? `In the file: ${now}${field.kind === 'number' && field.value === null ? ' (not set)' : ''}` : ''
      one.was.hidden = !differs
      const wrong = staging.problems[field.id] ?? ''
      one.wrong.textContent = wrong
      one.wrong.hidden = wrong === ''
      if (wrong) one.input.setAttribute('aria-invalid', 'true')
      else one.input.removeAttribute('aria-invalid')
    }
    const wrongs = Object.keys(staging.problems).length + staging.other.length
    if (staging.differs.length === 0) line.textContent = 'Nothing staged. Change a value, then Apply.'
    else if (wrongs > 0) line.textContent = ['Apply is off until the marked value is one the study takes.', ...staging.other].join(' ')
    else line.textContent = held(`Will change: ${staging.said.join('; ')}.`)
    line.className = staging.differs.length === 0 ? 'limite-quiet' : ''
    const mesh = staging.changes.find((change) => change.path.length === 1 && change.path[0] === 'mesh_mm')
    cost.textContent = held(wrongs === 0 && mesh ? (meshCost(mesh.value as number, source.solved ?? null) ?? '') : '')
    cost.hidden = cost.textContent === ''
    apply.disabled = applying || staging.differs.length === 0 || wrongs > 0
    reset.disabled = applying || Object.keys(staged).length === 0
    outcome.textContent = told?.words ?? ''
    outcome.className = told?.failed ? 'limite-wrong' : 'limite-quiet'
    outcome.hidden = told === null
  }

  function onApply(): void {
    if (!source?.sha256 || applying) return
    const { changes, differs } = stagingOf(source.text, staged)
    if (differs.length === 0 || changes.length === 0) return
    // Called in the press itself, before anything is awaited: the app honours the write only from there.
    const asked = host.call<{ sha256: string }>('studyApply', { item, was: source.sha256, changes })
    applying = true
    update()
    asked.then(
      () => {
        applying = false
        staged = {}
        told = { words: WRITTEN, failed: false }
        if (mounted) void read()
      },
      (e: unknown) => {
        applying = false
        told = { words: e instanceof Error ? e.message : String(e), failed: true }
        // The file may have changed: it is read again, and what still differs stays staged.
        if (mounted) void read()
      }
    )
  }

  async function read(): Promise<void> {
    const mine = ++turn
    try {
      const now = await host.call<StudySource>('studySource', { item })
      if (!mounted || mine !== turn) return
      const same = source?.text === now.text && source.sha256 === now.sha256
      source = now
      // What was staged and is now the file's own is staged no more.
      form = formOf(now.text)
      const { differs } = stagingOf(now.text, staged)
      staged = Object.fromEntries(Object.entries(staged).filter(([id]) => differs.includes(id)))
      if (same && controls.size > 0) update()
      else draw()
    } catch (e) {
      if (mounted && mine === turn) {
        source = form = null
        controls = new Map()
        say(e instanceof Error ? e.message : String(e))
      }
    }
  }

  say('Reading the study.')
  /** What the app last said of the study's builds: a change of the file starts one, so each new word reads it again. */
  let heard = ''
  const off = [
    host.builds.on(item, ({ status, number }) => {
      const now = `${status} ${number}`
      if (now === heard) return
      heard = now
      void read()
    }),
    ctx.onBuild(() => void read())
  ]
  // A change while the study's build is held back (its part has no good build yet) may change no word of the builds:
  // the file is read again as the person comes into the panel, too.
  const comeIn = (e: FocusEvent): void => {
    if (!(e.relatedTarget instanceof Node && body.contains(e.relatedTarget))) void read()
  }
  body.addEventListener('focusin', comeIn)
  off.push(() => body.removeEventListener('focusin', comeIn))
  void read()
  return () => {
    mounted = false
    for (const stop of off) stop()
    el.replaceChildren()
  }
}

export const studyPanel = (host: UiHost) => ({ mount: (el: HTMLElement, ctx: ViewContext): (() => void) => mount(host, el, ctx) })
