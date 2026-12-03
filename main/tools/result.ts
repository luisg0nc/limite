// `limite_result`: what a study's newest good build found, in lines: whether it is of the part as it is, the numbers,
// what it was solved with, and the faces that held the part and pushed on it, as they are numbered in the build solved.

import type { ProjectRef, ToolDef, ToolReply } from '@molda/sdk'
import { z } from 'zod'
import type { LimiteCtx } from '../context'
import { turnedSince, turnedWords } from '../gravity'
import { point } from '../kind'
import { buildsOf, jobIn, movedTo, type SolvedJob, solvedOf, studiesOf } from '../solved'
import type { Load } from '../study'
import { factorWords, figure, sentence, wayWords } from '../words'

const input = { study: z.string().max(40).describe('The id of the study.') }

const refused = (text: string): ToolReply => ({ refused: true, text })

function loadWords(load: Load): string {
  if ('gravity' in load) return `Load ${load.name}: gravity`
  const what = 'force_n' in load ? `force [${load.force_n.join(', ')}] N` : `pressure ${load.pressure_mpa} MPa`
  return `Load ${load.name}: ${what} on ${load.faces.join(', ')}`
}

const materialWords = ({ name, down }: SolvedJob['material']): string =>
  down ? `${name}, printed with ${wayWords(down)} on the bed` : `${name}, solved as an even material`

async function result(ctx: LimiteCtx, project: ProjectRef, id: string): Promise<ToolReply> {
  const studies = studiesOf(ctx, project).map((one) => one.id)
  if (!studies.includes(id)) return refused(`${id} is not a study. Studies: ${studies.join(', ') || 'none'}.`)
  const { newest, good } = buildsOf(ctx, project, id)
  if (!newest) return refused(`${id} has not been solved yet: it has no build.`)
  if (!good) return refused(`${id} has no good build. #${newest.number} failed: ${newest.verdict}`)
  const solved = solvedOf(good)
  if (!solved) return refused(`What ${id} #${good.number} solved cannot be read.`)

  const { part, safety, result } = solved
  const { stress, deflection, limit, factor, governs, estimate, mesh, mises_max_mpa } = result
  const now = movedTo(ctx, project, solved)
  const job = await jobIn(ctx.host.builds.out(project, id, good.number))
  const of = `${id} #${good.number} solved ${part.item} #${part.build}`
  const lines = [
    ...(newest === good ? [] : [`${id} #${newest.number} failed: ${newest.verdict}`]),
    now === null ? `${of}, which is its newest good build.` : `${of}. ${part.item} is now #${now}, so this is not the result of the part as it is.`,
    ...(now === null && turnedSince(ctx, project, part.item, solved.down_g) ? [`${sentence(turnedWords(good.number))} with limite_rebuild.`] : []),
    // The record of the newest good build says all of it already when it is the newest one.
    ...(newest === good ? [good.verdict] : []),
    `Factor ${factorWords(factor)}, needs ${safety}: ${factor >= safety ? 'holds' : 'does not hold'}.`,
    `Governs: ${governs}, ${figure(stress.max_mpa)} MPa at most, at ${point(stress.at)} mm, limit ${figure(limit.mpa)} MPa (${limit.is}).`,
    ...(governs === 'von Mises' ? [] : [`Largest von Mises: ${figure(mises_max_mpa)} MPa.`]),
    `Bends ${figure(deflection.max_mm)} mm at most, at ${point(deflection.at)} mm.`,
    ...(job
      ? [
          `Material: ${materialWords(job.material)}. Mesh: ${mesh.elements} elements of ${mesh.size_mm} mm.`,
          `Faces as numbered in ${part.item} #${part.build}:`,
          ...job.fixed.map((set) => `Fixed ${set.name}: ${set.faces.join(', ')}`),
          ...job.loads.map(loadWords)
        ]
      : [`Mesh: ${mesh.elements} elements of ${mesh.size_mm} mm.`, "The faces it solved are not told: the build's folder is no longer kept."]),
    ...(estimate === null ? [] : [`Estimate: ${estimate.replace(/\.$/, '')}.`])
  ]
  return { text: lines.join('\n') }
}

export function resultTool(ctx: LimiteCtx): ToolDef<typeof input> {
  return {
    name: 'result',
    description:
      "What a study's newest good build found: whether it is of the part as it is now, the factor against the study's safety, the stress that governs and where, the deflection, the material and mesh, the faces that held and loaded the part, and for a printed part why it is an estimate.",
    input,
    run: ({ study }, { project }) => result(ctx, project, study)
  }
}
