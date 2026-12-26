import * as z from 'zod'
import { toToolInputSchema } from '../../index.ts'
import type { ActiveFlow, MatchInput, ToolDefinition } from '../../runtime.ts'

const extra = z.enum(['honey', 'sugar', 'oat-milk', 'extra-shot'])
const line = z.object({
  quantity: z.int().min(1).max(10).optional(),
  size: z.enum(['small', 'medium', 'large']).optional(),
  item: z.enum(['latte', 'cappuccino', 'mocha', 'chai', 'croissant', 'cinnamon-roll']),
  extras: z.array(extra).optional(),
})
const order = z.object({ lines: z.array(line).optional() })

function toolOf(
  intentId: string,
  title: string,
  entities: z.ZodObject,
  { examples, keywords = [] }: { examples: string[]; keywords?: string[] },
): ToolDefinition {
  return {
    name: intentId.replace('.', '_'),
    intentId,
    title,
    description: `For ${title}`,
    examples,
    keywords,
    inputSchema: toToolInputSchema(entities),
  }
}

/** What a café offers that takes orders with several lines and with something in each drink */
export const cafeTools = [
  toolOf('order.place', 'Place Order', order, {
    examples: ['Order a large latte', 'I would like two mochas', 'A cappuccino with honey'],
    keywords: ['order', 'buy', 'latte', 'mocha', 'chai', 'croissant', 'cinnamon roll'],
  }),
  toolOf('order.track', 'Track Order', z.object({}), {
    examples: ['Where is my order?', 'Track my order'],
    keywords: ['track', 'status'],
  }),
  toolOf('order.cancel', 'Cancel Order', z.object({}), {
    examples: ['Cancel my order', 'Can I still cancel my order?'],
    keywords: ['cancel'],
  }),
]

/** An order that is open in it */
export const cafeOrder: ActiveFlow = {
  instanceId: 'open',
  intentId: 'order.place',
  title: 'Place Order',
  state: 'review',
  props: {},
  context: {},
  dismissable: true,
  events: [
    {
      type: 'ADD_TO_ORDER',
      inputSchema: toToolInputSchema(z.object({ lines: z.array(line).min(1) })),
    },
    {
      type: 'ADD_EXTRA',
      inputSchema: toToolInputSchema(z.object({ extra, item: line.shape.item.optional() })),
    },
    {
      type: 'CHANGE_SIZE',
      inputSchema: toToolInputSchema(z.object({ size: line.shape.size.unwrap() })),
    },
    {
      type: 'CHANGE_QUANTITY',
      inputSchema: toToolInputSchema(z.object({ quantity: z.int().min(1).max(10) })),
    },
    { type: 'CONFIRM' },
  ],
}

export const inCafe = (text: string, activeFlow?: ActiveFlow): MatchInput => ({
  text,
  messages: [],
  tools: cafeTools,
  ...(activeFlow && { activeFlow }),
})
