import type { FlowSnapshot, StateValue } from '@intentflow/core'
import type { Decision } from '@intentflow/core/runtime'
import type { FlowClient } from '@intentflow/react'

/** What a Flow was before the customer did something, and after it */
export interface FlowChange {
  instanceId: string
  intentId: string
  /** The state as text; absent for a Flow that opened */
  before?: string
  /** Absent for a Flow that closed */
  after?: string
}

/** One request to the shop's API */
export interface ApiRequest {
  id: number
  method: string
  path: string
  idempotencyKey?: string
  /** The status of the answer, or that none came. Absent until then */
  outcome?: number | 'lost'
}

/** One request to the model's endpoint, with the names of the tools that the model called in its answer */
export interface ModelRequest {
  id: number
  calls: readonly string[]
  outcome?: number | 'lost'
}

/** One thing that the customer did, or a component for them, and all that came of it */
export interface Act {
  id: number
  /** Milliseconds since the epoch */
  at: number
  kind: 'message' | 'event' | 'opening' | 'closing'
  /** What was written, the type of the event, or the intent */
  name: string
  /** Of the Flow that an event was sent to */
  intentId?: string
  /** The payload of an event, or the entities */
  input?: unknown
  /** Of the message, by which the client lists the tool calls */
  messageId?: string
  changes: readonly FlowChange[]
  judgements: readonly Decision[]
  modelRequests: readonly ModelRequest[]
  apiRequests: readonly ApiRequest[]
  isOver: boolean
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

export type Recorder = ReturnType<typeof createRecorder>

const maximumActs = 100

/** Notes what the customer does and what comes of it, for the inspector; it changes nothing */
export function createRecorder(fetch: Fetch) {
  /** Newest first */
  let acts: readonly Act[] = []
  const listeners = new Set<() => void>()
  let lastId = 0
  let known: readonly FlowSnapshot[] = []

  const nextId = () => {
    lastId += 1
    return lastId
  }

  function change(id: number | undefined, update: (act: Act) => Partial<Act>): void {
    if (!acts.some((act) => act.id === id)) return
    acts = acts.map((act) => (act.id === id ? { ...act, ...update(act) } : act))
    for (const listener of listeners) listener()
  }

  function begin(act: Pick<Act, 'kind' | 'name' | 'intentId' | 'input'>): number {
    const id = nextId()
    const lists = { changes: [], judgements: [], modelRequests: [], apiRequests: [] }
    acts = [{ ...act, ...lists, id, at: Date.now(), isOver: false }, ...acts].slice(0, maximumActs)
    for (const listener of listeners) listener()
    return id
  }

  /** What is under way and was begun last. A press beside an answer is over long before it */
  const current = (kind?: Act['kind']): number | undefined =>
    acts.find((act) => !act.isOver && (kind === undefined || act.kind === kind))?.id

  /** Notes what has become of each Flow since the last look */
  function noteChanges(flows: readonly FlowSnapshot[]): void {
    const before = known
    known = flows
    if (before === flows) return
    const act = acts.find(({ id }) => id === current())
    const changed = [...new Set([...before, ...flows].map(({ instanceId }) => instanceId))].flatMap(
      (instanceId): FlowChange[] => {
        const [was, is] = [findFlow(before, instanceId), findFlow(flows, instanceId)]
        if (was?.revision === is?.revision) return []
        const { intentId } = (is ?? was)!
        // Such as the record of the order, which is read anew after what changed it. By then another act can be under way
        if (was && is && hasOnlyNewProps(was, is) && intentId !== act?.intentId) return []
        return [
          {
            instanceId,
            intentId,
            ...(was && { before: stateText(was.state) }),
            ...(is && { after: stateText(is.state) }),
          },
        ]
      },
    )
    if (changed.length === 0) return
    change(act?.id, ({ changes }) => ({ changes: changed.reduce(withChange, changes) }))
  }

  /** Makes the request, and notes what became of it in the list that it belongs to */
  async function follow(
    list: 'apiRequests' | 'modelRequests',
    actId: number | undefined,
    request: ApiRequest | ModelRequest,
    ...parameters: Parameters<Fetch>
  ): Promise<Response> {
    change(actId, (act) => ({ [list]: [...act[list], request] }))
    const end = (outcome: ApiRequest['outcome']) =>
      change(actId, (act) => ({
        [list]: updated<{ id: number }>(act[list], request.id, { outcome }),
      }))
    try {
      const response = await fetch(...parameters)
      end(response.status)
      return response
    } catch (error) {
      end('lost')
      throw error
    }
  }

  return {
    getState: () => acts,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    clear: () => {
      // What is still under way goes on being noted
      acts = acts.filter(({ isOver }) => !isOver)
      for (const listener of listeners) listener()
    },

    /** For the client of the shop's API */
    fetchFromApi: (url: string, init: RequestInit): Promise<Response> => {
      const idempotencyKey = new Headers(init.headers).get('idempotency-key')
      const request: ApiRequest = {
        id: nextId(),
        method: init.method ?? 'GET',
        path: new URL(url, 'http://localhost').pathname,
        ...(idempotencyKey !== null && { idempotencyKey }),
      }
      return follow('apiRequests', current(), request, url, init)
    },

    /** For the agent */
    fetchFromModel: async (url: string, init: RequestInit): Promise<Response> => {
      const actId = current('message')
      const id = nextId()
      const response = await follow('modelRequests', actId, { id, calls: [] }, url, init)
      void readCalls(response.clone(), (name) =>
        change(actId, ({ modelRequests }) => ({
          modelRequests: modelRequests.map((request) =>
            request.id === id ? { ...request, calls: [...request.calls, name] } : request,
          ),
        })),
      )
      return response
    },

    /** For `onDecision` */
    judge: (decision: Decision): void => {
      change(current('message'), ({ judgements }) => ({ judgements: [...judgements, decision] }))
    },

    /** The same client, with what is done through it noted */
    watch: (client: FlowClient): FlowClient => {
      known = client.getState().flows
      client.subscribe(() => noteChanges(client.getState().flows))

      async function note<Answer>(
        act: Parameters<typeof begin>[0],
        run: () => Promise<Answer>,
      ): Promise<Answer> {
        const id = begin(act)
        const work = run()
        if (act.kind === 'message') {
          const messageId = client.getState().messages.findLast(({ role }) => role === 'user')?.id
          change(id, () => ({ messageId }))
        }
        try {
          return await work
        } finally {
          change(id, () => ({ isOver: true }))
        }
      }
      const intentOf = (instanceId: string) =>
        findFlow(client.getState().flows, instanceId)?.intentId ?? instanceId

      return {
        ...client,
        prompt: (text) => note({ kind: 'message', name: text }, () => client.prompt(text)),
        invoke: (intentId, entities, options) =>
          note({ kind: 'opening', name: intentId, input: entities }, () =>
            client.invoke(intentId, entities, options),
          ),
        send(instanceId, event) {
          const { type, ...payload } = typeof event === 'string' ? { type: event } : event
          return note(
            {
              kind: 'event',
              name: type,
              intentId: intentOf(instanceId),
              ...(Object.keys(payload).length > 0 && { input: payload }),
            },
            () => client.send(instanceId, event),
          )
        },
        dismiss: (instanceId, reason) =>
          note({ kind: 'closing', name: intentOf(instanceId) }, () =>
            client.dismiss(instanceId, reason),
          ),
        clear() {
          // Also what is under way, so that nothing more is noted of it
          acts = []
          for (const listener of listeners) listener()
          return client.clear()
        },
      }
    },
  }
}

const findFlow = (flows: readonly FlowSnapshot[], instanceId: string): FlowSnapshot | undefined =>
  flows.find((flow) => flow.instanceId === instanceId)

const hasOnlyNewProps = (was: FlowSnapshot, is: FlowSnapshot): boolean =>
  JSON.stringify([was.state, was.context]) === JSON.stringify([is.state, is.context])

const updated = <Item extends { id: number }>(
  items: readonly Item[],
  id: number,
  changes: object,
): Item[] => items.map((item) => (item.id === id ? { ...item, ...changes } : item))

/** One entry for each Flow, however many steps it took */
function withChange(changes: readonly FlowChange[], next: FlowChange): readonly FlowChange[] {
  const position = changes.findIndex(({ instanceId }) => instanceId === next.instanceId)
  const earlier = changes[position]
  if (!earlier) return [...changes, next]
  const { before: _before, ...rest } = next
  const merged = { ...rest, ...(earlier.before !== undefined && { before: earlier.before }) }
  const hasTrace = merged.before !== undefined || merged.after !== undefined
  // One that opened and closed within the act has left nothing
  return changes.flatMap((other) => (other === earlier ? (hasTrace ? [merged] : []) : [other]))
}

/** Reads the names of the tools that a model calls, from the events of its answer */
async function readCalls(response: Response, onCall: (name: string) => void): Promise<void> {
  if (!response.ok || !response.body) return
  // Not through a TextDecoderStream, for which Firefox logs a warning about the page
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let rest = ''
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one piece after the other
      const { done, value } = await reader.read()
      if (done) return
      const lines = `${rest}${decoder.decode(value, { stream: true })}`.split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) {
        const name = line.startsWith('data:') && nameOfCall(line.slice('data:'.length))
        if (name) onCall(name)
      }
    }
  } catch {
    // The customer stopped the answer, or the connection broke
  }
}

function nameOfCall(json: string): string | undefined {
  try {
    const event = JSON.parse(json) as { type?: string; toolCallName?: string }
    return event.type === 'TOOL_CALL_START' ? event.toolCallName : undefined
  } catch {
    return undefined
  }
}

export function stateText(state: StateValue): string {
  return typeof state === 'string' ? state : JSON.stringify(state)
}
