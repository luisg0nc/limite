// @vitest-environment jsdom
import type { BuildState } from '@molda/sdk'
import { KIT_CLASSES, THEME_TOKENS, type UiHost } from '@molda/sdk/ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StudySource } from '../main/window'
import { OLDER, studyPanel, WRITTEN } from './study'
import { viewContext } from './testUi'

const FILE = `{
  "format": 1,
  "part": "bracket",
  "of_build": 12,
  "fixed": [{ "name": "wall", "faces": ["bracket/body/F3"] }],
  "loads": [
    { "name": "bag", "force_n": [0, 0, -196], "faces": ["bracket/body/F7"] },
    { "name": "own", "gravity": true }
  ],
  "safety": 2
}
`
const sha = (n: number): string => String(n).repeat(64).slice(0, 64)

function rig(text = FILE) {
  const file: StudySource = { text, sha256: sha(1), solved: { build: 4, size_mm: 2, elements: 1980, seconds: 11.2 } }
  const calls: Array<[string, unknown]> = []
  const building = new Set<(state: BuildState) => void>()
  /** How the next Apply is answered. */
  let answer: () => Promise<unknown> = async () => ({ sha256: sha(2) })
  const host = {
    toolkit: { id: 'limite', version: '1.3.0' },
    call: (op: string, body: unknown) => {
      calls.push([op, structuredClone(body)])
      if (op === 'studySource') return Promise.resolve(structuredClone(file))
      return answer()
    },
    builds: {
      on: (_item: string, fn: (state: BuildState) => void) => (building.add(fn), () => void building.delete(fn))
    }
  } as unknown as UiHost
  return {
    host,
    file,
    calls,
    answer: (fn: () => Promise<unknown>) => (answer = fn),
    stand: (status: BuildState['status'], number: number | null) => [...building].forEach((fn) => fn({ item: 's1', status, number, stale: false })),
    listening: () => building.size
  }
}

afterEach(() => document.body.replaceChildren())

async function mounted(made = rig(), view = viewContext()) {
  const el = document.createElement('div')
  // In the document, so that the focus can be in it.
  document.body.append(el)
  const unmount = studyPanel(made.host).mount(el, view.ctx)
  await vi.waitFor(() => expect(el.querySelector('input')).not.toBeNull())
  return { el, unmount, ...made, view }
}

/** The control a label names, as a screen reader finds it. */
function control(el: HTMLElement, legend: string, label: string): HTMLInputElement | HTMLSelectElement {
  const set = [...el.querySelectorAll('fieldset')].find((one) => one.querySelector('legend')!.textContent === legend)!
  const found = [...set.querySelectorAll('label')].find((one) => one.firstChild!.textContent === label)
  return found!.querySelector('input, select')!
}

const press = (el: HTMLElement, name: string): HTMLButtonElement => [...el.querySelectorAll('button')].find((one) => one.textContent === name)!
const line = (el: HTMLElement): string => el.querySelector('.limite-apply > p')!.textContent!

function typeIn(input: HTMLInputElement | HTMLSelectElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('the Study panel', () => {
  it('shows each value a person may change as a labelled control with its unit, and the rest as facts', async () => {
    const { el } = await mounted()
    expect([...el.querySelectorAll('legend')].map((one) => one.textContent)).toEqual(['bag, a force', "own, the part's weight", 'Margin and mesh'])
    expect(control(el, 'bag, a force', 'Size').value).toBe('196')
    expect(control(el, 'bag, a force', 'Size').closest('label')!.textContent).toBe('SizeN')
    expect([...el.querySelectorAll('input, select')].map((one) => one.getAttribute('aria-label'))).toEqual(['Size, N', 'Way', 'Safety factor', 'Mesh size, mm'])
    expect(control(el, 'bag, a force', 'Way').value).toBe('-z')
    expect(control(el, 'Margin and mesh', 'Safety factor').value).toBe('2')
    const mesh = control(el, 'Margin and mesh', 'Mesh size') as HTMLInputElement
    expect([mesh.value, mesh.placeholder]).toEqual(['2', '2'])
    expect(el.textContent).toContain('Of bracket #12.')
    expect(el.textContent).toContain('Held still: wall.')
    expect(el.textContent).toContain('It pulls along the way the part stands.')
    expect(line(el)).toBe('Nothing staged. Change a value, then Apply.')
    expect(press(el, 'Apply').disabled).toBe(true)
    expect(press(el, 'Reset').disabled).toBe(true)
  })

  it('stages a change, marks it with what the file has, says what will change, and writes nothing', async () => {
    const { el, calls } = await mounted()
    typeIn(control(el, 'bag, a force', 'Size'), '250')
    typeIn(control(el, 'Margin and mesh', 'Mesh size'), '1')
    expect(line(el)).toBe('Will change: bag 196 to 250\u00a0N; mesh 2 to 1\u00a0mm.')
    expect(el.textContent).toContain('A 1\u00a0mm mesh has about 16 000 elements, 8 times those of #4, which took 11\u00a0s to mesh and solve.')
    const size = control(el, 'bag, a force', 'Size')
    expect(size.closest('.limite-field')!.classList).toContain('limite-staged')
    expect(el.querySelector(`#${size.getAttribute('aria-describedby')!.split(' ')[0]!}`)!.textContent).toBe('In the file: 196')
    expect(control(el, 'Margin and mesh', 'Mesh size').closest('.limite-field')!.textContent).toContain('In the file: 2 (not set)')
    expect(press(el, 'Apply').disabled).toBe(false)
    expect(calls.map(([op]) => op)).toEqual(['studySource'])
  })

  it('stages on Enter in a field, and never applies', async () => {
    const { el, calls } = await mounted()
    const safety = control(el, 'Margin and mesh', 'Safety factor')
    safety.value = '3'
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    safety.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(line(el)).toBe('Will change: safety 2 to 3.')
    expect(calls.map(([op]) => op)).toEqual(['studySource'])
  })

  it("keeps Apply off for a value the study does not take, and says why beside the field in the file's words", async () => {
    const { el } = await mounted()
    const safety = control(el, 'Margin and mesh', 'Safety factor')
    typeIn(safety, '12')
    expect(safety.getAttribute('aria-invalid')).toBe('true')
    expect(safety.closest('.limite-field')!.querySelector('.limite-wrong')!.textContent).toBe('safety must be a number from 1 to 10.')
    expect(press(el, 'Apply').disabled).toBe(true)
    expect(line(el)).toBe('Apply is off until the marked value is one the study takes.')
    typeIn(safety, 'x')
    expect(safety.closest('.limite-field')!.querySelector('.limite-wrong')!.textContent).toBe('Give a number.')
    typeIn(safety, '3')
    expect(safety.hasAttribute('aria-invalid')).toBe(false)
    expect(press(el, 'Apply').disabled).toBe(false)
  })

  it('puts the controls back to the file on Reset', async () => {
    const { el } = await mounted()
    typeIn(control(el, 'bag, a force', 'Way'), '+x')
    press(el, 'Reset').click()
    expect(control(el, 'bag, a force', 'Way').value).toBe('-z')
    expect(line(el)).toBe('Nothing staged. Change a value, then Apply.')
    expect(el.querySelector('.limite-staged')).toBeNull()
  })

  it('asks the main side in the press itself, before anything is awaited, with the hash it read and the changes', async () => {
    const { el, calls, file } = await mounted()
    typeIn(control(el, 'bag, a force', 'Size'), '250')
    typeIn(control(el, 'bag, a force', 'Way'), '+x')
    press(el, 'Apply').click()
    // Nothing awaited since the click: the call is already made.
    expect(calls.at(-1)).toEqual(['studyApply', { item: 's1', was: sha(1), changes: [{ path: ['loads', 0, 'force_n'], value: [250, 0, 0] }] }])
    expect(press(el, 'Apply').disabled).toBe(true)
    file.text = FILE.replace('[0, 0, -196]', '[250, 0, 0]')
    file.sha256 = sha(2)
    await vi.waitFor(() => expect(el.textContent).toContain(WRITTEN))
    await vi.waitFor(() => expect(control(el, 'bag, a force', 'Size').value).toBe('250'))
    expect(control(el, 'bag, a force', 'Way').value).toBe('+x')
    expect(el.querySelector('.limite-staged')).toBeNull()
    expect(el.querySelector('[role="status"]')!.textContent).toBe(WRITTEN)
  })

  it.each([
    'Claude is working, or waits for you in the chat: change it when its turn has ended',
    'Sizing a sheet is running for s1: cancel it, or wait for it to end',
    's1 is being built, and a change would lose that build: cancel it first, or wait for it to end',
    'limite is switched off in this project: nothing is written',
    'Nothing is written: safety must be a number from 1 to 10.'
  ])('shows a refusal in its words, keeping what was staged: %s', async (words) => {
    const { el, answer } = await mounted()
    answer(() => Promise.reject(new Error(words)))
    typeIn(control(el, 'Margin and mesh', 'Safety factor'), '3')
    press(el, 'Apply').click()
    await vi.waitFor(() => expect(el.querySelector('[role="status"]')!.textContent).toBe(words))
    expect(control(el, 'Margin and mesh', 'Safety factor').value).toBe('3')
    expect(press(el, 'Apply').disabled).toBe(false)
  })

  it('reads the file again when the app says it changed since, keeping what still differs and dropping what the file now has', async () => {
    const { el, answer, file } = await mounted()
    typeIn(control(el, 'Margin and mesh', 'Safety factor'), '3')
    typeIn(control(el, 'bag, a force', 'Size'), '300')
    file.text = FILE.replace('"safety": 2', '"safety": 3').replace('-196', '-210')
    file.sha256 = sha(3)
    answer(() => Promise.reject(new Error('study.json changed since it was read: nothing is written. Read it again, and show what it says now')))
    press(el, 'Apply').click()
    await vi.waitFor(() => expect(el.textContent).toContain('In the file: 210'))
    expect(el.querySelector('[role="status"]')!.textContent).toContain('study.json changed since it was read')
    expect(control(el, 'bag, a force', 'Size').value).toBe('300')
    expect(control(el, 'Margin and mesh', 'Safety factor').value).toBe('3')
    expect(control(el, 'Margin and mesh', 'Safety factor').closest('.limite-field')!.classList).not.toContain('limite-staged')
    expect(line(el)).toBe('Will change: bag 210 to 300\u00a0N.')
  })

  it('follows the file when it changes outside the panel, keeping the focus and what is staged', async () => {
    const { el, file, stand, calls } = await mounted()
    const mesh = control(el, 'Margin and mesh', 'Mesh size')
    typeIn(control(el, 'Margin and mesh', 'Safety factor'), '4')
    mesh.focus()
    file.text = FILE.replace('"safety": 2', '"safety": 2,\n  "mesh_mm": 1.5')
    file.sha256 = sha(4)
    stand('pending', 6)
    await vi.waitFor(() => expect(control(el, 'Margin and mesh', 'Mesh size').value).toBe('1.5'))
    expect(document.activeElement).toBe(control(el, 'Margin and mesh', 'Mesh size'))
    expect(control(el, 'Margin and mesh', 'Safety factor').value).toBe('4')
    expect(line(el)).toBe('Will change: safety 2 to 4.')
    // The same word again reads nothing more.
    const read = calls.length
    stand('pending', 6)
    expect(calls).toHaveLength(read)
  })

  it('reads the file again when the focus comes into the panel from outside it, and not as it moves inside', async () => {
    const { el, file, calls } = await mounted()
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    file.text = FILE.replace('"safety": 2', '"safety": 5')
    file.sha256 = sha(5)
    control(el, 'Margin and mesh', 'Mesh size').focus()
    await vi.waitFor(() => expect(control(el, 'Margin and mesh', 'Safety factor').value).toBe('5'))
    const read = calls.length
    control(el, 'bag, a force', 'Size').focus()
    expect(calls).toHaveLength(read)
  })

  it('shows the values as facts on a MOLDA before 1.3, with one line that says what it needs, and no control', async () => {
    const made = rig()
    delete made.file.sha256
    const el = document.createElement('div')
    studyPanel(made.host).mount(el, viewContext().ctx)
    await vi.waitFor(() => expect(el.textContent).toContain(OLDER))
    expect(el.querySelectorAll('input, select, button')).toHaveLength(0)
    expect([...el.querySelectorAll('dt')].map((dt) => `${dt.textContent}: ${dt.nextElementSibling!.textContent}`)).toEqual([
      'Size: 196 N',
      'Way: -z',
      'Safety factor: 2',
      'Mesh size: 2 mm (not set)'
    ])
  })

  it('says why a study it cannot read is not shown', async () => {
    const made = rig('{ "format": 1,')
    const el = document.createElement('div')
    studyPanel(made.host).mount(el, viewContext().ctx)
    await vi.waitFor(() => expect(el.querySelector('.limite-study')!.textContent).toBe('study.json is not JSON: change it in the file itself.'))
  })

  it('changes nothing in Compare, and asks nothing', async () => {
    const made = rig()
    const el = document.createElement('div')
    studyPanel(made.host).mount(el, viewContext(2, { side: 'from', other: 4, data: null }).ctx)
    expect(el.textContent).toContain('change the study on its own page')
    expect(made.calls).toEqual([])
  })

  it('gives every control a name and a place in the keys: no control is left out of the tab order', async () => {
    const { el } = await mounted()
    for (const one of el.querySelectorAll('input, select, button')) {
      expect(one.getAttribute('tabindex')).toBeNull()
      if (one.tagName !== 'BUTTON') expect(one.closest('label')!.firstChild!.textContent!.length).toBeGreaterThan(0)
    }
    expect(press(el, 'Apply').getAttribute('aria-describedby')).toBe(el.querySelector('.limite-apply > p')!.id)
  })

  it("uses the kit's classes and the theme's tokens alone, and the accent only as a fill", async () => {
    const { el } = await mounted()
    const classes = [...el.querySelectorAll('[class]')].flatMap((one) => [...one.classList])
    for (const name of classes) expect(name.startsWith('limite-') || (KIT_CLASSES as readonly string[]).includes(name), name).toBe(true)
    const css = el.querySelector('style')!.textContent!
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i)
    for (const [, token] of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) expect(THEME_TOKENS as readonly string[]).toContain(token)
    for (const [rule] of css.matchAll(/[^}]*var\(--accent\)[^}]*/g)) expect(rule).toMatch(/background: var\(--accent\)/)
  })

  it('stops listening and empties itself when it goes', async () => {
    const { el, unmount, listening } = await mounted()
    unmount()
    expect(el.children).toHaveLength(0)
    expect(listening()).toBe(0)
  })
})
