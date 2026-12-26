import { describe, expect, test, vi } from 'vitest'
import type { AgentToolResult, Decision, Reading } from '../runtime.ts'
import {
  createShopClient,
  scriptedAgent,
  scriptedMatcher,
  type Call,
  type ShopClientOptions,
} from './testing/client.ts'
import { openAnswer } from './testing/engine.ts'
import { cupRegistration } from './testing/registry.ts'
import { createTurns } from './turns.ts'

const honey: Reading = { confidence: 1, unmatched: ['honey'] }
const unsure: Reading = { confidence: 0.2, unmatched: [] }

/** A shop with cups, whose agent does this for every message */
function cupsWith(run: (call: Call, text: string) => unknown, options: ShopClientOptions = {}) {
  const cup = cupRegistration()
  const { agent, verify } = scriptedAgent(async (call, turn) => {
    await run(call, turn.text)
    turn.write('Done.')
  })
  const shop = createShopClient({ ...options, agent, extraFlows: [cup.registration] })
  const prompt = async (text = 'a mocha with honey') => {
    await shop.client.prompt(text)
    verify()
  }
  return { ...shop, ...cup, prompt }
}

const firstSentences = ({ error }: AgentToolResult) => error?.message.split('\n\n')[0]
const textC = {
  unmatched:
    'Nothing was opened. This is the same input as before, and only what you say about it has changed. Before, you said that this had no place in it: "honey". Ask the user now.',
  confidence:
    'Nothing was opened. This is the same input as before, and only what you say about it has changed. Before, you were not sure enough that this is what the user wants. Ask the user now.',
  event:
    'Nothing was sent. This is the same input as before, and only what you say about it has changed. Before, you said that this had no place in it: "honey". Ask the user now.',
}

describe('an input that was refused, within one message', () => {
  test('an input that was refused is refused again within the message', async () => {
    const { prompt, results, client } = cupsWith(async (call) => {
      await call('cup_fill', { ...honey })
      await call('cup_fill')
      // Null says the same as a field that is missing
      await call('cup_fill', { drink: null })
    })
    await prompt()
    const [first, ...again] = results()
    expect(firstSentences(first!)).toContain('has no place for: "honey"')
    expect(again.map(firstSentences)).toEqual([textC.unmatched, textC.unmatched])
    expect(client.getState().flows).toEqual([])
  })

  test('says why it was not sure before', async () => {
    const { prompt, results } = cupsWith(async (call) => {
      await call('cup_fill', { ...unsure })
      await call('cup_fill')
    })
    await prompt()
    expect(firstSentences(results()[1]!)).toBe(textC.confidence)
  })

  test('is judged anew when it has changed, or when a person opens it', async () => {
    const { prompt, results, client, open } = cupsWith(async (call) => {
      await call('cup_fill', { ...honey })
      await call('cup_fill', { drink: 'chai' })
      await open('cup.fill')
    })
    await prompt()
    expect(results()[1]).toMatchObject({ flow: { status: 'open' } })
    expect(client.getState().flows).toHaveLength(2)
  })

  test('counts for one event of one Flow', async () => {
    let first = ''
    let second = ''
    const { prompt, results, open, served } = cupsWith(async (call) => {
      await call('send_event', { instanceId: first, event: 'SERVE', ...honey })
      await call('send_event', { instanceId: first, event: 'SERVE' })
      expect(served).toEqual([])
      await call('send_event', { instanceId: second, event: 'SERVE' })
      await call('send_event', { instanceId: first, event: 'ADD', payload: { what: 'milk' } })
    })
    first = (await open('cup.fill')).instanceId
    second = (await open('cup.fill')).instanceId
    await prompt()
    expect(results().map(({ error }) => error?.code)).toEqual([
      'NEEDS_CLARIFICATION',
      'NEEDS_CLARIFICATION',
      undefined,
      undefined,
    ])
    expect(firstSentences(results()[1]!)).toBe(textC.event)
    expect(served).toEqual([`${second}:SERVE:0`])
  })

  test('is forgotten with the message', async () => {
    const { prompt, find } = cupsWith((call, text) =>
      call('cup_fill', text === 'without' ? {} : { ...honey }),
    )
    await prompt()
    expect(find('cup.fill')).toBeUndefined()
    await prompt('without')
    expect(find('cup.fill')).toBeDefined()
  })
})

describe('a question', () => {
  const waits = 'You asked the user a question. Wait for the answer before you do anything else.'
  const question = {
    message: 'We have no honey. A plain chai?',
    options: [{ label: 'A Chai', tool: 'cup_fill', input: { drink: 'chai', ...honey } }],
  }

  test('after a question later calls and text have no effect', async () => {
    let cup = ''
    const answers: AgentToolResult[] = []
    const { prompt, open, client, feed, served, send } = cupsWith(async (call) => {
      await call('ask_clarification', question)
      answers.push(await call('cup_fill', { drink: 'chai' }))
      answers.push(await call('send_event', { instanceId: cup, event: 'SERVE' }))
      answers.push(await call('dismiss_flow', { instanceId: cup }))
      answers.push(await call('ask_clarification', question))
    })
    cup = (await open('cup.fill')).instanceId
    await prompt()
    // The turn ends with the question, and the agent goes on by itself
    await vi.waitFor(() => expect(answers).toHaveLength(4))
    for (const answer of answers) {
      expect(answer).toEqual({
        error: { code: 'INVALID_TRANSITION', message: waits },
        endsTurn: true,
      })
    }
    expect(served).toEqual([])
    // The question is said, with its answers beside the feed. The text after it is not
    expect(feed()).toEqual(['[cup.fill filling]', '> a mocha with honey', question.message])
    expect(client.getState().clarification).toEqual({
      message: question.message,
      options: [{ label: 'A Chai', intentId: 'cup.fill', entities: { drink: 'chai' } }],
    })
    expect(client.getState().toolCalls).toHaveLength(1)

    // The person can still press what they see
    expect(await send(cup, 'SERVE')).toBe(true)
    expect(served).toHaveLength(1)
  })

  test('calls back once it was asked', () => {
    const calls: string[] = []
    const turn = createTurns().begin('hello', ({ message }) => calls.push(message))
    turn.whenAsked(() => calls.push('asked'))
    expect(turn.hasAsked).toBe(false)
    turn.ask({ message: 'Hot or iced?' })
    expect(turn.hasAsked).toBe(true)
    expect(calls).toEqual(['Hot or iced?', 'asked'])
  })
})

/** The two ways to answer: the first message opens an order, the second one confirms the order that is open */
const answering: [string, () => ShopClientOptions][] = [
  [
    'an agent',
    () => ({
      agent: scriptedAgent(async (call, { text, flows, write }) => {
        if (text === 'open') await call('order_place')
        else {
          const { instanceId } = flows.find(({ tool }) => tool === 'order_place')!
          const { error } = await call('send_event', { instanceId, event: 'CONFIRM' })
          write(error?.message ?? 'Done.')
        }
      }).agent,
    }),
  ],
  [
    'a matcher',
    () => ({
      matcher: scriptedMatcher(
        {
          type: 'candidates',
          candidates: [{ intentId: 'order.place', entities: {}, confidence: 1 }],
        },
        ({ activeFlow }) => {
          expect(activeFlow).toMatchObject({ intentId: 'order.place' })
          return { type: 'event', event: { type: 'CONFIRM' }, confidence: 1 }
        },
        { type: 'event', event: { type: 'CONFIRM' }, confidence: 1 },
      ).matcher,
    }),
  ],
]

describe.each(answering)('with %s', (_, options) => {
  test('a message that waited sees the Flow that the one before it opened', async () => {
    const { client, flow, shop, feed } = createShopClient(options())
    await Promise.all([client.prompt('open'), client.prompt('confirm it')])
    // It may not confirm that Flow, because the user had not seen it when they wrote
    expect(flow('order.place').state).toBe('review')
    expect(shop.placed).toEqual([])
    expect(feed()).toEqual(['> open', '> confirm it', expect.stringMatching(/confirm/)])

    await client.prompt('confirm it')
    expect(flow('order.place').state).toBe('confirmed')
    expect(shop.placed).toHaveLength(1)
  })
})

test('a decision knows what the user wrote', async () => {
  const decisions: Decision[] = []
  const { client, open } = createShopClient({
    onDecision: (decision) => decisions.push(decision),
    matcher: scriptedMatcher({
      type: 'candidates',
      candidates: [{ intentId: 'menu.browse', entities: {}, confidence: 1 }],
    }).matcher,
  })
  await client.prompt(' show me the menu ')
  expect(decisions).toMatchObject([{ text: 'show me the menu', outcome: 'proceed' }])
  // A person's own act is not judged
  await open('menu.browse')
  expect(decisions).toHaveLength(1)
})

test('a press while the message is answered is no part of it', async () => {
  const { promise, answer } = openAnswer()
  const { client, served, prompt, open, send } = cupsWith(async (call, text) => {
    await call('cup_fill', { ...honey })
    if (text === 'wait') await promise
  })
  const { instanceId } = await open('cup.fill')
  const prompted = prompt('wait')
  expect(await send(instanceId, 'SERVE')).toBe(true)
  expect(served).toHaveLength(1)
  expect(client.getState().isAnswering).toBe(true)
  answer(undefined)
  await prompted
})
