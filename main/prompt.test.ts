import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerPrompt } from './prompt'
import { solvedRig, type SolvedRig } from './testSolved'
import { PETG, PRINT_SETTINGS, STUDY } from './testTorno'

const withForce = (newtons: number) => ({ ...STUDY, loads: [{ name: 'hook', force_n: [0, 0, -newtons], faces: ['bracket/body/F7'] }] })

let r: SolvedRig
beforeEach(() => {
  r = solvedRig()
  registerPrompt(r.ctx)
  r.write(withForce(20))
})
afterEach(() => {
  vi.unstubAllEnvs()
  r.close()
})

const prompt = async (): Promise<string> => r.parts[0]!.promptContext!(r.project, 'hello')

describe('the prompt', () => {
  it('is one contribution, and says nothing with no study', async () => {
    expect(r.parts).toHaveLength(1)
    r.items.splice(0, r.items.length, r.part)
    expect(await prompt()).toBe('')
  })

  it('says a study that holds, with its factor and its build', async () => {
    await r.build()
    expect(await prompt()).toBe('s1 (bracket): holds, factor 10.0, needs 2 (#1)')
  })

  it('says one that does not hold', async () => {
    r.write(withForce(101))
    await r.build()
    expect(await prompt()).toBe('s1 (bracket): does not hold, factor 1.9, needs 2 (#1)')
  })

  it("says that a printed part's is an estimate", async () => {
    r.torno.making = { body: { ...PETG, process: 'print', print: { down: [0, 0, -1], ...PRINT_SETTINGS } } }
    await r.build()
    expect(await prompt()).toBe('s1 (bracket): holds, factor 5.0, needs 2 (#1, estimate)')
  })

  it("says a study is not solved since its part's newer build, and has its checks run again", async () => {
    await r.build()
    r.rechecks.length = 0
    r.torno.latest = 14
    expect(await prompt()).toBe('s1 (bracket): not solved since bracket #14')
    // The study's own build may be waiting for another's: until it starts, nothing else would ask.
    expect(r.rechecks).toEqual(['s1'])
  })

  it('says the part was turned since a study that weighs, and how to build it again', async () => {
    r.write({ ...withForce(20), loads: [{ name: 'own weight', gravity: true }] })
    await r.build()
    r.frame = { position: [0, 0, 0], rotation: [0, 90, 0] }
    expect(await prompt()).toBe('s1 (bracket): the part was turned since #1: build again with limite_rebuild')
  })

  it('says a newer build of the study failed, beside what the last good one found', async () => {
    await r.build()
    r.write({ ...STUDY, loads: [] })
    await r.build()
    expect(await prompt()).toBe('s1 (bracket): holds, factor 10.0, needs 2 (#1); #2 failed')
  })

  it('says a study is not solved yet, with the part its study.json names', async () => {
    expect(await prompt()).toBe('s1 (bracket): not solved yet')
    r.write('{')
    expect(await prompt()).toBe('s1: not solved yet')
    r.write({ ...STUDY, loads: [] })
    await r.build()
    expect(await prompt()).toBe('s1 (bracket): not solved yet, #1 failed')
  })

  it('is at most 5 lines, one a study, and counts what it leaves out', async () => {
    const more = (n: number) => ({ id: `s${n}`, toolkit: 'limite', kind: 'study', dir: join(r.root, `s${n}`) })
    r.items.push(...[2, 3, 4, 5].map(more))
    expect((await prompt()).split('\n')).toEqual(['s1 (bracket): not solved yet', 's2: not solved yet', 's3: not solved yet', 's4: not solved yet', 's5: not solved yet'])
    r.items.push(more(6), more(7))
    expect((await prompt()).split('\n')).toEqual([
      's1 (bracket): not solved yet',
      's2: not solved yet',
      's3: not solved yet',
      's4: not solved yet',
      'And 3 more studies: limite_studies lists them.'
    ])
  })

  it("keeps another area's lines when one fails", async () => {
    const log = vi.fn()
    r.ctx.host.log = log
    r.ctx.lines.unshift(async () => {
      throw new Error('broken')
    })
    expect(await prompt()).toBe('s1 (bracket): not solved yet')
    expect(log).toHaveBeenCalledWith('lines for the prompt: broken')
  })
})

// docs/toolkits.md, "Skills": a folder under the manifest's skill folder with a SKILL.md. Its frontmatter is what Claude
// Code reads of a skill: the name, the folder's, and the description it chooses it by.
describe('the skill', () => {
  const text = readFileSync(fileURLToPath(new URL('../skill/limite/SKILL.md', import.meta.url)), 'utf8')
  const [, frontmatter, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? []
  const fields = Object.fromEntries((frontmatter ?? '').split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]))

  it('has its name and a description on one line, and no other field', () => {
    expect(Object.keys(fields)).toEqual(['name', 'description'])
    expect(fields.name).toBe('limite')
    expect(fields.description!.length).toBeGreaterThan(40)
    expect(fields.description!.length).toBeLessThanOrEqual(1024)
    // A colon and a space would end the value of a plain YAML line.
    expect(fields.description).not.toMatch(/: | #/)
  })

  it('names the tools it has and the checks, and writes no em dash', () => {
    for (const name of ['limite_materials', 'limite_result', 'limite_studies', 'limite_holds', 'limite_stress-under', 'limite_deflects-less', 'item_new', 'entry_add', 'build_wait']) {
      expect(body).toContain(name)
    }
    expect(text).not.toContain('—')
  })

  // A printed part is solved by its layers, which the person's own numbers have none of (`materials.ts`).
  it("offers the person's own numbers only for a part that is not printed", () => {
    expect(body).toContain("The person's own numbers don't work for a printed part")
  })

  // A print with any of these not said fails to build (`making.ts`).
  it('says all that the making of a printed part has to say', () => {
    expect(body).toContain('`down`, `walls_mm`, `top_bottom_mm` and `infill`')
  })

  it("shows a study.json that limite reads whole", async () => {
    const { readStudy } = await import('./study')
    const [, example] = /```json\n([\s\S]*?)```/.exec(body!) ?? []
    expect(readStudy(example!)).toMatchObject({ problems: [] })
  })

  it("has no sub-agent", () => {
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../toolkit.json', import.meta.url)), 'utf8')) as object
    expect(manifest).not.toHaveProperty('agents')
  })
})
