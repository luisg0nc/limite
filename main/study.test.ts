import { describe, expect, it } from 'vitest'
import { noOfBuild, partNamed, readStudy } from './study'
import { STUDY } from './testTorno'

const EXAMPLE = `{
  "format": 1,
  "part": "bracket",
  "of_build": 12,
  "body": "body",
  "fixed": [{ "name": "wall", "faces": ["bracket/body/F3", "bracket/body/F4"] }],
  "loads": [
    { "name": "hook", "force_n": [0, 0, -200], "faces": ["bracket/body/F7"] },
    { "name": "air", "pressure_mpa": 0.05, "faces": ["bracket/body/F9"] },
    { "name": "own weight", "gravity": true }
  ],
  "safety": 2,
  "mesh_mm": 2,
  "making": { "down": "+x", "infill": { "percent": 40, "pattern": "gyroid" } },
  "material": { "name": "PETG-CF", "e_mpa": 3800, "poisson": 0.35, "density": 1.3e-9, "limit_mpa": 45, "limit_is": "tensile", "source": "the person, from the maker's datasheet" },
  "note": "The hook takes a 20 kg bag."
}`

const read = (over: Record<string, unknown> = {}) => readStudy(JSON.stringify({ ...STUDY, ...over }))
const errors = (over: Record<string, unknown>) => {
  const { study, problems } = read(over)
  expect(study).toBeNull()
  expect(problems.every((one) => one.code === 'study')).toBe(true)
  return problems.filter((one) => one.severity === 'error').map((one) => one.message)
}
const face = (n: number) => `bracket/body/F${n}`
const hook = (over: Record<string, unknown>) => ({ loads: [{ name: 'hook', force_n: [0, 0, -1], faces: [face(7)], ...over }] })

describe('readStudy', () => {
  it('reads the example file whole, with no problem', () => {
    const { study, problems } = readStudy(EXAMPLE)
    expect(problems).toEqual([])
    expect(study).toEqual({
      part: 'bracket',
      of_build: 12,
      body: 'body',
      fixed: [{ name: 'wall', faces: [face(3), face(4)] }],
      loads: [
        { name: 'hook', force_n: [0, 0, -200], faces: [face(7)] },
        { name: 'air', pressure_mpa: 0.05, faces: [face(9)] },
        { name: 'own weight', gravity: true }
      ],
      safety: 2,
      mesh_mm: 2,
      making: { down: [1, 0, 0], infill: { percent: 40, pattern: 'gyroid' } },
      material: { name: 'PETG-CF', e_mpa: 3800, poisson: 0.35, density: 1.3e-9, limit_mpa: 45, limit_is: 'tensile', source: "the person, from the maker's datasheet" },
      note: 'The hook takes a 20 kg bag.'
    })
  })

  it('takes a tag, the name the part’s model gave a face, wherever it takes a face', () => {
    const { study, problems } = read({
      fixed: [{ name: 'wall', faces: ['bracket/body/@back', face(4)] }],
      loads: [{ name: 'hook', force_n: [0, 0, -200], faces: ['bracket/body/@hook_face'] }, { name: 'air', pressure_mpa: 0.05, faces: ['bracket/body/@top.2'] }]
    })
    expect(problems.filter((one) => one.severity === 'error')).toEqual([])
    expect(study?.fixed[0].faces).toEqual(['bracket/body/@back', face(4)])
    expect(study?.loads.flatMap((one) => ('faces' in one ? one.faces : []))).toEqual(['bracket/body/@hook_face', 'bracket/body/@top.2'])
  })

  it.each([
    ['a tag with no name', 'bracket/body/@'],
    ['a tag that starts with a digit', 'bracket/body/@1st'],
    ['a tag with a space', 'bracket/body/@a b'],
    ['a face or a tag below a tag', 'bracket/body/@top/F1'],
    ['a tag of another part', 'lid/body/@top'],
    ['a tag of another body', 'bracket/lid/@top']
  ])('refuses %s', (_what, ref) => {
    expect(errors({ fixed: [{ name: 'wall', faces: [ref] }] })).toEqual([expect.stringMatching(/fixed\[0\]\.faces: .*(is no face of bracket|is not of body)/)])
  })

  it.each([
    [null, /study\.json is missing/],
    ['{', /study\.json is not JSON/],
    ['[]', /study\.json must be a JSON object/],
    [`{"note": "${'x'.repeat(66_000)}"}`, /study\.json is over 64 KiB/]
  ])('refuses a file that cannot be read (%#)', (text, words) => {
    const { study, problems } = readStudy(text)
    expect(study).toBeNull()
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ code: 'study', severity: 'error', message: expect.stringMatching(words) })
  })

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['a format other than 1', { format: 2 }, /format must be 1/],
    ['a part that is no item id', { part: 'My Bracket' }, /part must be the id of an item/],
    ['no part', { part: undefined }, /part must be/],
    ['an of_build of 0', { of_build: 0 }, /of_build must be a whole number of at least 1/],
    ['an of_build that is not whole', { of_build: 1.5 }, /of_build must be/],
    ['a body that is no part name', { body: 'a/b' }, /body must be the name of a part/],
    ['no fixed set', { fixed: [] }, /fixed: .*at least one fixed set/],
    ['fixed that is no list', { fixed: 3 }, /fixed must be a list/],
    ['no load', { loads: [] }, /loads: .*at least one load/],
    ['17 fixed sets', { fixed: Array.from({ length: 17 }, (_, i) => ({ name: `f${i}`, faces: [face(i)] })) }, /fixed: .*at most 16/],
    ['a fixed set with no name', { fixed: [{ faces: [face(3)] }] }, /fixed\[0\]\.name must be 1 to 40 characters/],
    ['a name of 41 characters', { fixed: [{ name: 'a'.repeat(41), faces: [face(3)] }] }, /fixed\[0\]\.name/],
    ['a name used twice', { fixed: [{ name: 'hook', faces: [face(3)] }] }, /loads\[0\]\.name: .*"hook" is taken/],
    ['a fixed set with no face', { fixed: [{ name: 'wall', faces: [] }] }, /fixed\[0\]\.faces must be 1 to 64/],
    ['65 faces', { fixed: [{ name: 'wall', faces: Array.from({ length: 65 }, (_, i) => face(i)) }] }, /fixed\[0\]\.faces must be 1 to 64/],
    ['a face of another part', { fixed: [{ name: 'wall', faces: ['lid/body/F1'] }] }, /fixed\[0\]\.faces: "lid\/body\/F1" is no face of bracket/],
    ['an edge', { fixed: [{ name: 'wall', faces: ['bracket/body/E1'] }] }, /fixed\[0\]\.faces: .*is no face of bracket/],
    ['a face of another body', { fixed: [{ name: 'wall', faces: ['bracket/lid/F1'] }] }, /fixed\[0\]\.faces: .*is not of body/],
    ['a load with nothing that pushes', { loads: [{ name: 'hook', faces: [face(7)] }] }, /loads\[0\] must have exactly one of force_n, pressure_mpa and gravity/],
    ['a load with two', hook({ pressure_mpa: 1 }), /loads\[0\] must have exactly one of/],
    ['gravity that is not true', { loads: [{ name: 'g', gravity: false }] }, /loads\[0\]\.gravity must be true/],
    ['a force of two numbers', hook({ force_n: [0, 1] }), /loads\[0\]\.force_n must be three finite numbers/],
    ['a force that is too long', hook({ force_n: [8e6, 8e6, 0] }), /loads\[0\]\.force_n .*at most 10 000 000 N/],
    ['a pressure of 0', { loads: [{ name: 'air', pressure_mpa: 0, faces: [face(9)] }] }, /loads\[0\]\.pressure_mpa/],
    ['a pressure of 1001', { loads: [{ name: 'air', pressure_mpa: 1001, faces: [face(9)] }] }, /loads\[0\]\.pressure_mpa/],
    ['a force with no face', hook({ faces: undefined }), /loads\[0\]\.faces must be 1 to 64/],
    ['a safety under 1', { safety: 0.5 }, /safety must be a number from 1 to 10/],
    ['a safety over 10', { safety: 11 }, /safety must be/],
    ['a mesh too fine', { mesh_mm: 0.1 }, /mesh_mm must be a number from 0\.2 to 50/],
    ['a mesh too coarse', { mesh_mm: 51 }, /mesh_mm must be/],
    ['a down that is no direction', { making: { down: 'up' } }, /making\.down must be \+x, -x, \+y, -y, \+z or -z, or three numbers not all zero/],
    ['a down of zeros', { making: { down: [0, 0, 0] } }, /making\.down must be/],
    ['an infill of 101 %', { making: { infill: { percent: 101, pattern: 'grid' } } }, /making\.infill\.percent/],
    ['an infill pattern of its own', { making: { infill: { percent: 20, pattern: 'zigzag' } } }, /making\.infill\.pattern/]
  ])('refuses %s, naming the field', (_what, over, words) => {
    expect(errors(over)).toContainEqual(expect.stringMatching(words))
  })

  const MATERIAL = { name: 'PETG-CF', e_mpa: 3800, poisson: 0.35, density: 1.3e-9, limit_mpa: 45, limit_is: 'tensile', source: 'the person' }

  it.each<[string, unknown, RegExp]>([
    ['no source', { ...MATERIAL, source: undefined }, /material\.source must say where the numbers come from/],
    ['an empty source', { ...MATERIAL, source: ' ' }, /material\.source/],
    ['no name', { ...MATERIAL, name: undefined }, /material\.name/],
    ['no stiffness', { ...MATERIAL, e_mpa: undefined }, /material\.e_mpa must be a number over 0/],
    ['a Poisson ratio of a half', { ...MATERIAL, poisson: 0.5 }, /material\.poisson/],
    ['no density', { ...MATERIAL, density: 0 }, /material\.density/],
    ['a limit that is text', { ...MATERIAL, limit_mpa: '45' }, /material\.limit_mpa/],
    ['no word of what the limit is', { ...MATERIAL, limit_is: undefined }, /material\.limit_is must be "yield" or "tensile"/],
    ['no object', 'PETG', /material must be an object/]
  ])('refuses a material with %s', (_what, material, words) => {
    expect(errors({ material })).toContainEqual(expect.stringMatching(words))
  })

  it('takes the body from the faces when it is not said, and refuses faces of two bodies', () => {
    expect(read({ body: undefined }).study).toMatchObject({ body: 'body' })
    expect(errors({ body: undefined, fixed: [{ name: 'wall', faces: ['bracket/lid/F1'] }] })).toContainEqual(expect.stringMatching(/faces are of lid and body: one study is of one body/))
  })

  it('asks for no face of gravity', () => {
    expect(read({ loads: [{ name: 'own weight', gravity: true }] }).problems).toEqual([])
  })

  it('uses a mesh of 2 mm when none is said', () => {
    expect(read({ mesh_mm: undefined }).study).toMatchObject({ mesh_mm: 2 })
  })

  it('warns of no of_build, and keeps the study', () => {
    const { study, problems } = read({ of_build: undefined })
    expect(study).not.toBeNull()
    expect(study).not.toHaveProperty('of_build')
    expect(problems).toEqual([{ code: 'study', severity: 'warning', message: noOfBuild('bracket') }])
    expect(noOfBuild('bracket', 12)).toBe('study.json has no of_build: limite took bracket #12 as the build these faces are of.')
  })

  it('warns of no safety, and takes 2', () => {
    const { study, problems } = read({ safety: undefined })
    expect(study).toMatchObject({ safety: 2 })
    expect(problems).toEqual([{ code: 'study', severity: 'warning', message: expect.stringMatching(/no safety: 2 is used/) }])
  })

  it.each<[Record<string, unknown>, string]>([
    [{ colour: 'red' }, 'colour'],
    [{ fixed: [{ name: 'wall', faces: [face(3)], glue: 1 }] }, 'fixed[0].glue'],
    [hook({ twist: 1 }), 'loads[0].twist'],
    [{ making: { layer: 1 } }, 'making.layer']
  ])('warns of a key it does not know (%#)', (over, key) => {
    const { study, problems } = read(over)
    expect(study).not.toBeNull()
    expect(problems).toEqual([{ code: 'study', severity: 'warning', message: `study.json: ${key} is not a key limite knows.` }])
  })

  it('names the part of a file it cannot take whole', () => {
    expect(partNamed(JSON.stringify({ ...STUDY, fixed: [], loads: [] }))).toBe('bracket')
    expect(partNamed('{')).toBeNull()
    expect(partNamed(null)).toBeNull()
    expect(partNamed('{"part": "No Such"}')).toBeNull()
  })
})
