// What a study draws over its part in 3D, in the study's frame, which is the part's: each fixed set as its faces in a
// hatch with its name, each force as an arrow at its faces' centre, each pressure as short arrows on its faces, gravity
// as one arrow at the centre of the part's box, and a marker at the largest stress and at the largest deflection. It
// reads the files of the build its scene says to draw (`faces.json`, `result.json` and, for the box, `probe.bin`), and
// again when the scene says it is another. Arrows are sized by the box, labels and dots in pixels. Under the pointer
// it says the value there (`probe.ts`).

import type { Vec3 } from '@molda/sdk'
import type { Layer, LayerContext, UiHost } from '@molda/sdk/ui'
import type * as Three from 'three'
import type { Result } from '../main/engine'
import type { DrawnFace, FacesFile } from '../main/faces'
import type { ProbeAnswer } from '../main/probe'
import { attachProbe } from './probe'
import { figure } from '../main/words'

/** A force's and gravity's arrow, and a pressure's, as shares of the diagonal of the part's box. */
const ARROW = 0.1
const SHORT_ARROW = 0.05
/** How far apart the lines of a hatch are, as a share of that diagonal, and how much of that each line takes. */
const HATCH_APART = 0.025
const HATCH_LINE = 0.3
/** The most arrows of one face of a pressure, and of the whole of it. */
const FACE_ARROWS = 5
const LOAD_ARROWS = 20
const DOT_PX = 4
const CHIP_FONT_PX = 12
const CHIP_PAD_PX = 5
const CHIP_HEIGHT_PX = 20
/** Over the part, whatever is in front. */
const ON_TOP = 900
/** What gravity pulls along where the build's faces do not say: down, in the part's frame. */
const DOWN: Vec3 = [0, 0, -1]

/** One build of a study, as it is drawn. */
interface Drawing {
  build: number
  faces: FacesFile
  result: Result
  box: { centre: Vec3; diagonal: number }
}

const token = (name: string, otherwise: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || otherwise

/** The second of each is for where the page does not say. */
const colours = () => ({
  accent: token('--accent', '#f5c400'),
  muted: token('--muted', '#6f6a62'),
  ink: token('--ink', '#1d1b18'),
  raised: token('--raised', '#ffffff'),
  line: token('--line-2', '#b9b2a6'),
  font: token('--font-mono', 'monospace')
})

type Colours = ReturnType<typeof colours>

/** The box of the points of `probe.bin`: five little-endian floats a point, of which the first three are where it is. */
function boxOf(probe: ArrayBuffer): Drawing['box'] {
  const view = new DataView(probe)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let at = 0; at + 20 <= view.byteLength; at += 20) {
    for (let axis = 0; axis < 3; axis++) {
      const value = view.getFloat32(at + 4 * axis, true)
      min[axis] = Math.min(min[axis]!, value)
      max[axis] = Math.max(max[axis]!, value)
    }
  }
  if (!(max[0]! >= min[0]!)) throw new Error('probe.bin holds no point')
  return {
    centre: min.map((n, i) => (n + max[i]!) / 2) as Vec3,
    diagonal: Math.hypot(...min.map((n, i) => max[i]! - n))
  }
}

/** The objects of a study, made with the window's three.js. */
function drawer(three: typeof Three, scheme: Colours, { box }: Drawing) {
  const vector = (at: readonly number[]): Three.Vector3 => new three.Vector3(at[0], at[1], at[2])
  const Y = new three.Vector3(0, 1, 0)

  function named(name: string, ...inside: Three.Object3D[]): Three.Group {
    const group = new three.Group()
    group.name = name
    if (inside.length > 0) group.add(...inside)
    return group
  }

  /** Drawn on top, and never picked. */
  function onTop<T extends Three.Object3D>(object: T, order = ON_TOP): T {
    object.renderOrder = order
    object.raycast = () => {}
    return object
  }

  const fill = (colour: string): Three.MeshBasicMaterial => new three.MeshBasicMaterial({ color: colour, transparent: true, depthTest: false, depthWrite: false })

  /** Has an object keep its size on screen: `size` is told the millimetres a pixel is where it is. */
  function inPixels<T extends Three.Object3D>(object: T, size: (mm: number) => void): T {
    const screen = new three.Vector2()
    const here = new three.Vector3()
    object.frustumCulled = false
    // Not seen until it has been sized once.
    object.scale.setScalar(1e-6)
    object.onBeforeRender = (renderer, _scene, camera) => {
      const height = renderer.getSize(screen).y
      if (!height) return
      const flat = camera as Three.OrthographicCamera
      const eye = camera as Three.PerspectiveCamera
      const tall = flat.isOrthographicCamera
        ? (flat.top - flat.bottom) / flat.zoom
        : (2 * object.getWorldPosition(here).distanceTo(eye.position) * Math.tan((eye.fov * Math.PI) / 360)) / eye.zoom
      size(tall / height)
      object.updateMatrixWorld()
    }
    return object
  }

  /** A few words above a point, or hung below it. */
  function chip(text: string, at: Three.Vector3, below = false): Three.Sprite {
    // Roughly what the text takes where there is nothing to measure it with.
    let width = Math.ceil(text.length * CHIP_FONT_PX * 0.62) + 2 * CHIP_PAD_PX
    let map: Three.Texture | null = null
    const canvas = document.createElement('canvas')
    const pen = canvas.getContext('2d')
    if (pen) {
      const font = `${CHIP_FONT_PX}px ${scheme.font}`
      pen.font = font
      width = Math.ceil(pen.measureText(text).width) + 2 * CHIP_PAD_PX
      // Twice the pixels, so that it is sharp on a dense screen.
      canvas.width = width * 2
      canvas.height = CHIP_HEIGHT_PX * 2
      pen.scale(2, 2)
      pen.fillStyle = scheme.raised
      pen.fillRect(0, 0, width, CHIP_HEIGHT_PX)
      pen.strokeStyle = scheme.line
      pen.strokeRect(0.5, 0.5, width - 1, CHIP_HEIGHT_PX - 1)
      pen.font = font
      pen.textBaseline = 'middle'
      pen.fillStyle = scheme.ink
      pen.fillText(text, CHIP_PAD_PX, CHIP_HEIGHT_PX / 2 + 0.5)
      map = new three.CanvasTexture(canvas)
      map.colorSpace = three.SRGBColorSpace
    }
    const sprite = new three.Sprite(new three.SpriteMaterial({ map, color: map ? '#ffffff' : scheme.ink, transparent: true, depthTest: false, depthWrite: false }))
    sprite.name = 'chip'
    sprite.userData = { text }
    sprite.position.copy(at)
    sprite.center.set(0.5, below ? 1.3 : -0.3)
    onTop(sprite, ON_TOP + 1)
    return inPixels(sprite, (mm) => sprite.scale.set(width * mm, CHIP_HEIGHT_PX * mm, 1))
  }

  /** A solid arrow: the accent is a fill alone, so it is no line. */
  function arrow(from: Three.Vector3, to: Three.Vector3): Three.Group {
    const along = to.clone().sub(from)
    const length = along.length()
    along.normalize()
    const head = length * 0.35
    const piece = (geometry: Three.BufferGeometry, centre: number): Three.Mesh => {
      const mesh = onTop(new three.Mesh(geometry, fill(scheme.accent)))
      mesh.position.copy(from).addScaledVector(along, centre)
      mesh.quaternion.setFromUnitVectors(Y, along)
      return mesh
    }
    const group = named(
      'arrow',
      piece(new three.CylinderGeometry(length * 0.045, length * 0.045, length - head, 12), (length - head) / 2),
      piece(new three.ConeGeometry(length * 0.13, head, 16), length - head / 2)
    )
    group.userData = { from: from.toArray(), to: to.toArray() }
    return group
  }

  /** Each triangle of a face's mesh: its corners, its area, its middle, and the way its winding faces. */
  function triangles({ mesh }: DrawnFace) {
    const corner = (i: number): Three.Vector3 => vector(mesh.positions.slice(3 * i, 3 * i + 3))
    return Array.from({ length: Math.floor(mesh.triangles.length / 3) }, (_, t) => {
      const [a, b, c] = [0, 1, 2].map((k) => corner(mesh.triangles[3 * t + k]!)) as [Three.Vector3, Three.Vector3, Three.Vector3]
      const across = b.clone().sub(a).cross(c.clone().sub(a))
      const area = across.length() / 2
      return { area, middle: a.clone().add(b).add(c).divideScalar(3), facing: across.normalize() }
    })
  }

  /** The centre of area of faces taken together; for meshes of no area, the middle of the faces' centres. */
  function centreOf(faces: DrawnFace[]): Three.Vector3 {
    const sum = new three.Vector3()
    let area = 0
    for (const one of faces.flatMap(triangles)) {
      sum.addScaledVector(one.middle, one.area)
      area += one.area
    }
    if (area > 0) return sum.divideScalar(area)
    for (const face of faces) sum.add(vector(face.centre))
    return sum.divideScalar(Math.max(faces.length, 1))
  }

  /** Stripes across a face's mesh, drawn by where each point of it is, so that a mesh needs no map of its own. */
  function hatch(face: DrawnFace): Three.Mesh {
    const geometry = new three.BufferGeometry()
    geometry.setAttribute('position', new three.Float32BufferAttribute(face.mesh.positions, 3))
    geometry.setIndex(face.mesh.triangles)
    const normal = face.normal ? vector(face.normal).normalize() : null
    // Of three ways, the one that lies most along the face, so that its stripes cross it.
    const ways = [vector([1, 0.7, 0.4]), vector([-0.4, 1, 0.7]), vector([0.7, -0.4, 1])].map((way) => way.normalize())
    const way = normal ? ways.reduce((best, one) => (Math.abs(one.dot(normal)) < Math.abs(best.dot(normal)) ? one : best)) : ways[0]!
    if (normal) way.addScaledVector(normal, -way.dot(normal)).normalize()
    const material = new three.ShaderMaterial({
      uniforms: {
        colour: { value: new three.Color(scheme.muted) },
        across: { value: way },
        apart: { value: box.diagonal * HATCH_APART }
      },
      vertexShader: `
varying vec3 vAt;
void main() {
  vAt = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
      fragmentShader: `
uniform vec3 colour;
uniform vec3 across;
uniform float apart;
varying vec3 vAt;
void main() {
  if (fract(dot(vAt, across) / apart) > ${HATCH_LINE}) discard;
  gl_FragColor = vec4(colour, 1.0);
  #include <colorspace_fragment>
}`,
      side: three.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    })
    const mesh = new three.Mesh(geometry, material)
    mesh.name = 'hatch'
    mesh.raycast = () => {}
    return mesh
  }

  function fixed({ name, faces }: FacesFile['fixed'][number]): Three.Group {
    return named(`fixed:${name}`, ...faces.map(hatch), chip(name, centreOf(faces)))
  }

  /**
   * One arrow at the centre of the faces, along the force. One that pushes into a face ends on it, so that it is not
   * inside the part; any other starts there.
   */
  function force(faces: DrawnFace[], along: Three.Vector3): [Three.Group, Three.Vector3] {
    const at = centreOf(faces)
    const facing = faces.reduce((sum, face) => (face.normal ? sum.add(vector(face.normal)) : sum), new three.Vector3())
    const pushes = facing.dot(along) < -1e-9
    const away = at.clone().addScaledVector(along, (pushes ? -1 : 1) * box.diagonal * ARROW)
    return [pushes ? arrow(away, at) : arrow(at, away), away]
  }

  /** Short arrows spread over each face by its area, along its normal: into it, or off it for a pressure under 0. */
  function pressure(faces: DrawnFace[], mpa: number): Array<[Three.Group, Three.Vector3]> {
    const length = box.diagonal * SHORT_ARROW
    const each = Math.max(1, Math.min(FACE_ARROWS, Math.floor(LOAD_ARROWS / Math.max(faces.length, 1))))
    return faces.flatMap((face) => {
      const all = triangles(face).filter((one) => one.area > 0)
      const whole = all.reduce((sum, one) => sum + one.area, 0)
      const chosen = new Set<(typeof all)[number]>()
      let passed = 0
      let next = 0
      for (const one of all) {
        passed += one.area
        while (next < each && passed >= ((next + 0.5) / each) * whole) {
          chosen.add(one)
          next++
        }
      }
      return [...chosen].map((one): [Three.Group, Three.Vector3] => {
        const out = face.normal ? vector(face.normal).normalize() : one.facing
        const away = one.middle.clone().addScaledVector(out, length)
        return [mpa > 0 ? arrow(away, one.middle) : arrow(one.middle, away), away]
      })
    })
  }

  function load({ name, kind, vector: by, mpa, faces }: FacesFile['loads'][number]): Three.Group {
    if (kind === 'pressure') {
      const arrows = pressure(faces, mpa ?? 0)
      const group = named(`pressure:${name}`, ...arrows.map(([one]) => one))
      if (arrows[0]) group.add(chip(`${mpa} MPa`, arrows[0][1]))
      return group
    }
    if (kind === 'gravity') {
      const from = vector(box.centre)
      const to = from.clone().addScaledVector(vector(by ?? DOWN).normalize(), box.diagonal * ARROW)
      return named(`gravity:${name}`, arrow(from, to), chip('Gravity', to))
    }
    const [drawn, away] = force(faces, vector(by ?? DOWN).normalize())
    return named(`force:${name}`, drawn, chip(`${figure(Math.hypot(...(by ?? DOWN)))} N`, away))
  }

  function marker(name: string, at: Vec3, words: string, below = false): Three.Group {
    const dot = onTop(new three.Mesh(new three.SphereGeometry(1, 16, 12), fill(scheme.ink)))
    dot.name = 'dot'
    dot.position.set(...at)
    return named(
      `marker:${name}`,
      inPixels(dot, (mm) => dot.scale.setScalar(DOT_PX * mm)),
      chip(words, vector(at), below)
    )
  }

  return { fixed, load, marker, label: (text: string, at: Vec3): Three.Sprite => chip(text, vector(at)) }
}

function objects(three: typeof Three, drawing: Drawing): Three.Object3D[] {
  const { fixed, load, marker } = drawer(three, colours(), drawing)
  const { faces, result } = drawing
  const stress = result.governs === 'von Mises' ? 'stress' : result.governs
  return [
    ...faces.fixed.map(fixed),
    ...faces.loads.map(load),
    marker('stress', result.stress.at, `Largest ${stress} ${figure(result.stress.max_mpa)} MPa`),
    // Below its point: the two may be at one.
    marker('deflection', result.deflection.at, `Largest deflection ${figure(result.deflection.max_mm)} mm`, true)
  ]
}

function dispose(object: Three.Object3D): void {
  object.traverse((one) => {
    const { geometry, material, isSprite } = one as Three.Mesh & { isSprite?: boolean }
    // A sprite's geometry is three.js's own, shared by every sprite.
    if (!isSprite) geometry?.dispose()
    for (const made of Array.isArray(material) ? material : material ? [material] : []) {
      ;(made as Three.SpriteMaterial).map?.dispose()
      made.dispose()
    }
  })
}

function clear(group: Three.Group): void {
  for (const child of [...group.children]) {
    dispose(child)
    group.remove(child)
  }
}

export function createLayer(host: UiHost): (layer: Layer, ctx: LayerContext) => () => void {
  /**
   * What was last drawn of each study, by project and item. The next scene of it starts with that: a scene a picture is
   * taken of does not wait for what a layer reads.
   */
  const last = new Map<string, Drawing>()

  return (layer, ctx) => {
    const { project, item } = ctx
    const key = `${project.id} ${item.id}`
    const kept = last.get(key)
    // Another build's would be drawn as this one's, as in a side of Compare.
    let held = kept && kept.build === ctx.build?.number ? kept : null
    let live = true
    let asked = 0

    function draw(): void {
      clear(layer.group)
      if (held) layer.group.add(...objects(host.scene.three, held))
      layer.redraw()
    }

    function hold(drawing: Drawing | null): void {
      held = drawing
      if (drawing) last.set(key, drawing)
      else last.delete(key)
      draw()
    }

    async function file(build: number, name: string): Promise<Response> {
      const answer = await fetch(host.builds.url(project, item.id, build, name))
      if (!answer.ok) throw new Error(`limite: ${name} of ${item.id} #${build} is not there`)
      return answer
    }

    async function read(): Promise<void> {
      const turn = ++asked
      const current = (): boolean => live && turn === asked
      const build = ctx.build?.number
      if (build === undefined) return hold(null)
      if (held?.build === build) return
      try {
        const [faces, result, box] = await Promise.all([
          file(build, 'faces.json').then((answer) => answer.json() as Promise<FacesFile>),
          file(build, 'result.json').then((answer) => answer.json() as Promise<Result>),
          file(build, 'probe.bin').then(async (answer) => boxOf(await answer.arrayBuffer()))
        ])
        if (current()) hold({ build, faces, result, box })
      } catch (e) {
        // What cannot be read is not drawn, and nothing of an older build is left as if it were this one.
        console.error(e)
        if (current()) hold(null)
      }
    }

    const theme = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
    theme?.addEventListener('change', draw)
    const off = ctx.onBuild(() => void read())
    if (held) draw()
    // A canvas draws with what has loaded and asks for nothing, so the labels are drawn again once their face is there.
    void document.fonts?.load(`${CHIP_FONT_PX}px ${colours().font}`).then(
      () => {
        if (live && held) draw()
      },
      () => {}
    )
    void read()
    const unprobe = attachProbe(layer, {
      study: item.id,
      build: () => held?.build ?? null,
      ask: (body) => host.call<ProbeAnswer | null>('probe', body),
      // Asked for with a build drawn alone.
      label: (text, at) => drawer(host.scene.three, colours(), held!).label(text, at),
      dispose
    })
    return () => {
      live = false
      unprobe()
      off()
      theme?.removeEventListener('change', draw)
      clear(layer.group)
    }
  }
}

export function registerLayer(host: UiHost): void {
  host.scene.layers.register('study', { attach: createLayer(host) })
}
