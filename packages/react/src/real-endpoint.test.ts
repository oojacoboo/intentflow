import { createFlowClient } from '@intentflow/core/runtime'
import { createAgentHandler, type ModelAgent } from '@intentflow/server'
import { expect, test } from 'vitest'
import { agUiAgent } from './agui-agent.ts'
import { createShop } from './shop.test.fixture.ts'

type Step = Parameters<ModelAgent['run']>[0]
type Handler = ReturnType<typeof createAgentHandler>

/** A model of the test, which does one thing for each request and notes what it was given */
function createModel(...answers: ((step: Step) => void | Promise<void>)[]) {
  const steps: Step[] = []
  const model: ModelAgent = {
    async run(step) {
      steps.push(step)
      await answers[Math.min(steps.length, answers.length) - 1]?.(step)
    },
  }
  return { model, steps }
}

/** A page whose requests go to these handlers in turn, with what they were asked for in total */
function openPage(...handlers: Handler[]) {
  let requests = 0
  const client = createFlowClient({
    registry: createShop().registry,
    agent: agUiAgent({
      url: 'https://shop.test/agent',
      fetch: (url, init) => handlers[requests++ % handlers.length]!(new Request(url, init)),
    }),
  })
  return { client, countRequests: () => requests }
}

/** The arguments of a tool with the reading that says that they hold all of the request */
const fits = (input: object) => ({ unmatched: [], confidence: 1, ...input })

test('one message in two requests, to two handlers of `createAgentHandler`', async () => {
  const first = createModel((step) => {
    step.write('One moment.')
    step.keep({ reasoning: 'They want a mocha' })
    step.call('order_place', fits({ drink: 'mocha' }))
  })
  const second = createModel(async (step) => {
    const answer = await step.runTool('search_help', { query: 'milk' }, () => ['Oat milk'])
    step.write(`Here is your mocha. We have ${answer.join()}.`)
  })
  const { client, countRequests } = openPage(
    createAgentHandler(first.model),
    createAgentHandler(second.model),
  )
  await client.prompt('A mocha, please')

  expect(client.getState()).toMatchObject({
    status: 'idle',
    errors: {},
    flows: [{ intentId: 'order.place', props: { drink: 'Mocha' } }],
    toolCalls: [
      { name: 'order_place', status: 'done' },
      { name: 'search_help', status: 'done', result: ['Oat milk'] },
    ],
  })
  expect(client.getState().messages).toMatchObject([
    { role: 'user', text: 'A mocha, please' },
    { role: 'assistant', text: 'One moment.' },
    { role: 'flow' },
    { role: 'assistant', text: 'Here is your mocha. We have Oat milk.' },
  ])
  expect(countRequests()).toBe(2)
  expect(second.steps[0]?.messages).toMatchObject([
    { role: 'user', content: 'A mocha, please' },
    {
      role: 'assistant',
      content: 'One moment.',
      toolCalls: [{ name: 'order_place', input: fits({ drink: 'mocha' }) }],
      kept: { reasoning: 'They want a mocha' },
    },
    {
      role: 'tool',
      toolName: 'order_place',
      result: { flow: { title: 'Place Order', status: 'open' } },
    },
  ])
})

test('the Flows of the second request are those of the first', async () => {
  const { model, steps } = createModel(
    (step) => step.write('Hello!'),
    (step) => step.call('order_place', fits({ drink: 'latte' })),
    (step) => step.write('There are two now.'),
  )
  const { client } = openPage(createAgentHandler(model))
  await client.invoke('order.place', { drink: 'mocha' })
  await client.prompt('Hello')
  await client.prompt('And a latte')
  expect(client.getState().flows).toHaveLength(2)
  expect(steps).toHaveLength(3)
  expect(steps[1]?.flows).toMatchObject([
    { title: 'Place Order', data: { props: { drink: 'Mocha' } } },
  ])
  expect(steps[2]?.flows).toEqual(steps[1]?.flows)
})

test('a question ends the turn without a further request', async () => {
  const { model } = createModel(
    (step) => step.call('order_place', { drink: 'latte', unmatched: ['a cake'], confidence: 1 }),
    (step) =>
      step.call('ask_clarification', {
        message: 'We have no cake. Just the latte?',
        options: [{ label: 'Yes', tool: 'order_place', input: { drink: 'latte' } }],
      }),
    (step) => step.write('This is never said.'),
  )
  const { client, countRequests } = openPage(createAgentHandler(model))
  await client.prompt('A latte with a cake')
  expect(client.getState()).toMatchObject({ status: 'idle', flows: [], errors: {} })
  expect(client.getState().clarification).toMatchObject({
    message: 'We have no cake. Just the latte?',
    options: [{ label: 'Yes', intentId: 'order.place', entities: { drink: 'latte' } }],
  })
  // One that was refused, and the one with the question
  expect(countRequests()).toBe(2)
})

test('what the endpoint refuses is said in its words', async () => {
  const { model, steps } = createModel()
  const { client } = openPage(createAgentHandler(model, { maximumInputLength: 10 }))
  await client.prompt('A latte')
  expect(client.getState().errors['']?.code).toBe('INVALID_MESSAGE')
  expect(steps).toEqual([])
})
