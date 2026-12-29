import { oneLine, underCard, userTermsInShort, whatIsNews, whereNone } from './advice.ts'
import type { Audience, Presentation } from './host.ts'

/**
 * The description of a tool that opens a Flow, with what holds for its card
 *
 * A model takes a description for the word of the developer. It may pass over the same words in a result, and not every
 * host hands on the instructions of a server. They come after what the Flow is for, because a host may cut off a long
 * description.
 */
export function describeFlowTool(
  ownWords: string,
  {
    about,
    ...audience
  }: Audience & {
    isReadOnly: boolean
    /** What the Flow is for, in the application's words, which can have several lines */
    about: string
  },
): string {
  const start = ownWords.indexOf(about)
  const lineEnd = ownWords.indexOf('\n', start === -1 ? 0 : start + about.length)
  const end = lineEnd === -1 ? ownWords.length : lineEnd
  const card = aboutTheCard(audience.presentation, lastStepOf(audience))
  return joinLines([ownWords.slice(0, end), card]) + ownWords.slice(end)
}

/** The description of `flow_send_event`. `isReadOnly` when no Flow has a step that can change something */
export function describeSendEvent({
  isAsked,
  ...audience
}: Audience & {
  isReadOnly: boolean
  /** Whether the server asks the user before such a step, where the host can */
  isAsked: boolean
}): string {
  const { presentation } = audience
  const lastStep = lastStepOf(audience)
  const description =
    presentation !== 'words' && lastStep === 'theirs'
      ? sendChanges(whoTakesIt[presentation])
      : [sendEvents[presentation === 'words' ? 'words' : 'card'], isAsked && userIsAsked]
          .filter(Boolean)
          .join(' ')
  return joinLines([description, aboutTheCard(presentation, lastStep)])
}

const joinLines = (lines: readonly (string | undefined)[]) => lines.filter(Boolean).join('\n')

/** `theirs` is one that only the user can take, and `asked` one that they are asked about, or the host is trusted with */
type LastStep = 'theirs' | 'asked' | 'none'

function lastStepOf({
  isReadOnly,
  leavesLastStep,
}: {
  isReadOnly: boolean
  leavesLastStep: boolean
}): LastStep {
  if (isReadOnly) return 'none'
  return leavesLastStep ? 'theirs' : 'asked'
}

function aboutTheCard(presentation: Presentation, lastStep: LastStep): string | undefined {
  switch (presentation) {
    case 'words':
      return undefined
    case 'unknown':
      return `Where your host shows the result as a card, the card shows the user everything. ${oneLine} ${whatIsNews} ${whereNone}, your words are all that the user has. ${userTermsInShort}`
    case 'card':
      return `The user gets this as a card in the chat, which shows them everything. ${onTheCard[lastStep]} Your part is done when the card is there. ${underCard} ${whatIsNews}`
    default:
      return presentation satisfies never
  }
}

const onTheCard = {
  theirs:
    'They change it there, and they take the last step there, which cannot be taken from the chat.',
  asked: 'They change it and finish it there.',
  none: 'They go on there.',
}

const doInFlow =
  'Opens a Flow and does something in it that the user asked for in words, such as "place it".'
const howToSend =
  'Give the tool and the whole input as for opening it, and the events in order. The result of an earlier call lists what is possible.'
const sendEvents = {
  card: `${doInFlow} Do not offer it for what a button on a card does. ${howToSend} Name the Flow that is shown now in "replaces". If the screen has reported that it is done, do not do it again.`,
  words: `${doInFlow} ${howToSend} Name the Flow that it goes on from in "replaces". If a result has said that it is done, do not do it again.`,
}
const userIsAsked = 'The user is asked before anything that cannot be taken back.'

const whoTakesIt = {
  card: 'only the user can take it, with the button on the card',
  unknown:
    'only the user can take it, with the button on the card if your host shows one, and otherwise in the application itself',
}
const sendChanges = (whoCan: string) =>
  `Opens a Flow with changes that the user asked for in words and that the input of its own tool has no field for. The last step of a Flow, such as placing an order, is not among them: ${whoCan}. When they ask you for it, tell them that in one sentence. ${howToSend} Name the Flow that is shown now in "replaces".`
