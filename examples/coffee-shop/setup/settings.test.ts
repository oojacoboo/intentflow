import { describe, expect, it } from 'vitest'
import {
  applyAnswers,
  currentSettings,
  readSettings,
  settingsFrom,
  SettingsError,
  valueProblem,
} from './settings.ts'

const key = 'sk-ant-api03-not_a-real-key'

describe('readSettings', () => {
  it('is the browser with keywords when nothing is set', () => {
    const defaults = {
      use: 'browser',
      agent: 'keywords',
      hasKey: { anthropic: false, openai: false },
    }
    expect(readSettings('')).toEqual(defaults)
    expect(readSettings('#INTENTFLOW_USE=mcp\nINTENTFLOW_AGENT=\nWEB_PORT=5000\n')).toEqual(
      defaults,
    )
  })

  it('does not choose a model because there is a key', () => {
    expect(readSettings(`ANTHROPIC_API_KEY=${key}\n`)).toEqual({
      use: 'browser',
      agent: 'keywords',
      hasKey: { anthropic: true, openai: false },
    })
  })

  it('fills in the default model of a provider, and leaves a program its own', () => {
    expect(readSettings('INTENTFLOW_AGENT=anthropic').model).toBe('claude-opus-5-6')
    expect(readSettings('INTENTFLOW_AGENT=openai').model).toBe('gpt-6.2-sol')
    expect(readSettings('INTENTFLOW_AGENT=openai\nINTENTFLOW_MODEL=claude-haiku-5-5').model).toBe(
      'claude-haiku-5-5',
    )
    expect(readSettings('INTENTFLOW_AGENT=claude-code')).not.toHaveProperty('model')
  })

  it('never returns a key', () => {
    const settings = readSettings(`INTENTFLOW_AGENT=anthropic\nANTHROPIC_API_KEY=${key}`)
    expect(JSON.stringify(settings)).not.toContain(key)
  })

  it('refuses a value that means nothing', () => {
    expect(() => settingsFrom({ INTENTFLOW_USE: 'phone' })).toThrow(
      new SettingsError('INTENTFLOW_USE is "phone" in .env; it can be browser, mcp'),
    )
    expect(() => settingsFrom({ INTENTFLOW_AGENT: 'gemini' })).toThrow(SettingsError)
  })
})

describe('currentSettings', () => {
  it('starts from the defaults when a setting is not valid, and keeps the rest', () => {
    const { text, settings, problem } = currentSettings(
      `INTENTFLOW_AGENT=gemini\nOPENAI_API_KEY=${key}\n`,
    )
    expect(problem).toContain('INTENTFLOW_AGENT is "gemini"')
    expect(settings).toMatchObject({ agent: 'keywords', hasKey: { openai: true } })
    expect(readSettings(applyAnswers(text, { use: 'mcp' }))).toMatchObject({ use: 'mcp' })
  })
})

describe('applyAnswers', () => {
  it('writes a new file', () => {
    expect(applyAnswers('', { use: 'browser', agent: 'keywords' })).toBe(
      '# Written by `make configure`; .env.dist describes every variable\n' +
        'INTENTFLOW_USE=browser\nINTENTFLOW_AGENT=keywords\n',
    )
  })

  it('keeps every unrelated line and comment, in its place', () => {
    const text = [
      '# My ports',
      'WEB_PORT=5000 # taken',
      '',
      '  export INTENTFLOW_USE = mcp',
      '#INTENTFLOW_AGENT=claude-code',
      "SITE_PORT='5003'",
      `OPENAI_API_KEY=${key}`,
      'WEB_PORT_OLD=1',
    ].join('\n')
    expect(
      applyAnswers(text, { use: 'browser', agent: 'anthropic', model: 'claude-haiku-5-5', key }),
    ).toBe(
      [
        '# My ports',
        'WEB_PORT=5000 # taken',
        '',
        'INTENTFLOW_USE=browser',
        '#INTENTFLOW_AGENT=claude-code',
        "SITE_PORT='5003'",
        `OPENAI_API_KEY=${key}`,
        'WEB_PORT_OLD=1',
        'INTENTFLOW_AGENT=anthropic',
        'INTENTFLOW_MODEL=claude-haiku-5-5',
        `ANTHROPIC_API_KEY=${key}`,
        '',
      ].join('\n'),
    )
  })

  it('changes nothing when the answers are the current settings', () => {
    const text = `INTENTFLOW_USE=browser\nINTENTFLOW_AGENT=openai\nINTENTFLOW_MODEL=claude-haiku-5-5\nOPENAI_API_KEY=${key}\n`
    expect(applyAnswers(text, { use: 'browser', agent: 'openai', model: 'claude-haiku-5-5' })).toBe(
      text,
    )
  })

  it('leaves the agent alone when the example is used through MCP', () => {
    const text = `INTENTFLOW_USE=browser\nINTENTFLOW_AGENT=openai\nINTENTFLOW_MODEL=claude-haiku-5-5\n`
    expect(applyAnswers(text, { use: 'mcp' })).toBe(text.replace('browser', 'mcp'))
  })

  it('drops the model of the agent before, and keeps its key', () => {
    const text = `INTENTFLOW_AGENT=anthropic\nINTENTFLOW_MODEL=claude-opus-5-6\nANTHROPIC_API_KEY=${key}\n`
    expect(applyAnswers(text, { use: 'browser', agent: 'claude-code' })).toBe(
      `INTENTFLOW_AGENT=claude-code\nANTHROPIC_API_KEY=${key}\nINTENTFLOW_USE=browser\n`,
    )
  })

  it('keeps a model set by hand for the same program', () => {
    const text =
      'INTENTFLOW_USE=browser\nINTENTFLOW_AGENT=claude-code\nINTENTFLOW_MODEL=claude-haiku-5-5\n'
    expect(applyAnswers(text, { use: 'browser', agent: 'claude-code' })).toBe(text)
  })

  it('leaves one assignment where there were two', () => {
    const changed = applyAnswers('INTENTFLOW_USE=mcp\nA=1\nINTENTFLOW_USE=mcp\n', {
      use: 'browser',
      agent: 'keywords',
    })
    expect(changed).toBe('INTENTFLOW_USE=browser\nA=1\nINTENTFLOW_AGENT=keywords\n')
  })

  it('refuses a value that .env would read differently, without repeating it', () => {
    const unsafeKey = 'a$b\nC=1'
    const write = () =>
      applyAnswers('', {
        use: 'browser',
        agent: 'openai',
        model: 'claude-haiku-5-5',
        key: unsafeKey,
      })
    expect(write).toThrow(SettingsError)
    expect(write).not.toThrow(unsafeKey)
  })
})

describe('valueProblem', () => {
  it.each(['claude-opus-5-6', 'gpt-6.2-sol', 'ft:claude-haiku-5-5:shop::a1', key])(
    'accepts %s',
    (value) => {
      expect(valueProblem(value)).toBeUndefined()
    },
  )

  it.each(['', 'two words', 'a#b', '"quoted"', 'a$b', 'a\nb'])('refuses %j', (value) => {
    expect(valueProblem(value)).toBeDefined()
  })
})
