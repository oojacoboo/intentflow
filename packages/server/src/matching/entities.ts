import type { JsonObjectSchema } from '@intentflow/core'
import type { ToolDefinition } from '../registry.ts'
import { identifierWords, indexOfPhrase, isFiller, tokenize, words, type Token } from './text.ts'

/**
 * Marks the string property that takes the words nothing else was read from, in a Zod schema's `.meta()`
 *
 * With it a Flow can tell the user what it left out. A model fills it from its description.
 */
export const UNREAD_KEYWORD = 'x-unread'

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
  [UNREAD_KEYWORD]?: boolean
}

interface Utterance {
  tokens: Token[]
  words: string[]
  /** Positions already used by an entity, so one word fills one field */
  used: Set<number>
  /** Positions that say which field is meant, such as "guests" in "3 guests" */
  naming: Set<number>
}

export interface Extraction {
  entities: Record<string, unknown>
  /** The words that no entity was read from, in their order */
  rest: Token[]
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

/** The entities for a Flow, with what was left out where the Flow has a property for it */
export function readRequest(
  text: string,
  { inputSchema, title, intentId, keywords, examples }: ToolDefinition,
): Record<string, unknown> {
  const { entities, rest } = readEntities(text, inputSchema)
  if (!unreadProperty(inputSchema)) return entities
  const known = new Set([
    ...words(title),
    ...identifierWords(intentId),
    ...keywords.flatMap(words),
    ...examples.flatMap((example) => readEntities(example, inputSchema).rest.map(textOf)),
  ])
  return withUnread(entities, inputSchema, rest, (word) => known.has(word))
}

/**
 * The request with a placeholder for each number and each value of the schema
 *
 * "I would like two mochas" and "I would like three lattes" come out the same, for a Flow that takes both.
 */
export function requestPattern(text: string, schema: JsonObjectSchema): string {
  const choices = resolveProperties(schema, schema).flatMap(([name, property]) => {
    const listed = property.type === 'array' ? resolve(property.items ?? {}, schema) : property
    const fields: [string, PropertySchema][] =
      listed.type === 'object' ? resolveProperties(listed, schema) : [[name, listed]]
    return fields.flatMap(([field, values]) =>
      longestFirst(choicesOf(values)).map(({ phrase }) => ({ field, phrase })),
    )
  })
  let pattern = tokenize(text).map(({ text: word, number }) => (number === undefined ? word : '#'))
  for (const { field, phrase } of choices.toSorted((a, b) => b.phrase.length - a.phrase.length)) {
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

/** Adds the words in `rest` that say something to the property that is marked for them */
export function withUnread(
  entities: Record<string, unknown>,
  schema: JsonObjectSchema,
  rest: Token[],
  isKnown: (word: string) => boolean,
): Record<string, unknown> {
  const name = unreadProperty(schema)
  const telling = rest.filter(
    ({ text }) => !isFiller(text) && !smallTalk.has(text) && !isKnown(text),
  )
  if (name === undefined || telling.length === 0) return entities
  const unread = telling
    .map(({ source, position }, index) => {
      if (index === 0) return source
      return telling[index - 1]?.position === position - 1 ? ` ${source}` : `, ${source}`
    })
    .join('')
  return { ...entities, [name]: unread }
}

export function unreadProperty(schema: JsonObjectSchema): string | undefined {
  return Object.entries(schema.properties ?? {}).find(
    ([, property]) => (property as PropertySchema)[UNREAD_KEYWORD] === true,
  )?.[0]
}

/** Says nothing about what the user wants, though a Flow could have it for a keyword */
const smallTalk = new Set(
  words(`add good morning afternoon evening day cheers thanks maybe perhaps really kindly both too
    also another more plus then one sorry`),
)

const textOf = ({ text }: Token) => text

function read(text: string, schema: JsonObjectSchema, isPayload: boolean): Extraction {
  const tokens = tokenize(text)
  const utterance: Utterance = {
    tokens,
    words: tokens.map(textOf),
    used: new Set(),
    naming: new Set(),
  }
  const entities = readProperties(utterance, schema, schema, isPayload)
  const { used, naming } = utterance
  const rest = tokens.filter(
    ({ position }) =>
      !used.has(position) && !naming.has(position) && !isPronoun(utterance.words, position),
  )
  return { entities, rest }
}

function readProperties(
  utterance: Utterance,
  schema: PropertySchema,
  root: JsonObjectSchema,
  isPayload: boolean,
): Record<string, unknown> {
  const entities: Record<string, unknown> = {}
  const properties = resolveProperties(schema, root)

  for (const [name, property] of properties) {
    const listed = property.type === 'array' ? resolve(property.items ?? {}, root) : property
    const found =
      property.type === 'array' && listed.type === 'object'
        ? findObjects(utterance, listed, root)
        : findChoices(utterance, choicesOf(listed))
    if (found.length === 0) continue
    entities[name] = property.type === 'array' ? found : found[0]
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

interface Span {
  start: number
  /** After its last word */
  end: number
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
  const found = findEveryChoice(utterance, choicesOf(keyProperty))
  const spans = spansAround(utterance, found, wordsOfChoices(Object.values(others)))

  return found.map(({ choice }, index) => {
    const { start, end } = spans[index] as Span
    const isOutside = ({ position }: Token) => position < start || position >= end
    const used = new Set([
      ...utterance.used,
      ...utterance.tokens.filter(isOutside).map(({ position }) => position),
    ])
    const part = { ...utterance, used }
    const values = readProperties(part, { ...schema, properties: others }, root, false)
    for (const position of used) {
      if (position >= start && position < end) utterance.used.add(position)
    }
    return { ...values, [keyName]: choice }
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
    number !== undefined || isFiller(text) || modifiers.has(text)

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

function wordsOfChoices(properties: PropertySchema[]): ReadonlySet<string> {
  return new Set(properties.flatMap(choicesOf).flatMap(identifierWords))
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

/** Choices the user named, in the order they were named; a longer one wins over one inside it */
function findChoices(utterance: Utterance, choices: string[]): string[] {
  const found: (Span & { choice: string })[] = []
  for (const { choice, phrase } of longestFirst(choices)) {
    const start = claimPhrase(utterance, phrase)
    if (start >= 0) found.push({ start, end: start + phrase.length, choice })
  }
  return found.toSorted(byStart).map(({ choice }) => choice)
}

/** The same, with where each was named, and one that was named twice twice */
function findEveryChoice(utterance: Utterance, choices: string[]): (Span & { choice: string })[] {
  const found: (Span & { choice: string })[] = []
  for (const { choice, phrase } of longestFirst(choices)) {
    for (
      let start = claimPhrase(utterance, phrase);
      start >= 0;
      start = claimPhrase(utterance, phrase)
    ) {
      found.push({ start, end: start + phrase.length, choice })
    }
  }
  return found.toSorted(byStart)
}

function longestFirst(choices: string[]): { choice: string; phrase: string[] }[] {
  return choices
    .map((choice) => ({ choice, phrase: identifierWords(choice) }))
    .toSorted((first, second) => second.phrase.length - first.phrase.length)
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
  { takesUnnamed, takesOutOfRange }: { takesUnnamed: boolean; takesOutOfRange: boolean },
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
  const chosen = named ?? (takesUnnamed ? candidates[0] : undefined)
  if (!chosen) return undefined
  used.add(chosen.position)
  const nameWord = namedBy(chosen.position)
  if (nameWord !== undefined) naming.add(nameWord)
  return chosen.number
}

/** "this one", "the large one": not a quantity, unlike "make it one" */
function isPronoun(said: string[], position: number): boolean {
  if (said[position] !== 'one') return false
  const isLast = position === said.length - 1 || said[position + 1] === 'please'
  const previous = said[position - 1]
  if (previous === undefined || /^(it|just|only)$/.test(previous)) return false
  return isLast || /^(the|this|that|which|another)$/.test(previous)
}

function isWithin(number: number, property: PropertySchema): boolean {
  return (
    number >= (property.minimum ?? -Infinity) &&
    number <= (property.maximum ?? Infinity) &&
    number > (property.exclusiveMinimum ?? -Infinity) &&
    number < (property.exclusiveMaximum ?? Infinity)
  )
}
