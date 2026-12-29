import type { FlowSnapshot } from '@intentflow/core'
import type { Decision } from '@intentflow/core/runtime'
import { useIntentFlow, type ToolCall } from '@intentflow/react'
import { useSyncExternalStore, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import { stateText, type Act, type FlowChange, type Recorder } from './recorder.ts'

/** Shows what the framework does while the customer uses the shop */
export function Inspector({ recorder }: { recorder: Recorder }) {
  const { flows, toolCalls } = useIntentFlow()
  const acts = useSyncExternalStore(recorder.subscribe, recorder.getState)
  return (
    <>
      <Section
        title="What Happened"
        action={
          acts.length > 0 && (
            <Button variant="ghost" onClick={recorder.clear}>
              Clear
            </Button>
          )
        }
      >
        {acts.length === 0 && <Hint>Say something to the shop first.</Hint>}
        <ol className="log" aria-label="What Happened">
          {acts.map((act, position) => (
            <li key={act.id}>
              <ActDetails
                act={act}
                calls={toolCalls.filter(({ messageId }) => messageId === act.messageId)}
                isNewest={position === 0}
              />
            </li>
          ))}
        </ol>
      </Section>
      <Section title="Live Flows">
        {flows.length === 0 && <Hint>None are open.</Hint>}
        {flows.toReversed().map((flow, position) => (
          <FlowDetails key={flow.instanceId} flow={flow} isNewest={position === 0} />
        ))}
      </Section>
    </>
  )
}

function Section({
  title,
  action,
  children,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="inspector-section" aria-label={title}>
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  )
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="hint">{children}</p>
}

const kindNames: Record<Act['kind'], string> = {
  message: 'Message',
  event: 'Event',
  opening: 'Open',
  closing: 'Close',
}

interface ActDetailsProps {
  act: Act
  /** The tools that were called for it, in that order */
  calls: ToolCall[]
  isNewest: boolean
}

function ActDetails({ act, calls, isNewest }: ActDetailsProps) {
  const { kind, name, intentId, input, at, changes, judgements, modelRequests, apiRequests } = act
  return (
    <details className={`log-entry log-entry-${kind}`} open={isNewest}>
      <summary>
        <span className="log-kind">{kindNames[kind]}</span>
        <span className="log-name">{name}</span>
        <time dateTime={new Date(at).toISOString()}>
          {new Date(at).toLocaleTimeString('en-GB')}
        </time>
        <span className="log-summary">{summarize(act)}</span>
      </summary>
      <dl className="facts">
        {intentId && (
          <Fact name="Flow">
            <code>{intentId}</code>
          </Fact>
        )}
        {input !== undefined && (
          <Fact name={kind === 'event' ? 'Payload' : 'Entities'}>
            <code>{JSON.stringify(input)}</code>
          </Fact>
        )}
        {judgements.map((judgement, position) => (
          // oxlint-disable-next-line react/no-array-index-key -- they are only ever added
          <Judgement key={position} judgement={judgement} />
        ))}
        {changes.map((change) => (
          <Fact key={change.instanceId} name={intentId === change.intentId ? 'State' : 'Changed'}>
            {intentId !== change.intentId && <code>{change.intentId}</code>}
            <span>{describeChange(change)}</span>
          </Fact>
        ))}
        <Fact name="Requests">{countRequests(act)}</Fact>
      </dl>
      {(modelRequests.length > 0 || apiRequests.length > 0) && (
        <ul className="requests" aria-label="Requests">
          {modelRequests.map(({ id, calls: called, outcome }) => (
            <li key={id}>
              <code>POST /agent</code> <Outcome outcome={outcome} />
              <span>
                {called.length > 0 ? `Asked for ${called.join(', ')}` : 'Asked for nothing'}
              </span>
            </li>
          ))}
          {apiRequests.map(({ id, method, path, idempotencyKey, outcome }) => (
            <li key={id}>
              <code>
                {method} {path}
              </code>{' '}
              <Outcome outcome={outcome} />
              {idempotencyKey && (
                <span>
                  Idempotency key <code>{idempotencyKey}</code>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {calls.length > 0 && (
        <ol className="tool-calls" aria-label="Tool Calls">
          {calls.map((call) => (
            <li key={call.id}>
              <ToolCallDetails call={call} />
            </li>
          ))}
        </ol>
      )}
    </details>
  )
}

/** How many there were, and to whom: "No request" for a press that this page answered by itself */
function countRequests({ modelRequests, apiRequests, isOver }: Act): string {
  const counts = [
    [modelRequests.length, "to the model's endpoint"],
    [apiRequests.length, "to the shop's API"],
  ] as const
  const made = counts
    .filter(([count]) => count > 0)
    .map(([count, to]) => `${count} ${count === 1 ? 'request' : 'requests'} ${to}`)
  if (made.length > 0) return made.join(', ')
  return isOver ? 'No request' : 'None yet'
}

/** The state that the act led to, and what it took */
const summarize = (act: Act): string =>
  [...act.changes.map(describeChange).slice(0, 1), countRequests(act)].join('. ')

function describeChange({ before, after }: FlowChange): string {
  if (before === undefined) return `Opened in ${after}`
  if (after === undefined) return `Closed in ${before}`
  return `${before} → ${after}`
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </>
  )
}

function Outcome({ outcome }: { outcome: number | 'lost' | undefined }) {
  if (outcome === undefined) return <span className="badge badge-quiet">Waiting</span>
  const isFailed = outcome === 'lost' || outcome >= 400
  return (
    <span className={`badge ${isFailed ? 'badge-failed' : 'badge-quiet'}`}>
      {outcome === 'lost' ? 'No Answer' : outcome}
    </span>
  )
}

const outcomeNames: Record<Decision['outcome'], string> = {
  proceed: 'Went ahead',
  ask: 'Asked first',
}

function Judgement({ judgement }: { judgement: Decision }) {
  const { intentId, event, confidence, minimumConfidence, unmatched, outcome } = judgement
  return (
    <>
      <Fact name="Intent">
        <code>{intentId}</code>
        {event && <code>{event}</code>}
      </Fact>
      <Fact name="Confidence">
        {confidence === undefined ? 'Not told' : confidence.toFixed(2)}, of at least{' '}
        {minimumConfidence.toFixed(2)}
      </Fact>
      <Fact name="Unmatched">
        {unmatched.length > 0 ? unmatched.map((word) => <code key={word}>{word}</code>) : 'Nothing'}
      </Fact>
      <Fact name="Outcome">{outcomeNames[outcome]}</Fact>
    </>
  )
}

const callStatusNames = { running: 'Running', done: 'Done', failed: 'Refused' }

function ToolCallDetails({ call: { name, input, status, result } }: { call: ToolCall }) {
  return (
    <details>
      <summary>
        <code>{name}</code>{' '}
        <span className={`badge ${status === 'failed' ? 'badge-failed' : 'badge-quiet'}`}>
          {/* One that broke off, because the visitor stopped the answer for example, has no result */}
          {status === 'failed' && result === undefined ? 'Not Finished' : callStatusNames[status]}
        </span>
      </summary>
      <h3>Input</h3>
      <pre>{JSON.stringify(input, null, 2)}</pre>
      {result !== undefined && (
        <>
          <h3>Result</h3>
          <pre>{JSON.stringify(result, null, 2)}</pre>
        </>
      )}
    </details>
  )
}

function FlowDetails({ flow, isNewest }: { flow: FlowSnapshot; isNewest: boolean }) {
  const { intentId, state, revision, status, events, props, context } = flow
  return (
    <article aria-label={intentId}>
      <details className="flow-details" open={isNewest}>
        <summary>
          <code>{intentId}</code>
          <code>{stateText(state)}</code>
          {status === 'done' && <span className="badge badge-quiet">Done</span>}
        </summary>
        <dl className="facts">
          <Fact name="State">
            <code>{stateText(state)}</code>
          </Fact>
          <Fact name="Revision">{revision}</Fact>
          <Fact name="Accepts">
            {events.length === 0
              ? 'Nothing'
              : events.map((event) => <code key={event}>{event}</code>)}
          </Fact>
        </dl>
        <Json title="Props" value={props} />
        <Json title="Context" value={context} />
      </details>
    </article>
  )
}

function Json({ title, value }: { title: string; value: unknown }) {
  return (
    <details className="json">
      <summary>{title}</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </details>
  )
}
