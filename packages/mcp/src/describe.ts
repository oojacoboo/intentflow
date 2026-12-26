import {
  toolName,
  toToolInputSchema,
  type FlowDefinition,
  type FlowErrorPayload,
  type FlowSnapshot,
  type RecoveryAction,
  type SchemaIssue,
  type StateValue,
  type UntypedEvent,
} from '@intentflow/core'
import { createWording, type FlowRegistry, type Wording } from '@intentflow/server'
import { forModel } from './input-schema.ts'
import { shorten } from './shorten.ts'

/**
 * Characters of JSON a model gets to read of each part, because hosts cut off a result that is too long
 *
 * Each has its own limit, so that long props cannot push out how the Flow ended. The order is the one
 * in the text.
 */
const maximumLengths = { output: 8000, context: 8000, props: 16_000 }
/** The longest message Claude takes for a question to the user */
const maximumQuestionLength = 4000
/** What the Flow shows is only there to recognize it by */
const maximumShownLength = 1000
const shortenedText = 300

/** Writes what a model reads. Markdown, because no host renders HTML from the text of a result */
export type Describer = ReturnType<typeof createDescriber>

export function createDescriber(registry: FlowRegistry) {
  function describeInstance(snapshot: FlowSnapshot, threadHandle?: string): string {
    const { instanceId, title, state, status, followUp } = snapshot
    return paragraphs([
      `## ${plain(title)}`,
      [
        `- Status: ${statusOf(snapshot)}`,
        `- State: \`${json(stateName(state))}\``,
        `- instanceId: \`${instanceId}\``,
        threadHandle && `- thread: \`${threadHandle}\``,
      ]
        .filter(Boolean)
        .join('\n'),
      status === 'active' && describeEvents(snapshot),
      // One that was closed has handed what it came to on, to the Flow that opened it for example
      status === 'done' &&
        followUp &&
        registry.hasFlow(followUp.intentId) &&
        describeFollowUp(followUp),
      describeContents(snapshot),
    ])
  }

  function describeEvents({ intentId, events }: FlowSnapshot): string {
    if (events.length === 0) return 'The user can do nothing in this Flow right now.'
    const schemas = registry.getFlow(intentId)?.events ?? {}
    const lines = events.map((type) => {
      const schema = schemas[type]
      return schema
        ? `- \`${type}\` with the payload \`${json(forModel(toToolInputSchema(schema)))}\``
        : `- \`${type}\``
    })
    return `What the user can do next (events of this Flow):\n${lines.join('\n')}`
  }

  function describeFollowUp({
    intentId,
    label,
    entities,
  }: Pick<RecoveryAction, 'entities'> & { intentId: string; label?: string }): string {
    const title = label ?? registry.getFlow(intentId)?.meta.title ?? intentId
    const input = entities ? ` with \`${json(entities)}\`` : ''
    return `The user could go on with "${plain(title)}": \`${toolName(intentId)}\`${input}.`
  }

  function describeError(error: FlowErrorPayload): string {
    const issues = (error.details?.issues ?? []) as SchemaIssue[]
    const suggestions = (error.recovery ?? []).filter(
      (action): action is RecoveryAction & { intentId: string } =>
        action.intentId !== undefined && registry.hasFlow(action.intentId),
    )
    return paragraphs([
      `**${plain(error.message)}** (${error.code})`,
      issues.map(({ path, message }) => `- ${plain(path)}: ${plain(message)}`).join('\n'),
      ...suggestions.map(describeFollowUp),
      error.retryAfter !== undefined && `Try again in ${error.retryAfter} seconds.`,
    ])
  }

  return { describeInstance, describeError }
}

/**
 * The question a user answers before an event the model sent is applied. Plain text, one paragraph
 *
 * It names every value of the event; only long texts are cut short, and only when they have to be.
 * Undefined when the values do not fit even so: nobody can agree to what they were not shown.
 */
export function describeConfirmation(
  { title, props, context }: FlowSnapshot,
  { type, ...payload }: UntypedEvent,
  schema: FlowDefinition['events'][string] | undefined,
): string | undefined {
  const act = `Do "${toWords(type)}" in ${title}`
  const question = ask(
    payload,
    `${act}?`,
    (values) => `${act}, with ${values}?`,
    createWording(schema ? toToolInputSchema(schema) : { type: 'object', properties: {} }),
  )
  if (question === undefined) return undefined

  const shown = summarize(
    { ...props, ...context },
    { maximumText: shortenedText, showsEmpty: false },
  )
  const isCut = shown.length > maximumShownLength
  const reminder = ` It currently shows ${isCut ? `${shown.slice(0, maximumShownLength)}...` : shown}.`
  return shown && question.length + reminder.length <= maximumQuestionLength
    ? question + reminder
    : question
}

/** The question before a Flow opens that opens another one at once, which can run a handler */
export function describeOpening(
  { title, schema }: { title: string; schema: FlowDefinition['entities'] },
  entities: Record<string, unknown>,
): string | undefined {
  const warning = 'This can change something as soon as it opens.'
  return ask(
    entities,
    `Open ${title}? ${warning}`,
    (values) => `Open ${title}, with ${values}? ${warning}`,
    createWording(toToolInputSchema(schema)),
  )
}

/** The question with every value; undefined when it is too long */
function ask(
  values: Record<string, unknown>,
  bare: string,
  withValues: (values: string) => string,
  wording: Wording,
): string | undefined {
  if (Object.keys(values).length === 0) return bare
  return [Infinity, shortenedText]
    .map((maximumText) => withValues(summarize(values, { maximumText, showsEmpty: true, wording })))
    .find(({ length }) => length <= maximumQuestionLength)
}

export function paragraphs(parts: readonly (string | false | undefined)[]): string {
  return parts.filter(Boolean).join('\n\n')
}

/** `SELECT_PAYMENT` as a user would read it: Select Payment */
export function toWords(eventType: string): string {
  return eventType
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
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

function describeContents({ output, context, props }: FlowSnapshot): string | undefined {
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
    isCut ? 'What the Flow shows (long parts are cut short):' : 'What the Flow shows:',
    '```json',
    json(Object.fromEntries(shown), 2),
    '```',
  ].join('\n')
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
  /** Characters shown of each text */
  maximumText: number
  /** Whether a value that is empty is named as such, or left out */
  showsEmpty: boolean
  /** Names the fields as a sentence does: `order number "A1"` in place of `orderId: "A1"` */
  wording?: Wording
}

/** Names every value on one line. Texts are in quotes, so that none can pass for another field */
function summarize(value: unknown, options: SummaryOptions): string {
  if (isEmpty(value)) return options.showsEmpty ? '(empty)' : ''
  if (typeof value === 'string') return quote(value, options.maximumText)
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
    wording?.nameOf(name) ?? (/^[\w-]+$/.test(name) ? name : quote(name, Infinity))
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

function quote(text: string, maximumLength: number): string {
  const line = text.replaceAll(/\s+/g, ' ')
  return line.length > maximumLength
    ? `${JSON.stringify(`${line.slice(0, maximumLength)}...`)} (${line.length} characters)`
    : JSON.stringify(line)
}
