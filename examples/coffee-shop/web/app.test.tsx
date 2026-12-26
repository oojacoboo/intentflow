// @vitest-environment happy-dom
import type { ModelAgent } from '@intentflow/server'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { modelAgent } from '../server/agent.ts'
import type { Health } from '../server/app.ts'
import { scriptedModel } from '../server/scripted-model.ts'
import { openServer, shopUrl, type OpenServer } from '../server/testing.ts'
import { connectShop } from './agent.ts'
import { App } from './app.tsx'

const withKeywords: Health = {
  status: 'ok',
  agent: 'keywords',
  description: 'keywords, no model (`make configure` connects one)',
}
const withModel: Health = { status: 'ok', agent: 'anthropic', description: 'Claude Opus 5.6' }

beforeEach(() => {
  sessionStorage.clear()
  vi.restoreAllMocks()
})

/** The page as main.tsx makes it, on a server in this process */
function openPage(server: OpenServer, health?: Health) {
  const { client, recorder } = connectShop({
    health,
    url: shopUrl,
    fetch: server.fetch,
    storage: sessionStorage,
  })
  render(<App client={client} recorder={recorder} health={health} />)
  return client
}

function openApp({ model, health = withKeywords }: { model?: ModelAgent; health?: Health } = {}) {
  const server = openServer({
    model:
      health === withModel ? (connect) => model ?? modelAgent(scriptedModel(), connect) : undefined,
  })
  return {
    server,
    client: openPage(server, health),
    /** Loads the page again */
    reload: () => {
      cleanup()
      return openPage(server, health)
    },
  }
}

const conversation = () => within(screen.getByRole('log', { name: 'Conversation' }))
const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Message' })
const say = async (text: string) => userEvent.type(field(), `${text}{Enter}`)
const press = async (name: string) =>
  userEvent.click(await conversation().findByRole('button', { name }))

/** Each Flow and each text of the feed, in the order of the page. A collapsed Flow has its strip's name */
const feed = () =>
  [...screen.getByRole('log').querySelectorAll('article, .message')].map((entry) => {
    if (!entry.matches('article')) return entry.textContent.replace(/^(You|The shop) said: /, '')
    const strip = within(entry as HTMLElement).queryByRole('button', { expanded: false })
    const isCollapsed = entry.querySelector(':scope > [hidden]') !== null
    return isCollapsed ? `(${strip?.textContent})` : `[${entry.getAttribute('aria-label')}]`
  })

const strip = (name: RegExp) => conversation().findByRole('button', { name, expanded: false })

describe('the feed', () => {
  test('a second order collapses the first to its strip', async () => {
    openApp()
    await say('a large latte')
    await press('Place Order: $5.25')
    await conversation().findByRole('heading', { name: 'Order 1001 Was Placed' })
    await say('a mocha')
    await conversation().findByRole('button', { name: 'Place Order: $5.25' })
    expect(feed()).toEqual([
      'a large latte',
      '(Order 1001 Was Placed 1 × Latte, large. $5.25.)',
      'a mocha',
      '[Place Order]',
    ])
    // Its content is still there, behind the strip
    const button = await strip(/^Order 1001 Was Placed/)
    const content = document.getElementById(button.getAttribute('aria-controls')!)
    expect(content?.hidden).toBe(true)
    expect(content?.textContent).toContain('Paid with Visa ending 4242')
  })

  test('make it large moves the order to the end', async () => {
    openApp()
    await say('a latte')
    await press('Gift Card')
    await press('Latte Extras: None')
    await say('make it large')
    await conversation().findByRole('button', { name: 'Place Order: $5.25' })
    expect(feed()).toEqual(['a latte', 'make it large', '[Place Order]'])
    const chosen = conversation().getByRole('button', { name: 'Gift Card' })
    expect(chosen.getAttribute('aria-pressed')).toBe('true')
    // The component is the same one, so what was open in it still is
    expect(conversation().getByRole('button', { name: 'Honey, free' })).toBeDefined()
  })

  test('the menu and the tracker leave an open order as it is', async () => {
    openApp()
    await say('a large latte')
    await press('Place Order: $5.25')
    await conversation().findByRole('heading', { name: 'Order 1001 Was Placed' })
    await say('a mocha')
    await say('show me the menu')
    await say('where is my order')
    await conversation().findByRole('heading', { name: 'Order 1001' })
    expect(feed()).toEqual([
      'a large latte',
      '(Order 1001 Was Placed 1 × Latte, large. $5.25.)',
      'a mocha',
      '[Place Order]',
      'show me the menu',
      '[Menu]',
      'where is my order',
      '[Track Order]',
    ])
  })

  test('Discard in the second order opens the first again', async () => {
    const { client } = openApp()
    await client.invoke('order.place', { lines: [{ item: 'latte' }] })
    await client.invoke('order.place', { lines: [{ item: 'mocha' }] })
    await strip(/^Your Order 1 × Latte, medium\. \$4\.75\. Not placed yet\.$/)
    await press('Discard')
    await conversation().findByRole('button', { name: 'Place Order: $4.75' })
    expect(feed()).toEqual(['[Place Order]'])
    // From here on its strip stays above it
    expect(
      conversation().getByRole('button', { name: /^Your Order/, expanded: true }),
    ).toBeDefined()
  })

  test('a pressed strip opens the order as it was', async () => {
    const { client } = openApp()
    await client.invoke('order.place', { lines: [{ item: 'latte' }] })
    await press('Latte Extras: None')
    await press('Honey, free')
    await client.invoke('order.place', { lines: [{ item: 'mocha' }] })
    await userEvent.click(await strip(/^Your Order 1 × Latte, medium, with honey\./))
    const honey = await conversation().findByRole('button', { name: 'Honey, free' })
    expect(honey.getAttribute('aria-pressed')).toBe('true')
    expect(feed()).toEqual(['[Place Order]', '[Place Order]'])
  })

  test('a payment that is declined in a collapsed order is read out, and the order stays a strip', async () => {
    const { server, client } = openApp()
    let answer: (() => void) | undefined
    await client.invoke('order.place', { lines: [{ item: 'latte' }] })
    await press('Mastercard ending 0002')
    server.network.current = async (request, send) => {
      if (request.method === 'POST') await new Promise<void>((resolve) => (answer = resolve))
      return send()
    }
    await press('Place Order: $4.75')
    await waitFor(() => expect(answer).toBeDefined())
    await client.invoke('order.place', { lines: [{ item: 'mocha' }] })
    await strip(/^Your Order Placing the order\.$/)
    answer?.()
    const problem = 'The payment did not go through. Not placed yet.'
    const button = await strip(new RegExp(`^Your Order ${problem}$`))
    expect(button.parentElement?.querySelector('output')?.textContent).toBe(problem)
    expect(feed()).toEqual([`(Your Order ${problem})`, '[Place Order]'])
  })

  test('what was opened by hand is still open after a reload', async () => {
    const { client, reload } = openApp()
    await client.invoke('order.place', { lines: [{ item: 'latte' }] })
    await client.invoke('order.place', { lines: [{ item: 'mocha' }] })
    await client.invoke('order.place', { lines: [{ item: 'chai' }] })
    await userEvent.click(await strip(/Latte/))
    const before = feed()
    expect(before).toEqual([
      '[Place Order]',
      expect.stringMatching(/^\(Your Order 1 × Mocha/),
      '[Place Order]',
    ])
    reload()
    await conversation().findByRole('button', { name: 'Place Order: $4.75' })
    expect(feed()).toEqual(before)
  })

  test('what was opened by hand and collapsed by a newer order is a strip after a reload', async () => {
    const { client, reload } = openApp()
    await client.invoke('order.place', { lines: [{ item: 'latte' }] })
    await client.invoke('order.place', { lines: [{ item: 'mocha' }] })
    await userEvent.click(await strip(/Latte/))
    await client.invoke('order.place', { lines: [{ item: 'chai' }] })
    await strip(/Latte/)
    const before = feed()
    expect(before).toEqual([
      expect.stringMatching(/^\(Your Order 1 × Latte/),
      expect.stringMatching(/^\(Your Order 1 × Mocha/),
      '[Place Order]',
    ])
    reload()
    await strip(/Latte/)
    expect(feed()).toEqual(before)
  })

  test('an answer that takes the place of the open order closes it', async () => {
    const { client } = openApp()
    await say('a latte')
    await say('never mind, a mocha with cinnamon')
    const answers = within(await conversation().findByRole('list', { name: 'Choices' }))
    // Nothing closes before the answer
    expect(client.getState().flows).toHaveLength(1)
    expect(field().placeholder).toBe('Or say it in your own words')
    const [answer] = answers.getAllByRole('button')
    const label = answer!.textContent
    await userEvent.click(answer!)
    await conversation().findByRole('button', { name: 'Medium Mocha' })
    expect(client.getState().flows).toHaveLength(1)
    expect(feed()).toEqual([
      'a latte',
      'never mind, a mocha with cinnamon',
      expect.stringContaining('"cinnamon"'),
      label,
      '[Place Order]',
    ])
    expect(conversation().queryByRole('list', { name: 'Choices' })).toBeNull()
    expect(field().placeholder).toBe('Two small cappuccinos, please')
  })

  test('the answer that opened an order is there after a reload, and goes with it', async () => {
    const { reload } = openApp()
    await say('a latte')
    await say('never mind, a mocha with cinnamon')
    await press('Go On Without It')
    await conversation().findByRole('button', { name: 'Medium Mocha' })
    const before = feed()
    expect(before.slice(-2)).toEqual(['Go On Without It', '[Place Order]'])
    reload()
    await conversation().findByRole('button', { name: 'Medium Mocha' })
    expect(feed()).toEqual(before)

    await press('Discard')
    await waitFor(() => expect(feed()).toEqual(before.slice(0, -2)))
    expect(sessionStorage.getItem('coffee-shop.asides')).toBe('[]')
  })

  test('a question whose answer could not be opened offers its answers again', async () => {
    const { server } = openApp()
    await say('a mocha with cinnamon')
    await conversation().findByRole('button', { name: 'Go On Without It' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const answer = server.network.current
    server.network.current = () => Promise.reject(new TypeError('Failed to fetch'))
    await press('Go On Without It')
    expect((await conversation().findByRole('alert')).textContent).toBe(
      'The shop cannot be reached. Please try again.',
    )
    expect(feed()).toHaveLength(2)
    server.network.current = answer
    await press('Go On Without It')
    await conversation().findByRole('button', { name: 'Medium Mocha' })
    expect(feed().slice(-2)).toEqual(['Go On Without It', '[Place Order]'])
  })

  test('an open question is still asked after a reload, and an answer opens the order', async () => {
    const { reload } = openApp()
    await say('a mocha with cinnamon')
    const choices = () => conversation().findByRole('list', { name: 'Choices' })
    const offered = (await choices()).textContent
    const before = feed()
    reload()
    expect((await choices()).textContent).toBe(offered)
    expect(feed()).toEqual(before)
    await press('Go On Without It')
    await conversation().findByRole('button', { name: 'Medium Mocha' })
    expect(feed()).toEqual([...before, 'Go On Without It', '[Place Order]'])
  })

  test('focus goes to the message field when the button that had it closed its order', async () => {
    const { client } = openApp()
    await client.invoke('order.place', { lines: [{ item: 'latte' }] })
    await client.invoke('order.place', { lines: [{ item: 'mocha' }] })
    const discard = await conversation().findByRole('button', { name: 'Discard' })
    discard.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(client.getState().flows).toHaveLength(1))
    expect(document.activeElement).toBe(field())
    // Whoever is somewhere else stays there
    const size = await conversation().findByRole('button', { name: 'Large Latte' })
    await client.invoke('menu.browse')
    size.focus()
    await client.dismiss(client.getState().flows.at(-1)!.instanceId)
    await waitFor(() => expect(client.getState().flows).toHaveLength(1))
    expect(document.activeElement).toBe(size)
  })

  test('focus in an order that collapses moves to its strip', async () => {
    const { client } = openApp()
    await client.invoke('order.place', { lines: [{ item: 'latte' }] })
    const size = await conversation().findByRole('button', { name: 'Large Latte' })
    size.focus()
    await client.invoke('order.place', { lines: [{ item: 'mocha' }] })
    await waitFor(async () => expect(document.activeElement).toBe(await strip(/^Your Order/)))
  })

  test('a strip is not read out as something new', async () => {
    const { client } = openApp()
    await client.invoke('order.place', { lines: [{ item: 'latte' }] })
    await client.invoke('order.place', { lines: [{ item: 'mocha' }] })
    expect((await strip(/^Your Order/)).closest('[aria-live]')?.getAttribute('aria-live')).toBe(
      'off',
    )
  })
})

describe('with a model', () => {
  test('a question offers its answers as buttons, and one of them opens the order', async () => {
    const { server } = openApp({ health: withModel })
    await say('a latte with hazelnut syrup')
    await press('With Vanilla Syrup')
    await conversation().findByRole('button', { name: 'Latte Extras: Vanilla Syrup' })
    expect(feed()).toEqual([
      'a latte with hazelnut syrup',
      'We have no hazelnut syrup.',
      'Would you like vanilla syrup or caramel syrup instead?',
      'With Vanilla Syrup',
      '[Place Order]',
    ])
    // The press asked no model
    expect(server.requests.filter(({ url }) => url.endsWith('/agent'))).toHaveLength(1)
  })

  test('words change the order where the feed ends', async () => {
    openApp({ health: withModel })
    await say('a latte')
    await conversation().findByText('Here is your latte.')
    await say('make it large')
    await conversation().findByText('It is large now.')
    expect(feed()).toEqual([
      'a latte',
      'Here is your latte.',
      'make it large',
      '[Place Order]',
      'It is large now.',
    ])
    expect(conversation().getByRole('button', { name: 'Place Order: $5.25' })).toBeDefined()
  })

  test('the inspector lists the tools it called', async () => {
    openApp({ health: withModel })
    expect(screen.getAllByText('Answered by Claude Opus 5.6')).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Order My Usual, but Large' }))
    expect(await conversation().findByText(/Place the order when it looks right\./)).toBeDefined()
    const inspector = within(screen.getByRole('region', { name: 'What Happened' }))
    const calls = within(inspector.getByRole('list', { name: 'Tool Calls' })).getAllByRole(
      'listitem',
    )
    expect(calls.map(({ textContent }) => textContent)).toEqual([
      expect.stringMatching(/^find_usual_order Done/),
      expect.stringMatching(/^order_place Done.*"size": "large"/s),
    ])
  })
})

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
  await say('two mochas')
  expect(conversation().getByText('two mochas')).toBeDefined()
  expect(field().value).toBe('')
  await press('Place Order: $10.50')
  await press('Track Order')
  expect(await conversation().findByRole('heading', { name: 'Order 1001' })).toBeDefined()
})

test('the inspector can be put away', async () => {
  openApp()
  const toggle = screen.getByRole('button', { name: 'Under the Hood' })
  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true'
  const before = isOpen()
  await userEvent.click(toggle)
  expect(isOpen()).toBe(!before)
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
  const { server } = openApp()
  await say('a latte')
  let answer: (() => void) | undefined
  server.network.current = async (_request, send) => {
    await new Promise<void>((resolve) => (answer = resolve))
    return send()
  }
  await say('confirm')
  await conversation().findByRole('button', { name: 'Placing Order' })
  const toggle = screen.getByRole('button', { name: 'Under the Hood' })
  toggle.focus()
  await waitFor(() => expect(answer).toBeDefined())
  answer?.()
  await conversation().findByRole('heading', { name: 'Order 1001 Was Placed' })
  expect(document.activeElement).toBe(toggle)
})

test('the first screen says what the shop is, and leads to the rest', async () => {
  openApp()
  expect(conversation().getByText(/demo of IntentFlow/).textContent).toContain(
    "a typed screen that runs in this page, and asks the shop's API when it matters.",
  )
  const urls = conversation()
    .getAllByRole<HTMLAnchorElement>('link')
    .map(({ href }) => href)
  expect(urls).toEqual([
    'https://intentflow.ing/',
    'https://intentflow.ing/docs/',
    'https://github.com/oojacoboo/intentflow/tree/main/examples/coffee-shop',
  ])
})

test('with keywords nothing is asked of a model, and the page says so', async () => {
  const { server } = openApp()
  const main = within(screen.getByRole('main'))
  expect(main.getByText(/^Answered by keywords/).textContent).toBe(
    'Answered by keywords, no model (make configure connects one)',
  )
  expect(screen.queryByRole('button', { name: 'What Is My Usual?' })).toBeNull()
  await say('a latte')
  await conversation().findByRole('heading', { name: 'Your Order' })
  expect(server.requests.map(({ url }) => new URL(url).pathname)).toEqual(['/api/customer'])
})

test('a page whose server does not say who answers takes keywords, and says why', async () => {
  openPage(openServer())
  const [, underTheHood] = screen.getAllByText(/^Answered by/).map((note) => {
    expect(note.textContent).toBe("Answered by keywords, because the shop's server does not answer")
    return note
  })
  // A low window hides the other one
  expect(screen.getByRole('complementary').contains(underTheHood!)).toBe(true)
  await say('show me the menu')
  expect(await conversation().findByRole('article', { name: 'Menu' })).toBeDefined()
})

test('a message that is refused is answered at the end of the feed', async () => {
  const { server } = openApp()
  await say('a latte')
  await press('Place Order: $4.75')
  await conversation().findByRole('heading', { name: 'Order 1001 Was Placed' })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.network.current = () => Promise.reject(new TypeError('Failed to fetch'))
  await say('a mocha')
  const refusal = await conversation().findByRole('alert')
  expect(refusal.textContent).toBe('The shop cannot be reached. Please try again.')
})

/** Opens a latte for the first message. After that it begins an answer that `finish` ends, or a stop */
function slowAgent() {
  let finish: (() => void) | undefined
  const agent: ModelAgent = {
    async run({ messages, write, call, signal }) {
      if (messages.at(-1)?.role === 'tool') return
      if (messages.filter(({ role }) => role === 'user').length === 1) {
        call('order_place', { lines: [{ item: 'latte' }], unmatched: [], confidence: 1 })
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

describe('while an answer is written', () => {
  test('a press in a Flow counts at once', async () => {
    const { agent, finish } = slowAgent()
    const { client } = openApp({ health: withModel, model: agent })
    await say('a latte')
    await conversation().findByRole('button', { name: 'Place Order: $4.75' })
    await say('tell me more')
    await conversation().findByText('Let me think.')

    await press('Large Latte')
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
    const { client } = openApp({ health: withModel, model: agent })
    await say('a latte')
    await conversation().findByRole('button', { name: 'Place Order: $4.75' })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull())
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
    openApp({ health: withModel, model: agent })
    await say('a latte')
    await conversation().findByRole('button', { name: 'Place Order: $4.75' })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull())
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
    expect(feed().slice(-3, -1)).toEqual(['Let me think. There you go.', 'make it large, please'])
  })
})
