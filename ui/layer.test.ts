// @vitest-environment jsdom
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLayer } from './layer'
import { DIAGONAL, type Pointed, uiRig as bareRig } from './testUi'

function uiRig() {
  const rig = bareRig()
  vi.stubGlobal('fetch', rig.fetch)
  return rig
}

// jsdom draws on no canvas, and says so at length when asked for one.
beforeEach(() => vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Rig = ReturnType<typeof uiRig>

async function drawn(rig: Rig = uiRig(), attach = createLayer(rig.host)) {
  const at = rig.attach(attach)
  await vi.waitFor(() => expect(at.group.children.length).toBeGreaterThan(0))
  return { ...at, rig }
}

const named = (group: THREE.Object3D, name: string): THREE.Object3D => {
  const found = group.getObjectByName(name)
  if (!found) throw new Error(`nothing is named ${name}`)
  return found
}

const labels = (group: THREE.Object3D): string[] => {
  const found: string[] = []
  group.traverse((one) => {
    if (one.name === 'chip') found.push(one.userData.text as string)
  })
  return found
}

const boxOf = (object: THREE.Object3D): THREE.Box3 => {
  object.updateWorldMatrix(true, true)
  return new THREE.Box3().setFromObject(object, true)
}

const shaftAndHead = (arrow: THREE.Object3D): THREE.Mesh[] => arrow.children.filter((one): one is THREE.Mesh => (one as THREE.Mesh).isMesh)

describe('what holds the part', () => {
  it("draws a fixed set's faces in a hatch, with its name", async () => {
    const { group } = await drawn()
    const wall = named(group, 'fixed:wall')
    const hatch = named(wall, 'hatch') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    expect(hatch.material.fragmentShader).toContain('discard')
    expect(hatch.material.polygonOffset).toBe(true)
    expect(boxOf(hatch).min.toArray()).toEqual([0, 0, 0])
    expect(boxOf(hatch).max.toArray()).toEqual([0, 10, 10])
    expect(labels(wall)).toEqual(['wall'])
  })
})

describe('what pushes on it', () => {
  it("draws a force as an arrow at its faces' centre, along it, a tenth of the box's diagonal long, with its size", async () => {
    const { group } = await drawn()
    const hook = named(group, 'force:hook')
    const box = boxOf(named(hook, 'arrow'))
    // Down from the centre of the end face, which it runs along.
    expect(box.max.z).toBeCloseTo(5, 4)
    expect(box.min.z).toBeCloseTo(5 - DIAGONAL / 10, 4)
    expect((box.min.x + box.max.x) / 2).toBeCloseTo(100, 4)
    expect((box.min.y + box.max.y) / 2).toBeCloseTo(5, 4)
    expect(labels(hook)).toEqual(['200 N'])
  })

  it('ends a force that pushes into a face on that face, and starts one that pulls off it there', async () => {
    const rig = uiRig()
    rig.faces.loads[0]!.vector = [-30, 0, -40]
    const pushed = boxOf(named((await drawn(rig)).group, 'force:hook'))
    // Its tip is on the face, so all of it but the head's width is outside the part.
    expect(pushed.max.x).toBeCloseTo(100 + 0.6 * (DIAGONAL / 10), 0)
    expect(labels((await drawn(rig)).group)).toContain('50 N')
    rig.faces.loads[0]!.vector = [200, 0, 0]
    const pulled = boxOf(named(named((await drawn(rig)).group, 'force:hook'), 'arrow'))
    expect(pulled.min.x).toBeCloseTo(100, 4)
    expect(pulled.max.x).toBeCloseTo(100 + DIAGONAL / 10, 4)
  })

  it("draws a pressure as short arrows into the face along its normal, with its size", async () => {
    const { group } = await drawn()
    const weight = named(group, 'pressure:weight')
    const arrows = weight.children.filter((one) => one.name === 'arrow')
    expect(arrows.length).toBeGreaterThan(1)
    for (const arrow of arrows) {
      const box = boxOf(arrow)
      expect(box.min.z).toBeCloseTo(10, 4)
      expect(box.max.z).toBeCloseTo(10 + DIAGONAL / 20, 4)
    }
    expect(labels(weight)).toEqual(['0.05 MPa'])
  })

  it('draws a pressure under 0 off the face', async () => {
    const rig = uiRig()
    rig.faces.loads[1]!.mpa = -0.05
    const { group } = await drawn(rig)
    const arrow = named(named(group, 'pressure:weight'), 'arrow')
    expect(arrow.userData.from[2]).toBeCloseTo(10, 4)
    expect(arrow.userData.to[2]).toBeCloseTo(10 + DIAGONAL / 20, 4)
    expect(labels(named(group, 'pressure:weight'))).toEqual(['-0.05 MPa'])
  })

  it("draws gravity as one arrow down from the box's centre", async () => {
    const { group } = await drawn()
    const own = named(group, 'gravity:own')
    const arrow = named(own, 'arrow')
    expect(arrow.userData.from).toEqual([50, 5, 5])
    expect(arrow.userData.to[2]).toBeCloseTo(5 - DIAGONAL / 10, 4)
    expect(labels(own)).toEqual(['Gravity'])
  })

  it("fills the arrows with the accent, which is never a line or a chip's text", async () => {
    document.documentElement.style.setProperty('--accent', '#ff0000')
    const { group } = await drawn()
    for (const mesh of shaftAndHead(named(named(group, 'force:hook'), 'arrow'))) {
      expect((mesh.material as THREE.MeshBasicMaterial).color.getHexString()).toBe('ff0000')
    }
    document.documentElement.removeAttribute('style')
  })
})

describe('what the solve found', () => {
  it('marks the largest stress and the largest deflection where they are, each with its value', async () => {
    const { group } = await drawn()
    const stress = named(group, 'marker:stress')
    const deflection = named(group, 'marker:deflection')
    expect(named(stress, 'dot').position.toArray()).toEqual([0, 5, 10])
    expect(named(deflection, 'dot').position.toArray()).toEqual([100, 5, 0])
    expect(labels(stress)).toEqual(['Largest stress 9.6 MPa'])
    expect(labels(deflection)).toEqual(['Largest deflection 0.191 mm'])
  })

  it('hangs the two labels on either side of their points, so that both read where the two are at one', async () => {
    const rig = uiRig()
    rig.result.deflection.at = [...rig.result.stress.at]
    const { group } = await drawn(rig)
    const sits = (name: string): number => (named(named(group, name), 'chip') as THREE.Sprite).center.y
    expect(sits('marker:stress')).toBeLessThan(0)
    expect(sits('marker:deflection')).toBeGreaterThan(1)
  })

  it('names what governs where that is not von Mises', async () => {
    const rig = uiRig()
    rig.result.governs = 'pull between layers'
    const { group } = await drawn(rig)
    expect(labels(named(group, 'marker:stress'))).toEqual(['Largest pull between layers 9.6 MPa'])
  })
})

describe('the build it is of', () => {
  it('draws nothing with no build, and reads no file', async () => {
    const rig = uiRig()
    rig.build = null
    const { group } = rig.attach(createLayer(rig.host))
    await new Promise((resolve) => setTimeout(resolve))
    expect(group.children).toEqual([])
    expect(rig.fetched).toEqual([])
  })

  it("is the one its scene says, as a side of Compare's, and asks the main side nothing to draw it", async () => {
    const rig = uiRig()
    rig.build = 2
    await drawn(rig)
    expect(rig.fetched).toEqual(['2/faces.json', '2/result.json', '2/probe.bin'])
    expect(rig.calls).toEqual([])
  })

  it('is drawn again for a new build, and cleared when there is none', async () => {
    const { group, rig } = await drawn()
    rig.faces.fixed[0]!.name = 'clamp'
    rig.built(5)
    await vi.waitFor(() => expect(labels(group)).toContain('clamp'))
    expect(labels(group)).not.toContain('wall')
    rig.built(null)
    await vi.waitFor(() => expect(group.children).toEqual([]))
    expect(rig.redraws).toBeGreaterThanOrEqual(3)
  })

  it('draws a build whose file cannot be read as nothing', async () => {
    const { group, rig } = await drawn()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    rig.gone.add('faces.json')
    rig.built(5)
    await vi.waitFor(() => expect(group.children).toEqual([]))
  })

  it('starts the next scene with what was last drawn, which a picture does not wait for', async () => {
    const rig = uiRig()
    const attach = createLayer(rig.host)
    ;(await drawn(rig, attach)).detach()
    expect(labels(rig.attach(attach).group)).toContain('wall')
  })

  it('starts a scene of another build with nothing of the one drawn last', async () => {
    const rig = uiRig()
    const attach = createLayer(rig.host)
    ;(await drawn(rig, attach)).detach()
    rig.build = 2
    expect(rig.attach(attach).group.children).toEqual([])
  })

  it("draws its labels again once their face has loaded, which a canvas does not wait for", async () => {
    let arrive!: () => void
    const load = vi.fn(() => new Promise<void>((done) => (arrive = done)))
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } })
    try {
      const { group, rig } = await drawn()
      const before = named(group, 'chip')
      const redraws = rig.redraws
      arrive()
      await vi.waitFor(() => expect(rig.redraws).toBeGreaterThan(redraws))
      expect(named(group, 'chip')).not.toBe(before)
      expect(load).toHaveBeenCalledWith(expect.stringMatching(/^12px /))
    } finally {
      delete (document as { fonts?: unknown }).fonts
    }
  })

  it('takes all it drew and heard with it when it goes', async () => {
    const { group, detach, rig } = await drawn()
    const hatch = named(group, 'hatch') as THREE.Mesh
    const disposed = vi.fn()
    hatch.geometry.addEventListener('dispose', disposed)
    detach()
    expect(group.children).toEqual([])
    expect(disposed).toHaveBeenCalled()
    expect(rig.listening()).toBe(0)
  })
})

describe('the probe', () => {
  const over: Pointed = { type: 'move', ref: 's1/stress', point: [50.2, 5, 10] }

  it('asks of the drawn build under the pointer, and draws the answer as a label at the node until the pointer leaves', async () => {
    const { group, rig } = await drawn()
    rig.probe = { point: [50, 5, 10], mpa: 12.4, mm: 0.31, distance: 0.2 }
    rig.point(over)
    await vi.waitFor(() => expect(labels(group)).toContain('12.4 MPa, 0.31 mm'))
    expect(rig.calls.at(-1)).toEqual(['probe', { study: 's1', build: 4, point: [50.2, 5, 10] }])
    const chip = group.children.find((one) => one.userData.text === '12.4 MPa, 0.31 mm')!
    expect(chip.position.toArray()).toEqual([50, 5, 10])
    const redraws = rig.redraws
    rig.point({ type: 'move', ref: null, point: null })
    expect(labels(group)).not.toContain('12.4 MPa, 0.31 mm')
    expect(rig.redraws).toBeGreaterThan(redraws)
    // The rest is as it was.
    expect(labels(group)).toContain('wall')
  })

  it('asks nothing before a build is drawn', async () => {
    const rig = uiRig()
    rig.build = null
    rig.attach(createLayer(rig.host))
    rig.point(over)
    expect(rig.calls).toEqual([])
  })
})
