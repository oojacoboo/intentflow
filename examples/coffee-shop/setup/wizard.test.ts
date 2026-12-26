import * as prompts from '@clack/prompts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ProgramError, type ProgramSetup } from './program-setup.ts'
import { readSettings, type Settings } from './settings.ts'
import { askSettings as askWith } from './wizard.ts'

vi.mock('@clack/prompts', { spy: true })

const key = 'sk-ant-api03-not_a-real-key'

/** Answers the questions of one kind in turn, and leaves the ones after that at their default */
function choose(...answers: string[]) {
  vi.mocked(prompts.select).mockImplementation(({ initialValue }) =>
    Promise.resolve((answers.shift() ?? initialValue) as never),
  )
}

/** Stands in for a vendor's program, with what it answers each time it is asked who is signed in */
function program({
  isInstalled = true,
  isSignedIn = [false, true],
  signOut = { isConfirmed: true, isEmptied: true },
} = {}) {
  return {
    isInstalled: vi.fn<ProgramSetup['isInstalled']>().mockResolvedValue(isInstalled),
    install: vi.fn<ProgramSetup['install']>().mockResolvedValue(),
    isSignedIn: vi
      .fn<ProgramSetup['isSignedIn']>()
      .mockImplementation(() => Promise.resolve(isSignedIn.shift() ?? false)),
    signIn: vi.fn<ProgramSetup['signIn']>().mockResolvedValue(),
    signOut: vi.fn<ProgramSetup['signOut']>().mockResolvedValue(signOut),
    hasFiles: vi.fn<ProgramSetup['hasFiles']>().mockResolvedValue(false),
    deleteFiles: vi.fn<ProgramSetup['deleteFiles']>().mockResolvedValue(true),
  }
}

/** Never the real program, which may be signed in where this runs */
const askSettings = (settings: Settings, setup: ProgramSetup = program({ isSignedIn: [] })) =>
  askWith(settings, () => setup)

let printed: string

beforeEach(() => {
  printed = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    printed += String(text)
    return true
  })
  vi.mocked(prompts.password).mockResolvedValue(undefined as never)
  vi.mocked(prompts.confirm).mockResolvedValue(false)
})

describe('askSettings', () => {
  it('asks one question for MCP', async () => {
    choose('mcp')
    expect(await askSettings(readSettings(''))).toEqual({ use: 'mcp' })
    expect(prompts.select).toHaveBeenCalledOnce()
  })

  it('says that keywords are matched in the page', async () => {
    choose('browser', 'keywords')
    await askSettings(readSettings(''))
    const { options } = vi.mocked(prompts.select).mock.calls[1]![0]
    expect(options).toContainEqual({
      value: 'keywords',
      label: 'No Model, Keywords Only',
      hint: 'matched in the page, without a model; no account needed',
    })
  })

  it.each([
    '',
    'INTENTFLOW_USE=mcp',
    'INTENTFLOW_AGENT=openai\nINTENTFLOW_MODEL=my-model\nOPENAI_API_KEY=a',
  ])('keeps the settings %j when every answer is the default', async (text) => {
    choose()
    const { use, agent, model } = readSettings(text)
    expect(await askSettings(readSettings(text))).toEqual(
      use === 'mcp' ? { use } : { use, agent, ...(model && { model }) },
    )
  })

  it('takes a key without the spaces around it, and never shows it', async () => {
    choose('browser', 'anthropic')
    vi.mocked(prompts.password).mockResolvedValue(` ${key} `)
    expect(await askSettings(readSettings(''))).toEqual({
      use: 'browser',
      agent: 'anthropic',
      model: 'claude-opus-5-6',
      key,
    })
    expect(JSON.stringify(vi.mocked(prompts.select).mock.calls)).not.toContain(key)
    expect(printed).toContain('Git ignores')
    expect(printed).not.toContain(key)
  })

  it('takes a model that is typed', async () => {
    choose('browser', 'openai', '')
    vi.mocked(prompts.text).mockResolvedValue('gpt-7')
    expect(await askSettings(readSettings('OPENAI_API_KEY=a'))).toMatchObject({ model: 'gpt-7' })
  })

  it('stops when a question is cancelled', async () => {
    vi.mocked(prompts.select).mockResolvedValue(prompts.CANCEL_SYMBOL)
    await expect(askSettings(readSettings(''))).rejects.toThrow('Nothing was changed')
  })

  it('installs a program that is missing before its sign-in', async () => {
    choose('browser', 'claude-code')
    const setup = program({ isInstalled: false })
    expect(await askSettings(readSettings(''), setup)).toEqual({
      use: 'browser',
      agent: 'claude-code',
    })
    expect(setup.install).toHaveBeenCalledBefore(setup.signIn)
  })

  it('does not ask for a second sign-in', async () => {
    choose('browser', 'claude-code')
    // It stays signed in, however often it is asked
    const setup = program({ isSignedIn: [true, true] })
    await askSettings(readSettings(''), setup)
    expect(setup.install).not.toHaveBeenCalled()
    expect(setup.signIn).not.toHaveBeenCalled()
    expect(prompts.confirm).toHaveBeenCalledExactlyOnceWith({
      message: 'Claude Code is signed in. Sign in again?',
      initialValue: false,
    })
    expect(setup.signOut).not.toHaveBeenCalled()
  })

  it('saves nothing when the sign-in did not work', async () => {
    choose('browser', 'claude-code')
    const setup = program({ isSignedIn: [false, false] })
    await expect(askSettings(readSettings(''), setup)).rejects.toThrow('not signed in')
  })

  it.each([
    { answers: ['mcp'], saved: { use: 'mcp' } },
    { answers: ['browser', 'keywords'], saved: { use: 'browser', agent: 'keywords' } },
    { answers: ['browser', 'openai'], saved: { use: 'browser', agent: 'openai' } },
  ])('offers to sign a program out after $answers', async ({ answers, saved }) => {
    choose(...answers)
    vi.mocked(prompts.confirm).mockResolvedValue(true)
    const setup = program({ isSignedIn: [true, false] })
    expect(await askSettings(readSettings('OPENAI_API_KEY=a'), setup)).toMatchObject(saved)
    expect(prompts.confirm).toHaveBeenCalledExactlyOnceWith({
      message: 'Claude Code is still signed in, and you chose something else. Sign it out?',
      initialValue: true,
    })
    expect(setup.signOut).toHaveBeenCalledOnce()
    expect(printed).toContain('Claude Code is signed out.')
  })

  it('keeps the sign-in when the answer is no', async () => {
    choose('mcp')
    const setup = program({ isSignedIn: [true] })
    expect(await askSettings(readSettings(''), setup)).toEqual({ use: 'mcp' })
    expect(prompts.confirm).toHaveBeenCalledOnce()
    expect(setup.signOut).not.toHaveBeenCalled()
  })

  it('changes nothing when the question about signing out is cancelled', async () => {
    choose('mcp')
    vi.mocked(prompts.confirm).mockResolvedValue(prompts.CANCEL_SYMBOL as never)
    const setup = program({ isSignedIn: [true] })
    await expect(askSettings(readSettings(''), setup)).rejects.toThrow('Nothing was changed')
    expect(setup.signOut).not.toHaveBeenCalled()
  })

  it('says so when the program is still signed in afterwards', async () => {
    choose('mcp')
    vi.mocked(prompts.confirm).mockResolvedValue(true)
    await askSettings(readSettings(''), program({ isSignedIn: [true, true] }))
    expect(printed).toContain('`make clean` deletes it')
    expect(printed).not.toContain('is signed out')
  })

  it('does not call it a sign-out when the program did not confirm one', async () => {
    choose('mcp')
    vi.mocked(prompts.confirm).mockResolvedValue(true)
    const signOut = { isConfirmed: false, isEmptied: true }
    await askSettings(readSettings(''), program({ isSignedIn: [true, false], signOut }))
    expect(printed).toContain('Signing Claude Code out')
    expect(printed).toContain('may still be valid at the vendor')
    expect(printed).not.toContain('is signed out')
  })

  it('goes on with the answers when files of the program could not be deleted', async () => {
    choose('mcp')
    vi.mocked(prompts.confirm).mockResolvedValue(true)
    const signOut = { isConfirmed: true, isEmptied: false }
    const setup = program({ isSignedIn: [true, false], signOut })
    expect(await askSettings(readSettings(''), setup)).toEqual({ use: 'mcp' })
    expect(printed).toContain('`make clean` deletes it')
    expect(printed).not.toContain('is signed out')
  })

  it('offers to delete what a program left that is gone', async () => {
    choose('mcp')
    vi.mocked(prompts.confirm).mockResolvedValue(true)
    const setup = program()
    setup.isSignedIn.mockRejectedValue(new ProgramError('Claude Code could not be started.'))
    setup.hasFiles.mockResolvedValue(true)
    expect(await askSettings(readSettings(''), setup)).toEqual({ use: 'mcp' })
    expect(prompts.confirm).toHaveBeenCalledExactlyOnceWith({
      message: expect.stringContaining('files of it are still there'),
      initialValue: true,
    })
    expect(setup.deleteFiles).toHaveBeenCalledOnce()
    expect(setup.signOut).not.toHaveBeenCalled()
  })

  it('asks nothing about a program that is not signed in, or was never installed', async () => {
    choose('mcp', 'mcp')
    await askSettings(readSettings(''), program({ isSignedIn: [false] }))
    const missing = program()
    missing.isSignedIn.mockRejectedValue(new ProgramError('Claude Code could not be started.'))
    expect(await askSettings(readSettings(''), missing)).toEqual({ use: 'mcp' })
    expect(prompts.confirm).not.toHaveBeenCalled()
  })
})
