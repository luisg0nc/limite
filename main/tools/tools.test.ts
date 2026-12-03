import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Material } from '../engine'
import { solvedRig, type SolvedRig } from '../testSolved'
import { PETG, PRINT_SETTINGS, STUDY } from '../testTorno'
import { registerTools } from './index'

const withForce = (newtons: number, more: object = {}) => ({ ...STUDY, loads: [{ name: 'hook', force_n: [0, 0, -newtons], faces: ['bracket/body/F7'] }], ...more })

let r: SolvedRig
beforeEach(() => {
  r = solvedRig()
  registerTools(r.ctx)
  r.write(withForce(20))
})
afterEach(() => {
  vi.unstubAllEnvs()
  r.close()
})

describe('the tools', () => {
  it('are materials, result, studies and rebuild, each with words for the agent', () => {
    expect([...r.tools.keys()]).toEqual(['materials', 'result', 'studies', 'rebuild'])
    for (const tool of r.tools.values()) expect(tool.description).not.toBe('')
  })
})

describe('rebuild', () => {
  it('asks the app to build the study again, and says how to wait for it', async () => {
    const asked: string[] = []
    r.ctx.host.builds.request = (_project, item, opts) => void asked.push(`${item}: ${opts?.note}`)
    expect(await r.tool('rebuild', { study: 's1' })).toEqual({ text: 's1 is being built again. A solve can take minutes: mcp__molda__build_wait waits for it.' })
    expect(asked).toEqual(['s1: built again as it is'])
  })

  it('refuses what is no study', async () => {
    const asked: string[] = []
    r.ctx.host.builds.request = (_project, item) => void asked.push(item)
    expect(await r.tool('rebuild', { study: 'bracket' })).toEqual({ refused: true, text: 'bracket is not a study. Studies: s1.' })
    expect(asked).toEqual([])
  })
})

describe('a study with gravity whose part was turned since', () => {
  const weighed = async () => {
    r.write({ ...STUDY, loads: [{ name: 'own weight', gravity: true }] })
    await r.build()
    r.frame = { position: [0, 0, 0], rotation: [90, 0, 0] }
  }

  it('is said by result and by studies', async () => {
    await weighed()
    expect((await r.tool('result', { study: 's1' })).text.split('\n')[1]).toBe('The part was turned since #1: build again with limite_rebuild.')
    expect((await r.tool('studies')).text).toContain(' The part was turned since #1: build again with limite_rebuild.')
  })
})

const LONG = 'A source with a long citation. '.repeat(40).trim()
const material = (name: string, more: Partial<Material> = {}): Material => ({
  name,
  aliases: [],
  kind: 'metal',
  e_mpa: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  limit_mpa: 235,
  limit_is: 'yield',
  source: LONG,
  ...more
})

describe('materials', () => {
  const table: Material[] = [
    material('steel S235', { aliases: ['S235'] }),
    material('PETG', { kind: 'plastic', aliases: ['PET-G'], e_mpa: 2100, poisson: 0.35, density: 1.27e-9, limit_mpa: 50, layers: { e_z_mpa: 1087, pull_z_mpa: 13.4, shear_z_mpa: 7.7 } })
  ]
  // Twelve of them, with sources as long as the engine's table has: more than a tool's text holds.
  const twelve = [...table, ...Array.from({ length: 10 }, (_, i) => material(`metal ${i}`))]
  beforeEach(() => {
    r.ctx.engine.materials = async () => ({ format: 1, materials: twelve })
  })

  it('lists every material with its kind and numbers, within what a tool may say', async () => {
    const { text, refused } = await r.tool('materials')
    expect(refused).toBeUndefined()
    const lines = text.split('\n')
    expect(lines).toContain('steel S235 (metal; also S235): E 210000 MPa, Poisson 0.3, density 7.85e-9 tonne/mm³, yield 235 MPa.')
    expect(lines).toContain(
      'PETG (plastic; also PET-G): E 2100 MPa, Poisson 0.35, density 1.27e-9 tonne/mm³, yield 50 MPa. Across layers: E 1087 MPa, pull 13.4 MPa, shear 7.7 MPa.'
    )
    expect(lines).toHaveLength(13)
    expect(lines.at(-1)).toBe("Each number's source: limite_materials with that material's name.")
    expect(text.length).toBeLessThanOrEqual(8000)
  })

  it("says one material's numbers with their whole source, by name or alias", async () => {
    const { text } = await r.tool('materials', { name: 'pet g' })
    expect(text).toBe(
      `PETG (plastic; also PET-G): E 2100 MPa, Poisson 0.35, density 1.27e-9 tonne/mm³, yield 50 MPa. Across layers: E 1087 MPa, pull 13.4 MPa, shear 7.7 MPa.\nSource: ${LONG}`
    )
  })

  it('refuses a name it does not know, never the nearest one', async () => {
    const answer = await r.tool('materials', { name: 'PETG-CF' })
    expect(answer.refused).toBe(true)
    expect(answer.text).toMatch(/^limite has no numbers for PETG-CF\. It knows: steel S235, PETG, /)
  })

  it("reads the engine's table, the stand-in's here", async () => {
    r.close()
    r = solvedRig()
    registerTools(r.ctx)
    expect((await r.tool('materials')).text).toContain('PETG (plastic; also PET-G)')
  })
})

describe('result', () => {
  it("says the newest good build's result, the faces as solved and what it was solved with", async () => {
    await r.build()
    const { text, refused } = await r.tool('result', { study: 's1' })
    expect(refused).toBeUndefined()
    expect(text).toBe(
      [
        's1 #1 solved bracket #12, which is its newest good build.',
        r.records[0]!.verdict,
        'Factor 10.0, needs 2: holds.',
        'Governs: von Mises, 5 MPa at most, at (50, 0, 10) mm, limit 50 MPa (yield).',
        'Bends 0.02 mm at most, at (50, 0, 10) mm.',
        'Material: PETG, solved as an even material. Mesh: 1000 elements of 2 mm.',
        'Faces as numbered in bracket #12:',
        'Fixed wall: bracket/body/F3',
        'Load hook: force [0, 0, -20] N on bracket/body/F7'
      ].join('\n')
    )
  })

  it('says a pressure, gravity and the von Mises of a layered solve that another stress governs', async () => {
    const { out } = await r.build()
    const job = JSON.parse(readFileSync(join(out, 'job.json'), 'utf8'))
    job.loads = [{ name: 'water', pressure_mpa: 0.05, faces: ['bracket/body/F7'] }, { name: 'self', gravity: true }]
    job.material = { ...job.material, kind: 'layered', down: [1, 0, 0] }
    writeFileSync(join(out, 'job.json'), JSON.stringify(job))
    const data = r.records[0]!.data as { result: Record<string, unknown> }
    data.result = { ...data.result, governs: 'pull between layers', mises_max_mpa: 7.5, estimate: 'printed in layers, +x on the bed' }
    const { text } = await r.tool('result', { study: 's1' })
    expect(text).toContain('Governs: pull between layers, 5 MPa at most, at (50, 0, 10) mm, limit 50 MPa (yield).\nLargest von Mises: 7.5 MPa.')
    expect(text).toContain('Material: PETG, printed with +x on the bed.')
    expect(text).toContain('Load water: pressure 0.05 MPa on bracket/body/F7\nLoad self: gravity')
    expect(text.split('\n').at(-1)).toBe('Estimate: printed in layers, +x on the bed.')
  })

  it('says it is of an older part build, and that a newer build of the study failed', async () => {
    await r.build()
    r.torno.latest = 14
    r.torno.likes = { 'bracket/body/F7': null }
    await r.build()
    const { text } = await r.tool('result', { study: 's1' })
    expect(text.split('\n').slice(0, 2)).toEqual([
      `s1 #2 failed: ${r.records[0]!.verdict}`,
      's1 #1 solved bracket #12. bracket is now #14, so this is not the result of the part as it is.'
    ])
  })

  it('still says the result when the build folder is gone, without the faces', async () => {
    await r.build()
    r.goneStudies.add(1)
    const { text } = await r.tool('result', { study: 's1' })
    expect(text).toContain('Factor 10.0, needs 2: holds.')
    expect(text).toContain("The faces it solved are not told: the build's folder is no longer kept.")
  })

  it('refuses what is not a study, and a study with no good build', async () => {
    expect(await r.tool('result', { study: 'bracket' })).toEqual({ refused: true, text: 'bracket is not a study. Studies: s1.' })
    expect(await r.tool('result', { study: 's1' })).toEqual({ refused: true, text: 's1 has not been solved yet: it has no build.' })
    r.write({ ...STUDY, loads: [] })
    await r.build()
    expect(await r.tool('result', { study: 's1' })).toEqual({ refused: true, text: `s1 has no good build. #1 failed: ${r.records[0]!.verdict}` })
  })
})

describe('studies', () => {
  it('says each study, its part, the build it solved, its factor, what governs and the print direction', async () => {
    await r.build()
    expect((await r.tool('studies')).text).toBe('s1: bracket #12, factor 10.0 (needs 2), holds; von Mises governs, 5 MPa at most; bends 0.02 mm; even material (s1 #1).')
  })

  it('says the print direction of a layered solve, and that it is an estimate', async () => {
    r.torno.making = { body: { ...PETG, process: 'print', print: { down: [0, 0, -1], ...PRINT_SETTINGS } } }
    r.write(withForce(101))
    const { out } = await r.build()
    expect((await r.tool('studies')).text).toBe(
      's1: bracket #12, factor 0.99 (needs 2), does not hold; pull between layers governs, 25.3 MPa at most; bends 0.101 mm; printed with -z on the bed; estimate (s1 #1).'
    )
    // A way to the bed that is along no axis is said in its numbers.
    const job = JSON.parse(readFileSync(join(out, 'job.json'), 'utf8'))
    writeFileSync(join(out, 'job.json'), JSON.stringify({ ...job, material: { ...job.material, down: [0, 0.6, -0.8] } }))
    expect((await r.tool('studies')).text).toContain('printed with (0, 0.6, -0.8) on the bed')
  })

  it('says which are of an older part build, which failed since and which are not solved', async () => {
    await r.build()
    r.items.push({ id: 's2', toolkit: 'limite', kind: 'study', dir: join(r.root, 's2') })
    r.torno.latest = 14
    expect((await r.tool('studies')).text.split('\n')).toEqual([
      's1: bracket #12, factor 10.0 (needs 2), holds; von Mises governs, 5 MPa at most; bends 0.02 mm; even material (s1 #1). Not solved since bracket #14.',
      's2: not solved yet.'
    ])
  })

  it("lists one part's studies alone, and says when there are none", async () => {
    await r.build()
    expect((await r.tool('studies', { part: 'bracket' })).text).toMatch(/^s1: /)
    expect((await r.tool('studies', { part: 'hinge' })).text).toBe('No study of hinge.')
    r.items.splice(0, r.items.length, r.part)
    expect((await r.tool('studies')).text).toBe('No studies yet.')
  })
})
