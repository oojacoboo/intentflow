import { defineFlow, type EventUnion, type FlowStateMeta } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import {
  CATEGORIES,
  DRINK_SIZES,
  EXTRA_IDS,
  findMenuItem,
  isDrink,
  ITEM_IDS,
  menuItemSchema,
  SIZES,
  type Category,
  type ExtraId,
} from '../../../shop/menu.ts'
import {
  draftLine,
  itemChoiceSchema,
  MAXIMUM_QUANTITY,
  refuseExtras,
  requestedExtrasSchema,
  requestedItem,
  requestFor,
  roomFor,
  type ItemChoice,
} from '../../../shop/order.ts'

const props = z.object({
  items: z.array(menuItemSchema).min(1),
  category: z.enum(CATEGORIES),
  /** Whether another Flow opened the menu and waits for an item */
  isForOrder: z.boolean(),
  /** What the order that opened the menu has already, as the limit counts it too */
  ordered: z.array(itemChoiceSchema),
})

const quantity = z.int().min(1).max(MAXIMUM_QUANTITY)

const events = {
  SELECT_CATEGORY: z
    .object({ category: z.enum(CATEGORIES) })
    .describe('Shows this part of the menu, and leaves the item that is shown'),
  SELECT_ITEM: z
    .object({
      itemId: z.enum(ITEM_IDS),
      size: z
        .enum(DRINK_SIZES)
        .optional()
        .describe('Size of a drink, medium without it; pastries have one size'),
      quantity: quantity.optional().describe('How many, 1 without it'),
      extras: requestedExtrasSchema,
    })
    .superRefine(refuseExtras('extras', ({ itemId, extras }) => ({ itemId, extras })))
    .describe('Shows one item with its size, extras, quantity and price. CONFIRM takes it'),
  CHANGE_SIZE: z.object({ size: z.enum(SIZES) }).describe('Sets the size of the item shown'),
  CHANGE_QUANTITY: z
    .object({ quantity })
    .describe(
      `Sets how many of the item shown. An order holds at most ${MAXIMUM_QUANTITY} of an item in one size with the same extras, with those it has already`,
    ),
  ADD_EXTRA: z
    .object({ extra: z.enum(EXTRA_IDS) })
    .describe('Puts an extra into the drink shown. Nothing changes if it is in already'),
  REMOVE_EXTRA: z
    .object({ extra: z.enum(EXTRA_IDS) })
    .describe('Takes an extra out of the drink shown'),
  BACK_TO_MENU: z.object({}).describe('Goes from the item back to the list, and takes nothing'),
  CONFIRM: z
    .object({})
    .describe(
      'Takes the item as it is shown and closes the menu. An order that opened the menu gets it as a line, or counts up the line it has of that item, size and extras; without one, the menu ends with an offer to order it',
    ),
}

interface Context {
  category: Category
  /** The item shown by itself, as the customer would have it */
  choice: ItemChoice | null
  ordered: ItemChoice[]
}

/** The choice with no more than the order has room for. One stays, to be shown */
function withinLimit(ordered: ItemChoice[], choice: ItemChoice): ItemChoice {
  return { ...choice, quantity: Math.max(1, Math.min(choice.quantity, roomFor(ordered, choice))) }
}

/** The drink shown with other extras, in the order of the menu */
const withExtras = (
  { choice, ordered }: Context,
  change: (extras: ExtraId[]) => ExtraId[],
): ItemChoice | null =>
  choice &&
  withinLimit(
    ordered,
    requestedItem(draftLine(choice.itemId, choice.size, choice.quantity, change(choice.extras))),
  )

const showsDrink = ({ choice }: Context) => choice !== null && isDrink(choice.itemId)

/** Shows the menu, then one item of it, and ends with that item as it was chosen */
export const browseMenuFlow = defineFlow({
  intentId: 'menu.browse',
  meta: {
    title: 'Menu',
    description: 'Show the drinks and pastries with their sizes and prices',
    category: 'menu',
  },
  entities: z.object({
    category: z
      .enum(CATEGORIES)
      .optional()
      .meta({ title: 'Part of the menu', description: 'Part of the menu to open first' }),
  }),
  schema: props,
  events,
  machine: setup({
    types: {} as {
      input: z.infer<typeof props>
      context: Context
      events: EventUnion<typeof events>
      output: ItemChoice | null
      meta: FlowStateMeta<Context>
    },
  }).createMachine({
    context: ({ input }) => ({
      category: input.category,
      choice: null,
      ordered: input.ordered,
    }),
    output: ({ context }) => context.choice,
    initial: 'browsing',
    // Whoever writes or lets a model act can name another item or part without going back first
    on: {
      SELECT_CATEGORY: {
        target: '.browsing',
        actions: assign({ category: ({ event }) => event.category, choice: null }),
      },
      SELECT_ITEM: {
        target: '.configuring',
        actions: assign(({ context, event }) => {
          const { itemId, size, quantity: chosen, extras } = event
          const choice = requestedItem(draftLine(itemId, size, chosen, extras))
          return {
            category: findMenuItem(itemId).category,
            choice: withinLimit(context.ordered, choice),
          }
        }),
      },
    },
    states: {
      browsing: {},
      configuring: {
        on: {
          CHANGE_SIZE: {
            guard: ({ context: { choice }, event }) =>
              choice !== null &&
              findMenuItem(choice.itemId).sizes.some(({ size }) => size === event.size),
            actions: assign({
              choice: ({ context: { choice, ordered }, event }) =>
                choice && withinLimit(ordered, { ...choice, size: event.size }),
            }),
          },
          CHANGE_QUANTITY: {
            actions: assign({
              choice: ({ context: { choice, ordered }, event }) =>
                choice && withinLimit(ordered, { ...choice, quantity: event.quantity }),
            }),
          },
          ADD_EXTRA: {
            guard: ({ context }) => showsDrink(context),
            actions: assign({
              choice: ({ context, event }) =>
                withExtras(context, (extras) => [...extras, event.extra]),
            }),
          },
          REMOVE_EXTRA: {
            guard: ({ context }) => showsDrink(context),
            actions: assign({
              choice: ({ context, event }) =>
                withExtras(context, (extras) => extras.filter((extra) => extra !== event.extra)),
            }),
          },
          BACK_TO_MENU: { target: 'browsing', actions: assign({ choice: null }) },
          CONFIRM: {
            target: 'selected',
            guard: ({ context: { choice, ordered } }) =>
              choice !== null && roomFor(ordered, choice) > 0,
          },
        },
      },
      selected: {
        type: 'final',
        meta: {
          followUp: {
            intentId: 'order.place',
            label: 'Order This',
            entities: ({ context: { choice } }) => ({ lines: choice ? [requestFor(choice)] : [] }),
          },
        },
      },
    },
  }),
})

export type BrowseMenuFlow = typeof browseMenuFlow
