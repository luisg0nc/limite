import { describe, expect, it } from 'vitest'
import table from '../engine/src/limite_kernel/data/materials.json'
import type { MaterialsFile } from './engine'
import type { Made } from './making'
import { materialFor } from './materials'
import { readStudy, type Study } from './study'
import { PRINT_SETTINGS, STUDY } from './testTorno'

const TABLE = table as MaterialsFile
const study = (over: Record<string, unknown> = {}): Study => readStudy(JSON.stringify({ ...STUDY, ...over })).study!
const of = (material: string | null, process: Made['process'] = 'machined'): Made => ({ process, material })
const find = (making: Made, s = study()) => materialFor(TABLE, making, s, 's1')

const OWN = { name: 'PETG-CF', e_mpa: 3800, poisson: 0.35, density: 1.3e-9, limit_mpa: 45, limit_is: 'tensile', source: "the person, from the maker's datasheet" }

describe('materialFor', () => {
  it("finds the making's material in the table, and puts it in the job's words", () => {
    expect(find(of('PETG'))).toEqual({
      material: { name: 'PETG', kind: 'even', e_mpa: 2100, poisson: 0.35, density: 1.27e-9, limit_mpa: 50, limit_is: 'yield' },
      from: 'table'
    })
  })

  it.each([['pet-g'], ['Petg'], [' PET G '], ['PET-G'], ['AISI 304'], ['aluminum 6061-t6']])('matches %s', (name) => {
    expect(find(of(name))).toHaveProperty('material')
  })

  it("takes the study's material over the making's, and says it is the person's", () => {
    expect(find(of('PETG'), study({ material: OWN }))).toEqual({
      material: { name: 'PETG-CF', kind: 'even', e_mpa: 3800, poisson: 0.35, density: 1.3e-9, limit_mpa: 45, limit_is: 'tensile' },
      from: 'person'
    })
  })

  it.each<[string, Made, RegExp]>([
    ['no making', { process: 'other', material: null, unread: true }, /^torno gives no making of bracket: it has no making\.json, or one it could not read\./],
    ['a making with no material', of(null), /^The making of bracket names no material\./],
    ['a process of other', of('PETG', 'other'), /^limite does not know how bracket is made: its making\.json says the process is "other"\./],
    ['a name limite does not know', of('PETG-CF'), /^limite has no numbers for PETG-CF\./]
  ])('fails for %s, with what is missing, what limite knows and the two ways out', (_what, making, missing) => {
    const told = find(making)
    expect(told).not.toHaveProperty('material')
    const words = (told as { failed: string }).failed
    expect(words).toMatch(missing)
    expect(words).toContain('Ask the person which material it is (a question on bracket), or give its numbers in s1\'s study.json under "material", with where they come from in "source".')
    expect(words).toContain(`limite knows: ${TABLE.materials.map((one) => one.name).join(', ')}.`)
    // The app cuts a build's verdict at 500 characters.
    expect(words.length).toBeLessThanOrEqual(500)
    expect(find(making, study({ material: OWN }))).toMatchObject({ from: 'person' })
  })

  it.each<[Made['process']]>([['machined'], ['sheet'], ['cast']])('solves a %s part as an even material', (process) => {
    expect(find(of('PETG', process))).toHaveProperty('material.kind', 'even')
    expect(find(of('PETG', process))).not.toHaveProperty('material.layers')
  })

  const printed = (material: string | null, down: [number, number, number] = [0, 0, -1]): Made => ({ process: 'print', material, print: { down, ...PRINT_SETTINGS } })
  const LAYERED = TABLE.materials.filter((one) => one.layers).map((one) => one.name)
  const failedWords = (told: ReturnType<typeof find>): string => {
    expect(told).not.toHaveProperty('material')
    const words = (told as { failed: string }).failed
    expect(words.length).toBeLessThanOrEqual(500)
    return words
  }

  it('solves a printed part by its layers, with the face on the bed', () => {
    const petg = TABLE.materials.find((one) => one.name === 'PETG')!
    expect(find(printed('pet-g', [1, 0, 0]))).toEqual({
      material: { name: 'PETG', kind: 'layered', e_mpa: petg.e_mpa, poisson: petg.poisson, density: petg.density, limit_mpa: petg.limit_mpa, limit_is: petg.limit_is, down: [1, 0, 0], layers: petg.layers, print: PRINT_SETTINGS },
      from: 'table'
    })
    expect(LAYERED).toEqual(['PLA', 'PETG', 'ABS', 'ASA', 'PA12', 'PC'])
  })

  it('gives the engine only what it reads of how a print is filled', () => {
    const infill = { percent: 20, pattern: 'gyroid' as const, angle: 45 }
    const making: Made = { process: 'print', material: 'PETG', print: { down: [0, 0, -1], ...PRINT_SETTINGS, infill, layer_mm: 0.2 } as Made['print'] }
    expect(find(making)).toHaveProperty('material.print', PRINT_SETTINGS)
  })

  it('refuses a printed part of a material with no layer numbers', () => {
    const words = failedWords(find(printed('steel S235')))
    expect(words).toMatch(/^limite has no layer numbers for steel S235/)
    expect(words).toContain('(a question on bracket)')
    expect(words).toContain(`limite has layer numbers for ${LAYERED.join(', ')}.`)
  })

  it("refuses the study's material on a printed part, which has no layer numbers", () => {
    const words = failedWords(find(printed('PETG'), study({ material: OWN })))
    expect(words).toMatch(/^limite has no layer numbers for PETG-CF/)
    expect(words).toContain('s1\'s study.json under "material"')
    expect(words).toContain(`limite has layer numbers for ${LAYERED.join(', ')}.`)
    // Nor are the table's layer numbers put under the person's own.
    expect(find(printed('PETG'), study({ material: { ...OWN, name: 'PETG' } }))).toHaveProperty('failed')
  })

  it.each<[string, Made, RegExp]>([
    ['no material', printed(null), /^The making of bracket names no material\./],
    ['a name limite does not know', printed('PETG-CF'), /^limite has no numbers for PETG-CF\./]
  ])('offers no numbers in study.json to a printed part with %s', (_what, making, missing) => {
    const words = failedWords(find(making))
    expect(words).toMatch(missing)
    expect(words).toContain('Ask the person which material it is (a question on bracket)')
    expect(words).not.toContain('study.json')
    expect(words).toContain(`limite has layer numbers for ${LAYERED.join(', ')}.`)
  })

  it('takes no name that is only close', () => {
    expect(find(of('PETG+'))).toHaveProperty('failed')
    expect(find(of('304'))).toHaveProperty('failed')
  })
})
