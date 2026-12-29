import { toolName, type FlowError, type FlowSnapshot } from '@intentflow/core'
import { paragraphs } from './describe.ts'
import type { Presentation } from './host.ts'
import { isForModel, isForUserToo } from './refusal.ts'

/** What the card alone does not say, or shows otherwise than the user asked. Some depends on whether there is a card */
export type News = string | { card: string; unknown: string }

/**
 * What the model is to write of a Flow that opened, or went on
 *
 * Beside a card its whole text is one short line to the user, because a model that is told to write nothing writes more.
 * With `news` it is to write that. A result that is `too-long` may get no card in a host that shows them.
 */
export function adviceAfter(
  snapshot: Pick<FlowSnapshot, 'intentId' | 'status'>,
  presentation: Presentation | 'too-long',
  news: readonly News[],
): string {
  const isOpen = snapshot.status === 'active'
  const moment = isOpen ? 'open' : 'finished'
  const told = news.map((each) =>
    typeof each === 'string' ? each : each[presentation === 'card' ? 'card' : 'unknown'],
  )
  if (presentation === 'words') return paragraphs([inWords[moment], ...told])
  if (presentation === 'card') {
    const closing = news.length > 1 ? 'severalNews' : news.length === 1 ? 'news' : moment
    return paragraphs([...told, besideCard[closing]])
  }
  const closings = { unknown: whereCardMayBe, 'too-long': withoutCard }[presentation]
  return paragraphs([
    isOpen && howToChange(snapshot),
    ...told,
    closings[news.length > 0 ? 'news' : moment],
  ])
}

/** What it is to do about a failure. A host without cards gets no more than the error says itself */
export function adviceOnFailure(
  error: FlowError,
  presentation: Presentation,
  tool?: string,
): string | undefined {
  const isShort = presentation !== 'words'
  if (isForModel(error) && error.code === 'NEEDS_CLARIFICATION' && tool !== undefined) {
    const ask = isShort
      ? `If the user asked for something else as well, do that first. Then ask in one sentence of your own, write nothing else, and end your turn. ${userTermsInShort}`
      : 'Ask in your own words and end your turn.'
    return `${ask} When they have answered, call ${tool} again with what they chose.`
  }
  if (!isShort) return undefined
  return isForModel(error) && !isForUserToo(error)
    ? `Put this right with another call if you can, and write nothing about it then, unless you need something from the user. If you cannot, or if your call leaves out something that they asked for, tell them that in one sentence. ${userTermsInShort}`
    : `Tell the user that in one sentence, and nothing more about it. ${userTermsInShort} ${somethingElse}`
}

export const notSeen = 'It could not be seen whether this went through. Do not send it again.'
export const checkFirst = 'Tell the user to check it in the application first.'

/** News of a step that was left to the user, or whose end nobody saw */
export const newsOf = {
  lastStep: {
    card: "The last step that you sent is the user's alone, with the button on the card, so it was not taken, and sending it again changes nothing. What you sent before it is in the card. Tell the user that this step is theirs, with the button above, without a name for the button.",
    unknown:
      'Only the user can do this last step: with the button on the card if your host shows one, and otherwise in the application itself. Tell them so, without a name for the button, and do not send it again.',
  },
  unanswered: {
    card: `${notSeen} Tell the user so, and that they can find out above.`,
    unknown: `${notSeen} Tell the user so. If your host shows a card, they can find out there. Otherwise they check it in the application first.`,
  },
} satisfies Record<string, News>

/** News for a call that went ahead below the server's limit, because its intent has a lower one */
export const unsure =
  'You were not sure that this is what the user wants, and it went ahead all the same. Tell them what you took them to mean.'

/** News from the application. In quotes, because it speaks to the user, and what it asks of them is not for the model */
export const notAsAsked = (words: string): News => ({
  card: `One thing is not as the user asked, and they are to hear it from you. The application says to them: ${JSON.stringify(words)}`,
  unknown: `Not as the user asked. The application says to them: ${JSON.stringify(words)} Tell them so.`,
})

const howToChange = ({ intentId }: Pick<FlowSnapshot, 'intentId'>) =>
  `When the user asks for a change, call \`${toolName(intentId)}\` again with the whole input as it should be now, and this instanceId in "replaces". For what that input has no field for, send the event with \`flow_send_event\`. What they do on a card you learn only from what it reports, so it can be further along than this.`

const somethingElse = 'If they asked for something else as well, do or answer that.'
const restOfMessage =
  'Anything else they asked for in the same message is yours to do or answer as usual.'

/**
 * The whole text of a model under a card, unless there is news
 *
 * It has no example of such a line: when measured, a model repeated one word for word, which would be the same line for
 * every Flow. A line that the application proposed in its own words was passed over.
 */
export const oneLine =
  'Under the card, your whole text is one short line, twelve words at most, that tells the user what to do next there, or what came of it when nothing is left to do. It repeats nothing that is shown, asks nothing and offers nothing.'
const asToCustomer =
  'Whatever you write to the user about it, write as to a customer: to them it is what they asked for, such as their order or their booking, and it stands above your text.'
/** How to speak of what a card shows. The model calls it a card, and the user must not hear that word */
const userTerms = `${asToCustomer} They do not know it as a card, a Flow or a tool, so never use those words.`
/** The same beside news, which can be about a card that the user pays with, so the words themselves are free */
const userTermsForNews = `${asToCustomer} Never call it a card, a Flow or a tool.`
/** The same where there may be no card above the text. The user can also pay with a card, so it says which one is meant */
export const userTermsInShort =
  'Speak to them as to a customer, of what they asked for, such as their order or their booking, and never of a card on the screen, a Flow or a tool.'
export const underCard = `${oneLine} ${userTerms}`
export const whatIsNews =
  'When a result names something for the user to hear, your text is that, in one sentence.'

const besideCard = {
  open: `Your part of this is done, and theirs is on the card. ${restOfMessage} ${underCard}`,
  finished: `Your part of this is done. ${restOfMessage} ${underCard}`,
  news: `${restOfMessage} About the card, your whole text is that one thing, in one sentence. The card has the rest. ${userTermsForNews}`,
  severalNews: `${restOfMessage} About the card, your whole text is those things, in one sentence. The card has the rest. ${userTermsForNews}`,
}

/** A model may not know whether there is a card, and without one its words are all that the user has */
export const whereNone = 'Where your host shows none, or you do not know'

const whereCardMayBe = {
  open: `Where your host shows this as a card, your part of this is done, and theirs is on the card. ${oneLine} ${whereNone}, tell the user briefly what stands above and what they can do. ${userTermsInShort} ${somethingElse}`,
  finished: `Where your host shows this as a card, your part of this is done. ${oneLine} ${whereNone}, tell the user briefly what came of it. ${userTermsInShort} ${somethingElse}`,
  news: `Where your host shows this as a card, your whole text about it is that, in one sentence. ${whereNone}, tell the user briefly what stands above too. ${userTermsInShort} ${somethingElse}`,
}

const noCard = 'because this is so long that your host may show no card for it.'
const withoutCard = {
  open: `Tell the user briefly what stands above and what they can do, ${noCard} ${userTermsInShort} ${somethingElse}`,
  finished: `Tell the user briefly what came of it, ${noCard} ${userTermsInShort} ${somethingElse}`,
  news: `Tell the user that, and briefly what stands above too, ${noCard} ${userTermsInShort} ${somethingElse}`,
}

const inWords = {
  open: 'The user does not see this. Tell them what it shows and what they can do, and send what they choose with `flow_send_event`.',
  finished: 'The user does not see this. Tell them what came of it.',
}
