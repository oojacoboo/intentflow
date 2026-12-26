import { describe, expect, it } from 'vitest'
import { readSettings } from './settings.ts'
import { describeAgent, startMessage } from './start-message.ts'

const places = {
  mcpUrl: 'http://localhost:4102/mcp',
  repository: '/home/kim/intent-flow',
  dockerFolder: '/usr/local/bin',
}

describe('describeAgent', () => {
  it.each([
    ['', 'keywords, no model (`make configure` connects one)'],
    ['INTENTFLOW_AGENT=anthropic\nANTHROPIC_API_KEY=secret', 'Claude Opus 5.6 (claude-opus-5-6)'],
    ['INTENTFLOW_AGENT=openai\nINTENTFLOW_MODEL=my-model\nOPENAI_API_KEY=secret', 'my-model'],
    [
      'INTENTFLOW_AGENT=openai',
      'GPT-6.2 Sol (gpt-6.2-sol), but OPENAI_API_KEY is not in .env; run `make configure`',
    ],
    ['INTENTFLOW_AGENT=claude-code', 'Claude Code, with your Claude subscription'],
  ])('describes %j', (text, description) => {
    expect(describeAgent(readSettings(text))).toBe(description)
  })
})

describe('startMessage', () => {
  it('gives the link, what answers and the MCP address in the browser', () => {
    const message = startMessage({
      ...places,
      settings: readSettings(''),
      webUrl: 'http://localhost:4100',
    })
    expect(message.trim().split('\n')).toEqual([
      'Coffee shop:  http://localhost:4100',
      'Answered by:  keywords, no model (`make configure` connects one)',
      'MCP server:   http://localhost:4102/mcp',
    ])
  })

  it('says how to connect each agent', () => {
    const message = startMessage({ ...places, settings: readSettings('INTENTFLOW_USE=mcp') })
    expect(message).toContain(
      'claude mcp add --transport http coffee-shop http://localhost:4102/mcp\n',
    )
    // Over the address, Codex cannot ask the user to confirm an order
    expect(message).toContain(
      'codex mcp add coffee-shop -- /home/kim/intent-flow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio\n',
    )
    expect(message).toContain(
      '/home/kim/intent-flow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio\n',
    )
    expect(message).toContain(
      'Both use the shop that runs here, so an order made with one is there with the other.',
    )
  })

  it('gives Claude Desktop an entry that is valid JSON', () => {
    const message = startMessage({
      ...places,
      repository: '/home/kim/my "flows"',
      settings: readSettings('INTENTFLOW_USE=mcp'),
    })
    const entry = /^ {2}"coffee-shop": [^]*?^ {2}\}/m.exec(message)?.[0]
    expect(JSON.parse(`{${entry}}`)).toEqual({
      'coffee-shop': {
        command: '/home/kim/my "flows"/inf/bin/run',
        args: ['pnpm', '--silent', '--filter', '@intentflow/coffee-shop', 'run', 'mcp:stdio'],
        env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
      },
    })
    expect(message).toContain(`'/home/kim/my "flows"/inf/bin/run' pnpm`)
  })
})
