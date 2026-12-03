// The Result panel of a study: the verdict and the numbers of the build on show, why they are an estimate where they
// are one, a line when the part has been built again since, or turned since gravity was solved (with Build again), and
// the two toggles that hide the stress and the bent part.
// The numbers are the build's `result.json`; the material's name is its `job.json`'s. In Compare each side draws its
// own result from what `diff` answered, with what differs from the other side in bold.

import type { UiHost, ViewContext } from '@molda/sdk/ui'
import type { Vec3 } from '@molda/sdk'
import type { Solved, StudyChanges } from '../main/diff'
import type { Result } from '../main/engine'
import type { StudyShown } from '../main/window'
import { factorWords, figure, wayWords } from '../main/words'

const CSS = `
.limite-result {
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--ink);
  font-family: var(--font-ui);
}
.limite-result p, .limite-result dl, .limite-result dd {
  margin: 0;
}
.limite-result dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 12px;
}
.limite-result dt {
  color: var(--muted);
}
.limite-result dd {
  overflow-wrap: anywhere;
}
.limite-verdict {
  font-weight: 600;
}
.limite-result .limite-differs {
  color: var(--ink);
  font-weight: 700;
}
.limite-quiet {
  color: var(--muted);
}
.limite-stale {
  color: var(--warn);
}
.limite-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
`

/** The two things a study's content draws, by the rest of their ref. */
const DRAWN = [
  ['stress', 'Stress'],
  ['bent', 'Bent']
] as const

const point = (at: Vec3): string => `(${at.map((n) => Number(n.toFixed(1)) + 0).join(', ')})`

/** The rows that differ from one solve to the next whatever changed, which Compare does not mark. */
const NOT_COMPARED = new Set(['Mesh', 'Times'])

interface Read {
  shown: NonNullable<StudyShown['drawn']>
  partNewest: number | null
  turned: boolean
  result: Result
  /** The material it was solved with; null where the job cannot be read. */
  material: string | null
  /** In Compare: this side and the other, as `diff` answered them. */
  sides: { mine: Solved; other: Solved } | null
}

/** Whether what `diff` is said to have answered of a side holds all that is drawn of it. */
function isSolved(value: unknown): value is Solved {
  const { result, part, material, down } = (value ?? {}) as Partial<Solved>
  return (
    typeof result?.factor === 'number' &&
    !!(result.stress?.at && result.deflection?.at && result.limit && result.mesh && result.solve) &&
    typeof part?.item === 'string' &&
    typeof material === 'string' &&
    (down === null || (Array.isArray(down) && down.length === 3))
  )
}

function sidesOf(compare: ViewContext['compare']): Read['sides'] {
  const data = compare?.data as Partial<StudyChanges> | null | undefined
  if (!compare || !isSolved(data?.from) || !isSolved(data.to)) return null
  return compare.side === 'from' ? { mine: data.from, other: data.to } : { mine: data.to, other: data.from }
}

/** `solved` is a side of Compare's, whose rows also say the face on the bed and the part's build. */
function rowsOf({ result, material }: Pick<Read, 'result' | 'material'>, solved?: Solved): Array<[string, string]> {
  const { factor, governs, limit, stress, deflection, mesh, solve } = result
  const even = governs === 'von Mises'
  return [
    ['Factor', factorWords(factor)],
    ['Governs', governs],
    ['Limit', `${figure(limit.mpa)} MPa, ${even ? limit.is : governs}${material === null ? '' : ` of ${material}`}`],
    ['Largest stress', `${figure(stress.max_mpa)} MPa${even ? '' : ` of ${governs}`} at ${point(stress.at)} mm`],
    ['Largest deflection', `${figure(deflection.max_mm)} mm at ${point(deflection.at)} mm`],
    ...(solved
      ? ([
          ['On the bed', solved.down ? wayWords(solved.down) : 'not solved as printed'],
          ['Part', `${solved.part.item} #${solved.part.build}`]
        ] as Array<[string, string]>)
      : []),
    ['Mesh', `${mesh.nodes} nodes, ${mesh.elements} elements, size ${figure(mesh.size_mm)} mm`],
    ['Times', `mesh ${figure(mesh.seconds)} s, solve ${figure(solve.seconds)} s on ${solve.threads} thread${solve.threads === 1 ? '' : 's'}`]
  ]
}

function mount(host: UiHost, el: HTMLElement, ctx: ViewContext): () => void {
  const doc = el.ownerDocument
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, words = '', className = ''): HTMLElementTagNameMap[K] => {
    const made = doc.createElement(tag)
    if (words) made.textContent = words
    if (className) made.className = className
    return made
  }
  const body = make('div', '', 'limite-result')
  el.replaceChildren(make('style', CSS), body)

  const item = ctx.item.id
  /** Draws the toggles as the scene's controls have them; null while none are on show. */
  let showToggles: (() => void) | null = null
  /** What is on show, so that the same again leaves the panel, and the focus in it, alone. */
  let onShow = ''

  function say(words: string): void {
    onShow = words
    showToggles = null
    body.replaceChildren(make('p', words, 'limite-quiet'))
  }

  function again(): HTMLElement {
    const row = make('div', '', 'limite-toggles')
    const button = make('button', 'Build again', 'molda-button molda-button-line')
    button.type = 'button'
    // A press that is refused leaves the line, and the button, for another.
    button.addEventListener('click', () => void host.call('rebuild', { item }).catch(() => {}))
    row.append(button)
    return row
  }

  function toggles(): HTMLElement[] {
    const row = make('div', '', 'limite-toggles')
    row.setAttribute('role', 'group')
    row.setAttribute('aria-label', 'What is drawn')
    const instead = make('p', '', 'limite-quiet')
    const buttons = DRAWN.map(([rest, words]) => {
      const ref = `${item}/${rest}`
      const button = make('button', words, 'molda-button molda-button-line')
      button.type = 'button'
      button.addEventListener('click', () => {
        const { hidden } = host.scene.controls.get(item)
        host.scene.controls.set(item, { hidden: hidden.includes(ref) ? hidden.filter((one) => one !== ref) : [...hidden, ref] })
      })
      return [ref, button] as const
    })
    row.append(...buttons.map(([, button]) => button))
    showToggles = () => {
      const { hidden } = host.scene.controls.get(item)
      for (const [ref, button] of buttons) button.setAttribute('aria-pressed', String(!hidden.includes(ref)))
      // The panel stands beside the study's own view alone, which draws no part. In the Assembly the part shows again.
      instead.textContent = buttons.every(([ref]) => hidden.includes(ref)) ? 'Nothing of the result is drawn' : ''
      instead.hidden = instead.textContent === ''
    }
    showToggles()
    return [row, instead]
  }

  function draw(read: Read): void {
    // In Compare a side is of a build of its own, and a press would change what one side of the comparison shows.
    const stale = !ctx.compare && read.partNewest !== null && read.partNewest > read.shown.part.build
    // A newer part build brings a new study build of its own, so a turn is only said where there is none.
    const turned = !ctx.compare && !stale && read.turned
    const now = JSON.stringify([read, stale])
    if (now === onShow) return
    onShow = now
    showToggles = null
    const list = make('dl')
    const { sides } = read
    const there = new Map(sides ? rowsOf({ result: sides.other.result, material: sides.other.material }, sides.other) : [])
    let differing = false
    for (const [name, value] of rowsOf(read, sides?.mine)) {
      const differs = sides !== null && !NOT_COMPARED.has(name) && there.get(name) !== value
      differing ||= differs
      const marked = differs ? 'limite-differs' : ''
      list.append(make('dt', name, marked), make('dd', value, marked))
    }
    const { part } = read.shown
    const { estimate } = read.result
    body.replaceChildren(
      make('p', read.shown.verdict, 'limite-verdict'),
      ...(stale ? [make('p', `This result is of ${part.item} #${part.build}. ${part.item} is now #${read.partNewest}.`, 'limite-stale')] : []),
      ...(turned ? [make('p', `The part was turned since #${read.shown.build}: build again.`, 'limite-stale'), again()] : []),
      list,
      ...(differing ? [make('p', `In bold: what differs from #${ctx.compare!.other}.`, 'limite-quiet')] : []),
      ...(estimate === null ? [] : [make('p', `Estimate: ${estimate.replace(/\.$/, '')}.`)]),
      ...(ctx.compare ? [] : toggles())
    )
  }

  let mounted = true
  /** Each load counts it up: an answer to an earlier one is let be. */
  let turn = 0
  /** The files of the one build read last. A build's files never change. */
  let files: { build: number; result: Result; material: string | null } | null = null

  async function filesOf(build: number): Promise<NonNullable<typeof files>> {
    if (files?.build === build) return files
    const file = async <T>(name: string): Promise<T> => {
      const answer = await fetch(host.builds.url(ctx.project, item, build, name))
      if (!answer.ok) throw new Error(`${name} is not there`)
      return (await answer.json()) as T
    }
    const [result, job] = await Promise.all([file<Result>('result.json'), file<{ material?: { name?: string } }>('job.json').catch(() => null)])
    return (files = { build, result, material: job?.material?.name ?? null })
  }

  async function load(): Promise<void> {
    const mine = ++turn
    const current = (): boolean => mounted && mine === turn
    const build = ctx.build?.number
    if (build === undefined) return say('Nothing built yet.')
    try {
      const { drawn, partNewest, turned } = await host.call<StudyShown>('study', { item, build })
      if (!current()) return
      if (!drawn) return say('Nothing built yet.')
      watch(drawn.part.item)
      const sides = sidesOf(ctx.compare)
      const { result, material } = sides ? sides.mine : await filesOf(drawn.build)
      if (current()) draw({ shown: drawn, partNewest, turned, result, material, sides })
    } catch {
      if (current()) say(`The result of build #${build} cannot be read.`)
    }
  }

  /** The part of the result on show, whose builds are listened to, and what stops that. */
  let watched: { part: string; stop(): void } | null = null

  /**
   * A build of the part that has ended may leave the result of an older one on show. In Compare no line says so, and
   * nothing is listened to.
   */
  function watch(part: string): void {
    if (ctx.compare || watched?.part === part) return
    watched?.stop()
    let ended = ''
    watched = {
      part,
      stop: host.builds.on(part, ({ status, number }) => {
        if (status !== 'ok' && status !== 'failed') return
        const now = `${status} ${number}`
        if (now === ended) return
        ended = now
        void load()
      })
    }
  }

  say(ctx.build ? 'Reading the result.' : 'Nothing built yet.')
  const off = [
    ctx.onBuild(() => void load()),
    host.scene.controls.on(item, () => showToggles?.()),
    // A turn of the part is no build, so the main side says it (`turnWatch`).
    ...(ctx.compare
      ? []
      : [
          host.on('turned', (body) => {
            const turned = body as { project?: unknown; item?: unknown } | null
            if (turned?.project === ctx.project.id && turned.item === item) void load()
          })
        ])
  ]
  void load()
  return () => {
    mounted = false
    watched?.stop()
    for (const stop of off) stop()
    el.replaceChildren()
  }
}

export const resultPanel = (host: UiHost) => ({ mount: (el: HTMLElement, ctx: ViewContext): (() => void) => mount(host, el, ctx) })
