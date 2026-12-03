// For the tests of what reads a solved study: the rig of `testTorno.ts` with what those also ask of the app (the
// project's items and a study's build folders) and what they register on it.

import { join } from 'node:path'
import type { ItemInfo, RequirementCheckDef, SessionPart, ToolDef, ToolReply } from '@molda/sdk'
import { type Rig, rig } from './testTorno'

export interface SolvedRig extends Rig {
  checks: Map<string, RequirementCheckDef>
  tools: Map<string, ToolDef>
  parts: SessionPart[]
  /** The project's items, which a test may add to. */
  items: ItemInfo[]
  /** The studies whose build folders are gone. */
  goneStudies: Set<number>
  tool(name: string, input?: Record<string, unknown>): Promise<ToolReply>
}

export function solvedRig(): SolvedRig {
  const base = rig()
  const checks = new Map<string, RequirementCheckDef>()
  const tools = new Map<string, ToolDef>()
  const parts: SessionPart[] = []
  const items = [base.study, base.part]
  const goneStudies = new Set<number>()
  const host = base.ctx.host
  const partOut = host.builds.out
  Object.assign(host.items, {
    list: () => items,
    get: (_p: unknown, id: string) => items.find((one) => one.id === id) ?? null
  })
  Object.assign(host.builds, {
    out: (project: Parameters<typeof partOut>[0], id: string, number: number) => {
      if (id !== 's1') return partOut(project, id, number)
      return goneStudies.has(number) ? null : join(base.root, '.molda', 'limite', 'builds', 's1', String(number))
    }
  })
  Object.assign(host.brief, { registerCheck: (def: RequirementCheckDef) => checks.set(def.id, def) })
  Object.assign(host, {
    tools: { register: (def: ToolDef) => tools.set(def.name, def) },
    session: { contribute: (part: SessionPart) => parts.push(part) }
  })
  return Object.assign(base, {
    checks,
    tools,
    parts,
    items,
    goneStudies,
    tool: async (name: string, input: Record<string, unknown> = {}) =>
      tools.get(name)!.run(input, { project: base.project, signal: new AbortController().signal })
  })
}
