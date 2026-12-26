const smallWords: ReadonlySet<string> = new Set(
  'a an the and but or nor for so yet as at by in of off on per to up via vs'.split(' '),
)

/** `ADD_TO_ORDER` as the words on a button: "Add to Order" */
export function eventLabel(eventType: string): string {
  const words = eventType
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(Boolean)
  return words
    .map((word, position) => {
      const isInside = position > 0 && position < words.length - 1
      return isInside && smallWords.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)
    })
    .join(' ')
}
