import { defineFlow, type EventUnion, type FlowStateMeta } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import {
  EXTRA_IDS,
  isDrink,
  ITEM_IDS,
  SIZES,
  type ExtraId,
  type ItemId,
} from '../../../shop/menu.ts'
import { paymentMethodSchema } from '../../../shop/customer.ts'
import {
  addLine,
  addToOrder,
  atLimitNotice,
  draftLineSchema,
  itemChoiceSchema,
  MAXIMUM_QUANTITY,
  orderSchema,
  pricedExtras,
  refuseExtras,
  requestedLineSchema,
  type DraftLine,
} from '../../../shop/order.ts'

const props = z.object({
  /** What the order starts with; `context.lines` holds what has become of it */
  lines: z.array(draftLineSchema),
  /** What the customer should know about the lines */
  notice: z.string().nullable(),
  paymentMethods: z.array(paymentMethodSchema).min(1),
  /** The one that is chosen when the order opens; the first without it */
  paymentMethodId: z.string().optional(),
  pickupPlace: z.string(),
  /** The order as the shop has it, once it has been placed */
  order: orderSchema.optional(),
})

const requestedLines = z
  .array(requestedLineSchema)
  .meta({ title: 'Items', description: 'Every item that was asked for' })

/** The line that an event is about: the last one of the item, or the last one of all without it */
const lineReference = {
  item: z.enum(ITEM_IDS).optional().describe('Item of the line; the last line without it'),
  index: z.int().min(0).optional().describe('Position of the line in the order, from 0'),
}

/** The drink that an event is about, and what goes into it or out of it */
const extraReference = {
  extra: z.enum(EXTRA_IDS).meta({ title: 'Extra' }),
  item: z.enum(ITEM_IDS).optional().describe('Drink of the line; the last drink without it'),
  index: lineReference.index,
}

const events = {
  CHANGE_SIZE: z.object({ size: z.enum(SIZES), ...lineReference }),
  CHANGE_QUANTITY: z.object({ quantity: z.int().min(1).max(MAXIMUM_QUANTITY), ...lineReference }),
  REMOVE_ITEM: z.object({ ...lineReference, item: z.enum(ITEM_IDS) }),
  /** Adds items by name; ADD_ITEM opens the menu to pick one */
  ADD_TO_ORDER: z.object({ lines: requestedLines.min(1) }),
  ADD_EXTRA: z
    .object(extraReference)
    .superRefine(refuseExtras('extra', ({ item, extra }) => ({ itemId: item, extras: [extra] })))
    .describe(
      'Puts an extra into a drink of the order, and into every cup of that line. Nothing changes if it is in already',
    ),
  REMOVE_EXTRA: z.object(extraReference).describe('Takes an extra out of a drink of the order'),
  SELECT_PAYMENT: z.object({ id: z.string() }),
  ADD_ITEM: null,
  CONFIRM: z.object({}).meta({ title: 'Place this order' }),
  RETRY: null,
}

/** What the shop answers once it has taken the order */
const receiptSchema = z.object({
  orderId: z.string(),
  customerFirstName: z.string(),
  /** What the shop makes, and what it costs in cents */
  lines: orderSchema.shape.lines,
  total: z.int(),
  /** The label of what was charged */
  paidWith: z.string(),
  readyAt: z.iso.datetime(),
  /** Why this is not the order that was sent */
  notice: z.string().optional(),
})

const internalEvents = {
  'done.selected': z.object({ output: itemChoiceSchema }),
  'done.dismissed': null,
  ITEM_ADDED: z.object({ line: draftLineSchema }),
  SUCCESS: receiptSchema,
  /** With what was charged in vain, when a payment is what failed */
  FAILURE: z.object({ message: z.string(), paymentMethodId: z.string().optional() }),
  /** The order with the prices of now, which the customer has to see first */
  REPRICED: z.object({ lines: z.array(draftLineSchema), message: z.string() }),
}

interface Context {
  lines: DraftLine[]
  notice: string | null
  paymentMethodIds: string[]
  paymentMethodId: string | null
  /** Why the shop did not take the order */
  failure: string | null
  /** What was declined then */
  failedPaymentMethodId: string | null
  /** Set once the shop has taken the order */
  receipt: z.infer<typeof receiptSchema> | null
}

export const unknownPaymentNotice = 'We could not find that way to pay, so we chose your first one.'

/** Puts an order together, pays for it and hands it to the shop */
export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: {
    title: 'Place Order',
    description: 'Order drinks and pastries for pickup, and pay for them',
    category: 'orders',
  },
  entities: z.object({
    lines: requestedLines.optional(),
    paymentMethod: z.string().optional().meta({
      title: 'How to Pay',
      description:
        'How to pay: one of the customer\'s saved payment methods, in their own words for it, such as "gift card" or "Visa", or by its id as an open order shows it. When they have none like it, the order says so. Leave it out unless they named one',
    }),
  }),
  schema: props,
  events,
  internalEvents,
  permissions: { auth: 'authenticated' },
  about: { record: 'order', id: ({ context }) => context.receipt?.orderId },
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
      paymentMethodId: input.paymentMethodId ?? input.paymentMethods[0]?.id ?? null,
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
            actions: assign(({ context, event }) =>
              withLines(context, changeLine(context.lines, event, { size: event.size })),
            ),
          },
          CHANGE_QUANTITY: {
            guard: ({ context, event }) => lineOf(context.lines, event) !== undefined,
            actions: assign(({ context, event }) =>
              withLines(context, changeLine(context.lines, event, { quantity: event.quantity })),
            ),
          },
          REMOVE_ITEM: {
            guard: ({ context, event }) => lineOf(context.lines, event) !== undefined,
            actions: assign(({ context, event }) => {
              const removed = lineOf(context.lines, event)
              return withLines(
                context,
                context.lines.filter((other) => other !== removed),
              )
            }),
          },
          ADD_TO_ORDER: {
            actions: assign(({ context, event }) => {
              const { lines, notice } = addToOrder(context.lines, event.lines)
              return withLines(context, lines, notice)
            }),
          },
          ADD_EXTRA: {
            guard: ({ context, event }) => drinkOf(context.lines, event) !== undefined,
            actions: assign(({ context, event }) => {
              const drink = drinkOf(context.lines, event)
              const extras = [...extrasOf(drink), event.extra]
              return withLines(context, withExtras(context.lines, drink, extras))
            }),
          },
          REMOVE_EXTRA: {
            guard: ({ context, event }) => drinkOf(context.lines, event) !== undefined,
            actions: assign(({ context, event }) => {
              const drink = drinkOf(context.lines, event)
              const extras = extrasOf(drink).filter((extra) => extra !== event.extra)
              return withLines(context, withExtras(context.lines, drink, extras))
            }),
          },
          SELECT_PAYMENT: {
            guard: 'isOffered',
            actions: assign({
              notice: ({ context }) => stillToKnow(context.notice, atLimitNotice),
              paymentMethodId: ({ event }) => event.id,
            }),
          },
          ADD_ITEM: 'choosingItem',
          ITEM_ADDED: {
            actions: assign(({ context, event }) => {
              const { lines, notice } = addLine(context.lines, event.line)
              return withLines(context, lines, notice)
            }),
          },
          CONFIRM: {
            target: 'processing',
            guard: ({ context }) => context.lines.length > 0 && context.paymentMethodId !== null,
          },
        },
      },
      choosingItem: {
        meta: { child: { intentId: 'menu.browse', displayMode: 'sheet' } },
        // The handler looks the item up and adds it with ITEM_ADDED
        on: { 'done.selected': 'reviewing', 'done.dismissed': 'reviewing' },
      },
      processing: {
        tags: 'busy',
        on: {
          SUCCESS: {
            target: 'confirmed',
            actions: assign({
              // The receipt does not show it, but whoever placed the order in words has not read it yet
              notice: ({ context }) =>
                stillToKnow(context.notice, atLimitNotice, unknownPaymentNotice),
              receipt: ({ event: { type: _type, ...receipt } }) => receipt,
            }),
          },
          REPRICED: {
            target: 'reviewing',
            actions: assign({
              lines: ({ event }) => event.lines,
              notice: ({ event }) => event.message,
              failure: null,
              failedPaymentMethodId: null,
            }),
          },
          FAILURE: {
            target: 'failed',
            actions: assign({
              failure: ({ event }) => event.message,
              failedPaymentMethodId: ({ event }) => event.paymentMethodId ?? null,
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

/** Those of the notices that something which has just changed did not settle */
const stillToKnow = (notice: string | null, ...unsettled: string[]): string | null =>
  unsettled.filter((each) => notice?.includes(each)).join(' ') || null

/** The order with other lines, and with what the customer should still know about it */
function withLines(
  { notice }: Pick<Context, 'notice'>,
  lines: DraftLine[],
  added: string | null = null,
): Pick<Context, 'lines' | 'notice'> {
  const isAtLimit = lines.some(({ quantity }) => quantity === MAXIMUM_QUANTITY)
  return {
    lines,
    notice: stillToKnow(
      [notice, added].filter(Boolean).join(' '),
      ...(isAtLimit ? [atLimitNotice] : []),
      unknownPaymentNotice,
    ),
  }
}

interface LineReference {
  item?: ItemId
  index?: number
}

function lineOf(
  lines: DraftLine[],
  { item, index }: LineReference,
  isMeant = ({ itemId }: DraftLine) => item === undefined || itemId === item,
): DraftLine | undefined {
  if (index === undefined) return lines.findLast(isMeant)
  const line = lines[index]
  return line && isMeant(line) ? line : undefined
}

/** The line that an extra can go into. An index that names a pastry means none */
const drinkOf = (lines: DraftLine[], reference: LineReference): DraftLine | undefined =>
  lineOf(
    lines,
    reference,
    ({ itemId }) => isDrink(itemId) && (reference.item === undefined || itemId === reference.item),
  )

const extrasOf = (line: DraftLine | undefined): ExtraId[] => line?.extras.map(({ id }) => id) ?? []

const withExtras = (
  lines: DraftLine[],
  drink: DraftLine | undefined,
  extras: ExtraId[],
): DraftLine[] =>
  lines.map((line) =>
    line === drink ? { ...line, extras: pricedExtras(line.itemId, extras) } : line,
  )

function changeLine(
  lines: DraftLine[],
  reference: LineReference,
  changes: Partial<DraftLine>,
): DraftLine[] {
  const changed = lineOf(lines, reference)
  return lines.map((line) => (line === changed ? { ...line, ...changes } : line))
}
