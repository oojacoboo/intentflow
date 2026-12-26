import type { FlowSnapshot } from '@intentflow/core'
import { useIntentFlow, type ToolCall } from '@intentflow/react'
import { useSyncExternalStore, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import {
  isPredicted,
  stateText,
  type LogEntry,
  type PromptRecord,
  type Recorder,
} from './recorder.ts'

const directionNames = { sent: 'Sent', received: 'Received', predicted: 'Predicted' }

/** Shows what the framework does while the visitor uses the shop */
export function Inspector({ recorder }: { recorder: Recorder }) {
  const { flows, pending, messages, toolCalls, isAnswering } = useIntentFlow()
  const { log, prompt, received } = useSyncExternalStore(recorder.subscribe, recorder.getState)
  const promptId = messages.findLast(({ role }) => role === 'user')?.id
  return (
    <>
      <Section title="Last Prompt">
        {prompt ? (
          <PromptDetails
            prompt={prompt}
            calls={toolCalls.filter(({ messageId }) => messageId === promptId)}
            isAnswering={isAnswering}
          />
        ) : (
          <Hint>Say something to the shop first.</Hint>
        )}
      </Section>
      <Section title="Live Flows">
        {flows.length === 0 && <Hint>None are open.</Hint>}
        {flows.toReversed().map((flow, position) => (
          <FlowDetails
            key={flow.instanceId}
            flow={flow}
            isNewest={position === 0}
            isAhead={isPredicted(flow, received.get(flow.instanceId), pending)}
          />
        ))}
      </Section>
      <Section
        title="Messages"
        action={
          log.length > 0 && (
            <Button variant="ghost" onClick={recorder.clear}>
              Clear
            </Button>
          )
        }
      >
        {log.length === 0 && <Hint>Nothing sent or received yet.</Hint>}
        <ol className="log" aria-label="Messages">
          {log.map((entry) => (
            <li key={entry.id}>
              <LogDetails entry={entry} />
            </li>
          ))}
        </ol>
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

interface PromptDetailsProps {
  prompt: PromptRecord
  /** The tools an agent called for it, in that order */
  calls: ToolCall[]
  isAnswering: boolean
}

function PromptDetails({
  prompt: { text, match, answer, isAgent },
  calls,
  isAnswering,
}: PromptDetailsProps) {
  if (isAgent) {
    return (
      <dl className="facts">
        <dt>Said</dt>
        <dd>{text}</dd>
        <dt>Tool Calls</dt>
        <dd>{calls.length === 0 && (isAnswering ? 'None yet' : withoutCalls(answer))}</dd>
        {calls.length > 0 && (
          <dd className="tool-calls-row">
            <ol className="tool-calls" aria-label="Tool Calls">
              {calls.map((call) => (
                <li key={call.id}>
                  <ToolCallDetails call={call} />
                </li>
              ))}
            </ol>
          </dd>
        )}
      </dl>
    )
  }
  return (
    <dl className="facts">
      <dt>Said</dt>
      <dd>{text}</dd>
      <dt>Matched</dt>
      <dd>{match ? <code>{match.intentId}</code> : (answer ?? 'Matching')}</dd>
      {match && (
        <>
          <dt>Confidence</dt>
          <dd>{match.confidence === undefined ? 'Not told' : match.confidence.toFixed(2)}</dd>
          <dt>Entities</dt>
          <dd>
            <code>{JSON.stringify(match.entities)}</code>
          </dd>
        </>
      )}
    </dl>
  )
}

/** "None, answered in words" */
const withoutCalls = (answer?: string) =>
  answer ? `None, ${answer.charAt(0).toLowerCase()}${answer.slice(1)}` : 'None'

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

function FlowDetails({
  flow,
  isNewest,
  isAhead,
}: {
  flow: FlowSnapshot
  isNewest: boolean
  isAhead: boolean
}) {
  const { intentId, state, revision, status, events, props, context } = flow
  return (
    <article aria-label={intentId}>
      <details className="flow-details" open={isNewest}>
        <summary>
          <code>{intentId}</code>
          <code>{stateText(state)}</code>
          {isAhead && <span className="badge">Predicted</span>}
          {status === 'done' && <span className="badge badge-quiet">Done</span>}
        </summary>
        <dl className="facts">
          <dt>State</dt>
          <dd>
            <code>{stateText(state)}</code>
          </dd>
          <dt>Revision</dt>
          <dd>{revision}</dd>
          <dt>Accepts</dt>
          <dd>
            {events.length === 0
              ? 'Nothing'
              : events.map((event) => <code key={event}>{event}</code>)}
          </dd>
        </dl>
        <Json title="Props" value={props} />
        <Json title="Context" value={context} />
      </details>
    </article>
  )
}

function LogDetails({ entry }: { entry: LogEntry }) {
  const { direction, name, summary, payload, at } = entry
  return (
    <details className={`log-entry log-entry-${direction}`}>
      <summary>
        <span className="log-direction">{directionNames[direction]}</span>
        <span className="log-name">{name}</span>
        <time dateTime={new Date(at).toISOString()}>
          {new Date(at).toLocaleTimeString('en-GB')}
        </time>
        {summary && <span className="log-summary">{summary}</span>}
      </summary>
      <pre>{JSON.stringify(payload, null, 2)}</pre>
    </details>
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
