import type { FlowDefinition, FlowSnapshot } from '@intentflow/core'
import type { FlowClientState } from '@intentflow/core/runtime'
import type { App } from '@modelcontextprotocol/ext-apps'
import { userTermsInShort } from '../advice.ts'
import { createDescriber, paragraphs, type DescriberOptions } from '../describe.ts'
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
  options: Pick<DescriberOptions, 'describeForModel' | 'isUsersOwn'> = {},
) {
  const { describeShown, describeError } = createDescriber(getFlow, {
    ...options,
    onError: (error) => console.error('describeForModel broke', error),
  })
  let flows = begin
  let errors: FlowClientState['errors'] = {}
  /** Those that the user closed since the model was told last */
  let closed: FlowSnapshot[] = []
  let told = describe()

  function describe(): string {
    return paragraphs([
      ...Object.values(errors).map(describeError),
      ...[...closed, ...flows].map(describeShown).flatMap(({ text, tellUser }) => [text, tellUser]),
    ])
  }

  const news = debounce(() => {
    const text = describe()
    closed = []
    if (text === '' || text === told) return
    told = text
    tellModel(app, `${text}\n\n${asTheUserSeesIt}`)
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

/** Takes back what the result said of a card that the page then could not draw */
export function reportNotShown(app: App): void {
  tellModel(
    app,
    `This card could not be shown, so the user sees nothing of its Flow. Tell them in words what they ask about it. ${userTermsInShort}`,
  )
}

function tellModel(app: App, text: string): void {
  if (!app.getHostCapabilities()?.updateModelContext) return
  app.updateModelContext({ content: [{ type: 'text', text }] }).catch((error: unknown) => {
    console.warn('The host did not take what the model is to know of the Flow', error)
  })
}

const asTheUserSeesIt = `This is how the card stands now, in place of what you read of it before. The user did this on the card and sees it there, so it is no news to them. It is here for what they write next: answer that, and leave the rest of this out. What is finished is done. If they want it changed, say that it is done, and do it once more only if they ask for another one. ${userTermsInShort}`
