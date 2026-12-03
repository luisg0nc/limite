// How the studied body is made: torno's `making` of the build that is solved, with the study's `making` over it. torno's
// making is its to read and to say what is wrong with: limite passes that on.

import type { BuildProblem, ProjectRef } from '@molda/sdk'
import type { Study } from './study'
import type { PartMaking, TornoApi } from './torno'

/** `unread`: torno gave none, since the part has no making.json it could read. */
export type Made = PartMaking & { unread?: true }

const warning = (message: string): BuildProblem => ({ code: 'making', severity: 'warning', message })

export async function makingFor(
  torno: TornoApi,
  project: ProjectRef,
  part: string,
  build: number,
  study: Study
): Promise<{ making: Made; problems: BuildProblem[] } | { failed: string }> {
  let told: Awaited<ReturnType<TornoApi['making']>>
  try {
    told = await torno.making(project, part, { build })
  } catch (e) {
    return { failed: e instanceof Error ? e.message : String(e) }
  }
  if (!told) return { making: { process: 'other', material: null, unread: true }, problems: [] }
  if (!Object.hasOwn(told.parts, study.body)) {
    const drawn = Object.keys(told.parts)
    return { failed: `${part} #${build} draws no part ${study.body}; it draws ${drawn.join(', ') || 'none'}. Name one of them in study.json's "body".` }
  }
  // The fields limite reads, and no other: torno's has more.
  const { process, material, print } = told.parts[study.body]!
  const problems = told.problems.map(warning)
  const making: Made = { process, material, ...(print ? { print } : {}) }
  if (study.making && Object.keys(study.making).length > 0) {
    if (process === 'print') making.print = { down: null, ...print, ...study.making }
    else problems.push(warning(`study.json: making is not used, since ${part} is not printed.`))
  }
  // A print is weakest between its layers, and which way they lie is not to be guessed.
  if (process === 'print' && !making.print?.down) {
    return { failed: `${part}'s making.json does not say which face is on the bed: say it there, or in the study's making.down` }
  }
  // Nor how it is filled: with no word of it the engine would take it as solid, which is stronger than it may print.
  const missing = process === 'print' ? SETTINGS.filter((key) => making.print![key] === undefined) : []
  if (missing.length > 0) {
    const them = missing.length === 1 ? 'it' : 'them'
    return { failed: `${part}'s making.json does not say ${listed(missing)} under "print": settle ${them} there, and with the person if you cannot tell.` }
  }
  return { making, problems }
}

/** What a printed part's making has to say of how it is filled, each of them. */
const SETTINGS = ['walls_mm', 'top_bottom_mm', 'infill'] as const

const listed = (words: readonly string[]): string => (words.length === 1 ? words[0]! : `${words.slice(0, -1).join(', ')} and ${words.at(-1)!}`)
