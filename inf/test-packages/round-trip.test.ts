import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFlowClient, keywordMatcher, type FlowAgent } from '@intentflow/core/runtime'
import { agUiAgent } from '@intentflow/react'
import { createAgentHandler } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test'
import { createShop } from './registry.ts'

test('keywords open a Flow, and an event runs its handler', async () => {
  const keys: string[] = []
  const client = createFlowClient({
    registry: createShop((key) => keys.push(key)),
    matcher: keywordMatcher(),
  })
  await client.prompt('Order a latte')
  const [opened] = client.getState().flows
  assert(opened)
  assert.equal(opened.state, 'review')
  const { instanceId } = opened
  assert.equal(await client.send(instanceId, { type: 'SELECT_SIZE', size: 'large' }), true)
  assert.equal(await client.send(instanceId, 'CONFIRM'), true)
  assert.deepEqual(client.getState().errors, {})
  assert.deepEqual(client.getState().flows[0]?.context, { size: 'large', orderId: 'A7' })
  assert.deepEqual(keys, [`${instanceId}:CONFIRM:0`])
})

/** Asks an endpoint in this process. Its model opens a Flow, and talks about it in the next request */
function askEndpoint(): { agent: FlowAgent; countRequests: () => number } {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  }
  const input = JSON.stringify({ unmatched: [], drink: 'mocha', confidence: 1 })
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
  const handler = createAgentHandler(aiSdkAgent({ model }))
  let requests = 0
  const agent = agUiAgent({
    url: 'https://shop.example/agent',
    fetch(url, init) {
      requests += 1
      return handler(new Request(url, init))
    },
  })
  return { agent, countRequests: () => requests }
}

test('one message goes through the endpoint, and the page opens the Flow itself', async () => {
  const { agent, countRequests } = askEndpoint()
  const client = createFlowClient({ registry: createShop(), agent })
  await client.prompt('Order a mocha')

  const { flows, messages, toolCalls, errors } = client.getState()
  assert.deepEqual(errors, {})
  assert.deepEqual(flows[0]?.props, { drink: 'mocha', price: 4.5 })
  assert.deepEqual(
    toolCalls.map(({ name, status }) => [name, status]),
    [['order_place', 'done']],
  )
  const last = messages.at(-1)
  assert(last?.role === 'assistant')
  assert.equal(last.text, 'Please confirm.')
  assert.equal(countRequests(), 2)

  assert.equal(await client.send(flows[0].instanceId, 'CONFIRM'), true)
  assert.equal(client.getState().flows[0]?.context.orderId, 'A7')
  // A press never asks the model
  assert.equal(countRequests(), 2)
})
