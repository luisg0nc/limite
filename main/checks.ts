// The strength requirements of the brief that limite checks, each of a study: that it holds with its safety factor, that
// its stress stays under a figure and that it bends less than one. Each reads the result of the study's newest good
// build, and answers only while the part that build solved is still the part as it is, and stands as gravity was solved.

import type { CheckBuild, CheckResult, ItemInfo, ProjectRef } from '@molda/sdk'
import { z, type ZodRawShape } from 'zod'
import type { LimiteCtx } from './context'
import type { Result } from './engine'
import { turnedSince, turnedWords } from './gravity'
import { ALL_RECORDS } from './kind'
import { movedTo, resultIn, type Solved, solvedOf } from './solved'
import { factorWords, figure } from './words'

/**
 * Three figures, never rounded down: what is over a limit must not read as equal to it. The 1e-9 keeps a number that
 * is already of three figures where it is.
 */
function atMost(n: number): string {
  if (!(n > 0)) return figure(n)
  const step = 10 ** (Math.floor(Math.log10(n)) - 2)
  return figure(Math.ceil(n / step - 1e-9) * step)
}

type Answer = { passing: boolean; words: string; value?: number }

interface Check<S extends ZodRawShape> {
  id: string
  name: string
  description: string
  input: S
  of(result: Result, solved: Solved, params: z.infer<z.ZodObject<S>>): Answer
}

const unchecked = (why: string): CheckResult => ({ state: 'unchecked', words: `Not checked: ${why}` })

async function answer(ctx: LimiteCtx, item: ItemInfo, project: ProjectRef, build: CheckBuild, of: (result: Result, solved: Solved) => Answer): Promise<CheckResult> {
  const name = `${item.id} #${build.number}`
  const cannot = unchecked(`what ${name} solved cannot be read`)
  const record = ctx.host.builds.latest(project, item.id, ALL_RECORDS).find((one) => one.number === build.number)
  const solved = solvedOf(record)
  const result = await resultIn(build.out)
  if (!solved || !result) return cannot
  const { part } = solved
  const now = movedTo(ctx, project, solved)
  if (now !== null) return unchecked(`${part.item} changed since ${name} solved it (#${part.build}; now #${now})`)
  if (!ctx.torno.latest(project, part.item)) return unchecked(`${part.item} has no good build now, and ${name} solved #${part.build}`)
  if (turnedSince(ctx, project, part.item, solved.down_g)) return unchecked(turnedWords(build.number))
  const { passing, words, value } = of(result, solved)
  return {
    state: passing ? 'passing' : 'failing',
    words: `${passing ? 'Passing' : 'Failing'}: ${words}${result.estimate === null ? '' : ' (estimate)'}`,
    ...(value === undefined ? {} : { value })
  }
}

function register<S extends ZodRawShape>(ctx: LimiteCtx, { id, name, description, input, of }: Check<S>): void {
  ctx.host.brief.registerCheck({
    id,
    kind: 'study',
    name,
    description,
    input,
    run: (item, params, { project, build }) => answer(ctx, item, project, build, (result, solved) => of(result, solved, params))
  })
}

/** `5 MPa at most, under 20 MPa`: the largest of a thing against the most that is allowed of it. */
function against(most: number, allowed: number, unit: string, what = ''): Answer {
  const passing = most <= allowed
  return { passing, words: `${atMost(most)} ${unit}${what} at most, ${passing ? 'under' : 'over'} ${allowed} ${unit}` }
}

export function registerChecks(ctx: LimiteCtx): void {
  register(ctx, {
    id: 'holds',
    name: 'Holds its loads',
    description: "Passes when the study's factor, the limit over the governing stress, is at least the study's safety factor.",
    input: {},
    of: (result, { safety }) => ({ passing: result.factor >= safety, words: `a factor of ${factorWords(result.factor)}, needs ${safety}` })
  })
  register(ctx, {
    id: 'stress-under',
    name: 'Stress under',
    description: "Passes when the study's governing stress, the one nearest its limit, is at most `mpa`, in MPa.",
    input: { mpa: z.number().positive() },
    of: ({ stress, governs }, _solved, { mpa }) => against(stress.max_mpa, mpa, 'MPa', governs === 'von Mises' ? '' : ` of ${governs}`)
  })
  register(ctx, {
    id: 'deflects-less',
    name: 'Bends less than',
    description: "Passes when the study's largest deflection under its loads is at most `mm`, in mm.",
    input: { mm: z.number().positive() },
    of: ({ deflection }, _solved, { mm }) => ({ ...against(deflection.max_mm, mm, 'mm'), value: deflection.max_mm })
  })
}
