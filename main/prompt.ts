// What limite adds to each prompt: the lines of its areas, one contribution for all, since a toolkit has only one. Its
// own say how each study stands, in a line each. The app says for itself which builds ended, which still run and which
// requirements fail, so none of that is said again here.

import type { ItemInfo, ProjectRef } from '@molda/sdk'
import type { LimiteCtx } from './context'
import { turnedSince, turnedWords } from './gravity'
import { studyPart } from './kind'
import { buildsOf, movedTo, solvedOf, studiesOf } from './solved'
import { factorWords } from './words'

const MOST_LINES = 5

async function studyLine(ctx: LimiteCtx, project: ProjectRef, study: ItemInfo): Promise<string> {
  const { newest, good } = buildsOf(ctx, project, study.id)
  const solved = solvedOf(good)
  if (!good || !solved) {
    const part = await studyPart(study)
    const failed = newest?.status === 'failed' ? `, #${newest.number} failed` : ''
    return `${study.id}${part === null ? '' : ` (${part})`}: not solved yet${failed}`
  }
  const { part, safety, result } = solved
  const name = `${study.id} (${part.item})`
  const now = movedTo(ctx, project, solved)
  if (now !== null) {
    // The study's build may be waiting for another study's, and until it starts nothing else has its checks run again.
    ctx.host.brief.checkAgain(project, study.id)
    return `${name}: not solved since ${part.item} #${now}`
  }
  if (turnedSince(ctx, project, part.item, solved.down_g)) return `${name}: ${turnedWords(good.number)} with limite_rebuild`
  const holds = result.factor >= safety ? 'holds' : 'does not hold'
  const failed = newest === good ? '' : `; #${newest!.number} failed`
  return `${name}: ${holds}, factor ${factorWords(result.factor)}, needs ${safety} (#${good.number}${result.estimate === null ? '' : ', estimate'})${failed}`
}

async function studyLines(ctx: LimiteCtx, project: ProjectRef): Promise<string[]> {
  const studies = studiesOf(ctx, project)
  // With more than fit, the last line counts the rest.
  const shown = studies.length > MOST_LINES ? studies.slice(0, MOST_LINES - 1) : studies
  const lines = await Promise.all(shown.map((study) => studyLine(ctx, project, study)))
  const left = studies.length - shown.length
  return left === 0 ? lines : [...lines, `And ${left} more studies: limite_studies lists them.`]
}

/** The areas' lines in the order they were added. An area that fails loses its own lines alone. */
async function limitePrompt(ctx: LimiteCtx, project: ProjectRef): Promise<string> {
  const answers = await Promise.allSettled(ctx.lines.map(async (area) => area(project)))
  return answers
    .flatMap((answer) => {
      if (answer.status === 'fulfilled') return answer.value.filter(Boolean)
      ctx.host.log(`lines for the prompt: ${answer.reason instanceof Error ? answer.reason.message : String(answer.reason)}`)
      return []
    })
    .join('\n')
}

export function registerPrompt(ctx: LimiteCtx): void {
  ctx.lines.push((project) => studyLines(ctx, project))
  ctx.host.session.contribute({ promptContext: (project) => limitePrompt(ctx, project) })
}
