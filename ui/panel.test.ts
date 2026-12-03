// @vitest-environment jsdom
import { KIT_CLASSES, THEME_TOKENS } from '@molda/sdk/ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StudyChanges } from '../main/diff'
import { resultPanel } from './panel'
import { RESULT, shown, uiRig as bareRig, viewContext } from './testUi'

function uiRig() {
  const rig = bareRig()
  vi.stubGlobal('fetch', rig.fetch)
  return rig
}

afterEach(() => vi.unstubAllGlobals())

async function mounted(rig = uiRig(), view = viewContext()) {
  const el = document.createElement('div')
  const unmount = resultPanel(rig.host).mount(el, view.ctx)
  await vi.waitFor(() => expect(el.textContent).toContain('Factor'))
  return { el, unmount, rig, view }
}

/** The panel's rows, each as "name: value". */
const rows = (el: HTMLElement): string[] => [...el.querySelectorAll('dt')].map((dt) => `${dt.textContent}: ${dt.nextElementSibling!.textContent}`)

const toggle = (el: HTMLElement, name: string): HTMLButtonElement => [...el.querySelectorAll('button')].find((one) => one.textContent === name)!

describe('the Result panel', () => {
  it("says the verdict and the numbers of the build, each with its unit", async () => {
    const { el } = await mounted()
    expect(el.textContent).toContain('Holds with a factor of 5.2 (needs 2).')
    expect(rows(el)).toEqual([
      'Factor: 5.2',
      'Governs: von Mises',
      'Limit: 50 MPa, yield of PETG',
      'Largest stress: 9.6 MPa at (0, 5, 10) mm',
      'Largest deflection: 0.191 mm at (100, 5, 0) mm',
      'Mesh: 4210 nodes, 1980 elements, size 2 mm',
      'Times: mesh 3.2 s, solve 8 s on 4 threads'
    ])
    expect(el.textContent).not.toContain('Estimate')
    expect(el.textContent).not.toContain('is now')
  })

  it('cuts a factor short and never rounds it up', async () => {
    const rig = uiRig()
    rig.result.factor = 1.99
    expect(rows((await mounted(rig)).el)).toContain('Factor: 1.9')
    rig.result.factor = 0.999
    expect(rows((await mounted(rig)).el)).toContain('Factor: 0.99')
  })

  it('says why it is an estimate, and what governs', async () => {
    const rig = uiRig()
    rig.result.estimate = 'printed in layers, -z on the bed.'
    rig.result.governs = 'pull between layers'
    const { el } = await mounted(rig)
    expect(el.textContent).toContain('Estimate: printed in layers, -z on the bed.')
    expect(rows(el)).toContain('Governs: pull between layers')
    expect(rows(el)).toContain('Largest stress: 9.6 MPa of pull between layers at (0, 5, 10) mm')
    expect(rows(el)).toContain('Limit: 50 MPa, pull between layers of PETG')
  })

  it('says the limit without a material where the job cannot be read', async () => {
    const rig = uiRig()
    rig.gone.add('job.json')
    expect(rows((await mounted(rig)).el)).toContain('Limit: 50 MPa, yield')
  })

  it("says the result is stale when the part's newest build is later than the one it read", async () => {
    const rig = uiRig()
    rig.shown = shown(4, 12, 14)
    const { el } = await mounted(rig)
    expect(el.textContent).toContain('This result is of bracket #12. bracket is now #14.')
  })

  it('says the part was turned since the build, with Build again, which asks for one', async () => {
    const rig = uiRig()
    rig.shown = { ...shown(4), turned: true }
    const { el } = await mounted(rig)
    expect(el.textContent).toContain('The part was turned since #4: build again.')
    toggle(el, 'Build again').click()
    expect(rig.calls.at(-1)).toEqual(['rebuild', { item: 's1' }])
  })

  it('has no Build again while the part stands as it was solved', async () => {
    const { el } = await mounted()
    expect(toggle(el, 'Build again')).toBeUndefined()
  })

  it('hears of a new part build, and of a new build of the study', async () => {
    const { el, rig, view } = await mounted()
    rig.shown = shown(4, 12, 13)
    rig.stand('bracket', 'ok', 13)
    await vi.waitFor(() => expect(el.textContent).toContain('bracket is now #13'))
    rig.shown = shown(5, 13)
    rig.result.factor = 3
    view.built(5)
    await vi.waitFor(() => expect(rows(el)).toContain('Factor: 3.0'))
    expect(el.textContent).not.toContain('is now')
    expect(rig.fetched).toContain('5/result.json')
    expect(rig.calls.at(-1)).toEqual(['study', { item: 's1', build: 5 }])
  })

  it('asks again when a build of the part ends, once for each, and not while one is on its way', async () => {
    const { rig } = await mounted()
    const asked = (): number => rig.calls.length
    const before = asked()
    rig.stand('bracket', 'pending', 13)
    rig.stand('bracket', 'building', 13)
    rig.stand('s1', 'failed', 5)
    expect(asked()).toBe(before)
    rig.stand('bracket', 'failed', 13)
    rig.stand('bracket', 'failed', 13)
    expect(asked()).toBe(before + 1)
  })

  it('hears that its part was turned, and turned back, and says it for its own study alone', async () => {
    const { el, rig } = await mounted()
    const asked = rig.calls.length
    rig.shown = { ...shown(4), turned: true }
    rig.send('turned', { project: 'p1', item: 's2' })
    rig.send('turned', { project: 'p2', item: 's1' })
    rig.send('turned', null)
    expect(rig.calls).toHaveLength(asked)
    rig.send('turned', { project: 'p1', item: 's1' })
    await vi.waitFor(() => expect(el.textContent).toContain('The part was turned since #4: build again.'))
    rig.shown = shown(4)
    rig.send('turned', { project: 'p1', item: 's1' })
    await vi.waitFor(() => expect(el.textContent).not.toContain('was turned'))
  })

  it('hides and shows the stress and the bent part through the scene controls, keeping what else is hidden', async () => {
    const rig = uiRig()
    rig.set({ hidden: ['s1/other'] })
    const { el } = await mounted(rig)
    const stress = toggle(el, 'Stress')
    const bent = toggle(el, 'Bent')
    expect([stress, bent].map((one) => one.getAttribute('aria-pressed'))).toEqual(['true', 'true'])

    stress.click()
    expect(rig.changes.at(-1)).toEqual({ hidden: ['s1/other', 's1/stress'] })
    expect(stress.getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).not.toContain('Nothing of the result is drawn')

    bent.click()
    expect(rig.changes.at(-1)).toEqual({ hidden: ['s1/other', 's1/stress', 's1/bent'] })
    expect(el.textContent).toContain('Nothing of the result is drawn')
    // The panel stands beside the study's own view, where no part is drawn.
    expect(el.textContent).not.toContain('The part is drawn')

    stress.click()
    expect(rig.changes.at(-1)).toEqual({ hidden: ['s1/other', 's1/bent'] })
    expect(el.textContent).not.toContain('Nothing of the result is drawn')
  })

  it("follows the scene's controls when something else changes them, such as Clear", async () => {
    const { el, rig } = await mounted()
    rig.set({ hidden: ['s1/stress', 's1/bent'] })
    expect(toggle(el, 'Stress').getAttribute('aria-pressed')).toBe('false')
    expect(el.textContent).toContain('Nothing of the result is drawn')
    rig.set({ hidden: [] })
    expect(toggle(el, 'Bent').getAttribute('aria-pressed')).toBe('true')
  })

  it('asks for the build of its side in Compare, where it has no toggles and no stale line', async () => {
    const rig = uiRig()
    rig.shown = shown(2, 12, 14)
    const { el } = await mounted(rig, viewContext(2, { side: 'from', other: 4, data: null }))
    expect(rig.calls[0]).toEqual(['study', { item: 's1', build: 2 }])
    expect(el.querySelectorAll('button')).toHaveLength(0)
    expect(el.textContent).not.toContain('is now')
  })

  describe('in Compare, with what diff answered', () => {
    const changes = (): StudyChanges => ({
      from: { result: structuredClone(RESULT), part: { item: 'bracket', build: 12 }, material: 'PETG', down: [0, 0, -1] },
      to: {
        result: { ...structuredClone(RESULT), factor: 3.1, governs: 'pull between layers', stress: { max_mpa: 6.4, at: [0, 5, 10] }, limit: { mpa: 20, is: 'tensile' }, estimate: 'printed in layers, +x on the bed' },
        part: { item: 'bracket', build: 12 },
        material: 'PETG',
        down: [1, 0, 0]
      }
    })

    // Taken from the data: written out in quotes, the imports guard would read the first as an import.
    const [FROM, TO] = Object.keys(changes()) as [keyof StudyChanges, keyof StudyChanges]

    async function side(which: keyof StudyChanges, data: unknown = changes()) {
      const rig = uiRig()
      const [build, other] = which === FROM ? [2, 4] : [4, 2]
      rig.shown = shown(build)
      return mounted(rig, viewContext(build, { side: which, other, data }))
    }

    const bold = (el: HTMLElement): string[] => [...el.querySelectorAll('dt.limite-differs')].map((dt) => dt.textContent!)

    it("draws its own side's result, with the face on the bed and the part's build, and reads no file", async () => {
      const { el, rig } = await side(TO)
      expect(rows(el)).toEqual([
        'Factor: 3.1',
        'Governs: pull between layers',
        'Limit: 20 MPa, pull between layers of PETG',
        'Largest stress: 6.4 MPa of pull between layers at (0, 5, 10) mm',
        'Largest deflection: 0.191 mm at (100, 5, 0) mm',
        'On the bed: +x',
        'Part: bracket #12',
        'Mesh: 4210 nodes, 1980 elements, size 2 mm',
        'Times: mesh 3.2 s, solve 8 s on 4 threads'
      ])
      expect(el.textContent).toContain('Estimate: printed in layers, +x on the bed.')
      expect(rig.fetched).toEqual([])
    })

    it('marks in bold what differs from the other side, the same rows on both, and says so', async () => {
      const expected = ['Factor', 'Governs', 'Limit', 'Largest stress', 'On the bed']
      const from = (await side(FROM)).el
      const to = (await side(TO)).el
      expect(bold(from)).toEqual(expected)
      expect(bold(to)).toEqual(expected)
      expect(from.querySelectorAll('dd.limite-differs')).toHaveLength(expected.length)
      expect(from.textContent).toContain('In bold: what differs from #4.')
      expect(to.textContent).toContain('In bold: what differs from #2.')
    })

    it('marks no mesh or time, which differ from one solve to the next, and says nothing where nothing else does', async () => {
      const data = changes()
      data.to = structuredClone(data.from)
      data.to.result.mesh.seconds = 9
      data.to.result.solve.seconds = 20
      const { el } = await side(FROM, data)
      expect(bold(el)).toEqual([])
      expect(el.textContent).not.toContain('In bold')
    })

    it('says a side that was not printed was not', async () => {
      const data = changes()
      data.from.down = null
      expect(rows((await side(FROM, data)).el)).toContain('On the bed: not solved as printed')
    })

    it.each([[null], ['words'], [{ from: {}, to: {} }]])("reads the build's own files for data that is not limite's: %j", async (data) => {
      const { el, rig } = await side(FROM, data)
      expect(rows(el)[0]).toBe('Factor: 5.2')
      expect(bold(el)).toEqual([])
      expect(rig.fetched).toContain('2/result.json')
    })
  })

  it('says nothing is built with no good build', async () => {
    const rig = uiRig()
    const el = document.createElement('div')
    resultPanel(rig.host).mount(el, viewContext(null).ctx)
    expect(el.textContent).toContain('Nothing built yet.')
    expect(rig.fetched).toEqual([])
  })

  it('says so when the files of a build cannot be read', async () => {
    const rig = uiRig()
    rig.gone.add('result.json')
    const el = document.createElement('div')
    resultPanel(rig.host).mount(el, viewContext().ctx)
    await vi.waitFor(() => expect(el.textContent).toContain('The result of build #4 cannot be read.'))
  })

  it("uses the kit's classes and the theme's tokens alone", async () => {
    const { el } = await mounted()
    const classes = [...el.querySelectorAll('[class]')].flatMap((one) => [...one.classList])
    for (const name of classes) expect(name.startsWith('limite-') || (KIT_CLASSES as readonly string[]).includes(name), name).toBe(true)
    const css = el.querySelector('style')!.textContent!
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i)
    for (const [, token] of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) expect(THEME_TOKENS as readonly string[]).toContain(token)
    expect(css).not.toContain('var(--accent)')
  })

  it('stops listening and empties itself when it goes', async () => {
    const { el, unmount, rig } = await mounted()
    unmount()
    expect(el.children).toHaveLength(0)
    expect(rig.listening()).toBe(0)
  })
})
