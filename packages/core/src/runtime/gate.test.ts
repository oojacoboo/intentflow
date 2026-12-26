import { describe, expect, test } from 'vitest'
import { FlowError } from '../index.ts'
import type { Decision, FlowEngineOptions, Reading, SendRequest } from '../runtime.ts'
import { createShopEngine, refusalOf } from './testing/engine.ts'
import { cupRegistration } from './testing/registry.ts'

type Limits = Parameters<typeof cupRegistration>[0]
type EventName = 'ADD' | 'SERVE' | 'TAKE_BACK'

const opening = (reading?: Reading) => ({ intentId: 'cup.fill', reading })

/** An engine with one open cup */
async function cupWith(
  limits: Limits = {},
  options: Pick<FlowEngineOptions, 'minimumConfidence' | 'whenUnmatched'> = {},
) {
  const decisions: Decision[] = []
  const cup = cupRegistration(limits)
  const made = createShopEngine({
    ...options,
    extraFlows: [cup.registration],
    onDecision: (decision) => decisions.push(decision),
  })
  const { engine } = made
  const { instanceId } = await made.open('cup.fill')
  const sending = (event: EventName, reading?: Reading): SendRequest => ({
    instanceId,
    event: event === 'ADD' ? { type: event, what: 'milk' } : { type: event },
    reading,
  })
  return {
    ...made,
    ...cup,
    instanceId,
    decisions,
    sending,
    invoke: (reading?: Reading) => engine.open(opening(reading)),
    sendEvent: (event: EventName, reading?: Reading) => engine.send(sending(event, reading)),
  }
}

const codeOf = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work
  } catch (thrown) {
    return FlowError.from(thrown).code
  }
  return undefined
}

const settings = [undefined, 'ask', 'proceed'] as const
const minimums = [undefined, 0, 0.3, 0.85, 1]
const confidences = [undefined, 0, 0.3, 0.4, 0.7, 0.85, 1]

/** The rule as the specification words it, apart from the code that follows it */
function expectedOutcome(
  limits: NonNullable<Limits>,
  general: { minimumConfidence?: number; whenUnmatched?: 'ask' | 'proceed' },
  { confidence, unmatched = [] }: Reading,
): Pick<Decision, 'outcome' | 'reason'> {
  const mode = limits.whenUnmatched ?? general.whenUnmatched ?? 'ask'
  if (unmatched.length > 0 && mode === 'ask') return { outcome: 'ask', reason: 'unmatched' }
  const minimum = limits.minimumConfidence ?? general.minimumConfidence ?? 0.5
  if (confidence !== undefined && confidence < minimum) {
    return { outcome: 'ask', reason: 'confidence' }
  }
  return { outcome: 'proceed' }
}

describe('one judgement for opening a Flow and for an event', () => {
  const combinations = settings.flatMap((intentMode) =>
    settings.flatMap((generalMode) =>
      minimums.map((minimumConfidence) => ({ intentMode, generalMode, minimumConfidence })),
    ),
  )

  test.each(combinations)(
    'intent $intentMode, in general $generalMode, intent minimum $minimumConfidence',
    async ({ intentMode, generalMode, minimumConfidence }) => {
      for (const generalMinimum of [undefined, 0.8]) {
        const limits = { whenUnmatched: intentMode, minimumConfidence }
        const options = { whenUnmatched: generalMode, minimumConfidence: generalMinimum }
        // oxlint-disable-next-line no-await-in-loop -- each case has its own engine
        const cup = await cupWith(limits, options)
        for (const confidence of confidences) {
          for (const unmatched of [undefined, [], ['honey']]) {
            const reading: Reading = { confidence, unmatched }
            const expected = expectedOutcome(limits, options, reading)
            cup.decisions.length = 0
            // oxlint-disable no-await-in-loop -- in turn, as SERVE changes what the Flow takes
            const codes = [
              await codeOf(cup.invoke(reading)),
              await codeOf(cup.sendEvent('ADD', reading)),
              await codeOf(cup.sendEvent('SERVE', reading)),
            ]
            if (expected.outcome === 'proceed') await cup.sendEvent('TAKE_BACK')
            // oxlint-enable no-await-in-loop
            const code = expected.outcome === 'ask' ? 'NEEDS_CLARIFICATION' : undefined
            expect(codes).toEqual([code, code, code])
            expect(cup.decisions).toMatchObject([
              { ...expected, intentId: 'cup.fill' },
              { ...expected, event: 'ADD' },
              { ...expected, event: 'SERVE' },
            ])
          }
        }
      }
    },
  )

  test('at the general minimum of 0.5, an intent at 0.3 opens at 0.4, and one at 0.85 does not at 0.7', async () => {
    const eager = await cupWith({ minimumConfidence: 0.3 }, { minimumConfidence: 0.5 })
    expect(await eager.invoke({ confidence: 0.4 })).toMatchObject({ status: 'active' })
    const strict = await cupWith({ minimumConfidence: 0.85 }, { minimumConfidence: 0.5 })
    expect(await codeOf(strict.invoke({ confidence: 0.7 }))).toBe('NEEDS_CLARIFICATION')
  })

  test('an event with consequences runs no handler when the user has to be asked', async () => {
    const { sendEvent, served, engine } = await cupWith()
    const before = engine.getSnapshots()
    await refusalOf(sendEvent('SERVE', { confidence: 1, unmatched: ['a straw'] }))
    expect(engine.getSnapshots()).toEqual(before)
    expect(served).toEqual([])
    await sendEvent('SERVE', { confidence: 1, unmatched: [] })
    expect(served).toHaveLength(1)
  })
})

describe('the order of the checks', () => {
  const misfit = { confidence: 0, unmatched: ['honey'] }

  test('nobody is asked about an event that is not possible now', async () => {
    const { engine, sendEvent, sending, decisions } = await cupWith()
    const refused = { code: 'INVALID_TRANSITION' }
    expect(await refusalOf(sendEvent('TAKE_BACK', misfit))).toMatchObject(refused)
    expect(await refusalOf(() => engine.check(sending('TAKE_BACK', misfit)))).toMatchObject(refused)
    expect(engine.getSnapshots()).toMatchObject([{ state: 'filling', revision: 1 }])
    expect(decisions).toEqual([])
  })

  test('nor about input that does not parse, or a Flow that they may not use', async () => {
    const { engine } = await cupWith()
    const wrong = { ...opening(misfit), entities: { drink: 'tea' } }
    expect(await refusalOf(engine.open(wrong))).toMatchObject({ code: 'INVALID_ENTITIES' })
    expect(await refusalOf(() => engine.check(wrong))).toMatchObject({ code: 'INVALID_ENTITIES' })

    const stranger = createShopEngine({ session: {} }).engine
    const forbidden = { intentId: 'order.place', entities: { quantity: -1 }, reading: misfit }
    expect(await refusalOf(stranger.open(forbidden))).toMatchObject({ code: 'AUTH_REQUIRED' })
    expect(await refusalOf(() => stranger.check(forbidden))).toMatchObject({
      code: 'AUTH_REQUIRED',
    })
  })

  test('nor about an event or a payload that the Flow does not have', async () => {
    const { engine, instanceId } = await cupWith()
    const send = (event: { type: string; what?: string }) =>
      refusalOf(engine.send({ instanceId, event, reading: misfit }))
    expect(await send({ type: 'SPILL' })).toMatchObject({ code: 'INVALID_EVENT' })
    expect(await send({ type: 'ADD', what: 'honey' })).toMatchObject({ code: 'INVALID_PAYLOAD' })
  })

  test('the gate comes before what the request says it replaces', async () => {
    const { engine } = await cupWith()
    const request = { ...opening(misfit), replaces: 'unknown' }
    expect(await refusalOf(engine.open(request))).toMatchObject({ code: 'NEEDS_CLARIFICATION' })
  })
})

describe('check', () => {
  test.each<[string, Reading]>([
    ['unmatched', { confidence: 1, unmatched: ['honey'] }],
    ['confidence', { confidence: 0.2, unmatched: [] }],
  ])('refuses as the operation would, because of %s', async (reason, reading) => {
    const { engine, sending, invoke, sendEvent } = await cupWith()
    const opened = await refusalOf(invoke(reading))
    const sent = await refusalOf(sendEvent('SERVE', reading))
    const details = { reason, unmatched: reading.unmatched }
    expect(await refusalOf(() => engine.check(opening(reading)))).toMatchObject({
      code: 'NEEDS_CLARIFICATION',
      message: opened.message,
      details,
    })
    expect(await refusalOf(() => engine.check(sending('SERVE', reading)))).toMatchObject({
      code: 'NEEDS_CLARIFICATION',
      message: sent.message,
      details,
    })
  })

  test('changes nothing and runs nothing', async () => {
    const { engine, sending, calls } = await cupWith()
    const before = engine.getRecords()
    calls.length = 0
    engine.check(opening({ confidence: 1, unmatched: [] }))
    engine.check(sending('SERVE', { confidence: 1, unmatched: [] }))
    expect(engine.getRecords()).toEqual(before)
    expect(calls).toEqual([])
  })
})

describe('what a person does themselves', () => {
  test('is never asked about, however strict the limits are', async () => {
    const { engine, sending, invoke, sendEvent, decisions } = await cupWith(
      { minimumConfidence: 1, whenUnmatched: 'ask' },
      { minimumConfidence: 1 },
    )
    engine.check(opening())
    engine.check(sending('SERVE'))
    await invoke()
    await sendEvent('ADD')
    await sendEvent('SERVE')
    expect(decisions).toEqual([])
  })

  test('opens a Flow that is offered only in another one, as a button does', async () => {
    const { engine } = createShopEngine()
    const request = { intentId: 'order.rush' }
    engine.check(request)
    expect(await engine.open(request)).toMatchObject({ status: 'active' })
  })
})

describe('onDecision', () => {
  test('hears once of each request, with what applied to it', async () => {
    const { engine, sending, invoke, sendEvent, decisions } = await cupWith({
      minimumConfidence: 0.6,
    })
    const fits = { confidence: 0.9, unmatched: [] }
    engine.check(opening(fits))
    engine.check(sending('ADD', fits))
    expect(decisions).toEqual([])
    await invoke(fits)
    await sendEvent('ADD', fits)
    await refusalOf(() => engine.check(opening({ confidence: 0.55 })))
    await refusalOf(invoke({ unmatched: ['honey'] }))
    const common = { intentId: 'cup.fill', minimumConfidence: 0.6 }
    expect(decisions).toEqual([
      { ...common, outcome: 'proceed', confidence: 0.9, unmatched: [] },
      { ...common, event: 'ADD', outcome: 'proceed', confidence: 0.9, unmatched: [] },
      { ...common, outcome: 'ask', reason: 'confidence', confidence: 0.55, unmatched: [] },
      { ...common, outcome: 'ask', reason: 'unmatched', unmatched: ['honey'] },
    ])
  })

  test('cannot fail a request', async () => {
    const { engine } = createShopEngine({
      extraFlows: [cupRegistration().registration],
      onDecision: () => {
        throw new Error('the log is full')
      },
    })
    expect(await engine.open(opening({ confidence: 1 }))).toMatchObject({ status: 'active' })
  })
})

describe('with whenUnmatched proceed', () => {
  test('the hydrator gets the words, and an empty list when there are none', async () => {
    const { invoke, hydrated } = await cupWith({ whenUnmatched: 'proceed' })
    await invoke({ confidence: 1, unmatched: ['honey', ' '] })
    await invoke({ confidence: 1 })
    expect(hydrated).toEqual([[], ['honey'], []])
  })
})

const honey: Reading = { confidence: 1, unmatched: ['honey'] }
const unsure: Reading = { confidence: 0.2, unmatched: [] }
const noPlace =
  'First work out what the user most likely wants it for. Then compare that with what the tools take and with what their descriptions say. If a field does hold it, call this tool again with it in that field. If something else would serve the same purpose, tell the user in a few words that you do not have what they asked for, and offer the closest, best first. Going on without it can be one of the answers. If nothing comes close, tell them so, and offer to go on without it or what else you can do. Do not drop it silently, and do not claim to have it.'

describe('the texts', () => {
  test('A, something has no place', async () => {
    const { invoke, sendEvent } = await cupWith()
    expect((await refusalOf(invoke(honey))).message).toBe(
      `Nothing was opened, because "Fill Cup" has no place for: "honey". ${noPlace}`,
    )
    const two = { confidence: 1, unmatched: ['honey', 'a\nstraw'] }
    expect((await refusalOf(sendEvent('SERVE', two))).message).toBe(
      `Nothing was sent, because "Fill Cup" has no place for: "honey", "a straw". ${noPlace}`,
    )
  })

  test('B, not sure enough, which does not say how much is enough', async () => {
    const { invoke, sendEvent } = await cupWith()
    const text =
      'because you are not sure enough that "Fill Cup" is what the user wants. Do not call it again with a higher number. Ask one question that settles it, with the likeliest meanings as the answers.'
    expect((await refusalOf(invoke(unsure))).message).toBe(`Nothing was opened, ${text}`)
    expect((await refusalOf(sendEvent('ADD', unsure))).message).toBe(`Nothing was sent, ${text}`)
  })
})
