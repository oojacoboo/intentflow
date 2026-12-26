import type { JsonObjectSchema } from '../../index.ts'
import type { ToolDefinition } from '../registry.ts'
import {
  identifierWords,
  indexOfPhrase,
  isFiller,
  isPronoun,
  tokenize,
  words,
  type Token,
} from './text.ts'
import type { IntentCandidate } from './types.ts'

interface PropertySchema {
  type?: string
  const?: unknown
  enum?: unknown[]
  examples?: unknown[]
  items?: PropertySchema
  properties?: Record<string, unknown>
  required?: string[]
  anyOf?: PropertySchema[]
  oneOf?: PropertySchema[]
  $ref?: string
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
}

interface Utterance {
  tokens: Token[]
  words: string[]
  /** Positions already used by an entity, so one word fills one field */
  used: Set<number>
  /** Positions that say which field is meant, such as "guests" in "3 guests" */
  naming: Set<number>
  /** Positions of the values that a field has no room for, such as the second size of one cup */
  surplus: Set<number>
}

export interface Extraction {
  entities: Record<string, unknown>
  /** The words that no entity was read from, in their order */
  rest: Token[]
  /** Where among them a value stands that its field has no room for */
  surplus: ReadonlySet<number>
}

/**
 * Finds the entities that a JSON Schema asks for in what the user said, without a model
 *
 * It finds enum values, the listed `examples` of a string, numbers and booleans, and lists of objects
 * that each have a required enum value. Any other string is left out, because nothing tells where it
 * starts and ends.
 */
export function extractEntities(text: string, schema: JsonObjectSchema): Record<string, unknown> {
  return readEntities(text, schema).entities
}

/** The same, with what else the user said */
export function readEntities(text: string, schema: JsonObjectSchema): Extraction {
  return read(text, schema, false)
}

/**
 * Reads the payload of an event
 *
 * A number nobody named belongs to the field the event needs, and stays when it is out of range, so
 * that the user can be told the limit.
 */
export function readPayload(text: string, schema: JsonObjectSchema): Extraction {
  return read(text, schema, true)
}

/** The entities for a Flow, and what else the message asks for, in the words of the user */
export function readRequest(
  text: string,
  { inputSchema, title, intentId, keywords, examples }: ToolDefinition,
): Pick<IntentCandidate, 'entities' | 'unmatched'> {
  const { entities, rest, surplus } = readEntities(text, inputSchema)
  const said = words(text)
  // The intent stands behind its own examples as a whole
  if (examples.some((example) => words(example).join(' ') === said.join(' '))) return { entities }

  const names = new Set([...words(title), ...identifierWords(intentId)])
  const inPhrase = new Set(keywords.flatMap((keyword) => positionsOf(said, words(keyword))))
  const inExamples = new Set(
    examples.flatMap((example) => readEntities(example, inputSchema).rest.map(textOf)),
  )
  const hasChoices = readableChoices(inputSchema, inputSchema).length > 0
  const unmatched = inUserWords(
    rest.filter((token) => {
      if (surplus.has(token.position)) return true
      if (names.has(token.text) || inPhrase.has(token.position)) return false
      // An order number or an amount changes what the user wants, wherever it stands
      if (/\d/.test(token.source)) return true
      if (!hasChoices) return false
      return token.number !== undefined || (saysSomething(token) && !inExamples.has(token.text))
    }),
  )
  return { entities, ...(unmatched.length > 0 && { unmatched }) }
}

/** What is left of a message for an open Flow: `rest` without small talk, and without what is expected there */
export function readLeftOver(
  { rest, surplus }: Pick<Extraction, 'rest' | 'surplus'>,
  isExpected: (word: string) => boolean,
): string[] {
  return inUserWords(
    rest.filter(
      (token) =>
        surplus.has(token.position) ||
        /\d/.test(token.source) ||
        token.number !== undefined ||
        (saysSomething(token) && !isExpected(token.text)),
    ),
  )
}

/** Whether a payload holds new things, such as the lines of an order, and not only words about one that is there */
export function hasListOfObjects(schema: JsonObjectSchema): boolean {
  return resolveProperties(schema, schema).some(
    ([, { type, items }]) => type === 'array' && resolve(items ?? {}, schema).type === 'object',
  )
}

const saysSomething = ({ text }: Token) =>
  !isFiller(text) && !smallTalk.has(text) && !anotherOne.has(text)

/** Joins the words that stood next to each other, and names each only once */
function inUserWords(tokens: Token[]): string[] {
  const entries: string[] = []
  for (const [index, { source, position, startsPart }] of tokens.entries()) {
    const isNext = !startsPart && tokens[index - 1]?.position === position - 1
    if (isNext) entries.push(`${entries.pop()} ${source}`)
    else entries.push(source)
  }
  return [...new Set(entries)]
}

/** Every position of a phrase, wherever it occurs as a whole */
const positionsOf = (said: string[], phrase: string[]): number[] =>
  said.flatMap((_, start) =>
    phrase.every((word, offset) => said[start + offset] === word)
      ? phrase.map((_word, offset) => start + offset)
      : [],
  )

/**
 * The request with a placeholder for each number and each value of the schema
 *
 * "I would like two mochas" and "I would like three lattes" come out the same, for a Flow that takes both.
 */
export function requestPattern(text: string, schema: JsonObjectSchema): string {
  const choices = readableChoices(schema, schema)
  let pattern = tokenize(text).map(({ text: word, number }) => (number === undefined ? word : '#'))
  for (const { field, phrase } of [...choices].sort((a, b) => b.phrase.length - a.phrase.length)) {
    for (
      let start = indexOfPhrase(pattern, phrase);
      start >= 0;
      start = indexOfPhrase(pattern, phrase)
    ) {
      pattern = pattern.toSpliced(start, phrase.length, `<${field}>`)
    }
  }
  return pattern.join(' ')
}

/** The choices of each field, those in a list and in the objects of a list included */
function readableChoices(
  schema: PropertySchema,
  root: JsonObjectSchema,
): { field: string; phrase: string[] }[] {
  return resolveProperties(schema, root).flatMap(([name, property]) => {
    const listed = entryOf(property, root)
    if (listed.type === 'object') return readableChoices(listed, root)
    return longestFirst(choicesOf(listed)).map(({ phrase }) => ({ field: name, phrase }))
  })
}

/** Says nothing about what the user wants, though a Flow could have it for a keyword */
const smallTalk = new Set(
  words(`good morning afternoon evening day cheers thanks maybe perhaps really kindly both too also
    plus then one sorry`),
)

/** "Start a new order", "order again": only that it is to be another one, which opening it does */
const anotherOne = new Set(words('add another again begin more new start'))

const textOf = ({ text }: Token) => text

function read(text: string, schema: JsonObjectSchema, isPayload: boolean): Extraction {
  const tokens = tokenize(text)
  const utterance: Utterance = {
    tokens,
    words: tokens.map(textOf),
    used: new Set(),
    naming: new Set(),
    surplus: new Set(),
  }
  const entities = readProperties(utterance, schema, schema, { isPayload })
  const { used, naming, surplus } = utterance
  // "No, a mocha" answers something before it asks
  if (tokens[0]?.text === 'no' && tokens[1]?.startsPart) naming.add(0)
  const rest = tokens.filter(
    ({ position }) =>
      !used.has(position) && !naming.has(position) && !isPronoun(utterance.words, position),
  )
  return { entities, rest, surplus }
}

function readProperties(
  utterance: Utterance,
  schema: PropertySchema,
  root: JsonObjectSchema,
  { isPayload, part }: { isPayload: boolean; part?: Part },
): Record<string, unknown> {
  const entities: Record<string, unknown> = {}
  const properties = resolveProperties(schema, root)
  /** What an amount is about */
  let counted = part

  for (const [name, property] of properties) {
    const listed = entryOf(property, root)
    if (property.type === 'array') {
      const found =
        listed.type === 'object'
          ? findObjects(utterance, listed, root)
          : withoutDeclined(utterance, findChoices(utterance, choicesOf(listed))).map(
              ({ choice }) => choice,
            )
      if (found.length > 0) entities[name] = found
      continue
    }
    const found = findOnlyChoice(utterance, choicesOf(listed))
    if (!found) continue
    entities[name] = found.choice
    if (!isPayload && schema.required?.includes(name)) {
      counted ??= { item: found, end: utterance.words.length, isListed: false }
    }
  }
  for (const [name, property] of properties) {
    if (property.type === 'boolean') {
      const flag = findFlag(utterance, name)
      if (flag !== undefined) entities[name] = flag
    }
  }
  const numeric = properties.filter(
    ([name, { type }]) =>
      (type === 'integer' || type === 'number') && !Object.hasOwn(entities, name),
  )
  const required = schema.required ?? []
  const unnamed =
    isPayload && required.length > 0 ? numeric.filter(([name]) => required.includes(name)) : numeric
  for (const [name, property] of numeric) {
    const number = findNumber(utterance, name, property, {
      // With several numeric fields, an unnamed number could belong to any of them
      takesUnnamed: unnamed.length === 1 && unnamed[0]?.[0] === name,
      takesOutOfRange: isPayload,
      isAmount: (position) => !counted || isAmountOf(counted, position, utterance),
    })
    if (number !== undefined) entities[name] = number
  }
  return entities
}

function resolveProperties(
  schema: PropertySchema,
  root: JsonObjectSchema,
): [name: string, property: PropertySchema][] {
  return Object.entries(schema.properties ?? {}).map(([name, property]) => [
    name,
    resolve(property as PropertySchema, root),
  ])
}

/** What a list holds; a property that is no list stands for itself */
const entryOf = (property: PropertySchema, root: JsonObjectSchema): PropertySchema =>
  property.type === 'array' ? resolve(property.items ?? {}, root) : property

interface Span {
  start: number
  /** After its last word */
  end: number
}

/** The words about one item, up to `end` */
interface Part {
  item: Span
  end: number
  /** One of a list, such as a line of an order. What else is counted beside it is a part of it */
  isListed: boolean
}

/** Begins the words about another thing, as "in a" does in "two honeys in a latte" */
const beginsAnother = /^(?:a|an|the|my|our|this|that|in|into|on)$/

/** "Two lattes" and "a latte, two please", but not "a latte with two sugars" or "two sugars in a latte" */
function isAmountOf(
  { item, end, isListed }: Part,
  position: number,
  { tokens, used }: Utterance,
): boolean {
  if (position < item.start) {
    const between = tokens.slice(position + 1, item.start)
    const counted = between.slice(
      0,
      between.findLastIndex(({ text }) => beginsAnother.test(text)) + 1,
    )
    return !counted.some((token) => used.has(token.position) || (isListed && saysSomething(token)))
  }
  return (
    tokens.slice(item.end, position).every((token) => used.has(token.position)) &&
    tokens.slice(position + 1, end).every((token) => !saysSomething(token))
  )
}

/**
 * Finds the objects of a list, such as the lines of "two large lattes, a small mocha and a croissant"
 *
 * Each has a value of the first enum that the objects must have, and takes the other values from the
 * words around it: up to the value before it, a comma or an "and".
 */
function findObjects(
  utterance: Utterance,
  schema: PropertySchema,
  root: JsonObjectSchema,
): Record<string, unknown>[] {
  const properties = resolveProperties(schema, root)
  const key = properties.find(
    ([name, property]) => schema.required?.includes(name) && choicesOf(property).length > 0,
  )
  if (!key) return []
  const [keyName, keyProperty] = key
  const others = Object.fromEntries(properties.filter(([name]) => name !== keyName))
  const found = withoutDeclined(utterance, findEveryChoice(utterance, choicesOf(keyProperty)))
  const spans = spansAround(utterance, found, wordsOfChoices(others, root))

  return found.map((item, index) => {
    const { start, end } = spans[index] as Span
    const isOutside = ({ position }: Token) => position < start || position >= end
    const used = new Set([
      ...utterance.used,
      ...utterance.tokens.filter(isOutside).map(({ position }) => position),
    ])
    const part = { ...utterance, used }
    const values = readProperties(part, { ...schema, properties: others }, root, {
      isPayload: false,
      part: { item, end, isListed: true },
    })
    for (const position of used) {
      if (position >= start && position < end) utterance.used.add(position)
    }
    return { ...values, [keyName]: item.choice }
  })
}

function spansAround(
  { tokens, words: said, used }: Utterance,
  found: Span[],
  modifiers: ReadonlySet<string>,
): Span[] {
  const isJoint = (token: Token) =>
    !used.has(token.position) && (token.startsPart || /^(?:and|plus|then)$/.test(token.text))
  const joints = tokens.filter(isJoint).map(({ position }) => position)
  const isModifier = ({ text, number }: Token) =>
    number !== undefined || isFiller(text) || modifiers.has(text) || declining.test(text)

  return found.map((value, index) => {
    const previousEnd = found[index - 1]?.end ?? 0
    const nextStart = found[index + 1]?.start ?? said.length
    const start = Math.max(
      previousEnd,
      ...joints.filter((joint) => joint >= previousEnd && joint <= value.start),
    )
    const after = joints.filter((joint) => joint >= value.end && joint < nextStart)
    // Without a comma or an "and", what stands between two values belongs to the second
    const ends = index === found.length - 1 ? [...after, said.length] : after
    let end = ends[0] ?? value.end
    // "A latte, large, and a mocha": a part that only describes belongs to the value before it
    for (const next of ends.slice(1)) {
      if (!tokens.slice(end, next).every(isModifier)) break
      end = next
    }
    return { start, end }
  })
}

function wordsOfChoices(
  properties: Record<string, PropertySchema>,
  root: JsonObjectSchema,
): ReadonlySet<string> {
  const listed = Object.values(properties).map((property) => entryOf(property, root))
  return new Set(listed.flatMap(choicesOf).flatMap(identifierWords))
}

/** Follows a reference into the root schema and drops the null of a nullable field */
function resolve(property: PropertySchema, root: JsonObjectSchema): PropertySchema {
  if (property.$ref) {
    const definitions = (root.$defs ?? {}) as Record<string, PropertySchema>
    const { $ref: reference, ...rest } = property
    const target = definitions[reference.replace(/^#\/\$defs\//, '')]
    return target ? resolve({ ...target, ...rest }, root) : rest
  }
  const variants = (property.anyOf ?? property.oneOf)
    ?.map((variant) => resolve(variant, root))
    .filter((variant) => variant.type !== 'null')
  if (!variants) return property
  if (variants.length === 1) return variants[0] as PropertySchema
  // A union of literals reads like an enum
  const choices = variants.flatMap(choicesOf)
  return choices.length > 0 ? { type: 'string', enum: choices } : property
}

function choicesOf({ enum: values, const: only, examples, type }: PropertySchema): string[] {
  const choices = values ?? (only === undefined ? undefined : [only])
  const listed = choices ?? (type === 'string' ? examples : undefined) ?? []
  return listed.filter((choice) => typeof choice === 'string')
}

/** A choice, and where the user named it */
type Choice = Span & { choice: string }

/** Choices the user named, in the order they were named; a longer one wins over one inside it */
function findChoices(utterance: Utterance, choices: string[]): Choice[] {
  const found: Choice[] = []
  for (const { choice, phrase } of longestFirst(choices)) {
    const start = claimPhrase(utterance, phrase)
    if (start >= 0) found.push({ start, end: start + phrase.length, choice })
  }
  return found.sort(byStart)
}

/** The first choice the user named, where a field takes only one. What they declined is none */
function findOnlyChoice(utterance: Utterance, choices: string[]): Choice | undefined {
  const [first, ...others] = withoutDeclined(utterance, findChoices(utterance, choices))
  others.forEach((other) => leaveOver(utterance, other))
  return first
}

const declining = /^(?:no|without)$/

/** The choices without those that the user declined, as in "without sugar" */
function withoutDeclined(utterance: Utterance, found: Choice[]): Choice[] {
  const { tokens, words: said, naming } = utterance
  const declined: Choice[] = []
  for (const choice of found) {
    let next = choice.start
    // "No, a mocha" asks for one
    const isJoinedOn = () => next > 0 && !tokens[next]?.startsPart
    while (isJoinedOn() && /^(?:a|an|any|the)$/.test(said[next - 1] ?? '')) next -= 1
    const before = isJoinedOn() ? next - 1 : -1
    const isNegated = declining.test(said[before] ?? '')
    // "Without honey and sugar" declines both
    const isJoined =
      /^(?:and|or)$/.test(said[before] ?? '') && declined.some(({ end }) => end === before)
    if (isNegated) naming.add(before)
    if (isNegated || isJoined) declined.push(choice)
  }
  declined.forEach((choice) => leaveOver(utterance, choice))
  return found.filter((choice) => !declined.includes(choice))
}

/** Gives the words of a choice back, for another field or for what has no place */
function leaveOver({ used, surplus }: Utterance, { start, end }: Span): void {
  for (let position = start; position < end; position += 1) {
    used.delete(position)
    surplus.add(position)
  }
}

/** The same, with where each was named, and one that was named twice twice */
function findEveryChoice(utterance: Utterance, choices: string[]): Choice[] {
  const found: Choice[] = []
  for (const { choice, phrase } of longestFirst(choices)) {
    for (
      let start = claimPhrase(utterance, phrase);
      start >= 0;
      start = claimPhrase(utterance, phrase)
    ) {
      found.push({ start, end: start + phrase.length, choice })
    }
  }
  return found.sort(byStart)
}

function longestFirst(choices: string[]): { choice: string; phrase: string[] }[] {
  return choices
    .map((choice) => ({ choice, phrase: identifierWords(choice) }))
    .sort((first, second) => second.phrase.length - first.phrase.length)
}

function byStart(first: Span, second: Span): number {
  return first.start - second.start
}

function claimPhrase({ words: said, used }: Utterance, phrase: string[]): number {
  const free = said.map((word, position) => (used.has(position) ? '' : word))
  const start = indexOfPhrase(free, phrase)
  if (start >= 0) phrase.forEach((_, offset) => used.add(start + offset))
  return start
}

const negations = new Set(['no', 'not', 'without', 'dont', 'never', 'hold'])

function findFlag(utterance: Utterance, name: string): boolean | undefined {
  const phrase = identifierWords(name)
  while (phrase.length > 1 && /^(is|has|with|include|want)$/.test(phrase[0] as string)) {
    phrase.shift()
  }
  const start = claimPhrase(utterance, phrase)
  if (start < 0) return undefined
  const negation = [start - 1, start - 2].find((position) =>
    negations.has(utterance.words[position] ?? ''),
  )
  if (negation !== undefined) utterance.naming.add(negation)
  return negation === undefined
}

function findNumber(
  { tokens, words: said, used, naming }: Utterance,
  name: string,
  property: PropertySchema,
  {
    takesUnnamed,
    takesOutOfRange,
    isAmount,
  }: {
    takesUnnamed: boolean
    takesOutOfRange: boolean
    isAmount: (position: number) => boolean
  },
): number | undefined {
  const nameWords = identifierWords(name)
  const free = tokens.flatMap(({ number, position }) =>
    number !== undefined &&
    !used.has(position) &&
    !isPronoun(said, position) &&
    (property.type !== 'integer' || Number.isInteger(number))
      ? [{ number, position }]
      : [],
  )
  const fitting = free.filter(({ number }) => isWithin(number, property))
  const candidates = fitting.length === 0 && takesOutOfRange ? free : fitting
  const namedBy = (position: number) =>
    [position - 1, position + 1].find((neighbour) => nameWords.includes(said[neighbour] ?? ''))
  const named = candidates.find(({ position }) => namedBy(position) !== undefined)
  const chosen =
    named ?? (takesUnnamed ? candidates.find(({ position }) => isAmount(position)) : undefined)
  if (!chosen) return undefined
  used.add(chosen.position)
  const nameWord = namedBy(chosen.position)
  if (nameWord !== undefined) naming.add(nameWord)
  return chosen.number
}

function isWithin(number: number, property: PropertySchema): boolean {
  return (
    number >= (property.minimum ?? -Infinity) &&
    number <= (property.maximum ?? Infinity) &&
    number > (property.exclusiveMinimum ?? -Infinity) &&
    number < (property.exclusiveMaximum ?? Infinity)
  )
}
