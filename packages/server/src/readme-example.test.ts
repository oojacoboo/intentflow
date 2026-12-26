import { MockLanguageModelV4 } from 'ai/test'
import { expect, test, vi } from 'vitest'
import { createAgentHandler, type ModelStep } from './index.ts'
import { createMatchRoute, remoteMatcher } from './matcher-example.test-d.ts'
import { ownAgent } from './own-agent-example.test-d.ts'
import { createEndpoint } from './readme-example.test-d.ts'
import {
  askFromPage,
  createShopRegistry,
  customer,
  post,
  runInput,
  textIn,
  withFit,
} from './testing/fixtures.ts'
import { call, modelThat, text } from './testing/model.ts'

// @ts-expect-error Vite provides it; TypeScript has no type for it here
const texts = import.meta.glob(['../README.md', './*example.test-d.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

test.each([
  './readme-example.test-d.ts',
  './own-agent-example.test-d.ts',
  './matcher-example.test-d.ts',
])('the README shows %s, which is compiled', (path) => {
  expect(texts['../README.md']).toContain(`\`\`\`ts\n${texts[path]}\`\`\`\n`)
})

test('the README says first what the package is', () => {
  expect(texts['../README.md']).toMatch(
    /^# @intentflow\/server\n\nThe one endpoint a page needs for a model\. It holds no Flows\.\s/,
  )
})

test('the endpoint of the example answers from the help pages, and only who is signed in', async () => {
  const model = modelThat([call('search_help', { query: 'nuts' })], text('It has no nuts.'))
  const handler = createEndpoint(model, {
    findUser: async (cookie) => (cookie === 'session=ada' ? { id: 'ada' } : undefined),
    searchHelpPages: async (query) => [{ title: query, text: 'None of our drinks has nuts.' }],
  })
  const refused = await handler(post(runInput('any nuts?')))
  expect(refused.status).toBe(401)
  expect(await refused.json()).toMatchObject({ message: 'Please sign in.' })

  const { events } = await askFromPage('any nuts?', {
    handler: async (request) => {
      const headers = { 'content-type': 'application/json', cookie: 'session=ada' }
      return handler(post(await request.text(), { headers }))
    },
  })
  expect(textIn(events)).toBe('It has no nuts.')
  expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('None of our drinks has nuts.')
})

test('the agent of the example leaves its calls to the client and goes on with their results', async () => {
  const given: ModelStep['messages'][] = []
  const agent = ownAgent(async ({ messages }) => {
    given.push(messages)
    return messages.at(-1)!.role === 'tool'
      ? { text: 'Here it is.', calls: [] }
      : { text: 'One moment.', calls: [{ name: 'order_place', input: {} }], reasoning: 'hm' }
  })
  const { events, bodies } = await askFromPage('a latte', {
    handler: createAgentHandler(agent),
    tools: { order_place: () => 'open' },
  })
  expect(bodies).toHaveLength(2)
  expect(textIn(events)).toBe('One moment.Here it is.')
  expect(given[1]?.slice(1)).toMatchObject([
    { role: 'assistant', content: 'One moment.', kept: { reasoning: 'hm' } },
    { role: 'tool', toolName: 'order_place', result: 'open' },
  ])
})

test('the matcher of the example asks its route', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [
        {
          type: 'tool-call',
          toolCallId: 'a',
          toolName: 'order_place',
          input: JSON.stringify(withFit('order_place', { drink: 'latte' })),
        },
      ],
      finishReason: { unified: 'tool-calls', raw: undefined },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    },
  })
  const route = createMatchRoute(model)
  const { signal } = new AbortController()
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) =>
    route(new Request(new URL(path, 'https://shop.test'), init)),
  )
  try {
    const { registry } = createShopRegistry()
    const tools = registry.toToolDefinitions({ session: customer })
    expect(await remoteMatcher.match({ text: 'a latte', messages: [], tools, signal })).toEqual({
      type: 'candidates',
      candidates: [
        { intentId: 'order.place', entities: { drink: 'latte' }, confidence: 1, unmatched: [] },
      ],
    })
  } finally {
    vi.unstubAllGlobals()
  }
})
