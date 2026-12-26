import type { FlowSnapshot, Session } from '@intentflow/core'
import type { FlowAgent, FlowOutput } from '@intentflow/server'
import { createShop } from '../shop/shop.ts'
import { createCoffeeShopFlows } from './registry.ts'
import { demoSession } from './session.ts'

type ClientEvent = { type: string } & Record<string, unknown>

/** The real Flow server with a clock the test sets, driven the way a client drives it */
export function openCoffeeShop({ agent }: { agent?: FlowAgent } = {}) {
  let time = Date.now()
  let lastEvent = 0
  const shop = createShop({ now: () => time, paymentDelay: 0 })
  const flows = createCoffeeShopFlows({ agent, shop, now: () => time })
  const threadId = 'thread-1'
  const alex = demoSession('alex')
  /** What a page would have on the screen */
  const shownRevisions: Record<string, number> = {}

  async function collect(outputs: AsyncIterable<FlowOutput>): Promise<FlowOutput[]> {
    const collected: FlowOutput[] = []
    for await (const output of outputs) {
      collected.push(output)
      if (output.type !== 'flow') continue
      shownRevisions[output.snapshot.instanceId] = output.snapshot.revision
    }
    return collected
  }

  return {
    flows,
    shop,
    alex,
    threadId,
    pass: (seconds: number) => {
      time += seconds * 1000
    },
    prompt: (text: string, session = alex) =>
      collect(flows.prompt({ text, session, threadId, shownRevisions: { ...shownRevisions } })),
    invoke: (intentId: string, entities?: Record<string, unknown>, session: Session = alex) =>
      collect(flows.invoke({ intentId, entities, byUser: true, session, threadId })),
    send: (instanceId: string, event: string | ClientEvent, session: Session = alex) => {
      lastEvent += 1
      return collect(
        flows.send({
          instanceId,
          event: typeof event === 'string' ? { type: event } : event,
          eventId: `event-${lastEvent}`,
          expectedRevision: shownRevisions[instanceId],
          byUser: true,
          session,
          threadId,
        }),
      )
    },
    dismiss: (instanceId: string) => {
      lastEvent += 1
      const eventId = `event-${lastEvent}`
      const expectedRevision = shownRevisions[instanceId]
      return collect(
        flows.dismiss({
          instanceId,
          eventId,
          expectedRevision,
          byUser: true,
          session: alex,
          threadId,
        }),
      )
    },
  }
}

export function snapshots(outputs: FlowOutput[], intentId?: string): FlowSnapshot[] {
  return outputs
    .flatMap((output) => (output.type === 'flow' ? [output.snapshot] : []))
    .filter((snapshot) => intentId === undefined || snapshot.intentId === intentId)
}

/** The Flow as the last output shows it */
export function lastSnapshot(outputs: FlowOutput[], intentId?: string): FlowSnapshot {
  const snapshot = snapshots(outputs, intentId).at(-1)
  if (!snapshot) throw new Error(`No ${intentId ?? 'Flow'} in ${JSON.stringify(outputs)}`)
  return snapshot
}

export function errorsIn(outputs: FlowOutput[]) {
  return outputs.flatMap((output) => (output.type === 'error' ? [output.error] : []))
}
