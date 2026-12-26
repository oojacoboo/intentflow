import type { FlowSnapshot, Session, UntypedEvent } from '@intentflow/core'
import { effectOfChildEnd, effectOfEvent, handlesChildEnd, startsChildAtOnce } from './effects.ts'
import type { FlowServer } from './flow-server.ts'
import type { FlowRegistry, RegisteredFlow } from './registry.ts'

export interface ConsequencesInput {
  /** The instance as it is before the event */
  snapshot: FlowSnapshot
  /** As `parseClientEvent` returned it. Leave it out to ask about closing the instance */
  event?: UntypedEvent
  /** Who asks: a Flow above that this session may not read counts as one that acts */
  session: Session
  threadId?: string
  /** Names Flows whose handlers change nothing, besides those declared `readOnly` */
  isReadOnly?: (intentId: string) => boolean
}

type FlowReader = Pick<FlowServer, 'registry' | 'get'>

/** What an event may set off in its Flow and in those above it */
interface Reach {
  /** Whether it can run a handler of theirs that may change something */
  runsHandler: boolean
  /** Whether it can make one of them start a child Flow */
  startsChild: boolean
}

const nothing: Reach = { runsHandler: false, startsChild: false }
const anything: Reach = { runsHandler: true, startsChild: true }

/**
 * Whether an event runs a handler that may change something outside the Flow, such as placing an order
 *
 * It does when its Flow has a handler for it, and also when it ends the Flow, or starts a child Flow,
 * while a Flow that would hear of that has a `done.*` handler. Handlers declared `readOnly` do not
 * count. In doubt the answer is true. It holds for the snapshot's revision only, so send the event with
 * that one as its `expectedRevision`.
 */
export async function hasConsequences(
  flows: FlowReader,
  input: ConsequencesInput,
): Promise<boolean> {
  const { runsHandler, startsChild } = await reachOf(flows, input)
  return (
    runsHandler ||
    (startsChild && createRules(flows.registry, input.isReadOnly).startsReachHandler())
  )
}

/** Whether an event can start a child Flow, which may take the place of any modal, sheet or fullscreen Flow */
export async function mayStartChild(flows: FlowReader, input: ConsequencesInput): Promise<boolean> {
  return (await reachOf(flows, input)).startsChild
}

async function reachOf(
  flows: FlowReader,
  { snapshot, event, session, threadId, isReadOnly }: ConsequencesInput,
): Promise<Reach> {
  const { registry } = flows
  const { acts } = createRules(registry, isReadOnly)

  /** A child tells its parent that it ended, which can end that one too, or make it open another child */
  async function reachOfEnd(child: FlowSnapshot): Promise<Reach> {
    if (child.parentInstanceId === undefined) return nothing
    const parent = await flows
      .get({ instanceId: child.parentInstanceId, session, threadId })
      .catch(() => undefined)
    const registration = parent && registry.getRegistration(parent.intentId)
    if (!registration) return anything
    const { ends, startsChild } = effectOfChildEnd(registration, parent)
    const isHandled = handlesChildEnd(registration)
    const reached = {
      runsHandler: isHandled && acts(registration),
      // A handler that fails puts the parent back to where it opens this child again
      startsChild: startsChild || (isHandled && startsChildOnOpening(registry, child.intentId)),
    }
    // A parent that goes on tells nobody
    return ends || startsChild ? join(reached, await reachOfEnd(parent)) : reached
  }

  const registration = registry.getRegistration(snapshot.intentId)
  if (!registration) return anything
  if (!event) return reachOfEnd(snapshot)
  const { ends, startsChild } = effectOfEvent(registration, snapshot, event)
  const reached = {
    runsHandler: registration.handlers.has(event.type) && acts(registration),
    startsChild,
  }
  return ends || startsChild ? join(reached, await reachOfEnd(snapshot)) : reached
}

const join = (first: Reach, second: Reach): Reach => ({
  runsHandler: first.runsHandler || second.runsHandler,
  startsChild: first.startsChild || second.startsChild,
})

/**
 * Whether opening a Flow may run such a handler, because its first state opens a child Flow
 *
 * It does not cover the Flow whose place the new one takes: ask `hasConsequences` about closing that.
 */
export function openingHasConsequences(
  registry: FlowRegistry,
  { intentId, isReadOnly }: { intentId: string } & Pick<ConsequencesInput, 'isReadOnly'>,
): boolean {
  if (!registry.getRegistration(intentId)) return true
  return (
    startsChildOnOpening(registry, intentId) &&
    createRules(registry, isReadOnly).startsReachHandler()
  )
}

function startsChildOnOpening(registry: FlowRegistry, intentId: string): boolean {
  const registration = registry.getRegistration(intentId)
  return registration === undefined || startsChildAtOnce(registration)
}

function createRules(
  registry: FlowRegistry,
  isReadOnly: (intentId: string) => boolean = () => false,
) {
  const acts = (registration: RegisteredFlow) =>
    !registration.isReadOnly && !isReadOnly(registration.flow.intentId)
  return {
    acts,
    /**
     * Whether a child Flow that starts can reach a handler
     *
     * It may end at once, fail to open, or take the place of another one, and each is told to a parent.
     */
    startsReachHandler: () =>
      registry.getFlows().some(({ intentId }) => {
        const registration = registry.getRegistration(intentId)
        return registration !== undefined && acts(registration) && handlesChildEnd(registration)
      }),
  }
}
