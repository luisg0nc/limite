// limite's side of its engine, the Python package in `engine/` (its run protocol, protocol 1, is in engine/README.md):
// one process for each op, `python -m limite_kernel <op> [args]`, each of whose lines on stdout is one JSON object. The
// app starts, owns and ends the process. gmsh and CalculiX run under it, in the same process group, so what ends it ends
// them.

import { createInterface } from 'node:readline'
import type { Engine as Process, MainHost, Vec3 } from '@molda/sdk'

const PROJECT = 'engine'
const MODULE = 'limite_kernel'
/** The engine's whole run of one solve: past the `run_s` a job gives it, so that its own words of a timeout come first. */
export const RUN_MS = 560_000
const TOO_LONG = 'CalculiX did not finish in 9 minutes: set mesh_mm coarser'
/** How long the last lines of an engine that has gone are waited for. */
const LAST_WORDS_MS = 500
/** What of an engine's stderr is said when it ends with no answer. */
const SAID_LINES = 20

/** One entry of the table of materials, as `engine/src/limite_kernel/data/materials.json` has it. */
export interface Material {
  name: string
  aliases: string[]
  kind: 'plastic' | 'metal'
  e_mpa: number
  poisson: number
  /** tonne/mm³. */
  density: number
  limit_mpa: number
  limit_is: 'yield' | 'tensile'
  /** Of one that can be printed: its stiffness and strengths across the layers. */
  layers?: { e_z_mpa: number; pull_z_mpa: number; shear_z_mpa: number }
  source: string
}

export interface MaterialsFile {
  format: 1
  materials: Material[]
}

/** What a solve found, as its `result.json` and its end line say it. In mm and MPa, in the part's frame. */
export interface Result {
  protocol: 1
  mesh: { nodes: number; elements: number; size_mm: number; seconds: number }
  solve: { seconds: number; threads: number }
  stress: { max_mpa: number; at: Vec3 }
  /** The largest von Mises, where the drawing's colours end. `stress.max_mpa` is the governing stress, which in a
   * printed part may be another. */
  mises_max_mpa: number
  deflection: { max_mm: number; at: Vec3 }
  /** The limit the governing stress is held to, before the safety factor. */
  limit: { mpa: number; is: string }
  /** limit / governing stress. */
  factor: number
  governs: 'von Mises' | 'pull between layers' | 'shear between layers'
  /** null for an even material; the words of why it is an estimate otherwise. */
  estimate: string | null
  drawn_scale: number
  ramp: Array<{ at: number; colour: string }>
  faces: Record<string, { surface: number }>
}

export interface Stage {
  stage: string
  line: string
  fraction?: number
}

/**
 * A run of the engine that gave no answer. `code` is the engine's own when it said why (`mesh`, `face`, `too_big`,
 * `solve`, `timeout`, `job`, `engine`). limite's are `timeout`, `cancelled`, `crash` (it ended with no end line)
 * and `not_ready` (it may not be started now). `stage` is where it was, '' for before the first.
 */
export class EngineFailed extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly stage = ''
  ) {
    super(message)
    this.name = 'EngineFailed'
  }
}

export interface Engine {
  ping(signal: AbortSignal): Promise<{ engine: string; version: string; protocol: number }>
  versions(signal: AbortSignal): Promise<{ gmsh: string | null; ccx: string | null; problems: { gmsh?: string; ccx?: string } }>
  materials(signal: AbortSignal): Promise<MaterialsFile>
  /** Runs one solve; `onStage` hears each stage line. Rejects with `EngineFailed` (code, message, stage) on `{ ok: false }`. */
  solve(job: string, out: string, onStage: (e: Stage) => void, signal: AbortSignal): Promise<Result>
}

/**
 * For the tests of the app: a Node program that speaks as the engine does (`test/fake-engine.mjs`), run in its place.
 * It is heard under `MOLDA_TEST=1` alone.
 */
export const standInOf = (env: Record<string, string | undefined> = process.env): string | undefined =>
  env.MOLDA_TEST === '1' ? env.MOLDA_LIMITE_ENGINE : undefined

type Line = Record<string, unknown>

const isRecord = (value: unknown): value is Line => typeof value === 'object' && value !== null && !Array.isArray(value)

function parsed(text: string): Line | null {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

const cancelled = (signal: AbortSignal, stage: string): EngineFailed =>
  new EngineFailed(
    'cancelled',
    (signal.reason as { name?: unknown } | undefined)?.name === 'TimeoutError' ? "limite's engine did not answer in time." : "The run of limite's engine was cancelled.",
    stage
  )

function noAnswer(proc: Process,{ code, signal }: { code: number | null; signal: string | null }): string {
  const said = proc.stderrTail().trim().split('\n').slice(-SAID_LINES).join('\n')
  const how = signal ? `it was ended by ${signal}` : code === null ? 'it did not run' : `it exited with status ${code}`
  return `limite's engine ended with no answer: ${said || how}`
}

export function engineOf(host: MainHost, standIn?: string, runMs = RUN_MS): Engine {
  /**
   * What an op is run with. With nothing synced, nothing is ever downloaded by it: until the environment is made, by the
   * person's action, the app refuses, in words. `process.execPath` is the app's own Electron, which runs as Node when
   * told to.
   */
  const spec = (args: string[]): { command: string[]; env: Record<string, string> } =>
    standIn
      ? { command: [process.execPath, standIn, ...args], env: { ELECTRON_RUN_AS_NODE: '1' } }
      : host.engine.python({ project: PROJECT, module: MODULE, args, sync: false })

  /**
   * One process, until it has gone: the line that `isAnswer` took for its end. It rejects, with the process gone, for
   * one whose signal aborts, that takes longer than `limitMs`, that says `ok: false` or that ends with no answer.
   */
  async function run(
    args: string[],
    signal: AbortSignal,
    isAnswer: (line: Line) => boolean,
    { limitMs, onLine }: { limitMs?: number; onLine?: (line: Line) => void } = {}
  ): Promise<Line> {
    let stage = ''
    if (signal.aborted) throw cancelled(signal, stage)
    let proc: Process
    try {
      const { command, env } = spec(args)
      // Python writes no bytecode: it would leave __pycache__ in the toolkit's `engine/src`.
      proc = host.engine.start({ command, cwd: host.toolkit.dir, env: { ...env, PYTHONDONTWRITEBYTECODE: '1' } })
    } catch (e) {
      throw new EngineFailed('not_ready', e instanceof Error ? e.message : String(e))
    }
    let answer: Line | undefined
    const lines = createInterface({ input: proc.stdout })
    lines.on('line', (text) => {
      const line = parsed(text)
      if (!line) return
      if (line.ok === false || isAnswer(line)) {
        answer = line
        return
      }
      if (typeof line.stage === 'string') stage = line.stage
      onLine?.(line)
    })
    const read = new Promise<void>((done) => lines.once('close', done))

    let stopped: EngineFailed | undefined
    const stop = (why: EngineFailed): void => {
      stopped ??= why
      void proc.dispose()
    }
    const abort = (): void => stop(cancelled(signal, stage))
    signal.addEventListener('abort', abort, { once: true })
    const timer = limitMs === undefined ? undefined : setTimeout(() => stop(new EngineFailed('timeout', TOO_LONG, stage)), limitMs)
    let late: NodeJS.Timeout | undefined
    try {
      const how = await proc.exited
      // What it wrote may be read after it has gone.
      await Promise.race([read, new Promise<void>((done) => (late = setTimeout(done, LAST_WORDS_MS)))])
      if (stopped) throw stopped
      if (!answer) throw new EngineFailed('crash', noAnswer(proc, how), stage)
      if (answer.ok === false) {
        const error = isRecord(answer.error) ? answer.error : {}
        throw new EngineFailed(String(error.code ?? 'crash'), String(error.message ?? 'The engine refused without saying why.'), String(error.stage ?? stage))
      }
      return answer
    } finally {
      clearTimeout(timer)
      clearTimeout(late)
      signal.removeEventListener('abort', abort)
      await proc.dispose()
    }
  }

  return {
    async ping(signal) {
      return (await run(['ping'], signal, (line) => typeof line.protocol === 'number')) as Awaited<ReturnType<Engine['ping']>>
    },
    async versions(signal) {
      return (await run(['versions'], signal, (line) => isRecord(line.problems))) as Awaited<ReturnType<Engine['versions']>>
    },
    async materials(signal) {
      return (await run(['materials'], signal, (line) => Array.isArray(line.materials))) as unknown as MaterialsFile
    },
    async solve(job, out, onStage, signal) {
      const end = await run(['solve', '--job', job, '--out', out], signal, (line) => line.ok === true, {
        limitMs: runMs,
        onLine: (line) => {
          if (line.event !== 'stage' || typeof line.stage !== 'string' || typeof line.line !== 'string') return
          try {
            onStage({ stage: line.stage, line: line.line, ...(typeof line.fraction === 'number' ? { fraction: line.fraction } : {}) })
          } catch (e) {
            console.error(e)
          }
        }
      })
      return end.result as Result
    }
  }
}
