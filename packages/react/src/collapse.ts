import type { FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import type { ChatMessage } from '@intentflow/core/runtime'

/** An inline Flow of the conversation, whether or not this client holds it */
export type FeedEntry = Pick<FlowSnapshot, 'instanceId' | 'intentId' | 'about'>

/** What decides whether one Flow is collapsed */
interface FlowCollapse {
  /** The newer Flows that its `collapseOn` names */
  collapsedBy: readonly string[]
  /** Stays true for a moment when the last of them goes, until nothing is running */
  isCollapsedBySetting: boolean
  /** Whether the user collapsed it, or they or an error opened it; the setting decides when it is not set */
  isCollapsedByHand: boolean | undefined
  error: FlowErrorPayload | undefined
  /** Of its entry in the feed. It gets a new one when it moves to the end */
  messageId: string | undefined
}

export interface CollapseState {
  /** The Flows that can collapse, by instanceId */
  flows: ReadonlyMap<string, FlowCollapse>
  collapsed: ReadonlySet<string>
  /** Those that have collapsed at least once */
  withStrip: ReadonlySet<string>
  /** Every Flow that this client has held, gone ones included */
  held: ReadonlySet<string>
  /** What the user chose before this state began, for Flows that are not there yet */
  initial: Readonly<Record<string, boolean>>
}

export interface CollapseInput {
  /** The Flows of the whole conversation, oldest first, where the client holds only some of them */
  feed?: readonly FeedEntry[]
  /** The client's own, in the order of the feed */
  flows: readonly FlowSnapshot[]
  messages: readonly ChatMessage[]
  errors: Readonly<Record<string, FlowErrorPayload>>
  isRunning: boolean
}

export const createCollapseState = (initial: CollapseState['initial'] = {}): CollapseState => ({
  flows: new Map(),
  collapsed: new Set(),
  withStrip: new Set(),
  held: new Set(),
  initial,
})

/** Returns `previous` when nothing has changed, and its sets when their members are the same */
export function nextCollapse(
  previous: CollapseState,
  { feed = [], flows, messages, errors, isRunning }: CollapseInput,
): CollapseState {
  const held = sameOr(
    previous.held,
    new Set([...previous.held, ...flows.map(({ instanceId }) => instanceId)]),
  )
  const own = flows.filter(
    ({ displayMode, parentInstanceId }) =>
      displayMode === 'inline' && parentInstanceId === undefined,
  )
  const ownById = new Map(own.map((flow) => [flow.instanceId, flow]))
  const listedIds = new Set(feed.map(({ instanceId }) => instanceId))
  const entries: readonly FeedEntry[] = [
    // An older list still names what this client has removed since, and what a Flow was about before
    ...feed
      .filter(({ instanceId }) => ownById.has(instanceId) || !held.has(instanceId))
      .map((entry) => ownById.get(entry.instanceId) ?? entry),
    ...own.filter(({ instanceId }) => !listedIds.has(instanceId)),
  ]

  const messageIds = new Map(
    messages.flatMap((message) =>
      message.role === 'flow' ? [[message.instanceId, message.id] as const] : [],
    ),
  )
  const chosenBefore = ({ instanceId }: FlowSnapshot): boolean | undefined =>
    !previous.held.has(instanceId) && Object.hasOwn(previous.initial, instanceId)
      ? previous.initial[instanceId]
      : undefined

  const nextFlows = new Map(
    own.map((flow) => {
      const { instanceId } = flow
      const position = entries.findIndex((entry) => entry.instanceId === instanceId)
      const collapsedBy = idsThatCollapse(flow, entries.slice(position + 1))
      const next = nextFlowCollapse(previous.flows.get(instanceId), {
        collapsedBy,
        error: errors[instanceId],
        messageId: messageIds.get(instanceId),
        isRunning,
        chosenBefore: chosenBefore(flow),
      })
      return [instanceId, next]
    }),
  )
  const collapsed = new Set(
    [...nextFlows].filter(([, flow]) => isCollapsed(flow)).map(([instanceId]) => instanceId),
  )
  // Whoever chose before had a strip to press
  const chosen = new Set(
    own.filter((flow) => chosenBefore(flow) !== undefined).map(({ instanceId }) => instanceId),
  )
  const withStrip = new Set(
    [...nextFlows.keys()].filter((instanceId) =>
      [collapsed, chosen, previous.withStrip].some((ids) => ids.has(instanceId)),
    ),
  )

  const hasSameFlows =
    nextFlows.size === previous.flows.size &&
    [...nextFlows].every(([instanceId, flow]) => previous.flows.get(instanceId) === flow)
  if (hasSameFlows && held === previous.held && isSame(collapsed, previous.collapsed)) {
    return previous
  }
  return {
    flows: nextFlows,
    collapsed: sameOr(previous.collapsed, collapsed),
    withStrip: sameOr(previous.withStrip, withStrip),
    held,
    initial: previous.initial,
  }
}

/** What the user's press on a Flow's strip changes. Returns `previous` for a Flow that cannot collapse */
export function toggleCollapse(previous: CollapseState, instanceId: string): CollapseState {
  const flow = previous.flows.get(instanceId)
  if (!flow) return previous
  const isCollapsedByHand = !isCollapsed(flow)
  const flows = new Map(previous.flows).set(instanceId, { ...flow, isCollapsedByHand })
  const collapsed = new Set(previous.collapsed)
  if (isCollapsedByHand) collapsed.add(instanceId)
  else collapsed.delete(instanceId)
  return { ...previous, flows, collapsed }
}

/** The Flows whose choice by hand a rule has ended or turned round from one state to a later one */
export function endedChoices(previous: CollapseState, next: CollapseState): string[] {
  return [...next.flows]
    .filter(([instanceId, { isCollapsedByHand }]) => {
      const before = previous.held.has(instanceId)
        ? previous.flows.get(instanceId)?.isCollapsedByHand
        : previous.initial[instanceId]
      return before !== undefined && before !== isCollapsedByHand
    })
    .map(([instanceId]) => instanceId)
}

const isCollapsed = ({ isCollapsedByHand, isCollapsedBySetting }: FlowCollapse) =>
  isCollapsedByHand ?? isCollapsedBySetting

function idsThatCollapse(
  { intentId, about, collapseOn = 'same-flow' }: FlowSnapshot,
  newer: readonly FeedEntry[],
): string[] {
  if (collapseOn === 'never') return []
  return newer
    .filter(
      (entry) =>
        collapseOn === 'any-flow' ||
        entry.intentId === intentId ||
        isSameRecord(entry.about, about),
    )
    .map(({ instanceId }) => instanceId)
}

const isSameRecord = (first: FeedEntry['about'], second: FeedEntry['about']): boolean =>
  first !== undefined && first.record === second?.record && first.id === second.id

function nextFlowCollapse(
  previous: FlowCollapse | undefined,
  {
    collapsedBy,
    error,
    messageId,
    isRunning,
    chosenBefore,
  }: Pick<FlowCollapse, 'collapsedBy' | 'error' | 'messageId'> &
    Pick<CollapseInput, 'isRunning'> & { chosenBefore: boolean | undefined },
): FlowCollapse {
  let isCollapsedByHand = previous ? previous.isCollapsedByHand : chosenBefore
  if (error && error !== previous?.error) {
    isCollapsedByHand = false
  } else if (!error && previous) {
    const hasMoved = messageId !== previous.messageId
    const hasNewer = collapsedBy.some((id) => !previous.collapsedBy.includes(id))
    if (hasMoved || hasNewer) isCollapsedByHand = undefined
  }
  // A Flow that is replaced goes before its successor comes, and nothing may open in between
  const isCollapsedBySetting =
    collapsedBy.length > 0 || (isRunning && previous?.isCollapsedBySetting === true)

  const isUnchanged =
    previous !== undefined &&
    previous.isCollapsedByHand === isCollapsedByHand &&
    previous.isCollapsedBySetting === isCollapsedBySetting &&
    previous.error === error &&
    previous.messageId === messageId &&
    previous.collapsedBy.length === collapsedBy.length &&
    previous.collapsedBy.every((id, index) => id === collapsedBy[index])
  return isUnchanged
    ? previous
    : { collapsedBy, isCollapsedBySetting, isCollapsedByHand, error, messageId }
}

const isSame = (first: ReadonlySet<string>, second: ReadonlySet<string>) =>
  first.size === second.size && [...first].every((id) => second.has(id))

const sameOr = (previous: ReadonlySet<string>, next: ReadonlySet<string>) =>
  isSame(previous, next) ? previous : next
