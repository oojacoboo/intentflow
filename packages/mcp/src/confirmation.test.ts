import type { ServerContext } from '@modelcontextprotocol/server'
import { afterEach, expect, test, vi } from 'vitest'
import { createConfirmation, type Asker, type Confirmation } from './confirmation.ts'
import { createSigner } from './signer.ts'

const call = { tool: 'flow_send_event', given: { tool: 'order_place', input: { drink: 'latte' } } }
const flow = { state: 'review', props: { price: 4.5 }, context: {} }
const proposal = { call, instanceId: 'order-1', flow, question: 'Order it?' }
const yes = { action: 'accept', content: { confirm: true } }

function askedBy(userId?: string, mcpReq: object = {}): Asker {
  return {
    session: { userId },
    capabilities: { elicitation: { form: {} } },
    context: { mcpReq } as ServerContext,
  }
}

async function ask(confirmation: Confirmation, userId?: string) {
  const result = await confirmation.ask(proposal, askedBy(userId))
  return (response: object = yes, by = userId) =>
    askedBy(by, { inputResponses: { confirm: response }, requestState: () => result?.requestState })
}

afterEach(() => {
  vi.useRealTimers()
})

test('a yes brings back the instanceId, and holds for the Flow as it was', async () => {
  const confirmation = createConfirmation(createSigner())
  const answer = await confirmation.readAnswer(call, (await ask(confirmation, 'ada'))())
  expect(answer).toMatchObject({ instanceId: 'order-1', reply: 'yes' })
  const sameInAnotherOrder = { context: {}, props: { price: 4.5 }, state: 'review' }
  expect(await confirmation.isStillTrue(answer!, sameInAnotherOrder)).toBe(true)
  expect(await confirmation.isStillTrue(answer!, { ...flow, props: { price: 4.6 } })).toBe(false)
  expect(await confirmation.isStillTrue(answer!, { ...flow, state: 'paying' })).toBe(false)
  expect(await confirmation.isStillTrue(answer!, { ...flow, context: { tip: 1 } })).toBe(false)
})

test.each([
  ['no', { action: 'decline' }],
  ['no', { action: 'accept', content: {} }],
  ['no', { action: 'accept', content: { confirm: false } }],
  ['none', { action: 'cancel' }],
])('a reply of %s is no yes: %j', async (reply, response) => {
  const confirmation = createConfirmation(createSigner())
  const asker = (await ask(confirmation))(response)
  expect(await confirmation.readAnswer(call, asker)).toMatchObject({ reply })
})

test('a yes for another call, of another person, or to no question is refused', async () => {
  const confirmation = createConfirmation(createSigner())
  const answered = await ask(confirmation, 'ada')
  const other = { ...call, given: { ...call.given, input: { drink: 'mocha' } } }
  const message =
    'The yes of the user is not valid any more, so nothing was done. Do not send it again unless they ask for it.'
  const refused = { code: 'PERMISSION_DENIED', message }
  await expect(confirmation.readAnswer(other, answered())).rejects.toMatchObject(refused)
  await expect(confirmation.readAnswer(call, answered(yes, 'grace'))).rejects.toMatchObject(refused)
  const anonymous = { ...answered(), session: {} }
  await expect(confirmation.readAnswer(call, anonymous)).rejects.toMatchObject(refused)
  const unasked = askedBy('ada', {
    inputResponses: { confirm: yes },
    requestState: () => undefined,
  })
  await expect(confirmation.readAnswer(call, unasked)).rejects.toMatchObject(refused)
  const elsewhere = createConfirmation(createSigner())
  await expect(elsewhere.readAnswer(call, answered())).rejects.toMatchObject(refused)
})

test('a view token is no answer', async () => {
  const signer = createSigner()
  const requestState = await signer.seal('view', { userId: 'ada' })
  const asker = askedBy('ada', {
    inputResponses: { confirm: yes },
    requestState: () => requestState,
  })
  await expect(createConfirmation(signer).readAnswer(call, asker)).rejects.toThrow('not valid')
})

test('a question is good for ten minutes', async () => {
  vi.useFakeTimers({ now: 0 })
  const confirmation = createConfirmation(createSigner())
  const asker = (await ask(confirmation))()
  vi.setSystemTime(10 * 60 * 1000)
  await expect(confirmation.readAnswer(call, asker)).resolves.toMatchObject({ reply: 'yes' })
  vi.setSystemTime(10 * 60 * 1000 + 1)
  await expect(confirmation.readAnswer(call, asker)).rejects.toThrow('not valid')
})

test('nobody is asked where the host has no form, or the question does not fit', async () => {
  const confirmation = createConfirmation(createSigner())
  const without = { ...askedBy(), capabilities: {} }
  expect(await confirmation.ask(proposal, without)).toBeUndefined()
  expect(await confirmation.ask({ ...proposal, question: undefined }, askedBy())).toBeUndefined()
  expect(await confirmation.readAnswer(call, askedBy())).toBeUndefined()
})
