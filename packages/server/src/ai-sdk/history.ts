import type { ConversationMessage } from '../matching/types.ts'
import { shorten } from '../shorten.ts'

/** In characters: how much a model reads of one earlier message, and of all of them */
const maximumMessage = 4000
const maximumConversation = 40_000

export function assertMaxHistory(maxHistory: number): void {
  if (!Number.isInteger(maxHistory) || maxHistory < 0) {
    throw new RangeError('maxHistory must be a whole number of messages')
  }
}

/**
 * The last messages of a conversation, as a model takes them
 *
 * The client sends them, so their length is limited as well as their number: a model costs money for
 * each character.
 */
export function recentTurns(
  messages: ConversationMessage[],
  maximum: number,
): ConversationMessage[] {
  const recent: ConversationMessage[] = []
  let length = 0
  for (const { role, content } of messages.toReversed()) {
    if (content.trim() === '') continue
    const read = shorten(content, maximumMessage)
    length += read.length
    if (recent.length === maximum || length > maximumConversation) break
    recent.unshift({ role, content: read })
  }
  // Some providers refuse a conversation that the assistant starts
  const start = recent.findIndex(({ role }) => role === 'user')
  return start < 0 ? [] : recent.slice(start)
}
