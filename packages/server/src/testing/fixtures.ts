/* oxlint-disable typescript/no-unnecessary-type-assertion -- it takes XState's `types: {} as {...}` for a no-op */
import { HttpAgent } from '@ag-ui/client'
import { EventType, type Event, type Message, type RunAgentInput } from '@ag-ui/core'
import { defineFlow, type EventUnion, type Session } from '@intentflow/core'
import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowDescription,
} from '@intentflow/core/runtime'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import {
  createAgentHandler,
  type AgentHandlerOptions,
  type ModelAgent,
  type ModelStep,
} from '../index.ts'

export const customer: Session = { userId: 'ada', roles: ['customer'] }

const orderEvents = {
  SET_SIZE: z.object({ size: z.enum(['small', 'medium', 'large']) }),
  CONFIRM: null,
}

const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order drinks for pickup', category: 'orders' },
  entities: z.object({
    drink: z.enum(['latte', 'flat white', 'espresso']).optional(),
    size: z.enum(['small', 'medium', 'large']).optional(),
    quantity: z.number().int().positive().max(20).optional(),
    decaf: z.boolean().optional(),
  }),
  schema: z.object({ quantity: z.number().int() }),
  events: orderEvents,
  machine: setup({
    types: {} as { context: { size: string }; events: EventUnion<typeof orderEvents> },
  }).createMachine({
    context: { size: 'medium' },
    initial: 'review',
    states: {
      review: {
        on: {
          SET_SIZE: { actions: assign({ size: ({ event }) => event.size }) },
          CONFIRM: 'confirmed',
        },
      },
      confirmed: { type: 'final' },
    },
  }),
  permissions: { auth: 'authenticated', roles: ['customer'] },
})

const viewing = setup({}).createMachine({ initial: 'viewing', states: { viewing: {} } })

const browseMenuFlow = defineFlow({
  intentId: 'menu.browse',
  meta: { title: 'Browse Menu', description: 'See the drinks on the menu', category: 'menu' },
  schema: z.object({}),
  events: {},
  machine: viewing,
})

const trackOrderFlow = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'Show where an order is', category: 'orders' },
  entities: z.object({ orderId: z.string() }),
  schema: z.object({ orderId: z.string() }),
  events: {},
  machine: viewing,
})

/** Offered only while an order is being placed */
const rushOrderFlow = defineFlow({
  intentId: 'order.rush',
  meta: { title: 'Rush Order', description: 'Make the open order first in line' },
  schema: z.object({}),
  events: {},
  machine: viewing,
})

/** The Flows of a shop for the matchers, and the orders that were placed */
export function createShopRegistry() {
  const placed: string[] = []
  const registry = createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [
      {
        flow: placeOrderFlow,
        intent: defineIntent({
          flow: placeOrderFlow,
          examples: ['Order a large latte', 'I want to buy two espressos'],
          keywords: ['order', 'buy', 'coffee'],
          disambiguateFrom: ['order.track'],
        }),
        hydrator: defineHydrator({
          flow: placeOrderFlow,
          hydrate: ({ entities }) => ({ quantity: entities.quantity ?? 1 }),
        }),
        handlers: defineEventHandlers({
          flow: placeOrderFlow,
          handlers: { CONFIRM: ({ idempotencyKey }) => void placed.push(idempotencyKey) },
        }),
      },
      {
        flow: browseMenuFlow,
        intent: defineIntent({
          flow: browseMenuFlow,
          examples: ['Show me the menu', 'What drinks do you have?'],
          keywords: ['menu', 'drinks'],
        }),
      },
      {
        flow: trackOrderFlow,
        intent: defineIntent({
          flow: trackOrderFlow,
          examples: ['Where is my order?', 'Track my order'],
          keywords: ['track', 'status'],
        }),
        hydrator: defineHydrator({
          flow: trackOrderFlow,
          hydrate: ({ entities }) => ({ orderId: entities.orderId }),
        }),
      },
      {
        flow: rushOrderFlow,
        intent: defineIntent({
          flow: rushOrderFlow,
          examples: ['Make it quick'],
          contextRequires: { activeFlow: 'order.place' },
        }),
      },
    ],
  })
  return { registry, placed }
}

/** Adds the reading to the input of a call: nothing is left over, and the model is sure */
export function withFit(toolName: string, input: unknown): unknown {
  if (toolName === 'ask_clarification' || typeof input !== 'object' || input === null) return input
  return { unmatched: [], confidence: 1, ...input }
}

const url = 'https://shop.test/agent'

export function runInput(more: Partial<RunAgentInput> | string = {}): RunAgentInput {
  const changes = typeof more === 'string' ? { messages: userSays(more) } : more
  return {
    threadId: 'thread-1',
    runId: 'run-1',
    tools: [],
    context: [],
    messages: userSays('hello'),
    ...changes,
  }
}

const userSays = (content: string): Message[] => [{ id: 'user-1', role: 'user', content }]

export function post(body: unknown, more: RequestInit = {}): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...more,
  })
}

export const eventsIn = (text: string): Event[] =>
  text
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Event)

/** The events of one request to an agent */
export async function eventsOf(
  run: ModelAgent['run'],
  input: Partial<RunAgentInput> | string = {},
  options?: AgentHandlerOptions,
): Promise<Event[]> {
  const response = await createAgentHandler({ run }, options)(post(runInput(input)))
  return eventsIn(await response.text())
}

export const textIn = (events: readonly Event[]): string =>
  events.map((event) => (event.type === EventType.TEXT_MESSAGE_CONTENT ? event.delta : '')).join('')

export const toolNamed = (name: string): ModelStep['tools'][number] => ({
  name,
  description: `Does ${name}`,
  inputSchema: { type: 'object', properties: {} },
})

type Handler = (request: Request) => Promise<Response>

export interface PageOptions {
  /** Answers one request, or the requests of a message in turn */
  handler: Handler | readonly Handler[]
  /** The client's tools by their names */
  tools?: Record<string, (input: unknown) => unknown>
  flows?: readonly FlowDescription[]
  /** What was said before */
  earlier?: readonly { role: 'user' | 'assistant'; content: string }[]
  /** Changes what the client brings back, before it does */
  tamper?: (messages: Message[]) => void
}

/** Asks an endpoint with the stock client of AG-UI, carries out the calls it leaves open, and asks again */
export async function askFromPage(
  text: string,
  { handler, tools = {}, flows = [], earlier = [], tamper }: PageOptions,
) {
  const events: Event[] = []
  const bodies: RunAgentInput[] = []
  const handlers = [handler].flat()
  const page = new HttpAgent({
    url,
    threadId: 'thread-1',
    initialMessages: earlier.map((message, position) => ({ id: `early-${position}`, ...message })),
    fetch: async (target, init) => {
      const answer = handlers[Math.min(bodies.length, handlers.length - 1)]!
      bodies.push(JSON.parse(init.body as string) as RunAgentInput)
      return answer(new Request(target, init))
    },
  })
  page.addMessage({ id: 'user-1', role: 'user', content: text })
  for (let isOpen = true; isOpen;) {
    let pending: readonly string[] = []
    // oxlint-disable-next-line no-await-in-loop -- each run needs the results of the one before
    await page.runAgent(
      {
        runId: `run-${bodies.length + 1}`,
        tools: Object.keys(tools).map((name) => ({
          name,
          description: `Does ${name}`,
          parameters: { type: 'object', properties: {} },
        })),
        context: [{ description: 'flows', value: JSON.stringify(flows) }],
      },
      {
        onEvent: ({ event }) => void events.push(event as Event),
        onRunFinishedEvent: (finished) => {
          if (finished.outcome === 'success') pending = finished.pendingToolCallIds
        },
      },
    )
    const calls = page.messages.flatMap((message) =>
      message.role === 'assistant' ? (message.toolCalls ?? []) : [],
    )
    for (const toolCallId of pending) {
      const { name, arguments: input } = calls.find(({ id }) => id === toolCallId)!.function
      // oxlint-disable-next-line no-await-in-loop -- one call after the other, as a page does
      const content = JSON.stringify(await tools[name]!(JSON.parse(input)))
      page.addMessage({ id: `result-${toolCallId}`, role: 'tool', toolCallId, content })
    }
    if (pending.length > 0) tamper?.(page.messages)
    isOpen = pending.length > 0
  }
  return { events, bodies, messages: page.messages }
}
