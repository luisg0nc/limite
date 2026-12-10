// The pure helpers of `test/real-solve.mjs`, the check by hand against the real engine: what it is asked on the command
// line, and the command that runs the engine in its image as MOLDA runs it.

import { describe, expect, it } from 'vitest'
import { containerRun, parseArgs } from '../test/real-solve.mjs'

describe('parseArgs', () => {
  it('takes a folder to keep the drawing in, an image to run the engine in, both or neither', () => {
    expect(parseArgs([])).toEqual({ keep: null, image: null })
    expect(parseArgs(['/tmp/kept'])).toEqual({ keep: '/tmp/kept', image: null })
    expect(parseArgs(['--image', 'limite-engine:dev'])).toEqual({ keep: null, image: 'limite-engine:dev' })
    expect(parseArgs(['--image', 'limite-engine:dev', '/tmp/kept'])).toEqual({ keep: '/tmp/kept', image: 'limite-engine:dev' })
  })

  it('makes the folder a whole path, since a container is given it by its path', () => {
    expect(parseArgs(['kept']).keep).toBe(`${process.cwd()}/kept`)
  })

  it('refuses an option it does not know, an --image with none, and a second folder', () => {
    expect(() => parseArgs(['--gpu'])).toThrow(/Unknown argument --gpu/)
    expect(() => parseArgs(['--image'])).toThrow(/--image needs an image/)
    expect(() => parseArgs(['--image', '--gpu'])).toThrow(/--image needs an image/)
    expect(() => parseArgs(['a', 'b'])).toThrow(/Unknown argument b/)
  })
})

describe('containerRun', () => {
  const spec = {
    runtime: 'docker',
    image: 'limite-engine:dev',
    name: 'limite-real-solve-1',
    user: { uid: 1000, gid: 100 },
    mounts: [
      { path: '/toolkit', mode: 'ro' as const },
      { path: '/work/out', mode: 'rw' as const }
    ],
    env: { PYTHONPATH: '/toolkit/engine/src', HOME: '/work/home' },
    workdir: '/toolkit',
    command: ['/opt/venv/bin/python', '-m', 'limite_kernel', 'ping']
  }

  it("is MOLDA's: removed when it ends, never pulled, as the person, with no network and each folder at its own path", () => {
    expect(containerRun(spec)).toEqual([
      'docker', 'run', '--rm', '-i', '--init', '--pull', 'never', '--name', 'limite-real-solve-1', '--user', '1000:100',
      '--network', 'none', '--security-opt', 'label=disable', '-v', '/toolkit:/toolkit:ro', '-v', '/work/out:/work/out:rw',
      '-e', 'HOME=/work/home', '-e', 'PYTHONPATH=/toolkit/engine/src', '--workdir', '/toolkit', 'limite-engine:dev',
      '/opt/venv/bin/python', '-m', 'limite_kernel', 'ping'
    ])
  })

  it('has Podman keep the person, as MOLDA does', () => {
    const run = containerRun({ ...spec, runtime: 'podman' })
    expect(run.slice(0, 2)).toEqual(['podman', 'run'])
    expect(run).toContain('--userns=keep-id')
    expect(run).not.toContain('--user')
  })
})
