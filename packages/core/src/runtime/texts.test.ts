import { describe, expect, test } from 'vitest'
import { FlowError, type JsonObjectSchema } from '../index.ts'
import {
  inputDoesNotFit,
  REPLACES_OVER_MCP,
  takeReading,
  withReading,
  withReplaces,
  type Reading,
} from '../runtime.ts'
import { readQuestion } from './agent/question.ts'
import { createGate } from './gate.ts'
import { createShopRegistry, customer, placeOrderFlow } from './testing/registry.ts'
import { createTurns } from './turns.ts'

// What a model reads was tuned word by word, so a change of a text is a change of behavior

const { registry } = createShopRegistry()
const empty: JsonObjectSchema = { type: 'object', properties: {} }

function messageOf(work: () => unknown): string {
  try {
    work()
  } catch (error) {
    if (error instanceof FlowError) return error.message
    throw error
  }
  throw new Error('Nothing was refused')
}

describe('the fields that a tool gets besides its own', () => {
  const { unmatched, confidence } = withReading(empty).properties
  const { replaces } = withReplaces(empty).properties
  const { replaces: replacesOverMcp } = withReplaces(empty, REPLACES_OVER_MCP).properties

  test.each([
    [
      '`unmatched`',
      unmatched,
      'What the user asked for that no field of this input holds, in their own words. Compare their message with the fields, part by part: every thing, wish and condition is either in a field or in this list. An empty list when nothing is left over. Leave out small talk, what another call of yours takes care of, a question you answer in words, what the user has agreed to go without, and what is so anyway by the description of this tool.',
    ],
    [
      '`confidence`',
      confidence,
      'How sure you are that this call is what the user wants, from 0 to 1. 1: they named exactly this. 0.7: it is the likeliest meaning, and you filled in no gap that matters. 0.4: it is one of several. Judge it by their words, not by how much you would like to help.',
    ],
    [
      '`replaces` on a page',
      replaces,
      'Only when no event of the open Flow can make the change: the instanceId of the open Flow that this one takes the place of. Give the whole input as it should be now, with what stays the same. Leave it out when the user wants another one beside it.',
    ],
    [
      '`replaces` over MCP',
      replacesOverMcp,
      'The instanceId of the open Flow that this one takes the place of, when the user wants that one changed. Give the whole input as it should be now, with what stays the same. When the open one holds a choice that this input has no field for, call flow_send_event instead, with the event that makes that choice again. Leave it out when they want another one beside it.',
    ],
  ])('%s', (_name, field, description) => {
    expect(field).toMatchObject({ description })
  })
})

/** What a model reads after each of these readings of one request, while one message is answered */
function refusalsOf(event: string | undefined, ...readings: Reading[]): string[] {
  const turns = createTurns()
  const gate = createGate({
    registry,
    turns,
    minimumConfidence: 0.5,
    whenUnmatched: 'ask',
  })
  turns.begin('A latte with honey and cinnamon', () => {})
  return readings.map((reading) =>
    messageOf(() => gate.judge({ flow: placeOrderFlow, event, target: {}, reading })),
  )
}

describe('what the gate refuses', () => {
  const honey = { confidence: 1, unmatched: ['honey'] }
  const unsure = { confidence: 0.4, unmatched: [] }
  const sure = { confidence: 1, unmatched: [] }

  test.each([
    ['Nothing was opened', undefined],
    ['Nothing was sent', 'CONFIRM'],
  ])('%s', (nothing, event) => {
    expect(refusalsOf(event, honey)).toEqual([
      `${nothing}, because "Place Order" has no place for: "honey". First work out what the user most likely wants it for. Then compare that with what the tools take and with what their descriptions say. If a field does hold it, call this tool again with it in that field. If something else would serve the same purpose, tell the user in a few words that you do not have what they asked for, and offer the closest, best first. Going on without it can be one of the answers. If nothing comes close, tell them so, and offer to go on without it or what else you can do. Do not drop it silently, and do not claim to have it.`,
    ])
    expect(refusalsOf(event, unsure)).toEqual([
      `${nothing}, because you are not sure enough that "Place Order" is what the user wants. Do not call it again with a higher number. Ask one question that settles it, with the likeliest meanings as the answers.`,
    ])
    expect(refusalsOf(event, honey, sure)[1]).toBe(
      `${nothing}. This is the same input as before, and only what you say about it has changed. Before, you said that this had no place in it: "honey". Ask the user now.`,
    )
    expect(refusalsOf(event, unsure, sure)[1]).toBe(
      `${nothing}. This is the same input as before, and only what you say about it has changed. Before, you were not sure enough that this is what the user wants. Ask the user now.`,
    )
  })

  test('puts each entry in quotes, separated by commas', () => {
    const [message] = refusalsOf(undefined, { confidence: 1, unmatched: ['honey', 'cinnamon'] })
    expect(message).toContain('has no place for: "honey", "cinnamon". First')
  })

  test('says that it is the same input only when the new reading would have passed', () => {
    const [first, second, third] = refusalsOf(undefined, honey, honey, unsure)
    expect(second).toBe(first)
    expect(third).toContain('because you are not sure enough')
  })

  test('is one line, whatever the user wrote', () => {
    const [message] = refusalsOf(undefined, { unmatched: ['honey\n\nand more'] })
    expect(message).toContain('"honey and more"')
    expect(message).not.toMatch(/\n/)
  })
})

test('a call without a reading', () => {
  expect(messageOf(() => takeReading({}))).toBe(
    'Nothing was done, because the call does not say how well it fits. Give "unmatched": what the user asked for that this input does not hold, or an empty list when it holds everything. Give "confidence": a number from 0 to 1.',
  )
})

test('an input that does not parse', () => {
  const text =
    'Nothing was done, because the input does not fit. If you misread the user, correct it. If they want a value that is not listed, the application does not have it: leave it out, put their words in "unmatched", and offer what comes close. If something is missing that only they know, ask them for it.'
  expect(inputDoesNotFit).toBe(text)
  expect(messageOf(() => readQuestion(registry, customer, {}))).toBe(text)
})

test('an answer that cannot open its Flow', () => {
  const options = [{ label: 'A Huge Latte', tool: 'order_place', input: { size: 'huge' } }]
  expect(messageOf(() => readQuestion(registry, customer, { message: 'Which?', options }))).toBe(
    'The answer "A Huge Latte" cannot open order_place, because its input does not fit. Correct it, or give the label alone.',
  )
})
