import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canAsk, configure } from './configure.ts'
import { ProgramError } from './program-setup.ts'
import type { Settings } from './settings.ts'
import { Unanswered } from './wizard.ts'

const key = 'sk-ant-api03-not_a-real-key'

describe('canAsk', () => {
  const terminal = { isInputTerminal: true, isOutputTerminal: true }

  it('needs a terminal on both sides', () => {
    expect(canAsk(terminal)).toBe(true)
    expect(canAsk({ ...terminal, isInputTerminal: false })).toBe(false)
    expect(canAsk({ ...terminal, isOutputTerminal: false })).toBe(false)
  })

  it('does not ask in CI', () => {
    expect(canAsk({ ...terminal, ci: '1' })).toBe(false)
    expect(canAsk({ ...terminal, ci: '' })).toBe(true)
  })
})

describe('configure', () => {
  let folder: string
  let path: string
  let printed: string

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'configure-'))
    path = join(folder, '.env')
    printed = ''
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
      printed += String(text)
      return true
    })
  })

  afterEach(() => rm(folder, { recursive: true }))

  it('saves the answers in a file only its owner can read, and prints no key', async () => {
    await writeFile(path, 'WEB_PORT=5000\n', { mode: 0o644 })
    const asked: Settings[] = []
    await configure({
      path,
      ask: async (settings) => {
        asked.push(settings)
        return { use: 'browser', agent: 'anthropic', model: 'claude-opus-5-6', key }
      },
    })

    expect(asked).toMatchObject([{ use: 'browser', agent: 'keywords' }])
    expect(await readFile(path, 'utf8')).toContain(`WEB_PORT=5000\n`)
    expect(await readFile(path, 'utf8')).toContain(`ANTHROPIC_API_KEY=${key}\n`)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(printed).toContain('make start')
    expect(printed).not.toContain(key)
  })

  it('makes a new file only its owner can read', async () => {
    await configure({ path, ask: () => Promise.resolve({ use: 'mcp' }) })
    expect(await readFile(path, 'utf8')).toContain('INTENTFLOW_USE=mcp\n')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it('changes nothing when the questions are not all answered', async () => {
    await configure({ path, ask: () => Promise.reject(new Unanswered('Nothing was changed.')) })
    await expect(stat(path)).rejects.toThrow('ENOENT')
    expect(printed).toContain('make configure')
    expect(process.exitCode).toBeUndefined()
  })

  it('says what is wrong with a program, without a stack trace', async () => {
    const problem = new ProgramError('Claude Code could not be started: no such file.')
    await configure({ path, ask: () => Promise.reject(problem) })
    const { exitCode } = process
    process.exitCode = undefined
    expect(exitCode).toBe(1)
    await expect(stat(path)).rejects.toThrow('ENOENT')
    expect(printed).toContain(problem.message)
    expect(printed).toContain('Nothing was changed. `make configure` starts again.')
    expect(printed).not.toContain(' at ')
  })
})
