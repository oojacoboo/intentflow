// @vitest-environment happy-dom
import { createAgUiClient } from '@intentflow/react'
import { createLocalAgent, type FlowAgent } from '@intentflow/server'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { describe, expect, test } from 'vitest'
import { definitions } from '../flows/index.ts'
import { modelAgent } from '../server/agent.ts'
import type { Health } from '../server/app.ts'
import { createCoffeeShopFlows } from '../server/registry.ts'
import { scriptedModel } from '../server/scripted-model.ts'
import { demoSession } from '../server/session.ts'
import { createShop } from '../shop/shop.ts'
import { App } from './app.tsx'
import { createRecorder } from './inspector/recorder.ts'

const withModel: Health = { status: 'ok', agent: 'anthropic', description: 'Claude Opus 5.6' }

interface OpenOptions {
  paymentDelay?: number
  health?: Health
  agent?: FlowAgent
}

function openApp({
  paymentDelay = 0,
  health,
  agent: flowAgent = health === withModel ? modelAgent(scriptedModel()) : undefined,
}: OpenOptions = {}) {
  const flows = createCoffeeShopFlows({ shop: createShop({ paymentDelay }), agent: flowAgent })
  const agent = createLocalAgent(flows, { session: demoSession() })
  const client = createAgUiClient({ agent, flows: definitions })
  const recorder = createRecorder({ agent, client, definitions })
  render(<App client={client} recorder={recorder} health={health} />)

  /** What the same customer does on another page */
  const actElsewhere = async (event: { type: string } & Record<string, unknown>) => {
    const { instanceId } = client.getState().flows.at(-1)!
    const session = demoSession()
    const { threadId } = client
    const sent = flows.send({ instanceId, event, eventId: 'elsewhere', session, threadId })
    for await (const output of sent) expect(output.type).not.toBe('error')
  }
  return { client, actElsewhere }
}

/** Opens a latte for the first message. After that it begins an answer that `finish` ends, or a stop */
function slowAgent() {
  let finish: (() => void) | undefined
  let hasOpened = false
  const agent: FlowAgent = {
    async run({ tools, write, signal }) {
      if (!hasOpened) {
        hasOpened = true
        await tools
          .find(({ name }) => name === 'order_place')!
          .execute({ lines: [{ item: 'latte' }] })
        return
      }
      write('Let me think.')
      await new Promise<void>((resolve) => {
        finish = resolve
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      if (!signal.aborted) write(' There you go.')
    },
  }
  return { agent, finish: () => finish?.() }
}

const conversation = () => within(screen.getByRole('log', { name: 'Conversation' }))
const press = async (name: string) =>
  userEvent.click(await conversation().findByRole('button', { name }))

test('a question from the shop offers its answers as buttons', async () => {
  openApp()
  await userEvent.click(screen.getByRole('button', { name: 'Where Is My Order?' }))
  expect(await conversation().findByText('You have not ordered anything yet.')).toBeDefined()
  await press('Place Order')
  expect(await conversation().findByRole('heading', { name: 'Your Order' })).toBeDefined()
  expect(screen.queryByRole('button', { name: 'Place Order' })).toBeNull()
})

test('Enter sends what was written, and each Flow appears after it', async () => {
  openApp()
  await userEvent.type(screen.getByRole('textbox', { name: 'Message' }), 'two mochas{Enter}')
  expect(conversation().getByText('two mochas')).toBeDefined()
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Message' }).value).toBe('')
  await press('Place Order: $10.50')
  await press('Track Order')
  expect(await conversation().findByRole('heading', { name: 'Order 1001' })).toBeDefined()
  const inspector = within(screen.getByRole('region', { name: 'Last Prompt' }))
  expect(inspector.getByText('order.place')).toBeDefined()
})

test('the inspector can be put away', async () => {
  openApp()
  const toggle = screen.getByRole('button', { name: 'Under the Hood' })
  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true'
  const before = isOpen()
  await userEvent.click(toggle)
  expect(isOpen()).toBe(!before)
})

const say = async (text: string) =>
  userEvent.type(screen.getByRole('textbox', { name: 'Message' }), `${text}{Enter}`)

test('a change made in words is answered in words, once', async () => {
  openApp()
  await say('a latte')
  await say('make it large')
  const answer = 'Your order: 1 × Latte, large. $5.25 in total.'
  expect(await conversation().findByText(answer)).toBeDefined()
  await press('One More Latte')
  expect(await conversation().findByRole('button', { name: 'Place Order: $10.50' })).toBeDefined()
  expect(conversation().queryByText(/2 × Latte, large. \$10.50 in total/)).toBeNull()
  await say('make the mocha large')
  expect(await conversation().findAllByText('This is not possible right now.')).toHaveLength(2)
})

test('a double click on a suggestion or a follow-up opens one Flow', async () => {
  openApp()
  await userEvent.dblClick(screen.getByRole('button', { name: 'Order a Large Latte' }))
  await userEvent.click(await conversation().findByRole('button', { name: 'Place Order: $5.25' }))
  await userEvent.dblClick(await conversation().findByRole('button', { name: 'Track Order' }))
  expect(await conversation().findAllByRole('heading', { name: 'Order 1001' })).toHaveLength(1)
  expect(conversation().getAllByText('Order a Large Latte')).toHaveLength(1)
  expect(conversation().getAllByRole('article')).toHaveLength(2)
})

test('focus stays where the visitor has moved it while the shop answers', async () => {
  openApp({ paymentDelay: 200 })
  await say('a latte')
  await say('confirm')
  expect(screen.getByRole('button', { name: 'Placing Order' })).toBeDefined()
  const toggle = screen.getByRole('button', { name: 'Under the Hood' })
  toggle.focus()
  expect(await conversation().findByText('Order 1001 was placed.')).toBeDefined()
  expect(document.activeElement).toBe(toggle)
})

test('the first screen says what the shop is, and leads to the rest', async () => {
  openApp()
  expect(conversation().getByText(/demo of IntentFlow/)).toBeDefined()
  const urls = conversation()
    .getAllByRole<HTMLAnchorElement>('link')
    .map(({ href }) => href)
  expect(urls).toEqual([
    'https://intentflow.ing/',
    'https://intentflow.ing/docs/',
    'https://github.com/oojacoboo/intentflow/tree/main/examples/coffee-shop',
  ])
})

test('a line under the prompt box says what answers', () => {
  const description = 'keywords, no model (`make configure` connects one)'
  openApp({ health: { status: 'ok', agent: 'keywords', description } })
  expect(screen.getByText(/^Answered by keywords/).textContent).toBe(
    'Answered by keywords, no model (make configure connects one)',
  )
  expect(screen.queryByRole('button', { name: 'What Is My Usual?' })).toBeNull()
})

test('the line is left out when the server does not say what answers', () => {
  openApp()
  expect(screen.queryByText(/^Answered by/)).toBeNull()
})

test('with a model, the inspector lists the tools it called', async () => {
  openApp({ health: withModel })
  expect(screen.getByText('Answered by Claude Opus 5.6')).toBeDefined()
  await userEvent.click(screen.getByRole('button', { name: 'Order My Usual, but Large' }))
  expect(await conversation().findByText(/Place the order when it looks right\./)).toBeDefined()
  const inspector = within(screen.getByRole('region', { name: 'Last Prompt' }))
  const calls = within(inspector.getByRole('list', { name: 'Tool Calls' })).getAllByRole('listitem')
  expect(calls.map(({ textContent }) => textContent)).toEqual([
    expect.stringMatching(/^find_usual_order Done/),
    expect.stringMatching(/^order_place Done.*"size": "large"/s),
  ])
  expect(inspector.queryByText('Confidence')).toBeNull()
})

const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Message' })

describe('while an answer is written', () => {
  test('a press in a Flow counts at once', async () => {
    const { agent, finish } = slowAgent()
    const { client } = openApp({ agent })
    await say('a latte')
    await conversation().findByRole('button', { name: 'Place Order: $4.75' })
    await say('tell me more')
    await conversation().findByText('Let me think.')

    await press('Large Latte')
    await waitFor(() => expect(client.getState().flows[0]).toMatchObject({ revision: 2 }))
    expect(client.getState()).toMatchObject({ isAnswering: true, pending: {}, errors: {} })
    await press('Place Order: $5.25')
    expect(
      await conversation().findByRole('heading', { name: 'Order 1001 Was Placed' }),
    ).toBeDefined()
    expect(client.getState().isAnswering).toBe(true)

    finish()
    expect(await conversation().findByText('Let me think. There you go.')).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
  })

  test('Stop ends it, says so, and leaves the shop ready for the next message', async () => {
    const { agent } = slowAgent()
    const { client } = openApp({ agent })
    await say('a latte')
    await conversation().findByRole('button', { name: 'Place Order: $4.75' })
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    await say('tell me more')
    await conversation().findByText('Let me think.')
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await conversation().findByText('You stopped the answer.')).toBeDefined()
    expect(conversation().getByText('Let me think.')).toBeDefined()
    expect(client.getState()).toMatchObject({ isAnswering: false, status: 'idle', errors: {} })
    expect(document.activeElement).toBe(field())

    await say('go on')
    await waitFor(() => expect(conversation().getAllByText('Let me think.')).toHaveLength(2))
    expect(conversation().getAllByText('You stopped the answer.')).toHaveLength(1)
  })

  test('the next message waits in the field, where it can still be changed', async () => {
    const { agent, finish } = slowAgent()
    openApp({ agent })
    await say('a latte')
    await conversation().findByRole('button', { name: 'Place Order: $4.75' })
    await say('tell me more')
    await conversation().findByText('Let me think.')
    await say('make it large')
    const hint = 'Goes out when this answer is finished.'
    expect(screen.getByText(hint)).toBeDefined()
    expect(field().value).toBe('make it large')

    await userEvent.type(field(), ', please')
    expect(screen.queryByText(hint)).toBeNull()
    await userEvent.type(field(), '{Enter}')
    expect(conversation().queryByText('make it large, please')).toBeNull()
    finish()
    expect(await conversation().findByText('make it large, please')).toBeDefined()
    expect(field().value).toBe('')
    // After the answer it waited for, not in the middle of it
    const texts = conversation()
      .getAllByText(/^Let me think|^make it/)
      .map(({ textContent }) => textContent)
    expect(texts.slice(0, 2)).toEqual([
      expect.stringContaining('There you go.'),
      expect.stringContaining('make it large, please'),
    ])
  })
})

test('an order changed elsewhere shows how it is now, and a second press places it', async () => {
  const { actElsewhere } = openApp()
  await say('a latte')
  await conversation().findByRole('button', { name: 'Place Order: $4.75' })
  await actElsewhere({ type: 'CHANGE_SIZE', size: 'large' })

  await press('Place Order: $4.75')
  const refusal = await conversation().findByRole('alert')
  expect(refusal.textContent).toBe('This changed in the meantime. Please check it and try again.')
  expect(conversation().getAllByText(/in the meantime/)).toHaveLength(1)
  await press('Place Order: $5.25')
  expect(
    await conversation().findByRole('heading', { name: 'Order 1001 Was Placed' }),
  ).toBeDefined()
  expect(conversation().queryByRole('alert')).toBeNull()
})
