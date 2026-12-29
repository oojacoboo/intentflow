import { summaryOf } from '@intentflow/coffee-shop/flows/shared/summary.ts'
import { useEndedQuestion } from '@intentflow/coffee-shop/flows/shared/use-ended-question.ts'
import { placeAsides, type Aside, type AsideStore } from '@intentflow/coffee-shop/web/answers.ts'
import { links as shopLinks } from '@intentflow/coffee-shop/web/links.ts'
import type { ClarifyOption, FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import { FlowRenderer, useCollapsedFlows, useIntentFlow } from '@intentflow/react'
import { Link } from '@intentflow/ui'
import { Fragment, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  Animated,
  ScrollView,
  View,
  type HostInstance,
  type ScrollViewInstance,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAnnouncement } from '../components/accessibility.ts'
import { Button } from '../components/button.tsx'
import { cardWidth, colors, gutter } from '../components/design.ts'
import { FlowStrip } from '../components/flow-strip.tsx'
import { Handwriting } from '../components/handwriting.tsx'
import { useLayout } from '../components/layout.ts'
import { HandDrawnFrame } from '../components/marks.tsx'
import { useLasting, useLoop } from '../components/motion.ts'
import { Print } from '../components/print.tsx'
import { Problem } from '../components/problem.tsx'
import { ShowTopContext } from '../flows/shared/show-top.ts'
import type { CollapseChoices } from './collapse-choices.ts'

/** How far from its end the conversation still counts as read to the end */
const nearTheEnd = 40

export interface ConversationProps {
  /** Read when the conversation appears */
  choices: CollapseChoices
  asides: readonly Aside[]
  onChoose: AsideStore['choose']
  /** What comes after the conversation and scrolls with it */
  children?: ReactNode
}

/** What was said, with each inline Flow where it appeared or where words have moved it */
export function Conversation({ choices, asides, onChoose, children }: ConversationProps) {
  const { flows, messages, clarification, errors, status, isAnswering } = useIntentFlow()
  const insets = useSafeAreaInsets()
  const scrollerRef = useRef<ScrollViewInstance>(null)
  const contentRef = useRef<HostInstance>(null)
  const flowViews = useRef(new Map<string, HostInstance>())
  const scrolled = useRef({ offset: 0, height: 0 })
  const error = errors['']
  const { isCollapsed, hasStrip, toggle } = useCollapsedFlows({
    initial: choices.initial,
    onToggle: choices.keep,
    onForget: choices.forget,
  })
  const last = messages.at(-1)
  /** What came after the last message of the customer */
  const answer = messages.slice(messages.findLastIndex(({ role }) => role === 'user') + 1)
  const newestFlow = answer.findLast(({ role }) => role === 'flow')
  const newestInstanceId = newestFlow?.role === 'flow' ? newestFlow.instanceId : undefined
  /** What to show of the feed. A Flow is the answer, and what the model says after it stays below it */
  const latest = last?.role === 'assistant' && newestFlow ? newestFlow : last
  const beforeLatest = latest && messages[messages.indexOf(latest) - 1]
  /** The Flow above the latest one, which that has just made a strip */
  const stripAboveId =
    latest?.role === 'flow' && beforeLatest?.role === 'flow' && isCollapsed(beforeLatest.instanceId)
      ? beforeLatest.instanceId
      : undefined
  const placed = placeAsides(asides, messages)
  const lastAside = last && placed.get(last.id)?.at(-1)
  const lastAsideId = lastAside?.id
  const seen = useRef(new Set<unknown>())
  const isAtEnd = useRef(true)

  const scrollToEnd = useCallback(() => scrollerRef.current?.scrollToEnd({ animated: false }), [])

  const keepView = useCallback((instanceId: string, view: HostInstance | null) => {
    if (view) flowViews.current.set(instanceId, view)
    else flowViews.current.delete(instanceId)
  }, [])

  /** Where the top of a Flow is in the conversation, and how high the conversation is */
  const measure = useCallback(
    (instanceId: string, use: (top: number, contentHeight: number) => void) => {
      const content = contentRef.current
      const flow = flowViews.current.get(instanceId)
      if (!content || !flow) return
      content.measure((_x, _y, _width, contentHeight) => {
        flow.measureLayout(content, (_left, top) => use(top, contentHeight))
      })
    },
    [],
  )

  /** Scrolls up to the top of a Flow when that is out of sight */
  const showTop = useCallback(
    (instanceId: string) => {
      measure(instanceId, (top) => {
        if (top >= scrolled.current.offset) return
        scrollerRef.current?.scrollTo({ y: Math.max(0, top - gutter), animated: true })
      })
    },
    [measure],
  )

  useEffect(() => {
    const isNew = (added: unknown) => added !== undefined && !seen.current.has(added)
    // Only what is added below counts, not a Flow further up that changes
    const news = [clarification, error, lastAsideId]
    const hasNews = news.some(isNew)
    const hasMessage = isNew(latest?.id)
    for (const added of [last?.id, latest?.id, ...news]) seen.current.add(added)
    if (!hasMessage && !hasNews) {
      // The answer grows while it is written. A customer who has scrolled up stays there
      if (latest?.role === 'assistant' && isAtEnd.current) scrollToEnd()
      return
    }

    isAtEnd.current = true
    scrollToEnd()
    if (hasNews || latest?.role !== 'flow') return
    // A new Flow that is taller than the screen is read from its top
    measure(stripAboveId ?? latest.instanceId, (top, contentHeight) => {
      if (contentHeight - scrolled.current.height <= top) return
      isAtEnd.current = false
      scrollerRef.current?.scrollTo({ y: top - gutter, animated: false })
    })
  }, [last, latest, stripAboveId, lastAsideId, clarification, error, measure, scrollToEnd, seen])

  // A press at the end of a long Flow can be refused at its top
  useEffect(() => {
    for (const [instanceId, refusal] of Object.entries(errors)) {
      if (instanceId === '' || seen.current.has(refusal)) continue
      seen.current.add(refusal)
      showTop(instanceId)
    }
  }, [errors, showTop, seen])

  // The answer, such as that the order is cancelled, stands at its top
  useEndedQuestion(showTop)

  // Read out once it is complete, not piece by piece. A Flow says by its title that it is there
  const spoken = answer.findLast(({ role }) => role === 'assistant')
  const newestTitle = flows.find(({ instanceId }) => instanceId === newestInstanceId)?.title
  useAnnouncement(!isAnswering && spoken?.role === 'assistant' ? spoken.text : undefined)
  useAnnouncement(newestTitle && `${newestTitle} is open`, { about: newestInstanceId })
  useAnnouncement(lastAside && lastAside.from !== 'user' ? lastAside.text : undefined, {
    about: lastAsideId,
  })

  return (
    <ScrollView
      ref={scrollerRef}
      style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollEventThrottle={16}
      onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
        scrolled.current = { offset: contentOffset.y, height: layoutMeasurement.height }
        isAtEnd.current =
          contentSize.height - contentOffset.y - layoutMeasurement.height < nearTheEnd
      }}
      onLayout={({ nativeEvent: { layout } }) => {
        scrolled.current.height = layout.height
        // The keyboard opened, and would cover what was said last
        if (isAtEnd.current && messages.length > 0) scrollToEnd()
      }}
      contentContainerStyle={{
        paddingTop: 28,
        paddingBottom: 24,
        paddingLeft: Math.max(gutter, insets.left),
        paddingRight: Math.max(gutter, insets.right),
      }}
    >
      <View
        ref={contentRef}
        style={{ width: '100%', maxWidth: cardWidth, alignSelf: 'center', gap: 24 }}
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
                  flow={flow}
                  isCollapsed={isCollapsed(flow.instanceId)}
                  hasStrip={hasStrip(flow.instanceId)}
                  onToggle={toggle}
                  keepView={keepView}
                  showTop={showTop}
                />
              )}
              {placed.get(message.id)?.map(({ id, from, text }) =>
                from === 'page' ? (
                  <Print key={id} size={14} color={colors.printBlueFaded}>
                    {text}
                  </Print>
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
        <Working isRunning={status === 'running'} />
        {children}
      </View>
    </ScrollView>
  )
}

interface InlineFlowProps {
  flow: FlowSnapshot
  isCollapsed: boolean
  /** Whether it has been collapsed once. The strip stays above it when it is open again */
  hasStrip: boolean
  onToggle: (instanceId: string) => void
  /** Takes the view the conversation measures, and null once that is gone */
  keepView: (instanceId: string, view: HostInstance | null) => void
  showTop: (instanceId: string) => void
}

/**
 * A Flow in the feed
 *
 * It stays mounted while it is collapsed. What was open in it is kept, and a payment that is declined meanwhile is
 * still read out by the card.
 */
function InlineFlow({ flow, isCollapsed, hasStrip, onToggle, keepView, showTop }: InlineFlowProps) {
  const { instanceId } = flow
  const showOwnTop = useMemo(() => () => showTop(instanceId), [instanceId, showTop])
  const keepRef = useCallback(
    (view: HostInstance | null) => keepView(instanceId, view),
    [keepView, instanceId],
  )
  const { title, line } = summaryOf(flow)
  return (
    // Without `collapsable` it is no view of its own on the device, and cannot be measured
    <View ref={keepRef} collapsable={false} style={{ gap: 8 }}>
      {hasStrip && (
        <FlowStrip
          title={title}
          line={line}
          isDone={flow.status === 'done'}
          isCollapsed={isCollapsed}
          onPress={() => onToggle(instanceId)}
        />
      )}
      <View testID={instanceId} style={{ display: isCollapsed ? 'none' : 'flex' }}>
        <ShowTopContext value={showOwnTop}>
          <FlowRenderer instanceId={instanceId} />
        </ShowTopContext>
      </View>
    </View>
  )
}

const links = [
  ...shopLinks.filter(({ label }) => label !== 'Source Code'),
  {
    label: 'Source Code',
    url: 'https://github.com/oojacoboo/intentflow/tree/main/examples/coffee-shop-native',
  },
]

function Welcome() {
  const heading = { size: 50, weight: 900, leading: 1.08, tracking: -0.04 } as const
  return (
    <View>
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel="What can I get you?"
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          columnGap: 12,
          // Room for the tail of the handwritten y
          marginBottom: 22,
        }}
      >
        <Print {...heading}>What can</Print>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12 }}>
          <Print {...heading}>I get</Print>
          <Handwriting size={80}>you?</Handwriting>
        </View>
      </View>
      <Print>Ask in your own words, or start with one of the suggestions below.</Print>
      <Print size={14} color={colors.printBlueFaded} style={{ marginTop: 8 }}>
        This shop is a demo of IntentFlow. You are signed in as Alex Rivera. What you ask for opens
        as a Flow: a typed screen that runs in this app, and asks the shop's API when it matters.
      </Print>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, marginTop: 4 }}>
        {links.map(({ label, url }) => (
          <Link key={label} href={url} fontSize={14} fontFamily="$strong" paddingVertical={12}>
            {label}
          </Link>
        ))}
      </View>
    </View>
  )
}

function Message({ from, text }: { from: 'user' | 'assistant'; text: string }) {
  if (from === 'assistant') {
    return <Print accessibilityLabel={`The shop said: ${text}`}>{text}</Print>
  }
  return (
    <View
      accessible
      accessibilityLabel={`You said: ${text}`}
      style={{
        alignSelf: 'flex-end',
        maxWidth: '90%',
        paddingVertical: 13,
        paddingHorizontal: 20,
        backgroundColor: colors.cupWhite,
      }}
    >
      <HandDrawnFrame pen="black" />
      <Print size={17} weight={600} leading={1.41} color={colors.markerBlack}>
        {text}
      </Print>
    </View>
  )
}

interface ClarifyOptionsProps {
  options: ClarifyOption[]
  onChoose: AsideStore['choose']
}

/** The answers to a question of the shop, until the customer presses one or goes on to something else */
function ClarifyOptions({ options, onChoose }: ClarifyOptionsProps) {
  const { isStacked } = useLayout()
  return (
    <View accessibilityRole="list" style={{ gap: 8 }}>
      {options.map((option) => (
        <View
          key={option.label}
          style={
            isStacked
              ? { alignItems: 'flex-start', gap: 4 }
              : { flexDirection: 'row', alignItems: 'center', gap: 12 }
          }
        >
          <Button
            variant="secondary"
            icon="box"
            accessibilityHint={option.description}
            style={{ flexShrink: 1 }}
            onPress={() => void onChoose(option)}
          >
            {option.label}
          </Button>
          {option.description && (
            <Print size={14} style={isStacked ? undefined : { flex: 1 }}>
              {option.description}
            </Print>
          )}
        </View>
      ))}
    </View>
  )
}

function RunError({ error }: { error: FlowErrorPayload }) {
  const { invoke } = useIntentFlow()
  return (
    <View style={{ gap: 8 }}>
      <Problem>{error.message}</Problem>
      {error.recovery?.map(
        ({ label, intentId, entities }) =>
          intentId && (
            <Button
              key={label}
              variant="secondary"
              style={{ alignSelf: 'flex-start' }}
              onPress={() => void invoke(intentId, entities)}
            >
              {label}
            </Button>
          ),
      )}
    </View>
  )
}

/** Keeps its place while nothing is under way, so that nothing below it moves */
function Working({ isRunning }: { isRunning: boolean }) {
  return (
    <View style={{ height: 24, marginTop: -12, marginBottom: -12, justifyContent: 'center' }}>
      {useLasting(isRunning) && <Dots />}
    </View>
  )
}

function Dots() {
  const progress = useLoop(1200)
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Working"
      style={{ flexDirection: 'row', gap: 6 }}
    >
      {[0, 0.125, 0.25].map((delay) => (
        <Animated.View
          key={delay}
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: colors.printBlue,
            opacity:
              progress?.interpolate({
                inputRange: [0, delay + 0.001, delay + 0.3, delay + 0.6, 1],
                outputRange: [0.3, 0.3, 1, 0.3, 0.3],
              }) ?? 1,
          }}
        />
      ))}
    </View>
  )
}
