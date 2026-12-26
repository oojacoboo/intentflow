import { expect, test } from 'vitest'
import { acceptedEvents, applyEvent, startMachine } from './index.ts'
import { placeOrderFlow } from './readme-example.test-d.ts'

test('the README shows the example that is compiled and run here', async () => {
  // @ts-expect-error Vite reads the file as text; TypeScript has no type for it
  const readme = (await import('../README.md?raw')) as { default: string }
  // @ts-expect-error see above
  const example = (await import('./readme-example.test-d.ts?raw')) as { default: string }
  const shown = example.default.replace(/^\/\* oxlint-disable .*\n/, '')
  expect(readme.default).toContain(`\`\`\`ts\n${shown}\`\`\`\n`)

  let state = startMachine(placeOrderFlow, {
    drink: 'Latte',
    price: 5,
    paymentMethods: [{ id: 'visa', label: 'Visa' }],
  })
  expect(acceptedEvents(placeOrderFlow, state)).toEqual(['SELECT_PAYMENT', 'CONFIRM', 'CANCEL'])
  ;({ state } = applyEvent(placeOrderFlow, state, { type: 'CONFIRM' }))
  expect(state.value).toBe('processing')
})
