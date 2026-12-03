import type { BuildRecord, Frame, MainHost, ProjectRef } from '@molda/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LimiteCtx } from './context'
import { registerWindow, type StudyShown } from './window'

const PROJECT: ProjectRef = { id: 'p1', dir: '/p', name: 'lamp' }

const record = (number: number, more: Partial<BuildRecord> = {}): BuildRecord =>
  ({ number, status: 'ok', kept: true, verdict: `verdict ${number}`, data: { part: { item: 'bracket', build: 12 } }, ...more }) as BuildRecord

function rig() {
  /** Each item's records, newest first. */
  const records: Record<string, BuildRecord[]> = { s1: [record(2), record(1)], bracket: [record(12)] }
  const send = vi.fn()
  const handlers: Record<string, (body: unknown, ctx: { project: ProjectRef | null }) => unknown> = {}
  const requested: string[] = []
  /** Where the part stands. */
  let frame: Frame | null = null
  const host = {
    ui: {
      handle: (op: string, fn: (typeof handlers)[string]) => {
        handlers[op] = fn
      },
      send
    },
    items: { frame: () => frame },
    builds: {
      latest: (_project: ProjectRef, item: string, most = 1) => (records[item] ?? []).slice(0, most),
      request: (_project: ProjectRef, item: string, opts?: { note?: string }) => void requested.push(`${item}: ${opts?.note}`)
    }
  } as unknown as MainHost
  registerWindow({ host } as unknown as LimiteCtx)
  const ask = (body: unknown = { item: 's1', build: 2 }) => handlers.study!(body, { project: PROJECT }) as StudyShown
  return { records, send, ask, requested, handlers, handler: () => handlers.study!, turn: (to: Frame | null) => (frame = to) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("what the window is told of a study", () => {
  it('says the build asked for, the part build it read, and the newest good part build', () => {
    const { records, ask } = rig()
    records.bracket = [record(15, { status: 'failed' }), record(14)]
    expect(ask()).toEqual({ drawn: { build: 2, verdict: 'verdict 2', part: { item: 'bracket', build: 12 } }, partNewest: 14, turned: false })
    expect(ask({ item: 's1', build: 1 }).drawn).toMatchObject({ build: 1, verdict: 'verdict 1' })
  })

  it('says the part was turned since a build that weighed it, and no longer once it is turned back', () => {
    const { records, ask, turn } = rig()
    records.s1 = [record(2, { data: { part: { item: 'bracket', build: 12 }, down_g: [0, 0, -1] } })]
    expect(ask().turned).toBe(false)
    turn({ position: [0, 0, 0], rotation: [90, 0, 0] })
    expect(ask().turned).toBe(true)
    turn({ position: [5, 0, 0], rotation: [0, 0, 45] })
    expect(ask().turned).toBe(false)
  })

  it("builds a study again when the window asks", () => {
    const { handlers, requested } = rig()
    handlers.rebuild!({ item: 's1' }, { project: PROJECT })
    expect(requested).toEqual(['s1: built again as it is'])
    expect(() => handlers.rebuild!({ item: 's1' }, { project: null })).toThrow('No project is open')
  })

  it('says nothing is drawn of a build that is not good, or not there', () => {
    const { records, ask } = rig()
    records.s1 = [record(1, { status: 'failed' })]
    for (const build of [1, 7]) expect(ask({ item: 's1', build })).toEqual({ drawn: null, partNewest: null, turned: false })
  })

  it('refuses a body with no item or no build, and a call with no project', () => {
    const { ask, handler } = rig()
    expect(() => ask({ build: 1 })).toThrow()
    expect(() => ask({ item: 's1' })).toThrow()
    expect(() => handler()({ item: 's1', build: 1 }, { project: null })).toThrow('No project is open')
  })

  it('keeps no clock and sends the window nothing: it hears of builds from the app', () => {
    const { records, send, ask } = rig()
    ask()
    records.bracket!.unshift(record(13))
    vi.advanceTimersByTime(60_000)
    expect(vi.getTimerCount()).toBe(0)
    expect(send).not.toHaveBeenCalled()
  })
})
