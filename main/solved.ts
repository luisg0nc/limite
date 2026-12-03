// What a study's builds say they solved, as the checks, the tools and the prompt read it: from a record's `data`, and
// from the two files of its folder, `result.json` and `job.json`. What cannot be read is null, never guessed at.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BuildRecord, ItemInfo, ProjectRef, Ref, Vec3 } from '@molda/sdk'
import type { LimiteCtx } from './context'
import type { Result } from './engine'
import { ALL_RECORDS } from './kind'
import type { JobMaterial } from './materials'
import type { Load } from './study'

export interface Solved {
  /** The build of the part that was solved. */
  part: { item: string; build: number }
  /** The safety factor the study needed when it was solved. */
  safety: number
  result: Result
  /** The way gravity was solved along, in the part's frame; none where nothing weighed. */
  down_g?: Vec3
}

/** `job.json`, as far as it is told. A layered material has the way to the bed. */
export interface SolvedJob {
  fixed: Array<{ name: string; faces: Ref[] }>
  loads: Load[]
  material: Omit<JobMaterial, 'kind'> & { kind: string; down?: Vec3 }
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const isVec3 = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every(isNumber)

function isResult(value: unknown): value is Result {
  const result = value as Partial<Result> | null | undefined
  return (
    isNumber(result?.factor) &&
    isNumber(result.stress?.max_mpa) &&
    isNumber(result.deflection?.max_mm) &&
    isNumber(result.limit?.mpa) &&
    typeof result.governs === 'string' &&
    (result.estimate === null || typeof result.estimate === 'string')
  )
}

export function solvedOf(record: BuildRecord | undefined): Solved | null {
  const data = record?.data as Partial<Solved> | undefined
  const part = data?.part
  if (!data || typeof part?.item !== 'string' || !isNumber(part.build) || !isNumber(data.safety) || !isResult(data.result)) return null
  return { part, safety: data.safety, result: data.result, ...(isVec3(data.down_g) ? { down_g: data.down_g } : {}) }
}

async function jsonIn(out: string, file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(out, file), 'utf8'))
  } catch {
    return null
  }
}

export async function resultIn(out: string): Promise<Result | null> {
  const result = await jsonIn(out, 'result.json')
  return isResult(result) ? result : null
}

export async function jobIn(out: string | null): Promise<SolvedJob | null> {
  if (out === null) return null
  const job = (await jsonIn(out, 'job.json')) as SolvedJob | null
  return job && Array.isArray(job.fixed) && Array.isArray(job.loads) && typeof job.material?.name === 'string' ? job : null
}

export const studiesOf = (ctx: LimiteCtx, project: ProjectRef): ItemInfo[] =>
  ctx.host.items.list(project).filter((item) => item.toolkit === ctx.host.toolkit.id && item.kind === 'study')

/** A study's newest record, and its newest good one; either may be none. */
export function buildsOf(ctx: LimiteCtx, project: ProjectRef, study: string): { newest?: BuildRecord; good?: BuildRecord } {
  const records = ctx.host.builds.latest(project, study, ALL_RECORDS)
  return { newest: records[0], good: records.find((record) => record.status === 'ok') }
}

/** The part's newest good build, when it is not the one that was solved; null when it is, or the part has none. */
export function movedTo(ctx: LimiteCtx, project: ProjectRef, { part }: Solved): number | null {
  const now = ctx.torno.latest(project, part.item)?.build
  return now === undefined || now === part.build ? null : now
}
