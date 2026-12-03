// The study, limite's one kind of item: `study.json` in the item's folder. A study reads the torno part it names and
// stands where that part does. Its build carries the study's faces to the part's build, settles how it is made and what
// of, asks torno for the faces and a STEP of the body, and has the engine mesh and solve it. It is a long build, and
// every way it can fail is a failed build in words. It writes in the build's folder and in limite's storage, and never
// in the study's folder.

import { createHash } from 'node:crypto'
import { open, readFile, stat, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { type BuildAnswer, type BuildContext, type BuildProblem, type Description, type ItemInfo, type KindDef, type Legend, ORIGIN, type ProjectRef, type Ref, type Vec3 } from '@molda/sdk'
import { z } from 'zod'
import type { LimiteCtx } from './context'
import { studyDiff } from './diff'
import { EngineFailed, type MaterialsFile, type Result } from './engine'
import { facesFor, TORNO_MS } from './faces'
import { downOf, turnWatch } from './gravity'
import { makingFor } from './making'
import { type JobMaterial, materialFor } from './materials'
import { type Carried, carried } from './refs'
import { noOfBuild, partNamed, readStudy, SAFETY, STUDY_FILE, STUDY_MAX_BYTES, type Study } from './study'
import { factorWords, figure } from './words'

/** The most elements a study's mesh may have. */
const MOST_ELEMENTS = 200_000
/** What the engine has for a solve, within limite's own wait for it (`RUN_MS`). */
const RUN_S = 540
const MOST_THREADS = 8
/** The most of a record's `data`, as the app holds it. */
const DATA_BYTES = 64 * 1024
/** The most characters of a legend's note. */
const NOTE_CHARS = 80
/** More records than the app keeps of an item, so that all of them are asked for. */
export const ALL_RECORDS = 1000

/** A build that cannot go on: one problem or more, the first of which is the verdict. */
const failed = (code: string, words: string, more: BuildProblem[] = []): BuildAnswer => ({
  ok: false,
  verdict: words,
  problems: [{ code, severity: 'error', message: words }, ...more]
})

const cancelled = (): BuildAnswer => ({ ok: false, verdict: 'The build was cancelled.' })

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The text of the item's study.json, at most a byte more than is read of one; null for no such file. */
async function studyText(item: ItemInfo): Promise<string | null> {
  const path = join(item.dir, STUDY_FILE)
  try {
    // A pipe by that name would never end.
    if (!(await stat(path)).isFile()) return null
    const handle = await open(path, 'r')
    try {
      const buffer = Buffer.alloc(STUDY_MAX_BYTES + 1)
      let length = 0
      for (;;) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null)
        length += bytesRead
        if (bytesRead === 0 || length === buffer.length) return buffer.toString('utf8', 0, length)
      }
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** The part the item's study.json names, whatever else is wrong with it; null when it names none. */
export const studyPart = async (item: ItemInfo): Promise<string | null> => partNamed(await studyText(item))

// ---- The words. ----

export const point = (at: Vec3): string => `(${at.map((n) => Number(n.toFixed(1)) + 0).join(', ')})`

function verdictOf(result: Result, study: Study, material: JobMaterial, from: 'table' | 'person'): string {
  const { factor, governs, stress, deflection, limit, estimate } = result
  const holds = factor >= study.safety
  const lead = holds
    ? `Holds with a factor of ${factorWords(factor)} (needs ${study.safety})`
    : `Does not hold: a factor of ${factorWords(factor)}, needs ${study.safety}`
  const even = governs === 'von Mises'
  const most = `${figure(stress.max_mpa)} MPa${even ? '' : ` of ${governs}`} at most, at ${point(stress.at)} mm`
  const held = `of ${figure(limit.mpa)} MPa (${even ? limit.is : governs} of ${material.name})${from === 'person' ? ' (numbers from the person)' : ''}`
  const words = `${lead}: ${most}, ${held}; bends ${figure(deflection.max_mm)} mm at most.`
  return estimate === null ? words : `${words} Estimate: ${estimate.replace(/\.$/, '')}.`
}

/** Why it is an estimate, in what a legend's note takes: as many of its clauses as fit. */
function noteOf(estimate: string): string {
  const clauses = `Estimate: ${estimate}`.split(';')
  let note = clauses.shift()!
  while (clauses.length > 0 && `${note};${clauses[0]}`.length <= NOTE_CHARS) note = `${note};${clauses.shift()!}`
  return note.length <= NOTE_CHARS ? note : `${note.slice(0, NOTE_CHARS - 1)}…`
}

/**
 * The colours are von Mises, so `allowed` is the von Mises limit over the safety factor: what the result is held to when
 * von Mises governs, and else the material's own. A layer limit that governs is held to another stress than the colours
 * are of, so it has a mark of its own, at the limit, under its name.
 */
function legendOf(result: Result, safety: number, material: JobMaterial): Legend {
  const max = result.mises_max_mpa
  const layer = result.governs === 'von Mises' ? null : result.governs
  const marks = [
    { value: (layer ? material.limit_mpa : result.limit.mpa) / safety, label: 'allowed' },
    ...(layer ? [{ value: result.limit.mpa, label: layer }] : [])
  ].filter(({ value }) => value >= 0 && value <= max)
  return {
    label: 'Stress, von Mises',
    unit: 'MPa',
    min: 0,
    max,
    ramp: result.ramp,
    ...(marks.length > 0 ? { marks } : {}),
    ...(result.estimate === null ? {} : { note: noteOf(result.estimate) })
  }
}

// ---- A lost face. ----

/**
 * Why the build cannot go on when a face has no like on the part's build. study.json's faces are all of one build, its
 * `of_build`, so whoever names one again is told where the others are now.
 */
function lostFaces(study: Study, item: ItemInfo, { faces, were, from, gone }: Carried, to: number): BuildAnswer | null {
  if (gone !== null) {
    return failed(
      'face',
      `${study.part} #${gone} is no longer kept, or was never a good build, so limite cannot find its faces in #${to}: name the faces again in ${item.id}'s ${STUDY_FILE}, with of_build ${to}.`
    )
  }
  /** A face as study.json has it, with the build it is of; with no of_build, as it was last found. */
  const named = (ref: Ref): string => (study.of_build === undefined ? `${were[ref]!} of #${from[ref]!}` : `${ref} of #${study.of_build}`)
  const lost = [...study.fixed.map((set) => ({ what: `fixed set ${set.name}`, refs: set.faces })), ...study.loads.map((load) => ({ what: `load ${load.name}`, refs: 'faces' in load ? load.faces : [] }))]
    .flatMap(({ what, refs }) => refs.filter((ref) => faces[ref] === null).map((ref) => `The ${what} was on ${named(ref)}, which has no like in #${to}: name its face again.`))
  const [first, ...rest] = lost
  if (first === undefined) return null
  const moved = Object.entries(faces).flatMap(([ref, now]) => (now === null || now === ref ? [] : [`${named(ref)} is ${now}`]))
  return failed('face', first, [
    ...rest.map((message): BuildProblem => ({ code: 'face', severity: 'error', message })),
    ...(moved.length === 0 ? [] : [{ code: 'face', severity: 'info', message: `In #${to}, ${moved.join(', ')}. All the faces in ${STUDY_FILE} must be of one build, its of_build.` } as BuildProblem])
  ])
}

// ---- The build. ----

/**
 * What a build keeps in its record: what the app takes of it, even for a study of the most faces there can be. `safety`
 * is the study's as it was solved, which what reads the record holds the factor to.
 */
function dataOf(result: Result, part: { item: string; build: number }, safety: number, faces: Record<Ref, Ref>, downG: Vec3 | undefined): object {
  const fits = (data: object): boolean => Buffer.byteLength(JSON.stringify(data)) <= DATA_BYTES
  const weighed = downG ? { down_g: downG } : {}
  const whole = { result, part, safety, faces, ...weighed }
  if (fits(whole)) return whole
  // The surfaces the faces matched are in result.json. Of the refs, those that are no longer as the study has them.
  const slim = { result: { ...result, faces: {} }, part, safety, faces, ...weighed }
  if (fits(slim)) return slim
  const moved = { ...slim, faces: Object.fromEntries(Object.entries(faces).filter(([ref, now]) => ref !== now)) }
  return fits(moved) ? moved : { ...slim, faces: {} }
}

async function build(ctx: LimiteCtx, item: ItemInfo, context: BuildContext): Promise<BuildAnswer> {
  const { project, signal, out, sources, skipped, reads, progress } = context
  /** The code of whatever fails now. */
  let step = 'study'
  const stop = (): void => signal.throwIfAborted()
  const waited = (): AbortSignal => AbortSignal.any([signal, AbortSignal.timeout(TORNO_MS)])
  try {
    stop()
    // The app runs the study's checks again only after a good build of the study. The part may have a new build by now,
    // and this one may fail or run for minutes: they are asked again at its start, so that none goes on saying what it
    // said of the part as it was.
    ctx.host.brief.checkAgain(project, item.id)
    progress('Reading the study')
    // What the app did not read for this build is not solved: the history would not hold it.
    const sha = sources[STUDY_FILE]
    const why = skipped.find((one) => !one.shared && one.path === STUDY_FILE)?.why
    if (sha === undefined && why !== undefined) return failed('study', `${STUDY_FILE} is not a source of this build: ${why}`)
    const { study, problems } = readStudy(sha === undefined ? null : await studyText(item))
    if (!study) {
      const first = problems.find((one) => one.severity === 'error')!
      return { ok: false, verdict: first.message, problems }
    }

    step = 'part'
    const part = ctx.host.items.get(project, study.part)
    if (!part || part.toolkit !== 'torno' || part.kind !== 'part') return failed(step, `${item.id} studies ${study.part}, which is not a torno part`)
    const to = reads[study.part]
    if (!to) return failed(step, `${item.id} was handed no build of ${study.part}: build it again.`)

    step = 'face'
    stop()
    progress(`Finding the faces on ${study.part} #${to.number}`)
    const where = await carried(ctx, project, study, item, to, { signal: waited() })
    const lost = lostFaces(study, item, where, to.number)
    if (lost) return lost
    const faces = where.faces as Record<Ref, Ref>

    step = 'making'
    stop()
    progress(`Reading how ${study.part} is made`)
    const how = await makingFor(ctx.torno, project, study.part, to.number, study)
    if ('failed' in how) return failed(step, how.failed)

    step = 'material'
    // A study with numbers of its own needs no table, unless the part is printed: only the table has layer numbers.
    const own = study.material && how.making.process !== 'print'
    const table: MaterialsFile = own ? { format: 1, materials: [] } : await ctx.engine.materials(waited())
    const found = materialFor(table, how.making, study, item.id)
    if ('failed' in found) return failed(step, found.failed)

    step = 'face'
    stop()
    progress('Reading the faces')
    const weighs = study.loads.some((load) => 'gravity' in load)
    // As the part stands now. Turning it later does not solve the study again: the study then says it was turned.
    const stands = weighs ? ctx.host.items.frame(project, study.part) : null
    const downG = weighs ? downOf(stands ?? ORIGIN) : undefined
    const unplaced: BuildProblem[] =
      weighs && !stands ? [{ code: 'gravity', severity: 'warning', message: `${study.part} is not placed in the project, so gravity pulls along its own -z.` }] : []
    const told = await facesFor(ctx.torno, project, to.number, study, faces, out, signal, downG)
    if ('failed' in told) return failed(step, told.failed)

    step = 'step'
    stop()
    progress(`Making the STEP of ${study.part}`)
    const { file } = await ctx.torno.step(project, study.part, { build: to.number, parts: [study.body], signal: waited() })

    step = 'engine'
    stop()
    const job = join(out, 'job.json')
    const onBuild = (refs: Ref[]): Ref[] => [...new Set(refs.map((ref) => faces[ref]!))]
    await writeFile(
      job,
      `${JSON.stringify({
        protocol: 1,
        step: file,
        faces: told.faces,
        fixed: study.fixed.map(({ name, faces: refs }) => ({ name, faces: onBuild(refs) })),
        loads: study.loads.map((load) => ('faces' in load ? { ...load, faces: onBuild(load.faces) } : load)),
        ...(downG ? { down_g: downG } : {}),
        material: found.material,
        mesh: { size_mm: study.mesh_mm, most_elements: MOST_ELEMENTS },
        threads: Math.min(MOST_THREADS, Math.max(1, Math.floor(availableParallelism() / 2))),
        run_s: RUN_S
      })}\n`
    )
    const solved: Result = await ctx.engine.solve(job, out, ({ line, fraction }) => progress(line, fraction), signal)
    stop()
    // A legend from 0 to 0 says nothing, and the app takes none.
    if (!(solved.mises_max_mpa > 0)) return failed('solve',`There is no stress to show: the loads balance each other or are zero. Check the loads in ${STUDY_FILE}.`)
    return await answerOf(solved, { study, ...found, out, to: to.number, first: where.first, faces, downG, problems: [...problems, ...how.problems, ...unplaced] })
  } catch (e) {
    if (signal.aborted) return cancelled()
    return failed(e instanceof EngineFailed ? e.code : step, said(e))
  }
}

interface Done {
  study: Study
  material: JobMaterial
  from: 'table' | 'person'
  out: string
  to: number
  /** The build the faces as study.json has them are of. */
  first: number
  faces: Record<Ref, Ref>
  /** The way gravity was solved along, in the part's frame; none where nothing weighed. */
  downG: Vec3 | undefined
  problems: BuildProblem[]
}

async function answerOf(result: Result, { study, material, from, out, to, first, faces, downG, problems }: Done): Promise<BuildAnswer> {
  const files = { glb: join(out, 'study.glb'), refs: join(out, 'study.refs.json') }
  const legend = legendOf(result, study.safety, material)
  const hash = createHash('sha256').update(await readFile(files.glb)).update(await readFile(files.refs)).update(JSON.stringify(legend))
  return {
    ok: true,
    verdict: verdictOf(result, study, material, from),
    problems: problems.map((one) => (one.message === noOfBuild(study.part) ? { ...one, message: noOfBuild(study.part, first) } : one)),
    scene: { ...files, version: hash.digest('hex').slice(0, 16), covers: true, legend },
    data: dataOf(result, { item: study.part, build: to }, study.safety, faces, downG)
  }
}

// ---- The kind. ----

/** The files of a new study of this part: all there is to fill in is what holds it and what pushes on it. */
function template(part: string, latest: { build: number; parts: string[] } | null): string {
  const build = latest?.build
  const of = build === undefined ? 'set of_build to the build of the part the faces are read from' : `of_build is the build of ${part} the faces are read from: keep it so`
  const note = `Fill in fixed, what holds ${part} still: [{ "name", "faces" }]. Fill in loads, what pushes on it: [{ "name", "force_n": [x, y, z], "faces" }], in N, in the part's frame. Faces are refs such as ${part}/${latest?.parts[0] ?? 'body'}/F1, and ${of}.`
  return `${JSON.stringify({ format: 1, part, ...(build === undefined ? {} : { of_build: build }), fixed: [], loads: [], safety: SAFETY, note }, null, 2)}\n`
}

const WHAT: Record<string, { label: string; as: string }> = { stress: { label: 'Stress', as: '' }, bent: { label: 'Bent', as: ' as it bends' } }

function describeRef(ctx: LimiteCtx, ref: Ref, item: ItemInfo, project: ProjectRef): Description | null {
  const rest = ref.startsWith(`${item.id}/`) ? ref.slice(item.id.length + 1) : ''
  if (!Object.hasOwn(WHAT, rest)) return null
  const good = ctx.host.builds.latest(project, item.id, ALL_RECORDS).find((record) => record.status === 'ok')
  const part = (good?.data as { part?: { item?: unknown; build?: unknown } } | undefined)?.part
  if (!good || !part) return null
  const { label, as } = WHAT[rest]!
  return { label, line: `Stress of ${String(part.item)} #${String(part.build)}${as}, as solved in ${item.id} #${good.number}` }
}

export function studyKind(ctx: LimiteCtx): KindDef {
  const turns = turnWatch(ctx)
  return {
    kind: 'study',
    name: 'Study',
    createInput: { part: z.string().describe('The torno part to study') },
    create: (_item, { project, input }) => {
      const part = String(input.part)
      return { [STUDY_FILE]: template(part, ctx.torno.latest(project, part)) }
    },
    sources: [STUDY_FILE],
    long: true,
    atOnce: 1,
    reads: async (item, { project }) => {
      const part = await studyPart(item)
      if (part === null) return { items: [] }
      turns(project, item.id, part)
      return { items: [part], placedWith: part }
    },
    build: (item, context) => build(ctx, item, context),
    diff: (_item, from, to) => studyDiff(from, to),
    // What a study draws is named the same in every build of it.
    lasting: (rest) => Object.hasOwn(WHAT, rest),
    describe: (ref, item, { project }) => describeRef(ctx, ref, item, project)
  }
}

export function registerKind(ctx: LimiteCtx): void {
  ctx.host.items.registerKind(studyKind(ctx))
}
