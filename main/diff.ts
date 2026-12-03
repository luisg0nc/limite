// What changed between two solves of a study, as the app's Compare and the agent's `compare` say it: a line for each of
// the factor, what governs, the largest stress and deflection, the material, the face on the bed, how a print is filled
// and the part's build that differs, and both results in `data` for the study's views. What was found is the build's record's; what it was
// solved with is the `job.json` in its folder.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BuildRecord, Vec3 } from '@molda/sdk'
import type { Result } from './engine'
import type { JobMaterial } from './materials'
import { factorWords, figure, wayWords } from './words'

/** One of the two solves, as the study's views are handed it in Compare (`ViewContext.compare.data`). */
export interface Solved {
  result: Result
  part: { item: string; build: number }
  /** The material's name. */
  material: string
  /** The way to the bed in the part's frame; null for a part that was not solved as printed. */
  down: Vec3 | null
}

/** What `diff` answers in `data`. */
export interface StudyChanges {
  from: Solved
  to: Solved
}

interface Side {
  record: BuildRecord
  out: string
}

interface Read {
  solved: Solved
  with: JobMaterial
  number: number
}

async function read({ record, out }: Side): Promise<Read> {
  const { number, status, data } = record
  if (status !== 'ok') throw new Error(`#${number} failed, so it has no result to compare`)
  const { result, part } = (data ?? {}) as Partial<Solved>
  if (!result?.stress || !result.deflection || !part?.item) throw new Error(`what #${number} found cannot be read`)
  let material: JobMaterial | undefined
  try {
    material = (JSON.parse(await readFile(join(out, 'job.json'), 'utf8')) as { material?: JobMaterial }).material
  } catch {
    // Said below.
  }
  if (!material?.name) throw new Error(`what #${number} was solved with cannot be read`)
  const down = material.kind === 'layered' ? material.down : null
  return { solved: { result, part: { item: part.item, build: part.build }, material: material.name, down }, with: material, number }
}

type Layered = Extract<JobMaterial, { kind: 'layered' }>

const filledWords = (print: Layered['print'] | undefined): string =>
  print ? `walls ${print.walls_mm} mm, top and bottom ${print.top_bottom_mm} mm, ${print.infill.percent}% ${print.infill.pattern}` : 'solid'

/** A material's numbers, which two of one name need not share. */
const numbersOf = (one: JobMaterial): string => JSON.stringify([one.e_mpa, one.poisson, one.density, one.limit_mpa, one.limit_is])

export async function studyDiff(from: Side, to: Side): Promise<{ lines: string[]; data: StudyChanges }> {
  const [a, b] = await Promise.all([read(from), read(to)])
  const lines: string[] = []
  /** A line for what is not said the same of the two. */
  const differs = (what: string, say: (one: Read) => string): void => {
    const [was, is] = [say(a), say(b)]
    if (was !== is) lines.push(`${what}: ${was} in #${a.number}, ${is} in #${b.number}.`)
  }
  differs('Factor', ({ solved }) => factorWords(solved.result.factor))
  differs('Governs', ({ solved }) => solved.result.governs)
  differs('Largest stress', ({ solved }) => `${figure(solved.result.stress.max_mpa)} MPa`)
  differs('Bends at most', ({ solved }) => `${figure(solved.result.deflection.max_mm)} mm`)
  differs('Material', ({ solved }) => solved.material)
  if (a.solved.material === b.solved.material && numbersOf(a.with) !== numbersOf(b.with)) {
    lines.push(`Material: ${b.solved.material} has other numbers in #${b.number} than in #${a.number}.`)
  }
  differs('On the bed', ({ solved }) => (solved.down ? wayWords(solved.down) : 'not solved as printed'))
  // Of two prints: of one that was not printed, the line above has said all there is. A build from before the job said
  // how a print is filled was solved solid.
  if (a.with.kind === 'layered' && b.with.kind === 'layered') differs('Filled', ({ with: job }) => filledWords((job as Layered).print))
  differs('Part', ({ solved }) => `${solved.part.item} #${solved.part.build}`)
  if (lines.length === 0) {
    lines.push(`The factor, what governs, the largest stress and deflection, the material, the face on the bed and the part build are the same in #${a.number} and #${b.number}.`)
  }
  return { lines, data: { from: a.solved, to: b.solved } }
}
