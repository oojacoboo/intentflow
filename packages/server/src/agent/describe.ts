import { toolName, toToolInputSchema, type FlowSnapshot } from '@intentflow/core'
import type { OpenFlows } from '../engine.ts'
import { withoutDefaults } from '../matching/tool-schema.ts'
import type { FlowRegistry } from '../registry.ts'
import { MAXIMUM_SCREEN, shorten } from '../shorten.ts'
import type { FlowDescription, FlowEventDescription } from './types.ts'

/** How many Flows of a kind a model reads about */
const maximumOpen = 8
const maximumFinished = 3
/** How many of them come with their data */
const maximumWithData = 3

/** `events`: without what it shows. `brief`: without what it takes either, for one the model knows already */
export type Detail = 'full' | 'events' | 'brief'

export interface DescribeOptions {
  registry: FlowRegistry
  /** Whether the model may read props, context and output */
  includeData: boolean
  /** Whether the agent would be refused an event, with the Flows as they are now */
  isOnlyForUser: (open: OpenFlows, snapshot: FlowSnapshot, eventType: string) => Promise<boolean>
}

/** Puts Flow instances into the form a model reads: small, and without what only a client needs */
export function createDescriber({ registry, includeData, isOnlyForUser }: DescribeOptions) {
  async function describe(
    open: OpenFlows,
    snapshot: FlowSnapshot,
    status: FlowDescription['status'],
    detail: Detail = 'full',
  ): Promise<FlowDescription> {
    const { instanceId, title, intentId, state, output, followUp } = snapshot
    return {
      instanceId,
      title,
      tool: toolName(intentId),
      status,
      state,
      ...(detail !== 'brief' &&
        snapshot.events.length > 0 && {
          events: await eventsOf(open, snapshot),
        }),
      ...(includeData && detail === 'full' && status !== 'closed' && { data: dataOf(snapshot) }),
      ...(includeData && output !== undefined && { output: limited(output) }),
      ...(followUp &&
        status === 'finished' && {
          followUp: {
            tool: toolName(followUp.intentId),
            ...(followUp.label !== undefined && { label: followUp.label }),
            ...(includeData && followUp.entities && { input: followUp.entities }),
          },
        }),
    }
  }

  function eventsOf(open: OpenFlows, snapshot: FlowSnapshot): Promise<FlowEventDescription[]> {
    const schemas = registry.getFlow(snapshot.intentId)?.events ?? {}
    return Promise.all(
      snapshot.events.map(async (type) => {
        const schema = schemas[type]
        return {
          type,
          ...(schema && { payload: withoutDefaults(toToolInputSchema(schema)) }),
          ...((await isOnlyForUser(open, snapshot, type)) && { onlyUser: true as const }),
        }
      }),
    )
  }

  return {
    describe,

    /** The user's Flows, the ones they can act on first. By default, the first few have their data */
    describeAll(
      open: OpenFlows,
      detailOf?: (snapshot: FlowSnapshot) => Detail,
    ): Promise<FlowDescription[]> {
      const { active, waiting, finished } = open
      const listed = [
        ...active.slice(0, maximumOpen).map((snapshot) => ({ snapshot, status: 'open' as const })),
        ...waiting
          .slice(0, maximumOpen)
          .map((snapshot) => ({ snapshot, status: 'waiting' as const })),
        ...finished
          .slice(0, maximumFinished)
          .map((snapshot) => ({ snapshot, status: 'finished' as const })),
      ]
      return Promise.all(
        listed.map(({ snapshot, status }, position) =>
          describe(
            open,
            snapshot,
            status,
            detailOf?.(snapshot) ?? (position < maximumWithData ? 'full' : 'events'),
          ),
        ),
      )
    },
  }
}

function dataOf({ props, context }: FlowSnapshot): FlowDescription['data'] {
  return limited({ props, context }) as FlowDescription['data']
}

/** The value itself, or the start of its JSON when that is too long */
function limited(value: unknown): unknown {
  const json = JSON.stringify(value)
  return json.length > MAXIMUM_SCREEN ? shorten(json, MAXIMUM_SCREEN) : value
}
