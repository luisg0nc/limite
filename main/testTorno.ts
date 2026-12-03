// For the tests: torno's API as limite uses it, answering what a test sets, and a project with a torno part `bracket`
// and a study `s1` of it, built through limite's kind on the stand-in engine as the app would build it.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildAnswer, BuildContext, BuildRecord, Frame, ItemInfo, MainHost, ProjectRef, Ref } from '@molda/sdk'
import type { LimiteCtx } from './context'
import { engineOf } from './engine'
import { studyKind } from './kind'
import { testEngine } from './testEngine'
import type { FaceGeometry, PartMaking, TornoApi } from './torno'

const FAKE = fileURLToPath(new URL('../test/fake-engine.mjs', import.meta.url))

/** A flat square face of 100 mm², at its own height. */
export const squareFace = (z: number): FaceGeometry => ({
  type: 'plane',
  area: 100,
  centre: [5, 5, z],
  normal: [0, 0, 1],
  box: { min: [0, 0, z], max: [10, 10, z] },
  mesh: { positions: [0, 0, z, 10, 0, z, 10, 10, z, 0, 10, z], triangles: [0, 1, 2, 0, 2, 3] }
})

export interface TornoStand {
  api: TornoApi
  /** The newest good build of `bracket`; null for none. */
  latest: number | null
  /** The making of each part of `bracket`; null: torno has none to give. */
  making: Record<string, PartMaking> | null
  makingProblems: string[]
  /** What a face of a build is, by ref; one not named is the square at its number's height. null: no such face. */
  faces: Record<Ref, FaceGeometry | null>
  /** The like of a ref in a later build; one not named carries to itself. null: no like. */
  likes: Record<Ref, Ref | null>
  /** What `step` rejects with; null: it makes a file. */
  stepFails: string | null
  calls: {
    step: Array<{ build?: number; parts?: string[] }>
    face: Array<{ ref: Ref; build?: number }>
    carry: Array<{ refs: Ref[]; from: number; to: number }>
    making: Array<{ build?: number }>
  }
}

export const PETG: PartMaking = { process: 'machined', material: 'PETG' }

/** What a printed part's making says of how it is filled. */
export const PRINT_SETTINGS = { walls_mm: 1.2, top_bottom_mm: 0.8, infill: { percent: 20, pattern: 'gyroid' as const } }

export function tornoStand(root: string): TornoStand {
  const stand: TornoStand = {
    api: undefined as unknown as TornoApi,
    latest: 12,
    making: { body: { ...PETG } },
    makingProblems: [],
    faces: {},
    likes: {},
    stepFails: null,
    calls: { step: [], face: [], carry: [], making: [] }
  }
  stand.api = {
    api: 1,
    latest: () => (stand.latest === null ? null : { build: stand.latest, parts: ['body'] }),
    async making(_project, _item, opts = {}) {
      stand.calls.making.push({ build: opts.build })
      return stand.making === null ? null : { build: opts.build ?? stand.latest!, parts: structuredClone(stand.making), problems: stand.makingProblems }
    },
    async step(_project, _item, { build, parts, signal }) {
      signal.throwIfAborted()
      stand.calls.step.push({ build, parts })
      if (stand.stepFails !== null) throw new Error(stand.stepFails)
      const file = join(root, `bracket-${build}.step`)
      writeFileSync(file, 'ISO-10303-21;\n')
      return { build: build!, file }
    },
    async face(_project, ref, { build, signal }) {
      signal.throwIfAborted()
      stand.calls.face.push({ ref, build })
      const told = Object.hasOwn(stand.faces, ref) ? stand.faces[ref] : squareFace(Number(/F(\d+)$/.exec(ref)?.[1] ?? 0))
      return told === null ? null : { ...structuredClone(told), ref, build: build! }
    },
    async carry(_project, refs, from, to, { signal }) {
      signal.throwIfAborted()
      stand.calls.carry.push({ refs: [...refs], from, to })
      return Object.fromEntries(refs.map((ref) => [ref, Object.hasOwn(stand.likes, ref) ? stand.likes[ref] : ref]))
    }
  }
  return stand
}

export const STUDY = {
  format: 1,
  part: 'bracket',
  of_build: 12,
  body: 'body',
  fixed: [{ name: 'wall', faces: ['bracket/body/F3'] }],
  loads: [{ name: 'hook', force_n: [0, 0, -200], faces: ['bracket/body/F7'] }],
  safety: 2,
  mesh_mm: 2
}

export interface Built {
  answer: BuildAnswer
  out: string
  /** Each progress line, as the app words it. */
  progress: string[]
}

export interface Rig {
  root: string
  project: ProjectRef
  /** The study `s1`. */
  study: ItemInfo
  part: ItemInfo
  torno: TornoStand
  ctx: LimiteCtx
  /** The records of `s1`, newest first. */
  records: BuildRecord[]
  /** The items whose checks limite asked to have run again, in order. */
  rechecks: string[]
  /** The builds of `bracket` whose folders are gone. */
  gone: Set<number>
  /** Where `bracket` stands in the project; null: it is not placed. */
  frame: Frame | null
  /** What limite sent its window, in order. */
  sent: Array<[string, unknown]>
  /** Writes `study.json`: an object as JSON, a string as it is. */
  write(study: unknown): void
  /** Builds `s1` as the app does, handed `bracket`'s build `torno.latest`. */
  build(given?: { signal?: AbortSignal; onProgress?: (line: string) => void }): Promise<Built>
  /** limite's `<study>/refs.json`; null when there is none. */
  refsFile(): { first: number; of: number; faces: Record<Ref, Ref> } | null
  close(): void
}

export function rig(): Rig {
  const root = mkdtempSync(join(tmpdir(), 'molda-limite-'))
  const project: ProjectRef = { id: 'p1', dir: root, name: 'shelf' }
  const study: ItemInfo = { id: 's1', toolkit: 'limite', kind: 'study', dir: join(root, 's1') }
  const part: ItemInfo = { id: 'bracket', toolkit: 'torno', kind: 'part', dir: join(root, 'bracket') }
  mkdirSync(study.dir)
  mkdirSync(part.dir)
  const torno = tornoStand(root)
  const records: BuildRecord[] = []
  const gone = new Set<number>()
  const rechecks: string[] = []
  const sent: Array<[string, unknown]> = []

  const host = {
    ui: { send: (event: string, body: unknown) => void sent.push([event, body]) },
    brief: { checkAgain: (_p: ProjectRef, id: string) => void rechecks.push(id) },
    toolkit: { id: 'limite', dir: fileURLToPath(new URL('..', import.meta.url)), version: '0.1.0' },
    items: {
      get: (_p: ProjectRef, id: string) => [study, part].find((one) => one.id === id) ?? null,
      // The study stands where its part does.
      frame: (_p: ProjectRef, _id: string) => one.frame
    },
    builds: {
      latest: (_p: ProjectRef, id: string, most = 1) => (id === 's1' ? records.slice(0, most) : []),
      out: (_p: ProjectRef, id: string, number: number) => (id === 'bracket' && !gone.has(number) ? join(root, 'out', String(number)) : null)
    },
    storage: {
      dir: async (_p: ProjectRef, ...inside: string[]) => {
        const dir = join(root, '.molda', 'limite', ...inside)
        mkdirSync(dir, { recursive: true })
        return dir
      }
    },
    engine: { start: testEngine.start },
    log: () => {}
  } as unknown as MainHost
  const ctx: LimiteCtx = { host, torno: torno.api, engine: engineOf(host, FAKE), lines: [] }
  let number = 0

  const one: Rig = {
    root,
    project,
    study,
    part,
    torno,
    ctx,
    records,
    gone,
    frame: { position: [0, 0, 0], rotation: [0, 0, 0] },
    rechecks,
    sent,
    write(value) {
      writeFileSync(join(study.dir, 'study.json'), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`)
    },
    async build(given = {}) {
      number += 1
      const out = join(root, '.molda', 'limite', 'builds', 's1', String(number))
      mkdirSync(out, { recursive: true })
      const file = join(study.dir, 'study.json')
      const sources: Record<string, string> = existsSync(file) ? { 'study.json': createHash('sha256').update(readFileSync(file)).digest('hex') } : {}
      const progress: string[] = []
      const context: BuildContext = {
        project,
        number,
        signal: given.signal ?? new AbortController().signal,
        out,
        sources,
        shared: {},
        skipped: [],
        reads: torno.latest === null ? {} : { bracket: { number: torno.latest, out: join(root, 'out', String(torno.latest)) } },
        progress: (line, fraction) => {
          progress.push(fraction === undefined ? line : `${line} (${Math.floor(fraction * 100)}%)`)
          given.onProgress?.(line)
        }
      }
      const answer = await studyKind(ctx).build!(study, context)
      if (!context.signal.aborted) {
        records.unshift({
          item: 's1', number, status: answer.ok ? 'ok' : 'failed', startedAt: '', endedAt: '', verdict: answer.verdict, problems: answer.problems ?? [],
          sources, kept: true, counts: { error: 0, warning: 0, info: 0 }, ...(answer.data === undefined ? {} : { data: answer.data })
        })
      }
      return { answer, out, progress }
    },
    refsFile() {
      const file = join(root, '.molda', 'limite', 's1', 'refs.json')
      return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ReturnType<Rig['refsFile']>) : null
    },
    close: () => rmSync(root, { recursive: true, force: true })
  }
  return one
}
