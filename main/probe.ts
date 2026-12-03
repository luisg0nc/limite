// The value under the pointer, which the toolkit's window asks for: of the surface node of a build's `probe.bin` that is
// nearest a point. The points are those of the part as it is, not as it bends.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Vec3 } from '@molda/sdk'
import { z } from 'zod'
import type { LimiteCtx } from './context'

const FILE = 'probe.bin'
/** Little-endian float32: x, y, z (mm), von Mises (MPa) and how far the node moved (mm). */
const FIELDS = 5
const NODE_BYTES = FIELDS * 4
/** A node farther than this from the point says nothing of it, mm. */
const REACH_MM = 2
/** The builds whose files are held: two, since Compare asks of two in turn. */
const HELD = 2

export interface ProbeAnswer {
  /** The node, in the study's frame, mm. */
  point: Vec3
  mpa: number
  mm: number
  /** From the point asked of, mm. */
  distance: number
}

const asked = z.object({ study: z.string(), build: z.number().int().positive(), point: z.tuple([z.number(), z.number(), z.number()]) })

async function nodesOf(file: string): Promise<Float32Array> {
  const bytes = await readFile(file)
  const nodes = new Float32Array(Math.floor(bytes.length / NODE_BYTES) * FIELDS)
  for (let i = 0; i < nodes.length; i++) nodes[i] = bytes.readFloatLE(i * 4)
  return nodes
}

function nearest(nodes: Float32Array, [x, y, z]: Vec3): ProbeAnswer | null {
  let best = -1
  let least = REACH_MM * REACH_MM
  for (let at = 0; at < nodes.length; at += FIELDS) {
    const away = (nodes[at]! - x) ** 2 + (nodes[at + 1]! - y) ** 2 + (nodes[at + 2]! - z) ** 2
    if (away <= least) {
      least = away
      best = at
    }
  }
  if (best < 0) return null
  const [px, py, pz, mpa, mm] = nodes.subarray(best, best + FIELDS)
  return { point: [px!, py!, pz!], mpa: mpa!, mm: mm!, distance: Math.sqrt(least) }
}

export function registerProbe(ctx: LimiteCtx): void {
  /** By build folder, the one asked of longest ago first. */
  const held = new Map<string, Promise<Float32Array | null>>()

  function nodes(out: string): Promise<Float32Array | null> {
    const file = held.get(out) ?? nodesOf(join(out, FILE)).catch(() => (held.delete(out), null))
    held.delete(out)
    held.set(out, file)
    if (held.size > HELD) held.delete(held.keys().next().value!)
    return file
  }

  ctx.host.ui.handle('probe', async (body, { project }) => {
    if (!project) throw new Error('No project is open')
    const { study, build, point } = asked.parse(body)
    // Asked of the app each time: a folder it has let go is answered nothing, whatever is held of it.
    const out = ctx.host.builds.out(project, study, build)
    if (out === null) return null
    const file = await nodes(out)
    return file && nearest(file, point)
  })
}
