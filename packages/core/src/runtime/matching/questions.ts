import type { ClarifyOption, ClarifyPayload, JsonObjectSchema } from '../../index.ts'
import { describeValues } from '../agent/wording.ts'
import { eventLabel } from '../event-label.ts'
import { inQuotes } from '../reading.ts'
import { identifierWords } from './text.ts'
import type { MatchResult } from './types.ts'

type Action = Extract<MatchResult, { type: 'event' | 'dismiss' }>

/** A Flow that an answer can open */
export interface AnswerFlow {
  intentId: string
  title: string
  inputSchema: JsonObjectSchema
  entities?: Record<string, unknown>
  /** What the user asked for and it would leave out */
  unmatched?: readonly string[]
  /** What it does, for an answer that would open it without anything */
  about?: string
}

const maximumOptions = 3
const maximumAlternatives = 2

const doNotKnow = (unmatched: readonly string[]) =>
  `I do not know what to do with ${inQuotes(unmatched)}`

/** What was asked for has no place in the Flow. `likeliest` counts when nothing at all was read for it */
export function askAboutUnmatched(
  flow: AnswerFlow,
  unmatched: readonly string[],
  { likeliest, alternatives }: { likeliest: AnswerFlow[]; alternatives: AnswerFlow[] },
): ClarifyPayload {
  if (Object.keys(flow.entities ?? {}).length === 0) {
    return {
      message: `${doNotKnow(unmatched)}. Is one of these what you want?`,
      options: answersFor(likeliest, unmatched),
    }
  }
  return {
    message: `${doNotKnow(unmatched)}. Do you want to go on without it?`,
    options: [
      openingAnswer({ ...flow, unmatched: [] }, 'Go On Without It'),
      ...alternatives.slice(0, maximumAlternatives).map((other) => openingAnswer(other)),
    ],
  }
}

/** Several Flows are equally likely */
export function askWhich(flows: AnswerFlow[]): ClarifyPayload {
  const unmatched = sharedOf(flows.slice(0, maximumOptions).map((flow) => flow.unmatched ?? []))
  return {
    message: `${unmatched.length > 0 ? `${doNotKnow(unmatched)}. ` : ''}Which of these do you mean?`,
    options: answersFor(flows, unmatched),
  }
}

/** It is not sure that a Flow, or one of several, is to open at all */
export function askToOpen(flows: AnswerFlow[]): ClarifyPayload {
  const [first, ...others] = flows
  return {
    message:
      first && others.length === 0
        ? `Do you want to open ${first.title}?`
        : 'Is one of these what you want?',
    options: answersFor(flows, []),
  }
}

/** Something of what was asked for has no place in the event */
export const askAboutEvent = (
  title: string,
  action: Action,
  unmatched: readonly string[],
): ClarifyPayload => ({
  message: `${doNotKnow(unmatched)}, so I have not changed anything in ${title}. Do you want to go on without it?`,
  options: [offerOf(action)],
})

export const askToDo = (title: string, action: Action): ClarifyPayload => ({
  message: `Do you want to do this in ${title}?`,
  options: [describeOffer(action)],
})

/** The user only mentioned something that an open Flow could do, in one way or in several */
export function askToDoNow(title: string, actions: Action[]): ClarifyPayload {
  const distinct = new Map(actions.map((action) => [offerOf(action).text, action]))
  const offered = [...distinct.values()].slice(0, maximumOptions)
  const unmatched = sharedOf(offered.map(leftOutOf))
  const question =
    offered.length > 1 ? 'Which of these do you want?' : 'Do you want to do this now?'
  const nothingChanged = `I have not changed anything in ${title}. ${question}`
  return {
    message:
      unmatched.length > 0 ? `${doNotKnow(unmatched)}, so ${nothingChanged}` : nothingChanged,
    options: offered.map((action) =>
      describeOffer(action, unmatched.length > 0 ? [] : leftOutOf(action)),
    ),
  }
}

/** An open Flow does not take what the user meant */
export const notPossibleNow = (title: string): string =>
  `That is not possible in ${title} as it is now, so I have not changed anything.`

/** Makes every answer that opens a Flow close the open one with it */
export function replacing(clarify: ClarifyPayload, replaces: string): ClarifyPayload {
  if (!clarify.options) return clarify
  return {
    ...clarify,
    options: clarify.options.map((option) =>
      option.intentId === undefined ? option : { ...option, replaces },
    ),
  }
}

const leftOutOf = (action: Action): readonly string[] =>
  (action.type === 'event' && action.unmatched) || []

/** What every answer leaves out, so that the question can say it */
function sharedOf([first = [], ...others]: (readonly string[])[]): readonly string[] {
  return others.every((other) => isSameList(other, first)) ? first : []
}

/** The offer of an action, which says what it leaves out */
function describeOffer(action: Action, unmatched = leftOutOf(action)): ClarifyOption {
  const { label, text } = offerOf(action)
  return { label, ...(unmatched.length > 0 && { description: without(unmatched) }), text }
}

const without = (unmatched: readonly string[]) => `Without ${inQuotes(unmatched)}`

/** `named` is what the question says already */
const answersFor = (flows: AnswerFlow[], named: readonly string[]): ClarifyOption[] =>
  flows
    .slice(0, maximumOptions)
    .map(({ unmatched = [], ...flow }) =>
      openingAnswer({ ...flow, unmatched: isSameList(unmatched, named) ? [] : unmatched }),
    )

/** Says what a press opens and what it leaves out, because the words may have been read wrongly */
export function openingAnswer(flow: AnswerFlow, label = flow.title): ClarifyOption {
  const { intentId, title, inputSchema, entities = {}, unmatched = [], about } = flow
  const values = describeValues(entities, inputSchema)
  const named = label === title ? about : title
  const opened = values ? `${title}, with ${values}` : named
  const description =
    unmatched.length > 0
      ? [opened?.replace(/\.$/, ''), without(unmatched)].filter(Boolean).join('. ')
      : opened
  return {
    label,
    ...(description && { description }),
    intentId,
    ...(values && { entities }),
  }
}

const isSameList = (first: readonly string[] = [], second: readonly string[] = []) =>
  first.length === second.length && first.every((entry, index) => entry === second[index])

/** The words that make the keyword matcher take the action, for a client to send back */
export function offerOf(action: Action): { label: string; text: string } {
  if (action.type === 'dismiss') return { label: 'Close', text: 'close' }
  const { type, ...payload } = action.event
  const values = Object.entries(payload).flatMap(([field, value]) => {
    if (typeof value === 'string') return [identifierWords(value).join(' ')]
    // Joined by the word that keeps them apart when the text comes back
    if (Array.isArray(value)) return [value.map(describeEntry).join(' and ')]
    const name = identifierWords(field).join(' ')
    if (typeof value === 'boolean') return value ? name : `no ${name}`
    return `${name} ${String(value)}`
  })
  const label = eventLabel(type)
  return {
    label: values.length > 0 ? `${label}: ${values.join(', ')}` : label,
    text: [...identifierWords(type), ...values].join(' '),
  }
}

function describeEntry(entry: unknown): string {
  const values = typeof entry === 'object' && entry !== null ? Object.values(entry) : [entry]
  return values.map((value) => identifierWords(String(value)).join(' ')).join(' ')
}
