import type { FlowDefinition, FlowSnapshot } from '@intentflow/core'
import type { FlowClientState } from '@intentflow/core/runtime'
import type { App } from '@modelcontextprotocol/ext-apps'
import { createDescriber, paragraphs } from '../describe.ts'
import { debounce } from './debounce.ts'

export type ModelContext = ReturnType<typeof createModelContext>

/**
 * Tells the model how the Flows of a view stand, where the host takes that
 *
 * The machines run in the view, so nobody else knows what the user did. A host hands it on with the user's next
 * message, or when the model asks, so the model can be behind.
 */
export function createModelContext(
  app: App,
  getFlow: (intentId: string) => FlowDefinition | undefined,
  begin: readonly FlowSnapshot[],
) {
  const { describeInstance, describeError } = createDescriber(getFlow)
  let flows = begin
  let errors: FlowClientState['errors'] = {}
  /** Those that the user closed since the model was told last */
  let closed: FlowSnapshot[] = []
  let told = describe()

  function describe(): string {
    return paragraphs([
      ...Object.values(errors).map(describeError),
      ...[...closed, ...flows].map((snapshot) => describeInstance(snapshot)),
    ])
  }

  const news = debounce(() => {
    const text = describe()
    closed = []
    if (text === '' || text === told) return
    told = text
    if (!app.getHostCapabilities()?.updateModelContext) return
    app.updateModelContext({ content: [{ type: 'text', text }] }).catch((error: unknown) => {
      console.warn('The host did not take the new state of the Flow', error)
    })
  })

  return {
    /** Takes note of how the Flows are now */
    note({ flows: next, errors: nextErrors }: Pick<FlowClientState, 'flows' | 'errors'>): void {
      const isGone = ({ instanceId }: FlowSnapshot) =>
        !next.some((flow) => flow.instanceId === instanceId)
      const gone = flows
        .filter((flow) => flow.parentInstanceId === undefined && isGone(flow))
        .map((flow): FlowSnapshot => ({ ...flow, status: 'dismissed' }))
      closed = [...closed, ...gone]
      flows = next
      errors = nextErrors
      news.request()
    },

    /** Says nothing more about Flows that a newer one has the place of */
    forget(instanceIds: readonly string[]): void {
      flows = flows.filter(({ instanceId }) => !instanceIds.includes(instanceId))
      errors = Object.fromEntries(
        Object.entries(errors).filter(([instanceId]) => !instanceIds.includes(instanceId)),
      )
    },

    /** Says at once what it would have said in a moment */
    end: () => news.flush(),
  }
}
