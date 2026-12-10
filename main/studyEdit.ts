// What the Study panel lets the person change in a study.json by hand, and how the change is written. The fields are
// the values a person may sensibly change and that need no geometry: each load's size (and a force's way), the safety
// factor, the mesh's size, and the print settings the study already says. What names the part or its faces stays the
// agent's. A change replaces only the bytes of the values asked for, so the file keeps its order, its unknown keys, its
// note and its layout. It is pure, and runs in the window (what the person stages) and in main (what is written) alike.

import type { Vec3 } from '@molda/sdk'
import { MESH_MM, MOST_ELEMENTS, readStudy, SAFETY, STUDY_FILE } from './study'
import { wayWords } from './words'

export type Step = string | number

/** One value of the file to set: where it is, as a path of keys and indexes, and what it becomes. */
export interface Change {
  path: Step[]
  value: number | string | number[]
}

/** One control of the panel. `at` is where the file's own check names it, as `loads[0].force_n`. */
export type Field =
  | { id: string; kind: 'number'; label: string; unit: string; value: number | null; fallback?: number; at: string }
  | { id: string; kind: 'choice'; label: string; options: Array<{ value: string; words: string }>; value: string; at: string }

export interface Group {
  title: string
  fields: Field[]
  /** What the panel says of the group and offers no control for. */
  facts: string[]
}

export interface StudyForm {
  /** What the study is of, said and not changed here. */
  facts: string[]
  groups: Group[]
  /** Why the file cannot be changed here; absent when it can. */
  unread?: string
}

/** What the person staged, by field id: the text of each control as they left it. */
export type Staged = Record<string, string>

export interface Staging {
  /** What Apply writes. */
  changes: Change[]
  /** Each change in words, as "bag 196 to 250 N". */
  said: string[]
  /** Why a staged value cannot be written, by field id. */
  problems: Record<string, string>
  /** What the file's check refuses that is said beside no field. */
  other: string[]
  /** The fields whose staged value differs from the file's, in the panel's order. */
  differs: string[]
}

const AXES: Record<string, Vec3> = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] }
const AXIS_NAMES = Object.keys(AXES)
const PATTERNS = ['grid', 'lines', 'triangles', 'cubic', 'gyroid', 'honeycomb', 'concentric', 'other']
/** Where a key the panel adds stands among the others, as limite writes a study. */
const KEY_ORDER = ['format', 'part', 'of_build', 'body', 'fixed', 'loads', 'safety', 'mesh_mm', 'making', 'material', 'note']
/** The keys the panel may add to a file that does not say them, each with the default the file then has. */
const ADDABLE = new Set(['safety', 'mesh_mm'])

type Obj = Record<string, unknown>
const isObject = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isVector = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every(isNumber)
const precise = (n: number): number => Number(n.toPrecision(12)) + 0

/** The axis a vector lies along, by name; null for none. */
function axisOf(value: unknown): string | null {
  if (typeof value === 'string') return AXIS_NAMES.includes(value) ? value : null
  if (!isVector(value)) return null
  const along = value.findIndex((n) => n !== 0)
  if (along < 0 || value.some((n, i) => i !== along && n !== 0)) return null
  return `${value[along]! > 0 ? '+' : '-'}${'xyz'[along]!}`
}

const unit = (value: Vec3): Vec3 => {
  const length = Math.hypot(...value)
  return value.map((n) => n / length) as Vec3
}

// ---- Where each value of the text is. ----

interface Member {
  key: string
  /** The text before the key, after `{` or `,`. */
  before: string
  keyEnd: number
  valueStart: number
  valueEnd: number
}

interface Span {
  start: number
  end: number
  members?: Member[]
}

class Twice extends Error {}

const pathKey = (path: Step[]): string => JSON.stringify(path)

/** Each value of a JSON text by its path, with where it starts and ends. Throws for a text that is not JSON, or has a key twice. */
function spansOf(text: string): Map<string, Span> {
  const spans = new Map<string, Span>()
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const fail = (): never => {
    throw new SyntaxError(`not JSON at ${i}`)
  }
  const space = (): void => {
    while (i < text.length && ' \t\n\r'.includes(text[i]!)) i++
  }
  const string = (): void => {
    if (text[i] !== '"') fail()
    for (i++; i < text.length; i++) {
      if (text[i] === '\\') i++
      else if (text[i] === '"') return void i++
    }
    fail()
  }
  const value = (path: Step[]): void => {
    space()
    const start = i
    const first = text[i]
    let members: Member[] | undefined
    if (first === '{') {
      members = []
      const seen = new Set<string>()
      i++
      space()
      if (text[i] === '}') i++
      else {
        for (;;) {
          const from = i
          space()
          const keyStart = i
          string()
          const key = JSON.parse(text.slice(keyStart, i)) as string
          if (seen.has(key)) throw new Twice()
          seen.add(key)
          const keyEnd = i
          space()
          if (text[i++] !== ':') fail()
          space()
          const valueStart = i
          value([...path, key])
          members.push({ key, before: text.slice(from, keyStart), keyEnd, valueStart, valueEnd: i })
          space()
          if (text[i] === ',') i++
          else if (text[i++] === '}') break
          else fail()
        }
      }
    } else if (first === '[') {
      i++
      space()
      if (text[i] === ']') i++
      else {
        for (let index = 0; ; index++) {
          value([...path, index])
          space()
          if (text[i] === ',') i++
          else if (text[i++] === ']') break
          else fail()
        }
      }
    } else if (first === '"') string()
    else {
      const literal = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i, i + 400))
      if (!literal) fail()
      i += literal![0].length
    }
    spans.set(pathKey(path), { start, end: i, ...(members ? { members } : {}) })
  }
  value([])
  space()
  if (i !== text.length) fail()
  return spans
}

// ---- Writing. ----

/** What may be changed from the panel, and of what kind each value is. */
function kindOf(path: Step[]): 'number' | 'vector' | 'word' | 'way' | null {
  const [first, second, third] = path
  const top = path.length === 1 && typeof first === 'string'
  if (top && ADDABLE.has(first)) return 'number'
  if (first === 'loads' && path.length === 3 && Number.isSafeInteger(second) && (second as number) >= 0) {
    return third === 'force_n' ? 'vector' : third === 'pressure_mpa' ? 'number' : null
  }
  if (first !== 'making') return null
  if (path.length === 2) return second === 'walls_mm' || second === 'top_bottom_mm' ? 'number' : second === 'down' ? 'way' : null
  if (path.length === 3 && second === 'infill') return third === 'percent' ? 'number' : third === 'pattern' ? 'word' : null
  return null
}

const shownPath = (path: Step[]): string => path.join('.')

function valueProblem(kind: NonNullable<ReturnType<typeof kindOf>>, value: unknown): string | null {
  if (kind === 'number') return isNumber(value) ? null : 'takes a number'
  if (kind === 'vector') return isVector(value) ? null : 'takes three numbers'
  if (kind === 'word') return typeof value === 'string' ? null : 'takes a word'
  return typeof value === 'string' || isVector(value) ? null : 'takes an axis or three numbers'
}

/**
 * The text with each change made, and nothing else changed: each value's bytes are replaced where they stand, a vector's
 * number by number where it is three numbers, and a safety or a mesh size the file does not say is added after the keys
 * that come before it. It throws, in words, for a change the panel has no control for, a value of the wrong kind, a value
 * the file does not have, and a file that is not JSON or has a key twice.
 */
export function editStudy(text: string, changes: Change[]): string {
  let spans: Map<string, Span>
  try {
    spans = spansOf(text)
  } catch (e) {
    throw new Error(e instanceof Twice ? `${STUDY_FILE} has a key twice: change it in the file itself` : `${STUDY_FILE} is not JSON`)
  }
  const edits: Array<{ start: number; end: number; text: string }> = []
  for (const { path, value } of changes) {
    const kind = Array.isArray(path) ? kindOf(path) : null
    if (kind === null) throw new Error(`limite changes no ${Array.isArray(path) ? shownPath(path) : 'such value'} from its panel`)
    const wrong = valueProblem(kind, value)
    if (wrong) throw new Error(`${shownPath(path)} ${wrong}`)
    const span = spans.get(pathKey(path))
    if (!span) {
      if (path.length === 1 && ADDABLE.has(path[0] as string)) {
        edits.push(added(spans.get(pathKey([]))!, text, path[0] as string, JSON.stringify(value)))
        continue
      }
      throw new Error(`${STUDY_FILE} has no ${shownPath(path)} to change`)
    }
    if (Array.isArray(value)) {
      const numbers = [0, 1, 2].map((index) => spans.get(pathKey([...path, index])))
      const all = numbers.every((one) => one && /^-?\d/.test(text.slice(one.start, one.end))) && !spans.has(pathKey([...path, 3]))
      if (all) numbers.forEach((one, index) => edits.push({ start: one!.start, end: one!.end, text: JSON.stringify(value[index]) }))
      else edits.push({ start: span.start, end: span.end, text: JSON.stringify(value) })
    } else edits.push({ start: span.start, end: span.end, text: JSON.stringify(value) })
  }
  edits.sort((a, b) => b.start - a.start)
  let made = text
  for (const edit of edits) made = `${made.slice(0, edit.start)}${edit.text}${made.slice(edit.end)}`
  return made
}

/** A key added to the top object, after the last key that comes before it, laid out as that key is. */
function added(top: Span, text: string, key: string, value: string): { start: number; end: number; text: string } {
  const members = top.members ?? []
  const rank = (name: string): number => (KEY_ORDER.includes(name) ? KEY_ORDER.indexOf(name) : KEY_ORDER.length)
  const after = members.filter((one) => rank(one.key) < rank(key)).at(-1) ?? members.at(-1)
  if (!after) return { start: top.start + 1, end: top.start + 1, text: `${JSON.stringify(key)}: ${value}` }
  const colon = text.slice(after.keyEnd, after.valueStart)
  return { start: after.valueEnd, end: after.valueEnd, text: `,${after.before}${JSON.stringify(key)}${colon}${value}` }
}

const errorsOf = (text: string): string[] =>
  readStudy(text)
    .problems.filter((one) => one.severity === 'error')
    .map((one) => one.message.replace(`${STUDY_FILE}: `, ''))

/** What the file's own check refuses in `after` and did not in `before`, in its words without the file's name. */
export function newProblems(before: string, after: string): string[] {
  const had = new Set(errorsOf(before))
  return errorsOf(after).filter((one) => !had.has(one))
}

// ---- The fields. ----

const shownNumber = (n: number): string => String(precise(n))

/** The fields of a study, as its file says them now. */
export function formOf(text: string): StudyForm {
  try {
    spansOf(text)
  } catch (e) {
    const why = e instanceof Twice ? `${STUDY_FILE} has a key twice: change it in the file itself.` : `${STUDY_FILE} is not JSON: change it in the file itself.`
    return { facts: [], groups: [], unread: why }
  }
  const file = JSON.parse(text.replace(/^﻿/, '')) as unknown
  if (!isObject(file)) return { facts: [], groups: [], unread: `${STUDY_FILE} must be a JSON object.` }

  const facts: string[] = []
  if (typeof file.part === 'string') {
    const build = isNumber(file.of_build) ? ` #${file.of_build}` : ''
    const body = typeof file.body === 'string' ? `, its body ${file.body}` : ''
    facts.push(`Of ${file.part}${build}${body}.`)
  }
  const held = (Array.isArray(file.fixed) ? file.fixed : []).flatMap((one) => (isObject(one) && typeof one.name === 'string' ? [one.name] : []))
  if (held.length > 0) facts.push(`Held still: ${held.join(', ')}.`)
  const { material } = file
  if (isObject(material) && typeof material.name === 'string' && typeof material.source === 'string') facts.push(`Material: ${material.name}, from ${material.source}.`)

  const groups: Group[] = []
  const loads = Array.isArray(file.loads) ? file.loads : []
  loads.forEach((load, index) => {
    if (!isObject(load) || typeof load.name !== 'string') return
    const id = `load:${index}:${load.name}`
    const at = `loads[${index}]`
    if (isVector(load.force_n)) {
      const size = Math.hypot(...load.force_n)
      const axis = axisOf(load.force_n)
      const options = AXIS_NAMES.map((name) => ({ value: name, words: name }))
      if (size > 0 && axis === null) options.unshift({ value: 'written', words: `${wayWords(unit(load.force_n))}, as written` })
      if (size === 0) options.unshift({ value: '', words: 'Choose' })
      groups.push({
        title: `${load.name}, a force`,
        fields: [
          { id: `${id}:size`, kind: 'number', label: 'Size', unit: 'N', value: Number(size.toPrecision(6)), at: `${at}.force_n` },
          { id: `${id}:way`, kind: 'choice', label: 'Way', options, value: size === 0 ? '' : (axis ?? 'written'), at: `${at}.force_n` }
        ],
        facts: []
      })
    } else if (isNumber(load.pressure_mpa)) {
      groups.push({
        title: `${load.name}, a pressure`,
        fields: [{ id: `${id}:pressure`, kind: 'number', label: 'Pressure', unit: 'MPa', value: load.pressure_mpa, at: `${at}.pressure_mpa` }],
        facts: ['Above 0 it pushes into the part.']
      })
    } else if (load.gravity === true) {
      groups.push({ title: `${load.name}, the part's weight`, fields: [], facts: ['It pulls along the way the part stands.'] })
    }
  })

  const given = (key: string): number | null => (isNumber(file[key]) ? (file[key] as number) : null)
  groups.push({
    title: 'Margin and mesh',
    fields: [
      { id: 'safety', kind: 'number', label: 'Safety factor', unit: '', value: given('safety'), fallback: SAFETY, at: 'safety' },
      { id: 'mesh_mm', kind: 'number', label: 'Mesh size', unit: 'mm', value: given('mesh_mm'), fallback: MESH_MM, at: 'mesh_mm' }
    ],
    facts: []
  })

  const { making } = file
  if (isObject(making)) {
    const fields: Field[] = []
    const said: string[] = []
    if (making.down !== undefined) {
      const axis = axisOf(making.down)
      if (axis) fields.push({ id: 'making.down', kind: 'choice', label: 'On the bed', options: AXIS_NAMES.map((name) => ({ value: name, words: name })), value: axis, at: 'making.down' })
      else if (isVector(making.down) && Math.hypot(...making.down) > 0) said.push(`On the bed: ${wayWords(unit(making.down))}.`)
    }
    if (isNumber(making.walls_mm)) fields.push({ id: 'making.walls_mm', kind: 'number', label: 'Walls', unit: 'mm', value: making.walls_mm, at: 'making.walls_mm' })
    if (isNumber(making.top_bottom_mm)) {
      fields.push({ id: 'making.top_bottom_mm', kind: 'number', label: 'Top and bottom', unit: 'mm', value: making.top_bottom_mm, at: 'making.top_bottom_mm' })
    }
    const { infill } = making
    if (isObject(infill)) {
      if (isNumber(infill.percent)) fields.push({ id: 'making.infill.percent', kind: 'number', label: 'Infill', unit: '%', value: infill.percent, at: 'making.infill.percent' })
      if (typeof infill.pattern === 'string' && PATTERNS.includes(infill.pattern)) {
        const options = PATTERNS.map((name) => ({ value: name, words: name }))
        fields.push({ id: 'making.infill.pattern', kind: 'choice', label: 'Pattern', options, value: infill.pattern, at: 'making.infill.pattern' })
      }
    }
    if (fields.length > 0 || said.length > 0) groups.push({ title: 'Printing, in this study alone', fields, facts: said })
  }
  return { facts, groups }
}

// ---- Staging. ----

/** A field's value as the file has it, as the panel shows it. */
export const fileValue = (field: Field): string =>
  field.kind === 'choice' ? field.value : field.value === null ? String(field.fallback ?? '') : shownNumber(field.value)

/** Whether `raw` says the same as the file's value. */
function same(field: Field, raw: string): boolean {
  if (field.kind === 'choice') return raw === field.value
  const now = field.value ?? field.fallback
  return raw.trim() !== '' && Number(raw) === now
}

const SAID: Record<string, [string, string]> = {
  safety: ['safety', ''],
  mesh_mm: ['mesh', ' mm'],
  'making.walls_mm': ['walls', ' mm'],
  'making.top_bottom_mm': ['top and bottom', ' mm'],
  'making.infill.percent': ['infill', ' %'],
  'making.infill.pattern': ['pattern', ''],
  'making.down': ['on the bed', '']
}

/** What the staged values come to: the changes, their words, and what is wrong with them. */
export function stagingOf(text: string, staged: Staged): Staging {
  const form = formOf(text)
  const fields = form.groups.flatMap((group) => group.fields)
  const differs = fields.filter((field) => staged[field.id] !== undefined && !same(field, staged[field.id]!)).map((field) => field.id)
  const problems: Record<string, string> = {}
  const changes: Change[] = []
  const said: string[] = []
  const file = form.unread === undefined ? (JSON.parse(text.replace(/^﻿/, '')) as Obj) : {}
  const number = (field: Field): number | null => {
    const raw = staged[field.id]
    if (raw === undefined || !differs.includes(field.id)) return field.kind === 'number' ? (field.value ?? field.fallback ?? null) : null
    const n = raw.trim() === '' ? Number.NaN : Number(raw)
    if (Number.isFinite(n)) return n
    problems[field.id] = 'Give a number.'
    return null
  }

  for (const group of form.groups) {
    const [first, second] = group.fields
    if (first?.id.endsWith(':size') && second?.kind === 'choice') {
      if (!differs.includes(first.id) && !differs.includes(second.id)) continue
      const index = Number(first.id.split(':')[1])
      const name = group.title.replace(/, a force$/, '')
      const written = (file.loads as Obj[])[index]!.force_n as Vec3
      const size = number(first)
      const way = staged[second.id] ?? second.value
      if (size !== null && size <= 0) problems[first.id] = size === 0 ? 'A load of 0 N pushes nothing: give a size over 0.' : 'Give a size over 0 N: Way says which way it pushes.'
      if (way === '') problems[second.id] = 'Choose which way it pushes.'
      if (problems[first.id] || problems[second.id] || size === null) continue
      const force = way === 'written' ? written.map((n) => precise((n * size) / Math.hypot(...written))) : AXES[way]!.map((n) => precise(n * size) + 0)
      changes.push({ path: ['loads', index, 'force_n'], value: force })
      const before = `${fileValue(first)} N`
      const wayBefore = second.value === 'written' ? second.options[0]!.words.replace(/, as written$/, '') : second.value
      const wayAfter = way === 'written' ? wayBefore : way
      const sizeMoved = differs.includes(first.id)
      const wayMoved = wayAfter !== wayBefore
      said.push(
        sizeMoved && wayMoved
          ? `${name} ${before} ${wayBefore} to ${shownNumber(size)} N ${wayAfter}`
          : sizeMoved
            ? `${name} ${fileValue(first)} to ${shownNumber(size)} N`
            : `${name} ${wayBefore} to ${wayAfter}`
      )
      continue
    }
    for (const field of group.fields) {
      if (!differs.includes(field.id)) continue
      if (field.kind === 'choice') {
        const value = staged[field.id]!
        const path = field.id.split('.')
        const down = field.id === 'making.down' && isVector((file.making as Obj).down)
        changes.push({ path, value: down ? AXES[value]! : value })
        const [words] = SAID[field.id]!
        said.push(`${words} ${field.value} to ${value}`)
        continue
      }
      const value = number(field)
      if (value === null) continue
      if (field.id.endsWith(':pressure')) {
        const index = Number(field.id.split(':')[1])
        changes.push({ path: ['loads', index, 'pressure_mpa'], value })
        said.push(`${group.title.replace(/, a pressure$/, '')} ${fileValue(field)} to ${shownNumber(value)} MPa`)
        continue
      }
      changes.push({ path: field.id.split('.'), value })
      const [words, unitWords] = SAID[field.id]!
      said.push(`${words} ${fileValue(field)} to ${shownNumber(value)}${unitWords}`)
    }
  }

  const other: string[] = []
  if (changes.length > 0 && Object.keys(problems).length === 0) {
    for (const words of newProblems(text, editStudy(text, changes))) {
      const field = fields.find((one) => words.startsWith(one.at) && /^[\s.:[]/.test(words.slice(one.at.length)))
      if (field && !problems[field.id]) problems[field.id] = words
      else if (!field) other.push(words)
    }
  }
  return { changes, said, problems, other, differs }
}

// ---- What a mesh costs. ----

/** The newest good solve, as far as a mesh's cost is told from it. `seconds` is meshing and solving together. */
export interface LastSolve {
  build: number
  size_mm: number
  elements: number
  seconds: number
}

/** A count rounded to two figures, its thousands set apart. */
function about(n: number): string {
  const rounded = Number(n.toPrecision(2))
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
}

/**
 * About how many elements a mesh of `size` has, from the last solve: they go as the cube of the size, for the same
 * part. Null with no solve to go by, or for its own size.
 */
export function meshCost(size: number, solved: LastSolve | null): string | null {
  if (!solved || !(size > 0) || size === solved.size_mm) return null
  const ratio = (solved.size_mm / size) ** 3
  const elements = solved.elements * ratio
  const lead = `A ${shownNumber(size)} mm mesh has about ${about(elements)} elements`
  if (elements > MOST_ELEMENTS) return `${lead}, more than the ${about(MOST_ELEMENTS)} a study may have: its build would stop before solving.`
  if (ratio < 1) return `${lead}: quicker, and its stresses less exact.`
  return `${lead}, ${Number(ratio.toPrecision(2))} times those of #${solved.build}, which took ${Math.round(solved.seconds)} s to mesh and solve.`
}
