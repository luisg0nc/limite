import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makingFor } from './making'
import { readStudy, type Study } from './study'
import { PRINT_SETTINGS, type Rig, rig, STUDY } from './testTorno'

let r: Rig
beforeEach(() => void (r = rig()))
afterEach(() => r.close())

const study = (over: Record<string, unknown> = {}): Study => readStudy(JSON.stringify({ ...STUDY, ...over })).study!
const made = (s = study()) => makingFor(r.torno.api, r.project, 'bracket', 14, s)

describe('makingFor', () => {
  it("is torno's making of that build and body", async () => {
    expect(await made()).toEqual({ making: { process: 'machined', material: 'PETG' }, problems: [] })
    expect(r.torno.calls.making).toEqual([{ build: 14 }])
  })

  it("has the study's making over torno's, field by field", async () => {
    r.torno.making = { body: { process: 'print', material: 'PETG', print: { down: [0, 0, -1], walls_mm: 1.2, top_bottom_mm: 0.8 } } }
    const over = study({ making: { down: '+x', infill: { percent: 40, pattern: 'gyroid' } } })
    expect(await made(over)).toMatchObject({ making: { print: { down: [1, 0, 0], walls_mm: 1.2, infill: { percent: 40, pattern: 'gyroid' } } }, problems: [] })
  })

  it('refuses a printed part that does not say which face is on the bed', async () => {
    r.torno.making = { body: { process: 'print', material: 'PETG', print: { down: null, walls_mm: 1.2 } } }
    const failed = "bracket's making.json does not say which face is on the bed: say it there, or in the study's making.down"
    expect(await made()).toEqual({ failed })
    // A study's making that says other things of the print does not say it either.
    expect(await made(study({ making: { walls_mm: 2 } }))).toEqual({ failed })
    // torno leaves out `print` only in a making older than its own defaults.
    r.torno.making = { body: { process: 'print', material: 'PETG' } }
    expect(await made()).toEqual({ failed })
  })

  it("takes the face on the bed from the study when torno's making says none", async () => {
    r.torno.making = { body: { process: 'print', material: 'PETG', print: { down: null, ...PRINT_SETTINGS } } }
    expect(await made(study({ making: { down: '-y' } }))).toMatchObject({ making: { print: { down: [0, -1, 0] } } })
  })

  it.each<[string, object, string, string]>([
    ['none of the three', {}, 'walls_mm, top_bottom_mm and infill', 'them'],
    ['no top and bottom', { walls_mm: 1.2, infill: PRINT_SETTINGS.infill }, 'top_bottom_mm', 'it'],
    ['walls alone', { walls_mm: 1.2 }, 'top_bottom_mm and infill', 'them']
  ])('refuses a printed part that says %s, naming what is missing', async (_what, settings, missing, them) => {
    r.torno.making = { body: { process: 'print', material: 'PETG', print: { down: [0, 0, -1], ...settings } } }
    expect(await made()).toEqual({
      failed: `bracket's making.json does not say ${missing} under "print": settle ${them} there, and with the person if you cannot tell.`
    })
  })

  it('takes a top and bottom of 0 as said, and an infill of 0 %', async () => {
    r.torno.making = { body: { process: 'print', material: 'PETG', print: { down: [0, 0, -1], walls_mm: 1.2, top_bottom_mm: 0, infill: { percent: 0, pattern: 'lines' } } } }
    expect(await made()).toHaveProperty('making')
  })

  it("has what torno's making does not say from the study's making", async () => {
    r.torno.making = { body: { process: 'print', material: 'PETG', print: { down: [0, 0, -1] } } }
    expect(await made(study({ making: PRINT_SETTINGS }))).toMatchObject({ making: { print: PRINT_SETTINGS } })
  })

  it("warns that the study's making is not used on a part that is not printed", async () => {
    const told = await made(study({ making: { down: '+x' } }))
    expect(told).toMatchObject({ making: { process: 'machined' }, problems: [{ severity: 'warning', code: 'making', message: expect.stringMatching(/making is not used, since bracket is not printed/) }] })
    expect(told).not.toHaveProperty('making.print')
  })

  it("passes on what torno says is wrong with the part's making", async () => {
    r.torno.makingProblems = ['making.json: note must be text.']
    expect(await made()).toMatchObject({ problems: [{ severity: 'warning', code: 'making', message: 'making.json: note must be text.' }] })
  })

  it('says that there is none to read', async () => {
    r.torno.making = null
    expect(await made()).toEqual({ making: { process: 'other', material: null, unread: true }, problems: [] })
  })

  it('refuses a body the build does not have', async () => {
    r.torno.making = { lid: { process: 'machined', material: 'PETG' } }
    expect(await made()).toEqual({ failed: 'bracket #14 draws no part body; it draws lid. Name one of them in study.json\'s "body".' })
  })

  it("fails in torno's words", async () => {
    r.torno.api.making = async () => {
      throw new Error('bracket #14 is not kept')
    }
    expect(await made()).toEqual({ failed: 'bracket #14 is not kept' })
  })
})
