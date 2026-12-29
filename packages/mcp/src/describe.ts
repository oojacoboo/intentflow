import {
  restoreFromSnapshot,
  takesPayload,
  toolName,
  toPayloadSchema,
  toToolInputSchema,
  type FlowDefinition,
  type FlowErrorPayload,
  type FlowSnapshot,
  type JsonObjectSchema,
  type RecoveryAction,
  type SchemaIssue,
  type StateValue,
  type UntypedEvent,
} from '@intentflow/core'
import { createWording, eventLabel, type Wording } from '@intentflow/core/runtime'
import type { Presentation } from './host.ts'
import { shorten } from './shorten.ts'
import { startsChild } from './starts-child.ts'

/**
 * Characters of JSON a model gets to read of each part, because hosts cut off a result that is too long
 *
 * Each has its own limit, so that long props cannot push out how the Flow ended. The order is the one
 * in the text.
 */
const maximumLengths = { output: 8000, context: 8000, props: 16_000 }
/** Of each of the application's own words, for the same reason: what the model is to do stands after them */
const maximumOwnLength = 16_000
/** The longest message Claude takes for a question to the user */
const maximumQuestionLength = 4000

/** Writes what a model reads. Markdown, because no host renders HTML from the text of a result */
export type Describer = ReturnType<typeof createDescriber>

/** The application's own words on a Flow, for the model */
export interface OwnWords {
  /** What the Flow holds. The model reads the data without it */
  text?: string | undefined
  /** What is otherwise than the user asked, such as a payment that was declined. The model is told to say it to them */
  tellUser?: string | undefined
}

/** What the application can go by when it finds its words */
export interface DescribedFor {
  /** `card` where the user sees the Flow, `words` where the model is all they have, `unknown` where the host does not tell */
  presentation: Presentation
}

/** Whether an event is for the user alone: it can change something, and this host cannot ask them about it */
export type IsUsersOwn = (intentId: string, eventType: string) => boolean

interface EventsForModel {
  /** What `flow_send_event` takes for the user */
  sendable: readonly string[]
  /** What is for the user alone */
  theirs: readonly string[]
}

interface Described {
  text: string
  tellUser?: string | undefined
}

export interface DescriberOptions {
  describeForModel?:
    | ((snapshot: FlowSnapshot, about: DescribedFor) => string | OwnWords | undefined)
    | undefined
  /** Without it, every event can be sent for the user */
  isUsersOwn?: IsUsersOwn | undefined
  /** Receives what `describeForModel` threw. The Flow is described by its data then */
  onError?: (error: unknown) => void
}

export function createDescriber(
  getFlow: (intentId: string) => FlowDefinition | undefined,
  { describeForModel, isUsersOwn = () => false, onError }: DescriberOptions = {},
) {
  /** A step may have been taken by now, so these words must not make a failure of it */
  function ownWordsFor(snapshot: FlowSnapshot, presentation: Presentation): OwnWords {
    try {
      const given = describeForModel?.(snapshot, { presentation })
      const { text, tellUser } = typeof given === 'string' ? { text: given } : { ...given }
      return { text: ownText(text), tellUser: ownSentence(tellUser) }
    } catch (error) {
      onError?.(error)
      return {}
    }
  }

  /** The events of a Flow by who can do them. The rest of them open another Flow, which only a card can do */
  function eventsForModel(snapshot: FlowSnapshot): EventsForModel {
    const { intentId, events } = snapshot
    const theirs = events.filter((type) => isUsersOwn(intentId, type))
    return {
      sendable: events.filter((type) => !theirs.includes(type) && !opensAnother(snapshot, type)),
      theirs,
    }
  }

  /** Known before the call only of an event without a payload */
  function opensAnother(snapshot: FlowSnapshot, type: string): boolean {
    const flow = getFlow(snapshot.intentId)
    const schema = flow?.events[type]
    if (!flow || schema === undefined || takesPayload(schema)) return false
    try {
      return startsChild(flow, restoreFromSnapshot(flow, snapshot), snapshot.props, { type })
    } catch {
      // Whoever sends it hears of that
      return false
    }
  }

  /**
   * A Flow that the user sees as a card, and what the application has the model say of it
   *
   * All of it stands as facts, and what the Flow holds as something for later. A model takes a result for data, and
   * offers to finish what reads as unfinished.
   */
  function describeShown(snapshot: FlowSnapshot): Described {
    const { instanceId, intentId, title, state, status, parentInstanceId } = snapshot
    const isOpen = status === 'active'
    const { sendable, theirs } = eventsForModel(snapshot)
    const { text: ownText, tellUser } = ownWordsFor(snapshot, 'card')
    const card = `The card "${plain(title)}"`
    const standing = {
      active: `${card} is open on the user's screen. It shows them all of this, and they go on there.`,
      done: `${card} is on the user's screen and shows them what came of it.`,
      dismissed: `${card} is closed.`,
    }[status]
    const text = paragraphs([
      isOpen && theirs.length > 0
        ? `${standing} ${theirs.length > 1 ? someStepsAreTheirs : lastStepIsTheirs}`
        : standing,
      'What it holds, for when they write again:',
      ownText ?? describeContents(snapshot, 'Its data'),
      [
        `- instanceId \`${instanceId}\`, ${statusOf(snapshot)}, in the state \`${json(stateName(state))}\`.${isOpen ? ` ${canBeFurther}` : ''}`,
        // A call reaches no child Flow
        isOpen &&
          parentInstanceId === undefined &&
          `- For a change, call \`${toolName(intentId)}\` with the whole input as it should be then, and this instanceId in "replaces".`,
        isOpen &&
          parentInstanceId === undefined &&
          sendable.length > 0 &&
          `- For a change which that input has no field for, \`flow_send_event\` takes: ${signaturesOf(intentId, sendable)}.`,
        isOpen && theirs.length > 1 && `- Theirs alone, on the card: ${namesOf(theirs)}.`,
      ]
        .filter(Boolean)
        .join('\n'),
    ])
    return { text, tellUser }
  }

  /** The same for a host that does not tell whether it shows cards, or may show none for this one */
  function describeBriefly(snapshot: FlowSnapshot, presentation: Presentation): Described {
    const { instanceId, intentId, title, state, status } = snapshot
    const isOpen = status === 'active'
    const { sendable, theirs } = eventsForModel(snapshot)
    const { text: ownText, tellUser } = ownWordsFor(snapshot, presentation)
    const text = paragraphs([
      `## ${plain(title)}`,
      [
        `- Status: ${statusOf(snapshot)}`,
        `- State: \`${json(stateName(state))}\``,
        `- instanceId: \`${instanceId}\``,
        isOpen && sendable.length > 0 && `- Events: ${signaturesOf(intentId, sendable)}`,
        isOpen && theirs.length === 1 && `- ${lastStepIsElsewhere}`,
        isOpen && theirs.length > 1 && `- ${someStepsAreElsewhere}: ${namesOf(theirs)}`,
      ]
        .filter(Boolean)
        .join('\n'),
      ownText ?? describeContents(snapshot, 'What the Flow holds, for you'),
    ])
    return { text, tellUser }
  }

  function signaturesOf(intentId: string, events: readonly string[]): string {
    const schemas = getFlow(intentId)?.events ?? {}
    return events.map((type) => `\`${signatureOf(type, schemas[type])}\``).join(', ')
  }

  /**
   * A Flow that the user does not see
   *
   * Of a call that failed, nobody was shown it. It is then without its instanceId, so that no call names it as the one
   * to replace, and with the events that the next call can send.
   */
  function describeInstance(snapshot: FlowSnapshot, isShown = true): string {
    const { instanceId, title, state, status, followUp } = snapshot
    const { text: ownText, tellUser } = ownWordsFor(snapshot, 'words')
    return paragraphs([
      `## ${plain(title)}`,
      [
        `- Status: ${statusOf(snapshot)}`,
        `- State: \`${json(stateName(state))}\``,
        isShown && `- instanceId: \`${instanceId}\``,
      ]
        .filter(Boolean)
        .join('\n'),
      status === 'active' &&
        describeEvents(
          snapshot,
          isShown ? { sendable: snapshot.events, theirs: [] } : eventsForModel(snapshot),
        ),
      // One that was closed has handed what it came to on, to the Flow that opened it for example
      status === 'done' && followUp && getFlow(followUp.intentId) && describeFollowUp(followUp),
      ownText,
      tellUser,
      describeContents(snapshot),
    ])
  }

  function describeEvents(
    { intentId, events }: FlowSnapshot,
    { sendable, theirs }: EventsForModel,
  ): string {
    if (events.length === 0) return 'The user can do nothing in this Flow right now.'
    const cannotBeSent =
      theirs.length > 1
        ? `Only the user can do these, so they cannot be sent: ${namesOf(theirs)}.`
        : theirs.length === 1 && lastStepCannotBeSent
    if (sendable.length === 0) return cannotBeSent || 'No event of this Flow can be sent from here.'
    const schemas = getFlow(intentId)?.events ?? {}
    const lines = sendable.map((type) => {
      const payload = toPayloadSchema(schemas[type])
      return payload ? `- \`${type}\` with the payload \`${json(payload)}\`` : `- \`${type}\``
    })
    return paragraphs([
      `What the user can do next (events of this Flow):\n${lines.join('\n')}`,
      cannotBeSent,
    ])
  }

  function describeFollowUp({
    intentId,
    label,
    entities,
  }: Pick<RecoveryAction, 'entities'> & { intentId: string; label?: string }): string {
    const title = label ?? getFlow(intentId)?.meta.title ?? intentId
    const input = entities ? ` with \`${json(entities)}\`` : ''
    return `The user could go on with "${plain(title)}": \`${toolName(intentId)}\`${input}.`
  }

  function describeError(error: FlowErrorPayload): string {
    const issues = (error.details?.issues ?? []) as SchemaIssue[]
    const suggestions = (error.recovery ?? []).filter(
      (action): action is RecoveryAction & { intentId: string } =>
        action.intentId !== undefined && getFlow(action.intentId) !== undefined,
    )
    return paragraphs([
      `**${plain(error.message)}** (${error.code})`,
      issues.map(({ path, message }) => `- ${plain(path)}: ${plain(message)}`).join('\n'),
      ...suggestions.map(describeFollowUp),
      error.retryAfter !== undefined && `Try again in ${error.retryAfter} seconds.`,
    ])
  }

  return { describeInstance, describeShown, describeBriefly, describeError }
}

const lastStepIsTheirs =
  'The last step is theirs alone, with a button on the card: from the chat it cannot be taken.'
const someStepsAreTheirs =
  'Some steps are theirs alone, with the buttons on the card: from the chat they cannot be taken.'
const lastStepIsElsewhere =
  "The last step is the user's alone: with the button on the card if your host shows one, and otherwise in the application itself."
const someStepsAreElsewhere =
  "Steps that are the user's alone, on the card if your host shows one, and otherwise in the application itself"
const lastStepCannotBeSent = "The last step of this Flow is the user's alone, so it cannot be sent."
const canBeFurther =
  'What they do on it you learn only from what it reports, so it can be further along than this.'

/**
 * The question a user answers before an event the model sent is applied. Plain text, one paragraph
 *
 * It names every value of the event and all that the Flow shows, or the application's own words for that.
 * It starts with the title of the event, else with its name and that of the Flow. Undefined when that does not fit:
 * nobody can agree to a line they were not shown.
 */
export function describeConfirmation(
  { title, props, context }: Pick<FlowSnapshot, 'title' | 'props' | 'context'>,
  { type, ...payload }: UntypedEvent,
  schema: FlowDefinition['events'][string] | undefined,
  ownWords?: string,
): string | undefined {
  const inputSchema: JsonObjectSchema = schema
    ? toToolInputSchema(schema)
    : { type: 'object', properties: {} }
  const ownTitle = typeof inputSchema.title === 'string' ? inputSchema.title : ''
  // The question has a mark of its own, at its end
  const ownAct = ownTitle
    .replaceAll(/\s+/g, ' ')
    .replace(/[\s.?？]+$/, '')
    .trim()
  const act = ownAct || `Do "${eventLabel(type)}" in ${title}`
  const question = ask(
    payload,
    `${act}?`,
    (values) => `${act}, with ${values}?`,
    createWording(inputSchema),
  )
  if (ownWords?.trim()) return ifItFits(`${question} ${ownWords.trim()}`)
  const shown = [props, context]
    .map((values) => summarize(values, { showsEmpty: false }))
    .filter(Boolean)
    .join(', ')
  return ifItFits(shown ? `${question} It currently shows ${shown}.` : question)
}

/** The question before a Flow opens that opens another one at once, which can run a handler. Undefined when it does not fit */
export function describeOpening(
  { title, schema }: { title: string; schema: FlowDefinition['entities'] },
  entities: Record<string, unknown>,
): string | undefined {
  const warning = 'This can change something as soon as it opens.'
  return ifItFits(
    ask(
      entities,
      `Open ${title}? ${warning}`,
      (values) => `Open ${title}, with ${values}? ${warning}`,
      createWording(toToolInputSchema(schema)),
    ),
  )
}

/** The question with every value */
function ask(
  values: Record<string, unknown>,
  bare: string,
  withValues: (values: string) => string,
  wording: Wording,
): string {
  if (Object.keys(values).length === 0) return bare
  return withValues(summarize(values, { showsEmpty: true, wording }))
}

const ifItFits = (question: string): string | undefined =>
  question.length <= maximumQuestionLength ? question : undefined

export function paragraphs(parts: readonly (string | false | undefined)[]): string {
  return parts.filter(Boolean).join('\n\n')
}

const namesOf = (types: readonly string[]) => types.map((type) => `\`${type}\``).join(', ')

/** `CHANGE_SIZE(size, item?, index?)`. The full schema follows when a call gets it wrong */
function signatureOf(type: string, schema: FlowDefinition['events'][string] | undefined): string {
  if (!schema) return type
  const { properties, required = [] } = toToolInputSchema(schema)
  const names = Object.keys(properties)
  if (names.length === 0) return type
  return `${type}(${names.map((name) => (required.includes(name) ? name : `${name}?`)).join(', ')})`
}

function statusOf({ status, dismissReason }: FlowSnapshot): string {
  switch (status) {
    case 'active':
      return 'open'
    case 'done':
      return 'finished'
    case 'dismissed':
      return dismissReason ? `closed (${dismissReason})` : 'closed'
    default:
      return status satisfies never
  }
}

function stateName(state: StateValue): string {
  if (typeof state === 'string') return state
  return Object.entries(state)
    .map(([name, child]) => {
      const inner = child === undefined ? '' : stateName(child)
      return inner ? `${name}.${inner}` : name
    })
    .join(', ')
}

function describeContents(
  { output, context, props }: FlowSnapshot,
  heading = 'What the Flow shows',
): string | undefined {
  const parts = Object.entries({ output, context, props }).filter(
    ([name, value]) => value !== undefined && (name === 'output' || !isEmpty(value)),
  )
  if (parts.length === 0) return undefined
  const shown = parts.map(([name, value]) => [
    name,
    shorten(
      value,
      (candidate) =>
        json({ [name]: candidate }, 2).length <=
        maximumLengths[name as keyof typeof maximumLengths],
    ),
  ])
  const isCut = parts.some(([, value], index) => value !== shown[index]?.[1])
  return [
    isCut ? `${heading} (long parts are cut short):` : `${heading}:`,
    '```json',
    json(Object.fromEntries(shown), 2),
    '```',
  ].join('\n')
}

const ownText = (words: string | undefined): string | undefined =>
  closeFence(cut(words?.trim().replaceAll('<', '&lt;'))) || undefined

/** On one line, so that no part of it stands as a paragraph of the server's */
const ownSentence = (words: string | undefined): string | undefined =>
  cut(words && plain(words).trim()) || undefined

function cut(words = ''): string {
  const left = words.length - maximumOwnLength
  return left > 0 ? `${words.slice(0, maximumOwnLength)}... (${left} more characters)` : words
}

/** Ends a code block that was left open, or what follows would be part of it */
function closeFence(text: string): string {
  let open: string | undefined
  for (const line of text.split('\n')) {
    const [, fence, rest = ''] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? []
    if (!fence) continue
    if (!open) open = fence
    else if (fence.startsWith(open) && rest.trim() === '') open = undefined
  }
  return open ? `${text}\n${open}` : text
}

/** JSON that can hold no HTML and cannot end the code span it is in */
function json(value: unknown, indentation?: number): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value, undefined, indentation)
  return text.replaceAll('<', '\\u003c').replaceAll('`', '\\u0060')
}

function plain(text: string): string {
  return text.replaceAll(/\s+/g, ' ').replaceAll('<', '&lt;')
}

interface SummaryOptions {
  /** Whether a value that is empty is named as such, or left out */
  showsEmpty: boolean
  /** Names the fields as a sentence does: `order number "A1"` in place of `orderId: "A1"` */
  wording?: Wording
}

/** Names every value on one line. Texts are in quotes, so that none can pass for another field */
function summarize(value: unknown, options: SummaryOptions): string {
  if (isEmpty(value)) return options.showsEmpty ? '(empty)' : ''
  if (typeof value === 'string') return quote(value)
  const { wording } = options
  if (wording && typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value !== 'object' || value === null) return String(value)
  if (Array.isArray(value)) {
    return value
      .map((entry: unknown) => {
        const text = summarize(entry, { ...options, wording: wording?.ofEntries() })
        return text && Array.isArray(entry) ? `(${text})` : text
      })
      .filter(Boolean)
      .join('; ')
  }
  const labelOf = (name: string) =>
    wording?.nameOf(name) ?? (/^[\w-]+$/.test(name) ? name : quote(name))
  return Object.entries(value)
    .map(([name, child]) => {
      const text = summarize(child, { ...options, wording: wording?.of(name) })
      if (!text) return ''
      if (typeof child === 'object' && !isEmpty(child)) return `${labelOf(name)} (${text})`
      return wording ? `${labelOf(name)} ${text}` : `${labelOf(name)}: ${text}`
    })
    .filter(Boolean)
    .join(', ')
}

function isEmpty(value: unknown): boolean {
  if (typeof value === 'object' && value !== null) return Object.keys(value).length === 0
  return value === '' || value === null || value === undefined
}

function quote(text: string): string {
  return JSON.stringify(text.replaceAll(/\s+/g, ' '))
}
