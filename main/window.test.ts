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

describe("the person's change of a study, from the Study panel", () => {
  const FILE = '{\n  "format": 1,\n  "part": "bracket",\n  "fixed": [{ "name": "wall", "faces": ["bracket/body/F3"] }],\n  "loads": [{ "name": "bag", "force_n": [0, 0, -196], "faces": ["bracket/body/F7"] }],\n  "safety": 2,\n  "colour": "blue"\n}\n'
  const SHA = 'a'.repeat(64)

  /** What the app's `items` answers: the study and its part, and the two members of 1.3 unless `sdk13` is false. */
  function edits(options: { sdk13?: boolean; dir?: string } = {}) {
    const wrote: Array<{ path: string; text: string; was: string }> = []
    const items = {
      frame: () => null,
      get: (_project: ProjectRef, id: string) => (id === 's1' ? { id, toolkit: 'limite', kind: 'study', dir: options.dir ?? '/p/s1' } : id === 'bracket' ? { id, toolkit: 'torno', kind: 'part', dir: '/p/bracket' } : null),
      ...(options.sdk13 === false
        ? {}
        : {
            readSource: vi.fn(async () => ({ text: file.text, sha256: file.sha256 })),
            writeSource: vi.fn(async (_project: ProjectRef, _item: string, edit: { path: string; text: string; was: string }) => {
              if (refusal) throw new Error(refusal)
              wrote.push(edit)
              return { sha256: 'b'.repeat(64) }
            })
          })
    }
    const file = { text: FILE, sha256: SHA }
    let refusal: string | null = null
    return { items, wrote, refuse: (words: string) => (refusal = words) }
  }

  /** limite's handlers over a host whose `items` are `edits`'. */
  function wired(options: Parameters<typeof edits>[0] = {}) {
    const made = edits(options)
    const handlers: Record<string, (body: unknown, ctx: { project: ProjectRef | null }) => unknown> = {}
    const records: Record<string, BuildRecord[]> = {
      s1: [record(5, { status: 'failed' }), record(4, { data: { part: { item: 'bracket', build: 12 }, safety: 2, result: { factor: 5, stress: { max_mpa: 9 }, deflection: { max_mm: 0.1 }, limit: { mpa: 50 }, governs: 'von Mises', estimate: null, mesh: { size_mm: 2, elements: 1980, seconds: 3.2 }, solve: { seconds: 8 } } } })]
    }
    const host = {
      toolkit: { id: 'limite' },
      ui: { handle: (op: string, fn: (typeof handlers)[string]) => void (handlers[op] = fn), send: vi.fn() },
      items: made.items,
      builds: { latest: (_project: ProjectRef, item: string, most = 1) => (records[item] ?? []).slice(0, most), request: vi.fn() }
    } as unknown as MainHost
    registerWindow({ host } as unknown as LimiteCtx)
    const call = (op: string, body: unknown, project: ProjectRef | null = PROJECT) => Promise.resolve().then(() => handlers[op]!(body, { project }))
    return { ...made, call, records }
  }

  it('reads the file through the app, with its hash, and the last good solve for what a mesh costs', async () => {
    const { call, wrote } = wired()
    expect(await call('studySource', { item: 's1' })).toEqual({ text: FILE, sha256: SHA, solved: { build: 4, size_mm: 2, elements: 1980, seconds: 11.2 } })
    expect(wrote).toEqual([])
  })

  it('writes only the values asked for, over the hash the panel read', async () => {
    const { call, wrote } = wired()
    const answer = await call('studyApply', { item: 's1', was: SHA, changes: [{ path: ['safety'], value: 3 }, { path: ['loads', 0, 'force_n'], value: [0, 0, -250] }] })
    expect(answer).toEqual({ sha256: 'b'.repeat(64) })
    expect(wrote).toEqual([{ path: 'study.json', text: FILE.replace('"safety": 2', '"safety": 3').replace('-196', '-250'), was: SHA }])
  })

  it("refuses what the study's own check refuses, and a change the panel has no control for, writing nothing", async () => {
    const { call, wrote } = wired()
    await expect(call('studyApply', { item: 's1', was: SHA, changes: [{ path: ['safety'], value: 11 }] })).rejects.toThrow('Nothing is written: safety must be a number from 1 to 10.')
    await expect(call('studyApply', { item: 's1', was: SHA, changes: [{ path: ['part'], value: 'other' }] })).rejects.toThrow('limite changes no part from its panel')
    await expect(call('studyApply', { item: 's1', was: SHA, changes: [] })).rejects.toThrow()
    await expect(call('studyApply', { item: 's1', changes: [{ path: ['safety'], value: 3 }] })).rejects.toThrow()
    expect(wrote).toEqual([])
  })

  it.each([
    'study.json changed since it was read: nothing is written. Read it again, and show what it says now',
    'Claude is working, or waits for you in the chat: change it when its turn has ended',
    's1 is being built, and a change would lose that build: cancel it first, or wait for it to end',
    'limite is switched off in this project: nothing is written'
  ])("passes on the app's refusal in its words: %s", async (words) => {
    const { call, refuse } = wired()
    refuse(words)
    await expect(call('studyApply', { item: 's1', was: SHA, changes: [{ path: ['safety'], value: 3 }] })).rejects.toThrow(words)
  })

  it('refuses with no project, and for an item that is no study of limite', async () => {
    const { call } = wired()
    await expect(call('studySource', { item: 's1' }, null)).rejects.toThrow('No project is open')
    await expect(call('studyApply', { item: 's1', was: SHA, changes: [{ path: ['safety'], value: 3 }] }, null)).rejects.toThrow('No project is open')
    await expect(call('studySource', { item: 'bracket' })).rejects.toThrow('bracket is no study of limite')
  })

  it('on an app before 1.3 reads the file itself, with no hash, and changes nothing', async () => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'limite-study-'))
    try {
      await writeFile(join(dir, 'study.json'), FILE)
      const { call } = wired({ sdk13: false, dir })
      expect(await call('studySource', { item: 's1' })).toEqual({ text: FILE, solved: { build: 4, size_mm: 2, elements: 1980, seconds: 11.2 } })
      await expect(call('studyApply', { item: 's1', was: SHA, changes: [{ path: ['safety'], value: 3 }] })).rejects.toThrow('Changing a study here needs MOLDA 1.3 or later')
    } finally {
      await rm(dir, { recursive: true })
    }
  })
})
