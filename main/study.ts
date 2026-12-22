// `<study>/study.json`, format 1: the one source of a study. Claude writes it and limite alone reads it. It names the
// torno part, what holds it still and what pushes on it, each by face refs of one build of that part. Reading it is pure:
// whatever is wrong is a problem that names the field. An error means nothing can be solved; a warning does not. It uses
// nothing of Node's, since the Study panel reads what the person stages with it, in the window.

import type { BuildProblem, Ref, Vec3 } from '@molda/sdk'

export const STUDY_FILE = 'study.json'
export const STUDY_MAX_BYTES = 65_536

const bytesOf = (text: string): number => new TextEncoder().encode(text).length
export const SAFETY = 2
/** The mesh's size, mm, of a study that says none. */
export const MESH_MM = 2
/** The most elements a study's mesh may have. */
export const MOST_ELEMENTS = 200_000

const MOST_SETS = 16
const MOST_FACES = 64
const MOST_FORCE_N = 1e7
const MOST_PRESSURE_MPA = 1000
const NAME_CHARS = 40

export const PATTERNS = ['grid', 'lines', 'triangles', 'cubic', 'gyroid', 'honeycomb', 'concentric', 'other'] as const
export type Pattern = (typeof PATTERNS)[number]

export interface Fixed {
  name: string
  faces: Ref[]
}

export type Load =
  | { name: string; force_n: Vec3; faces: Ref[] }
  | { name: string; pressure_mpa: number; faces: Ref[] }
  | { name: string; gravity: true }

/** What the study says of the part's making over torno's, for this study alone. `down` is a unit vector. */
export interface MakingOver {
  down?: Vec3
  walls_mm?: number
  top_bottom_mm?: number
  infill?: { percent: number; pattern: Pattern }
}

/** A material's numbers as the person gave them, and where they are from. MPa, and tonne/mm³ for the density. */
export interface StudyMaterial {
  name: string
  e_mpa: number
  poisson: number
  density: number
  limit_mpa: number
  limit_is: 'yield' | 'tensile'
  source: string
}

export interface Study {
  /** The id of the torno part. */
  part: string
  /** The build of the part the face refs were read from; absent when the file says none. */
  of_build?: number
  /** The one body of the part the study is of: as said, or the one the faces name. */
  body: string
  fixed: Fixed[]
  loads: Load[]
  safety: number
  mesh_mm: number
  making?: MakingOver
  material?: StudyMaterial
  note?: string
}

/** What is said of a study with no `of_build`; `taken` is the build the faces are taken to be of, once one is. */
export const noOfBuild = (part: string, taken?: number): string =>
  `${STUDY_FILE} has no of_build: limite took ${taken === undefined ? `the build of ${part} it first solves` : `${part} #${taken}`} as the build these faces are of.`

// An item's id, as the app has it.
const ITEM_ID = /^[a-z][a-z0-9-]{0,39}$/
const BODY = /^[^\s/]{1,100}$/
// A face is torno's number of it in one build (`F3`) or the name the part's model gave it (`@top`), which every build has.
const FACE = /^([^\s/]+)\/([^\s/]+)\/(?:F\d{1,6}|@[A-Za-z_][A-Za-z0-9_.-]*)$/
const AXES: Record<string, Vec3> = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] }

type Obj = Record<string, unknown>
const isObject = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isLine = (value: unknown, most: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= most && !/[\r\n]/.test(value)
const isVector = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every(isNumber)

function unitOf(value: unknown): Vec3 | null {
  if (typeof value === 'string') return Object.hasOwn(AXES, value) ? [...AXES[value]!] as Vec3 : null
  if (!isVector(value)) return null
  // By the largest first, so that no length is past what a number holds.
  const largest = Math.max(...value.map(Math.abs))
  if (largest === 0) return null
  const scaled = value.map((n) => n / largest)
  const length = Math.hypot(...scaled)
  return scaled.map((n) => n / length + 0) as Vec3
}

function parsed(text: string): { value: unknown } | { why: string } {
  try {
    return { value: JSON.parse(text.replace(/^﻿/, '')) }
  } catch (e) {
    return { why: e instanceof Error ? e.message : String(e) }
  }
}

/** The part a study.json names, whatever else is wrong with it; null for a file that cannot be read or names none. */
export function partNamed(text: string | null): string | null {
  if (text === null || bytesOf(text) > STUDY_MAX_BYTES) return null
  const read = parsed(text)
  const part = 'value' in read && isObject(read.value) ? read.value.part : undefined
  return typeof part === 'string' && ITEM_ID.test(part) ? part : null
}

interface Say {
  error(words: string): void
  warning(words: string): void
}

function unknownKeys(value: Obj, known: readonly string[], at: string, say: Say): void {
  for (const key of Object.keys(value)) if (!known.includes(key)) say.warning(`${at}${key} is not a key limite knows.`)
}

/** What each face read so far says its body is. */
interface Faces {
  part: string | null
  body: string | null
  bodies: Set<string>
}

function readFaces(value: unknown, at: string, faces: Faces, say: Say): Ref[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MOST_FACES) {
    say.error(`${at} must be 1 to ${MOST_FACES} face refs.`)
    return []
  }
  // With no part said right there is nothing to hold a ref to, and that has its own error.
  if (faces.part === null) return []
  const read: Ref[] = []
  for (const ref of value) {
    const found = typeof ref === 'string' ? FACE.exec(ref) : null
    if (!found || found[1] !== faces.part) {
      say.error(`${at}: ${JSON.stringify(ref)} is no face of ${faces.part}, such as "${faces.part}/${faces.body ?? 'body'}/F1" or "${faces.part}/${faces.body ?? 'body'}/@top".`)
      continue
    }
    if (faces.body !== null && found[2] !== faces.body) say.error(`${at}: ${ref as string} is not of ${faces.body}, the study's body.`)
    faces.bodies.add(found[2]!)
    read.push(ref as Ref)
  }
  return read
}

function readName(value: unknown, at: string, names: Set<string>, say: Say): string {
  if (!isLine(value, NAME_CHARS)) {
    say.error(`${at} must be 1 to ${NAME_CHARS} characters on one line.`)
    return ''
  }
  if (names.has(value)) say.error(`${at}: each fixed set and load has a name of its own, and "${value}" is taken.`)
  names.add(value)
  return value
}

/** The entries of `fixed` or `loads`, each an object. */
function readList(value: unknown, field: string, what: string, say: Say): Obj[] {
  if (value !== undefined && !Array.isArray(value)) {
    say.error(`${field} must be a list.`)
    return []
  }
  const list = (value ?? []) as unknown[]
  if (list.length === 0) say.error(`${field}: a study needs at least one ${what}.`)
  if (list.length > MOST_SETS) {
    say.error(`${field}: a study takes at most ${MOST_SETS}.`)
    return []
  }
  return list.map((one, i) => {
    if (isObject(one)) return one
    say.error(`${field}[${i}] must be an object.`)
    return {}
  })
}

const KINDS = ['force_n', 'pressure_mpa', 'gravity'] as const

function readLoad(value: Obj, at: string, names: Set<string>, faces: Faces, say: Say): Load | null {
  unknownKeys(value, ['name', 'faces', ...KINDS], `${at}.`, say)
  const name = readName(value.name, `${at}.name`, names, say)
  const given = KINDS.filter((key) => value[key] !== undefined)
  if (given.length !== 1) {
    say.error(`${at} must have exactly one of force_n, pressure_mpa and gravity.`)
    return null
  }
  if (given[0] === 'gravity') {
    if (value.gravity !== true) say.error(`${at}.gravity must be true.`)
    if (value.faces !== undefined) say.warning(`${at}.faces is not used: gravity pulls on the whole part.`)
    return { name, gravity: true }
  }
  const read = readFaces(value.faces, `${at}.faces`, faces, say)
  if (given[0] === 'pressure_mpa') {
    const pressure = value.pressure_mpa
    if (!isNumber(pressure) || pressure === 0 || Math.abs(pressure) > MOST_PRESSURE_MPA) {
      say.error(`${at}.pressure_mpa must be a number other than 0, at most ${MOST_PRESSURE_MPA} MPa.`)
      return null
    }
    return { name, pressure_mpa: pressure, faces: read }
  }
  const force = value.force_n
  if (!isVector(force)) {
    say.error(`${at}.force_n must be three finite numbers, in N.`)
    return null
  }
  if (Math.hypot(...force) > MOST_FORCE_N) say.error(`${at}.force_n must be at most 10 000 000 N long.`)
  return { name, force_n: [...force] as Vec3, faces: read }
}

function readMakingOver(value: unknown, say: Say): MakingOver | undefined {
  if (!isObject(value)) return void say.error('making must be an object.')
  unknownKeys(value, ['down', 'infill', 'walls_mm', 'top_bottom_mm'], 'making.', say)
  const over: MakingOver = {}
  if (value.down !== undefined) {
    const down = unitOf(value.down)
    if (down) over.down = down
    else say.error('making.down must be +x, -x, +y, -y, +z or -z, or three numbers not all zero.')
  }
  const ranges = { walls_mm: [0.1, 20], top_bottom_mm: [0, 20] } as const
  for (const key of ['walls_mm', 'top_bottom_mm'] as const) {
    const given = value[key]
    if (given === undefined) continue
    const [least, most] = ranges[key]
    if (isNumber(given) && given >= least && given <= most) over[key] = given
    else say.error(`making.${key} must be a number from ${least} to ${most}.`)
  }
  const { infill } = value
  if (infill !== undefined) {
    if (!isObject(infill)) say.error('making.infill must be an object with percent and pattern.')
    else {
      unknownKeys(infill, ['percent', 'pattern'], 'making.infill.', say)
      const { percent } = infill
      const pattern = PATTERNS.find((one) => one === infill.pattern)
      const whole = isNumber(percent) && percent >= 0 && percent <= 100
      if (!whole) say.error('making.infill.percent must be a number from 0 to 100.')
      if (!pattern) say.error(`making.infill.pattern must be one of ${PATTERNS.join(', ')}.`)
      if (whole && pattern) over.infill = { percent, pattern }
    }
  }
  return over
}

function readMaterial(value: unknown, say: Say): StudyMaterial | undefined {
  if (!isObject(value)) return void say.error('material must be an object with its numbers and their source.')
  unknownKeys(value, ['name', 'e_mpa', 'poisson', 'density', 'limit_mpa', 'limit_is', 'source'], 'material.', say)
  const { name, poisson, limit_is, source } = value
  let whole = true
  const wrong = (words: string): void => {
    whole = false
    say.error(words)
  }
  if (!isLine(name, 60)) wrong('material.name must be 1 to 60 characters on one line.')
  for (const key of ['e_mpa', 'density', 'limit_mpa'] as const) {
    const given = value[key]
    if (!isNumber(given) || given <= 0) wrong(`material.${key} must be a number over 0.`)
  }
  if (!isNumber(poisson) || poisson <= -1 || poisson >= 0.5) wrong('material.poisson must be a number over -1 and under 0.5.')
  if (limit_is !== 'yield' && limit_is !== 'tensile') wrong('material.limit_is must be "yield" or "tensile".')
  if (typeof source !== 'string' || source.trim() === '') wrong('material.source must say where the numbers come from.')
  if (!whole) return undefined
  const { e_mpa, density, limit_mpa } = value as unknown as StudyMaterial
  return { name, e_mpa, poisson, density, limit_mpa, limit_is, source } as StudyMaterial
}

const KEYS = ['format', 'part', 'of_build', 'body', 'fixed', 'loads', 'safety', 'mesh_mm', 'making', 'material', 'note']

/** What a study.json says, and what is wrong with it. `text` is the file's, or null when there is none. */
export function readStudy(text: string | null): { study: Study | null; problems: BuildProblem[] } {
  const problems: BuildProblem[] = []
  let failed = false
  const say: Say = {
    error: (words) => {
      failed = true
      problems.push({ code: 'study', severity: 'error', message: `${STUDY_FILE}: ${words}` })
    },
    warning: (words) => void problems.push({ code: 'study', severity: 'warning', message: `${STUDY_FILE}: ${words}` })
  }
  const none = (message: string): { study: null; problems: BuildProblem[] } => ({ study: null, problems: [{ code: 'study', severity: 'error', message }] })

  if (text === null) return none(`${STUDY_FILE} is missing.`)
  if (bytesOf(text) > STUDY_MAX_BYTES) return none(`${STUDY_FILE} is over ${STUDY_MAX_BYTES / 1024} KiB, so it is not read.`)
  const read = parsed(text)
  if ('why' in read) return none(`${STUDY_FILE} is not JSON: ${read.why}`)
  const file = read.value
  if (!isObject(file)) return none(`${STUDY_FILE} must be a JSON object.`)
  // One of another format is not to be read by this one's rules.
  if (file.format !== 1) return none(`${STUDY_FILE}: format must be 1.`)
  unknownKeys(file, KEYS, '', say)

  const part = typeof file.part === 'string' && ITEM_ID.test(file.part) ? file.part : null
  if (part === null) say.error('part must be the id of an item, the torno part to study.')

  const { of_build } = file
  if (of_build !== undefined && !(Number.isSafeInteger(of_build) && (of_build as number) >= 1)) say.error('of_build must be a whole number of at least 1.')

  let body: string | null = null
  if (file.body !== undefined) {
    if (typeof file.body === 'string' && BODY.test(file.body)) body = file.body
    else say.error('body must be the name of a part of the torno item, such as "body".')
  }

  const names = new Set<string>()
  const faces: Faces = { part, body, bodies: new Set() }
  const fixed = readList(file.fixed, 'fixed', 'fixed set', say).map((one, i) => {
    unknownKeys(one, ['name', 'faces'], `fixed[${i}].`, say)
    return { name: readName(one.name, `fixed[${i}].name`, names, say), faces: readFaces(one.faces, `fixed[${i}].faces`, faces, say) }
  })
  const loads = readList(file.loads, 'loads', 'load', say).map((one, i) => readLoad(one, `loads[${i}]`, names, faces, say))
  if (body === null && file.body === undefined) {
    const bodies = [...faces.bodies]
    if (bodies.length > 1) say.error(`faces are of ${bodies.join(' and ')}: one study is of one body.`)
    body = bodies[0] ?? null
  }

  let safety = SAFETY
  if (file.safety === undefined) say.warning(`no safety: ${SAFETY} is used.`)
  else if (isNumber(file.safety) && file.safety >= 1 && file.safety <= 10) safety = file.safety
  else say.error('safety must be a number from 1 to 10.')

  let mesh_mm = MESH_MM
  if (file.mesh_mm !== undefined) {
    if (isNumber(file.mesh_mm) && file.mesh_mm >= 0.2 && file.mesh_mm <= 50) mesh_mm = file.mesh_mm
    else say.error('mesh_mm must be a number from 0.2 to 50.')
  }

  const making = file.making === undefined ? undefined : readMakingOver(file.making, say)
  const material = file.material === undefined ? undefined : readMaterial(file.material, say)
  const { note } = file
  if (note !== undefined && typeof note !== 'string') say.warning('note should be text.')
  if (of_build === undefined && part !== null) problems.push({ code: 'study', severity: 'warning', message: noOfBuild(part) })

  // A study with no face has no body, and has said why it cannot be solved.
  if (failed || part === null) return { study: null, problems }
  return {
    study: {
      part,
      ...(of_build === undefined ? {} : { of_build: of_build as number }),
      // Gravity alone names no face, but a study is never without a fixed set, which does.
      body: body!,
      fixed,
      loads: loads as Load[],
      safety,
      mesh_mm,
      ...(making ? { making } : {}),
      ...(material ? { material } : {}),
      ...(typeof note === 'string' ? { note } : {})
    },
    problems
  }
}
