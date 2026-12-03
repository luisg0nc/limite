// For the tests of limite's side of the window: a study's build as the layer and the panel read it, and as much of the
// UI's host as they ask for, over the real three.js. Not part of the module.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildState, SceneControls } from '@molda/sdk'
import type { Layer, LayerContext, LayerPointer, UiHost, ViewContext } from '@molda/sdk/ui'
import * as THREE from 'three'
import type { Result } from '../main/engine'
import type { FacesFile } from '../main/faces'
import type { ProbeAnswer } from '../main/probe'
import type { StudyShown } from '../main/window'

/** What limite's layer reads of a pointer event. */
export type Pointed = Pick<LayerPointer, 'type' | 'ref' | 'point'>

/** The points of the stand-in's solved beam, which is 100 x 10 x 10 mm from the origin. */
const probe = readFileSync(join(import.meta.dirname, '..', 'test', 'fixtures', 'solved', 'probe.bin'))
export const DIAGONAL = Math.hypot(100, 10, 10)

/** A rectangle as torno's mesh of a face: two triangles, from `a` along `u` and `v`, wound to face `u × v`. */
function rectangle(a: number[], u: number[], v: number[]): { positions: number[]; triangles: number[] } {
  const at = (s: number, t: number): number[] => a.map((n, i) => n + s * u[i]! + t * v[i]!)
  return { positions: [...at(0, 0), ...at(1, 0), ...at(1, 1), ...at(0, 1)], triangles: [0, 1, 2, 0, 2, 3] }
}

export const FACES: FacesFile = {
  fixed: [{ name: 'wall', faces: [{ ref: 'bracket/body/F1', centre: [0, 5, 5], normal: [-1, 0, 0], mesh: rectangle([0, 0, 0], [0, 0, 10], [0, 10, 0]) }] }],
  loads: [
    {
      name: 'hook',
      kind: 'force',
      vector: [0, 0, -200],
      faces: [{ ref: 'bracket/body/F2', centre: [100, 5, 5], normal: [1, 0, 0], mesh: rectangle([100, 0, 0], [0, 10, 0], [0, 0, 10]) }]
    },
    {
      name: 'weight',
      kind: 'pressure',
      mpa: 0.05,
      faces: [{ ref: 'bracket/body/F3', centre: [50, 5, 10], normal: [0, 0, 1], mesh: rectangle([0, 0, 10], [100, 0, 0], [0, 10, 0]) }]
    },
    { name: 'own', kind: 'gravity', faces: [] }
  ]
}

export const RESULT: Result = {
  protocol: 1,
  mesh: { nodes: 4210, elements: 1980, size_mm: 2, seconds: 3.2 },
  solve: { seconds: 8, threads: 4 },
  stress: { max_mpa: 9.6, at: [0, 5, 10] },
  mises_max_mpa: 9.6,
  deflection: { max_mm: 0.1905, at: [100, 5, 0] },
  limit: { mpa: 50, is: 'yield' },
  factor: 5.2083,
  governs: 'von Mises',
  estimate: null,
  drawn_scale: 26,
  ramp: [{ at: 0, colour: '#00224e' }, { at: 1, colour: '#fee838' }],
  faces: {}
}

export const shown = (build = 4, partBuild = 12, partNewest = partBuild): StudyShown => ({
  drawn: { build, verdict: 'Holds with a factor of 5.2 (needs 2).', part: { item: 'bracket', build: partBuild } },
  partNewest,
  turned: false
})

export const PROJECT = { id: 'p1', dir: '/p', name: 'lamp' }
const ITEM = { id: 's1', toolkit: 'limite', kind: 'study' }

export function uiRig() {
  /** What listens to how an item's builds stand, with the item, and to what the main side sends. */
  const building = new Set<{ item: string; fn: (state: BuildState) => void }>()
  const hearing = new Set<{ event: string; fn: (body: unknown) => void }>()
  /** What the layers' scene has heard of its item's build. */
  const drawing = new Set<(build: { number: number } | null) => void>()
  const watching = new Set<(controls: SceneControls) => void>()
  let held: SceneControls = { clip: null, offsets: {}, hidden: [] }
  const pointing = new Set<(e: LayerPointer) => void>()
  const rig = {
    /** What the main side answers of the study. */
    shown: shown() as StudyShown,
    /** What it answers of the probe. */
    probe: null as ProbeAnswer | null,
    /** The pointer, as the layer is told of it. */
    point: (e: Pointed): void => [...pointing].forEach((fn) => fn(e as LayerPointer)),
    faces: structuredClone(FACES) as FacesFile,
    result: structuredClone(RESULT) as Result,
    calls: [] as Array<[string, unknown]>,
    /** Each file asked for, as `<build>/<name>`. */
    fetched: [] as string[],
    /** Files that are not there. */
    gone: new Set<string>(),
    changes: [] as Array<Partial<SceneControls>>,
    set(change: Partial<SceneControls>): void {
      held = structuredClone({ ...held, ...change })
      for (const fn of [...watching]) fn(structuredClone(held))
    },
    /** The build a layer's context says to draw. */
    build: 4 as number | null,
    /** The scene's build changes. */
    built(number: number | null): void {
      rig.build = number
      for (const fn of [...drawing]) fn(number === null ? null : { number })
    },
    /** The app says how an item's builds stand. */
    stand(item: string, status: BuildState['status'], number: number | null): void {
      for (const one of [...building]) if (one.item === item) one.fn({ item, status, number, stale: false })
    },
    /** The main side sends an event. */
    send(event: string, body: unknown): void {
      for (const one of [...hearing]) if (one.event === event) one.fn(body)
    },
    listening: (): number => building.size + hearing.size + drawing.size + watching.size + pointing.size,
    redraws: 0,
    host: undefined as unknown as UiHost,
    fetch: (url: string) => fetchFile(rig, url),
    attach(attach: (layer: Layer, ctx: LayerContext) => () => void) {
      const group = new THREE.Group()
      const detach = attach(
        { group, onPointer: (fn) => (pointing.add(fn), () => void pointing.delete(fn)), targets: { add: () => {}, remove: () => {} }, redraw: () => void rig.redraws++ },
        {
          project: PROJECT,
          item: ITEM,
          controls: { get: () => structuredClone(held), on: () => () => {} },
          alternate: null,
          get build() {
            return rig.build === null ? null : { number: rig.build }
          },
          onBuild: (fn) => (drawing.add(fn), () => void drawing.delete(fn))
        }
      )
      return { group, detach }
    }
  }
  rig.host = {
    toolkit: { id: 'limite', version: '0.1.0' },
    call: async (op: string, body: unknown) => {
      rig.calls.push([op, body])
      return structuredClone(op === 'probe' ? rig.probe : rig.shown)
    },
    builds: {
      url: (_project: unknown, item: string, build: number, name: string) => `molda-project://p1/${item}/${build}/${name}`,
      on: (item: string, fn: (state: BuildState) => void) => {
        const one = { item, fn }
        building.add(one)
        return () => void building.delete(one)
      }
    },
    on: (event: string, fn: (body: unknown) => void) => {
      const one = { event, fn }
      hearing.add(one)
      return () => void hearing.delete(one)
    },
    scene: {
      three: THREE,
      controls: {
        get: () => structuredClone(held),
        set: (_item: string, change: Partial<SceneControls>) => (rig.changes.push(structuredClone(change)), rig.set(change)),
        on: (_item: string, fn: (controls: SceneControls) => void) => (watching.add(fn), () => void watching.delete(fn))
      }
    }
  } as unknown as UiHost
  return rig
}

/** What stands for the window's `fetch` of the rig's build files: each test puts it in place. */
async function fetchFile(rig: { fetched: string[]; gone: Set<string>; faces: FacesFile; result: Result }, url: string) {
  const [build, name] = url.split('/').slice(-2) as [string, string]
  rig.fetched.push(`${build}/${name}`)
  if (rig.gone.has(name)) return { ok: false }
  const files: Record<string, () => unknown> = {
    'faces.json': () => structuredClone(rig.faces),
    'result.json': () => structuredClone(rig.result),
    'job.json': () => ({ material: { name: 'PETG' } })
  }
  return {
    ok: true,
    json: async () => files[name]!(),
    arrayBuffer: async () => new Uint8Array(probe).buffer
  }
}

export function viewContext(build: number | null = 4, compare: ViewContext['compare'] = null) {
  const heard = new Set<(b: { number: number } | null) => void>()
  const ctx = {
    project: PROJECT,
    item: ITEM,
    build: build === null ? null : { number: build },
    compare,
    onBuild: (fn: (b: { number: number } | null) => void) => (heard.add(fn), () => void heard.delete(fn))
  }
  return {
    ctx: ctx as unknown as ViewContext,
    built(number: number): void {
      ctx.build = { number }
      for (const fn of [...heard]) fn(ctx.build)
    }
  }
}
