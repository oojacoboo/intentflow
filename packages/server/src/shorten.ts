/** In characters of JSON: how much of what a Flow shows a model reads */
export const MAXIMUM_SCREEN = 4000

/** Cuts text that a model reads, and says so in it */
export function shorten(text: string, maximum: number): string {
  if (text.length <= maximum) return text
  // Without the first half of a character that the cut went through, which providers refuse
  const start = text.slice(0, maximum).replace(/[\uD800-\uDBFF]$/, '')
  return `${start} [cut off here: ${maximum} of ${text.length} characters]`
}
