import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLIENT_MESSAGE_KEY, type ClientMessage, type FlowSnapshot } from '@intentflow/core'
import { createAgUiClient } from '@intentflow/react'
import { createFlowServer, createLocalAgent, runAgent } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test'
import { createShop } from './flow-server.ts'

const session = { userId: 'ada' }

/** Runs a prompt or a client message through a Flow server, and returns the snapshots it answers with */
function openThread() {
  const flows = createShop()
  return async (request: string | ClientMessage): Promise<FlowSnapshot[]> => {
    const isPrompt = typeof request === 'string'
    const run = runAgent(
      flows,
      {
        threadId: 'thread-1',
        runId: crypto.randomUUID(),
        messages: isPrompt ? [{ id: 'message-1', role: 'user', content: request }] : [],
        tools: [],
        context: [],
        forwardedProps: isPrompt ? {} : { [CLIENT_MESSAGE_KEY]: request },
      },
      session,
    )
    const snapshots: FlowSnapshot[] = []
    for await (const event of run) {
      if ('activityType' in event && 'content' in event)
        snapshots.push(event.content as FlowSnapshot)
    }
    return snapshots
  }
}

test('a prompt opens a Flow, and an event runs its handler', async () => {
  const run = openThread()
  const [opened] = await run('Order a mocha')
  assert(opened)
  assert.equal(opened.state, 'review')
  assert.deepEqual(opened.props, { drink: 'mocha', price: 4.5 })

  const { instanceId } = opened
  const confirmed = await run({
    type: 'event',
    eventId: 'event-1',
    instanceId,
    event: { type: 'CONFIRM' },
  })
  assert.deepEqual(
    confirmed.map(({ state }) => state),
    ['processing', 'done'],
  )
  assert.equal(confirmed.at(-1)?.context.orderId, 'A7')
})

test('a dismissed Flow is gone from its thread', async () => {
  const run = openThread()
  const [opened] = await run('Order a latte')
  assert(opened)
  const { instanceId } = opened
  const [dismissed] = await run({ type: 'dismiss', eventId: 'event-1', instanceId })
  assert.equal(dismissed?.status, 'dismissed')
  assert.deepEqual(await run({ type: 'sync' }), [])
})

test('the React client drives the Flow server', async () => {
  const client = createAgUiClient({ agent: createLocalAgent(createShop(), { session }) })
  await client.prompt('Order a latte')
  const instanceId = client.getState().flows[0]?.instanceId
  assert(instanceId)
  assert.equal(await client.send(instanceId, 'CONFIRM'), true)
  assert.equal(client.getState().flows[0]?.context.orderId, 'A7')
})

test('a click counts for the Flow on the screen, and not for one that has changed since', async () => {
  const flows = createShop()
  const openPage = () =>
    createAgUiClient({ agent: createLocalAgent(flows, { session }), threadId: 'thread-1' })
  const [page, other] = [openPage(), openPage()]
  await page.prompt('Order a latte')
  await other.sync()
  const instanceId = page.getState().flows[0]?.instanceId
  assert(instanceId)
  assert.equal(await other.send(instanceId, { type: 'SELECT_SIZE', size: 'large' }), true)

  assert.equal(await page.send(instanceId, 'CONFIRM'), false)
  assert.equal(page.getState().errors[instanceId]?.code, 'STATE_CONFLICT')
  assert.equal(page.getState().flows[0]?.context.size, 'large')
  assert.equal(await page.send(instanceId, 'CONFIRM'), true)
})

test('an agent on the AI SDK opens a Flow and talks about it', async () => {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  }
  const input = JSON.stringify({ drink: 'mocha' })
  const answers = [
    [
      { type: 'tool-call', toolCallId: 'call-1', toolName: 'order_place', input },
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
    ],
    [
      { type: 'text-start', id: 'text' },
      { type: 'text-delta', id: 'text', delta: 'Please ' },
      { type: 'text-delta', id: 'text', delta: 'confirm.' },
      { type: 'text-end', id: 'text' },
      { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
    ],
  ] as const
  const model = new MockLanguageModelV4({
    doStream: answers.map((chunks) => ({
      stream: simulateReadableStream({ chunks: [...chunks] }),
    })),
  })
  const { registry } = createShop()
  const flows = createFlowServer({ registry, agent: aiSdkAgent({ model }) })
  const client = createAgUiClient({ agent: createLocalAgent(flows, { session }) })
  await client.prompt('Order a mocha')

  const { flows: open, messages, toolCalls, errors } = client.getState()
  assert.deepEqual(errors, {})
  assert.deepEqual(open[0]?.props, { drink: 'mocha', price: 4.5 })
  assert.deepEqual(
    toolCalls.map(({ name, status }) => [name, status]),
    [['order_place', 'done']],
  )
  const last = messages.at(-1)
  assert(last?.role === 'assistant')
  assert.equal(last.text, 'Please confirm.')
})
