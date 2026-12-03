// `limite_rebuild`: builds a study again as it is. A new build of its part and a change to its study.json do that by
// themselves; a turn of the part does neither, so a study that weighs is solved again when this asks.

import type { ToolDef } from '@molda/sdk'
import { z } from 'zod'
import type { LimiteCtx } from '../context'
import { studiesOf } from '../solved'
import { REBUILD_NOTE } from '../window'

const input = { study: z.string().max(40).describe('The id of the study.') }

export function rebuildTool(ctx: LimiteCtx): ToolDef<typeof input> {
  return {
    name: 'rebuild',
    description:
      "Builds a study again as it is. Use it when a study says its part was turned since it was solved: gravity is solved along the way the part stood, and turning it solves nothing by itself. A new build of the part and a change to study.json already build the study.",
    input,
    async run({ study }, { project }) {
      const studies = studiesOf(ctx, project).map((one) => one.id)
      if (!studies.includes(study)) return { refused: true, text: `${study} is not a study. Studies: ${studies.join(', ') || 'none'}.` }
      ctx.host.builds.request(project, study, { note: REBUILD_NOTE })
      return { text: `${study} is being built again. A solve can take minutes: mcp__molda__build_wait waits for it.` }
    }
  }
}
