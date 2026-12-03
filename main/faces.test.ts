import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { facesFor, MAX_FACES_BYTES } from './faces'
import { readStudy, type Study } from './study'
import { type Rig, rig, squareFace, STUDY } from './testTorno'

let r: Rig
beforeEach(() => void (r = rig()))
afterEach(() => r.close())

const F3 = 'bracket/body/F3'
const F7 = 'bracket/body/F7'
const F9 = 'bracket/body/F9'

const study = (over: Record<string, unknown> = {}): Study => readStudy(JSON.stringify({ ...STUDY, ...over })).study!
const now = (s: Study) => Object.fromEntries([...s.fixed, ...s.loads].flatMap((set) => ('faces' in set ? set.faces : [])).map((ref) => [ref, ref]))
const faces = (s = study(), map = now(s)) => facesFor(r.torno.api, r.project, 14, s, map, r.root, new AbortController().signal)
const written = () => JSON.parse(readFileSync(join(r.root, 'faces.json'), 'utf8')) as { fixed: any[]; loads: any[] }

/** A flat face of `side` by `side` little squares, each two triangles. */
function fine(side: number) {
  const positions: number[] = []
  const triangles: number[] = []
  for (let y = 0; y <= side; y++) for (let x = 0; x <= side; x++) positions.push((x * 100) / side + 0.000123456, (y * 100) / side + 0.000123456, 0)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const a = y * (side + 1) + x
      triangles.push(a, a + 1, a + side + 2, a, a + side + 2, a + side + 1)
    }
  }
  return { ...squareFace(0), area: 10_000, centre: [50, 50, 0] as [number, number, number], box: { min: [0, 0, 0] as [number, number, number], max: [100, 100, 0] as [number, number, number] }, mesh: { positions, triangles } }
}

describe('facesFor', () => {
  it("answers each face the job names as torno tells it, with its whole mesh", async () => {
    const told = await faces()
    const { box: _box, ...square } = squareFace(7)
    expect(told).toMatchObject({ faces: { [F7]: square } })
    expect(Object.keys((told as { faces: object }).faces)).toEqual([F3, F7])
    expect(r.torno.calls.face).toEqual([{ ref: F3, build: 14 }, { ref: F7, build: 14 }])
  })

  it('sends no normal for a face that is not flat', async () => {
    const { normal: _n, ...round } = squareFace(7)
    r.torno.faces = { [F7]: { ...round, type: 'cylinder' } }
    const told = (await faces()) as { faces: Record<string, object> }
    expect(told.faces[F7]).not.toHaveProperty('normal')
  })

  it('asks for the faces where they are now', async () => {
    await faces(study(), { [F3]: F3, [F7]: F9 })
    expect(r.torno.calls.face.map((one) => one.ref)).toEqual([F3, F9])
  })

  it('writes faces.json for the window, by set and load', async () => {
    const s = study({
      loads: [
        { name: 'hook', force_n: [0, 0, -200], faces: [F7] },
        { name: 'air', pressure_mpa: 0.05, faces: [F9] },
        { name: 'own weight', gravity: true }
      ]
    })
    await faces(s)
    const f = (ref: string, z: number) => ({ ref, centre: [5, 5, z], normal: [0, 0, 1], mesh: squareFace(z).mesh })
    expect(written()).toEqual({
      fixed: [{ name: 'wall', faces: [f(F3, 3)] }],
      loads: [
        { name: 'hook', kind: 'force', vector: [0, 0, -200], faces: [f(F7, 7)] },
        { name: 'air', kind: 'pressure', mpa: 0.05, faces: [f(F9, 9)] },
        { name: 'own weight', kind: 'gravity', faces: [] }
      ]
    })
  })

  it('writes the way gravity pulls, when it is told one, which the window draws it along', async () => {
    const s = study({ loads: [{ name: 'own weight', gravity: true }] })
    await facesFor(r.torno.api, r.project, 14, s, now(s), r.root, new AbortController().signal, [0, -1, 0])
    expect(written().loads).toEqual([{ name: 'own weight', kind: 'gravity', vector: [0, -1, 0], faces: [] }])
  })

  it('thins the meshes of faces.json to fit 2 MiB, and never those of the job', async () => {
    const big = fine(200)
    r.torno.faces = { [F3]: big, [F7]: big }
    const told = (await faces()) as { faces: Record<string, { mesh: unknown }> }
    expect(told.faces[F7].mesh).toEqual(big.mesh)
    expect(statSync(join(r.root, 'faces.json')).size).toBeLessThanOrEqual(MAX_FACES_BYTES)
    const { mesh } = written().fixed[0].faces[0]
    expect(mesh.triangles.length).toBeGreaterThan(300)
    expect(mesh.triangles.length).toBeLessThan(big.mesh.triangles.length)
    expect(Math.max(...mesh.triangles)).toBeLessThan(mesh.positions.length / 3)
    // It still covers the face.
    const xs = (mesh.positions as number[]).filter((_, i) => i % 3 === 0)
    expect(Math.min(...xs)).toBeLessThan(5)
    expect(Math.max(...xs)).toBeGreaterThan(95)
  })

  it('names the set and the face torno knows no face by', async () => {
    r.torno.faces = { [F7]: null }
    expect(await faces()).toEqual({ failed: `The load hook names ${F7}, which is not a face of bracket #14.` })
  })

  it("fails in torno's words", async () => {
    r.torno.api.face = async () => {
      throw new Error('torno moved body for display')
    }
    expect(await faces()).toEqual({ failed: 'torno moved body for display' })
  })
})
