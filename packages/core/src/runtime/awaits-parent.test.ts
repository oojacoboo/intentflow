import { expect, test } from 'vitest'
import { awaitsParent } from '../runtime.ts'
import { createShopClient } from './testing/client.ts'
import { openAnswer, settled } from './testing/engine.ts'
import { machineFlow, picking, waitsFor, type States } from './testing/machines.ts'

const holding: States = { asking: waitsFor('seat.pick', 'idle'), idle: {} }

/** Which of the Flows wait for the one that opened them */
const waiting = ({ client }: ReturnType<typeof createShopClient>) => {
  const state = client.getState()
  return state.flows.filter((flow) => awaitsParent(flow, state)).map(({ intentId }) => intentId)
}

test('a child waits for its parent from its end until the handler for that has answered', async () => {
  const answer = openAnswer()
  const made = createShopClient({
    extraFlows: [
      machineFlow('seat.hold', holding, { onChildEnd: () => answer.promise as never }),
      machineFlow('seat.pick', picking),
    ],
  })
  await made.open('seat.hold')
  const { instanceId } = made.flow('seat.pick')
  expect(waiting(made)).toEqual([])
  const picked = made.send(instanceId, 'PICK')
  await settled()
  expect(waiting(made)).toEqual(['seat.pick'])

  // The application hears which event of which Flow it was
  await made.send(instanceId, 'NOPE')
  expect(made.errors).toMatchObject([
    {
      error: { cause: { message: 'Flow "seat.pick" has no event "NOPE" for the user' } },
      info: { operation: 'send', intentId: 'seat.pick', instanceId },
    },
  ])
  answer.answer(undefined)
  await picked
  expect(made.client.getState().flows).toMatchObject([{ intentId: 'seat.hold', state: 'idle' }])
})

test('not while its own handler is at work in its final state, which can still fail', async () => {
  const [own, parents] = [openAnswer(), openAnswer()]
  const made = createShopClient({
    extraFlows: [
      machineFlow('seat.hold', holding, { onChildEnd: () => parents.promise as never }),
      machineFlow(
        'seat.pick',
        { here: { on: { NOTE: 'over' } }, over: { type: 'final' } },
        { onNote: () => own.promise },
      ),
    ],
  })
  await made.open('seat.hold')
  const { instanceId } = made.flow('seat.pick')
  const noted = made.send(instanceId, 'NOTE')
  await settled()
  expect(made.flow('seat.pick').status).toBe('done')
  expect(waiting(made)).toEqual([])
  own.answer(undefined)
  await settled()
  expect(waiting(made)).toEqual(['seat.pick'])
  parents.answer(undefined)
  await noted
})

test('nor a Flow that has ended and was opened by nobody else', async () => {
  const made = createShopClient()
  const { instanceId } = await made.open('order.place')
  await made.send(instanceId, 'CONFIRM')
  expect(made.flow('order.place').status).toBe('done')
  expect(waiting(made)).toEqual([])
})
