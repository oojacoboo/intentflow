# Testing

Most of a Flow can be tested without a browser and without a model, because the state machine, the client, your API
and the component meet only through plain data. Test each at the place where it can go wrong:

| What you want to know | How | Needs |
|---|---|---|
| Does the machine allow and refuse the right things? | The machine functions of `@intentflow/core` | Nothing |
| Do hydration, handlers and your API work together? | A real client, with your API in the same process | Your API, with stand-ins for what is behind it |
| Which Flow does a sentence open? | `prompt` on that client | The keyword matcher |
| What may an agent do, and what not? | `prompt` with a scripted agent | Nothing |
| Does the endpoint pass a model on correctly? | The endpoint, with a scripted model | The AI SDK's mock model |
| Does each state look and act right? | `@intentflow/react/testing` | jsdom |
| Does it work when a person uses it? | Playwright | A browser |

The samples use [Vitest](https://vitest.dev) and the coffee shop of the
[example app](../../examples/coffee-shop/README.md), whose own tests follow the same plan.

## The Machine Alone

`startMachine` starts a Flow from its props and `applyEvent` moves it on. Both are plain functions: no
client, no actor, nothing to clean up. In `definition.test.ts`:

<!-- sample file flows/order/place/definition.ts
export { placeOrderFlow, type PlaceOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

<!-- sample file shop/order.ts
export * from 'repo/examples/coffee-shop/shop/order.ts'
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

Run the real client with your real API behind it, both in the test's process. The registry takes the API client, and the
API client takes a `fetch`, so the test gives one that calls the API's routes directly. Nothing listens on a port. The
only thing to replace is what lies behind your API, such as the payment provider.

A small helper, `server/testing.ts`, keeps the tests short:

<!-- sample file flows/registry.ts
export * from 'repo/examples/coffee-shop/flows/registry.ts'
-->

<!-- sample file shop/shop.ts
export * from 'repo/examples/coffee-shop/shop/shop.ts'
-->

<!-- sample file shop/client.ts
export * from 'repo/examples/coffee-shop/shop/client.ts'
-->

<!-- sample file server/api.ts
export * from 'repo/examples/coffee-shop/server/api.ts'
-->

```ts [server/testing.ts]
import { createFlowClient, keywordMatcher, type FlowAgent } from '@intentflow/core/runtime'
import { Hono } from 'hono'
import { createShopFlows } from '../flows/registry.ts'
import { createShopClient } from '../shop/client.ts'
import { createShop } from '../shop/shop.ts'
import { createShopApi } from './api.ts'

/** The real client and the real API, with a clock and a connection that the test controls */
export function openCoffeeShop({ agent }: { agent?: FlowAgent } = {}) {
  let time = Date.now()
  const shop = createShop({ now: () => time, paymentDelay: 0 })
  const server = new Hono().route('/api', createShopApi(shop))
  const connection = { losesAnswers: false }
  const shopClient = createShopClient({
    url: 'http://shop.test',
    customerId: 'alex',
    fetch: async (url, init) => {
      const response = await server.fetch(new Request(url, init))
      if (connection.losesAnswers) throw new TypeError('Failed to fetch')
      return response
    },
  })
  const client = createFlowClient({
    registry: createShopFlows(shopClient),
    session: { userId: 'alex' },
    ...(agent ? { agent } : { matcher: keywordMatcher() }),
    onError: () => {},
  })
  return {
    shop,
    client,
    connection,
    pass: (seconds: number) => {
      time += seconds * 1000
    },
    /** The last Flow in the conversation */
    flow: () => client.getState().flows.at(-1),
  }
}
```

The shop takes its time from `now`, so a test about time needs no fake timers. Then test the things that hurt when they
are wrong, here in `ordering.test.ts`:

```ts [ordering.test.ts]
import { expect, test } from 'vitest'
import { openCoffeeShop } from './server/testing.ts'

const latte = { lines: [{ item: 'latte', size: 'large' }] }

async function openOrder() {
  const opened = openCoffeeShop()
  await opened.client.invoke('order.place', latte)
  const { instanceId } = opened.flow()!
  return { ...opened, instanceId }
}

test('an order is paid for and leads on to its tracker', async () => {
  const { client, instanceId, flow, shop } = await openOrder()
  expect(await client.send(instanceId, 'CONFIRM')).toBe(true)
  expect(flow()).toMatchObject({ state: 'confirmed', followUp: { intentId: 'order.track' } })
  expect(shop.findOrder('alex', '1001')).toBeDefined()
})

test('a second press after a lost answer orders once', async () => {
  const { client, instanceId, connection, flow, shop } = await openOrder()
  connection.losesAnswers = true
  expect(await client.send(instanceId, 'CONFIRM')).toBe(false)
  expect(flow()).toMatchObject({ state: 'reviewing' })

  connection.losesAnswers = false
  await client.send(instanceId, 'CONFIRM')
  expect(flow()).toMatchObject({ state: 'confirmed', context: { receipt: { orderId: '1001' } } })
  expect(shop.findOrder('alex', '1002')).toBeUndefined()
})

test('a component cannot say that an order was paid', async () => {
  const { client, instanceId, flow } = await openOrder()
  expect(await client.send(instanceId, 'SUCCESS')).toBe(false)
  expect(flow()).toMatchObject({ state: 'reviewing' })
})

test('an order that became ready while the question was open is not cancelled', async () => {
  const { client, instanceId, pass, flow } = await openOrder()
  await client.send(instanceId, 'CONFIRM')
  await client.invoke('order.cancel')
  pass(90)
  await client.send(flow()!.instanceId, 'CONFIRM')
  expect(flow()).toMatchObject({ state: 'refused' })
})
```

The third test is about the screen only. **Test your API without any Flow as well**, because that is where the rules
protect something: another customer's order, a wrong total, the same key twice. In `api.test.ts`:

```ts [api.test.ts]
import { expect, test } from 'vitest'
import { createShopApi } from './server/api.ts'
import { createShop } from './shop/shop.ts'

test('a total that is wrong is refused, whatever the page says', async () => {
  const api = createShopApi(createShop({ paymentDelay: 0 }))
  const line = { itemId: 'latte', size: 'large', quantity: 1, extras: [] }
  const response = await api.request('/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'forged-1' },
    body: JSON.stringify({ lines: [line], paymentMethodId: 'visa-4242', total: 1 }),
  })
  expect(response.status).toBe(409)
})
```

No method of the client rejects. When a handler throws, `send` answers `false`, the Flow is back in the state before the
event, and the error is in `errors`. To see the original one, pass `onError` to `createFlowClient`.

## Which Flow a Sentence Opens

Give the client a sentence and look at what is open. In `matching.test.ts`:

```ts [matching.test.ts]
import { expect, test } from 'vitest'
import { openCoffeeShop } from './server/testing.ts'

test.each([
  ['three croissants to go', 'order.place', { lines: [{ item: 'croissant', quantity: 3 }] }],
  ['what teas do you have?', 'menu.browse', { category: 'tea' }],
])('"%s" opens %s', async (text, intentId, entities) => {
  const { client, flow } = openCoffeeShop()
  await client.prompt(text)
  expect(flow()).toMatchObject({ intentId })
  expect(client.getState().toolCalls).toMatchObject([{ input: entities }])
})
```

`toolCalls` has the entities that were read, whatever answered. Keep such a list for the keyword matcher; it finds the day
a new Flow takes over a sentence that belonged to another. The example also checks that every declared `examples` phrase
leads to its own Flow.

Test what must not open as well. A request with something that the Flow has no place for is a question, as in this
`unmatched.test.ts`:

```ts [unmatched.test.ts]
import { expect, test } from 'vitest'
import { openCoffeeShop } from './server/testing.ts'

test('a syrup that the shop does not have is asked about', async () => {
  const { client, flow } = openCoffeeShop()
  await client.prompt('a latte with hazelnut syrup')
  expect(flow()).toBeUndefined()
  expect(client.getState().clarification?.message).toContain('hazelnut')
})
```

## What an Agent May Do

A model's answer cannot be asserted like this, because it is not the same every time. What can be tested is what the client
does with an answer. An [agent](agents.md) is an object with one method, so a script takes the place of the model. This
one, in `agent.test.ts`, opens an order and tries to place it at once:

```ts [agent.test.ts]
import type { AgentToolResult, FlowAgent } from '@intentflow/core/runtime'
import { expect, test } from 'vitest'
import { openCoffeeShop } from './server/testing.ts'

// How well each call fits: nothing is left out, and it is sure
const fits = { unmatched: [], confidence: 1 }

test('an agent cannot place an order that the user has not seen', async () => {
  const results: AgentToolResult[] = []
  const agent: FlowAgent = {
    async run({ tools, write }) {
      const call = async (name: string, input: object) => {
        const result = await tools.find((tool) => tool.name === name)!.execute({ ...input, ...fits })
        results.push(result)
        return result
      }
      const { flow } = await call('order_place', { lines: [{ item: 'latte' }] })
      await call('send_event', { instanceId: flow?.instanceId, event: 'CONFIRM' })
      write('Here is your latte.')
    },
  }
  const { client, flow, shop } = openCoffeeShop({ agent })
  await client.prompt('A latte, paid')
  expect(results.at(-1)).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
  expect(flow()).toMatchObject({ state: 'reviewing' })
  expect(shop.findOrder('alex')).toBeUndefined()
})
```

A second `prompt` whose script sends `CONFIRM` does place the order, because the user had it before them when they wrote.

A script has to give `unmatched` and `confidence` with every Flow and every event, as a model does. A call without them is
refused.

## The Endpoint With a Scripted Model

The AI SDK has a mock model. With that behind your endpoint, and a `fetch` that calls the endpoint, the whole path runs
without a socket: the client, AG-UI, sign-in and the AI SDK. The script is a list of answers, one for each request. In
`endpoint.test.ts`:

```ts [endpoint.test.ts]
import { agUiAgent } from '@intentflow/react'
import { createAgentHandler } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { expect, test } from 'vitest'
import { openCoffeeShop } from './server/testing.ts'

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}
const finish = (unified: 'tool-calls' | 'stop') =>
  ({ type: 'finish', finishReason: { unified, raw: undefined }, usage }) as const

const input = JSON.stringify({ unmatched: [], lines: [{ item: 'latte' }], confidence: 0.9 })
const answers = [
  [{ type: 'tool-call', toolCallId: 'call-1', toolName: 'order_place', input }, finish('tool-calls')],
  [
    { type: 'text-start', id: 'text-1' },
    { type: 'text-delta', id: 'text-1', delta: 'Here is your latte.' },
    { type: 'text-end', id: 'text-1' },
    finish('stop'),
  ],
] as const

test('the model opens an order and says so', async () => {
  const steps = answers.values()
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [{ type: 'stream-start', warnings: [] }, ...(steps.next().value ?? [])],
      }),
    }),
  })
  const endpoint = createAgentHandler(aiSdkAgent({ model }), {
    resolveSession: () => ({ userId: 'alex' }),
  })
  const agent = agUiAgent({
    url: 'http://shop.test/agent',
    fetch: (url, init) => endpoint(new Request(url, init)),
  })
  const { client, flow } = openCoffeeShop({ agent })
  await client.prompt('A latte, please')
  expect(flow()).toMatchObject({ intentId: 'order.place', state: 'reviewing' })
  expect(client.getState().messages.at(-1)).toMatchObject({ text: 'Here is your latte.' })
})
```

The example does this for the whole app: `server/scripted-model.ts` answers a few sentences by a script, and the browser
tests run against a server that has it as its model.

This is also all that IntentFlow itself was tested with: mock models and prepared provider
responses, never a live model. A script shows that your rules hold. It says nothing about how well a real
model chooses, so try your own prompts against the model you choose before you rely on it.

## Components

`@intentflow/react/testing` runs one Flow with the real client, and takes your handlers and your API out: the test says what
a handler answers. Besides Vitest, the test needs these:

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
  lines: [{ itemId: 'latte', name: 'Latte', size: 'large', quantity: 2, extras: [], amount: 1050 }],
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
    session: { userId: 'alex' },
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

- **A press without a handler shows at once.** What a handler answers comes a moment later, so wait for that with `findBy`.
- **Start in any state** with the `state` option: a `value` such as `'refused'`, and the parts of the `context`
  that differ, such as `refusal`.
- **`client.raise({ type: 'CANCELLED' })`** raises an internal event, as the end of a child Flow or the answer of a handler
  does.
- A Flow whose `permissions` ask for a user refuses every event unless the test gives a `session`.
- **`createTestClient` reads no record**, as it has no registry. For a Flow that is
  [about](../concepts/state-and-events.md#flows-about-the-same-record) one, give the props as they are to be, such as an `order`
  that is cancelled. That one Flow hears of what another did is a test with the real client, as in
  [Hydration and Handlers](#hydration-and-handlers).
- When the test does not need the client, give `flow`, `props`, `handlers` and `session` to `FlowTestProvider`
  itself.
- Handlers are checked as in your app: one that raises an event the machine does not take fails the event.
- `FlowContainer` opens modals with `<dialog>`, whose `showModal` jsdom does not have. Test the component
  without its container, as here, or use happy-dom.

## After a Reload

With a `storage` in memory, a second client stands for the page after a reload. In `reload.test.ts`:

```ts [reload.test.ts]
import { createFlowClient, keywordMatcher } from '@intentflow/core/runtime'
import { Hono } from 'hono'
import { expect, test } from 'vitest'
import { createShopFlows } from './flows/registry.ts'
import { createShopApi } from './server/api.ts'
import { createShopClient } from './shop/client.ts'
import { createShop } from './shop/shop.ts'

test('an order is there again after a reload', async () => {
  const server = new Hono().route('/api', createShopApi(createShop()))
  const kept = new Map<string, string>()
  const api = createShopClient({
    url: 'http://shop.test',
    fetch: async (url, init) => server.fetch(new Request(url, init)),
  })
  const load = () =>
    createFlowClient({
      registry: createShopFlows(api),
      session: { userId: 'alex' },
      matcher: keywordMatcher(),
      storage: {
        getItem: (key) => kept.get(key) ?? null,
        setItem: (key, value) => void kept.set(key, value),
        removeItem: (key) => void kept.delete(key),
      },
    })

  const client = load()
  await client.prompt('Order a large latte')
  const [order] = client.getState().flows

  expect(load().getState().flows).toMatchObject([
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
- Some tests send requests to the shop's API directly, past the page, and expect a refusal.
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
