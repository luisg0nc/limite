// A check by hand against the real engine, which no test and no CI job runs: a steel cantilever is meshed by gmsh and
// solved by CalculiX through limite's `engine.ts`, and what it answers and writes is held to beam theory and to what the
// app draws. CalculiX has to be on PATH.
//
// The environment is made first, in the checkout, with uv's cache under the system's temporary folder. From the
// repository root:
//
//   export UV_CACHE_DIR=<a folder under the temporary folder>
//   export UV_PROJECT_ENVIRONMENT="$PWD/toolkits/limite/engine/.venv"
//   uv sync --frozen --no-install-project --project toolkits/limite/engine
//   node toolkits/limite/test/real-solve.mjs
//
// With a folder as its argument, the solve's `study.glb`, `study.refs.json` and `probe.bin` are copied there.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build as bundle } from 'esbuild'

const toolkit = fileURLToPath(new URL('..', import.meta.url))
const project = join(toolkit, 'engine')
const environment = process.env.UV_PROJECT_ENVIRONMENT
assert(environment, 'set UV_PROJECT_ENVIRONMENT to the environment made for this check')
const keep = process.argv[2]

const work = await mkdtemp(join(tmpdir(), 'molda-real-solve-'))

/** In place of the app's `host.engine`: `python` answers as it does with `sync: false`, and `start` runs an engine
 * that leads a process group of its own. */
const host = {
  toolkit: { dir: toolkit },
  engine: {
    python: ({ module, args = [] }) => ({
      command: ['uv', 'run', '--no-sync', '--project', project, 'python', '-m', module, ...args],
      env: { UV_PROJECT_ENVIRONMENT: environment, PYTHONPATH: join(project, 'src'), UV_OFFLINE: '1' }
    }),
    start({ command: [file, ...args], cwd = work, env }) {
      const child = spawn(file, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: 'pipe' })
      let tail = ''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (text) => (tail = (tail + text).split('\n').slice(-201).join('\n')))
      const exited = new Promise((done) => child.once('close', (code, signal) => done({ code, signal })))
      return {
        stdin: child.stdin,
        stdout: child.stdout,
        stderrTail: () => tail,
        exited,
        async dispose() {
          // The group this started, and no other.
          if (child.exitCode === null && child.signalCode === null && child.pid > 1) process.kill(-child.pid, 'SIGKILL')
          await exited
        }
      }
    }
  }
}

try {
  const outfile = join(work, 'engine.mjs')
  await bundle({ bundle: true, format: 'esm', platform: 'node', logLevel: 'warning', entryPoints: [join(toolkit, 'main', 'engine.ts')], outfile })
  const { engineOf } = await import(pathToFileURL(outfile).href)
  const engine = engineOf(host)
  const never = new AbortController().signal

  console.log('ping:', JSON.stringify(await engine.ping(never)))
  const versions = await engine.versions(never)
  console.log('versions:', JSON.stringify(versions))
  assert(versions.gmsh && versions.ccx, 'gmsh and CalculiX are both needed')
  const { materials } = await engine.materials(never)
  const steel = materials.find((one) => one.name === 'steel S235')

  // The beam, 100 x 10 x 10 mm from the origin, made by the environment's own gmsh.
  await writeFile(join(work, 'beam.geo'), 'SetFactory("OpenCASCADE");\nBox(1) = {0, 0, 0, 100, 10, 10};\n')
  const python = join(environment, 'bin', 'python')
  const made = spawnSync(python, [join(environment, 'bin', 'gmsh'), 'beam.geo', '-0', '-o', 'beam.step', '-format', 'step'], { cwd: work, encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)

  const end = (x, towards) => ({ type: 'plane', area: 100, centre: [x, 5, 5], normal: [towards, 0, 0] })
  const out = join(work, 'out')
  await mkdir(out)
  const job = join(out, 'job.json')
  await writeFile(
    job,
    JSON.stringify({
      protocol: 1,
      step: join(work, 'beam.step'),
      faces: { 'beam/body/F1': end(0, -1), 'beam/body/F2': end(100, 1) },
      fixed: [{ name: 'wall', faces: ['beam/body/F1'] }],
      loads: [{ name: 'tip', force_n: [0, 0, -100], faces: ['beam/body/F2'] }],
      // The numbers of beam theory below, not the table's, with the table's density and limit.
      material: { name: steel.name, kind: 'even', e_mpa: 210000, poisson: 0.3, density: steel.density, limit_mpa: steel.limit_mpa, limit_is: steel.limit_is },
      mesh: { size_mm: 2, most_elements: 200000 },
      threads: Math.min(8, Math.max(1, Math.floor(availableParallelism() / 2))),
      run_s: 540
    })
  )

  const stages = []
  const result = await engine.solve(job, out, (one) => {
    stages.push(one.stage)
    console.log(`  ${one.stage}: ${one.line}`)
  }, never)
  assert.deepEqual([...new Set(stages)], ['mesh', 'deck', 'solve', 'read', 'draw'])
  console.log(`mesh: ${result.mesh.elements} elements in ${result.mesh.seconds} s; solved in ${result.solve.seconds} s on ${result.solve.threads} threads`)

  // P L³ / (3 E I), and M c / I at mid-span.
  console.log(`deflection ${result.deflection.max_mm.toFixed(4)} mm (beam theory 0.1905); largest von Mises ${result.stress.max_mpa.toFixed(1)} MPa at ${result.stress.at}`)
  assert(Math.abs(result.deflection.max_mm / 0.1905 - 1) < 0.05, 'the deflection is not within 5 % of beam theory')
  const probe = await readFile(join(out, 'probe.bin'))
  let nearest
  for (let at = 0; at < probe.length; at += 20) {
    const [x, y, z, mises] = [0, 4, 8, 12].map((by) => probe.readFloatLE(at + by))
    const away = Math.hypot(x - 50, y - 5)
    if (Math.abs(z - 10) < 1e-4 && (!nearest || away < nearest.away)) nearest = { away, mises }
  }
  console.log(`von Mises on top at mid-span: ${nearest.mises.toFixed(2)} MPa (beam theory 30)`)
  assert(Math.abs(nearest.mises / 30 - 1) < 0.1, 'the stress at mid-span is not within 10 % of beam theory')

  assert.deepEqual((await readdir(out)).sort(), ['job.json', 'probe.bin', 'result.json', 'run.log', 'study.glb', 'study.refs.json'])
  assert.deepEqual(JSON.parse(await readFile(join(out, 'result.json'), 'utf8')), result)
  const glb = await readFile(join(out, 'study.glb'))
  assert.equal(glb.toString('latin1', 0, 4), 'glTF')
  assert.equal(glb.readUInt32LE(8), glb.length, 'the length in the header')
  const document = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)))
  assert.deepEqual(document.nodes.map((node) => node.name), ['stress', 'bent'])
  console.log(`study.glb ${glb.length} bytes, probe.bin ${probe.length / 20} surface nodes, drawn ${result.drawn_scale.toFixed(1)} times as bent`)

  if (keep) {
    await mkdir(keep, { recursive: true })
    for (const name of ['study.glb', 'study.refs.json', 'probe.bin']) await copyFile(join(out, name), join(keep, name))
    console.log(`kept in ${keep}`)
  }
  console.log('ok')
} finally {
  await rm(work, { recursive: true, force: true })
}
