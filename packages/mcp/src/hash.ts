const encoder = new TextEncoder()

/** The SHA-256 of a text in hexadecimal digits */
export async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** The same for JSON that says the same, whatever the order of its keys */
export function hashOf(value: unknown): Promise<string> {
  return sha256(JSON.stringify(value, sortKeys) ?? '')
}

function sortKeys(_key: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  return Object.fromEntries(
    Object.entries(value).toSorted(([first], [second]) => (first < second ? -1 : 1)),
  )
}
