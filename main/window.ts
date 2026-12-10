// What limite's panel asks of a study: the build it draws, which build of the part it read, the part's newest, and
// whether the part has been turned from the way gravity was solved. The panel hears of builds from the app
// (`UiHost.builds.on`), and of a turn from `gravity.ts`, and asks again. It also builds a study again when the panel's
// Build again asks. And for the Study panel it reads study.json, and writes what the person changed there by their press
// (`studyApply`), through the app: only the values asked for, and only what the study's own check takes.

import type { BuildRecord, ProjectRef, Vec3 } from '@molda/sdk'
import { z } from 'zod'
import type { LimiteCtx } from './context'
import { turnedSince } from './gravity'
import { studyText } from './kind'
import { solvedOf } from './solved'
import { STUDY_FILE } from './study'
import { editStudy, type LastSolve, newProblems } from './studyEdit'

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

/** What the Study panel is told of its study's file. With no `sha256` the app is older than 1.3, and nothing is changed. */
export interface StudySource {
  text: string
  sha256?: string
  /** The newest good solve, which says about what another mesh costs; none before one. */
  solved?: LastSolve
}

const named = z.object({ item: z.string() })
const asked = named.extend({ build: z.number().int().positive() })
const step = z.union([z.string(), z.number().int().nonnegative()])
const applied = named.extend({
  was: z.string(),
  changes: z.array(z.object({ path: z.array(step).min(1).max(4), value: z.union([z.number(), z.string(), z.array(z.number())]) })).min(1).max(64)
})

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

  /** The item, if it is one of limite's studies. */
  function studyOf(project: ProjectRef, id: string) {
    const item = ctx.host.items.get(project, id)
    if (item?.toolkit !== ctx.host.toolkit.id || item.kind !== 'study') throw new Error(`${id} is no study of limite`)
    return item
  }

  function lastSolve(project: ProjectRef, item: string): LastSolve | undefined {
    const record = good(project, item)
    const solved = solvedOf(record)
    const mesh = solved?.result.mesh
    if (!record || !mesh || typeof mesh.size_mm !== 'number' || typeof mesh.elements !== 'number') return undefined
    return { build: record.number, size_mm: mesh.size_mm, elements: mesh.elements, seconds: Number((mesh.seconds + (solved.result.solve?.seconds ?? 0)).toFixed(3)) }
  }

  ctx.host.ui.handle('studySource', async (body, { project }): Promise<StudySource> => {
    if (!project) throw new Error('No project is open')
    const item = studyOf(project, named.parse(body).item)
    const solved = lastSolve(project, item.id)
    const more = solved ? { solved } : {}
    const { readSource } = ctx.host.items
    if (readSource) return { ...(await readSource(project, item.id, STUDY_FILE)), ...more }
    // An app before 1.3 changes no source for a toolkit: the panel only shows the file.
    const text = await studyText(item)
    if (text === null) throw new Error(`${item.id} has no ${STUDY_FILE} to read`)
    return { text, ...more }
  })

  // The person's press in the Study panel, and only that, reaches here: the app honours writeSource in no other handler.
  ctx.host.ui.handle('studyApply', async (body, { project }) => {
    const { item, was, changes } = applied.parse(body)
    if (!project) throw new Error('No project is open')
    const { readSource, writeSource } = ctx.host.items
    if (!readSource || !writeSource) throw new Error('Changing a study here needs MOLDA 1.3 or later')
    const now = await readSource(project, studyOf(project, item).id, STUDY_FILE)
    // Made over the file as it is now; where that is not what the panel read, the app refuses it, in its own words.
    const text = editStudy(now.text, changes)
    const wrong = newProblems(now.text, text)
    if (wrong.length > 0) throw new Error(`Nothing is written: ${wrong.join(' ')}`)
    return writeSource(project, item, { path: STUDY_FILE, text, was })
  })

  ctx.host.ui.handle('study', (body, { project }) => {
    if (!project) throw new Error('No project is open')
    const { item, build } = asked.parse(body)
    return told(project, item, build)
  })
}
