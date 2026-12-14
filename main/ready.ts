// What limite needs on this computer, found before it fails: uv, the engine's Python environment, gmsh, which comes
// with that environment, and CalculiX, which the person installs. Making the environment is the person's action: nothing
// else ever fetches anything. One check is optional: whether the environment was made from the lock there is now, which
// stops nothing, as the engine may still run in an older one.
//
// Where the person chose to run the engine in a container (since MOLDA 1.2), uv, the environment and CalculiX are not
// asked of this computer: the SDK's checks say whether Docker or Podman answers and whether the image is here, its action
// gets the image, and the engine, gmsh and CalculiX are asked for from inside it.

import type { ReadinessCheck } from '@molda/sdk'
import type { Engine } from './engine'

/** The id of the environment check's action. */
export const MAKE = 'make'
const CURRENT_CHECK = 'environment-current'
/** The checks that may fail with the rest of limite working. Every answer has all of them. */
export const OPTIONAL = [CURRENT_CHECK]

const MAKE_ACTION = { id: MAKE, label: 'Make it now' }

const NO_UV = 'Not found on PATH. Install it from docs.astral.sh/uv, then reopen MOLDA.'
const NOT_MADE = "Not made yet. The first time fetches gmsh's wheel, about 100 MB, so it needs the network."
const AFTER_ENVIRONMENT = 'It is looked for once the Python environment is ready.'
const NO_CCX =
  "CalculiX was not found on this computer. Install it with your distribution's package manager (calculix-ccx on Debian, " +
  'Ubuntu and Fedora), then check again.'
// A Mac: Homebrew has no formula for CalculiX. The `ccx` of conda-forge's runs from a link, with nothing activated, and
// MOLDA looks in the folder the link is in. It reads its PATH once, as it starts, and adds that folder only if it is
// there then: so MOLDA is opened again.
const NO_CCX_MAC =
  'CalculiX was not found on this computer. On a Mac, install micromamba (brew install micromamba) and run: ' +
  'micromamba create --yes --prefix ~/.local/share/calculix --channel conda-forge calculix=2.24 && ' +
  'mkdir -p ~/.local/bin && ln -s ~/.local/share/calculix/bin/ccx ~/.local/bin/ccx. Then quit MOLDA and open it again.'

export interface ReadyDeps {
  /** Whether uv is there, as the app tells it (`host.engine.uv`). */
  uv: { found: boolean; version?: string; bundled?: true }
  /** The engine's environment, as the app tells it (`host.engine.environment`). */
  environment: { made: boolean; current: boolean }
  /** The engine's `ping`. */
  ping(): ReturnType<Engine['ping']>
  /** The engine's `versions`. */
  versions(): ReturnType<Engine['versions']>
  /** Why the environment could not be made, or the image got, the last time it was tried. */
  failed?: string
  /**
   * What the SDK's `containerChecks` answered: nothing where the engine runs on this computer, the runtime and the image
   * where it runs in a container. Then `uv`, `environment` and `platform` are not read.
   */
  container?: ReadinessCheck[]
  /** The computer's (`process.platform`), which says how a program that is missing is got. */
  platform: NodeJS.Platform
}

type Versions = Awaited<ReturnType<Engine['versions']>>

const lastLine = (words: string): string => words.trim().split('\n').at(-1)!.trim()
const said = (e: unknown): string => lastLine(e instanceof Error ? e.message : String(e))
const sentence = (words: string): string => `${words.replace(/\.$/, '')}.`

export async function checkReady(deps: ReadyDeps): Promise<ReadinessCheck[]> {
  if (deps.container && deps.container.length > 0) return checkContained(deps, deps.container)
  const { found, version, bundled } = deps.uv
  // Which uv is in use is said when it is not the computer's own.
  const says = version && bundled ? `${version}, comes with MOLDA` : version
  const uv: ReadinessCheck = { id: 'uv', label: 'uv', ok: found, ...(says ? { found: says } : {}), ...(found ? {} : { fix: NO_UV }) }
  // Not tried without them: `uv run` would make an empty environment where there is none.
  if (!found || !deps.environment.made) return [uv, unmade(deps), currentCheck(deps), ...waiting()]

  // Both at once: together they have the time the app gives a check.
  const [pong, versions] = await Promise.allSettled([deps.ping(), deps.versions()])
  const label = ENVIRONMENT_LABEL
  if (pong.status === 'rejected') {
    const why = `limite's Python environment did not start: ${said(pong.reason)}`
    const fix = deps.failed === undefined ? why : `${sentence(why)} It could not be made again either: ${deps.failed}`
    return [uv, { id: 'environment', label, ok: false, fix, action: MAKE_ACTION }, currentCheck(deps), ...waiting()]
  }
  const environment: ReadinessCheck = { id: 'environment', label, ok: true, found: `${pong.value.engine} ${pong.value.version}` }
  return [uv, environment, currentCheck(deps), gmshCheck(versions, deps.platform), calculixCheck(versions, deps.platform)]
}

const ENVIRONMENT_LABEL = 'Python environment'
// The image is the one its digest names, so getting it again would bring the same: what is left is the other way.
const MEND_IMAGE = "It came with the engine's image: run the engine on this computer instead, in the Toolkits room."

/** In a container: the SDK's checks first, then the engine asked from inside the image once all of them pass. */
async function checkContained(deps: ReadyDeps, given: ReadinessCheck[]): Promise<ReadinessCheck[]> {
  // Why the last press of the image's action failed says more than that the image is not here. With no button, MOLDA
  // could not ask about the image, and its own reason is the one that holds.
  const container = given.map((check) => (check.id === 'image' && !check.ok && check.action && deps.failed !== undefined ? { ...check, fix: `The image could not be got: ${deps.failed}` } : check))
  const failing = container.find((check) => check.id === 'image' && !check.ok) ?? container.find((check) => !check.ok)
  const environment = { id: 'environment', label: ENVIRONMENT_LABEL }
  if (failing) {
    const later = { ok: false, waitsFor: failing.id }
    return [
      ...container,
      { ...environment, ...later, fix: 'It starts once the image is here.' },
      { id: CURRENT_CHECK, label: "Python environment's version is not known yet", ...later, fix: 'It is looked at once the image is here.' },
      ...waiting()
    ]
  }
  const [pong, versions] = await Promise.allSettled([deps.ping(), deps.versions()])
  // The image's check holds it to the lock already: once that passes, the environment is the lock's.
  const current: ReadinessCheck = { id: CURRENT_CHECK, label: 'Python environment is up to date', ok: true }
  if (pong.status === 'rejected') {
    return [...container, { ...environment, ok: false, fix: `limite's engine did not start in its image: ${said(pong.reason)}` }, current, ...waiting()]
  }
  const started: ReadinessCheck = { ...environment, ok: true, found: `${pong.value.engine} ${pong.value.version}, in the image` }
  return [...container, started, current, gmshCheck(versions, deps.platform, true), calculixCheck(versions, deps.platform, true)]
}

/** Whether the environment was made from the engine's lock as it is now. */
function currentCheck({ uv, environment: { made, current } }: ReadyDeps): ReadinessCheck {
  const check = { id: CURRENT_CHECK }
  if (!made) {
    return { ...check, label: "Python environment's version is not known yet", ok: false, fix: 'It is looked at once the Python environment is made.', waitsFor: 'environment' }
  }
  if (current) return { ...check, label: 'Python environment is up to date', ok: true }
  return { ...check, label: 'Python environment is made for an older version', ok: false, fix: 'Make it again.', ...(uv.found ? { action: MAKE_ACTION } : {}) }
}

function unmade({ uv, environment, failed }: ReadyDeps): ReadinessCheck {
  const check = { id: 'environment', label: ENVIRONMENT_LABEL }
  if (environment.made) return { ...check, ok: false, fix: 'It starts once uv is there.' }
  const fix = failed === undefined ? NOT_MADE : `limite's Python environment could not be made: ${failed}`
  // With uv there, one that is not made is a first-run step the button does. With no uv there is nothing to press.
  return { ...check, ok: false, fix, ...(uv.found ? { setup: true as const, action: MAKE_ACTION } : {}) }
}

const GMSH = { id: 'gmsh', label: 'gmsh' }
const CALCULIX = { id: 'calculix', label: 'CalculiX' }

/** The two checks that ask the engine, while there is none to ask: they wait for the environment. */
const waiting = (): ReadinessCheck[] => {
  const later = { ok: false, fix: AFTER_ENVIRONMENT, waitsFor: 'environment' }
  return [
    { ...GMSH, ...later },
    { ...CALCULIX, ...later }
  ]
}

function gmshCheck(asked: PromiseSettledResult<Versions>, platform: NodeJS.Platform, inImage = false): ReadinessCheck {
  if (asked.status === 'rejected') return { ...GMSH, ok: false, fix: `gmsh could not be looked for: ${said(asked.reason)}` }
  const { gmsh, problems } = asked.value
  if (gmsh !== null) return { ...GMSH, ok: true, found: gmsh }
  const line = sentence(lastLine(problems.gmsh ?? 'It gave no reason'))
  if (inImage) return { ...GMSH, ok: false, fix: `gmsh did not start. ${line} ${MEND_IMAGE}` }
  const install = platform === 'darwin' ? '' : " Install the system library it names with your distribution's package manager."
  const fix = `gmsh came with limite's environment and did not start. ${line}${install}`
  return { ...GMSH, ok: false, fix }
}

function calculixCheck(asked: PromiseSettledResult<Versions>, platform: NodeJS.Platform, inImage = false): ReadinessCheck {
  if (asked.status === 'rejected') return { ...CALCULIX, ok: false, fix: `CalculiX could not be looked for: ${said(asked.reason)}` }
  const { ccx, problems } = asked.value
  if (ccx !== null) return { ...CALCULIX, ok: true, found: ccx }
  // In the image nothing the person installs mends it.
  if (inImage) return { ...CALCULIX, ok: false, fix: `CalculiX cannot be used. ${sentence(lastLine(problems.ccx ?? 'It gave no reason'))} ${MEND_IMAGE}` }
  return { ...CALCULIX, ok: false, fix: platform === 'darwin' ? NO_CCX_MAC : NO_CCX }
}
