// `limite_studies`: every study in one line each, so that two of one part, such as two ways of printing it, can be set
// side by side.

import type { ItemInfo, ProjectRef, ToolDef } from '@molda/sdk'
import { z } from 'zod'
import type { LimiteCtx } from '../context'
import { turnedSince, turnedWords } from '../gravity'
import { studyPart } from '../kind'
import { buildsOf, jobIn, movedTo, solvedOf, studiesOf } from '../solved'
import { factorWords, figure, sentence, wayWords } from '../words'

const input = { part: z.string().max(40).optional().describe("A torno part's id: only its studies.") }

/** The line of one study, and the part it is of; the part is null when nothing says one. */
async function lineOf(ctx: LimiteCtx, project: ProjectRef, study: ItemInfo): Promise<{ part: string | null; line: string }> {
  const { newest, good } = buildsOf(ctx, project, study.id)
  const solved = solvedOf(good)
  if (!good || !solved) {
    const part = await studyPart(study)
    const failed = newest ? ` #${newest.number} failed: ${newest.verdict}` : ''
    return { part, line: `${study.id}: ${part === null ? '' : `${part}, `}not solved yet.${failed}` }
  }
  const { part, safety, result } = solved
  const { factor, governs, stress, deflection, estimate } = result
  const job = await jobIn(ctx.host.builds.out(project, study.id, good.number))
  const made = job === null ? 'print direction not told' : job.material.down ? `printed with ${wayWords(job.material.down)} on the bed` : 'even material'
  const found = [
    `${part.item} #${part.build}, factor ${factorWords(factor)} (needs ${safety}), ${factor >= safety ? 'holds' : 'does not hold'}`,
    `${governs} governs, ${figure(stress.max_mpa)} MPa at most`,
    `bends ${figure(deflection.max_mm)} mm`,
    made,
    ...(estimate === null ? [] : ['estimate'])
  ].join('; ')
  const now = movedTo(ctx, project, solved)
  const turned = turnedSince(ctx, project, part.item, solved.down_g) ? ` ${sentence(turnedWords(good.number))} with limite_rebuild.` : ''
  const stale = now === null ? turned : ` Not solved since ${part.item} #${now}.`
  const failed = newest === good ? '' : ` #${newest!.number} failed: ${newest!.verdict}`
  return { part: part.item, line: `${study.id}: ${found} (${study.id} #${good.number}).${stale}${failed}` }
}

export function studiesTool(ctx: LimiteCtx): ToolDef<typeof input> {
  return {
    name: 'studies',
    description:
      'Every study of the project, one line each: its part, the build of the part it solved, its factor against its safety, what governs, the largest stress and deflection and the print direction. Use it to compare studies of one part, such as two print directions.',
    input,
    async run({ part }, { project }) {
      const all = await Promise.all(studiesOf(ctx, project).map((study) => lineOf(ctx, project, study)))
      const lines = all.filter((one) => part === undefined || one.part === part).map((one) => one.line)
      return { text: lines.join('\n') || (part === undefined ? 'No studies yet.' : `No study of ${part}.`) }
    }
  }
}
