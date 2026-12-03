import type { MainHost } from '@molda/sdk'
import { describe, expect, it } from 'vitest'
import { type FaceGeometry, type PartMaking, type TornoApi, tornoOf } from './torno'

// An object of torno's own shape, with all it says, the fields limite does not read among them. The typecheck holds it
// to what limite declares, so a field limite reads that torno gives another way shows here.
const face = {
  type: 'plane' as const,
  area: 100,
  centre: [100, 0, 5] as [number, number, number],
  normal: [1, 0, 0] as [number, number, number],
  radius: undefined,
  box: { min: [100, -5, 0] as [number, number, number], max: [100, 5, 10] as [number, number, number] },
  outline: [] as Array<[number, number, number]>,
  mesh: { positions: [100, -5, 0, 100, 5, 0, 100, 5, 10], triangles: [0, 1, 2] }
}

const making = {
  process: 'print' as const,
  material: 'PETG',
  print: { down: [0, 0, -1] as [number, number, number], walls_mm: 1.2, top_bottom_mm: 1, infill: { percent: 40, pattern: 'gyroid' as const }, layer_mm: 0.2 },
  sheet: undefined,
  note: 'for the shop'
}

const torno = {
  api: 1 as const,
  latest: () => ({ build: 12, parts: ['body'] }),
  making: async () => ({ build: 12, parts: { body: { ...making, bed: { face: 'bracket/body/F1' } } }, problems: [] }),
  step: async () => ({ build: 12, file: '/kept/part.step' }),
  face: async () => ({ ...face, ref: 'bracket/body/F7', build: 12 }),
  carry: async () => ({ 'bracket/body/F7': null })
}

const hostGiving = (api: unknown) => ({ use: (id: string) => (id === 'torno' ? api : null) }) as unknown as MainHost

describe("torno's API as limite declares it", () => {
  it("is what torno's object is", async () => {
    const held: TornoApi = torno
    const how: PartMaking = making
    const shape: FaceGeometry = face
    expect(held.api).toBe(1)
    expect(how.process).toBe('print')
    expect(shape.mesh.triangles).toHaveLength(3)
    expect(await held.carry({ id: 'p', dir: '/p', name: 'p' }, ['bracket/body/F7'], 12, 14, { signal: new AbortController().signal })).toEqual({ 'bracket/body/F7': null })
  })

  it('is taken from torno when its api is 1, the object itself', () => {
    expect(tornoOf(hostGiving(torno))).toBe(torno)
  })

  it.each([
    [{ api: 2 }, '2'],
    [{}, 'none'],
    [null, 'none']
  ])('refuses %j in words', (api, gives) => {
    expect(() => tornoOf(hostGiving(api))).toThrow(new Error(`limite needs torno's API 1; this torno gives ${gives}`))
  })
})
