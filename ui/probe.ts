// The probe: while the pointer is over a study's stress, a small label at the node under it says its stress and how far
// it moved. The main side reads them from the drawn build (`main/probe.ts`). Over the bent part there is none: the
// points of a build are those of the part as it is, so one of a bent surface would name another place's values.

import type { Vec3 } from '@molda/sdk'
import type { Layer } from '@molda/sdk/ui'
import type { Object3D } from 'three'
import type { ProbeAnswer } from '../main/probe'

/** The least time between two questions, ms: at most 20 a second. */
const EVERY_MS = 50

export interface ProbeAsk {
  study: string
  build: number
  point: Vec3
}

export interface ProbeOptions {
  /** The study's id. */
  study: string
  /** The build that is drawn; null for none. */
  build(): number | null
  ask(body: ProbeAsk): Promise<ProbeAnswer | null>
  /** The label's words at a point of the layer's frame, and what gives it back. */
  label(text: string, at: Vec3): Object3D
  dispose(label: Object3D): void
}

const figure = (n: number): string => String(Number(n.toPrecision(3)))

/** Has a layer of a study answer the pointer. Returns what takes it off, with its label. */
export function attachProbe(layer: Layer, { study, build, ask, label, dispose }: ProbeOptions): () => void {
  const probed = `${study}/stress`
  let shown: Object3D | null = null
  /** The newest point not yet asked of. */
  let wanted: Vec3 | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let out = false
  let askedAt = -Infinity
  /** Counts the times the pointer has gone: an answer to a question asked before the last is not drawn. */
  let visit = 0

  function show(next: Object3D | null): void {
    if (!next && !shown) return
    // One the layer has cleared away since has been given back with it.
    if (shown?.parent === layer.group) {
      layer.group.remove(shown)
      dispose(shown)
    }
    shown = next
    if (next) layer.group.add(next)
    layer.redraw()
  }

  function pump(): void {
    if (out || timer !== undefined || !wanted) return
    const wait = askedAt + EVERY_MS - Date.now()
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = undefined
        pump()
      }, wait)
      return
    }
    const point = wanted
    wanted = null
    const number = build()
    if (number === null) return
    const at = visit
    const current = (): boolean => at === visit && build() === number
    out = true
    askedAt = Date.now()
    void ask({ study, build: number, point })
      .then(
        (found) => {
          if (current()) show(found && label(`${figure(found.mpa)} MPa, ${figure(found.mm)} mm`, found.point))
        },
        () => {
          if (current()) show(null)
        }
      )
      .catch((e: unknown) => console.error(e))
      .finally(() => {
        out = false
        pump()
      })
  }

  function gone(): void {
    visit++
    wanted = null
    clearTimeout(timer)
    timer = undefined
    show(null)
  }

  const off = layer.onPointer(({ type, ref, point }) => {
    if (ref !== probed || !point) {
      if (type !== 'down') gone()
      return
    }
    if (type !== 'move') return
    wanted = point
    pump()
  })

  return () => {
    off()
    gone()
  }
}
