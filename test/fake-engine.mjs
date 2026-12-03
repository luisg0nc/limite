// Stands in for limite's engine in tests: `python -m limite_kernel <op> [args]`, one process for each op, one JSON
// object to a line on stdout (the run protocol, protocol 1, of engine/README.md). It needs neither gmsh nor CalculiX.
//
//   ping       who the engine is
//   versions   gmsh's and CalculiX's versions, and why one is not there
//   materials  a table of its own, whose numbers are for tests
//   solve --job <file> --out <dir>
//              stage lines `mesh`, `solve` at 0.5 and `draw`, then the end line. It copies fixtures/solved/ into `out`
//              and writes result.json there. As the engine, it writes nothing outside `out`.
//
// What a solve answers is no solve at all, but rules a test can work out by hand. With F, in newtons, the total force of
// the job: stress.max_mpa = 0.25 F, deflection.max_mm = 0.001 F, factor = limit / stress.max_mpa, both at [50, 0, 10].
// F adds the length of each load's force_n, a pressure's size times the area of its faces, and 1 N for gravity. The limit
// is the material's `limit_mpa`. A `layered` material is held to the pull between its layers (`layers.pull_z_mpa`),
// which governs, and the result is an estimate. mises_max_mpa is stress.max_mpa, and 1.5 times it for a layered one,
// whose governing stress is then not the von Mises its colours are of.
//
// Switches:
//   FAKE_LIMITE_LOG=<file>      each run adds one line: {"argv": [...], "pid": n}, with "job" for a solve
//   FAKE_LIMITE_DELAY_MS=<ms>   how long a solve takes, in its `solve` stage
//   FAKE_LIMITE_FAIL=mesh|face|too_big|solve   a solve ends in that failure, with exit 1
//   FAKE_LIMITE_HANG=solve      a solve never leaves its `solve` stage, until its process is ended or its input closes
//   FAKE_LIMITE_VERSIONS=no-gmsh|no-ccx        that program is not there

import { appendFileSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOLVED = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'solved')
const FILES = ['study.glb', 'study.refs.json', 'probe.bin']
const env = process.env
const argv = process.argv.slice(2)

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const GMSH = '4.15.0'
const CCX = '2.21'
const NO_GMSH = 'gmsh: error while loading shared libraries: libGLU.so.1: cannot open shared object file: No such file or directory'
const NO_CCX = 'No ccx or ccx_2.* was found on PATH.'

const SOURCE = "A number for tests, from limite's stand-in engine."
const material = (name, kind, e_mpa, poisson, density, limit_mpa, more = {}) => ({
  name, aliases: [], kind, e_mpa, poisson, density, limit_mpa, limit_is: 'yield', ...more, source: SOURCE
})
const plastic = (name, e_mpa, density, limit_mpa, more = {}) =>
  material(name, 'plastic', e_mpa, 0.38, density, limit_mpa, {
    layers: { e_z_mpa: e_mpa * 0.8, pull_z_mpa: limit_mpa / 2, shear_z_mpa: limit_mpa * 0.4 },
    ...more
  })
const metal = (name, e_mpa, density, limit_mpa) => material(name, 'metal', e_mpa, 0.3, density, limit_mpa)
const MATERIALS = {
  format: 1,
  materials: [
    plastic('PLA', 3300, 1.24e-9, 55),
    plastic('PETG', 2100, 1.27e-9, 50, { aliases: ['PET-G'] }),
    plastic('ABS', 2200, 1.04e-9, 40),
    plastic('ASA', 2200, 1.07e-9, 42),
    plastic('PA12', 1600, 1.01e-9, 45),
    plastic('PC', 2300, 1.2e-9, 60),
    metal('aluminium 6061-T6', 68900, 2.7e-9, 276),
    metal('aluminium 6082-T6', 70000, 2.7e-9, 250),
    metal('steel S235', 210000, 7.85e-9, 235),
    metal('steel S355', 210000, 7.85e-9, 355),
    metal('stainless 304', 193000, 8e-9, 215),
    metal('stainless 316', 193000, 8e-9, 205)
  ]
}

/** From dark blue to light yellow, rising in lightness, so that it reads without telling red from green. */
const RAMP = ['#00224e', '#123570', '#3b496c', '#575d6d', '#707173', '#8a8678', '#a59c74', '#c3b369', '#fee838'].map(
  (colour, i) => ({ at: i / 8, colour })
)

/** The end line of each failure `FAKE_LIMITE_FAIL` asks for. */
const FAILURES = {
  mesh: () => ({ code: 'mesh', stage: 'mesh', message: "gmsh: Error: No volume to mesh. Try mesh_mm 1.0, or check the part with torno's checks" }),
  face: (job) => ({ code: 'face', stage: 'mesh', message: `${Object.keys(job.faces)[0]} matches no surface of the mesh` }),
  too_big: () => ({ code: 'too_big', stage: 'mesh', message: 'The mesh has 312 000 elements, past the 200 000 a study may solve: set mesh_mm to 2.5 or more' }),
  solve: () => ({ code: 'solve', stage: 'solve', message: '*ERROR in e_c3d: nonpositive jacobian determinant in element 12' })
}

function totalForce(job) {
  const area = (ref) => job.faces[ref]?.area ?? 0
  return job.loads.reduce((total, load) => {
    if (load.force_n) return total + Math.hypot(...load.force_n)
    if (load.pressure_mpa !== undefined) return total + Math.abs(load.pressure_mpa) * load.faces.reduce((sum, ref) => sum + area(ref), 0)
    return total + 1
  }, 0)
}

const AXES = { '1,0,0': '+x', '-1,0,0': '-x', '0,1,0': '+y', '0,-1,0': '-y', '0,0,1': '+z', '0,0,-1': '-z' }

function resultOf(job) {
  const force = totalForce(job)
  const stress = 0.25 * force
  const deflection = 0.001 * force
  const { material: made } = job
  const layered = made.kind === 'layered'
  const limit = layered ? made.layers.pull_z_mpa : made.limit_mpa
  const points = readFileSync(join(SOLVED, 'probe.bin')).byteLength / 20
  return {
    protocol: 1,
    mesh: { nodes: points, elements: 1000, size_mm: job.mesh.size_mm, seconds: 1 },
    solve: { seconds: 1, threads: job.threads },
    stress: { max_mpa: stress, at: [50, 0, 10] },
    mises_max_mpa: layered ? 1.5 * stress : stress,
    deflection: { max_mm: deflection, at: [50, 0, 10] },
    limit: { mpa: limit, is: made.limit_is },
    factor: limit / stress,
    governs: layered ? 'pull between layers' : 'von Mises',
    estimate: layered
      ? `printed in layers, ${AXES[made.down.join()] ?? `(${made.down.join(', ')})`} on the bed; layer strengths are typical values for ${made.name}, not of this printer${
          made.print ? `; infill ${made.print.infill.percent}% ${made.print.infill.pattern} taken as an even, weaker core` : ''
        }`
      : null,
    // The largest deflection is drawn as 5 % of the box diagonal of the fixture's 100 x 10 x 10 mm beam.
    drawn_scale: Math.max(1, (0.05 * Math.hypot(100, 10, 10)) / deflection),
    ramp: RAMP,
    faces: Object.fromEntries(Object.keys(job.faces).map((ref, i) => [ref, { surface: i + 1 }]))
  }
}

async function solve(job, out) {
  const stage = (name, line, fraction) => send({ event: 'stage', stage: name, line, ...(fraction === undefined ? {} : { fraction }) })
  const fail = (code) => {
    send({ ok: false, error: FAILURES[code](job) })
    process.exitCode = 1
  }
  const asked = env.FAKE_LIMITE_FAIL
  stage('mesh', 'Meshing')
  if (asked && asked !== 'solve') return fail(asked)
  stage('solve', 'Solving', 0.5)
  if (env.FAKE_LIMITE_DELAY_MS) await sleep(Number(env.FAKE_LIMITE_DELAY_MS))
  if (env.FAKE_LIMITE_HANG === 'solve') await new Promise(() => setInterval(() => {}, 60_000))
  if (asked === 'solve') return fail(asked)
  stage('draw', 'Drawing')
  for (const name of FILES) copyFileSync(join(SOLVED, name), join(out, name))
  const result = resultOf(job)
  writeFileSync(join(out, 'result.json'), `${JSON.stringify(result)}\n`)
  send({ ok: true, result })
}

const option = (name) => argv[argv.indexOf(name) + 1]

async function run() {
  const [op] = argv
  const job = op === 'solve' ? JSON.parse(readFileSync(option('--job'), 'utf8')) : undefined
  if (env.FAKE_LIMITE_LOG) appendFileSync(env.FAKE_LIMITE_LOG, `${JSON.stringify({ argv, pid: process.pid, ...(job ? { job } : {}) })}\n`)
  if (op === 'ping') return send({ engine: 'limite-kernel', version: '0.1.0', protocol: 1 })
  if (op === 'versions') {
    const missing = env.FAKE_LIMITE_VERSIONS
    return send({
      gmsh: missing === 'no-gmsh' ? null : GMSH,
      ccx: missing === 'no-ccx' ? null : CCX,
      problems: { ...(missing === 'no-gmsh' ? { gmsh: NO_GMSH } : {}), ...(missing === 'no-ccx' ? { ccx: NO_CCX } : {}) }
    })
  }
  if (op === 'materials') return send(MATERIALS)
  if (op === 'solve') return solve(job, option('--out'))
  throw new Error(`unknown op ${op}`)
}

// Its input closes when whoever started it has gone: it goes too.
process.stdin.on('end', () => process.exit(1))
process.stdin.resume()
try {
  await run()
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
  process.exitCode = 1
}
process.stdin.destroy()
