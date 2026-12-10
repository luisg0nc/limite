import { describe, expect, it } from 'vitest'
import { editStudy, formOf, meshCost, newProblems, stagingOf, type Field } from './studyEdit'

/** A study as the agent writes one, with a key limite does not know, a note and a file's own layout. */
const FILE = `{
  "format": 1,
  "part": "bracket",
  "of_build": 12,
  "fixed": [{ "name": "wall", "faces": ["bracket/body/F3"] }],
  "loads": [
    { "name": "bag", "force_n": [0, 0, -196], "faces": ["bracket/body/F7"] },
    { "name": "air",   "pressure_mpa": 0.05, "faces": ["bracket/body/F9"] },
    { "name": "own", "gravity": true }
  ],
  "safety": 2,
  "making": {"down": "+x", "walls_mm": 1.2, "infill": {"percent": 40, "pattern": "gyroid"}},
  "colour": "blue",
  "note": "A 20 kg bag, \\"hung\\" on the end."
}
`

const field = (text: string, id: string): Field => {
  const found = formOf(text).groups.flatMap((group) => group.fields).find((one) => one.id === id)
  if (!found) throw new Error(`no field ${id}`)
  return found
}

describe('editStudy keeps the file as it was written', () => {
  it('changes the one value asked for and not a byte else: order, unknown keys, the note, spacing, the final newline', () => {
    const edited = editStudy(FILE, [{ path: ['safety'], value: 3 }])
    expect(edited).toBe(FILE.replace('"safety": 2,', '"safety": 3,'))
  })

  it('changes a force number by number, inside the brackets as they were spaced', () => {
    const edited = editStudy(FILE, [{ path: ['loads', 0, 'force_n'], value: [0, 0, -250] }])
    expect(edited).toBe(FILE.replace('[0, 0, -196]', '[0, 0, -250]'))
  })

  it('changes several at once, deep ones too, a string as JSON writes one', () => {
    const edited = editStudy(FILE, [
      { path: ['loads', 1, 'pressure_mpa'], value: 0.1 },
      { path: ['making', 'infill', 'pattern'], value: 'grid' },
      { path: ['making', 'infill', 'percent'], value: 60 },
      { path: ['making', 'down'], value: '-z' }
    ])
    expect(edited).toBe(
      FILE.replace('"pressure_mpa": 0.05', '"pressure_mpa": 0.1').replace('{"down": "+x", "walls_mm": 1.2, "infill": {"percent": 40, "pattern": "gyroid"}}', '{"down": "-z", "walls_mm": 1.2, "infill": {"percent": 60, "pattern": "grid"}}')
    )
  })

  it('adds a safety or a mesh size the file does not say, where it would stand, in the layout of its neighbours', () => {
    const none = FILE.replace('  "safety": 2,\n', '')
    expect(editStudy(none, [{ path: ['safety'], value: 3 }])).toBe(FILE.replace('"safety": 2,', '"safety": 3,'))
    expect(editStudy(FILE, [{ path: ['mesh_mm'], value: 1 }])).toBe(FILE.replace('"safety": 2,\n', '"safety": 2,\n  "mesh_mm": 1,\n'))
    const oneLine = '{"format":1,"part":"bracket","loads":[],"note":"x"}'
    expect(editStudy(oneLine, [{ path: ['mesh_mm'], value: 1.5 }])).toBe('{"format":1,"part":"bracket","loads":[],"mesh_mm":1.5,"note":"x"}')
  })

  it('keeps a byte order mark, and Windows line ends', () => {
    const crlf = `﻿${FILE.replaceAll('\n', '\r\n')}`
    expect(editStudy(crlf, [{ path: ['safety'], value: 4 }])).toBe(crlf.replace('"safety": 2,', '"safety": 4,'))
  })

  it('writes a force given as something else than three numbers as three numbers', () => {
    const odd = FILE.replace('[0, 0, -196]', '"down"')
    expect(editStudy(odd, [{ path: ['loads', 0, 'force_n'], value: [0, 0, -1] }])).toBe(FILE.replace('[0, 0, -196]', '[0,0,-1]'))
  })

  it.each([
    [{ path: ['part'], value: 'other' }, 'limite changes no part from its panel'],
    [{ path: ['fixed', 0, 'faces'], value: 1 }, 'limite changes no fixed.0.faces from its panel'],
    [{ path: ['loads', 2, 'force_n'], value: [0, 0, 1] }, 'study.json has no loads.2.force_n to change'],
    [{ path: ['loads', 7, 'pressure_mpa'], value: 1 }, 'study.json has no loads.7.pressure_mpa to change'],
    [{ path: ['making', 'top_bottom_mm'], value: 1 }, 'study.json has no making.top_bottom_mm to change'],
    [{ path: ['safety'], value: '3' }, 'safety takes a number'],
    [{ path: ['safety'], value: Number.NaN }, 'safety takes a number'],
    [{ path: ['loads', 0, 'force_n'], value: [0, 1] }, 'loads.0.force_n takes three numbers'],
    [{ path: ['making', 'infill', 'pattern'], value: 4 }, 'making.infill.pattern takes a word']
  ])('refuses what the panel has no control for, or a value of the wrong kind: %j', (change, words) => {
    expect(() => editStudy(FILE, [change as never])).toThrow(words)
  })

  it('refuses a file with a key twice, which it cannot change without guessing which one counts', () => {
    expect(() => editStudy('{"format": 1, "safety": 2, "safety": 3}', [{ path: ['safety'], value: 4 }])).toThrow('study.json has a key twice')
  })
})

describe('newProblems', () => {
  it("names what the file's own check refuses in the new text and not in the old, without the file's name", () => {
    expect(newProblems(FILE, FILE.replace('"safety": 2', '"safety": 12'))).toEqual(['safety must be a number from 1 to 10.'])
    expect(newProblems(FILE, FILE)).toEqual([])
  })

  it('takes no fault the file had already as a new one', () => {
    const noFixed = FILE.replace(/ {2}"fixed".*\n/, '')
    expect(newProblems(noFixed, noFixed.replace('"safety": 2', '"safety": 3'))).toEqual([])
  })
})

describe('formOf: what the panel shows of a study', () => {
  it('has a field for each value a person may change, with its unit, as the file has it', () => {
    const form = formOf(FILE)
    expect(form.facts).toEqual(['Of bracket #12.', 'Held still: wall.'])
    expect(form.groups.map((group) => [group.title, group.fields.map((one) => `${one.label}=${one.value}${'unit' in one ? ` ${one.unit}` : ''}`), group.facts])).toEqual([
      ['bag, a force', ['Size=196 N', 'Way=-z'], []],
      ['air, a pressure', ['Pressure=0.05 MPa'], ['Above 0 it pushes into the part.']],
      ["own, the part's weight", [], ['It pulls along the way the part stands.']],
      ['Margin and mesh', ['Safety factor=2 ', 'Mesh size=null mm'], []],
      ['Printing, in this study alone', ['On the bed=+x', 'Walls=1.2 mm', 'Infill=40 %', 'Pattern=gyroid'], []]
    ])
    expect(field(FILE, 'mesh_mm')).toMatchObject({ fallback: 2 })
  })

  it('offers a force that is along no axis as written, besides the six', () => {
    const way = field(FILE.replace('[0, 0, -196]', '[30, 0, -40]'), 'load:0:bag:way')
    expect(way.kind === 'choice' && way.options.map((one) => one.value)).toEqual(['written', '+x', '-x', '+y', '-y', '+z', '-z'])
    expect(way.kind === 'choice' && way.options[0]!.words).toBe('(0.6, 0, -0.8), as written')
    expect(field(FILE.replace('[0, 0, -196]', '[30, 0, -40]'), 'load:0:bag:size').value).toBe(50)
  })

  it('offers a print setting only where the study says it, and a way on the bed only along an axis', () => {
    const plain = formOf(FILE.replace(/ {2}"making".*\n/, ''))
    expect(plain.groups.map((group) => group.title)).not.toContain('Printing, in this study alone')
    const tilted = formOf(FILE.replace('"down": "+x"', '"down": [1, 1, 0]'))
    const print = tilted.groups.find((group) => group.title.startsWith('Printing'))!
    expect(print.fields.map((one) => one.label)).toEqual(['Walls', 'Infill', 'Pattern'])
    expect(print.facts).toEqual(['On the bed: (0.707, 0.707, 0).'])
    expect(field(FILE.replace('"down": "+x"', '"down": [0, 0, -1]'), 'making.down').value).toBe('-z')
  })

  it('names the material and where its numbers come from as facts', () => {
    const form = formOf(FILE.replace('"colour": "blue",', '"material": { "name": "Oak", "e_mpa": 1, "poisson": 0.3, "density": 1, "limit_mpa": 1, "limit_is": "yield", "source": "a book" },'))
    expect(form.facts).toContain('Material: Oak, from a book.')
  })

  it('says why a file that is not JSON, or has a key twice, cannot be changed here', () => {
    expect(formOf('{ "format": 1,')).toMatchObject({ groups: [], unread: expect.stringContaining('study.json is not JSON') })
    expect(formOf('{"format": 1, "safety": 2, "safety": 3}').unread).toBe('study.json has a key twice: change it in the file itself.')
  })
})

describe('stagingOf: what the person staged, and what Apply would write', () => {
  it('stages nothing for a value that is the file’s own', () => {
    const staging = stagingOf(FILE, { safety: '2', 'load:0:bag:size': '196.0', 'load:0:bag:way': '-z' })
    expect(staging).toMatchObject({ changes: [], said: [], problems: {}, differs: [] })
  })

  it('says each change in words, and makes the force of a size and a way', () => {
    const staging = stagingOf(FILE, { safety: '3', 'load:0:bag:size': '250', 'mesh_mm': '1' })
    expect(staging.said).toEqual(['bag 196 to 250 N', 'safety 2 to 3', 'mesh 2 to 1 mm'])
    expect(staging.changes).toEqual([
      { path: ['loads', 0, 'force_n'], value: [0, 0, -250] },
      { path: ['safety'], value: 3 },
      { path: ['mesh_mm'], value: 1 }
    ])
    expect(staging.differs).toEqual(['load:0:bag:size', 'safety', 'mesh_mm'])
    expect(stagingOf(FILE, { 'load:0:bag:way': '+y' }).said).toEqual(['bag -z to +y'])
    expect(stagingOf(FILE, { 'load:0:bag:way': '+y', 'load:0:bag:size': '10' }).changes).toEqual([{ path: ['loads', 0, 'force_n'], value: [0, 10, 0] }])
  })

  it('scales a force along no axis, keeping its way', () => {
    const tilted = FILE.replace('[0, 0, -196]', '[30, 0, -40]')
    expect(stagingOf(tilted, { 'load:0:bag:size': '100' }).changes).toEqual([{ path: ['loads', 0, 'force_n'], value: [60, 0, -80] }])
  })

  it("puts what the file's own check refuses beside its field, in its words", () => {
    const staging = stagingOf(FILE, { safety: '12', 'making.walls_mm': '0', 'load:1:air:pressure': '0' })
    expect(staging.problems).toEqual({
      safety: 'safety must be a number from 1 to 10.',
      'making.walls_mm': 'making.walls_mm must be a number from 0.1 to 20.',
      'load:1:air:pressure': 'loads[1].pressure_mpa must be a number other than 0, at most 1000 MPa.'
    })
    expect(stagingOf(FILE, { 'load:0:bag:size': '2e7' }).problems).toEqual({ 'load:0:bag:size': 'loads[0].force_n must be at most 10 000 000 N long.' })
  })

  it('says what is no number, and a force of nothing', () => {
    expect(stagingOf(FILE, { safety: 'two', mesh_mm: ' ' }).problems).toEqual({ safety: 'Give a number.', mesh_mm: 'Give a number.' })
    expect(stagingOf(FILE, { 'load:0:bag:size': '0' }).problems).toEqual({ 'load:0:bag:size': 'A load of 0 N pushes nothing: give a size over 0.' })
  })

  it('forgets what it staged for a field the file no longer has', () => {
    expect(stagingOf(FILE, { 'load:5:gone:size': '3' })).toMatchObject({ changes: [], differs: [] })
  })
})

describe('meshCost', () => {
  const solved = { build: 4, size_mm: 2, elements: 1980, seconds: 11.2 }
  it('says about how many elements a finer mesh has, from the last solve', () => {
    expect(meshCost(1, solved)).toBe('A 1 mm mesh has about 16 000 elements, 8 times those of #4, which took 11 s to mesh and solve.')
    expect(meshCost(4, solved)).toBe('A 4 mm mesh has about 250 elements: quicker, and its stresses less exact.')
  })
  it('says when it would be too many for a study', () => {
    expect(meshCost(0.2, solved)).toBe('A 0.2 mm mesh has about 2 000 000 elements, more than the 200 000 a study may have: its build would stop before solving.')
  })
  it('says nothing with no solve to go by', () => {
    expect(meshCost(1, null)).toBeNull()
  })
})
