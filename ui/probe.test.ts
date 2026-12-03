import type { Vec3 } from '@molda/sdk'
import type { Layer, LayerPointer } from '@molda/sdk/ui'
import { Group, Object3D } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProbeAnswer } from '../main/probe'
import { attachProbe, type ProbeAsk } from './probe'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const found = (point: Vec3, mpa = 12.4, mm = 0.31): ProbeAnswer => ({ point, mpa, mm, distance: 0.1 })

/** A layer of `s1` with the probe on it, drawing build 4, whose answers are the test's to give. */
function probed(answer: (body: ProbeAsk) => Promise<ProbeAnswer | null> = async ({ point }) => found(point)) {
  const listeners = new Set<(e: LayerPointer) => void>()
  const layer: Layer = {
    group: new Group(),
    onPointer: (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    targets: { add: () => {}, remove: () => {} },
    redraw: vi.fn()
  }
  const asked: ProbeAsk[] = []
  const drawn = { build: 4 as number | null }
  const disposed: Object3D[] = []
  const detach = attachProbe(layer, {
    study: 's1',
    build: () => drawn.build,
    ask: (body) => (asked.push(body), answer(body)),
    label: (text, at) => {
      const object = new Object3D()
      object.userData = { text }
      object.position.set(...at)
      return object
    },
    dispose: (object) => void disposed.push(object)
  })
  const send = (type: LayerPointer['type'], ref: string | null, point: Vec3 | null): void => {
    // The probe reads these three alone.
    for (const fn of listeners) fn({ type, ref, point } as LayerPointer)
  }
  return {
    layer,
    asked,
    drawn,
    disposed,
    detach,
    listeners,
    send,
    over: (x: number) => send('move', 's1/stress', [x, 0, 10]),
    leave: () => send('move', null, null),
    /** The words of each label on the layer. */
    labels: () => layer.group.children.map((one) => one.userData.text as string),
    pass: (ms = 0) => vi.advanceTimersByTimeAsync(ms)
  }
}

describe('the probe', () => {
  it('draws the value and the movement at the node, and asks of the build that is drawn', async () => {
    const p = probed(async () => found([5, 0, 10], 12.4, 0.31))
    p.over(5.2)
    await p.pass()
    expect(p.asked).toEqual([{ study: 's1', build: 4, point: [5.2, 0, 10] }])
    expect(p.labels()).toEqual(['12.4 MPa, 0.31 mm'])
    expect(p.layer.group.children[0]!.position.toArray()).toEqual([5, 0, 10])
    expect(p.layer.redraw).toHaveBeenCalled()
  })

  it('says three figures of each', async () => {
    const p = probed(async () => found([5, 0, 10], 123.456, 0.000702))
    p.over(5)
    await p.pass()
    expect(p.labels()).toEqual(['123 MPa, 0.000702 mm'])
  })

  it('asks at most 20 times a second, and of where the pointer ended', async () => {
    const times: number[] = []
    const p = probed(async ({ point }) => (times.push(Date.now()), found(point)))
    for (let t = 0; t < 1000; t += 5) {
      p.over(t / 5)
      await p.pass(5)
    }
    expect(Math.min(...times.slice(1).map((at, i) => at - times[i]!))).toBeGreaterThanOrEqual(50)
    // The one at the second's very end aside.
    expect(times.filter((at) => at - times[0]! < 1000)).toHaveLength(20)
    await p.pass(100)
    expect(p.asked.at(-1)!.point[0]).toBe(199)
    expect(p.labels()).toHaveLength(1)
  })

  it('has one question out at a time, and then asks of the newest point', async () => {
    const waiting: Array<() => void> = []
    const p = probed(({ point }) => new Promise((done) => waiting.push(() => done(found(point, point[0], 1)))))
    p.over(1)
    await p.pass(200)
    p.over(2)
    p.over(3)
    await p.pass(200)
    expect(p.asked).toHaveLength(1)
    waiting[0]!()
    await p.pass(200)
    expect(p.asked.map((one) => one.point[0])).toEqual([1, 3])
  })

  it.each<[string, (p: ReturnType<typeof probed>) => void]>([
    ['the pointer leaves the study', (p) => p.leave()],
    ['it goes over the bent part, which the points are not of', (p) => p.send('move', 's1/bent', [5, 0, 10])],
    ['a press is let go off it', (p) => p.send('up', null, null)]
  ])('takes the label away when %s', async (_what, goes) => {
    const p = probed()
    p.over(5)
    await p.pass()
    const label = p.layer.group.children[0]!
    goes(p)
    expect(p.labels()).toEqual([])
    expect(p.disposed).toEqual([label])
    await p.pass(500)
    expect(p.asked).toHaveLength(1)
  })

  it('keeps the label through a press and a release on the part', async () => {
    const p = probed()
    p.over(5)
    await p.pass()
    p.send('down', 's1/stress', [5, 0, 10])
    p.send('up', 's1/stress', [5, 0, 10])
    expect(p.labels()).toHaveLength(1)
  })

  it('draws nothing for an answer that comes after the pointer has gone, or one still waiting to be asked', async () => {
    let answer!: () => void
    const p = probed(({ point }) => new Promise((done) => (answer = () => done(found(point)))))
    p.over(1)
    await p.pass()
    p.over(2)
    p.leave()
    answer()
    await p.pass(500)
    expect(p.labels()).toEqual([])
    expect(p.asked).toHaveLength(1)
  })

  it('takes the label away over a point with no node near, or when the question fails', async () => {
    let next: () => Promise<ProbeAnswer | null> = async () => found([1, 0, 10])
    const p = probed(() => next())
    p.over(1)
    await p.pass(100)
    next = async () => null
    p.over(2)
    await p.pass(100)
    expect(p.labels()).toEqual([])
    next = async () => found([1, 0, 10])
    p.over(1)
    await p.pass(100)
    next = async () => Promise.reject(new Error('no'))
    p.over(2)
    await p.pass(100)
    expect(p.labels()).toEqual([])
  })

  it('asks nothing while no build is drawn, and drops an answer of a build no longer drawn', async () => {
    let answer!: () => void
    const p = probed(({ point }) => new Promise((done) => (answer = () => done(found(point)))))
    p.drawn.build = null
    p.over(1)
    await p.pass(100)
    expect(p.asked).toEqual([])
    p.drawn.build = 4
    p.over(1)
    await p.pass(100)
    p.drawn.build = 5
    answer()
    await p.pass(100)
    expect(p.labels()).toEqual([])
  })

  it('hears nothing once taken off', async () => {
    const p = probed()
    p.over(1)
    await p.pass()
    p.over(2)
    p.detach()
    await p.pass(500)
    expect(p.listeners.size).toBe(0)
    expect(p.asked).toHaveLength(1)
    expect(p.labels()).toEqual([])
  })
})
