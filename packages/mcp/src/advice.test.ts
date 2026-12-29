import { FlowError } from '@intentflow/core'
import { describe, expect, test } from 'vitest'
import { adviceAfter, adviceOnFailure, newsOf, notAsAsked, unsure } from './advice.ts'
import type { Presentation } from './host.ts'
import { Refusal, RefusalForUser } from './refusal.ts'
import { describeFlowTool, describeSendEvent } from './tool-descriptions.ts'

const open = { intentId: 'order.place', status: 'active' } as const
const finished = { ...open, status: 'done' } as const

const howToChange =
  'When the user asks for a change, call `order_place` again with the whole input as it should be now, and this instanceId in "replaces". For what that input has no field for, send the event with `flow_send_event`. What they do on a card you learn only from what it reports, so it can be further along than this.'
const restOfMessage =
  'Anything else they asked for in the same message is yours to do or answer as usual.'
const oneLine =
  'Under the card, your whole text is one short line, twelve words at most, that tells the user what to do next there, or what came of it when nothing is left to do. It repeats nothing that is shown, asks nothing and offers nothing.'
const userTerms =
  'Whatever you write to the user about it, write as to a customer: to them it is what they asked for, such as their order or their booking, and it stands above your text. They do not know it as a card, a Flow or a tool, so never use those words.'
const userTermsForNews =
  'Whatever you write to the user about it, write as to a customer: to them it is what they asked for, such as their order or their booking, and it stands above your text. Never call it a card, a Flow or a tool.'
const inShort =
  'Speak to them as to a customer, of what they asked for, such as their order or their booking, and never of a card on the screen, a Flow or a tool.'
const onlyThat = `${restOfMessage} About the card, your whole text is that one thing, in one sentence. The card has the rest. ${userTermsForNews}`
const onlyThose = `${restOfMessage} About the card, your whole text is those things, in one sentence. The card has the rest. ${userTermsForNews}`

describe('of a Flow, with nothing to tell of it', () => {
  test.each<[string, Presentation, typeof open | typeof finished, string]>([
    [
      'that is open beside a card',
      'card',
      open,
      `Your part of this is done, and theirs is on the card. ${restOfMessage} ${oneLine} ${userTerms}`,
    ],
    [
      'that is finished beside a card',
      'card',
      finished,
      `Your part of this is done. ${restOfMessage} ${oneLine} ${userTerms}`,
    ],
    [
      'that is open where the host does not tell',
      'unknown',
      open,
      `${howToChange}

Where your host shows this as a card, your part of this is done, and theirs is on the card. ${oneLine} Where your host shows none, or you do not know, tell the user briefly what stands above and what they can do. ${inShort} If they asked for something else as well, do or answer that.`,
    ],
    [
      'that is finished where the host does not tell',
      'unknown',
      finished,
      `Where your host shows this as a card, your part of this is done. ${oneLine} Where your host shows none, or you do not know, tell the user briefly what came of it. ${inShort} If they asked for something else as well, do or answer that.`,
    ],
    [
      'that is open without a card',
      'words',
      open,
      'The user does not see this. Tell them what it shows and what they can do, and send what they choose with `flow_send_event`.',
    ],
    [
      'that is finished without a card',
      'words',
      finished,
      'The user does not see this. Tell them what came of it.',
    ],
  ])('%s', (_, presentation, snapshot, advice) => {
    expect(adviceAfter(snapshot, presentation, [])).toBe(advice)
  })
})

describe('of a Flow that is too long for a card', () => {
  const noCard = 'because this is so long that your host may show no card for it.'
  test.each<[string, typeof open | typeof finished, string[], string]>([
    ['open', open, [], 'Tell the user briefly what stands above and what they can do'],
    ['finished', finished, [], 'Tell the user briefly what came of it'],
    ['told', finished, ['Ten.'], 'Tell the user that, and briefly what stands above too'],
  ])('it is %s in words', (_, snapshot, told, advice) => {
    const text = adviceAfter(snapshot, 'too-long', told)
    expect(
      text.endsWith(
        `${advice}, ${noCard} ${inShort} If they asked for something else as well, do or answer that.`,
      ),
    ).toBe(true)
    expect(text).not.toContain(oneLine)
  })
})

describe('of a Flow, with news', () => {
  const news = ['Ten, not twelve.', 'No honey.']

  test('beside a card it is all that the model writes', () => {
    expect(adviceAfter(open, 'card', news)).toBe(`Ten, not twelve.\n\nNo honey.\n\n${onlyThose}`)
    expect(adviceAfter(finished, 'card', ['No honey.'])).toBe(`No honey.\n\n${onlyThat}`)
  })

  test('there it may name a card that the user pays with, which the news can be about', () => {
    const declined = notAsAsked('Your card was declined. Choose another card.')
    for (const told of [[declined], [declined, 'No honey.']]) {
      const advice = adviceAfter(open, 'card', told)
      expect(advice).not.toContain('never use those words')
      expect(advice).toContain('it stands above your text. Never call it a card, a Flow or a tool.')
    }
  })

  test('there it has either the news or the one line, and never both or neither', () => {
    for (const snapshot of [open, finished]) {
      for (const told of [[], ['No honey.'], news]) {
        const advice = adviceAfter(snapshot, 'card', told)
        expect([advice.includes(oneLine), advice.includes('your whole text is th')]).toEqual([
          told.length === 0,
          told.length > 0,
        ])
      }
    }
  })

  test('where the host does not tell, there is a sentence for each case', () => {
    expect(adviceAfter(finished, 'unknown', ['No honey.'])).toBe(
      `No honey.\n\nWhere your host shows this as a card, your whole text about it is that, in one sentence. Where your host shows none, or you do not know, tell the user briefly what stands above too. ${inShort} If they asked for something else as well, do or answer that.`,
    )
  })

  test('some of it depends on whether there is a card', () => {
    const told = [{ card: 'Press it.', unknown: 'Press it, or do it elsewhere.' }]
    expect(adviceAfter(finished, 'card', told)).toBe(`Press it.\n\n${onlyThat}`)
    for (const presentation of ['unknown', 'too-long'] as const) {
      expect(adviceAfter(finished, presentation, told)).toMatch(/^Press it, or do it elsewhere\.\n/)
    }
  })

  test('without a card it comes on top of the rest', () => {
    expect(adviceAfter(finished, 'words', ['No honey.'])).toBe(
      'The user does not see this. Tell them what came of it.\n\nNo honey.',
    )
  })

  test('each says what to tell the user', () => {
    expect(newsOf).toEqual({
      lastStep: {
        card: "The last step that you sent is the user's alone, with the button on the card, so it was not taken, and sending it again changes nothing. What you sent before it is in the card. Tell the user that this step is theirs, with the button above, without a name for the button.",
        unknown:
          'Only the user can do this last step: with the button on the card if your host shows one, and otherwise in the application itself. Tell them so, without a name for the button, and do not send it again.',
      },
      unanswered: {
        card: 'It could not be seen whether this went through. Do not send it again. Tell the user so, and that they can find out above.',
        unknown:
          'It could not be seen whether this went through. Do not send it again. Tell the user so. If your host shows a card, they can find out there. Otherwise they check it in the application first.',
      },
    })
    expect(unsure).toBe(
      'You were not sure that this is what the user wants, and it went ahead all the same. Tell them what you took them to mean.',
    )
  })

  test('of the application is quoted, because what it asks of the user is not for the model', () => {
    const quoted = String.raw`"Mocha is \"off\". Choose another."`
    expect(notAsAsked('Mocha is "off". Choose another.')).toEqual({
      card: `One thing is not as the user asked, and they are to hear it from you. The application says to them: ${quoted}`,
      unknown: `Not as the user asked. The application says to them: ${quoted} Tell them so.`,
    })
  })
})

describe('of a failure', () => {
  const tellThem = `Tell the user that in one sentence, and nothing more about it. ${inShort} If they asked for something else as well, do or answer that.`
  const putRight = `Put this right with another call if you can, and write nothing about it then, unless you need something from the user. If you cannot, or if your call leaves out something that they asked for, tell them that in one sentence. ${inShort}`

  test.each<[string, FlowError, string]>([
    ['a message of the application', new FlowError('HYDRATION_FAILED', 'Sold out'), tellThem],
    ['one of the API', new FlowError('PERMISSION_DENIED', 'Not yours'), tellThem],
    ['a fault', new FlowError('INTERNAL_ERROR', 'Something went wrong.'), tellThem],
    [
      'a step that was not done',
      new RefusalForUser('PERMISSION_DENIED', 'They said no.'),
      tellThem,
    ],
    // The same code as the ones above, so the code alone would not tell
    ['a call in the wrong order', new Refusal('PERMISSION_DENIED', 'Only the last.'), putRight],
    [
      'an event that does not fit',
      new Refusal('INVALID_TRANSITION', 'Not in this state.'),
      putRight,
    ],
    ['a call without a reading', new Refusal('INVALID_PAYLOAD', 'No confidence.'), putRight],
    // An API answers with these codes too, and then no other call of the model helps
    ['a request that the API refuses', new FlowError('INVALID_PAYLOAD', 'Too much.'), tellThem],
    ['a question of the API', new FlowError('NEEDS_CLARIFICATION', 'Which one?'), tellThem],
  ])('%s', (_, error, advice) => {
    expect(adviceOnFailure(error, 'card', 'order_place')).toBe(advice)
    expect(adviceOnFailure(error, 'unknown', 'order_place')).toBe(advice)
    // The error says it there, as it did before there were cards
    expect(adviceOnFailure(error, 'words', 'order_place')).toBeUndefined()
  })

  test('where the user has to be asked, it is one question beside a card', () => {
    const error = new Refusal('NEEDS_CLARIFICATION', 'It has no place for honey.')
    const again = 'When they have answered, call order_place again with what they chose.'
    for (const presentation of ['card', 'unknown'] as const) {
      expect(adviceOnFailure(error, presentation, 'order_place')).toBe(
        `If the user asked for something else as well, do that first. Then ask in one sentence of your own, write nothing else, and end your turn. ${inShort} ${again}`,
      )
    }
    expect(adviceOnFailure(error, 'words', 'order_place')).toBe(
      `Ask in your own words and end your turn. ${again}`,
    )
  })
})

/** What each kind of tool says of itself, whatever its Flows can do */
const descriptions = (presentation: Presentation) =>
  [true, false].flatMap((isReadOnly) =>
    [true, false].flatMap((leavesLastStep) => {
      const audience = { presentation, isReadOnly, leavesLastStep }
      return [
        describeFlowTool('Order drinks\nExample', { ...audience, about: 'Order drinks' }),
        describeSendEvent({ ...audience, isAsked: true }),
      ]
    }),
  )

describe('how the model is to speak to the user', () => {
  const news = [...Object.values(newsOf), unsure, notAsAsked('Ten, not twelve.')]
  const toldOf = [[], ...news.map((each) => [each]), news]
  const errors = [
    new Refusal('NEEDS_CLARIFICATION', 'It has no place for honey.'),
    new Refusal('INVALID_PAYLOAD', 'No confidence.'),
    new RefusalForUser('PERMISSION_DENIED', 'They said no.'),
    new FlowError('HYDRATION_FAILED', 'Sold out'),
  ]

  const adviceOnFlows = (presentation: Presentation | 'too-long') =>
    [open, finished].flatMap((snapshot) =>
      toldOf.map((told) => adviceAfter(snapshot, presentation, told)),
    )
  const adviceOnFailures = (presentation: Presentation) =>
    errors.map((error) => adviceOnFailure(error, presentation, 'order_place') ?? '')
  /** Whatever leads to words for the user, in one kind of host */
  const textsFor = (presentation: Presentation) => [
    ...adviceOnFlows(presentation),
    ...adviceOnFailures(presentation),
    ...descriptions(presentation),
  ]

  test.each(['card', 'unknown'] as const)(
    'each text says it once, and how much to write, where the host has cards or does not tell: %s',
    (presentation) => {
      for (const text of textsFor(presentation)) {
        expect(text.match(/as to a customer/g)).toHaveLength(1)
        expect(text).toMatch(/such as their order or their booking.*a card.*, a Flow or a tool/)
        expect(text).toMatch(/one short line, twelve words at most|in one sentence/)
      }
    },
  )

  test('it says that something stands above only where a card does', () => {
    const above = 'it stands above your text'
    for (const text of [...adviceOnFlows('card'), ...descriptions('card')]) {
      expect(text).toContain(above)
    }
    for (const text of [
      ...adviceOnFailures('card'),
      ...textsFor('unknown'),
      ...adviceOnFlows('too-long'),
    ]) {
      expect(text).not.toContain(above)
    }
  })

  test('for a result that is too long for a card too, where the words may be all they have', () => {
    for (const text of adviceOnFlows('too-long')) {
      expect(text.match(/as to a customer/g)).toHaveLength(1)
      expect(text).not.toContain(oneLine)
    }
  })

  test('nothing of it where the host shows no cards', () => {
    for (const text of textsFor('words')) {
      expect(text).not.toMatch(/customer|one short line|twelve words/)
    }
  })

  test('no text has an example of a line in quotes, because a model repeats one word for word', () => {
    const own = [open, finished].flatMap((snapshot) =>
      (['card', 'unknown', 'too-long', 'words'] as const).flatMap((presentation) =>
        [...Object.values(newsOf), unsure].map((each) =>
          adviceAfter(snapshot, presentation, [each]),
        ),
      ),
    )
    const texts = (['card', 'unknown', 'words'] as const).flatMap((presentation) => [
      ...[open, finished].map((snapshot) => adviceAfter(snapshot, presentation, [])),
      ...adviceOnFailures(presentation),
      ...descriptions(presentation),
    ])
    for (const text of [...own, ...texts]) {
      const quoted = [...text.matchAll(/["\u201C]([^"\u201D]*)["\u201D]/g)].map(
        ([, words]) => words!,
      )
      // The name of a field, or what a user says
      expect(quoted.filter((words) => !['replaces', 'place it'].includes(words))).toEqual([])
    }
  })
})
