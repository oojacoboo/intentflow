import { defineHydrator, defineIntent, type FlowRegistration } from '@intentflow/server'
import * as z from 'zod'
import { MENU } from '../../../shop/menu.ts'
import { itemChoiceSchema } from '../../../shop/order.ts'
import { browseMenuFlow } from './definition.ts'

/** What the menu reads of an order that opens it */
const openedByOrder = z.object({ lines: z.array(itemChoiceSchema) })

export const browseMenu: FlowRegistration = {
  flow: browseMenuFlow,
  intent: defineIntent({
    flow: browseMenuFlow,
    examples: [
      'Show me the menu',
      'What do you have?',
      'What kinds of tea do you serve?',
      'Which pastries are there?',
      'How much is a coffee?',
      'What can I drink here?',
    ],
    keywords: [
      'menu',
      'coffee',
      'recommend',
      'prices',
      'pastries',
      'tea',
      'options',
      'choices',
      'browse',
      'serve',
    ],
    disambiguateFrom: ['order.place'],
    capabilities: ['Gives amounts in cents: 525 is $5.25'],
    limitations: ['Does not order anything'],
  }),
  hydrator: defineHydrator({
    flow: browseMenuFlow,
    hydrate: ({ entities, parent }) => ({
      items: [...MENU],
      category: entities.category ?? 'coffee',
      isForOrder: parent !== undefined,
      ordered: openedByOrder.safeParse(parent?.context).data?.lines ?? [],
    }),
    // Shown again, the menu moves to the end of the conversation
    instanceKey: () => 'menu',
  }),
}
