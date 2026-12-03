import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Engine as Process, MainHost } from '@molda/sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { type Engine, EngineFailed, engineOf, RUN_MS, standInOf } from './engine'
import { type RawSpec, testEngine } from './testEngine'

const FAKE = fileURLToPath(new URL('../test/fake-engine.mjs', import.meta.url))
const SOLVED = fileURLToPath(new URL('../test/fixtures/solved', import.meta.url))
const TOOLKIT = fileURLToPath(new URL('..', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-limite-engine-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

type Python = Parameters<MainHost['engine']['python']>[0]

const never = new AbortController().signal

/** What the engine client uses of a host. With no stand-in named, its `python` runs the stand-in, as uv runs the engine. */
function harness(env: Record<string, string> = {}, opts: { standIn?: boolean; runMs?: number } = {}) {
  const folder = mkdtempSync(join(root, 'run-'))
  const log = join(folder, 'log.jsonl')
  const pythons: Python[] = []
  const specs: RawSpec[] = []
  const processes: Process[] = []
  const extra = { FAKE_LIMITE_LOG: log, ...env }
  const host = {
    toolkit: { id: 'limite', dir: TOOLKIT, version: '0.1.0' },
    engine: {
      start: (spec: RawSpec) => {
        specs.push(spec)
        const proc = testEngine.start({ ...spec, env: { ...spec.env, ...extra } } as never) as unknown as Process
        processes.push(proc)
        return proc
      },
      python: (spec: Python) => {
        pythons.push(spec)
        return { command: [process.execPath, FAKE, ...(spec.args ?? [])], env: { UV_OFFLINE: '1' } }
      }
    }
  } as unknown as MainHost
  const engine: Engine = engineOf(host, opts.standIn ? FAKE : undefined, opts.runMs)
  const logged = (): Array<{ argv: string[]; pid: number; job?: unknown }> =>
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
  return { engine, folder, pythons, specs, processes, logged }
}

const STEEL = { name: 'S235', kind: 'even', e_mpa: 210000, poisson: 0.3, density: 7.85e-9, limit_mpa: 235, limit_is: 'yield' }

/** A job as limite writes one, in `folder`, and the folder its solve writes into. */
function jobIn(folder: string, over: Record<string, unknown> = {}) {
  const out = join(folder, 'out')
  mkdirSync(out, { recursive: true })
  const job = {
    protocol: 1,
    step: join(folder, 'part.step'),
    faces: {
      'bracket/body/F3': { type: 'plane', area: 100, centre: [0, 0, 5], normal: [-1, 0, 0] },
      'bracket/body/F7': { type: 'plane', area: 100, centre: [100, 0, 5], normal: [1, 0, 0] }
    },
    fixed: [{ name: 'wall', faces: ['bracket/body/F3'] }],
    loads: [
      { name: 'hook', force_n: [0, 0, -160], faces: ['bracket/body/F7'] },
      { name: 'pull', force_n: [30, 40, 0], faces: ['bracket/body/F7'] }
    ],
    material: STEEL,
    mesh: { size_mm: 2, most_elements: 200000 },
    threads: 4,
    run_s: 540,
    ...over
  }
  const file = join(folder, 'job.json')
  writeFileSync(file, JSON.stringify(job))
  return { file, out, job }
}

async function failure(work: Promise<unknown>): Promise<EngineFailed> {
  const e = await work.then(
    () => {
      throw new Error('it did not fail')
    },
    (e: unknown) => e
  )
  expect(e).toBeInstanceOf(EngineFailed)
  return e as EngineFailed
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('what is run', () => {
  it("runs the toolkit's engine with uv, changing nothing there, one process for each op", async () => {
    const { engine, pythons, specs } = harness()
    await engine.ping(never)
    await engine.versions(never)
    expect(pythons).toEqual([
      { project: 'engine', module: 'limite_kernel', args: ['ping'], sync: false },
      { project: 'engine', module: 'limite_kernel', args: ['versions'], sync: false }
    ])
    expect(specs).toHaveLength(2)
    expect(specs[0]).toMatchObject({ cwd: TOOLKIT,env: { UV_OFFLINE: '1', PYTHONDONTWRITEBYTECODE: '1' } })
  })

  it('runs a stand-in as Node in place of uv', async () => {
    const { engine, pythons, specs } = harness({}, { standIn: true })
    await engine.ping(never)
    expect(pythons).toEqual([])
    expect(specs[0]).toMatchObject({ command: [process.execPath, FAKE, 'ping'], env: { ELECTRON_RUN_AS_NODE: '1' } })
  })

  it('hears MOLDA_LIMITE_ENGINE under MOLDA_TEST=1 alone', () => {
    expect(standInOf({ MOLDA_TEST: '1', MOLDA_LIMITE_ENGINE: '/some/fake.mjs' })).toBe('/some/fake.mjs')
    expect(standInOf({ MOLDA_LIMITE_ENGINE: '/some/fake.mjs' })).toBeUndefined()
    expect(standInOf({ MOLDA_TEST: '0', MOLDA_LIMITE_ENGINE: '/some/fake.mjs' })).toBeUndefined()
    expect(standInOf({ MOLDA_TEST: '1' })).toBeUndefined()
  })

  it('answers in words when the engine may not be started', async () => {
    const host = {
      toolkit: { id: 'limite', dir: TOOLKIT, version: '0.1.0' },
      engine: {
        python: () => {
          throw new Error("limite's Python environment is not made: press Make it now in the Toolkits room.")
        }
      }
    } as unknown as MainHost
    const e = await failure(engineOf(host).ping(never))
    expect(e).toMatchObject({ code: 'not_ready', message: "limite's Python environment is not made: press Make it now in the Toolkits room." })
  })
})

describe('the ops that answer one line', () => {
  it('ping says who the engine is', async () => {
    expect(await harness().engine.ping(never)).toEqual({ engine: 'limite-kernel', version: '0.1.0', protocol: 1 })
  })

  it('versions says what gmsh and CalculiX are there', async () => {
    expect(await harness().engine.versions(never)).toEqual({ gmsh: '4.15.0', ccx: '2.21', problems: {} })
  })

  it('versions without gmsh carries its own last line', async () => {
    expect(await harness({ FAKE_LIMITE_VERSIONS: 'no-gmsh' }).engine.versions(never)).toEqual({
      gmsh: null,
      ccx: '2.21',
      problems: { gmsh: 'gmsh: error while loading shared libraries: libGLU.so.1: cannot open shared object file: No such file or directory' }
    })
  })

  it('versions without CalculiX', async () => {
    expect(await harness({ FAKE_LIMITE_VERSIONS: 'no-ccx' }).engine.versions(never)).toEqual({
      gmsh: '4.15.0',
      ccx: null,
      problems: { ccx: 'No ccx or ccx_2.* was found on PATH.' }
    })
  })

  it('materials answers the table', async () => {
    const table = await harness().engine.materials(never)
    expect(table.format).toBe(1)
    const petg = table.materials.find((one) => one.name === 'PETG')!
    expect(petg).toMatchObject({ aliases: ['PET-G'], kind: 'plastic', limit_is: 'yield' })
    for (const material of table.materials) expect(material.source).not.toBe('')
  })

  it('rejects with what the process said on stderr when it ends with no answer', async () => {
    const { engine } = harness({ NODE_OPTIONS: '--require=/nowhere/at-all.cjs' })
    const e = await failure(engine.ping(never))
    expect(e.code).toBe('crash')
    expect(e.message).toContain('nowhere/at-all.cjs')
  })

  it('rejects for a signal that has aborted, and starts nothing', async () => {
    const { engine, processes } = harness()
    expect((await failure(engine.ping(AbortSignal.abort()))).code).toBe('cancelled')
    expect(processes).toHaveLength(0)
  })
})

describe('solve', () => {
  it('tells its stages in order and answers the result, by the rules the specs assert', async () => {
    const { engine, folder, logged } = harness()
    const { file, out, job } = jobIn(folder)
    const stages: Array<{ stage: string; line: string; fraction?: number }> = []
    const result = await engine.solve(file, out, (stage) => stages.push(stage), never)
    expect(stages).toEqual([
      { stage: 'mesh', line: 'Meshing' },
      { stage: 'solve', line: 'Solving', fraction: 0.5 },
      { stage: 'draw', line: 'Drawing' }
    ])
    // The forces are 160 N and 50 N long: 210 N in all.
    expect(result).toMatchObject({
      protocol: 1,
      stress: { max_mpa: 52.5, at: [50, 0, 10] },
      mises_max_mpa: 52.5,
      deflection: { max_mm: 0.21, at: [50, 0, 10] },
      limit: { mpa: 235, is: 'yield' },
      factor: 235 / 52.5,
      governs: 'von Mises',
      estimate: null,
      faces: { 'bracket/body/F3': { surface: 1 }, 'bracket/body/F7': { surface: 2 } },
      solve: { threads: 4 },
      mesh: { size_mm: 2 }
    })
    expect(result.ramp).toHaveLength(9)
    expect(result.ramp[0]!.at).toBe(0)
    expect(result.ramp.at(-1)!.at).toBe(1)
    expect(result.drawn_scale).toBeGreaterThanOrEqual(1)
    expect(JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'))).toEqual(result)
    expect(readdirSync(out).sort()).toEqual(['probe.bin', 'result.json', 'study.glb', 'study.refs.json'])
    for (const name of ['probe.bin', 'study.glb', 'study.refs.json']) {
      expect(readFileSync(join(out, name)).equals(readFileSync(join(SOLVED, name)))).toBe(true)
    }
    expect(logged()).toMatchObject([{ argv: ['solve', '--job', file, '--out', out], job }])
  })

  it('holds a layered material to the pull between layers, as an estimate', async () => {
    const { engine, folder } = harness()
    const layers = { e_z_mpa: 1800, pull_z_mpa: 26, shear_z_mpa: 22 }
    const { file, out } = jobIn(folder, { material: { ...STEEL, name: 'PETG', kind: 'layered', down: [0, 0, -1], layers, limit_mpa: 50 } })
    const result = await engine.solve(file, out, () => {}, never)
    expect(result).toMatchObject({
      governs: 'pull between layers',
      // The pull governs, and the largest von Mises, where the drawing's colours end, is another number.
      stress: { max_mpa: 52.5 },
      mises_max_mpa: 78.75,
      limit: { mpa: 26, is: 'yield' },
      factor: 26 / 52.5,
      estimate: 'printed in layers, -z on the bed; layer strengths are typical values for PETG, not of this printer'
    })
  })

  it('writes only into --out', async () => {
    const { engine, folder } = harness()
    const { file, out } = jobIn(folder)
    const before = readdirSync(folder).sort()
    await engine.solve(file, out, () => {}, never)
    expect(readdirSync(folder).sort()).toEqual([...before, 'log.jsonl'].sort())
  })

  it.each([
    ['mesh', 'mesh', "gmsh: Error: No volume to mesh. Try mesh_mm 1.0, or check the part with torno's checks"],
    ['face', 'mesh', 'bracket/body/F3 matches no surface of the mesh'],
    ['too_big', 'mesh', 'The mesh has 312 000 elements, past the 200 000 a study may solve: set mesh_mm to 2.5 or more'],
    ['solve', 'solve', '*ERROR in e_c3d: nonpositive jacobian determinant in element 12']
  ])('rejects a %s failure with its code, stage and words, and leaves no result', async (code, stage, message) => {
    const { engine, folder } = harness({ FAKE_LIMITE_FAIL: code })
    const { file, out } = jobIn(folder)
    const e = await failure(engine.solve(file, out, () => {}, never))
    expect({ code: e.code, stage: e.stage, message: e.message }).toEqual({ code, stage, message })
    expect(existsSync(join(out, 'result.json'))).toBe(false)
  })

  it('goes on past a listener that throws', async () => {
    const { engine, folder } = harness()
    const { file, out } = jobIn(folder)
    const result = await engine.solve(
      file,
      out,
      () => {
        throw new Error('a listener')
      },
      never
    )
    expect(result.protocol).toBe(1)
  })

  it('ends the process of a solve whose signal aborts, and rejects', async () => {
    const { engine, folder, logged } = harness({ FAKE_LIMITE_HANG: 'solve' })
    const { file, out } = jobIn(folder)
    const stop = new AbortController()
    const e = await failure(engine.solve(file, out, ({ stage }) => stage === 'solve' && stop.abort(), stop.signal))
    expect(e).toMatchObject({ code: 'cancelled', stage: 'solve' })
    const [{ pid }] = logged()
    expect(alive(pid)).toBe(false)
  })

  it('gives up on a solve past its time, in the words of a run too long', async () => {
    expect(RUN_MS).toBe(560_000)
    const { engine, folder, logged } = harness({ FAKE_LIMITE_HANG: 'solve' }, { runMs: 700 })
    const { file, out } = jobIn(folder)
    const e = await failure(engine.solve(file, out, () => {}, never))
    expect(e).toMatchObject({ code: 'timeout', message: 'CalculiX did not finish in 9 minutes: set mesh_mm coarser' })
    expect(alive(logged()[0]!.pid)).toBe(false)
  })

  it('takes the time it is told to', async () => {
    const { engine, folder } = harness({ FAKE_LIMITE_DELAY_MS: '300' })
    const { file, out } = jobIn(folder)
    const began = Date.now()
    await engine.solve(file, out, () => {}, never)
    expect(Date.now() - began).toBeGreaterThanOrEqual(300)
  })

  it('rejects a job that cannot be read with the stderr of the process that left', async () => {
    const { engine, folder } = harness()
    const out = join(folder, 'out')
    mkdirSync(out)
    copyFileSync(join(SOLVED, 'study.refs.json'), join(folder, 'not-it.json'))
    const e = await failure(engine.solve(join(folder, 'missing.json'), out, () => {}, never))
    expect(e.code).toBe('crash')
    expect(e.message).toContain('missing.json')
  })
})
