export interface Token {
  text: string
  /** Stands alone as a number: not part of a code, a price or a time */
  number?: number
  /** As the user wrote it, in lower case */
  source: string
  /** Where it is among the words of the message */
  position: number
  /** A comma or the like comes before it */
  startsPart: boolean
}

const numberWords: Record<string, number> = {
  one: 1,
  two: 2,
  couple: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  dozen: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
}

/** Splits text into lower case words without accents, contractions or plurals */
export function tokenize(text: string): Token[] {
  const plain = text
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll(/[\u2018\u2019]/g, "'")
    .replaceAll(/'(s|d|m|ll|re|ve)\b/g, '')
    .replaceAll("'", '')
  let end = 0
  return [...plain.matchAll(/\d+\.\d+|[\p{L}\p{N}]+/gu)].map((match, position) => {
    const [word] = match
    const startsPart = /[,;&+\n]/.test(plain.slice(end, match.index))
    end = match.index + word.length
    const number = numberIn(word, plain[match.index - 1], plain.slice(end))
    return {
      text: singular(word),
      ...(number !== undefined && { number }),
      source: word,
      position,
      startsPart,
    }
  })
}

export function words(text: string): string[] {
  return tokenize(text).map((token) => token.text)
}

/** Words of an identifier: `SELECT_PAYMENT`, `selectPayment` and `order.place` */
export function identifierWords(identifier: string): string[] {
  return words(identifier.replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll(/[_.-]/g, ' '))
}

/** Where `phrase` occurs in `sequence` as consecutive words, or -1 */
export function indexOfPhrase(sequence: readonly string[], phrase: readonly string[]): number {
  if (phrase.length === 0) return -1
  return sequence.findIndex((_, start) =>
    phrase.every((word, offset) => sequence[start + offset] === word),
  )
}

/** The sequence without any occurrence of `phrase`, or undefined when it has none */
export function withoutPhrase(
  sequence: readonly string[],
  phrase: readonly string[],
): string[] | undefined {
  const rest: string[] = []
  let position = 0
  while (position < sequence.length) {
    const start = position
    if (phrase.every((word, offset) => sequence[start + offset] === word)) {
      position += phrase.length
    } else {
      rest.push(sequence[position] as string)
      position += 1
    }
  }
  return rest.length < sequence.length ? rest : undefined
}

const fillers = new Set(
  words(
    `a actually an and any are at be but can could did do does for from get give go had have hello hey hi how
    i id if im in instead into is it just let like make me my need now of on or our please rather show so some thank that the
    them then there these this those to us want was we what which will with would you your`,
  ),
)

/** Whether a word says nothing about which intent is meant */
export function isFiller(word: string): boolean {
  return fillers.has(word)
}

/** Whether a word only says how many, or that it is more of something */
export function isAmountWord(word: string): boolean {
  return Object.hasOwn(numberWords, word) || word === 'more' || word === 'another'
}

/** "this one", "the large one": not a quantity, unlike "make it one" */
export function isPronoun(said: string[], position: number): boolean {
  if (said[position] !== 'one') return false
  const isLast = position === said.length - 1 || said[position + 1] === 'please'
  const previous = said[position - 1]
  if (previous === undefined || /^(it|just|only)$/.test(previous)) return false
  return isLast || /^(the|this|that|which|another)$/.test(previous)
}

function singular(word: string): string {
  if (word.length <= 3 || /(ss|us|is)$/.test(word)) return word
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`
  if (/(ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2)
  return word.endsWith('s') ? word.slice(0, -1) : word
}

function numberIn(word: string, previous: string | undefined, rest: string): number | undefined {
  const spelled = Object.hasOwn(numberWords, word) ? numberWords[word] : undefined
  if (spelled !== undefined) return spelled
  const digits = /^x?(\d+(?:\.\d+)?)x?$/.exec(word)?.[1]
  const standsAlone =
    (previous === undefined || /[\s(,]/.test(previous)) && /^(?:[\s),;!?]|\.(?:\s|$)|$)/.test(rest)
  return digits !== undefined && standsAlone ? Number(digits) : undefined
}
