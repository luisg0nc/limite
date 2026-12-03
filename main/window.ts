// What limite's panel asks of a study: the build it draws, which build of the part it read, the part's newest, and
// whether the part has been turned from the way gravity was solved. The panel hears of builds from the app
// (`UiHost.builds.on`), and of a turn from `gravity.ts`, and asks again. It also builds a study again when the panel's
// Build again asks.

import type { BuildRecord, ProjectRef, Vec3 } from '@molda/sdk'
import { z } from 'zod'
import type { LimiteCtx } from './context'
import { turnedSince } from './gravity'

/** What a study's record says of a build asked for with nothing changed, from the panel or from `limite_rebuild`. */
export const REBUILD_NOTE = 'built again as it is'

/** More records than the app keeps of an item, so that all of them are asked for. */
const ALL_RECORDS = 1000

export interface StudyShown {
  /** The build asked for, if it is a good one; null for none. */
  drawn: { build: number; verdict: string; part: { item: string; build: number } } | null
  /** The newest good build of the part that `drawn` read. */
  partNewest: number | null
  /** Whether the part has been turned since `drawn` solved gravity along the way it stood. */
  turned: boolean
}

const named = z.object({ item: z.string() })
const asked = named.extend({ build: z.number().int().positive() })

const downIn = (record: BuildRecord | undefined): Vec3 | undefined => (record?.data as { down_g?: Vec3 } | undefined)?.down_g

const partOf = (record: BuildRecord | undefined): { item: string; build: number } | null => {
  const part = (record?.data as { part?: { item?: unknown; build?: unknown } } | undefined)?.part
  return typeof part?.item === 'string' && typeof part.build === 'number' ? { item: part.item, build: part.build } : null
}

export function registerWindow(ctx: LimiteCtx): void {
  const { builds } = ctx.host
  const records = (project: ProjectRef, item: string): BuildRecord[] => builds.latest(project, item, ALL_RECORDS)
  const good = (project: ProjectRef, item: string): BuildRecord | undefined => records(project, item).find((one) => one.status === 'ok')

  function told(project: ProjectRef, item: string, build: number): StudyShown {
    const record = records(project, item).find((one) => one.status === 'ok' && one.number === build)
    const part = partOf(record)
    if (!record || !part) return { drawn: null, partNewest: null, turned: false }
    return {
      drawn: { build: record.number, verdict: record.verdict, part },
      partNewest: good(project, part.item)?.number ?? null,
      turned: turnedSince(ctx, project, part.item, downIn(record))
    }
  }

  ctx.host.ui.handle('rebuild', (body, { project }) => {
    if (!project) throw new Error('No project is open')
    builds.request(project, named.parse(body).item, { note: REBUILD_NOTE })
    return null
  })

  ctx.host.ui.handle('study', (body, { project }) => {
    if (!project) throw new Error('No project is open')
    const { item, build } = asked.parse(body)
    return told(project, item, build)
  })
}
