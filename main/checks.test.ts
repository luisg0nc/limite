import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CheckResult } from '@molda/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { registerChecks } from './checks'
import { solvedRig, type SolvedRig } from './testSolved'
import { PETG, PRINT_SETTINGS, STUDY } from './testTorno'

// The stand-in's rules: with F N in all, stress 0.25 F MPa, deflection 0.001 F mm, factor 50 / stress. 20 N of PETG is
// 5 MPa, 0.02 mm and a factor of 10; 200 N is 50 MPa, 0.2 mm and a factor of 1.
const withForce = (newtons: number, more: object = {}) => ({ ...STUDY, loads: [{ name: 'hook', force_n: [0, 0, -newtons], faces: ['bracket/body/F7'] }], ...more })

let r: SolvedRig
beforeEach(() => {
  r = solvedRig()
  registerChecks(r.ctx)
  r.write(withForce(20))
})
afterEach(() => {
  vi.unstubAllEnvs()
  r.close()
})

/** Runs a check on the newest good build of `s1`, as the app does. */
async function check(id: string, params: object = {}): Promise<CheckResult> {
  const def = r.checks.get(id)!
  const { number } = r.records.find((record) => record.status === 'ok')!
  const out = r.ctx.host.builds.out(r.project, 's1', number)!
  return def.run(r.study, z.strictObject(def.input).parse(params), { project: r.project, build: { number, out }, signal: new AbortController().signal })
}

describe('the checks', () => {
  it('are three, of a study, with the params each takes', () => {
    expect([...r.checks.keys()]).toEqual(['holds', 'stress-under', 'deflects-less'])
    for (const def of r.checks.values()) {
      expect(def.kind).toBe('study')
      expect(def.name).not.toBe('')
      expect(def.description).not.toBe('')
    }
    expect([...r.checks.values()].map((def) => Object.keys(def.input))).toEqual([[], ['mpa'], ['mm']])
    expect(z.strictObject(r.checks.get('stress-under')!.input).safeParse({ mpa: 0 }).success).toBe(false)
    expect(z.strictObject(r.checks.get('deflects-less')!.input).safeParse({ mm: -1 }).success).toBe(false)
  })

  describe('holds', () => {
    it("passes where the factor is at least the study's safety", async () => {
      await r.build()
      expect(await check('holds')).toEqual({ state: 'passing', words: 'Passing: a factor of 10.0, needs 2' })
    })

    it('passes at exactly the safety', async () => {
      r.write(withForce(20, { safety: 10 }))
      await r.build()
      expect(await check('holds')).toEqual({ state: 'passing', words: 'Passing: a factor of 10.0, needs 10' })
    })

    it('fails under it, and never rounds the factor up', async () => {
      // 200 / 101 = 1.98, which must not read as 2.0.
      r.write(withForce(101))
      await r.build()
      expect(await check('holds')).toEqual({ state: 'failing', words: 'Failing: a factor of 1.9, needs 2' })
    })

    it('holds to the safety the build was solved with, not to what study.json says since', async () => {
      await r.build()
      r.write(withForce(20, { safety: 10 }))
      expect(await check('holds')).toMatchObject({ words: 'Passing: a factor of 10.0, needs 2' })
    })
  })

  describe('stress-under', () => {
    it('passes and fails by the governing stress', async () => {
      await r.build()
      expect(await check('stress-under', { mpa: 20 })).toEqual({ state: 'passing', words: 'Passing: 5 MPa at most, under 20 MPa' })
      expect(await check('stress-under', { mpa: 4 })).toEqual({ state: 'failing', words: 'Failing: 5 MPa at most, over 4 MPa' })
    })

    it('never rounds a stress down to the limit it is over', async () => {
      r.write(withForce(80.01))
      await r.build()
      expect(await check('stress-under', { mpa: 20 })).toEqual({ state: 'failing', words: 'Failing: 20.1 MPa at most, over 20 MPa' })
    })

    it('says which stress governs when it is not von Mises', async () => {
      const { out } = await r.build()
      const result = { ...(r.records[0]!.data as { result: object }).result, governs: 'pull between layers' }
      writeFileSync(join(out, 'result.json'), JSON.stringify(result))
      expect(await check('stress-under', { mpa: 20 })).toMatchObject({ words: 'Passing: 5 MPa of pull between layers at most, under 20 MPa' })
    })
  })

  describe('deflects-less', () => {
    it('passes and fails by the largest deflection, which is its value in mm', async () => {
      await r.build()
      expect(await check('deflects-less', { mm: 1 })).toEqual({ state: 'passing', words: 'Passing: 0.02 mm at most, under 1 mm', value: 0.02 })
      expect(await check('deflects-less', { mm: 0.01 })).toEqual({ state: 'failing', words: 'Failing: 0.02 mm at most, over 0.01 mm', value: 0.02 })
    })
  })

  it.each([
    ['holds', {}],
    ['stress-under', { mpa: 20 }],
    ['deflects-less', { mm: 1 }]
  ])("ends %s's words with (estimate) for a printed part", async (id, params) => {
    r.torno.making = { body: { ...PETG, process: 'print', print: { down: [0, 0, -1], ...PRINT_SETTINGS } } }
    await r.build()
    expect((await check(id, params)).words).toMatch(/ \(estimate\)$/)
  })

  // Review Focus 1: a verdict of a study that came from an older build of its part says so.
  it.each([
    ['holds', {}],
    ['stress-under', { mpa: 20 }],
    ['deflects-less', { mm: 1 }]
  ])('leaves %s unchecked once the part has a newer good build, until the study is built again', async (id, params) => {
    await r.build()
    expect((await check(id, params)).state).toBe('passing')
    r.torno.latest = 14
    expect(await check(id, params)).toEqual({ state: 'unchecked', words: 'Not checked: bracket changed since s1 #1 solved it (#12; now #14)' })
    await r.build()
    expect((await check(id, params)).state).toBe('passing')
  })

  it('is unchecked while the part has no good build', async () => {
    await r.build()
    r.torno.latest = null
    expect(await check('holds')).toEqual({ state: 'unchecked', words: 'Not checked: bracket has no good build now, and s1 #1 solved #12' })
  })

  it('is unchecked where the result cannot be read', async () => {
    const { out } = await r.build()
    const cannot = { state: 'unchecked', words: 'Not checked: what s1 #1 solved cannot be read' }
    writeFileSync(join(out, 'result.json'), '{"factor":"3"}')
    expect(await check('holds')).toEqual(cannot)
    rmSync(join(out, 'result.json'))
    expect(await check('holds')).toEqual(cannot)
  })

  it('is unchecked for a record that does not say what it solved', async () => {
    await r.build()
    delete r.records[0]!.data
    expect(await check('holds')).toEqual({ state: 'unchecked', words: 'Not checked: what s1 #1 solved cannot be read' })
  })

  // A turn of the part is no build, and gravity was solved along the way it stood.
  describe('of a study with gravity whose part was turned since', () => {
    const weighed = () => withForce(20, { loads: [{ name: 'hook', force_n: [0, 0, -20], faces: ['bracket/body/F7'] }, { name: 'own weight', gravity: true }] })

    it.each([
      ['holds', {}],
      ['stress-under', { mpa: 20 }],
      ['deflects-less', { mm: 1 }]
    ])('leaves %s unchecked, and passes again once turned back', async (id, params) => {
      r.write(weighed())
      await r.build()
      r.frame = { position: [0, 0, 0], rotation: [90, 0, 0] }
      expect(await check(id, params)).toEqual({ state: 'unchecked', words: 'Not checked: the part was turned since #1: build again' })
      r.frame = { position: [40, 0, 0], rotation: [0, 0, 30] }
      expect((await check(id, params)).state).toBe('passing')
    })

    it('passes after it is built again as it stands', async () => {
      r.write(weighed())
      await r.build()
      r.frame = { position: [0, 0, 0], rotation: [90, 0, 0] }
      await r.build()
      expect((await check('holds')).state).toBe('passing')
    })

    it('says nothing of a turn where nothing weighs', async () => {
      await r.build()
      r.frame = { position: [0, 0, 0], rotation: [90, 0, 0] }
      expect((await check('holds')).state).toBe('passing')
    })
  })

  // The app runs a study's checks after its own good builds alone: a new build of the part is none, and the study's build
  // after it may wait, fail or be cancelled.
  it("has the study's checks run again as its build starts, even one that fails", async () => {
    await r.build()
    r.rechecks.length = 0
    r.torno.latest = 14
    r.torno.likes = { 'bracket/body/F7': null }
    let during: CheckResult | undefined
    r.ctx.host.brief.checkAgain = (_project, item) => {
      r.rechecks.push(item)
      void check('holds').then((answer) => (during = answer))
    }
    expect((await r.build()).answer.ok).toBe(false)
    expect(r.rechecks).toEqual(['s1'])
    await vi.waitFor(() => expect(during).toMatchObject({ state: 'unchecked' }))
  })
})
