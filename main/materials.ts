// The numbers a study is solved with: the study's own `material`, which is the person's, or limite's table's for the
// material torno's making names. There is no default material and no nearest one: with none, the build fails and says
// what is missing, what limite knows and the ways out.
//
// A printed part is solved by its layers, which only limite's table has numbers for. So the study's own material, which
// has none, is not a way out for one, and nor are the table's layer numbers put under the person's.

import type { Vec3 } from '@molda/sdk'
import type { Material, MaterialsFile } from './engine'
import type { Made } from './making'
import type { Study, StudyMaterial } from './study'

type Numbers = Omit<StudyMaterial, 'source'>

/** How a print is filled, as the engine takes it: a solid skin and a core of infill. */
export type JobPrint = Required<Pick<NonNullable<Made['print']>, 'walls_mm' | 'top_bottom_mm' | 'infill'>>

/** The job's material: `layered` for a printed part, with `down`, the way to the bed in the part's frame. */
export type JobMaterial = Numbers & ({ kind: 'even' } | { kind: 'layered'; down: Vec3; layers: NonNullable<Material['layers']>; print: JobPrint })

/** The three alone: torno's making has more, and keeps keys it does not know. */
function filled({ walls_mm, top_bottom_mm, infill }: JobPrint): JobPrint {
  return { walls_mm, top_bottom_mm, infill: { percent: infill.percent, pattern: infill.pattern } }
}

/** A name as it is matched, as the engine does: case, white space and hyphens aside. */
const plain = (name: string): string => name.replace(/[\s-]/g, '').toLowerCase()

const numbers = ({ name, e_mpa, poisson, density, limit_mpa, limit_is }: Numbers): Numbers => ({ name, e_mpa, poisson, density, limit_mpa, limit_is })

const even = (one: Numbers): JobMaterial => ({ ...numbers(one), kind: 'even' })

function missing(making: Made, part: string): string {
  if (making.unread) return `torno gives no making of ${part}: it has no making.json, or one it could not read.`
  if (making.process === 'other') return `limite does not know how ${part} is made: its making.json says the process is "other".`
  if (making.material === null) return `The making of ${part} names no material.`
  return `limite has no numbers for ${making.material}.`
}

const named = (table: MaterialsFile, making: Made): Material | undefined => {
  if (making.unread || making.process === 'other' || making.material === null) return undefined
  const asked = plain(making.material)
  return table.materials.find((one) => [one.name, ...one.aliases].some((name) => plain(name) === asked))
}

const names = (materials: Material[]): string => materials.map((one) => one.name).join(', ')

/** `making` is `makingFor`'s, which lets no printed part through without its face on the bed and how it is filled. */
function printed(table: MaterialsFile, making: Made, study: Study, item: string): { material: JobMaterial; from: 'table' } | { failed: string } {
  const found = study.material ? undefined : named(table, making)
  if (found?.layers) {
    const print = filled(making.print as JobPrint)
    return { material: { ...numbers(found), kind: 'layered', down: making.print!.down!, layers: found.layers, print }, from: 'table' }
  }
  const have = `limite has layer numbers for ${names(table.materials.filter((one) => one.layers))}.`
  if (study.material) {
    return {
      failed: `limite has no layer numbers for ${study.material.name}: ${item}'s study.json under "material" has none, and ${study.part} is printed. Ask the person which material it is (a question on ${study.part}), and take "material" out of study.json. ${have}`
    }
  }
  const what = found ? `limite has no layer numbers for ${found.name}, and ${study.part} is printed.` : missing(making, study.part)
  return { failed: `${what} Ask the person which material it is (a question on ${study.part}). ${have}` }
}

/** `item` is the study's id. `table` is read for a printed part, and for a study with no material of its own. */
export function materialFor(
  table: MaterialsFile,
  making: Made,
  study: Study,
  item: string
): { material: JobMaterial; from: 'table' | 'person' } | { failed: string } {
  if (making.process === 'print') return printed(table, making, study, item)
  if (study.material) return { material: even(study.material), from: 'person' }
  const found = named(table, making)
  if (found) return { material: even(found), from: 'table' }
  const ways = `Ask the person which material it is (a question on ${study.part}), or give its numbers in ${item}'s study.json under "material", with where they come from in "source".`
  return { failed: `${missing(making, study.part)} ${ways} limite knows: ${names(table.materials)}.` }
}
