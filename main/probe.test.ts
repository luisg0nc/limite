import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { MainHost, ProjectRef } from '@molda/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LimiteCtx } from './context'
import { type ProbeAnswer, registerProbe } from './probe'

/** 170 nodes of a 100 x 10 x 10 mm beam. The one at (5, 0, 10) has 57 MPa and has moved 0.0007 mm. */
const FIXTURE = fileURLToPath(new URL('../test/fixtures/solved/probe.bin', import.meta.url))

const project: ProjectRef = { id: 'p1', dir: '/nowhere', name: 'shelf' }
let root: string
/** The builds of `s1` whose folders are there. */
let outs: Map<number, string>
let handler: (body: unknown, ctx: { project: ProjectRef | null }) => unknown

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'molda-limite-probe-'))
  outs = new Map()
  const host = {
    builds: { out: (_p: ProjectRef, id: string, number: number) => (id === 's1' ? (outs.get(number) ?? null) : null) },
    ui: { handle: (op: string, fn: typeof handler) => void (op === 'probe' && (handler = fn)) }
  } as unknown as MainHost
  registerProbe({ host } as LimiteCtx)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function folder(build: number): string {
  const out = join(root, String(build))
  mkdirSync(out, { recursive: true })
  copyFileSync(FIXTURE, join(out, 'probe.bin'))
  outs.set(build, out)
  return out
}

/** A probe.bin of these nodes: x, y, z, MPa, mm. */
function write(out: string, ...nodes: number[][]): void {
  const bytes = Buffer.alloc(nodes.length * 20)
  nodes.flat().forEach((value, i) => bytes.writeFloatLE(value, i * 4))
  writeFileSync(join(out, 'probe.bin'), bytes)
}

const ask = async (build: number, point: number[], study = 's1') => (await handler({ study, build, point }, { project })) as ProbeAnswer | null

describe('the probe', () => {
  it('answers the surface node nearest the point, with its values and how far it is', async () => {
    folder(1)
    const found = (await ask(1, [5.3, 0.4, 10]))!
    expect(found.point).toEqual([5, 0, 10])
    expect(found.mpa).toBe(57)
    expect(found.mm).toBeCloseTo(0.000702, 6)
    expect(found.distance).toBeCloseTo(0.5, 6)
  })

  it('answers nothing past 2 mm of every node', async () => {
    folder(1)
    expect((await ask(1, [0, 0, 12]))!.distance).toBeCloseTo(2, 6)
    expect(await ask(1, [0, 0, 12.001])).toBeNull()
  })

  it('answers nothing for a build whose folder is gone, held or not', async () => {
    folder(1)
    expect(await ask(2, [0, 0, 10])).toBeNull()
    expect(await ask(1, [0, 0, 10])).not.toBeNull()
    outs.delete(1)
    expect(await ask(1, [0, 0, 10])).toBeNull()
    expect(await ask(1, [0, 0, 10], 'bracket')).toBeNull()
  })

  it('reads the file of a build once, and holds the two last asked of', async () => {
    const first = folder(1)
    folder(2)
    folder(3)
    const at = [0, 0, 10]
    const [a, b] = await Promise.all([ask(1, at), ask(1, at)])
    expect([a!.mpa, b!.mpa]).toEqual([60, 60])
    await ask(2, at)
    write(first, [0, 0, 10, 7, 1])
    expect((await ask(1, at))!.mpa).toBe(60)
    // 1 was asked of after 2, so a third lets 2 go and keeps 1.
    await ask(3, at)
    expect((await ask(1, at))!.mpa).toBe(60)
    await ask(2, at)
    await ask(3, at)
    expect((await ask(1, at))!.mpa).toBe(7)
  })

  it('answers nothing for a file that is not there, and reads it once it is', async () => {
    const out = folder(1)
    rmSync(join(out, 'probe.bin'))
    expect(await ask(1, [0, 0, 10])).toBeNull()
    write(out, [0, 0, 10, 7, 1])
    expect((await ask(1, [0, 0, 10]))!.mpa).toBe(7)
  })

  it.each([[null], [{}], [{ study: 's1', build: 0, point: [0, 0, 0] }], [{ study: 's1', build: 1, point: [0, 0] }], [{ study: 's1', build: 1, point: [0, 0, null] }]])('refuses a body that is not of its shape (%#)', async (body) => {
    await expect(async () => handler(body, { project })).rejects.toThrow()
  })

  it('refuses with no project open', async () => {
    await expect(async () => handler({ study: 's1', build: 1, point: [0, 0, 0] }, { project: null })).rejects.toThrow('No project is open')
  })
})
