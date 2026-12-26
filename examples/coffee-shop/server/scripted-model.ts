import type { AgentToolResult } from '@intentflow/server'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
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
  /** The instanceId of the first Flow the customer had when they wrote */
  openFlow?: string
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

/** Answers one kind of request, step by step */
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
      return { calls: [{ tool: 'order_place', input: { lines } }] }
    },
  ],
  [
    /usual/i,
    ({ results: [usual] }) =>
      usual ? { text: 'You usually have a medium cappuccino and a butter croissant.' } : lookUp,
  ],
  [
    /right away/i,
    ({ results: [order, placed] }) => {
      if (!order) return { calls: [{ tool: 'order_place', input: { lines: [{ item: 'latte' }] } }] }
      if (placed) return { text: 'Please look at your order and confirm it.' }
      const { instanceId } = (order as AgentToolResult).flow!
      return { calls: [{ tool: 'send_event', input: { instanceId, event: 'CONFIRM' } }] }
    },
  ],
  [
    /^yes/i,
    ({ results: [placed], openFlow }) =>
      placed
        ? { text: 'Your order is on its way.' }
        : { calls: [{ tool: 'send_event', input: { instanceId: openFlow, event: 'CONFIRM' } }] },
  ],
  [
    /large latte/i,
    ({ results: [order] }) =>
      order
        ? { text: 'Here is your latte.' }
        : {
            calls: [{ tool: 'order_place', input: { lines: [{ item: 'latte', size: 'large' }] } }],
          },
  ],
  // Long enough to do something else while it is written
  [/about your coffee/i, () => ({ text: aboutCoffee })],
  [
    /menu/i,
    ({ results: [menu] }) =>
      menu ? { text: 'Here is what we have today.' } : { calls: [{ tool: 'menu_browse' }] },
  ],
]

function readTurn(prompt: Prompt): Turn {
  const position = prompt.findLastIndex(({ role }) => role === 'user')
  const written = prompt[position]
  const texts =
    written?.role === 'user'
      ? written.content.map((part) => (part.type === 'text' ? part.text : ''))
      : []
  const [flow] = JSON.parse(/<flows>\n(.*)\n<\/flows>/.exec(texts[0] ?? '')?.[1] ?? '[]') as {
    instanceId: string
  }[]
  return {
    said: texts.at(-1) ?? '',
    results: prompt
      .slice(position)
      .flatMap((message) => (message.role === 'tool' ? message.content : []))
      .flatMap((part) =>
        part.type === 'tool-result' && 'value' in part.output ? [part.output.value] : [],
      ),
    openFlow: flow?.instanceId,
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
