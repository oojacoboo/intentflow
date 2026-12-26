import type { JsonObjectSchema } from '@intentflow/core'

/** What the fields of a value are called in a sentence */
export interface Wording {
  nameOf: (field: string) => string
  /** The wording of what a field holds, and of the entries of a list */
  of: (field: string) => Wording
  ofEntries: () => Wording
}

/** The part of a JSON Schema that says what something is called */
interface SchemaNode {
  $ref?: string
  title?: string
  description?: string
  anyOf?: SchemaNode[]
  oneOf?: SchemaNode[]
  allOf?: SchemaNode[]
  properties?: Record<string, SchemaNode>
  items?: SchemaNode
}

/** Every value by its name, as one part of a sentence: `order number "A1", gift yes` */
export function describeValues(values: object, schema: JsonObjectSchema): string {
  // As the client sends them, so without those that are undefined
  return summarize(JSON.parse(JSON.stringify(values)), createWording(schema))
}

/** Texts are in quotes, so that none can pass for another detail */
function summarize(value: unknown, wording: Wording): string {
  if (value === null || value === '') return '(empty)'
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return value.map((entry) => inBrackets(entry, summarize(entry, wording.ofEntries()))).join('; ')
  }
  return Object.entries(value)
    .map(([field, held]) => {
      const text = summarize(held, wording.of(field))
      return `${wording.nameOf(field)} ${typeof held === 'object' && held ? `(${text || 'empty'})` : text}`
    })
    .join(', ')
}

const inBrackets = (entry: unknown, text: string) => (Array.isArray(entry) ? `(${text})` : text)

/**
 * Names fields by their `title`, else by how their `description` begins, else by their key in words
 *
 * The user agrees to what is said here, so a field that the shapes of a union name differently has its
 * key, which is true of each. A key that the schema does not have comes from whoever wrote the value, so
 * it is in quotes.
 */
export function createWording(schema: JsonObjectSchema): Wording {
  const root = schema as SchemaNode & { $defs?: Record<string, SchemaNode> }

  /** Those it stands for, such as the text in a text that may be null */
  function partsOf({ $ref, anyOf = [], oneOf = [], allOf = [] }: SchemaNode): SchemaNode[] {
    const definition = $ref && root.$defs?.[$ref.slice('#/$defs/'.length)]
    return [...(definition ? [definition] : []), ...anyOf, ...oneOf, ...allOf]
  }

  const expand = (node: SchemaNode): SchemaNode[] => [node, ...partsOf(node).flatMap(expand)]

  /** The names it has itself, else those of its parts */
  function readNames(node: SchemaNode, read: (node: SchemaNode) => string | undefined): string[] {
    const own = read(node)
    return own ? [own] : partsOf(node).flatMap((part) => readNames(part, read))
  }

  function namesOf(field: string, property: SchemaNode): string[] {
    const titles = readNames(property, ({ title }) => title && titleInSentence(title))
    if (titles.length > 0) return titles
    const beginnings = readNames(property, ({ description }) => beginningOf(description))
    return beginnings.length > 0 ? beginnings : [toWords(field)]
  }

  function wordingOf(nodes: SchemaNode[]): Wording {
    /** One for each shape that has the field */
    const find = (field: string) =>
      nodes.flatMap(({ properties = {} }) => {
        const property = Object.hasOwn(properties, field) ? properties[field] : undefined
        return property ? [property] : []
      })
    return {
      nameOf(field) {
        const names = new Set(find(field).flatMap((property) => namesOf(field, property)))
        if (names.size === 0) return JSON.stringify(field)
        return names.size === 1 ? [...names][0]! : toWords(field)
      },
      of: (field) => wordingOf(find(field).flatMap(expand)),
      ofEntries: () => wordingOf(nodes.flatMap(({ items }) => (items ? expand(items) : []))),
    }
  }

  return wordingOf(expand(root))
}

/** "order number" of "Order number; the latest order without one", when that is short enough for a name */
function beginningOf(description = ''): string | undefined {
  const beginning = /^[^.;:,(\n]{1,40}(?=[.;:,(\n]|$)/.exec(description)?.[0].trim()
  return beginning?.replace(/^\p{Lu}(?=\p{Ll}*(?:\s|$))/u, toLowerCase)
}

/** "orderNumber" and "order_number" as "order number" */
const toWords = (field: string) =>
  field
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .replaceAll(/[_-]+/g, ' ')
    .toLowerCase()

/** "Card PIN" as "card PIN": a title may be in Title Case, where only such a word keeps its capitals */
const titleInSentence = (title: string) =>
  title.replaceAll(
    /(?<![\p{L}\p{N}])(?:\p{Lu}(?=\p{Ll}+(?![\p{L}\p{N}]))|^\p{Lu}(?=\s))/gu,
    toLowerCase,
  )

const toLowerCase = (letter: string) => letter.toLowerCase()
