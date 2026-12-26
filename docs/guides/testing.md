# Testing

Most of a Flow can be tested without a browser and without a model, because the state machine, the server
and the component meet only through snapshots and events. Test each at the place where it can go wrong:

| What you want to know | How | Needs |
|---|---|---|
| Does the machine allow and refuse the right things? | The machine functions of `@intentflow/core` | Nothing |
| Do hydration, handlers and permissions work together? | A real Flow server in the test | Your own services, or stand-ins |
| Which Flow does a sentence open? | `prompt` on that Flow server | The keyword matcher |
| What may an agent do, and what not? | `prompt` with a scripted model | The AI SDK's mock model |
| Does each state look and act right? | `@intentflow/react/testing` | jsdom |
| Does it work when a person uses it? | Playwright | A browser |

The samples use [Vitest](https://vitest.dev) and the coffee shop of the
[example app](../../examples/coffee-shop/README.md), whose own tests follow the same plan.

## The Machine Alone

`startMachine` starts a Flow from its props and `applyEvent` moves it on. Both are plain functions: no
server, no actor, nothing to clean up. In `definition.test.ts`:

<!-- sample file flows/order/place/definition.ts
export { placeOrderFlow, type PlaceOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

<!-- sample file shop/order.ts
export { draftLine, type Order } from 'repo/examples/coffee-shop/shop/order.ts'
-->

```ts [definition.test.ts]
import { acceptedEvents, applyEvent, startMachine } from '@intentflow/core'
import { expect, test } from 'vitest'
import { placeOrderFlow } from './flows/order/place/definition.ts'
import { draftLine } from './shop/order.ts'

const props = {
  lines: [draftLine('latte')],
  notice: null,
  paymentMethods: [{ id: 'visa-4242', label: 'Visa ending 4242' }],
  pickupPlace: '12 Market Street',
}

test('an empty order cannot be placed', () => {
  const start = startMachine(placeOrderFlow, props)
  expect(acceptedEvents(placeOrderFlow, start)).toContain('CONFIRM')

  const { state, changed } = applyEvent(placeOrderFlow, start, {
    type: 'REMOVE_ITEM',
    item: 'latte',
  })
  expect(changed).toBe(true)
  expect(state.context.lines).toEqual([])
  expect(acceptedEvents(placeOrderFlow, state)).not.toContain('CONFIRM')
})
```

Use this for guards and context that have many cases. For a Flow with two buttons, the next kind of test
already covers the machine.

## Hydration and Handlers

Run the real Flow server. It checks entities, permissions, ownership and payloads exactly as in
production, and `createMemoryStore` is the default, so there is nothing to set up. The only thing to replace
is what lies behind your handlers, such as the payment provider.

A small helper, `server/testing.ts`, keeps the tests short:

<!-- sample file server/registry.ts
export { createCoffeeShopFlows } from 'repo/examples/coffee-shop/server/registry.ts'
-->

<!-- sample file shop/shop.ts
export { createShop } from 'repo/examples/coffee-shop/shop/shop.ts'
-->

```ts [server/testing.ts]
import type { Session } from '@intentflow/core'
import type { FlowOutput } from '@intentflow/server'
import { createShop } from '../shop/shop.ts'
import { createCoffeeShopFlows } from './registry.ts'

const alex = { userId: 'alex' }
const threadId = 'thread-1'

async function collect(outputs: AsyncIterable<FlowOutput>) {
  const all: FlowOutput[] = []
  for await (const output of outputs) all.push(output)
  return {
    all,
    snapshots: all.flatMap((output) => (output.type === 'flow' ? [output.snapshot] : [])),
    errors: all.flatMap((output) => (output.type === 'error' ? [output.error] : [])),
  }
}

/** The real Flow server, with a clock that the test sets */
export function openCoffeeShop() {
  let time = Date.now()
  const shop = createShop({ now: () => time, paymentDelay: 0 })
  const flows = createCoffeeShopFlows({ shop, now: () => time })
  return {
    shop,
    pass: (seconds: number) => {
      time += seconds * 1000
    },
    prompt: (text: string) => collect(flows.prompt({ text, session: alex, threadId })),
    invoke: (intentId: string, entities?: Record<string, unknown>, session: Session = alex) =>
      collect(flows.invoke({ intentId, entities, session, threadId })),
    send: (
      instanceId: string,
      type: string,
      { eventId = crypto.randomUUID(), session = alex }: { eventId?: string; session?: Session } = {},
    ) => collect(flows.send({ instanceId, event: { type }, eventId, session, threadId })),
  }
}
```

`now` is an option of `createFlowServer` and of `createMemoryStore`, so a test about time needs no fake
timers. Then test the things that hurt when they are wrong, here in `server.test.ts`:

```ts [server.test.ts]
import { expect, test } from 'vitest'
import { openCoffeeShop } from './server/testing.ts'

const latte = { lines: [{ item: 'latte', size: 'large' }] }

test('an order is paid for and leads on to its tracker', async () => {
  const { invoke, send } = openCoffeeShop()
  const [order] = (await invoke('order.place', latte)).snapshots
  const { snapshots } = await send(order!.instanceId, 'CONFIRM')
  expect(snapshots.map(({ state }) => state)).toEqual(['processing', 'confirmed'])
  expect(snapshots.at(-1)?.followUp).toMatchObject({ intentId: 'order.track' })
})

test('the same click twice orders once', async () => {
  const { invoke, send, shop } = openCoffeeShop()
  const [order] = (await invoke('order.place', latte)).snapshots
  await send(order!.instanceId, 'CONFIRM', { eventId: 'click-1' })
  await send(order!.instanceId, 'CONFIRM', { eventId: 'click-1' })
  expect(shop.findOrder('alex', '1001')).toBeDefined()
  expect(shop.findOrder('alex', '1002')).toBeUndefined()
})

test('nobody else can use the order', async () => {
  const { invoke, send } = openCoffeeShop()
  const [order] = (await invoke('order.place', latte)).snapshots
  const { errors } = await send(order!.instanceId, 'CONFIRM', { session: { userId: 'sam' } })
  expect(errors).toMatchObject([{ code: 'INSTANCE_NOT_FOUND' }])
})

test('a client cannot claim that an order was paid', async () => {
  const { invoke, send } = openCoffeeShop()
  const [order] = (await invoke('order.place', latte)).snapshots
  const { errors } = await send(order!.instanceId, 'SUCCESS')
  expect(errors).toMatchObject([{ code: 'INVALID_EVENT' }])
})

test('an order that became ready while the question was open is not cancelled', async () => {
  const { invoke, send, pass } = openCoffeeShop()
  const [order] = (await invoke('order.place', latte)).snapshots
  await send(order!.instanceId, 'CONFIRM')
  const [question] = (await invoke('order.cancel')).snapshots
  pass(90)
  const { snapshots } = await send(question!.instanceId, 'CONFIRM')
  expect(snapshots.at(-1)).toMatchObject({ state: 'refused' })
})
```

A handler that throws does not reject anything here: the test gets a snapshot of the state before the
event, and then an error output. To see the original error, pass `onError` to `createFlowServer`.

## Which Flow a Sentence Opens

A matched prompt answers with a `selection`, which names the intent and its entities, and then the Flow. In
`matching.test.ts`:

```ts [matching.test.ts]
import { expect, test } from 'vitest'
import { openCoffeeShop } from './server/testing.ts'

test.each([
  ['three croissants to go', 'order.place', { lines: [{ item: 'croissant', quantity: 3 }] }],
  ['what teas do you have?', 'menu.browse', { category: 'tea' }],
  ['is my order ready yet?', 'order.track', {}],
])('"%s" opens %s', async (text, intentId, entities) => {
  const { all } = await openCoffeeShop().prompt(text)
  expect(all.find(({ type }) => type === 'selection')).toMatchObject({ intentId, entities })
})
```

Keep such a list for the keyword matcher; it finds the day a new Flow takes over a sentence that belonged to
another. The example also checks that every declared `examples` phrase leads to its own Flow.

A model's answer cannot be asserted like this, because it is not the same every time. What can be tested is
what your server does with an answer. The AI SDK has a mock model for that, as in this
`model.test.ts`:

```ts [model.test.ts]
import { createFlowServer } from '@intentflow/server'
import { llmMatcher } from '@intentflow/server/ai-sdk'
import { MockLanguageModelV4 } from 'ai/test'
import { expect, test } from 'vitest'
import { createCoffeeShopFlows } from './server/registry.ts'

test('an item the model made up does not open an order', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'order_place',
          input: JSON.stringify({ lines: [{ item: 'unicorn latte' }] }),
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
  const flows = createFlowServer({
    registry: createCoffeeShopFlows().registry,
    matcher: llmMatcher({ model }),
  })

  const types: string[] = []
  const prompt = { text: 'A unicorn latte', session: { userId: 'alex' }, threadId: 'thread-1' }
  for await (const { type } of flows.prompt(prompt)) types.push(type)
  expect(types).toContain('clarify')
  expect(types).not.toContain('flow')
})
```

## An Agent With a Scripted Model

An [agent](agents.md) reads the model's answer as a stream, and asks again after each tool call. So a script for it is a
list of answers, one for each call of the model. This one, `agent.test.ts`, opens an order and tries to
place it at once:

```ts [agent.test.ts]
import type { FlowSnapshot } from '@intentflow/core'
import { createFlowServer } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { expect, test } from 'vitest'
import { createCoffeeShopFlows } from './server/registry.ts'

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}

const callTool = (toolName: string, input: object) => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'stream-start' as const, warnings: [] },
      { type: 'tool-call' as const, toolCallId: toolName, toolName, input: JSON.stringify(input) },
      {
        type: 'finish' as const,
        finishReason: { unified: 'tool-calls' as const, raw: undefined },
        usage,
      },
    ],
  }),
})

test('the agent cannot place an order that the user has not seen', async () => {
  let opened: FlowSnapshot | undefined
  let callCount = 0
  const model = new MockLanguageModelV4({
    doStream: async () => {
      callCount += 1
      return callCount === 1
        ? callTool('order_place', { lines: [{ item: 'latte' }] })
        : callTool('send_event', { instanceId: opened?.instanceId, event: 'CONFIRM' })
    },
  })
  const flows = createFlowServer({
    registry: createCoffeeShopFlows().registry,
    agent: aiSdkAgent({ model, maxSteps: 2 }),
    // The script never says that it is done, which is reported here
    onError: () => {},
  })

  const results: unknown[] = []
  const prompt = { text: 'A latte, paid', session: { userId: 'alex' }, threadId: 'thread-1' }
  for await (const output of flows.prompt(prompt)) {
    if (output.type === 'flow') opened = output.snapshot
    if (output.type === 'toolResult') results.push(output.result)
  }
  expect(results.at(-1)).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
  expect(opened?.state).toBe('reviewing')
})
```

To test the opposite, that a "yes" places the order, say what the user had before them: pass
`shownRevisions: { [instanceId]: revision }` to the second `flows.prompt`, as a client does. Without it the agent is
refused, whatever the user wrote.

The example does this for the whole app: `server/scripted-model.ts` answers a few sentences by a script, and the browser
tests run against a server that has it as its model. An agent of your own needs no mock model. It is a function, so call
its server with a stand-in for your SDK.

This is also all that IntentFlow itself was tested with: mock models and stubbed provider
responses, never a live model. A script shows that your server holds its rules. It says nothing about how well a real
model chooses, so try your own prompts against the model you choose before you rely on it.

## Components

`@intentflow/react/testing` runs one Flow in memory and plays the server's part with the handlers you give
it. Besides Vitest, the test needs these:

```sh
npm install --save-dev vitest jsdom \
  @testing-library/react @testing-library/dom @testing-library/user-event
```

Ask for a DOM at the top of the file. Testing Library removes what a test rendered by itself only when Vitest
runs with `globals: true`; without that, call `cleanup` after each test, as in this
`component.test.tsx`:

<!-- sample file flows/order/cancel/index.ts
export { CancelOrder } from 'repo/examples/coffee-shop/flows/order/cancel/component.tsx'
export { cancelOrderFlow, type CancelOrderFlow } from 'repo/examples/coffee-shop/flows/order/cancel/definition.ts'
-->

```tsx [component.test.tsx]
// @vitest-environment jsdom
import { createTestClient, FlowTestProvider, type TestHandlers } from '@intentflow/react/testing'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { CancelOrder, cancelOrderFlow, type CancelOrderFlow } from './flows/order/cancel/index.ts'
import type { Order } from './shop/order.ts'

const order: Order = {
  id: '1001',
  status: 'received',
  customerFirstName: 'Alex',
  lines: [{ itemId: 'latte', name: 'Latte', size: 'large', quantity: 2, amount: 1050 }],
  total: 1050,
  paidWith: 'Visa ending 4242',
  readyAt: '2026-05-04T08:01:30.000Z',
  pickupPlace: '12 Market Street',
}

afterEach(cleanup)

function openQuestion(handlers?: TestHandlers<CancelOrderFlow>) {
  const client = createTestClient({
    flow: cancelOrderFlow,
    props: { order },
    handlers,
    predict: true,
  })
  render(
    <FlowTestProvider client={client}>
      <CancelOrder />
    </FlowTestProvider>,
  )
  return client
}

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

test('confirming cancels and says where the money goes', async () => {
  openQuestion({ CONFIRM: () => ({ event: { type: 'CANCELLED' } }) })
  await press('Cancel Order')
  expect(await screen.findByText('$10.50 goes back to Visa ending 4242.')).toBeDefined()
})

test('a cancellation that breaks off shows the error and keeps the question', async () => {
  openQuestion({
    CONFIRM: () => {
      throw new Error('no network')
    },
  })
  await press('Cancel Order')
  expect(await screen.findByRole('alert')).toBeDefined()
  expect(screen.getByRole('heading', { name: 'Cancel Order 1001?' })).toBeDefined()
})

test('keeping the order closes the question', async () => {
  const client = openQuestion()
  await press('Keep Order')
  await waitFor(() => expect(client.getState().flows).toEqual([]))
})
```

- **Set `predict` as your app does.** If the app passes this definition to `createAgUiClient` in `flows`,
  pass `predict: true`. Without it, a press shows its result a moment later, so wait with `findBy`.
- **Start in any state** with the `state` option: a `value` such as `'refused'`, and the parts of the `context`
  that differ, such as `refusal`.
- **`client.raise({ type: 'CANCELLED' })`** raises an internal event, as the server does when a child Flow
  ends.
- When the test does not need the client, give `flow`, `props` and `handlers` to `FlowTestProvider`
  itself.
- Handlers are checked as on the server: one that raises an event the machine does not take fails the event.
- `FlowContainer` opens modals with `<dialog>`, whose `showModal` jsdom does not have. Test the component
  without its container, as here, or use happy-dom.

## Client and Server Together

Give the client a `fetch` that calls your handler, and the whole path runs without a socket: the client,
AG-UI, sign-in, the Flow server and your handlers. In `app.test.ts`:

```ts [app.test.ts]
import { createAgUiClient } from '@intentflow/react'
import { createAgentHandler } from '@intentflow/server'
import { expect, test } from 'vitest'
import { createCoffeeShopFlows } from './server/registry.ts'

test('an order is there again after a reload', async () => {
  const handler = createAgentHandler(createCoffeeShopFlows(), {
    resolveSession: () => ({ userId: 'alex' }),
  })
  const connect = () =>
    createAgUiClient({
      url: 'http://shop.test/agent',
      threadId: 'thread-1',
      fetch: (url, init) => handler(new Request(url, init)),
    })

  const client = connect()
  await client.prompt('Order a large latte')
  const [order] = client.getState().flows

  const reloaded = connect()
  await reloaded.sync()
  expect(reloaded.getState().flows).toMatchObject([
    { instanceId: order!.instanceId, state: 'reviewing' },
  ])
})
```

## In a Browser

Some things only a browser shows: focus in a dialog, a double click, a reload, a phone's width. The example
uses [Playwright](https://playwright.dev) and finds everything by role and name, the way a screen reader does.
A Flow's title is the name of its `article` in the conversation, and of its `dialog` in an overlay.

```ts
import { expect, test } from '@playwright/test'

test('orders in words and pays', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('textbox', { name: 'Message' }).fill('Order a large latte')
  await page.getByRole('textbox', { name: 'Message' }).press('Enter')

  const order = page.getByRole('article', { name: 'Place Order' })
  await order.getByRole('button', { name: /^Place Order/ }).click()
  await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
})
```

What is worth copying from
[`examples/coffee-shop/e2e`](../../examples/coffee-shop/e2e/):

- A fixture fails every test during which the browser logged an error or a request failed.
- The server starts with keywords or with a scripted model, never with a key, so the suite gives the same answer every
  time and costs nothing.
- Some of the tests run once more against the dev server, and some at the width of a phone.
- One test posts a forged event straight to the agent endpoint, past the client, and expects a refusal.
- The MCP view runs in a small host page of its own, `e2e/mcp-host/`.

It runs in Chromium, and with `browser=` in Firefox and in WebKit, which is Safari's engine. Some of the tests run in
the size of a phone too. All of that is on Linux: Safari itself, on a Mac or a phone, has not been tested.

## Running the Tests of This Repo

Everything runs in the project's container; nothing is installed on your computer.

```sh
make test                                # everything but the browser
make test package=coffee-shop            # one package
make test-filter filter=order/cancel     # files with this in their path
make test-e2e                            # Playwright
make test-e2e spec=order                 # one of its files
make test-e2e browser=all                # in Chromium, Firefox and WebKit, one after another
make check                               # types, lint and tests
```
