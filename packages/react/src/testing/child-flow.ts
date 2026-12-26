import { defineFlow, type FlowDefinition } from '@intentflow/core'
import { assign, setup, type AnyStateMachine, type AnyStateNode } from 'xstate'
import * as z from 'zod'

/** Stands in for a child Flow whose definition a test does not give */
export interface ChildStandIn {
  flow: FlowDefinition
  /** Its END event leads to this state from now on, with the output it is sent */
  endIn: (finalState: string) => void
}

/** One for each intent that a state of the machine opens as a child, by intentId */
export function createChildStandIns({
  intentId: ownIntentId,
  machine,
}: FlowDefinition): Map<string, ChildStandIn> {
  const intentIds = new Set(childIntentsOf(machine.root))
  intentIds.delete(ownIntentId)
  return new Map([...intentIds].map((intentId) => [intentId, createStandIn(intentId)]))
}

function childIntentsOf(node: AnyStateNode): string[] {
  const { child } = (node.meta ?? {}) as { child?: { intentId: string } }
  return [...(child ? [child.intentId] : []), ...Object.values(node.states).flatMap(childIntentsOf)]
}

function createStandIn(intentId: string): ChildStandIn {
  let machine = createMachineThatEndsIn('done')
  const defined = defineFlow({
    intentId,
    meta: { title: intentId, description: `Stands in for ${intentId}` },
    schema: z.object({}),
    events: { END: z.object({ output: z.unknown().optional() }) },
    machine,
  }) as FlowDefinition
  // The parent decides what it hands over, and nobody here can check it
  const flow: FlowDefinition = {
    ...defined,
    entities: z.looseObject({}),
    get machine() {
      return machine
    },
  }
  return {
    flow,
    endIn(finalState) {
      machine = createMachineThatEndsIn(finalState)
    },
  }
}

const createMachineThatEndsIn = (finalState: string): AnyStateMachine =>
  setup({
    types: {} as {
      context: { output?: unknown }
      events: { type: 'END'; output?: unknown }
      output: unknown
    },
  }).createMachine({
    context: {},
    output: ({ context }: { context: { output?: unknown } }) => context.output,
    initial: 'stand-in',
    states: {
      'stand-in': {
        on: {
          END: { target: finalState, actions: assign({ output: ({ event }) => event.output }) },
        },
      },
      [finalState]: { type: 'final' },
    },
  })
