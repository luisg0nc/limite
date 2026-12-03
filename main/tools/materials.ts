// `limite_materials`: the table of materials the engine has. All twelve with their sources are more than a tool's text
// holds, so the list has the numbers, and one material asked by name has its source too.

import type { ToolDef } from '@molda/sdk'
import { z } from 'zod'
import type { LimiteCtx } from '../context'
import type { Material } from '../engine'
import { TORNO_MS } from '../faces'

/** A name as a study's build matches it: case, white space and hyphens aside. */
const plain = (name: string): string => name.replace(/[\s-]/g, '').toLowerCase()

const input = { name: z.string().max(60).optional().describe("One material, by its name or another of its names: its numbers and where they come from. Without it, every material's numbers.") }

function numbersOf({ name, kind, aliases, e_mpa, poisson, density, limit_mpa, limit_is, layers }: Material): string {
  const also = aliases.length === 0 ? '' : `; also ${aliases.join(', ')}`
  const across = layers ? ` Across layers: E ${layers.e_z_mpa} MPa, pull ${layers.pull_z_mpa} MPa, shear ${layers.shear_z_mpa} MPa.` : ''
  return `${name} (${kind}${also}): E ${e_mpa} MPa, Poisson ${poisson}, density ${density} tonne/mm³, ${limit_is} ${limit_mpa} MPa.${across}`
}

export function materialsTool(ctx: LimiteCtx): ToolDef<typeof input> {
  return {
    name: 'materials',
    description:
      'The materials limite has numbers for: each with its kind, stiffness, Poisson ratio, density, yield or tensile strength and, for one that can be printed, its numbers across the layers. With `name`, one material and the source of its numbers. A material that is not listed has none: never use another that is close.',
    input,
    async run({ name }, { signal }) {
      const { materials } = await ctx.engine.materials(AbortSignal.any([signal, AbortSignal.timeout(TORNO_MS)]))
      if (name === undefined) {
        return { text: [...materials.map(numbersOf), "Each number's source: limite_materials with that material's name."].join('\n') }
      }
      const found = materials.find((one) => [one.name, ...one.aliases].some((known) => plain(known) === plain(name)))
      if (!found) return { refused: true, text: `limite has no numbers for ${name}. It knows: ${materials.map((one) => one.name).join(', ')}.` }
      return { text: `${numbersOf(found)}\nSource: ${found.source}` }
    }
  }
}
