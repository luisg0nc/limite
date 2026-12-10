import { readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type MainHost, parseManifest, type ReadinessCheck, SDK_VERSION } from '@molda/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import manifest from '../toolkit.json'
import { activate, deactivate } from './index'
import { MAKE } from './ready'
import { type RawSpec, testEngine } from './testEngine'

const FAKE = fileURLToPath(new URL('../test/fake-engine.mjs', import.meta.url))
const TOOLKIT = fileURLToPath(new URL('..', import.meta.url))

afterEach(async () => {
  await deactivate()
  vi.unstubAllEnvs()
})

describe('the manifest', () => {
  it('reads whole, with nothing to warn about', () => {
    const parsed = parseManifest(manifest)
    expect(parsed).toMatchObject({ ok: true })
    expect(parsed).not.toHaveProperty('warnings')
  })

  it('says what the plan gives', () => {
    expect(manifest).toStrictEqual({
      id: 'limite',
      name: 'limite',
      version: '1.3.0',
      sdk: '^1.2.0',
      description: 'Strength checks of torno parts, meshed with gmsh and solved with CalculiX on this computer',
      icon: { light: 'icons/limite.svg' },
      items: [{ kind: 'study', name: 'Study' }],
      dependsOn: ['torno'],
      main: 'dist/main.js',
      ui: 'dist/ui.js',
      panels: [
        { id: 'result', kind: 'study', name: 'Result' },
        { id: 'study', kind: 'study', name: 'Study' }
      ],
      skill: 'skill',
      // The image's digest is written by a release, from what the image workflow printed.
      container: { image: 'ghcr.io/luisg0nc/limite-engine', digests: { 'linux/amd64': manifest.container.digests['linux/amd64'] }, megabytes: manifest.container.megabytes }
    })
    expect(SDK_VERSION).toMatch(/^1\./)
  })

  // gmsh has no wheel for Linux on arm64, so there is no image for it; a solve reaches no network, and gmsh and
  // CalculiX share no memory between processes.
  it('offers its image for amd64 alone, by digest, with its size, no network and no more shared memory', () => {
    expect(manifest.container.digests['linux/amd64']).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(Object.keys(manifest.container.digests)).toEqual(['linux/amd64'])
    expect(manifest.container.megabytes).toBeGreaterThan(0)
    expect(manifest.container).not.toHaveProperty('network')
    expect(manifest.container).not.toHaveProperty('shm')
  })

  // The logo rules of docs/toolkits.md: a regular `.svg` file under 64 KB that starts as an SVG, with `xmlns` and a
  // square `viewBox`, which runs and fetches nothing.
  it('names a logo that passes the logo rules', () => {
    const path = join(TOOLKIT, manifest.icon.light)
    expect(path.endsWith('.svg')).toBe(true)
    expect(lstatSync(path).isFile()).toBe(true)
    const svg = readFileSync(path, 'utf8')
    expect(Buffer.byteLength(svg)).toBeLessThan(64 * 1024)
    const [, root] = /^(?:\s|<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*<svg\s([^>]*)>/i.exec(svg)!
    expect(root).toContain('xmlns="http://www.w3.org/2000/svg"')
    const [, width, height] = /viewBox="0 0 (\d+) (\d+)"/.exec(root!)!
    expect(width).toBe(height)
    expect(svg).not.toMatch(/<script|<style|<image|href=|url\(|\son[a-z]+=|currentColor/)
  })
})

type Action = Parameters<MainHost['readiness']['onAction']>[1]

/** The part of a host that activating uses. torno is what `api` says it provides. */
function fakeHost(api: unknown = { api: 1 }) {
  const actions = new Map<string, Action>()
  const optional: string[] = []
  const specs: RawSpec[] = []
  const sync = vi.fn(async (_spec: { project: string }, say: (line: string) => void) => say('Resolved'))
  const uv = vi.fn(async () => ({ found: true, version: '0.9.1' }))
  const environment = vi.fn(async () => ({ made: false, current: false, dir: '/nowhere' }))
  let check!: () => Promise<ReadinessCheck[]>
  const host = {
    toolkit: { id: 'limite', dir: TOOLKIT, version: '0.1.0' },
    use: (id: string) => (id === 'torno' ? api : null),
    items: { registerKind: vi.fn() },
    ui: { handle: vi.fn(), send: vi.fn() },
    tools: { register: vi.fn() },
    brief: { registerCheck: vi.fn() },
    session: { contribute: vi.fn() },
    readiness: {
      register: (run: typeof check, opts?: { optional?: string[] }) => {
        check = run
        optional.push(...(opts?.optional ?? []))
      },
      onAction: (id: string, run: Action) => actions.set(id, run)
    },
    engine: {
      start: (spec: RawSpec) => {
        specs.push(spec)
        return testEngine.start(spec as never)
      },
      python: () => {
        throw new Error('not made')
      },
      uv,
      environment,
      sync
    }
  } as unknown as MainHost
  return { host, actions, optional, specs, sync, uv, environment, check: () => check() }
}

describe('activate', () => {
  it("throws, in words, without torno's API 1", () => {
    expect(() => activate(fakeHost({ api: 2 }).host)).toThrow("limite needs torno's API 1; this torno gives 2")
    expect(() => activate(fakeHost(null).host)).toThrow("limite needs torno's API 1; this torno gives none")
  })

  it('registers its readiness, the lock check optional, and the action that makes the environment', async () => {
    const { host, actions, optional, sync, check } = fakeHost()
    activate(host)
    expect(optional).toEqual(['environment-current'])
    expect((await check()).map((one) => one.id)).toEqual(['uv', 'environment', 'environment-current', 'gmsh', 'calculix'])
    const lines: string[] = []
    await actions.get(MAKE)!((line) => lines.push(line), new AbortController().signal)
    expect(sync).toHaveBeenCalledWith({ project: 'engine' }, expect.any(Function), expect.any(AbortSignal))
    expect(lines).toEqual(['Resolved'])
  })

  it('says why the environment could not be made, once it has been tried', async () => {
    const { host, actions, sync, check } = fakeHost()
    activate(host)
    sync.mockRejectedValueOnce(new Error('no network'))
    await expect(actions.get(MAKE)!(() => {}, new AbortController().signal)).rejects.toThrow('no network')
    expect((await check())[1]).toMatchObject({ fix: "limite's Python environment could not be made: no network" })
  })

  /** The host's engine as a host 1.2 gives it where the person chose a container, with the image not got yet. */
  function inContainer(fake: ReturnType<typeof fakeHost>) {
    Object.assign(fake.host.engine, {
      where: () => 'container',
      runtime: async () => ({ found: true, kind: 'docker', version: '29.8.1', usable: true })
    })
    fake.environment.mockResolvedValue({
      made: false,
      current: false,
      dir: '/nowhere',
      problem: 'The image is not here yet: press Get the image.',
      image: { ref: `ghcr.io/luisg0nc/limite-engine@sha256:${'0'.repeat(64)}`, megabytes: 325 }
    } as never)
  }

  it('in a container, asks for Docker and the image in place of uv, and gets the image with the same action', async () => {
    const fake = fakeHost()
    inContainer(fake)
    const { host, uv, actions, sync, check } = fake
    activate(host)
    const checks = await check()
    expect(checks.map((one) => one.id)).toEqual(['container', 'image', 'environment', 'environment-current', 'gmsh', 'calculix'])
    expect(checks[1]).toMatchObject({ ok: false, setup: true, action: { id: MAKE, label: 'Get the image, about 325 MB' } })
    expect(uv).not.toHaveBeenCalled()
    await actions.get(MAKE)!(() => {}, new AbortController().signal)
    expect(sync).toHaveBeenCalledWith({ project: 'engine' }, expect.any(Function), expect.any(AbortSignal))
  })

  it("keeps why one way's action failed from the other way's checks, since the person may change between them", async () => {
    const fake = fakeHost()
    const { host, actions, sync, check } = fake
    activate(host)
    sync.mockRejectedValueOnce(new Error('no network'))
    await expect(actions.get(MAKE)!(() => {}, new AbortController().signal)).rejects.toThrow('no network')
    inContainer(fake)
    expect((await check())[1]).toMatchObject({ id: 'image', fix: 'The image is not here yet: press Get the image.' })
    sync.mockRejectedValueOnce(new Error('manifest unknown'))
    await expect(actions.get(MAKE)!(() => {}, new AbortController().signal)).rejects.toThrow('manifest unknown')
    expect((await check())[1]).toMatchObject({ fix: 'The image could not be got: manifest unknown' })
    Object.assign(host.engine, { where: () => 'native' })
    fake.environment.mockResolvedValue({ made: false, current: false, dir: '/nowhere' })
    expect((await check())[1]).toMatchObject({ fix: "Not made yet. The first time fetches gmsh's wheel, about 100 MB, so it needs the network." })
  })

  it('is ready on the stand-in, with no uv and no environment', async () => {
    vi.stubEnv('MOLDA_TEST', '1')
    vi.stubEnv('MOLDA_LIMITE_ENGINE', FAKE)
    const { host, uv, environment, specs, check } = fakeHost()
    activate(host)
    expect((await check()).filter((one) => !one.ok)).toEqual([])
    expect(uv).not.toHaveBeenCalled()
    expect(environment).not.toHaveBeenCalled()
    expect(specs.map((spec) => spec.command.slice(1))).toEqual([[FAKE, 'ping'], [FAKE, 'versions']])
  })

  it('pays the stand-in no mind outside a test run', async () => {
    vi.stubEnv('MOLDA_TEST', '')
    vi.stubEnv('MOLDA_LIMITE_ENGINE', FAKE)
    const { host, uv, specs, check } = fakeHost()
    activate(host)
    await check()
    expect(uv).toHaveBeenCalled()
    expect(specs).toEqual([])
  })
})
