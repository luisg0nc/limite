// The geometry of the faces a study names, as torno tells it of the build that is solved. The job gets each face's whole
// mesh: the engine finds a curved face among its own by the centre of area of that mesh. `faces.json`, which the window
// draws the fixed sets and the loads from, is held to 2 MiB, with its meshes thinned when it has to be.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectRef, Ref, Vec3 } from '@molda/sdk'
import type { Study } from './study'
import type { FaceGeometry, TornoApi } from './torno'

export const FACES_FILE = 'faces.json'
export const MAX_FACES_BYTES = 2 * 1024 * 1024
/** How long limite waits for each thing it asks torno that takes a signal. */
export const TORNO_MS = 60_000

type Mesh = FaceGeometry['mesh']

export type JobFace = Pick<FaceGeometry, 'type' | 'area' | 'centre' | 'normal' | 'mesh'>

/** In the part's frame, mm. `normal` is of a flat face alone: torno says none of any other. */
export interface DrawnFace {
  ref: Ref
  centre: Vec3
  normal?: Vec3
  mesh: Mesh
}

export interface FacesFile {
  fixed: Array<{ name: string; faces: DrawnFace[] }>
  loads: Array<{ name: string; kind: 'force' | 'pressure' | 'gravity'; vector?: Vec3; mpa?: number; faces: DrawnFace[] }>
}

/**
 * The mesh with its points in each cell of a grid made one, which is the first of them, and the triangles that come to
 * nothing left out: coarser, and still all over the face.
 */
function clustered({ positions, triangles }: Mesh, cell: number): Mesh {
  const out: Mesh = { positions: [], triangles: [] }
  const byCell = new Map<string, number>()
  const placed: number[] = []
  for (let i = 0; i < positions.length; i += 3) {
    const point = positions.slice(i, i + 3)
    const key = point.map((n) => Math.floor(n / cell)).join(',')
    let at = byCell.get(key)
    if (at === undefined) {
      at = byCell.size
      byCell.set(key, at)
      out.positions.push(...point.map((n) => Math.round(n * 1000) / 1000))
    }
    placed.push(at)
  }
  const seen = new Set<string>()
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [placed[triangles[i]!]!, placed[triangles[i + 1]!]!, placed[triangles[i + 2]!]!]
    if (a === b || b === c || a === c) continue
    const key = [a, b, c].sort((x, y) => x - y).join(',')
    if (seen.has(key)) continue
    seen.add(key)
    out.triangles.push(a, b, c)
  }
  return out
}

/** The first size of a thinning grid, mm; each one after is twice the one before. */
const FIRST_CELL_MM = 0.25
/** Past this every mesh is left out: only the faces' own words are left, which are small. */
const LAST_CELL_MM = 1024

function textWithin(file: FacesFile, limit: number): string {
  const faces = [...file.fixed, ...file.loads].flatMap((set) => set.faces)
  const whole = faces.map((face) => face.mesh)
  let text = JSON.stringify(file)
  for (let cell = FIRST_CELL_MM; Buffer.byteLength(text) > limit; cell *= 2) {
    faces.forEach((face, i) => (face.mesh = cell > LAST_CELL_MM ? { positions: [], triangles: [] } : clustered(whole[i]!, cell)))
    text = JSON.stringify(file)
    if (cell > LAST_CELL_MM) break
  }
  return text
}

/**
 * The job's faces, by their refs on `build`, and `faces.json` in `out`. `carried` says where each face of study.json is on
 * that build, and `downG` the way gravity pulls in the part's frame, for a study that has it weigh.
 */
export async function facesFor(
  torno: TornoApi,
  project: ProjectRef,
  build: number,
  study: Study,
  carried: Record<Ref, Ref>,
  out: string,
  signal: AbortSignal,
  downG?: Vec3
): Promise<{ faces: Record<Ref, JobFace> } | { failed: string }> {
  const faces: Record<Ref, JobFace> = {}
  /** The refs of a set on this build, each asked of torno once for all the sets. */
  const drawn = async (what: string, refs: Ref[]): Promise<DrawnFace[] | { failed: string }> => {
    const list: DrawnFace[] = []
    for (const ref of new Set(refs.map((one) => carried[one]!))) {
      if (!Object.hasOwn(faces, ref)) {
        const told = await torno.face(project, ref, { build, signal: AbortSignal.any([signal, AbortSignal.timeout(TORNO_MS)]) })
        if (!told) return { failed: `The ${what} names ${ref}, which is not a face of ${study.part} #${build}.` }
        const { type, area, centre, normal, mesh } = told
        faces[ref] = { type, area, centre, ...(normal ? { normal } : {}), mesh }
      }
      const { centre, normal, mesh } = faces[ref]!
      list.push({ ref, centre, ...(normal ? { normal } : {}), mesh })
    }
    return list
  }

  const file: FacesFile = { fixed: [], loads: [] }
  try {
    for (const { name, faces: refs } of study.fixed) {
      const list = await drawn(`fixed set ${name}`, refs)
      if (!Array.isArray(list)) return list
      file.fixed.push({ name, faces: list })
    }
    for (const load of study.loads) {
      if ('gravity' in load) {
        file.loads.push({ name: load.name, kind: 'gravity', ...(downG ? { vector: downG } : {}), faces: [] })
        continue
      }
      const list = await drawn(`load ${load.name}`, load.faces)
      if (!Array.isArray(list)) return list
      const how = 'force_n' in load ? { kind: 'force' as const, vector: load.force_n } : { kind: 'pressure' as const, mpa: load.pressure_mpa }
      file.loads.push({ name: load.name, ...how, faces: list })
    }
  } catch (e) {
    return { failed: e instanceof Error ? e.message : String(e) }
  }
  await writeFile(join(out, FACES_FILE), textWithin(file, MAX_FACES_BYTES))
  return { faces }
}
