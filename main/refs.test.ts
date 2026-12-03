import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { carried } from './refs'
import { readStudy, type Study } from './study'
import { type Rig, rig, STUDY } from './testTorno'

let r: Rig
beforeEach(() => void (r = rig()))
afterEach(() => r.close())

const F3 = 'bracket/body/F3'
const F7 = 'bracket/body/F7'
const F9 = 'bracket/body/F9'
const F11 = 'bracket/body/F11'
const F20 = 'bracket/body/F20'

const study = (over: Record<string, unknown> = {}): Study => readStudy(JSON.stringify({ ...STUDY, ...over })).study!
/** The study with its load on these faces. */
const loadOn = (faces: string[], over: Record<string, unknown> = {}): Study => study({ loads: [{ name: 'hook', force_n: [0, 0, -200], faces }], ...over })
const carry = (to: number, of: Study = study()) => carried(r.ctx, r.project, of, r.study, { number: to, out: `/b/${to}` }, { signal: new AbortController().signal })

describe('carried', () => {
  it('asks torno nothing on the build the faces are of', async () => {
    expect(await carry(12)).toEqual({ faces: { [F3]: F3, [F7]: F7 }, were: { [F3]: F3, [F7]: F7 }, from: { [F3]: 12, [F7]: 12 }, first: 12, gone: null })
    expect(r.torno.calls.carry).toEqual([])
    expect(r.refsFile()).toEqual({ first: 12, of: 12, faces: { [F3]: F3, [F7]: F7 } })
  })

  it('carries from of_build, and writes the faces as of the build it carried to', async () => {
    r.torno.likes = { [F7]: F9 }
    expect(await carry(14)).toMatchObject({ faces: { [F3]: F3, [F7]: F9 }, from: { [F3]: 12, [F7]: 12 } })
    expect(r.torno.calls.carry).toEqual([{ refs: [F3, F7], from: 12, to: 14 }])
    expect(r.refsFile()).toEqual({ first: 12, of: 14, faces: { [F3]: F3, [F7]: F9 } })
  })

  it('goes one step at a time, never from of_build again', async () => {
    r.torno.likes = { [F7]: F9 }
    await carry(14)
    r.torno.likes = { [F9]: F11 }
    expect(await carry(15)).toMatchObject({ faces: { [F7]: F11 }, were: { [F7]: F9 }, from: { [F7]: 14 } })
    expect(r.torno.calls.carry).toEqual([
      { refs: [F3, F7], from: 12, to: 14 },
      { refs: [F3, F9], from: 14, to: 15 }
    ])
    await carry(15)
    expect(r.torno.calls.carry).toHaveLength(2)
  })

  it('starts all of them again when of_build changes', async () => {
    await carry(14)
    await carry(15, study({ of_build: 13 }))
    expect(r.torno.calls.carry[1]).toEqual({ refs: [F3, F7], from: 13, to: 15 })
    expect(r.refsFile()).toEqual({ first: 13, of: 15, faces: { [F3]: F3, [F7]: F7 } })
  })

  it('carries on from where the faces got to when study.json changes but of_build does not, though that build is gone', async () => {
    r.torno.likes = { [F7]: F9 }
    await carry(14)
    r.gone.add(12)
    r.torno.likes = {}
    expect(await carry(15, study({ safety: 3 }))).toMatchObject({ faces: { [F7]: F9 }, from: { [F7]: 14 }, gone: null })
    expect(r.torno.calls.carry[1]).toEqual({ refs: [F3, F9], from: 14, to: 15 })
  })

  it.each<[string, Study]>([
    ['new', loadOn([F7, F20])],
    ['renamed', loadOn([F20])]
  ])('starts a %s ref from of_build, and carries the others from where they got to', async (_what, edited) => {
    r.torno.likes = { [F7]: F9 }
    await carry(14)
    r.torno.likes = { [F20]: F11 }
    const told = await carry(15, edited)
    expect(told.faces[F20]).toBe(F11)
    expect(told.from).toMatchObject({ [F3]: 14, [F20]: 12 })
    expect(r.torno.calls.carry.slice(1)).toEqual([
      { refs: expect.arrayContaining([F3]), from: 14, to: 15 },
      { refs: [F20], from: 12, to: 15 }
    ])
    expect(r.refsFile()).toMatchObject({ first: 12, of: 15, faces: { [F20]: F11 } })
  })

  it('moves none of them when a new ref has no like', async () => {
    await carry(14)
    const before = r.refsFile()
    r.torno.likes = { [F20]: null }
    expect(await carry(15, loadOn([F7, F20]))).toMatchObject({ faces: { [F3]: F3, [F20]: null }, from: { [F3]: 14, [F20]: 12 } })
    expect(r.refsFile()).toEqual(before)
  })

  it('says the build of a new ref is gone', async () => {
    await carry(14)
    r.gone.add(12)
    expect(await carry(15, loadOn([F7, F20]))).toMatchObject({ gone: 12 })
    expect(r.torno.calls.carry).toHaveLength(1)
  })

  it('takes the build at hand when no of_build is said, and carries from it later', async () => {
    const none = study({ of_build: undefined })
    expect(await carry(12, none)).toMatchObject({ first: 12 })
    await carry(14, none)
    expect(r.torno.calls.carry).toEqual([{ refs: [F3, F7], from: 12, to: 14 }])
  })

  it('keeps a renumbered face its load when study.json changes with no of_build', async () => {
    const none = study({ of_build: undefined })
    await carry(12, none)
    r.torno.likes = { [F7]: F9 }
    await carry(14, none)
    expect(await carry(14, study({ of_build: undefined, safety: 3 }))).toMatchObject({ faces: { [F7]: F9 }, first: 12 })
    expect(r.refsFile()).toEqual({ first: 12, of: 14, faces: { [F3]: F3, [F7]: F9 } })
  })

  it('starts a new ref, with no of_build, from the first build taken', async () => {
    const none = study({ of_build: undefined })
    await carry(12, none)
    await carry(14, none)
    await carry(14, loadOn([F7, F20], { of_build: undefined }))
    expect(r.torno.calls.carry[1]).toEqual({ refs: [F20], from: 12, to: 14 })
  })

  it('stays at the build the faces are of when one has no like, and asks for no other', async () => {
    r.torno.likes = { [F7]: null }
    expect(await carry(14)).toMatchObject({ faces: { [F3]: F3, [F7]: null }, from: { [F7]: 12 }, gone: null })
    expect(r.refsFile()).toEqual({ first: 12, of: 12, faces: { [F3]: F3, [F7]: F7 } })
    expect(r.torno.calls.face).toEqual([])
    // A later build that has it again is carried to from where the faces still are.
    r.torno.likes = {}
    await carry(15)
    expect(r.torno.calls.carry[1]).toMatchObject({ from: 12, to: 15 })
  })

  it('says a build whose folder is gone, without asking torno', async () => {
    r.gone.add(12)
    expect(await carry(14)).toMatchObject({ faces: { [F3]: null, [F7]: null }, from: { [F7]: 12 }, gone: 12 })
    expect(r.torno.calls.carry).toEqual([])
    expect(r.refsFile()).toMatchObject({ of: 12 })
  })

  it('asks torno once for a face named twice', async () => {
    const twice = study({ fixed: [{ name: 'wall', faces: [F7] }] })
    await carry(14, twice)
    expect(r.torno.calls.carry[0].refs).toEqual([F7])
  })
})
