import type { ClarifyOption, FlowErrorPayload } from '@intentflow/core'
import { FlowRenderer, useIntentFlow, type FlowClient } from '@intentflow/react'
import { Fragment, useEffect, useRef, type ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { Handwriting } from '../components/handwriting.tsx'
import { HandDrawnFrame } from '../components/marks.tsx'
import { Problem } from '../components/problem.tsx'
import { useAnswers } from './answers.ts'
import { links } from './links.ts'

/** In pixels */
const nearTheEnd = 40

export interface ConversationProps {
  client: FlowClient
  /** The ids of the messages after which the visitor stopped the answer */
  stoppedAt: ReadonlySet<string>
  /** What comes after the conversation and scrolls with it */
  children?: ReactNode
}

/** What was said, with each inline Flow where it appeared */
export function Conversation({ client, stoppedAt, children }: ConversationProps) {
  const { flows, messages, clarification, errors, status, isAnswering } = useIntentFlow()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const lastFlowRef = useRef<HTMLElement>(null)
  const error = errors['']
  const answers = useAnswers(client)
  const last = messages.at(-1)
  /** What the last message of the visitor opened */
  const newestFlow = messages
    .slice(messages.findLastIndex(({ role }) => role === 'user') + 1)
    .findLast(({ role }) => role === 'flow')
  const lastAnswer = last && answers.get(last.id)
  const isStopped = last !== undefined && stoppedAt.has(last.id)
  const seen = useRef(new Set<unknown>())
  const isAtEnd = useRef(true)

  useEffect(() => {
    const scroller = scrollerRef.current!
    const scrollToEnd = () => {
      scroller.scrollTop = scroller.scrollHeight
    }
    const isNew = (added: unknown) => added !== undefined && !seen.current.has(added)
    // Only what is added below counts, not a Flow further up that changes
    const news = [
      clarification,
      error,
      lastAnswer && `${last?.id}: ${lastAnswer}`,
      isStopped ? `${last.id} was stopped` : undefined,
    ]
    const hasNews = news.some(isNew)
    const hasMessage = isNew(last?.id)
    for (const added of [last?.id, ...news]) seen.current.add(added)
    if (!hasMessage && !hasNews) {
      // The answer grows while it is written. A visitor who has scrolled up stays there
      if (last?.role === 'assistant' && isAtEnd.current) scrollToEnd()
      return
    }

    scrollToEnd()
    // A new Flow that is taller than the screen is read from its top, until something is said after it
    const flow = hasNews || last?.role !== 'flow' ? null : lastFlowRef.current
    const isTall = flow && topOf(flow) < topOf(scroller)
    if (isTall) flow.scrollIntoView()
    // Known here before the scroll event, which can come after the next piece of the answer
    isAtEnd.current = !isTall
  }, [last, lastAnswer, clarification, error, isStopped])

  // A press at the end of a long Flow can be refused at its top
  useEffect(() => {
    for (const [instanceId, refusal] of Object.entries(errors)) {
      if (instanceId === '' || seen.current.has(refusal)) continue
      seen.current.add(refusal)
      const flow = document.getElementById(instanceId)
      flow?.querySelector('[role=alert]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [errors])

  return (
    <div
      ref={scrollerRef}
      className="conversation"
      onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
        isAtEnd.current = scrollHeight - scrollTop - clientHeight < nearTheEnd
      }}
    >
      <div
        className="conversation-log"
        role="log"
        aria-label="Conversation"
        // A screen reader waits for the whole answer instead of reading it piece by piece
        aria-busy={isAnswering}
      >
        <Welcome />
        {messages.map((message) => {
          const answer = answers.get(message.id)
          return (
            <Fragment key={message.id}>
              {message.role === 'flow' ? (
                <article
                  ref={message === newestFlow ? lastFlowRef : undefined}
                  id={message.instanceId}
                  className="inline-flow"
                  aria-label={
                    flows.find(({ instanceId }) => instanceId === message.instanceId)?.title
                  }
                >
                  <FlowRenderer instanceId={message.instanceId} />
                </article>
              ) : (
                <Message from={message.role} text={message.text} />
              )}
              {answer !== undefined && <Message from="assistant" text={answer} />}
              {stoppedAt.has(message.id) && <p className="stopped">You stopped the answer.</p>}
            </Fragment>
          )
        })}
        {clarification?.options && <ClarifyOptions options={clarification.options} />}
        {error && <RunError error={error} />}
        <div className="busy">
          {status === 'running' && (
            <output aria-label="Working">
              <i />
              <i />
              <i />
            </output>
          )}
        </div>
      </div>
      {children}
    </div>
  )
}

function Welcome() {
  return (
    <div className="welcome">
      <h2>
        What can{' '}
        <span>
          I get <Handwriting>you?</Handwriting>
        </span>
      </h2>
      <p>Ask in your own words, or start with one of the suggestions below.</p>
      <p className="welcome-note">
        This shop is a demo of IntentFlow. You are signed in as Alex Rivera. What you ask for opens
        as a Flow: a typed screen that the server fills and controls. Open Under the Hood to watch
        it work.
      </p>
      <ul aria-label="About IntentFlow">
        {links.map(({ label, url }) => (
          <li key={label}>
            <a href={url}>{label}</a>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Message({ from, text }: { from: 'user' | 'assistant'; text: string }) {
  return (
    <p className={`message message-${from}`}>
      <span className="visually-hidden">{from === 'user' ? 'You said: ' : 'The shop said: '}</span>
      {from === 'user' && <HandDrawnFrame pen="black" />}
      {text}
    </p>
  )
}

const topOf = (element: Element) => element.getBoundingClientRect().top

function ClarifyOptions({ options }: { options: ClarifyOption[] }) {
  const { invoke, prompt } = useIntentFlow()
  return (
    <ul className="choices" aria-label="Choices">
      {options.map(({ label, description, intentId, entities, text }) => (
        <li key={label}>
          <Button
            variant="secondary"
            onClick={() => void (intentId ? invoke(intentId, entities) : prompt(text ?? label))}
          >
            {label}
          </Button>
          {description && <span>{description}</span>}
        </li>
      ))}
    </ul>
  )
}

function RunError({ error }: { error: FlowErrorPayload }) {
  const { invoke } = useIntentFlow()
  return (
    <div className="run-error">
      <Problem>{error.message}</Problem>
      {error.recovery?.map(
        ({ label, intentId, entities }) =>
          intentId && (
            <Button key={label} variant="secondary" onClick={() => void invoke(intentId, entities)}>
              {label}
            </Button>
          ),
      )}
    </div>
  )
}
