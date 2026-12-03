import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { KindDef } from '@molda/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { studyKind } from './kind'
import { PRINT_SETTINGS, type Rig, rig, STUDY } from './testTorno'

let r: Rig
let kind: KindDef
beforeEach(() => {
  r = rig()
  kind = studyKind(r.ctx)
  r.write(STUDY)
})
afterEach(() => r.close())

const printed = (down: [number, number, number], material = 'PETG') => ({ body: { process: 'print' as const, material, print: { down, ...PRINT_SETTINGS } } })

/** A build made, as the app hands it to `diff`: its record and its folder. */
async function side(): Promise<{ record: Rig['records'][number]; out: string }> {
  const { out } = await r.build()
  return { record: r.records[0]!, out }
}
type Side = Awaited<ReturnType<typeof side>>

const diff = (from: Side, to: Side) => kind.diff!(r.study, from, to, { project: r.project, signal: new AbortController().signal })

describe('diff: what changed between two solves', () => {
  it('names both faces on the bed and both factors', async () => {
    r.torno.making = printed([0, 0, -1])
    const flat = await side()
    r.torno.making = printed([1, 0, 0])
    // Half the force, so that the factor is another.
    r.write({ ...STUDY, loads: [{ ...STUDY.loads[0], force_n: [0, 0, -100] }] })
    const standing = await side()
    expect((await diff(flat, standing)).lines).toEqual([
      'Factor: 0.50 in #1, 1.0 in #2.',
      'Largest stress: 50 MPa in #1, 25 MPa in #2.',
      'Bends at most: 0.2 mm in #1, 0.1 mm in #2.',
      'On the bed: -z in #1, +x in #2.'
    ])
  })

  it("hands the views both results, each with its part's build and how it was made", async () => {
    r.torno.making = printed([0, 0, -1])
    const from = await side()
    r.torno.latest = 14
    r.torno.making = printed([0.6, 0, -0.8])
    const to = await side()
    const { lines, data } = await diff(from, to)
    expect(lines).toEqual(['On the bed: -z in #1, (0.6, 0, -0.8) in #2.', 'Part: bracket #12 in #1, bracket #14 in #2.'])
    const result = (one: Side) => JSON.parse(readFileSync(join(one.out, 'result.json'), 'utf8'))
    expect(data).toEqual({
      from: { result: result(from), part: { item: 'bracket', build: 12 }, material: 'PETG', down: [0, 0, -1] },
      to: { result: result(to), part: { item: 'bracket', build: 14 }, material: 'PETG', down: [0.6, 0, -0.8] }
    })
    expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThan(1024 * 1024)
  })

  it('says what governs and the material, and that one of the two was not printed', async () => {
    const even = await side()
    r.torno.making = printed([0, 0, -1], 'PLA')
    const layered = await side()
    expect((await diff(even, layered)).lines).toEqual([
      'Factor: 1.0 in #1, 0.55 in #2.',
      'Governs: von Mises in #1, pull between layers in #2.',
      'Material: PETG in #1, PLA in #2.',
      'On the bed: not solved as printed in #1, -z in #2.'
    ])
  })

  it('says that a material of one name has other numbers', async () => {
    const own = { name: 'PETG', e_mpa: 2100, poisson: 0.38, density: 1.27e-9, limit_mpa: 50, limit_is: 'yield', source: 'the person' }
    const from = await side()
    r.write({ ...STUDY, material: { ...own, e_mpa: 1500 } })
    const to = await side()
    expect((await diff(from, to)).lines).toEqual(['Material: PETG has other numbers in #2 than in #1.'])
  })

  it('says how each of two prints was filled', async () => {
    r.torno.making = printed([0, 0, -1])
    const from = await side()
    r.write({ ...STUDY, making: { walls_mm: 2, infill: { percent: 40, pattern: 'grid' } } })
    const to = await side()
    expect((await diff(from, to)).lines).toEqual(['Filled: walls 1.2 mm, top and bottom 0.8 mm, 20% gyroid in #1, walls 2 mm, top and bottom 0.8 mm, 40% grid in #2.'])
  })

  it('says so when none of it differs', async () => {
    const from = await side()
    const to = await side()
    expect((await diff(from, to)).lines).toEqual(['The factor, what governs, the largest stress and deflection, the material, the face on the bed and the part build are the same in #1 and #2.'])
  })

  it('refuses a build that failed, which has no result', async () => {
    const good = await side()
    r.write({ ...STUDY, fixed: [] })
    const bad = await side()
    await expect(diff(good, bad)).rejects.toThrow('#2 failed, so it has no result to compare')
    await expect(diff(bad, good)).rejects.toThrow('#2 failed, so it has no result to compare')
  })

  it('refuses a build whose record or job cannot be read', async () => {
    const from = await side()
    const to = await side()
    await expect(diff(from, { ...to, record: { ...to.record, data: { part: 3 } } })).rejects.toThrow('what #2 found cannot be read')
    writeFileSync(join(to.out, 'job.json'), '{')
    await expect(diff(from, to)).rejects.toThrow('what #2 was solved with cannot be read')
    rmSync(join(to.out, 'job.json'))
    await expect(diff(from, to)).rejects.toThrow('what #2 was solved with cannot be read')
  })
})
