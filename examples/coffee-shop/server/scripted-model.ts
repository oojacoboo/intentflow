import type { AgentToolResult, FlowDescription } from '@intentflow/core/runtime'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import type { RequestedLine } from '../shop/order.ts'
import type { UsualOrder } from './usual-order.ts'

type Options = NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>
type StreamResult = Extract<Options['doStream'], { stream: unknown }>
type Part = StreamResult['stream'] extends ReadableStream<infer Chunk> ? Chunk : never
type Prompt = MockLanguageModelV4['doStreamCalls'][number]['prompt']

/** What the model says, and the tools it calls after that */
interface Step {
  text?: string
  calls?: { tool: string; input?: unknown }[]
}

/** The conversation as the script reads it */
interface Turn {
  /** What the customer wrote last */
  said: string
  /** What the tools answered since */
  results: unknown[]
  /** The instanceId of the order the customer saw last when they wrote */
  order?: string
}

const lookUp = { text: 'Let me see what you usually have.', calls: [{ tool: 'find_usual_order' }] }

const aboutCoffee = `Our coffee comes from four small farms, and we roast it ourselves every Tuesday. ${[
  'The espresso is dark and heavy, with a taste of cocoa.',
  'The cold brew stands for eighteen hours, and is softer than the rest.',
  'For a latte we take the same espresso and more milk than you would expect.',
  'A cappuccino has less milk, and the foam is as thick as the coffee below it.',
  'In winter we keep a second roast, which is lighter and tastes of oranges.',
  'Ask at the counter if you would like to smell the beans before you choose.',
  'We weigh every shot, because two grams more or less can be tasted.',
  'The water is filtered, and just below boiling when it meets the coffee.',
  'Milk is steamed for each cup and never heated twice, so it stays sweet.',
  'What is left at the end of the day goes to the garden behind the shop.',
  'The farmers visit us once a year, and we drink their coffee together.',
  'If you want to make it at home, we grind a bag for the machine you have.',
].join(' ')} That is all there is to say about it.`

/** The input of a tool that holds all of the request, which the model is sure of */
const fits = (input: object) => ({ unmatched: [], ...input, confidence: 1 })

/** Opens an order that holds all of the request, and says so when it is there */
const orders =
  (lines: RequestedLine[], text: string) =>
  ({ results: [order] }: Turn): Step =>
    order ? { text } : { calls: [{ tool: 'order_place', input: fits({ lines }) }] }

/** Sends an event to the order that is open, and says what has become of it */
const changes =
  (event: string, payload: object, text: string) =>
  ({ results: [changed], order: instanceId }: Turn): Step =>
    changed
      ? { text }
      : { calls: [{ tool: 'send_event', input: fits({ instanceId, event, payload }) }] }

/** Asks, with answers that open the order. In the input of an answer stands only what the order takes */
const asks = (text: string, message: string, answers: Record<string, RequestedLine[]>): Step => ({
  text,
  calls: [
    {
      tool: 'ask_clarification',
      input: {
        message,
        options: Object.entries(answers).map(([label, lines]) => ({
          label,
          tool: 'order_place',
          input: { lines },
        })),
      },
    },
  ],
})

/** Answers one kind of request, step by step. The first that fits is taken */
const script: [request: RegExp, answer: (turn: Turn) => Step][] = [
  [
    /usual.*large/i,
    ({ results: [usual, order] }) => {
      if (!usual) return lookUp
      if (order) {
        return {
          text: 'Here is your usual, with a large cappuccino. Place the order when it looks right.',
        }
      }
      const lines = (usual as UsualOrder).lines.map((line) => ({
        ...line,
        ...(line.size && { size: 'large' }),
      }))
      return { calls: [{ tool: 'order_place', input: fits({ lines }) }] }
    },
  ],
  [
    /usual/i,
    ({ results: [usual] }) =>
      usual
        ? { text: 'You usually have a medium cappuccino with honey and a butter croissant.' }
        : lookUp,
  ],
  [
    /right away/i,
    ({ results: [order, placed] }) => {
      if (!order) {
        return { calls: [{ tool: 'order_place', input: fits({ lines: [{ item: 'latte' }] }) }] }
      }
      if (placed) return { text: 'Please look at your order and confirm it.' }
      const { instanceId } = (order as AgentToolResult).flow!
      return {
        calls: [{ tool: 'send_event', input: fits({ instanceId, event: 'CONFIRM' }) }],
      }
    },
  ],
  [/^yes/i, changes('CONFIRM', {}, 'Your order is on its way.')],
  [
    /cappuccino with honey/i,
    orders([{ item: 'cappuccino', extras: ['honey'] }], 'Here is your cappuccino with honey.'),
  ],
  [
    /cappuccino with cinnamon/i,
    // It tries first, and asks once the application has refused
    ({ results: [refused] }) =>
      refused
        ? asks(
            'We do not have cinnamon for the cappuccino.',
            'Would you like caramel syrup or vanilla syrup in it, or a cinnamon roll beside it?',
            {
              'With Caramel Syrup': [{ item: 'cappuccino', extras: ['caramel'] }],
              'With Vanilla Syrup': [{ item: 'cappuccino', extras: ['vanilla'] }],
              'With a Cinnamon Roll': [{ item: 'cappuccino' }, { item: 'cinnamon-roll' }],
            },
          )
        : {
            calls: [
              {
                tool: 'order_place',
                input: {
                  unmatched: ['cinnamon'],
                  lines: [{ item: 'cappuccino' }],
                  confidence: 0.8,
                },
              },
            ],
          },
  ],
  [
    /hazelnut/i,
    () =>
      asks('We have no hazelnut syrup.', 'Would you like vanilla syrup or caramel syrup instead?', {
        'With Vanilla Syrup': [{ item: 'latte', extras: ['vanilla'] }],
        'With Caramel Syrup': [{ item: 'latte', extras: ['caramel'] }],
      }),
  ],
  [
    /one with oat milk/i,
    orders(
      [
        { item: 'latte', quantity: 1 },
        { item: 'latte', quantity: 1, extras: ['oat-milk'] },
      ],
      'Here are your two lattes, one of them with oat milk.',
    ),
  ],
  [
    /frappe/i,
    () =>
      asks('We have no frappe.', 'Would you like a cold brew beside the latte?', {
        'With a Cold Brew': [{ item: 'latte', size: 'large' }, { item: 'cold-brew' }],
        'Only the Latte': [{ item: 'latte', size: 'large' }],
      }),
  ],
  [
    /something warm/i,
    ({ results: [refused] }) =>
      refused
        ? asks('Most of what we have is warm.', 'Would you like a latte, a mocha or a chai?', {
            'A Latte': [{ item: 'latte' }],
            'A Mocha': [{ item: 'mocha' }],
            'A Chai': [{ item: 'chai' }],
          })
        : {
            calls: [
              {
                tool: 'order_place',
                input: { unmatched: [], lines: [{ item: 'latte' }], confidence: 0.4 },
              },
            ],
          },
  ],
  [
    /add a mocha/i,
    changes('ADD_TO_ORDER', { lines: [{ item: 'mocha' }] }, 'There is a mocha in it now.'),
  ],
  [/make it large/i, changes('CHANGE_SIZE', { size: 'large' }, 'It is large now.')],
  [
    /a chai too/i,
    // The order it knows of may be placed already. Then it needs a new one
    ({ results: [added, order], order: instanceId }) => {
      const lines: RequestedLine[] = [{ item: 'chai' }]
      if (!added)
        return changes('ADD_TO_ORDER', { lines }, '')({ said: '', results: [], order: instanceId })
      if (order) return { text: 'Your first order is placed, so the chai is an order of its own.' }
      return (added as AgentToolResult).error
        ? { calls: [{ tool: 'order_place', input: fits({ lines }) }] }
        : { text: 'There is a chai in it now.' }
    },
  ],
  [
    /cancel my order/i,
    ({ results: [question] }) =>
      question
        ? { text: 'Please say yes in the window, and I will leave it to you.' }
        : { calls: [{ tool: 'order_cancel', input: fits({}) }] },
  ],
  [/large latte/i, orders([{ item: 'latte', size: 'large' }], 'Here is your latte.')],
  [/^a latte$/i, orders([{ item: 'latte' }], 'Here is your latte.')],
  // Long enough to do something else while it is written
  [/about your coffee/i, () => ({ text: aboutCoffee })],
  [
    /menu/i,
    ({ results: [menu] }) =>
      menu
        ? { text: 'Here is what we have today.' }
        : { calls: [{ tool: 'menu_browse', input: fits({}) }] },
  ],
]

function readTurn(prompt: Prompt): Turn {
  const position = prompt.findLastIndex(({ role }) => role === 'user')
  const written = prompt[position]
  const texts =
    written?.role === 'user'
      ? written.content.map((part) => (part.type === 'text' ? part.text : ''))
      : []
  const flows = JSON.parse(
    /<flows>\n(.*)\n<\/flows>/.exec(texts[0] ?? '')?.[1] ?? '[]',
  ) as FlowDescription[]
  return {
    said: texts.at(-1) ?? '',
    results: prompt
      .slice(position)
      .flatMap((message) => (message.role === 'tool' ? message.content : []))
      .flatMap((part) =>
        part.type === 'tool-result' && 'value' in part.output ? [part.output.value] : [],
      ),
    // Those that are open come first, and of these the last one in the feed
    order: flows.find(({ tool }) => tool === 'order_place')?.instanceId,
  }
}

/**
 * Stands in for a language model in the tests: it answers a few requests by a script, and calls nobody
 *
 * `delayMs` is the time between two words.
 */
export function scriptedModel(delayMs: number | null = null) {
  let callCount = 0
  const partsOf = ({ text, calls = [] }: Step): Part[] => [
    { type: 'stream-start', warnings: [] },
    ...(text
      ? ([
          { type: 'text-start', id: 'text' },
          ...text.split(/(?= )/).map((delta): Part => ({ type: 'text-delta', id: 'text', delta })),
          { type: 'text-end', id: 'text' },
        ] satisfies Part[])
      : []),
    ...calls.map(({ tool, input = {} }): Part => ({
      type: 'tool-call',
      toolCallId: `call-${(callCount += 1)}`,
      toolName: tool,
      input: JSON.stringify(input),
    })),
    {
      type: 'finish',
      finishReason: { unified: calls.length > 0 ? 'tool-calls' : 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
    },
  ]

  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const turn = readTurn(prompt)
      const [, answer] = script.find(([request]) => request.test(turn.said)) ?? []
      if (!answer) throw new Error(`The script has no answer to "${turn.said}"`)
      return {
        stream: simulateReadableStream({
          chunks: partsOf(answer(turn)),
          initialDelayInMs: delayMs,
          chunkDelayInMs: delayMs,
        }),
      }
    },
  })
}
