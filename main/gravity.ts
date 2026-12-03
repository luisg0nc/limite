// Gravity is solved along the project's -z as the part stood when its study was built. Turning the part is no build, so
// a study that weighs is held against the way its part stands now: what a turn has made old says so, and is built again
// when it is asked for.

import { type Frame, frameMatrix, ORIGIN, type ProjectRef, type Vec3 } from '@molda/sdk'
import type { LimiteCtx } from './context'

/** The most a part of the way may differ and still be the same way: what is left of rounding. */
const SAME = 1e-6

/** The project's -z in the frame of a part that stands so: the way gravity pulls on it. */
export function downOf(frame: Frame): Vec3 {
  // The third row of the turn, negated: of a turn, its transpose takes the project's ways back into the part's.
  const m = frameMatrix(frame)
  // What a quarter turn leaves of a sine is none, and there is no -0.
  return [2, 6, 10].map((at) => Number((-m[at]!).toFixed(10)) + 0) as Vec3
}

/**
 * Whether the part stands otherwise, as gravity goes, than when it was solved. `down` is the way that was solved along,
 * and there is none where nothing weighed. A part that is not placed has its own -z.
 */
export function turnedSince(ctx: LimiteCtx, project: ProjectRef, part: string, down: Vec3 | undefined): boolean {
  if (down === undefined) return false
  return !sameWay(downNow(ctx, project, part), down)
}

const downNow = (ctx: LimiteCtx, project: ProjectRef, part: string): Vec3 => downOf(ctx.host.items.frame(project, part) ?? ORIGIN)

const sameWay = (a: Vec3, b: Vec3): boolean => a.every((n, i) => Math.abs(n - b[i]!) <= SAME)

/**
 * Tells the window when a study's part stands another way, as gravity goes, than when this was last called for the
 * study, so that an open panel asks about it again. The app has no event for a move: it asks what a study reads at each
 * change of the project's items, which is when `kind.ts` calls this.
 */
export function turnWatch(ctx: LimiteCtx): (project: ProjectRef, study: string, part: string) => void {
  const stood = new Map<string, Vec3>()
  return (project, study, part) => {
    const key = `${project.id}/${study}`
    const before = stood.get(key)
    const now = downNow(ctx, project, part)
    stood.set(key, now)
    if (before && !sameWay(before, now)) ctx.host.ui.send('turned', { project: project.id, item: study })
  }
}

/** What is said of a build whose part was turned since. */
export const turnedWords = (build: number): string => `the part was turned since #${build}: build again`
