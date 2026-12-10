// A check by hand against the real engine, which no unit test and not the CI workflow runs: a steel cantilever is
// meshed by gmsh and solved by CalculiX through limite's `engine.ts`, and what it answers and writes is held to beam
// theory and to what the app draws. CalculiX has to be on PATH, or in the engine's image.
//
// On this computer the environment is made first, in the checkout, with uv's cache under the system's temporary folder.
// From the repository root:
//
//   export UV_CACHE_DIR=<a folder under the temporary folder>
//   export UV_PROJECT_ENVIRONMENT="$PWD/toolkits/limite/engine/.venv"
//   uv sync --frozen --no-install-project --project toolkits/limite/engine
//   node toolkits/limite/test/real-solve.mjs
//
// With `--image <image>` the engine runs in that image, with Docker or with Podman (`LIMITE_RUNTIME=podman`), as MOLDA
// runs it: one container for each operation, as you, with no network, the toolkit and the project read-only, the study's
// own folder read-write and each of them at the same path inside. It needs no environment and no CalculiX here.
//
// With a folder as an argument, the solve's `study.glb`, `study.refs.json` and `probe.bin` are copied there.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build as bundle } from 'esbuild'

const toolkit = resolve(fileURLToPath(new URL('..', import.meta.url)))
const project = join(toolkit, 'engine')

/** The Python of the image's environment, where MOLDA's guide says it is. */
export const IMAGE_PYTHON = '/opt/venv/bin/python'
export const USAGE = 'usage: node test/real-solve.mjs [--image <image>] [<folder to keep the drawing in>]'

/** What a command line asks for; throws an Error that says what is wrong. */
export function parseArgs(argv) {
  const options = { keep: null, image: null }
  for (let at = 0; at < argv.length; at++) {
    const name = argv[at]
    if (name === '--image') {
      const image = argv[++at]
      if (image === undefined || image.startsWith('-')) throw new Error(`--image needs an image. ${USAGE}`)
      options.image = image
    } else if (name.startsWith('-') || options.keep !== null) throw new Error(`Unknown argument ${name}. ${USAGE}`)
    else options.keep = resolve(name)
  }
  return options
}

/**
 * The command line of one run of the engine's image, as MOLDA makes it: removed when it ends, its input kept open, a
 * small init to pass a signal on, never a pull, the person's user (kept by Podman), no network, each folder at its own
 * path and the environment whole. Pure.
 */
export function containerRun({ runtime, image, name, user, mounts, env, workdir, command }) {
  return [
    runtime, 'run', '--rm', '-i', '--init', '--pull', 'never', '--name', name,
    ...(runtime === 'podman' ? ['--userns=keep-id'] : ['--user', `${user.uid}:${user.gid}`]),
    '--network', 'none',
    '--security-opt', 'label=disable',
    ...mounts.flatMap(({ path, mode }) => ['-v', `${path}:${path}:${mode}`]),
    ...Object.keys(env).sort().flatMap((key) => ['-e', `${key}=${env[key]}`]),
    '--workdir', workdir,
    image,
    ...command
  ]
}

let runs = 0
const containerName = () => `limite-real-solve-${process.pid}-${++runs}`

/**
 * In place of the app's `host.engine`: `python` answers as it does with `sync: false`, and `start` runs an engine that
 * leads a process group of its own. With `image`, both are as MOLDA's in a container: the image's Python, one container
 * a process, and a container that outlives its client is killed by its name.
 */
function hostOf({ environment, image, work }) {
  return {
    toolkit: { dir: toolkit },
    engine: {
      python: ({ module, args = [] }) =>
        image
          ? { command: [IMAGE_PYTHON, '-m', module, ...args], env: { HOME: image.home, PYTHONPATH: join(project, 'src') } }
          : {
              command: ['uv', 'run', '--no-sync', '--project', project, 'python', '-m', module, ...args],
              env: { UV_PROJECT_ENVIRONMENT: environment, PYTHONPATH: join(project, 'src'), UV_OFFLINE: '1' }
            },
      start({ command: whole, cwd = work, env }) {
        const name = image ? containerName() : null
        const [file, ...args] = image ? containerRun({ ...image, name, env, workdir: cwd, command: whole }) : whole
        const child = spawn(file, args, { cwd, env: image ? process.env : { ...process.env, ...env }, detached: true, stdio: 'pipe' })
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
            // The group this started, and no other. Ending the client does not end its container, which is by name.
            if (child.exitCode === null && child.signalCode === null && child.pid > 1) {
              if (name) spawnSync(image.runtime, ['kill', name], { stdio: 'ignore' })
              process.kill(-child.pid, 'SIGKILL')
            }
            await exited
          }
        }
      }
    }
  }
}

export async function main(argv) {
  const { keep, image: ref } = parseArgs(argv)
  const environment = process.env.UV_PROJECT_ENVIRONMENT
  assert(ref || environment, 'set UV_PROJECT_ENVIRONMENT to the environment made for this check')

  const work = await mkdtemp(join(tmpdir(), 'molda-real-solve-'))
  try {
    // As a MOLDA project has them: torno's STEP under the project, and the study's build under `.molda/limite/`.
    const inProject = join(work, 'project')
    const torno = join(inProject, '.molda', 'torno')
    const out = join(inProject, '.molda', 'limite', 'out')
    const home = join(work, 'home')
    for (const folder of [torno, out, home]) await mkdir(folder, { recursive: true })

    // In the image the engine sees what MOLDA would mount of these, and no more.
    const image = ref && {
      runtime: process.env.LIMITE_RUNTIME === 'podman' ? 'podman' : 'docker',
      image: ref,
      home,
      user: { uid: process.getuid(), gid: process.getgid() },
      mounts: [
        { path: toolkit, mode: 'ro' },
        { path: inProject, mode: 'ro' },
        { path: join(inProject, '.molda', 'limite'), mode: 'rw' },
        { path: home, mode: 'rw' }
      ]
    }
    if (image) console.log(`in the image ${image.image}, with ${image.runtime}`)

    const outfile = join(work, 'engine.mjs')
    await bundle({ bundle: true, format: 'esm', platform: 'node', logLevel: 'warning', entryPoints: [join(toolkit, 'main', 'engine.ts')], outfile })
    const { engineOf } = await import(pathToFileURL(outfile).href)
    const engine = engineOf(hostOf({ environment, image, work }))
    const never = new AbortController().signal

    console.log('ping:', JSON.stringify(await engine.ping(never)))
    const versions = await engine.versions(never)
    console.log('versions:', JSON.stringify(versions))
    assert(versions.gmsh && versions.ccx, 'gmsh and CalculiX are both needed')
    const { materials } = await engine.materials(never)
    const steel = materials.find((one) => one.name === 'steel S235')

    // The beam, 100 x 10 x 10 mm from the origin, made by the environment's own gmsh, where a build of torno's would be.
    await writeFile(join(torno, 'beam.geo'), 'SetFactory("OpenCASCADE");\nBox(1) = {0, 0, 0, 100, 10, 10};\n')
    const venv = image ? '/opt/venv' : environment
    const meshing = [join(venv, 'bin', 'python'), join(venv, 'bin', 'gmsh'), 'beam.geo', '-0', '-o', 'beam.step', '-format', 'step']
    const [file, ...args] = image
      ? containerRun({ ...image, name: containerName(), mounts: [{ path: torno, mode: 'rw' }], env: { HOME: '/tmp' }, workdir: torno, command: meshing })
      : meshing
    const made = spawnSync(file, args, { cwd: torno, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    assert.equal(made.status, 0, made.stderr)

    const end = (x, towards) => ({ type: 'plane', area: 100, centre: [x, 5, 5], normal: [towards, 0, 0] })
    const job = join(out, 'job.json')
    await writeFile(
      job,
      JSON.stringify({
        protocol: 1,
        step: join(torno, 'beam.step'),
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

    const written = (await readdir(out)).sort()
    assert.deepEqual(written, ['job.json', 'probe.bin', 'result.json', 'run.log', 'study.glb', 'study.refs.json'])
    // What the engine wrote is the person's, in a container too.
    if (process.getuid) for (const name of written) assert.equal((await stat(join(out, name))).uid, process.getuid(), `${name} is not yours`)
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
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2))
