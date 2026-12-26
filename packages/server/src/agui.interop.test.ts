import { HttpAgent, type AgentSubscriber } from '@ag-ui/client'
import { FlowError } from '@intentflow/core'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createAgentHandler, type AgentHandlerOptions, type ModelAgent } from './index.ts'

beforeEach(() => {
  // The AG-UI client logs every run that fails
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

/** A stock client. As over a network, reading the response fails once the request is aborted */
function connect(run: ModelAgent['run'], options: AgentHandlerOptions = {}): HttpAgent {
  const handler = createAgentHandler({ run }, { onError: () => {}, ...options })
  const agent = new HttpAgent({
    url: 'https://shop.test/agent',
    threadId: 'thread-1',
    initialState: { theme: 'dark' },
    fetch: async (url, init) => {
      const response = await handler(new Request(url, init))
      const { signal } = init
      const body = response.body?.pipeThrough(new TransformStream(), signal ? { signal } : {})
      return new Response(body, response)
    },
  })
  agent.addMessage({ id: 'user-1', role: 'user', content: 'a latte' })
  return agent
}

const tools = [
  { name: 'order_place', description: 'Order drinks', parameters: { type: 'object' } },
  { name: 'menu_browse', description: 'See the drinks', parameters: { type: 'object' } },
]

describe('a stock HttpAgent', () => {
  test('puts the text and the calls of a step into one message, with what was kept', async () => {
    const agent = connect(async ({ write, call, keep }) => {
      write('One moment.')
      call('order_place', { drink: 'latte' })
      call('menu_browse', {})
      keep({ signed: 'yes' })
    })
    const onRunFinishedEvent = vi.fn<NonNullable<AgentSubscriber['onRunFinishedEvent']>>()
    await agent.runAgent({ tools }, { onRunFinishedEvent })

    expect(agent.messages).toMatchObject([
      { role: 'user' },
      {
        role: 'assistant',
        content: 'One moment.',
        toolCalls: [
          {
            function: { name: 'order_place', arguments: '{"drink":"latte"}' },
            encryptedValue: '{"signed":"yes"}',
          },
          { function: { name: 'menu_browse', arguments: '{}' } },
        ],
      },
    ])
    const [, message] = agent.messages
    const calls = message!.role === 'assistant' ? message!.toolCalls! : []
    expect(calls[1]).not.toHaveProperty('encryptedValue')
    expect(onRunFinishedEvent.mock.calls[0]?.[0]).toMatchObject({
      outcome: 'success',
      pendingToolCallIds: calls.map(({ id }) => id),
    })
    expect(agent.state).toEqual({ theme: 'dark' })
  })

  test("has the endpoint's own calls with their results, and none of them as pending", async () => {
    const agent = connect(async ({ runTool, write }) => {
      await runTool('search', { query: 'milk' }, () => ({ pages: 2 }))
      write('We have oat milk.')
    })
    const onRunFinishedEvent = vi.fn<NonNullable<AgentSubscriber['onRunFinishedEvent']>>()
    await agent.runAgent({ tools }, { onRunFinishedEvent })
    expect(agent.messages.map(({ role }) => role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ])
    expect(onRunFinishedEvent.mock.calls[0]?.[0]).toMatchObject({ pendingToolCallIds: [] })
  })

  test('reads what went wrong in a run, and works on after it', async () => {
    let isClosed = true
    const agent = connect(async ({ write }) => {
      if (isClosed) throw new FlowError('SERVICE_UNAVAILABLE', 'The kitchen is closed.')
      write('Here you go.')
    })
    const onRunErrorEvent = vi.fn<NonNullable<AgentSubscriber['onRunErrorEvent']>>()
    await agent.runAgent({}, { onRunErrorEvent })
    expect(onRunErrorEvent.mock.calls[0]?.[0]).toMatchObject({
      event: { message: 'The kitchen is closed.', code: 'SERVICE_UNAVAILABLE' },
    })
    isClosed = false
    await agent.runAgent()
    expect(agent.messages.at(-1)).toMatchObject({ content: 'Here you go.' })
  })

  test('rejects a request that the endpoint refuses, with its status and payload', async () => {
    const agent = connect(async () => {}, {
      resolveSession: () => {
        throw new FlowError('AUTH_REQUIRED', 'Please sign in')
      },
    })
    await expect(agent.runAgent()).rejects.toMatchObject({
      status: 401,
      payload: { code: 'AUTH_REQUIRED', message: 'Please sign in' },
    })
  })

  test('stops the agent of the endpoint when its run is aborted', async () => {
    let signal: AbortSignal | undefined
    const agent = connect(async (step) => {
      ;({ signal } = step)
      step.write('One moment')
      await new Promise(() => {})
    })
    const running = agent.runAgent()
    await vi.waitFor(() => expect(signal).toBeDefined())
    agent.abortRun()
    await running
    await vi.waitFor(() => expect(signal?.aborted).toBe(true))
  })
})
