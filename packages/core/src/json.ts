export interface UnsafeValue {
  /** Such as `context.lines.0.addedAt` */
  path: string
  /** What the value is, such as `Date` or `NaN` */
  found: string
}

/** The first value that JSON would change or refuse; an undefined field is fine, JSON just drops it */
export function findUnsafeValue(
  value: unknown,
  path: string,
  ancestors: object[] = [],
): UnsafeValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return undefined
  if (typeof value === 'number') {
    return Number.isFinite(value) ? undefined : { path, found: String(value) }
  }
  if (typeof value !== 'object') return { path, found: typeof value }
  if (ancestors.includes(value)) return { path, found: 'circular reference' }

  const isList = Array.isArray(value)
  if (!isList && !isPlainObject(value)) {
    return { path, found: value.constructor?.name || 'class instance' }
  }
  const children: Iterable<[string | number, unknown]> = isList
    ? value.entries()
    : Object.entries(value).filter(([, child]) => child !== undefined)
  for (const [key, child] of children) {
    const unsafe = findUnsafeValue(child, `${path}.${key}`, [...ancestors, value])
    if (unsafe) return unsafe
  }
  return undefined
}

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value)
  // An object from another realm has that realm's Object.prototype, which has no prototype either
  return prototype === null || Object.getPrototypeOf(prototype) === null
}

/** Whether two JSON values are equal; an object may have its keys in another order */
export function isSameJson(first: unknown, second: unknown): boolean {
  if (first === second) return true
  if (typeof first !== 'object' || typeof second !== 'object' || !first || !second) return false
  const [firstEntries, secondEntries] = [Object.entries(first), Object.entries(second)]
  return (
    Array.isArray(first) === Array.isArray(second) &&
    firstEntries.length === secondEntries.length &&
    firstEntries.every(
      ([key, value]) =>
        Object.hasOwn(second, key) && isSameJson(value, (second as Record<string, unknown>)[key]),
    )
  )
}
