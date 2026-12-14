import type { ReadinessCheck } from '@molda/sdk'
import { describe, expect, it, vi } from 'vitest'
import { checkReady, MAKE, OPTIONAL, type ReadyDeps } from './ready'

const made = { made: true, current: true }
const notMade = { made: false, current: false }

function deps(over: Partial<ReadyDeps> = {}): ReadyDeps {
  return {
    uv: { found: true, version: '0.9.1' },
    environment: made,
    ping: async () => ({ engine: 'limite-kernel', version: '0.1.0', protocol: 1 }),
    versions: async () => ({ gmsh: '4.15.0', ccx: '2.21', problems: {} }),
    // Said, so that these hold on a Mac's runner too.
    platform: 'linux',
    ...over
  }
}

const byId = async (id: string, over: Partial<ReadyDeps> = {}) => (await checkReady(deps(over))).find((one) => one.id === id)!

const make = { id: MAKE, label: 'Make it now' }
const NOT_MADE = "Not made yet. The first time fetches gmsh's wheel, about 100 MB, so it needs the network."
const AFTER = 'It is looked for once the Python environment is ready.'
const waitingGmsh = { id: 'gmsh', label: 'gmsh', ok: false, fix: AFTER, waitsFor: 'environment' }
const waitingCcx = { id: 'calculix', label: 'CalculiX', ok: false, fix: AFTER, waitsFor: 'environment' }
const NO_CCX = "CalculiX was not found on this computer. Install it with your distribution's package manager (calculix-ccx on Debian, Ubuntu and Fedora), then check again."

describe('checkReady', () => {
  it('says when the uv in use is the one that came with MOLDA', async () => {
    expect(await byId('uv', { uv: { found: true, version: '0.13.10', bundled: true } })).toStrictEqual({ id: 'uv', label: 'uv', ok: true, found: '0.13.10, comes with MOLDA' })
  })

  it('finds uv, the environment, gmsh and CalculiX, each with its version', async () => {
    expect(await checkReady(deps())).toStrictEqual([
      { id: 'uv', label: 'uv', ok: true, found: '0.9.1' },
      { id: 'environment', label: 'Python environment', ok: true, found: 'limite-kernel 0.1.0' },
      { id: 'environment-current', label: 'Python environment is up to date', ok: true },
      { id: 'gmsh', label: 'gmsh', ok: true, found: '4.15.0' },
      { id: 'calculix', label: 'CalculiX', ok: true, found: '2.21' }
    ])
  })

  it('lets the check of the lock alone fail', () => {
    expect(OPTIONAL).toEqual(['environment-current'])
  })

  it('with an environment not made, answers one first-run step, the rest waiting for it, and runs nothing', async () => {
    const [ping, versions] = [vi.fn(), vi.fn()]
    expect(await checkReady(deps({ environment: notMade, ping, versions }))).toStrictEqual([
      { id: 'uv', label: 'uv', ok: true, found: '0.9.1' },
      { id: 'environment', label: 'Python environment', ok: false, fix: NOT_MADE, setup: true, action: make },
      { id: 'environment-current', label: "Python environment's version is not known yet", ok: false, fix: 'It is looked at once the Python environment is made.', waitsFor: 'environment' },
      waitingGmsh,
      waitingCcx
    ])
    for (const run of [ping, versions]) expect(run).not.toHaveBeenCalled()
  })

  it('with no uv, says where to get it, offers nothing to press and runs nothing', async () => {
    const [ping, versions] = [vi.fn(), vi.fn()]
    const checks = await checkReady(deps({ uv: { found: false }, environment: notMade, ping, versions }))
    expect(checks[0]).toStrictEqual({ id: 'uv', label: 'uv', ok: false, fix: 'Not found on PATH. Install it from docs.astral.sh/uv, then reopen MOLDA.' })
    expect(checks[1]).toStrictEqual({ id: 'environment', label: 'Python environment', ok: false, fix: NOT_MADE })
    expect(checks.slice(3)).toStrictEqual([waitingGmsh, waitingCcx])
    for (const run of [ping, versions]) expect(run).not.toHaveBeenCalled()
  })

  it('says why the environment could not be made the last time', async () => {
    expect(await byId('environment', { environment: notMade, failed: 'no network' })).toMatchObject({
      fix: "limite's Python environment could not be made: no network",
      setup: true
    })
  })

  it('with an environment made and no uv, starts nothing', async () => {
    expect(await byId('environment', { uv: { found: false } })).toStrictEqual({ id: 'environment', label: 'Python environment', ok: false, fix: 'It starts once uv is there.' })
  })

  it('offers to make again an environment that does not start', async () => {
    const checks = await checkReady(deps({ ping: async () => Promise.reject(new Error('Traceback\nModuleNotFoundError: no module')) }))
    expect(checks[1]).toStrictEqual({
      id: 'environment',
      label: 'Python environment',
      ok: false,
      fix: "limite's Python environment did not start: ModuleNotFoundError: no module",
      action: make
    })
    expect(checks.slice(3)).toStrictEqual([waitingGmsh, waitingCcx])
  })

  it('says an environment made from another lock is old, which stops nothing', async () => {
    expect(await byId('environment-current', { environment: { made: true, current: false } })).toStrictEqual({
      id: 'environment-current',
      label: 'Python environment is made for an older version',
      ok: false,
      fix: 'Make it again.',
      action: make
    })
  })

  it("carries gmsh's own line when it does not start", async () => {
    const problem = 'gmsh: error while loading shared libraries: libGLU.so.1: cannot open shared object file.'
    expect(await byId('gmsh', { versions: async () => ({ gmsh: null, ccx: '2.21', problems: { gmsh: problem } }) })).toStrictEqual({
      id: 'gmsh',
      label: 'gmsh',
      ok: false,
      fix: "gmsh came with limite's environment and did not start. gmsh: error while loading shared libraries: libGLU.so.1: cannot open shared object file. Install the system library it names with your distribution's package manager."
    })
  })

  it('says how to install CalculiX when it is not found', async () => {
    const checks = await checkReady(deps({ versions: async () => ({ gmsh: '4.15.0', ccx: null, problems: { ccx: 'No ccx or ccx_2.* was found on PATH.' } }) }))
    expect(checks[3]).toMatchObject({ id: 'gmsh', ok: true })
    expect(checks[4]).toStrictEqual({ id: 'calculix', label: 'CalculiX', ok: false, fix: NO_CCX })
  })

  it('on a Mac, which has no package manager of a distribution, gives the commands that bring CalculiX', async () => {
    const ccx = await byId('calculix', { platform: 'darwin', versions: async () => ({ gmsh: '4.15.0', ccx: null, problems: {} }) })
    expect(ccx.fix).toBe(
      'CalculiX was not found on this computer. On a Mac, install micromamba (brew install micromamba) and run: ' +
        'micromamba create --yes --prefix ~/.local/share/calculix --channel conda-forge calculix=2.24 && ' +
        'mkdir -p ~/.local/bin && ln -s ~/.local/share/calculix/bin/ccx ~/.local/bin/ccx. Then quit MOLDA and open it again.'
    )
  })

  it("on a Mac, carries gmsh's own line and sends nobody to a distribution", async () => {
    const problem = 'dyld[123]: Library not loaded: libexample.dylib'
    const gmsh = await byId('gmsh', { platform: 'darwin', versions: async () => ({ gmsh: null, ccx: '2.24', problems: { gmsh: problem } }) })
    expect(gmsh.fix).toBe("gmsh came with limite's environment and did not start. dyld[123]: Library not loaded: libexample.dylib.")
  })

  describe('in a container', () => {
    // What the SDK's containerChecks answers, as a host 1.2 gives it.
    const docker = { id: 'container', label: 'Docker is here', ok: true, found: '29.8.1' }
    const image = { id: 'image', label: "The engine's image is here", ok: true, found: '922 MB' }
    const notHere: ReadinessCheck = {
      id: 'image',
      label: "The engine's image is not here yet",
      ok: false,
      fix: 'The image is not here yet: press Get the image.',
      action: { id: MAKE, label: 'Get the image, about 325 MB' },
      setup: true,
      waitsFor: 'container'
    }
    const contained = (over: Partial<ReadyDeps> = {}): ReadyDeps => deps({ uv: { found: false }, environment: notMade, container: [docker, image], ...over })
    const MEND = "It came with the engine's image: run the engine on this computer instead, in the Toolkits room."

    it('asks nothing of uv or of an environment of its own, and finds the engine, gmsh and CalculiX in the image', async () => {
      expect(await checkReady(contained())).toStrictEqual([
        docker,
        image,
        { id: 'environment', label: 'Python environment', ok: true, found: 'limite-kernel 0.1.0, in the image' },
        { id: 'environment-current', label: 'Python environment is up to date', ok: true },
        { id: 'gmsh', label: 'gmsh', ok: true, found: '4.15.0' },
        { id: 'calculix', label: 'CalculiX', ok: true, found: '2.21' }
      ])
    })

    it('with no image yet, runs nothing and has the rest wait for it', async () => {
      const [ping, versions] = [vi.fn(), vi.fn()]
      expect(await checkReady(contained({ container: [docker, notHere], ping, versions }))).toStrictEqual([
        docker,
        notHere,
        { id: 'environment', label: 'Python environment', ok: false, fix: 'It starts once the image is here.', waitsFor: 'image' },
        { id: 'environment-current', label: "Python environment's version is not known yet", ok: false, fix: 'It is looked at once the image is here.', waitsFor: 'image' },
        waitingGmsh,
        waitingCcx
      ])
      for (const run of [ping, versions]) expect(run).not.toHaveBeenCalled()
    })

    it('with no runtime that answers, waits for what failed', async () => {
      const down = { id: 'container', label: 'Docker does not answer', ok: false, fix: 'Docker does not answer.' }
      expect((await checkReady(contained({ container: [down, { ...notHere, setup: undefined }] })))[2]).toMatchObject({ id: 'environment', waitsFor: 'image' })
      expect((await checkReady(contained({ container: [down] })))[1]).toMatchObject({ id: 'environment', ok: false, waitsFor: 'container' })
    })

    it('says why the image could not be got the last time', async () => {
      expect(await byId('image', { ...contained({ container: [docker, notHere] }), failed: 'manifest unknown' })).toStrictEqual({
        ...notHere,
        fix: 'The image could not be got: manifest unknown'
      })
    })

    it('keeps its own words for an image it could not ask about, which has no button, though a pull failed before', async () => {
      const unasked: ReadinessCheck = { id: 'image', label: 'MOLDA could not ask about the engine\'s image', ok: false, fix: 'Docker gave no answer about the image.' }
      expect(await byId('image', { ...contained({ container: [docker, unasked] }), failed: 'manifest unknown' })).toStrictEqual(unasked)
    })

    it('says in words that an engine does not start in its image, with nothing to make', async () => {
      expect(await byId('environment', contained({ ping: async () => Promise.reject(new Error('exec /opt/venv/bin/python: no such file')) }))).toStrictEqual({
        id: 'environment',
        label: 'Python environment',
        ok: false,
        fix: "limite's engine did not start in its image: exec /opt/venv/bin/python: no such file"
      })
    })

    it('sends no one to install gmsh or CalculiX, on any system: they came with the image', async () => {
      for (const platform of ['linux', 'darwin'] as const) {
        const versions = async () => ({ gmsh: null, ccx: null, problems: { gmsh: 'libGLU.so.1: cannot open', ccx: 'CalculiX exited with 127' } })
        expect(await byId('gmsh', contained({ platform, versions }))).toStrictEqual({
          id: 'gmsh',
          label: 'gmsh',
          ok: false,
          fix: `gmsh did not start. libGLU.so.1: cannot open. ${MEND}`
        })
        expect(await byId('calculix', contained({ platform, versions }))).toStrictEqual({
          id: 'calculix',
          label: 'CalculiX',
          ok: false,
          fix: `CalculiX cannot be used. CalculiX exited with 127. ${MEND}`
        })
      }
    })
  })

  it('says why neither could be looked for', async () => {
    const checks = await checkReady(deps({ versions: async () => Promise.reject(new Error('it did not answer in 15 s')) }))
    expect(checks.slice(3)).toStrictEqual([
      { id: 'gmsh', label: 'gmsh', ok: false, fix: 'gmsh could not be looked for: it did not answer in 15 s' },
      { id: 'calculix', label: 'CalculiX', ok: false, fix: 'CalculiX could not be looked for: it did not answer in 15 s' }
    ])
  })
})
