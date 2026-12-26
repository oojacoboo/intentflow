import { defineFlow, type EventUnion, type FlowStateMeta } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { ITEM_IDS, SIZES, type ItemId } from '../../../shop/menu.ts'
import {
  addLine,
  addToOrder,
  draftLineSchema,
  itemChoiceSchema,
  MAXIMUM_QUANTITY,
  requestedLineSchema,
  type DraftLine,
} from '../../../shop/order.ts'

const props = z.object({
  /** What the order starts with; `context.lines` holds what has become of it */
  lines: z.array(draftLineSchema),
  /** What the customer should know about the lines */
  notice: z.string().nullable(),
  paymentMethods: z
    .array(z.object({ id: z.string(), label: z.string(), note: z.string().optional() }))
    .min(1),
  pickupPlace: z.string(),
})

const request = {
  lines: z
    .array(requestedLineSchema)
    .meta({ title: 'Items', description: 'Every item that was asked for' }),
  /** Filled by the keyword matcher with the words it could not read, and by a model from the description */
  leftOut: z.string().meta({ 'x-unread': true }).optional().meta({
    title: 'Not on the menu',
    description: 'What was asked for and is not on the menu, in the words of the customer',
  }),
}

/** The line that an event is about: the last one of the item, or the last one of all without it */
const lineReference = {
  item: z.enum(ITEM_IDS).optional().describe('Item of the line; the last line without it'),
  index: z.int().min(0).optional().describe('Position of the line in the order, from 0'),
}

const events = {
  CHANGE_SIZE: z.object({ size: z.enum(SIZES), ...lineReference }),
  CHANGE_QUANTITY: z.object({ quantity: z.int().min(1).max(MAXIMUM_QUANTITY), ...lineReference }),
  REMOVE_ITEM: z.object({ ...lineReference, item: z.enum(ITEM_IDS) }),
  /** Adds items by name; ADD_ITEM opens the menu to pick one */
  ADD_TO_ORDER: z.object({ ...request, lines: request.lines.min(1) }),
  SELECT_PAYMENT: z.object({ id: z.string() }),
  ADD_ITEM: null,
  CONFIRM: null,
  RETRY: null,
}

/** What the shop answers once it has taken the order */
const receiptSchema = z.object({
  orderId: z.string(),
  customerFirstName: z.string(),
  total: z.int(),
  readyAt: z.iso.datetime(),
})

const internalEvents = {
  'done.selected': z.object({ output: itemChoiceSchema }),
  'done.dismissed': null,
  ITEM_ADDED: z.object({ line: draftLineSchema }),
  SUCCESS: receiptSchema,
  FAILURE: z.object({ message: z.string() }),
}

interface Context {
  lines: DraftLine[]
  notice: string | null
  paymentMethodIds: string[]
  paymentMethodId: string | null
  /** Why the last payment failed */
  failure: string | null
  /** What that payment was made with */
  failedPaymentMethodId: string | null
  /** Set once the shop has taken the order */
  receipt: z.infer<typeof receiptSchema> | null
}

/** Puts an order together, pays for it and hands it to the shop */
export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: {
    title: 'Place Order',
    description: 'Order drinks and pastries for pickup, and pay for them',
    category: 'orders',
  },
  entities: z.object({ ...request, lines: request.lines.optional() }),
  schema: props,
  events,
  internalEvents,
  permissions: { auth: 'authenticated' },
  machine: setup({
    types: {} as {
      input: z.infer<typeof props>
      context: Context
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
      output: { orderId: string | null }
      meta: FlowStateMeta<Context>
    },
    guards: {
      isOffered: ({ context, event }) =>
        event.type === 'SELECT_PAYMENT' && context.paymentMethodIds.includes(event.id),
    },
  }).createMachine({
    context: ({ input }) => ({
      lines: input.lines,
      notice: input.notice,
      paymentMethodIds: input.paymentMethods.map(({ id }) => id),
      paymentMethodId: input.paymentMethods[0]?.id ?? null,
      failure: null,
      failedPaymentMethodId: null,
      receipt: null,
    }),
    output: ({ context }) => ({ orderId: context.receipt?.orderId ?? null }),
    initial: 'reviewing',
    states: {
      reviewing: {
        on: {
          CHANGE_SIZE: {
            guard: ({ context, event }) =>
              lineOf(context.lines, event)?.sizes.some(({ size }) => size === event.size) ?? false,
            actions: assign({
              notice: null,
              lines: ({ context: { lines }, event }) =>
                changeLine(lines, event, { size: event.size }),
            }),
          },
          CHANGE_QUANTITY: {
            guard: ({ context, event }) => lineOf(context.lines, event) !== undefined,
            actions: assign({
              notice: null,
              lines: ({ context: { lines }, event }) =>
                changeLine(lines, event, { quantity: event.quantity }),
            }),
          },
          REMOVE_ITEM: {
            guard: ({ context, event }) => lineOf(context.lines, event) !== undefined,
            actions: assign({
              notice: null,
              lines: ({ context: { lines }, event }) => {
                const removed = lineOf(lines, event)
                return lines.filter((other) => other !== removed)
              },
            }),
          },
          ADD_TO_ORDER: {
            actions: assign(({ context, event }) =>
              addToOrder(context.lines, event.lines, event.leftOut),
            ),
          },
          SELECT_PAYMENT: {
            guard: 'isOffered',
            actions: assign({ paymentMethodId: ({ event }) => event.id }),
          },
          ADD_ITEM: 'choosingItem',
          ITEM_ADDED: {
            actions: assign(({ context, event }) => addLine(context.lines, event.line)),
          },
          CONFIRM: {
            target: 'processing',
            guard: ({ context }) => context.lines.length > 0 && context.paymentMethodId !== null,
          },
        },
      },
      choosingItem: {
        meta: { child: { intentId: 'menu.browse', displayMode: 'sheet' } },
        // The server looks the item up and adds it with ITEM_ADDED
        on: { 'done.selected': 'reviewing', 'done.dismissed': 'reviewing' },
      },
      processing: {
        tags: 'busy',
        on: {
          SUCCESS: {
            target: 'confirmed',
            actions: assign({
              receipt: ({ event: { type: _type, ...receipt } }) => receipt,
            }),
          },
          FAILURE: {
            target: 'failed',
            actions: assign({
              failure: ({ event }) => event.message,
              failedPaymentMethodId: ({ context }) => context.paymentMethodId,
            }),
          },
        },
      },
      failed: {
        on: {
          SELECT_PAYMENT: {
            guard: 'isOffered',
            actions: assign({ paymentMethodId: ({ event }) => event.id }),
          },
          RETRY: 'processing',
        },
      },
      confirmed: {
        type: 'final',
        meta: {
          followUp: {
            intentId: 'order.track',
            label: 'Track Order',
            entities: ({ context }) => ({ orderId: context.receipt?.orderId }),
          },
        },
      },
    },
  }),
})

export type PlaceOrderFlow = typeof placeOrderFlow

interface LineReference {
  item?: ItemId
  index?: number
}

function lineOf(lines: DraftLine[], { item, index }: LineReference): DraftLine | undefined {
  const isMeant = (line: DraftLine) => item === undefined || line.itemId === item
  if (index === undefined) return lines.findLast(isMeant)
  const line = lines[index]
  return line && isMeant(line) ? line : undefined
}

function changeLine(
  lines: DraftLine[],
  reference: LineReference,
  changes: Partial<DraftLine>,
): DraftLine[] {
  const changed = lineOf(lines, reference)
  return lines.map((line) => (line === changed ? { ...line, ...changes } : line))
}
