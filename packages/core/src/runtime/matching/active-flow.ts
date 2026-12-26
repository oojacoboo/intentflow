import { hasListOfObjects, readLeftOver, readPayload } from './entities.ts'
import { askToDoNow, notPossibleNow, openingAnswer } from './questions.ts'
import {
  identifierWords,
  isAmountWord,
  isFiller,
  isPronoun,
  tokenize,
  withoutPhrase,
  words,
} from './text.ts'
import type {
  ActiveFlow,
  ActiveFlowEvent,
  IntentCandidate,
  MatchInput,
  MatchResult,
} from './types.ts'

type Action = Extract<MatchResult, { type: 'event' | 'dismiss' }>

/** What the user may want the active Flow to do */
export type ActiveFlowMatch = Action & { confidence: number }

type Reply = 'confirm' | 'cancel' | 'retry'

/** What people say to a Flow that waits for an answer, longest first so "place it" is not cut short */
const phrases = (
  [
    [
      'confirm',
      'confirm|yes|yeah|yep|yup|ok|okay|sure|correct|perfect|submit|approve|pay|checkout',
    ],
    [
      'confirm',
      'check out|go ahead|do it|send it|buy it|looks good|sounds good|that is right|that right',
    ],
    ['confirm', 'place it|place order|place the order|place my order|place this order'],
    ['confirm', 'order it|order that|order this|order now'],
    ['cancel', 'cancel|no|nope|stop|quit|exit|close|dismiss|nevermind|never mind'],
    ['cancel', 'forget it|forget that|forget about it|go back'],
    ['retry', 'retry|try again|try it again|one more time'],
  ] as [Reply, string][]
)
  .flatMap(([reply, list]) => list.split('|').map((phrase) => ({ reply, phrase: words(phrase) })))
  .sort((first, second) => second.phrase.length - first.phrase.length)

/** First words of the events that carry out a reply, best first */
const eventsFor: Record<Reply, string[]> = {
  confirm: words(
    'confirm submit accept approve place checkout pay buy yes ok agree finish complete',
  ),
  cancel: words('cancel close dismiss abort decline reject no keep quit stop back'),
  retry: words('retry again'),
}

/** Replies that say what to do. "Yes" and "looks good" only answer what came last */
const explicitReply =
  /^(?:confirm|submit|approve|pay|checkout|check out|buy it|place .+|order .+|cancel|retry|try .+)$/

/** Replies that buy something, which is no answer to "Cancel this order?" */
const purchase = /^(?:pay|checkout|check out|buy it|place .+|order .+)$/

/** First words of the events that give up more than the Flow they are in, such as `CANCEL_ORDER` */
const abandoning = new Set(words('cancel abort stop quit exit close'))

/** Words that close the whole Flow, where "go back" and "no" may leave one step of it */
const closing = new Set(words('close dismiss exit quit'))

/** First words of the events that set something to the value in their payload */
const changing = new Set(words('change set update select choose pick switch edit adjust'))
/** Of those that destroy something, so its name alone is not enough */
const removing = new Set(words('remove delete drop clear discard'))

/** Other ways to say the first word of an event */
const synonyms: Record<string, RegExp> = {
  add: /\b(?:add|include)\b/,
  remove: /\b(?:remove|delete|drop|get rid of)\b|\btake\b.*\b(?:off|out|away)\b/,
}

/** "A latte to take away" takes nothing out of the order, where "to take away the latte" does */
const takeaway = /\bto take (?:out|away)\b(?! (?:the|my|that|this|it)\b)/

/** "Make it a small": about what is there, not something more */
const correction =
  /\b(?:actually|instead|rather|change|switch|swap|make (?:it|that|them|the|this|those|these|my|both))\b/
const correctionWords = new Set(words('change switch swap'))
const additionWords = new Set(words('add another more also too plus'))

/** An action can be a payment: one that is only mentioned is never taken */
const unsure = 0.3

/** Words that turn a named action into a refusal, a condition or a question */
const hedges = new Set(
  words(`no not dont never without before until unless if or whether did
    how what when where why which who`),
)

/** Those that take something out of a request: what comes with them is more than how it was said */
const exclusions = new Set(words('no not dont never without before until unless'))
const isHedgeWord = (word: string) => hedges.has(word) || word === 'yet'

/** How a question starts, as `words` spells it: "what", "should I", "so is that", but not "can you" */
const questionStart = new RegExp(
  [
    '^(?:(?:and|but|hello|hey|hi|oh|ok|okay|please|so|well|yeah|yes) )*',
    '(?:what|how|which|when|where|why|who|am|are|is|was|doe|did|may|might|shall|should',
    '|(?:do|can|could|will|would) (?:i|they|we)|do you',
    '|(?:can|could|will|would) (?:it|that|the|this))\\b',
  ].join(''),
)

/** "Can I get a croissant?" is how people order, not a question */
const politeRequest =
  /^(?:(?:and|hello|hey|hi|oh|ok|okay|please|so|well|yeah|yes) )*(?:can|could|may) (?:i|we) (?:also |just |please )*(?:get|have|add|order|buy|try|take)\b/

/** Whether a message asks something, by how it starts. "Can I order a latte?" is a request */
export function isQuestion(text: string): boolean {
  const said = words(text).join(' ')
  return questionStart.test(said) && !politeRequest.test(said)
}

function isHedged(text: string, said: string[], rest: string[]): boolean {
  return (
    /[?\uFF1F]/.test(text) ||
    questionStart.test(said.join(' ')) ||
    rest.some((word) => hedges.has(word))
  )
}

function isUnsure({ confidence }: ActiveFlowMatch): boolean {
  return confidence < 0.5
}

const refusalOf = (action: Action, activeFlow: ActiveFlow) =>
  action.type === 'event' ? activeFlow.refusalOf?.(action.event) : undefined

/** Whether the Flow does not take an event now. What is wrong with the values alone, the user can be told */
function isRefused(action: Action, activeFlow: ActiveFlow): boolean {
  const code = refusalOf(action, activeFlow)
  return code !== undefined && code !== 'INVALID_PAYLOAD'
}

function isRemoving(action: Action): boolean {
  return action.type === 'event' && removing.has(identifierWords(action.event.type)[0] ?? '')
}

/** What a message says about one of the open Flows */
export interface OpenFlowMatch {
  flow: ActiveFlow
  /** Best first */
  matches: ActiveFlowMatch[]
  /** What the words fit best, when nothing is left because the Flow does not take it now */
  refused?: ActiveFlowMatch
}

/** Finds the open Flow that a message is about: the active one, unless its words fit another better */
export function matchOpenFlows(
  text: string,
  activeFlow: ActiveFlow,
  otherFlows: ActiveFlow[] = [],
): OpenFlowMatch {
  const all = [
    matchActiveFlow(text, activeFlow),
    ...otherFlows.map((flow) => matchActiveFlow(text, flow, false)),
  ]
  const confidenceOf = ({ matches }: OpenFlowMatch) => matches[0]?.confidence ?? 0
  const best = all.reduce((first, other) =>
    confidenceOf(other) > confidenceOf(first) ? other : first,
  )
  const [match] = best.matches
  if (match && !isUnsure(match)) return best
  // "Remove the latte" is about the order that has none, not about choosing one in the menu
  const refusing = all.find(
    ({ refused }) => refused && (!match || (isRemoving(refused) && !best.matches.some(isRemoving))),
  )
  return refusing ?? best
}

/** Reads a message as something that an open Flow does now: one of its events, or closing it. Best first */
export function matchActiveFlow(
  text: string,
  activeFlow: ActiveFlow,
  isLatest = true,
): OpenFlowMatch {
  const said = words(text)
  const isAbout = aboutFlow(activeFlow)
  const named = activeFlow.events.flatMap((event) => matchEvent(text, said, event, isAbout) ?? [])
  const reply = matchReply(text, said, activeFlow, isAbout, isLatest)
  const found = reply ? [...named, reply] : named
  const isPossible = (match: ActiveFlowMatch) => !isRefused(match, activeFlow)

  const [meant] = rank(found, text, activeFlow)
  const isMeantRefused = meant !== undefined && !isUnsure(meant) && !isPossible(meant)
  // What is left of "remove the latte" is an event that adds one
  const removal = found.find((match) => isRemoving(match) && !isPossible(match))
  const left = found.filter((match) => isPossible(match) && (!removal || isRemoving(match)))
  const matches = rank(left, text, activeFlow)
    // "Add honey to the latte" adds no latte to an order without one
    .map((match) => (isMeantRefused ? { ...match, confidence: unsure } : match))
    // What the user is offered has to work
    .filter((match) => !isUnsure(match) || refusalOf(match, activeFlow) === undefined)
  const refused = matches.length === 0 ? (removal ?? meant) : undefined
  return { flow: activeFlow, matches, ...(refused && { refused }) }
}

function rank(matches: ActiveFlowMatch[], text: string, activeFlow: ActiveFlow): ActiveFlowMatch[] {
  const amounts = matches.filter((match) => !isUnsure(match) && isBareAmount(match))
  const clear = matches.map((match) =>
    // "Make it two" could be about the guests or the nights
    amounts.length > 1 && amounts.includes(match) ? { ...match, confidence: unsure } : match,
  )
  return breakTie(clear.sort(byConfidence), text, activeFlow)
}

const byConfidence = (first: ActiveFlowMatch, second: ActiveFlowMatch) =>
  second.confidence - first.confidence

/**
 * Decides between events that fit equally well, or makes a question of them
 *
 * One that leaves nothing out wins. Then "a latte" means something new, for the event that takes a list
 * of things, and "the latte" means what is there, for the other.
 */
function breakTie(
  matches: ActiveFlowMatch[],
  text: string,
  activeFlow: ActiveFlow,
): ActiveFlowMatch[] {
  const [best] = matches
  // Nothing weighs more than a reply or the exact name of an event
  if (!best || isUnsure(best) || best.confidence === 1) return matches
  const equal = matches.filter(
    ({ type, confidence }) => type === 'event' && confidence === best.confidence,
  )
  if (equal.length < 2) return matches
  const whole = equal.filter((match) => match.type === 'event' && !match.unmatched)
  const fitting = whole.length > 0 ? whole : equal
  // Whichever it is, the user reads what is wrong with its values
  if (fitting.every((match) => refusalOf(match, activeFlow) !== undefined)) return matches
  const isNew = asksForNew(text, activeFlow)
  const meant =
    fitting.length > 1 ? fitting.filter((match) => takesNew(match, activeFlow) === isNew) : fitting
  if (meant.length === 1) return [...meant, ...matches.filter((match) => match !== meant[0])]
  return matches
    .map((match) => (fitting.includes(match) ? { ...match, confidence: unsure } : match))
    .sort(byConfidence)
}

function takesNew(match: ActiveFlowMatch, { events }: ActiveFlow): boolean {
  const schema =
    match.type === 'event' && events.find(({ type }) => type === match.event.type)?.inputSchema
  return schema ? hasListOfObjects(schema) : false
}

/** Whether the articles speak of something new or of what is there; undefined when they do not tell */
function asksForNew(text: string, activeFlow: ActiveFlow): boolean | undefined {
  const tokens = tokenize(text)
  const said = tokens.map((token) => token.text)
  const subject = subjectOf(activeFlow)
  // "Add a mocha to my order" says nothing about the mocha with "my"
  const articles = tokens.filter(({ position }) => !subject.includes(said[position + 1] ?? ''))
  const isNew = articles.some(
    ({ text: word, number, position }) =>
      /^(?:a|an|another)$/.test(word) || (number !== undefined && !isPronoun(said, position)),
  )
  const isThere = articles.some(({ text: word }) => /^(?:the|my|it)$/.test(word))
  return isNew === isThere ? undefined : isNew
}

/** Whether a message only declines, so that it asks for nothing either */
export function isRefusal(text: string): boolean {
  const { replies, rest } = readReplies(words(text))
  return (
    replies.length > 0 &&
    replies.every(({ reply, phrase }) => reply === 'cancel' && phrase[0] !== 'cancel') &&
    rest.every(isFiller)
  )
}

/**
 * The part of a message to look for other intents in: all of it, unless it only mentions an action
 *
 * "Do not place the order" resembles a request to order something, so without what is about the
 * active Flow. Empty when nothing else was said.
 */
export function otherRequest(
  text: string,
  activeFlow: ActiveFlow,
  [match, ...others]: ActiveFlowMatch[],
): string {
  if (!match || !isUnsure(match)) return text
  const isAbout = aboutFlow(activeFlow)
  const names = [match, ...others].flatMap((mentioned) =>
    mentioned.type === 'event' ? identifierWords(mentioned.event.type) : [],
  )
  return readReplies(words(text))
    .rest.filter((word) => !isAbout(word) && !hedges.has(word) && !names.includes(word))
    .join(' ')
}

/**
 * Chooses between acting on an open Flow and starting another one
 *
 * An action the user only mentioned becomes a question, unless the message also asks for another
 * Flow. Asking for a Flow that is already open is no such request: starting a second one would leave
 * the user with two, so that is a question as well. What the open Flow does not take now is no reason
 * to start a second one either, and the user reads that it is not possible.
 */
export function settle(
  { flow, matches, refused }: OpenFlowMatch,
  candidates: IntentCandidate[],
  { activeFlow, otherFlows = [], tools }: Pick<MatchInput, 'activeFlow' | 'otherFlows' | 'tools'>,
): MatchResult {
  const [match] = matches
  const [best, second] = candidates
  const other: MatchResult = { type: 'candidates', candidates }
  const openFlow = best && findOpen(best.intentId, [flow, activeFlow ?? flow, ...otherFlows])

  if (match && !isUnsure(match)) {
    const isBetter = openFlow !== undefined || match.confidence >= (best?.confidence ?? 0)
    if (!isBetter) return other
    return match.type === 'event' && flow !== activeFlow
      ? { ...match, instanceId: flow.instanceId }
      : match
  }
  const isWanted = best !== undefined && best.confidence >= 0.5
  if (isWanted && (!openFlow || openFlow.isReplaceable)) return other
  if (match) return { type: 'clarify', clarify: askToDoNow(flow.title, matches) }
  if (refused && (isWanted || !isUnsure(refused))) {
    return { type: 'reply', text: notPossibleNow(flow.title) }
  }
  const isClear = !second || !best || best.confidence - second.confidence > 0.1
  const tool = tools.find(({ intentId }) => intentId === best?.intentId)
  if (!isWanted || !openFlow || !isClear || !tool) return other
  const { title, inputSchema } = tool
  return {
    type: 'clarify',
    clarify: {
      message: `${openFlow.title} is already open. Do you want to start another one?`,
      options: [openingAnswer({ ...best, title, inputSchema }, 'Start Another')],
    },
  }
}

function findOpen(
  intentId: string,
  flows: ActiveFlow[],
): Pick<ActiveFlow, 'title' | 'isReplaceable'> | undefined {
  return flows
    .flatMap(({ parent, ...flow }) =>
      parent ? [flow, { ...parent, isReplaceable: false }] : [flow],
    )
    .find((open) => open.intentId === intentId)
}

/** What follows "never mind, ...": a request of its own, not one about the Flow that is given up */
export function requestAfterDismissal(text: string, activeFlow: ActiveFlow): string | undefined {
  const match =
    /^(?:oh\b[\s,]*)?(?:never\s?mind|forget it|forget that|cancel that)\b[\s,.;:!-]*(.*)$/is.exec(
      text.trim(),
    )
  const request = match?.[1] ?? ''
  return words(request).every(aboutFlow(activeFlow)) ? undefined : request
}

/** Tells the words that add nothing while this Flow is open: its own name, and fillers */
function aboutFlow({ title, intentId }: ActiveFlow): (word: string) => boolean {
  const subject = subjectOf({ title, intentId })
  return (word) => isFiller(word) || subject.includes(word)
}

function subjectOf({ title, intentId }: Pick<ActiveFlow, 'title' | 'intentId'>): string[] {
  return [...words(title), ...identifierWords(intentId)]
}

/** Reads "yes", "cancel it" or "try again" */
function matchReply(
  text: string,
  said: string[],
  activeFlow: ActiveFlow,
  isAbout: (word: string) => boolean,
  isLatest: boolean,
): ActiveFlowMatch | undefined {
  const { dismissable } = activeFlow
  const events = activeFlow.events.filter(
    ({ type }) => !isRefused({ type: 'event', event: { type } }, activeFlow),
  )
  const { replies, rest } = readReplies(said)
  const refusals = replies.filter(({ reply }) => reply === 'cancel')
  // Inside a "Cancel Order" Flow, "cancel" is what the user came to confirm
  const isCancelling =
    !isHedged(text, said, rest) &&
    subjectOf(activeFlow).includes('cancel') &&
    refusals.length === 1 &&
    refusals[0]?.phrase.join(' ') === 'cancel'
  // "Ok, cancel" is clear; "no, go ahead" is not
  const isContradiction =
    !isCancelling &&
    refusals.length > 0 &&
    replies.some(({ reply, phrase }) => reply === 'confirm' && !isAssent(phrase))
  const hedged = isContradiction || isHedged(text, said, rest)
  const given = new Set(
    replies.map(({ reply }) => (isCancelling && reply === 'cancel' ? 'confirm' : reply)),
  )

  const reply = (['cancel', 'retry', 'confirm'] as const).find((candidate) => given.has(candidate))
  if (!reply || (!hedged && !rest.every(isAbout))) return undefined
  const confidence = hedged ? unsure : 1
  const spoken = replies
    .filter((other) => other.reply === reply)
    .map(({ phrase }) => phrase.join(' '))
  const subject = subjectOf(activeFlow)
  if (
    reply === 'confirm' &&
    subject.includes('cancel') &&
    spoken.some((phrase) => purchase.test(phrase))
  ) {
    return undefined
  }
  if (!isLatest) {
    const isNamed = reply !== 'cancel' || rest.some((word) => subject.includes(word))
    if (!isNamed || !spoken.some((phrase) => explicitReply.test(phrase))) return undefined
  }
  const isClosing = reply === 'cancel' && dismissable && said.some((word) => closing.has(word))
  const type = eventFor(reply, events, said, isClosing)
  if (type !== undefined) {
    const left = tokenize(text).filter((token) => rest.includes(token.text))
    const leftOver = hedged ? leftByHedge({ rest: left, surplus: new Set() }, isAbout) : {}
    return { type: 'event', event: { type }, confidence, ...leftOver }
  }
  return isLatest && reply === 'cancel' && dismissable ? { type: 'dismiss', confidence } : undefined
}

/** Whether a phrase only agrees with what follows it */
function isAssent([word = '']: string[]): boolean {
  return /^(?:yes|yeah|yep|yup|ok|okay|sure)$/.test(word)
}

function readReplies(said: string[]): { replies: typeof phrases; rest: string[] } {
  const replies: typeof phrases = []
  let rest = said
  for (const candidate of phrases) {
    const others = withoutPhrase(rest, candidate.phrase)
    if (!others) continue
    replies.push(candidate)
    rest = others
  }
  return { replies, rest }
}

function needsPayload({ inputSchema }: ActiveFlowEvent): boolean {
  return (inputSchema?.required?.length ?? 0) > 0
}

function eventFor(
  reply: Reply,
  events: ActiveFlowEvent[],
  said: string[],
  isClosing: boolean,
): string | undefined {
  const bare = events.filter((event) => !needsPayload(event) && isMeant(event, said))
  for (const word of eventsFor[reply]) {
    if (isClosing && word === 'back') continue
    const event = bare.find(({ type }) => identifierWords(type)[0] === word)
    if (event) return event.type
  }
  return undefined
}

/** `CANCEL_ORDER` cancels the order, which "no" and "close this" do not ask for */
function isMeant({ type }: ActiveFlowEvent, said: string[]): boolean {
  const [verb = '', ...object] = identifierWords(type)
  if (object.length === 0 || !abandoning.has(verb)) return true
  if (verb === 'cancel' && said.includes(verb)) return true
  return (
    (said.includes(verb) || said.includes('stop')) && object.every((word) => said.includes(word))
  )
}

/** An event the user named ("refresh", "add another item") or whose payload they gave ("make it large") */
function matchEvent(
  text: string,
  said: string[],
  event: ActiveFlowEvent,
  isAbout: (word: string) => boolean,
): ActiveFlowMatch | undefined {
  const { type, inputSchema } = event
  const {
    entities: payload,
    rest: unread,
    surplus,
  } = inputSchema
    ? readPayload(text, inputSchema)
    : { entities: {}, rest: tokenize(text), surplus: new Set<number>() }
  const isComplete = (inputSchema?.required ?? []).every((field) => Object.hasOwn(payload, field))
  if (!isComplete) return undefined

  const message = said.join(' ').replace(takeaway, '')
  const name = identifierWords(type)
  const [verb = ''] = name
  const isNamed = name.length > 0 && name.every((word) => said.includes(word))
  const isVerbSaid = synonyms[verb]?.test(message) ?? said.includes(verb)
  const isChange = changing.has(verb)
  const values = needsPayload(event) ? Object.values(payload) : []
  const isChosen = values.some((value) => isText(value))
  // A bare number or a flag says too little about any other event
  const isAmount = isChange && values.some((value) => typeof value === 'number')
  if (!isNamed && !isChosen && !isAmount) return undefined
  if (!isNamed && !isVerbSaid && removing.has(verb)) return undefined

  const action = { type: 'event', event: { ...payload, type } } as const
  // Its exact name means this event, even when a word in it is also a common reply
  if (name.length > 1 && message === name.join(' ')) return { ...action, confidence: 1 }

  const verbWords = isVerbSaid ? (synonyms[verb]?.exec(message)?.[0].split(' ') ?? [verb]) : []
  const isName = (word: string) => (isNamed && name.includes(word)) || verbWords.includes(word)
  const rest = unread.filter((token) => !isName(token.text))
  const others = rest.map((token) => token.text)
  // "One more" is not one, and nothing here knows how many there are
  if (!isNamed && !isChosen && others.some(isAmountWord)) return undefined
  const isAsked =
    isChosen &&
    politeRequest.test(message) &&
    !others.some((word) => hedges.has(word) && !isFiller(word))
  if (!isAsked && isHedged(text, others, others)) {
    return { ...action, confidence: unsure, ...leftByHedge({ rest, surplus }, isAbout) }
  }

  const isAdding = verb === 'add'
  const isCorrection = correction.test(message)
  const isExpected = (word: string) =>
    isAbout(word) ||
    (isChange && correctionWords.has(word)) ||
    ((isNamed || isAdding) && additionWords.has(word))
  if (rest.every(({ text: word, position }) => isExpected(word) && !surplus.has(position))) {
    if (isNamed) return { ...action, confidence: 0.95 }
    if (isVerbSaid) return { ...action, confidence: 0.9 }
    // "A mocha instead" is not one more, and "another large" is
    if (isAdding && isCorrection) return { ...action, confidence: unsure }
    if (isChange) return { ...action, confidence: isCorrection ? 0.75 : 0.65 }
    return { ...action, confidence: 0.7 }
  }
  const unmatched = readLeftOver({ rest, surplus }, isExpected)
  return {
    ...action,
    confidence: isVerbSaid ? 0.9 : unsure,
    ...(unmatched.length > 0 && { unmatched }),
  }
}

/** What a request with "without" or "not" in it says besides, for the question that is made of it */
function leftByHedge(
  extraction: Parameters<typeof readLeftOver>[0],
  isAbout: (word: string) => boolean,
): { unmatched?: string[] } {
  if (!extraction.rest.some(({ text }) => exclusions.has(text))) return {}
  const unmatched = readLeftOver(extraction, (word) => isAbout(word) || isHedgeWord(word))
  return unmatched.length > 0 ? { unmatched } : {}
}

/** Whether nothing but a number says which event this is */
function isBareAmount(match: ActiveFlowMatch): boolean {
  return (
    match.type === 'event' &&
    match.confidence < 0.9 &&
    !Object.entries(match.event).some(([field, value]) => field !== 'type' && isText(value))
  )
}

function isText(value: unknown): boolean {
  return typeof value === 'string' || Array.isArray(value)
}
