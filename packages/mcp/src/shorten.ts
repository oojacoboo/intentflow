interface Limits {
  /** Characters of one text */
  text: number
  /** Entries of one list */
  entries: number
  /** Levels of lists and objects */
  depth: number
}

/** From the mildest to one that nearly everything fits in */
const attempts: readonly Limits[] = [
  { text: 2000, entries: 100, depth: Infinity },
  { text: 500, entries: 30, depth: Infinity },
  { text: 100, entries: 10, depth: 6 },
  { text: 40, entries: 3, depth: 3 },
  { text: 20, entries: 1, depth: 1 },
]
/** An object keeps its fields as long as possible, because the last one may be the total */
const maximumFields = 50
const tooLong = '(too long to show)'

/** Cuts long texts and lists inside a JSON value until it fits. What was cut says so in its place */
export function shorten(value: unknown, fits: (candidate: unknown) => boolean): unknown {
  if (fits(value)) return value
  for (const limits of attempts) {
    const candidate = cut(value, limits)
    if (fits(candidate)) return candidate
  }
  return tooLong
}

function cut(value: unknown, limits: Limits): unknown {
  if (typeof value === 'string') {
    const left = value.length - limits.text
    return left > 0 ? `${value.slice(0, limits.text)}... (${left} more characters)` : value
  }
  if (typeof value !== 'object' || value === null) return value
  if (limits.depth === 0) return tooLong

  const inner = { ...limits, depth: limits.depth - 1 }
  if (Array.isArray(value)) {
    const kept = value.slice(0, limits.entries).map((entry) => cut(entry, inner))
    const left = value.length - kept.length
    return left > 0 ? [...kept, `(${left} more)`] : kept
  }
  const fields = Object.entries(value)
  const kept = fields.slice(0, maximumFields).map(([name, child]) => [name, cut(child, inner)])
  const left = fields.length - kept.length
  return Object.fromEntries(left > 0 ? [...kept, ['...', `(${left} more)`]] : kept)
}
