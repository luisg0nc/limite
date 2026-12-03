import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildAnswer, KindDef } from '@molda/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { studyKind } from './kind'
import { readStudy } from './study'
import { PRINT_SETTINGS, type Rig, rig, STUDY } from './testTorno'

let r: Rig
let kind: KindDef
beforeEach(() => {
  r = rig()
  kind = studyKind(r.ctx)
  r.write(STUDY)
})
afterEach(() => {
  vi.unstubAllEnvs()
  r.close()
})

const F3 = 'bracket/body/F3'
const F7 = 'bracket/body/F7'
const F9 = 'bracket/body/F9'

/** The stand-in's log: one line a run. */
function logged(): Array<{ argv: string[]; pid: number; job?: any }> {
  const file = join(r.root, 'engine.log')
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
}
const log = () => vi.stubEnv('FAKE_LIMITE_LOG', join(r.root, 'engine.log'))
const solves = () => logged().filter((run) => run.argv[0] === 'solve')

const light = { ...STUDY, loads: [{ name: 'hook', force_n: [0, 0, -20], faces: [F7] }] }
const OWN = { name: 'PETG-CF', e_mpa: 3800, poisson: 0.35, density: 1.3e-9, limit_mpa: 45, limit_is: 'tensile', source: "the person, from the maker's datasheet" }

const errorsOf = (answer: BuildAnswer) => (answer.problems ?? []).filter((one) => (one.severity ?? 'error') === 'error')

/** A failed build with one error: its words, which are the verdict, and its code. */
function expectFailed(answer: BuildAnswer, code: string, words: string | RegExp): void {
  expect(answer.ok).toBe(false)
  expect(errorsOf(answer)).toHaveLength(1)
  expect(errorsOf(answer)[0].code).toBe(code)
  if (typeof words === 'string') expect(answer.verdict).toBe(words)
  else expect(answer.verdict).toMatch(words)
  expect(errorsOf(answer)[0].message).toBe(answer.verdict)
}

describe('the kind', () => {
  it('is a long one of one source, one at a time, whose two results last', () => {
    expect(kind).toMatchObject({ kind: 'study', name: 'Study', sources: ['study.json'], long: true, atOnce: 1 })
    expect(['stress', 'bent', 'wall', 'stress/F1'].map((rest) => kind.lasting!(rest))).toEqual([true, true, false, false])
  })

  it('takes the part as the input of a new study', () => {
    expect(Object.keys(kind.createInput!)).toEqual(['part'])
    expect((kind.createInput!.part as { description?: string }).description).toBe('The torno part to study')
  })

  it("writes a template with the part's newest build", async () => {
    r.torno.latest = 14
    const files = await kind.create!(r.study, { project: r.project, input: { part: 'bracket' } })
    expect(Object.keys(files)).toEqual(['study.json'])
    const text = files['study.json'] as string
    const file = JSON.parse(text)
    expect(file).toMatchObject({ format: 1, part: 'bracket', of_build: 14, fixed: [], loads: [], safety: 2 })
    expect(file.note).toMatch(/fixed.*loads/s)
    // The example ref is of a body the part has.
    r.torno.api.latest = () => ({ build: 14, parts: ['plate', 'lid'] })
    const named = await kind.create!(r.study, { project: r.project, input: { part: 'bracket' } })
    expect(JSON.parse(named['study.json'] as string).note).toContain('bracket/plate/F1')
    // All that is wrong with it is what is still to fill in.
    const { problems } = readStudy(text)
    expect(problems.map((one) => one.message)).toEqual([expect.stringMatching(/fixed set/), expect.stringMatching(/load/)])
  })

  it('writes one with no of_build for a part with no good build', async () => {
    r.torno.latest = null
    const files = await kind.create!(r.study, { project: r.project, input: { part: 'bracket' } })
    expect(JSON.parse(files['study.json'] as string)).not.toHaveProperty('of_build')
  })

  const reads = () => kind.reads!(r.study, { project: r.project, signal: new AbortController().signal })

  it('reads the part, and stands where it stands', async () => {
    expect(await reads()).toEqual({ items: ['bracket'], placedWith: 'bracket' })
    r.write({ ...STUDY, fixed: [], loads: [] })
    expect(await reads()).toEqual({ items: ['bracket'], placedWith: 'bracket' })
  })

  it.each([['{'], ['{"part": 3}'], [`{"part": "bracket", "note": "${'x'.repeat(70_000)}"}`]])('reads nothing of a file it cannot read (%#)', async (text) => {
    r.write(text)
    expect(await reads()).toEqual({ items: [] })
  })

  // The app asks what a study reads at each change of the project's items, a move of its part among them.
  it('tells its window each time it is asked and finds its part turned another way', async () => {
    const told = ['turned', { project: 'p1', item: 's1' }]
    await reads()
    await reads()
    expect(r.sent).toEqual([])
    r.frame = { position: [0, 0, 0], rotation: [90, 0, 0] }
    await reads()
    await reads()
    expect(r.sent).toEqual([told])
    // Moved, and turned about the way gravity pulls: it stands as before, as gravity goes.
    r.frame = { position: [8, 0, 0], rotation: [90, 0, 0] }
    await reads()
    expect(r.sent).toEqual([told])
    r.frame = { position: [0, 0, 0], rotation: [0, 0, 30] }
    await reads()
    expect(r.sent).toEqual([told, told])
    // Not placed, it has its own -z, as it had.
    r.frame = null
    await reads()
    expect(r.sent).toEqual([told, told])
  })

  it('describes the stress and the bent part by the newest good build', async () => {
    const describe_ = (ref: string) => kind.describe!(ref, r.study, { project: r.project })
    expect(await describe_('s1/stress')).toBeNull()
    await r.build()
    expect(await describe_('s1/stress')).toEqual({ label: 'Stress', line: 'Stress of bracket #12, as solved in s1 #1' })
    expect(await describe_('s1/bent')).toEqual({ label: 'Bent', line: 'Stress of bracket #12 as it bends, as solved in s1 #1' })
    expect(await describe_('s1/wall')).toBeNull()
  })
})

describe('a build', () => {
  it('solves the part, and carries the faces, the force and the material in its job', async () => {
    log()
    const { answer, out, progress } = await r.build()
    expect(answer.ok).toBe(true)
    const job = JSON.parse(readFileSync(join(out, 'job.json'), 'utf8'))
    expect(solves()[0].job).toEqual(job)
    expect(job).toEqual({
      protocol: 1,
      step: join(r.root, 'bracket-12.step'),
      faces: {
        [F3]: { type: 'plane', area: 100, centre: [5, 5, 3], normal: [0, 0, 1], mesh: expect.anything() },
        [F7]: { type: 'plane', area: 100, centre: [5, 5, 7], normal: [0, 0, 1], mesh: expect.anything() }
      },
      fixed: [{ name: 'wall', faces: [F3] }],
      loads: [{ name: 'hook', force_n: [0, 0, -200], faces: [F7] }],
      material: { name: 'PETG', kind: 'even', e_mpa: 2100, poisson: 0.38, density: 1.27e-9, limit_mpa: 50, limit_is: 'yield' },
      mesh: { size_mm: 2, most_elements: 200_000 },
      threads: expect.any(Number),
      run_s: 540
    })
    expect(job.threads).toBeGreaterThanOrEqual(1)
    expect(job.threads).toBeLessThanOrEqual(8)
    expect(r.torno.calls.step).toEqual([{ build: 12, parts: ['body'] }])
    expect(progress.filter((line) => ['Reading the study', 'Meshing', 'Solving (50%)', 'Drawing'].includes(line))).toEqual(['Reading the study', 'Meshing', 'Solving (50%)', 'Drawing'])
    expect(progress[0]).toBe('Reading the study')
    expect(progress.at(-1)).toBe('Drawing')
    expect(existsSync(join(out, 'faces.json'))).toBe(true)
  })

  it('says whether the part holds, in one line', async () => {
    const { answer } = await r.build()
    expect(answer.verdict).toBe('Does not hold: a factor of 1.0, needs 2: 50 MPa at most, at (50, 0, 10) mm, of 50 MPa (yield of PETG); bends 0.2 mm at most.')
    r.write(light)
    expect((await r.build()).answer.verdict).toBe('Holds with a factor of 10.0 (needs 2): 5 MPa at most, at (50, 0, 10) mm, of 50 MPa (yield of PETG); bends 0.02 mm at most.')
  })

  it('never rounds a factor up past what is needed', async () => {
    // 0.25 F against 50 MPa: 100.5 N is a factor of 1.990.
    r.write({ ...STUDY, loads: [{ name: 'hook', force_n: [0, 0, -100.5], faces: [F7] }] })
    expect((await r.build()).answer.verdict).toMatch(/^Does not hold: a factor of 1\.9, needs 2: /)
  })

  it('answers a scene that stands in for the part, with its legend and the limit it is held to', async () => {
    r.write({ ...STUDY, safety: 2 })
    const { answer, out } = await r.build()
    expect(answer.scene).toMatchObject({ glb: join(out, 'study.glb'), refs: join(out, 'study.refs.json'), version: expect.stringMatching(/^[0-9a-f]{16}$/), covers: true })
    const { legend } = answer.scene!
    expect(legend).toMatchObject({ label: 'Stress, von Mises', unit: 'MPa', min: 0, max: 50, marks: [{ value: 25, label: 'allowed' }] })
    expect(legend!.ramp).toHaveLength(9)
    expect(legend).not.toHaveProperty('note')
  })

  it('ends the legend at the largest von Mises, which a printed part may not be held to', async () => {
    const solve = r.ctx.engine.solve
    r.ctx.engine.solve = async (...args) => ({ ...(await solve(...args)), mises_max_mpa: 80 }) as never
    expect((await r.build()).answer.scene!.legend).toMatchObject({ max: 80, marks: [{ value: 25 }] })
  })

  it('fails in its own words for a result with no stress, which no legend could be drawn of', async () => {
    const solve = r.ctx.engine.solve
    r.ctx.engine.solve = async (...args) => ({ ...(await solve(...args)), mises_max_mpa: 0 }) as never
    const { answer } = await r.build()
    expectFailed(answer, 'solve', 'There is no stress to show: the loads balance each other or are zero. Check the loads in study.json.')
    expect(answer.scene).toBeUndefined()
  })

  it('draws no mark for a limit past the largest stress', async () => {
    r.write(light)
    expect((await r.build()).answer.scene!.legend).not.toHaveProperty('marks')
  })

  it('keeps the result, the part build and the faces as solved', async () => {
    const { answer, out } = await r.build()
    expect(answer.data).toEqual({
      result: JSON.parse(readFileSync(join(out, 'result.json'), 'utf8')),
      part: { item: 'bracket', build: 12 },
      safety: 2,
      faces: { [F3]: F3, [F7]: F7 }
    })
  })

  it('keeps its data within what a record holds, with the most faces a study may name', async () => {
    const sets = (from: number) => Array.from({ length: 16 }, (_, s) => Array.from({ length: 64 }, (_f, f) => `bracket/body/F${from + s * 64 + f}`))
    r.write({
      ...STUDY,
      fixed: sets(0).map((faces, i) => ({ name: `wall ${i}`, faces })),
      loads: sets(2000).map((faces, i) => ({ name: `hook ${i}`, force_n: [0, 0, -1], faces }))
    })
    const { answer } = await r.build()
    expect(answer.ok).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(answer.data))).toBeLessThanOrEqual(64 * 1024)
    expect(answer.data).toMatchObject({ part: { build: 12 } })
  }, 30_000)

  it('passes on the warnings of the study, naming the build it took', async () => {
    r.write({ ...STUDY, of_build: undefined, safety: undefined })
    const { answer } = await r.build()
    expect(answer.ok).toBe(true)
    expect(answer.problems).toEqual([
      { code: 'study', severity: 'warning', message: expect.stringMatching(/no safety/) },
      { code: 'study', severity: 'warning', message: 'study.json has no of_build: limite took bracket #12 as the build these faces are of.' }
    ])
  })

  it('goes on naming the first build it took, with no of_build, after the part is built again', async () => {
    r.write({ ...STUDY, of_build: undefined })
    await r.build()
    r.torno.latest = 14
    const { answer } = await r.build()
    expect(answer.problems!.map((one) => one.message)).toEqual(['study.json has no of_build: limite took bracket #12 as the build these faces are of.'])
  })

  const printedPart =(over: object = {}) => ({ body: { process: 'print' as const, material: 'PETG', print: { down: [0, 0, -1] as [number, number, number], ...PRINT_SETTINGS, ...over } } })

  it("solves a printed part by its layers, with torno's face on the bed and its infill", async () => {
    r.torno.making = printedPart({ layer_mm: 0.2 })
    const { answer, out } = await r.build()
    const job = JSON.parse(readFileSync(join(out, 'job.json'), 'utf8'))
    expect(job.material).toEqual({
      name: 'PETG', kind: 'layered', e_mpa: 2100, poisson: 0.38, density: 1.27e-9, limit_mpa: 50, limit_is: 'yield',
      down: [0, 0, -1], layers: { e_z_mpa: 1680, pull_z_mpa: 25, shear_z_mpa: 20 }, print: PRINT_SETTINGS
    })
    const estimate = 'printed in layers, -z on the bed; layer strengths are typical values for PETG, not of this printer; infill 20% gyroid taken as an even, weaker core'
    expect(answer.verdict).toBe(`Does not hold: a factor of 0.50, needs 2: 50 MPa of pull between layers at most, at (50, 0, 10) mm, of 25 MPa (pull between layers of PETG); bends 0.2 mm at most. Estimate: ${estimate}.`)
    expect(answer.scene!.legend!.note).toBe('Estimate: printed in layers, -z on the bed')
    expect(JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'))).toHaveProperty('estimate', estimate)
    expect(answer.data).toHaveProperty('result.estimate', estimate)
  })

  it("has the study's infill over torno's", async () => {
    r.torno.making = printedPart()
    r.write({ ...STUDY, making: { infill: { percent: 80, pattern: 'lines' } } })
    const { out } = await r.build()
    expect(JSON.parse(readFileSync(join(out, 'job.json'), 'utf8')).material.print).toEqual({ ...PRINT_SETTINGS, infill: { percent: 80, pattern: 'lines' } })
  })

  it('fails for a printed part that does not say how it is filled, and writes no job', async () => {
    log()
    r.torno.making = { body: { process: 'print', material: 'PETG', print: { down: [0, 0, -1], walls_mm: 1.2 } } }
    const { answer, out } = await r.build()
    expectFailed(answer, 'making', `bracket's making.json does not say top_bottom_mm and infill under "print": settle them there, and with the person if you cannot tell.`)
    expect(existsSync(join(out, 'job.json'))).toBe(false)
    expect(solves()).toEqual([])
  })

  it('says on the legend what a printed part is allowed in von Mises, and the layer limit that governs', async () => {
    r.torno.making = printedPart()
    const solve = r.ctx.engine.solve
    let found: object = { mises_max_mpa: 80, limit: { mpa: 20, is: 'tensile' }, governs: 'pull between layers' }
    r.ctx.engine.solve = async (...args) => ({ ...(await solve(...args)), ...found }) as never
    // PETG's own 50 MPa over a safety of 2, whatever the layers are held to.
    expect((await r.build()).answer.scene!.legend!.marks).toEqual([{ value: 25, label: 'allowed' }, { value: 20, label: 'pull between layers' }])
    found = { mises_max_mpa: 80, limit: { mpa: 15, is: 'shear' }, governs: 'shear between layers' }
    expect((await r.build()).answer.scene!.legend!.marks).toEqual([{ value: 25, label: 'allowed' }, { value: 15, label: 'shear between layers' }])
    // Each only where the colours reach it.
    found = { mises_max_mpa: 22, limit: { mpa: 20, is: 'tensile' }, governs: 'pull between layers' }
    expect((await r.build()).answer.scene!.legend!.marks).toEqual([{ value: 20, label: 'pull between layers' }])
    found = { mises_max_mpa: 10, limit: { mpa: 20, is: 'tensile' }, governs: 'pull between layers' }
    expect((await r.build()).answer.scene!.legend).not.toHaveProperty('marks')
    // With von Mises governing, it is what the result is held to, which of a weak core is less than the material's.
    found = { mises_max_mpa: 80, limit: { mpa: 10, is: 'yield' }, governs: 'von Mises' }
    expect((await r.build()).answer.scene!.legend!.marks).toEqual([{ value: 5, label: 'allowed' }])
  })

  const GRAVITY = { ...STUDY, loads: [{ name: 'hook', force_n: [0, 0, -200], faces: [F7] }, { name: 'air', pressure_mpa: 0.05, faces: [F9] }, { name: 'own weight', gravity: true }] }
  const jobOf = (out: string) => JSON.parse(readFileSync(join(out, 'job.json'), 'utf8'))

  it('sends a pressure and gravity in the job, on the faces as they are now', async () => {
    r.write(GRAVITY)
    r.torno.latest = 14
    r.torno.likes = { [F9]: 'bracket/body/F11' }
    const { answer, out } = await r.build()
    expect(jobOf(out).loads).toEqual([GRAVITY.loads[0], { name: 'air', pressure_mpa: 0.05, faces: ['bracket/body/F11'] }, { name: 'own weight', gravity: true }])
    expect(jobOf(out).down_g).toEqual([0, 0, -1])
    expect(Object.keys(jobOf(out).faces)).toEqual([F3, F7, 'bracket/body/F11'])
    // The record keeps the way gravity was solved along, which a turn of the part since is held against.
    expect(answer.data).toHaveProperty('down_g', [0, 0, -1])
    // 200 N, 0.05 MPa on 100 mm², and 1 N of the stand-in's for the weight.
    expect(answer.data).toHaveProperty('result.stress.max_mpa', 0.25 * 206)
  })

  it.each<[string, [number, number, number], [number, number, number]]>([
    ['on its back, a quarter turn about x', [90, 0, 0], [0, -1, 0]],
    ['a quarter turn about y', [0, 90, 0], [1, 0, 0]],
    ['upside down', [180, 0, 0], [0, 0, 1]],
    ['turned about z as well, which turns nothing downward', [90, 0, 30], [0, -1, 0]],
    ['turned about all three', [90, 90, 90], [1, 0, 0]],
    ['tilted', [30, 0, 0], [0, -0.5, -0.8660254038]]
  ])("pulls along the project's -z in the part's frame: %s", async (_what, rotation, down) => {
    r.write(GRAVITY)
    r.frame = { position: [10, 20, 30], rotation }
    const { out } = await r.build()
    const said = jobOf(out).down_g as number[]
    // The window's arrow is along the same.
    expect(JSON.parse(readFileSync(join(out, 'faces.json'), 'utf8')).loads[2]).toMatchObject({ kind: 'gravity', vector: said })
    said.forEach((n, i) => expect(n).toBeCloseTo(down[i]!, 9))
    // No -0, which a quarter turn leaves, nor what is left of a sine of 180.
    expect(said.every((n, i) => down[i] !== 0 || Object.is(n, 0))).toBe(true)
  })

  it("takes the part's own -z, and says so, for a part that is not placed", async () => {
    r.write(GRAVITY)
    r.frame = null
    const { answer, out } = await r.build()
    expect(jobOf(out).down_g).toEqual([0, 0, -1])
    expect(answer.problems).toContainEqual({ code: 'gravity', severity: 'warning', message: 'bracket is not placed in the project, so gravity pulls along its own -z.' })
  })

  it('says nothing of a part that is not placed when nothing weighs on it, and asks for no way down', async () => {
    r.frame = null
    const { answer, out } = await r.build()
    expect(jobOf(out)).not.toHaveProperty('down_g')
    expect(answer.problems).toEqual([])
  })

  it("has the study's face on the bed over torno's", async () => {
    r.torno.making = printedPart()
    r.write({ ...STUDY, making: { down: '+x' } })
    const { answer, out } = await r.build()
    expect(JSON.parse(readFileSync(join(out, 'job.json'), 'utf8')).material).toMatchObject({ kind: 'layered', down: [1, 0, 0] })
    expect(answer.verdict).toContain('Estimate: printed in layers, +x on the bed;')
    expect(answer.scene!.legend!.note).toBe('Estimate: printed in layers, +x on the bed')
  })

  it.each<[string, NonNullable<Rig['torno']['making']>[string], object, string, string | RegExp]>([
    ['no face on the bed', { process: 'print', material: 'PETG', print: { down: null } }, {}, 'making', "bracket's making.json does not say which face is on the bed: say it there, or in the study's making.down"],
    ['a material with no layer numbers', { process: 'print', material: 'steel S235', print: { down: [0, 0, -1], ...PRINT_SETTINGS } }, {}, 'material', /^limite has no layer numbers for steel S235/],
    ["the person's own numbers", { process: 'print', material: 'PETG-CF', print: { down: [0, 0, -1], ...PRINT_SETTINGS } }, { material: OWN }, 'material', /^limite has no layer numbers for PETG-CF.*limite has layer numbers for PLA, PETG, /]
  ])('fails for a printed part with %s, and writes no job', async (_what, making, over, code, words) => {
    log()
    r.torno.making = { body: making }
    r.write({ ...STUDY, ...over })
    const { answer, out } = await r.build()
    expectFailed(answer, code, words)
    expect(existsSync(join(out, 'job.json'))).toBe(false)
    expect(solves()).toEqual([])
  })

  it('fails for a study with errors, each naming its field, and runs nothing', async () => {
    log()
    r.write({ ...STUDY, fixed: [], loads: [] })
    const { answer } = await r.build()
    expect(answer.ok).toBe(false)
    expect(errorsOf(answer).map((one) => one.code)).toEqual(['study', 'study'])
    expect(answer.verdict).toBe(errorsOf(answer)[0].message)
    expect(logged()).toEqual([])
  })

  it('fails for a study.json that is no source of the build', async () => {
    const answer = await kind.build!(r.study, {
      project: r.project, number: 9, signal: new AbortController().signal, out: r.root, sources: {}, shared: {},
      skipped: [{ path: 'study.json', why: 'it is a link that leads out' }], reads: {}, progress: () => {}
    })
    expectFailed(answer, 'study', 'study.json is not a source of this build: it is a link that leads out')
  })

  it("does not take a skipped shared file at study.json's path for the study", async () => {
    const shared = { path: 'study.json', why: 'a shared file that is a link', shared: true as const }
    const asked = (skipped: Array<{ path: string; why: string; shared?: true }>) =>
      kind.build!(r.study, { project: r.project, number: 9, signal: new AbortController().signal, out: r.root, sources: {}, shared: {}, skipped, reads: {}, progress: () => {} })
    expect(await asked([shared])).toEqual(await asked([]))
    expectFailed(await asked([shared, { path: 'study.json', why: 'it is a link that leads out' }]), 'study', 'study.json is not a source of this build: it is a link that leads out')
  })

  it('fails for a part that is not a torno part', async () => {
    r.part.toolkit = 'pino'
    expectFailed((await r.build()).answer, 'part', 's1 studies bracket, which is not a torno part')
  })
})

describe('Review Focus 2: a face that is lost', () => {
  it('names the load and the face, and solves nothing', async () => {
    log()
    r.torno.latest = 14
    r.torno.likes = { [F7]: null }
    const before = readFileSync(join(r.study.dir, 'study.json'))
    const { answer } = await r.build()
    expectFailed(answer, 'face', 'The load hook was on bracket/body/F7 of #12, which has no like in #14: name its face again.')
    expect(solves()).toEqual([])
    expect(r.torno.calls.face).toEqual([])
    expect(readFileSync(join(r.study.dir, 'study.json'))).toEqual(before)
    expect(r.refsFile()).toMatchObject({ of: 12, faces: { [F7]: F7 } })
  })

  it('says where the faces that are not lost are now, since of_build is one for all', async () => {
    r.torno.latest = 14
    r.torno.likes = { [F7]: null, [F3]: 'bracket/body/F5' }
    const { answer } = await r.build()
    expect(answer.problems!.filter((one) => one.severity === 'info').map((one) => one.message)).toEqual(['In #14, bracket/body/F3 of #12 is bracket/body/F5. All the faces in study.json must be of one build, its of_build.'])
  })

  it('names a face lost on a later step as study.json has it', async () => {
    r.torno.latest = 14
    r.torno.likes = { [F7]: F9 }
    await r.build()
    r.torno.latest = 15
    r.torno.likes = { [F9]: null }
    expect((await r.build()).answer.verdict).toBe('The load hook was on bracket/body/F7 of #12, which has no like in #15: name its face again.')
    expect(r.refsFile()).toMatchObject({ of: 14, faces: { [F7]: F9 } })
  })

  it('does not lose a load on a tag, whatever torno made of the numbers: the model names the face in each build', async () => {
    const TOP = 'bracket/body/@top'
    r.write({ ...STUDY, loads: [{ name: 'hook', force_n: [0, 0, -200], faces: [TOP] }] })
    r.torno.latest = 14
    // The faces torno numbered are other ones now, and none of them has a like: the tag is not asked of torno's `refind`.
    r.torno.likes = { [F3]: F9, [F7]: null }
    const { answer, out } = await r.build()
    expect(answer.ok).toBe(true)
    const faces = JSON.parse(readFileSync(join(out, 'job.json'), 'utf8')).faces as Record<string, unknown>
    expect(Object.keys(faces)).toEqual([F9, TOP])
    // The face is read from torno as the tag, in the build that is solved.
    expect(r.torno.calls.face.filter((one) => one.ref === TOP)).toEqual([{ ref: TOP, build: 14 }])
    expect(r.refsFile()).toEqual({ first: 12, of: 14, faces: { [F3]: F9, [TOP]: TOP } })
  })

  it('fails a load on a tag the part’s build no longer names, in the words of a lost face', async () => {
    const TOP = 'bracket/body/@top'
    r.write({ ...STUDY, loads: [{ name: 'hook', force_n: [0, 0, -200], faces: [TOP] }] })
    r.torno.latest = 14
    r.torno.likes = { [TOP]: null }
    expectFailed((await r.build()).answer, 'face', `The load hook was on ${TOP} of #12, which has no like in #14: name its face again.`)
  })

  it('names a fixed set, and each face that is lost', async () => {
    r.torno.latest = 14
    r.torno.likes = { [F3]: null, [F7]: null }
    const { answer } = await r.build()
    expect(errorsOf(answer).map((one) => one.message)).toEqual([
      'The fixed set wall was on bracket/body/F3 of #12, which has no like in #14: name its face again.',
      'The load hook was on bracket/body/F7 of #12, which has no like in #14: name its face again.'
    ])
  })

  it('solves on the face it was carried to', async () => {
    r.torno.latest = 14
    r.torno.likes = { [F7]: F9 }
    const { answer, out } = await r.build()
    expect(answer.ok).toBe(true)
    const job = JSON.parse(readFileSync(join(out, 'job.json'), 'utf8'))
    expect(job.loads[0].faces).toEqual([F9])
    expect(Object.keys(job.faces)).toEqual([F3, F9])
    expect(answer.data).toHaveProperty('faces', { [F3]: F3, [F7]: F9 })
    expect(r.refsFile()).toMatchObject({ of: 14 })
  })

  it('says so when the build the faces are of is no longer kept', async () => {
    r.torno.latest = 20
    r.gone.add(12)
    expectFailed((await r.build()).answer, 'face', "bracket #12 is no longer kept, or was never a good build, so limite cannot find its faces in #20: name the faces again in s1's study.json, with of_build 20.")
  })
})

describe('Review Focus 3: no material, or one limite does not know', () => {
  it.each<[string, Rig['torno']['making'], RegExp]>([
    ['no making', null, /no making of bracket/],
    ['no material', { body: { process: 'machined', material: null } }, /names no material/],
    ['a process of other', { body: { process: 'other', material: 'PETG' } }, /process is "other"/],
    ['PETG-CF', { body: { process: 'machined', material: 'PETG-CF' } }, /no numbers for PETG-CF/]
  ])('%s: fails with what is missing and both ways out, and writes no job', async (_what, making, missing) => {
    log()
    r.torno.making = making
    const { answer, out } = await r.build()
    expectFailed(answer, 'material', missing)
    expect(answer.verdict).toContain('Ask the person which material it is (a question on bracket)')
    expect(answer.verdict).toContain('under "material", with where they come from in "source"')
    expect(answer.verdict).toContain('limite knows: PLA, PETG, ')
    expect(existsSync(join(out, 'job.json'))).toBe(false)
    expect(solves()).toEqual([])

    r.write({ ...STUDY, material: OWN })
    const solved = (await r.build()).answer
    expect(solved.ok).toBe(true)
    expect(solved.verdict).toContain('of 45 MPa (tensile of PETG-CF) (numbers from the person)')
  })
})

describe('Review Focus 4: an engine or a torno that fails', () => {
  it.each<[string, string | RegExp]>([
    ['mesh', "gmsh: Error: No volume to mesh. Try mesh_mm 1.0, or check the part with torno's checks"],
    ['face', `${F3} matches no surface of the mesh`],
    ['too_big', 'The mesh has 312 000 elements, past the 200 000 a study may solve: set mesh_mm to 2.5 or more'],
    ['solve', /^\*ERROR in e_c3d/]
  ])("%s: a failed build with the engine's words", async (code, words) => {
    vi.stubEnv('FAKE_LIMITE_FAIL', code)
    const { answer } = await r.build()
    expectFailed(answer, code, words)
    expect(answer).not.toHaveProperty('scene')
  })

  it("fails in torno's words when the STEP is not made", async () => {
    log()
    r.torno.stepFails = 'the STEP of bracket #12 was not made in time'
    expectFailed((await r.build()).answer, 'step', 'the STEP of bracket #12 was not made in time')
    expect(solves()).toEqual([])
  })

  it('fails in words for a face torno does not know', async () => {
    r.torno.faces = { [F7]: null }
    expectFailed((await r.build()).answer, 'face', 'The load hook names bracket/body/F7, which is not a face of bracket #12.')
  })
})

describe('Review Focus 5: a solve that hangs', () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  it("is ended by the build's signal, and leaves no process", async () => {
    log()
    vi.stubEnv('FAKE_LIMITE_HANG', 'solve')
    const cancel = new AbortController()
    const { answer } = await r.build({ signal: cancel.signal, onProgress: (line) => line === 'Solving' && cancel.abort() })
    expect(answer.ok).toBe(false)
    expect(solves()).toHaveLength(1)
    expect(alive(solves()[0].pid)).toBe(false)
  })

  it('starts nothing for a build already cancelled', async () => {
    log()
    const { answer } = await r.build({ signal: AbortSignal.abort() })
    expect(answer.ok).toBe(false)
    expect(logged()).toEqual([])
    expect(r.torno.calls.step).toEqual([])
  })
})

describe('study.json', () => {
  it('is never written by a build', async () => {
    const text = `${JSON.stringify({ ...STUDY, safety: undefined })}`
    writeFileSync(join(r.study.dir, 'study.json'), text)
    r.torno.latest = 14
    r.torno.likes = { [F7]: F9 }
    await r.build()
    expect(readFileSync(join(r.study.dir, 'study.json'), 'utf8')).toBe(text)
  })
})
