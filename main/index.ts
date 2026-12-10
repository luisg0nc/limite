// limite's main side: strength checks of torno parts. It takes torno's published API, registers its areas, and what it
// needs on this computer. Its engine is the Python package in `engine/`, spoken to by `engine.ts`.

import { containerChecks, type MainHost } from '@molda/sdk'
import { registerChecks } from './checks'
import type { LimiteCtx } from './context'
import { engineOf, standInOf } from './engine'
import { registerKind } from './kind'
import { registerProbe } from './probe'
import { registerPrompt } from './prompt'
import { checkReady, MAKE, OPTIONAL, type ReadyDeps } from './ready'
import { registerTools } from './tools'
import { tornoOf } from './torno'
import { registerWindow } from './window'

const ENGINE = 'engine'
/**
 * How long each question of a check has. They are asked at once, and with the 4 s the app may take to end an engine
 * this is within the time it gives a check.
 */
const PROBE_MS = 15_000

/** What deactivating ends: the checks' engines and the runs that make the environment. */
const running = new Set<Promise<unknown>>()
let leaving = new AbortController()

function kept<T>(work: Promise<T>): Promise<T> {
  running.add(work)
  const done = (): void => void running.delete(work)
  work.then(done, done)
  return work
}

export function activate(host: MainHost): void {
  const torno = tornoOf(host)
  leaving = new AbortController()
  const left = leaving.signal
  const stand = standInOf()
  const ctx: LimiteCtx = { host, torno, engine: engineOf(host, stand), lines: [] }
  // The prompt's last: it joins the lines the others add.
  const areas = [registerKind, registerChecks, registerTools, registerProbe, registerPrompt]
  for (const register of areas) register(ctx)
  registerWindow(ctx)

  /**
   * Why the environment could not be made, or the image got, the last time it was tried, and of which of the two: the
   * person may change where the engine runs in between.
   */
  let failed: { where: 'native' | 'container'; why: string } | undefined
  const where = (): 'native' | 'container' => host.engine.where?.() ?? 'native'
  const probe = (): AbortSignal => AbortSignal.any([left, AbortSignal.timeout(PROBE_MS)])

  const deps = async (): Promise<ReadyDeps> => {
    const engine = {
      ping: () => kept(ctx.engine.ping(probe())),
      versions: () => kept(ctx.engine.versions(probe())),
      failed: failed?.where === where() ? failed.why : undefined,
      platform: process.platform
    }
    // The stand-in needs no uv and no environment.
    if (stand) return { ...engine, uv: { found: true, version: 'a stand-in' }, environment: { made: true, current: true } }
    // In a container (asked each time: the person may change it while limite runs), Docker or Podman and the image are
    // asked about, and the action that makes the environment gets the image: `host.engine.sync` pulls it there.
    const container = await containerChecks(host, { imageAction: MAKE })
    if (container.length > 0) return { ...engine, container, uv: { found: false }, environment: { made: false, current: false } }
    return { ...engine, uv: await host.engine.uv(), environment: await host.engine.environment() }
  }

  host.readiness.register(async () => checkReady(await deps()), { optional: OPTIONAL })

  host.readiness.onAction(MAKE, async (say, signal) => {
    const ends = AbortSignal.any([signal, left])
    failed = undefined
    const of = where()
    try {
      await kept(host.engine.sync({ project: ENGINE }, say, ends))
    } catch (e) {
      if (!ends.aborted) failed = { where: of, why: e instanceof Error ? e.message : String(e) }
      throw e
    }
  })
}

export async function deactivate(): Promise<void> {
  leaving.abort()
  await Promise.allSettled([...running])
}
