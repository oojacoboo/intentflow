import { EventSchemas } from '@ag-ui/core/schemas'
import type { FlowSnapshot } from '@intentflow/core'
import { expect, test } from 'vitest'
import { handler } from './readme-example.test-d.ts'

async function run(body: object): Promise<FlowSnapshot[]> {
  const response = await handler(
    new Request('http://localhost/agent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': 'ada' },
      body: JSON.stringify({
        threadId: 't1',
        runId: 'r1',
        messages: [],
        tools: [],
        context: [],
        ...body,
      }),
    }),
  )
  const frames = (await response.text()).trim().split('\n\n')
  return frames
    .map((frame) => EventSchemas.parse(JSON.parse(frame.slice('data: '.length))))
    .flatMap((event) => ('activityType' in event ? [event.content as FlowSnapshot] : []))
}

test('the README shows the host example that the A2UI tests run', async () => {
  // @ts-expect-error Vite reads the file as text; TypeScript has no type for it
  const readme = (await import('../README.md?raw')) as { default: string }
  // @ts-expect-error see above
  const example = (await import('./a2ui/host-example.test-d.ts?raw')) as { default: string }
  expect(readme.default).toContain(`\`\`\`ts\n${example.default}\`\`\`\n`)
})

test('the README shows the agent that its own test runs', async () => {
  // @ts-expect-error Vite reads the file as text; TypeScript has no type for it
  const readme = (await import('../README.md?raw')) as { default: string }
  // @ts-expect-error see above
  const example = (await import('./agent/own-agent-example.test-d.ts?raw')) as { default: string }
  expect(readme.default).toContain(`\`\`\`ts\n${example.default}\`\`\`\n`)
})

test('the README shows the example that is compiled and run here', async () => {
  // @ts-expect-error Vite reads the file as text; TypeScript has no type for it
  const readme = (await import('../README.md?raw')) as { default: string }
  // @ts-expect-error see above
  const example = (await import('./readme-example.test-d.ts?raw')) as { default: string }
  const shown = example.default.replace(/^\/\* oxlint-disable .*\n/, '')
  expect(readme.default).toContain(`\`\`\`ts\n${shown}\`\`\`\n`)

  const [opened] = await run({
    messages: [{ id: 'm1', role: 'user', content: 'I would like two mochas' }],
  })
  expect(opened).toMatchObject({
    intentId: 'order.place',
    state: 'review',
    props: { drink: 'Mocha', quantity: 2, total: 10 },
  })
  const confirmed = await run({
    forwardedProps: {
      intentflow: {
        type: 'event',
        eventId: 'e1',
        instanceId: opened?.instanceId,
        event: { type: 'CONFIRM' },
      },
    },
  })
  expect(confirmed.map(({ state }) => state)).toEqual(['processing', 'done'])
  expect(confirmed[1]?.context).toMatchObject({ orderId: 'order-1042' })
})
