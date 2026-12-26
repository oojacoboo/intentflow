import { createMachine } from 'xstate'
import * as z from 'zod'
import { defineFlow } from '../../index.ts'
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
} from '../../runtime.ts'

export type States = NonNullable<Parameters<typeof createMachine>[0]['states']>

/**
 * A Flow whose machine is all that counts
 *
 * `onChildEnd` is its handler for each way in which a child of it ends, and `onNote` the one for NOTE.
 */
export function machineFlow(
  intentId: string,
  states: States,
  {
    onChildEnd,
    onNote,
    hydrate,
    displayMode,
    entities,
    version,
  }: {
    onChildEnd?: () => void
    onNote?: () => unknown
    hydrate?: () => unknown
    displayMode?: 'modal'
    entities?: z.ZodObject
    version?: string | undefined
  } = {},
): FlowRegistration {
  const flow = defineFlow({
    intentId,
    version,
    meta: { title: intentId, description: intentId, displayMode },
    entities,
    schema: z.object({}),
    events: Object.fromEntries(
      ['PICK', 'NOTE'].flatMap((type) =>
        JSON.stringify(states).includes(`"${type}"`) ? [[type, null]] : [],
      ),
    ),
    machine: createMachine({ initial: Object.keys(states)[0]!, states }) as never,
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: [intentId] }),
    ...(hydrate && {
      hydrator: defineHydrator({
        flow,
        hydrate: async () => {
          await hydrate()
          return {}
        },
      }),
    }),
    ...((onChildEnd ?? onNote) && {
      handlers: defineEventHandlers({
        flow,
        handlers: {
          ...(onChildEnd && { 'done.*': onChildEnd }),
          ...(onNote && { NOTE: onNote }),
        } as never,
      }),
    }),
  } as FlowRegistration
}

/** A hydrator that finds nothing */
export const findsNothing = () => {
  throw new Error('nothing there')
}

/** A state that waits for a child, and then goes on */
export const waitsFor = (
  intentId: string,
  next: string,
  others: NonNullable<States[string]['on']> = {},
): States[string] => ({
  meta: { child: { intentId } },
  on: { 'done.*': next, ...others },
})

/**
 * A Flow whose child is one that the user has to look at before words may close it
 *
 * The child picks a seat in an overlay, or inline, and `release` runs when it ends in any way.
 */
export function seatRegistrations(
  release: () => void,
  { displayMode, onNote }: { displayMode?: 'modal'; onNote?: () => unknown } = {},
): FlowRegistration[] {
  const asking = waitsFor('seat.pick', 'idle', { NOTE: { actions: () => {} } })
  return [
    machineFlow('seat.hold', { asking, idle: {} }, { onChildEnd: release, onNote }),
    machineFlow('seat.pick', picking, { displayMode }),
  ]
}

/** A state that ends with PICK */
export const picking: States = { picking: { on: { PICK: 'picked' } }, picked: { type: 'final' } }
