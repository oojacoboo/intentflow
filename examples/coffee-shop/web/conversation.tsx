import type { ClarifyOption, FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import { FlowRenderer, useCollapsedFlows, useIntentFlow } from '@intentflow/react'
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react'
import { Button } from '../components/button.tsx'
import { Handwriting } from '../components/handwriting.tsx'
import { HandDrawnFrame } from '../components/marks.tsx'
import { Problem } from '../components/problem.tsx'
import { SummaryStrip } from '../flows/shared/flow-frame.tsx'
import { placeAsides, type Aside, type AsideStore } from './answers.ts'
import { forgetChoice, keepChoice, readChoices } from './collapse-choices.ts'
import { links } from './links.ts'

/** In pixels */
const nearTheEnd = 40

export interface ConversationProps {
  asides: readonly Aside[]
  onChoose: AsideStore['choose']
  /** What comes after the conversation and scrolls with it */
  children?: ReactNode
}

/** What was said, with each inline Flow where it appeared or where words have moved it */
export function Conversation({ asides, onChoose, children }: ConversationProps) {
  const { flows, messages, clarification, errors, status, isAnswering } = useIntentFlow()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const lastFlowRef = useRef<HTMLElement>(null)
  const error = errors['']
  const [initial] = useState(readChoices)
  const { isCollapsed, hasStrip, toggle } = useCollapsedFlows({
    initial,
    onToggle: keepChoice,
    onForget: forgetChoice,
  })
  const last = messages.at(-1)
  /** What the last message of the visitor opened */
  const newestFlow = messages
    .slice(messages.findLastIndex(({ role }) => role === 'user') + 1)
    .findLast(({ role }) => role === 'flow')
  const placed = placeAsides(asides, messages)
  const lastAsideId = last && placed.get(last.id)?.at(-1)?.id
  const seen = useRef(new Set<unknown>())
  const isAtEnd = useRef(true)

  useEffect(() => {
    const scroller = scrollerRef.current!
    const scrollToEnd = () => {
      scroller.scrollTop = scroller.scrollHeight
    }
    const isNew = (added: unknown) => added !== undefined && !seen.current.has(added)
    // Only what is added below counts, not a Flow further up that changes
    const news = [clarification, error, lastAsideId]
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
  }, [last, lastAsideId, clarification, error, lastFlowRef, seen])

  // A press at the end of a long Flow can be refused at its top
  useEffect(() => {
    for (const [instanceId, refusal] of Object.entries(errors)) {
      if (instanceId === '' || seen.current.has(refusal)) continue
      seen.current.add(refusal)
      const flow = document.getElementById(instanceId)
      flow?.querySelector('[role=alert]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [errors, seen])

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
          const flow =
            message.role === 'flow'
              ? flows.find(({ instanceId }) => instanceId === message.instanceId)
              : undefined
          return (
            // A Flow that moves gets a new message, and stays mounted as it is the same instance
            <Fragment key={message.role === 'flow' ? message.instanceId : message.id}>
              {message.role !== 'flow' && <Message from={message.role} text={message.text} />}
              {flow && (
                <InlineFlow
                  ref={message === newestFlow ? lastFlowRef : undefined}
                  flow={flow}
                  isCollapsed={isCollapsed(flow.instanceId)}
                  hasStrip={hasStrip(flow.instanceId)}
                  onToggle={() => toggle(flow.instanceId)}
                />
              )}
              {placed.get(message.id)?.map(({ id, from, text }) =>
                from === 'page' ? (
                  <p key={id} className="stopped">
                    {text}
                  </p>
                ) : (
                  <Message key={id} from={from} text={text} />
                ),
              )}
            </Fragment>
          )
        })}
        {clarification?.options && (
          <ClarifyOptions options={clarification.options} onChoose={onChoose} />
        )}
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
        as a Flow: a typed screen that runs in this page, and asks the shop's API when it matters.
        Open Under the Hood to watch it work.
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

interface InlineFlowProps {
  ref?: Ref<HTMLElement>
  flow: FlowSnapshot
  isCollapsed: boolean
  /** Whether it has been collapsed once. The strip stays above it when it is open again */
  hasStrip: boolean
  onToggle: () => void
}

/** A Flow in the feed. It stays mounted while it is collapsed, so nothing that was typed is lost */
function InlineFlow({ ref, flow, isCollapsed, hasStrip, onToggle }: InlineFlowProps) {
  const { instanceId, title } = flow
  const contentRef = useRef<HTMLDivElement>(null)
  const stripRef = useRef<HTMLButtonElement>(null)

  // What is hidden can have no focus
  useLayoutEffect(() => {
    if (isCollapsed && contentRef.current?.contains(document.activeElement)) {
      stripRef.current?.focus({ preventScroll: true })
    }
  }, [isCollapsed])

  return (
    <article ref={ref} className="inline-flow" aria-label={title}>
      {hasStrip && (
        // The card said it all when it happened
        <div aria-live="off">
          <SummaryStrip
            ref={stripRef}
            snapshot={flow}
            isCollapsed={isCollapsed}
            onToggle={onToggle}
          />
        </div>
      )}
      <div ref={contentRef} id={instanceId} hidden={isCollapsed}>
        <FlowRenderer instanceId={instanceId} />
      </div>
    </article>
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

interface ClarifyOptionsProps {
  options: ClarifyOption[]
  onChoose: AsideStore['choose']
}

/** The answers to a question of the shop, until the customer presses one or goes on to something else */
function ClarifyOptions({ options, onChoose }: ClarifyOptionsProps) {
  const id = useId()
  return (
    <ul className="choices" aria-label="Choices">
      {options.map((option, position) => {
        const { label, description } = option
        const descriptionId = description ? `${id}-${position}` : undefined
        return (
          <li key={label}>
            <Button
              variant="secondary"
              icon="box"
              aria-describedby={descriptionId}
              onClick={() => void onChoose(option)}
            >
              {label}
            </Button>
            {description && <span id={descriptionId}>{description}</span>}
          </li>
        )
      })}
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
